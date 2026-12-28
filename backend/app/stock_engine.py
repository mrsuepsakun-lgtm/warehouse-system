"""Stock Engine: the only code that changes stock.

Every change writes an append-only StockMovement and updates the cached StockBalance in the
same transaction. Balance rows are locked (SELECT ... FOR UPDATE on PostgreSQL) before they
are changed, so two people selling the last item at once cannot both succeed.
"""
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from . import config
from .models import Alert, Location, Lot, PickTask, PickWave, Product, SalesOrder, SOLine, StockBalance, StockMovement

ZERO = Decimal("0")


class StockError(Exception):
    def __init__(self, code: str, message: str, details: dict | None = None):
        super().__init__(message)
        self.code, self.message, self.details = code, message, details or {}


@dataclass
class Pick:
    balance_id: int
    location_id: int
    location_code: str
    lot_id: int | None
    lot_no: str | None
    exp_date: date | None
    qty: Decimal


def product_total(db: Session, product_id: int) -> Decimal:
    return db.scalar(select(func.coalesce(func.sum(StockBalance.qty), 0)).where(
        StockBalance.product_id == product_id)) or ZERO


def _get_or_make_lot(db: Session, product: Product, lot_no: str | None, mfg: date | None, exp: date | None):
    if not lot_no:
        if product.track_lot or product.track_expiry:
            raise StockError("LOT_REQUIRED", f"สินค้า {product.sku} ต้องระบุเลขล็อต")
        return None
    lot = db.scalar(select(Lot).where(Lot.product_id == product.id, Lot.lot_no == lot_no))
    if lot is None:
        if product.track_expiry and not exp:
            raise StockError("EXPIRY_REQUIRED", f"สินค้า {product.sku} ต้องระบุวันหมดอายุ")
        lot = Lot(product_id=product.id, lot_no=lot_no, mfg_date=mfg, exp_date=exp)
        db.add(lot)
        db.flush()
    return lot


ANY = object()  # "any lot" marker for lot filters


def _balance_query(product_id: int, warehouse_id: int | None, location_id: int | None, lot_id=ANY):
    q = select(StockBalance).join(Location, StockBalance.location_id == Location.id).where(
        StockBalance.product_id == product_id)
    if lot_id is not ANY:
        q = q.where(StockBalance.lot_id.is_(None) if lot_id is None else StockBalance.lot_id == lot_id)
    if location_id is not None:
        q = q.where(StockBalance.location_id == location_id)
    else:  # goods already picked into the packing area belong to an order; normal sales must not take them
        q = q.where(Location.kind != "staging")
    if warehouse_id is not None:
        q = q.where(Location.warehouse_id == warehouse_id)
    return q


def wave_holds(db: Session, product_id: int, warehouse_id: int | None,
               exclude_wave_id: int | None = None) -> dict[tuple, Decimal]:
    """Stock held for open pick waves: (location_id, lot_id) -> qty planned but not picked yet.
    Sales at the counter and transfers must leave this stock where it is, so the picker finds it."""
    q = (select(PickTask).join(PickWave, PickTask.wave_id == PickWave.id)
         .where(PickTask.product_id == product_id, PickWave.status == "open", PickTask.picked.is_(False)))
    if warehouse_id is not None:
        q = q.where(PickWave.warehouse_id == warehouse_id)
    if exclude_wave_id is not None:
        q = q.where(PickWave.id != exclude_wave_id)
    out: dict[tuple, Decimal] = {}
    for t in db.scalars(q):
        out[(t.location_id, t.lot_id)] = out.get((t.location_id, t.lot_id), ZERO) + Decimal(t.qty)
    return out


def order_holds(db: Session, product_id: int, warehouse_id: int) -> Decimal:
    """Qty promised to confirmed sales orders that are not in a wave yet (no shelf chosen for them yet)."""
    total = db.scalar(select(func.coalesce(func.sum(SOLine.qty), 0)).join(SalesOrder, SOLine.order_id == SalesOrder.id)
                      .where(SOLine.product_id == product_id, SalesOrder.warehouse_id == warehouse_id,
                             SalesOrder.status == "confirmed"))
    return Decimal(total or 0)


def _note_alert(db: Session, alert: Alert):
    db.info.setdefault("new_alerts", []).append(alert.message)


def receive(db: Session, *, product_id: int, location_id: int, qty: Decimal, unit_cost: Decimal,
            lot_no: str | None = None, mfg_date: date | None = None, exp_date: date | None = None,
            doc_type: str = "GR", doc_id: int = 0, user_id: int | None = None,
            move_type: str = "RECEIPT") -> StockMovement:
    qty, unit_cost = Decimal(qty), Decimal(unit_cost)
    if qty <= 0:
        raise StockError("BAD_QTY", "จำนวนต้องมากกว่า 0")
    product = db.get(Product, product_id, with_for_update=True)
    if product is None:
        raise StockError("NOT_FOUND", "ไม่พบสินค้า")
    if db.get(Location, location_id) is None:
        raise StockError("NOT_FOUND", "ไม่พบตำแหน่งจัดเก็บ")
    lot = _get_or_make_lot(db, product, lot_no, mfg_date, exp_date)
    lot_id = lot.id if lot else None

    # moving average cost
    old_total = product_total(db, product_id)
    if old_total + qty > 0:
        product.cost_price = ((old_total * Decimal(product.cost_price or 0)) + qty * unit_cost) / (old_total + qty)

    bal = db.scalar(select(StockBalance).where(
        StockBalance.product_id == product_id, StockBalance.location_id == location_id,
        StockBalance.lot_id.is_(None) if lot_id is None else StockBalance.lot_id == lot_id).with_for_update())
    if bal is None:
        bal = StockBalance(product_id=product_id, location_id=location_id, lot_id=lot_id, qty=ZERO,
                           received_at=datetime.now())
        db.add(bal)
    bal.qty = Decimal(bal.qty) + qty
    mv = StockMovement(product_id=product_id, location_id=location_id, lot_id=lot_id, qty=qty, unit_cost=unit_cost,
                       move_type=move_type, doc_type=doc_type, doc_id=doc_id, balance_after=old_total + qty,
                       created_by=user_id, moved_at=datetime.now())
    db.add(mv)
    db.flush()
    return mv


def plan_issue(db: Session, product_id: int, qty: Decimal, warehouse_id: int | None = None,
               lock: bool = False, location_id: int | None = None, lot_id=ANY,
               held: dict[tuple, Decimal] | None = None) -> list[Pick]:
    """Choose lots: FEFO (earliest expiry first) for lots with an expiry date, then FIFO by receipt time.
    held: stock on each (location, lot) that belongs to someone else (open pick waves) and must not be taken."""
    qty = Decimal(qty)
    q = _balance_query(product_id, warehouse_id, location_id, lot_id)
    rows = list(db.scalars(q.with_for_update(of=StockBalance) if lock else q))
    held = held or {}
    free = {r.id: Decimal(r.qty) - held.get((r.location_id, r.lot_id), ZERO) for r in rows}
    held_total = sum((min(Decimal(r.qty), held.get((r.location_id, r.lot_id), ZERO)) for r in rows if Decimal(r.qty) > 0), ZERO)
    rows = [r for r in rows if free[r.id] > 0]
    far = date(9999, 12, 31)
    rows.sort(key=lambda b: ((b.lot.exp_date if b.lot and b.lot.exp_date else far), b.received_at, b.id))
    picks, left = [], qty
    for b in rows:
        if left <= 0:
            break
        take = min(free[b.id], left)
        picks.append(Pick(b.id, b.location_id, b.location.code, b.lot_id, b.lot.lot_no if b.lot else None,
                          b.lot.exp_date if b.lot else None, take))
        left -= take
    if left > 0 and not config.ALLOW_NEGATIVE_STOCK:
        have = qty - left
        msg = "สินค้าคงเหลือไม่พอ"
        if held_total > 0:
            msg += f" (อีก {held_total.normalize():f} ถูกจองให้รอบหยิบที่ยังหยิบไม่เสร็จ)"
        raise StockError("INSUFFICIENT_STOCK", msg,
                         {"product_id": product_id, "requested": f"{qty.normalize():f}", "available": f"{have.normalize():f}",
                          "held": f"{held_total.normalize():f}"})
    return picks


def issue(db: Session, *, product_id: int, qty: Decimal, warehouse_id: int | None = None, doc_type: str = "IS",
          doc_id: int = 0, user_id: int | None = None, move_type: str = "ISSUE",
          location_id: int | None = None, held: dict[tuple, Decimal] | None = None, lot_id=ANY) -> list[StockMovement]:
    qty = Decimal(qty)
    if qty <= 0:
        raise StockError("BAD_QTY", "จำนวนต้องมากกว่า 0")
    product = db.get(Product, product_id, with_for_update=True)
    if product is None:
        raise StockError("NOT_FOUND", "ไม่พบสินค้า")
    picks = plan_issue(db, product_id, qty, warehouse_id, lock=True, location_id=location_id, held=held, lot_id=lot_id)
    total = product_total(db, product_id)
    moves = []
    for p in picks:
        bal = db.get(StockBalance, p.balance_id)
        bal.qty = Decimal(bal.qty) - p.qty
        total -= p.qty
        mv = StockMovement(product_id=product_id, location_id=p.location_id, lot_id=p.lot_id, qty=-p.qty,
                           unit_cost=product.cost_price, move_type=move_type, doc_type=doc_type, doc_id=doc_id,
                           balance_after=total, created_by=user_id, moved_at=datetime.now())
        db.add(mv)
        moves.append(mv)
    db.flush()
    check_low_stock(db, product)
    return moves


def reverse(db: Session, doc_type: str, doc_id: int, user_id: int | None = None) -> int:
    """Cancel a confirmed document by writing opposite movements. Nothing is deleted."""
    moves = list(db.scalars(select(StockMovement).where(StockMovement.doc_type == doc_type,
                                                         StockMovement.doc_id == doc_id)))
    holds: dict[int, dict] = {}
    for m in moves:
        if Decimal(m.qty) > 0:  # undo a receipt: take the same lot back out of the same place
            bal = db.scalar(select(StockBalance).where(
                StockBalance.product_id == m.product_id, StockBalance.location_id == m.location_id,
                StockBalance.lot_id.is_(None) if m.lot_id is None else StockBalance.lot_id == m.lot_id
            ).with_for_update())
            if bal is None or Decimal(bal.qty) < Decimal(m.qty):
                raise StockError("CANNOT_CANCEL", "ยกเลิกไม่ได้ เพราะสินค้าจากเอกสารนี้ถูกจ่ายออกไปแล้ว")
            loc = db.get(Location, m.location_id)
            if m.product_id not in holds:
                holds[m.product_id] = wave_holds(db, m.product_id, loc.warehouse_id if loc else None)
            if Decimal(bal.qty) - holds[m.product_id].get((m.location_id, m.lot_id), ZERO) < Decimal(m.qty):
                raise StockError("CANNOT_CANCEL", "ยกเลิกไม่ได้ เพราะสินค้าจากเอกสารนี้ถูกจองให้รอบหยิบอยู่ "
                                                  "ยกเลิกรอบหยิบนั้นก่อน")
            bal.qty = Decimal(bal.qty) - Decimal(m.qty)
        else:
            bal = db.scalar(select(StockBalance).where(
                StockBalance.product_id == m.product_id, StockBalance.location_id == m.location_id,
                StockBalance.lot_id.is_(None) if m.lot_id is None else StockBalance.lot_id == m.lot_id
            ).with_for_update())
            bal.qty = Decimal(bal.qty) - Decimal(m.qty)
        db.flush()
        db.add(StockMovement(product_id=m.product_id, location_id=m.location_id, lot_id=m.lot_id, qty=-m.qty,
                             unit_cost=m.unit_cost, move_type="REVERSAL", doc_type=doc_type, doc_id=doc_id,
                             balance_after=product_total(db, m.product_id), created_by=user_id,
                             moved_at=datetime.now()))
    db.flush()
    return len(moves)


def check_low_stock(db: Session, product: Product) -> Alert | None:
    total = product_total(db, product.id)
    if Decimal(product.reorder_point or 0) > 0 and total <= Decimal(product.reorder_point):
        open_alert = db.scalar(select(Alert).where(Alert.type == "low_stock", Alert.product_id == product.id,
                                                   Alert.is_read.is_(False)))
        if open_alert is None:
            a = Alert(type="low_stock", product_id=product.id,
                      message=f"{product.name} เหลือ {total.normalize():f} ต่ำกว่าจุดสั่งซื้อ {Decimal(product.reorder_point).normalize():f}")
            db.add(a)
            _note_alert(db, a)
            return a
    return None


def scan_expiry(db: Session, today: date, warn_days: int = config.EXPIRY_WARN_DAYS) -> int:
    """Daily job: alert for lots in stock that expire within warn_days."""
    limit = date.fromordinal(today.toordinal() + warn_days)
    rows = db.execute(select(StockBalance, Lot, Product).join(Lot, StockBalance.lot_id == Lot.id).join(
        Product, StockBalance.product_id == Product.id).where(StockBalance.qty > 0, Lot.exp_date.is_not(None),
                                                              Lot.exp_date <= limit)).all()
    made = 0
    for bal, lot, product in rows:
        exists = db.scalar(select(Alert).where(Alert.type == "near_expiry", Alert.lot_id == lot.id,
                                               Alert.is_read.is_(False)))
        if exists is None:
            days = (lot.exp_date - today).days
            when = "หมดอายุแล้ว" if days < 0 else f"หมดอายุใน {days} วัน"
            a = Alert(type="near_expiry", product_id=product.id, lot_id=lot.id,
                      message=f"{product.name} ล็อต {lot.lot_no} {when}")
            db.add(a)
            _note_alert(db, a)
            made += 1
    db.flush()
    return made


def _add_to_bin(db: Session, product_id: int, location_id: int, lot_id: int | None, qty: Decimal,
                received_at: datetime | None = None) -> StockBalance:
    bal = db.scalar(select(StockBalance).where(
        StockBalance.product_id == product_id, StockBalance.location_id == location_id,
        StockBalance.lot_id.is_(None) if lot_id is None else StockBalance.lot_id == lot_id).with_for_update())
    if bal is None:
        bal = StockBalance(product_id=product_id, location_id=location_id, lot_id=lot_id, qty=ZERO,
                           received_at=received_at or datetime.now())
        db.add(bal)
    bal.qty = Decimal(bal.qty or 0) + qty
    return bal


def move_stock(db: Session, *, product_id: int, qty: Decimal, to_location_id: int, warehouse_id: int | None = None,
               from_location_id: int | None = None, doc_type: str = "TR", doc_id: int = 0, user_id: int | None = None,
               out_type: str = "TRANSFER_OUT", in_type: str = "TRANSFER_IN", lot_id=ANY,
               held: dict[tuple, Decimal] | None = None) -> list[StockMovement]:
    """Move stock between bins or warehouses. Lots and the receipt date go with the goods; cost does not change."""
    qty = Decimal(qty)
    if qty <= 0:
        raise StockError("BAD_QTY", "จำนวนต้องมากกว่า 0")
    product = db.get(Product, product_id, with_for_update=True)
    if product is None:
        raise StockError("NOT_FOUND", "ไม่พบสินค้า")
    if db.get(Location, to_location_id) is None:
        raise StockError("NOT_FOUND", "ไม่พบตำแหน่งปลายทาง")
    if from_location_id == to_location_id:
        raise StockError("SAME_LOCATION", "ตำแหน่งต้นทางและปลายทางต้องไม่ซ้ำกัน")
    picks = plan_issue(db, product_id, qty, warehouse_id, lock=True, location_id=from_location_id, lot_id=lot_id,
                       held=held)
    total = product_total(db, product_id)
    moves = []
    for p in picks:
        src = db.get(StockBalance, p.balance_id)
        src.qty = Decimal(src.qty) - p.qty
        moves.append(StockMovement(product_id=product_id, location_id=p.location_id, lot_id=p.lot_id, qty=-p.qty,
                                   unit_cost=product.cost_price, move_type=out_type, doc_type=doc_type, doc_id=doc_id,
                                   balance_after=total - p.qty, created_by=user_id, moved_at=datetime.now()))
        _add_to_bin(db, product_id, to_location_id, p.lot_id, p.qty, src.received_at)
        moves.append(StockMovement(product_id=product_id, location_id=to_location_id, lot_id=p.lot_id, qty=p.qty,
                                   unit_cost=product.cost_price, move_type=in_type, doc_type=doc_type, doc_id=doc_id,
                                   balance_after=total, created_by=user_id, moved_at=datetime.now()))
    db.add_all(moves)
    db.flush()
    return moves


def adjust(db: Session, *, product_id: int, location_id: int, lot_id: int | None, delta: Decimal,
           doc_type: str = "CNT", doc_id: int = 0, user_id: int | None = None) -> StockMovement | None:
    """Correct one bin after a stock count. The ledger keeps the difference as an ADJUST movement."""
    delta = Decimal(delta)
    if delta == 0:
        return None
    product = db.get(Product, product_id, with_for_update=True)
    if product is None:
        raise StockError("NOT_FOUND", "ไม่พบสินค้า")
    if delta < 0:
        bal = db.scalar(select(StockBalance).where(
            StockBalance.product_id == product_id, StockBalance.location_id == location_id,
            StockBalance.lot_id.is_(None) if lot_id is None else StockBalance.lot_id == lot_id).with_for_update())
        if bal is None or Decimal(bal.qty) < -delta:
            raise StockError("INSUFFICIENT_STOCK", "ยอดในตำแหน่งนี้เปลี่ยนไประหว่างนับ กรุณาเปิดรอบนับใหม่")
        bal.qty = Decimal(bal.qty) + delta
    else:
        _add_to_bin(db, product_id, location_id, lot_id, delta)
    db.flush()
    mv = StockMovement(product_id=product_id, location_id=location_id, lot_id=lot_id, qty=delta,
                       unit_cost=product.cost_price, move_type="ADJUST", doc_type=doc_type, doc_id=doc_id,
                       balance_after=product_total(db, product_id), created_by=user_id, moved_at=datetime.now())
    db.add(mv)
    db.flush()
    if delta < 0:
        check_low_stock(db, product)
    return mv


def get_or_make_lot(db: Session, product: Product, lot_no: str | None, exp: date | None = None):
    return _get_or_make_lot(db, product, lot_no, None, exp)


def lock_products(db: Session, product_ids) -> None:
    """Lock every product a request will change, always in id order, before anything else.

    Without this, two documents touching the same products in a different order (or a sale and a
    receipt of the same product, whose new lines already hold a key-share lock on it) can deadlock."""
    ids = sorted({int(i) for i in product_ids if i is not None})
    if ids:
        list(db.scalars(select(Product.id).where(Product.id.in_(ids)).order_by(Product.id).with_for_update()))
