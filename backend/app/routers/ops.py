"""Phase 2: transfers between bins/warehouses, stock counts with adjustments, and putaway suggestions."""
from datetime import datetime
from decimal import Decimal

from fastapi import APIRouter, Depends, Header, HTTPException
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .. import schemas, security
from ..db import get_db
from ..models import (Location, Product, StockBalance, StockCount, StockCountLine, StockMovement, Transfer,
                      TransferLine, User, Warehouse)
from ..services import audit, commit_once, dec, idem_lookup, idem_save, next_doc_no
from ..stock_engine import StockError, adjust, get_or_make_lot, lock_products, move_stock, reverse, wave_holds

router = APIRouter()


def err(status: int, code: str, message: str, details: dict | None = None):
    raise HTTPException(status, {"code": code, "message": message, "details": details or {}})


def _loc(db: Session, lid: int | None) -> Location | None:
    return db.get(Location, lid) if lid else None


# ---------- transfers ----------
def transfer_out(db: Session, t: Transfer) -> dict:
    whs = {w.id: w for w in db.scalars(select(Warehouse))}
    return {"id": t.id, "doc_no": t.doc_no, "status": t.status, "note": t.note,
            "from_warehouse": whs[t.from_warehouse_id].name, "to_warehouse": whs[t.to_warehouse_id].name,
            "from_warehouse_id": t.from_warehouse_id, "to_warehouse_id": t.to_warehouse_id,
            "created_at": t.created_at.isoformat() if t.created_at else None,
            "lines": [{"id": l.id, "product_id": l.product_id, "sku": l.product.sku, "name": l.product.name,
                       "qty": dec(l.qty), "from_location": (_loc(db, l.from_location_id).code if l.from_location_id
                                                            else "อัตโนมัติ (FEFO)"),
                       "to_location": _loc(db, l.to_location_id).code} for l in t.lines]}


@router.get("/transfers")
def list_transfers(db: Session = Depends(get_db), user: User = Depends(security.need("stock.view"))):
    return [transfer_out(db, t) for t in db.scalars(select(Transfer).order_by(Transfer.id.desc()).limit(100))
            if security.can_use_warehouse(user, t.from_warehouse_id) or security.can_use_warehouse(user, t.to_warehouse_id)]


def _check_transfer(db: Session, body: schemas.TransferIn):
    for l in body.lines:
        to = _loc(db, l.to_location_id)
        if to is None or to.warehouse_id != body.to_warehouse_id:
            err(422, "BAD_LOCATION", "ตำแหน่งปลายทางต้องอยู่ในคลังปลายทาง")
        if to.kind != "bin":
            err(422, "BAD_LOCATION", "โอนเข้าจุดแพ็กของไม่ได้ จุดแพ็กใช้เฉพาะของที่หยิบตามใบสั่งขาย")
        if not to.is_active:
            err(422, "BAD_LOCATION", f"ตำแหน่ง {to.code} ปิดใช้งานแล้ว")
        if l.from_location_id:
            fr = _loc(db, l.from_location_id)
            if fr is None or fr.warehouse_id != body.from_warehouse_id:
                err(422, "BAD_LOCATION", "ตำแหน่งต้นทางต้องอยู่ในคลังต้นทาง")
            if fr.kind != "bin":
                err(422, "BAD_LOCATION", "ย้ายของออกจากจุดแพ็กไม่ได้ ของนั้นเป็นของใบสั่งขายที่หยิบแล้ว")
        if l.from_location_id == l.to_location_id:
            err(422, "SAME_LOCATION", "ตำแหน่งต้นทางและปลายทางต้องไม่ซ้ำกัน")
        if not db.get(Product, l.product_id):
            err(404, "NOT_FOUND", "ไม่พบสินค้า")


def _confirm_transfer(db: Session, t: Transfer, user: User):
    lock_products(db, [l.product_id for l in t.lines])
    if t.from_warehouse_id != t.to_warehouse_id:
        # goods leaving the warehouse must not be the ones promised to its confirmed orders or open waves
        from .documents import _free_for_counter
        need: dict[int, Decimal] = {}
        for l in t.lines:
            need[l.product_id] = need.get(l.product_id, Decimal(0)) + Decimal(l.qty)
        for pid, q in need.items():
            free, held = _free_for_counter(db, pid, t.from_warehouse_id)
            if free < q and held > 0:
                db.rollback()
                err(409, "RESERVED", f"{db.get(Product, pid).name} โอนออกได้อีก {dec(max(free, Decimal(0)))} เพราะอีก "
                                     f"{dec(held)} ถูกจองให้ใบสั่งขายหรือรอบหยิบไว้แล้ว",
                    {"product_id": pid, "available": dec(max(free, Decimal(0))), "held": dec(held)})
    try:
        for l in t.lines:
            move_stock(db, product_id=l.product_id, qty=l.qty, to_location_id=l.to_location_id,
                       held=wave_holds(db, l.product_id, t.from_warehouse_id),
                       warehouse_id=t.from_warehouse_id, from_location_id=l.from_location_id, doc_type="TR",
                       doc_id=t.id, user_id=user.id)
    except StockError as e:
        db.rollback()
        err(409, e.code, e.message, e.details)
    t.status, t.confirmed_at = "confirmed", datetime.now()
    audit(db, user.id, "confirm", "transfer", t.id, after={"doc_no": t.doc_no})


@router.post("/transfers")
def create_transfer(body: schemas.TransferIn, confirm: bool = False, db: Session = Depends(get_db),
                    idem: str | None = Header(None, alias="Idempotency-Key"),
                    user: User = Depends(security.need("transfer.create"))):
    done = idem_lookup(db, idem, "transfer", user.id)
    if done:
        return transfer_out(db, db.get(Transfer, done))
    security.check_warehouse(user, body.from_warehouse_id, body.to_warehouse_id)
    _check_transfer(db, body)
    if confirm:
        lock_products(db, [l.product_id for l in body.lines])
    t = Transfer(doc_no=next_doc_no(db, "TR"), from_warehouse_id=body.from_warehouse_id,
                 to_warehouse_id=body.to_warehouse_id, note=body.note, created_by=user.id,
                 lines=[TransferLine(**l.model_dump()) for l in body.lines])
    db.add(t)
    db.flush()
    audit(db, user.id, "create", "transfer", t.id, after={"doc_no": t.doc_no, "lines": len(body.lines)})
    if confirm:
        _confirm_transfer(db, t, user)
    idem_save(db, idem, "transfer", t.id, user.id)
    twin = commit_once(db, idem, "transfer", user.id)
    return transfer_out(db, db.get(Transfer, twin) if twin else t)


@router.post("/transfers/{tid}/confirm")
def confirm_transfer(tid: int, db: Session = Depends(get_db), user: User = Depends(security.need("transfer.create"))):
    t = db.get(Transfer, tid, with_for_update=True) or err(404, "NOT_FOUND", "ไม่พบใบโอนย้าย")
    security.check_warehouse(user, t.from_warehouse_id, t.to_warehouse_id)
    if t.status != "draft":
        err(409, "BAD_STATUS", f"ใบโอนย้ายนี้อยู่ในสถานะ {t.status} แล้ว")
    _confirm_transfer(db, t, user)
    db.commit()
    return transfer_out(db, t)


@router.post("/transfers/{tid}/cancel")
def cancel_transfer(tid: int, db: Session = Depends(get_db), user: User = Depends(security.need("doc.cancel"))):
    t = db.get(Transfer, tid, with_for_update=True) or err(404, "NOT_FOUND", "ไม่พบใบโอนย้าย")
    security.check_warehouse(user, t.from_warehouse_id, t.to_warehouse_id)
    if t.status == "cancelled":
        err(409, "BAD_STATUS", "ใบโอนย้ายนี้ถูกยกเลิกแล้ว")
    try:
        if t.status == "confirmed":
            lock_products(db, [l.product_id for l in t.lines])
            reverse(db, "TR", t.id, user.id)
    except StockError as e:
        db.rollback()
        err(409, e.code, e.message)
    before, t.status = t.status, "cancelled"
    audit(db, user.id, "cancel", "transfer", t.id, before={"status": before}, after={"status": "cancelled"})
    db.commit()
    return transfer_out(db, t)


# ---------- putaway ----------
@router.get("/putaway/suggest")
def putaway_suggest(product_id: int, warehouse_id: int, db: Session = Depends(get_db),
                    _: User = Depends(security.need("stock.view"))):
    """Suggest a bin: where this product already sits (most stock), else the first empty bin on the route."""
    rows = db.execute(select(Location, func.sum(StockBalance.qty)).join(StockBalance, StockBalance.location_id == Location.id)
                      .where(Location.warehouse_id == warehouse_id, Location.kind == "bin",
                             StockBalance.product_id == product_id, StockBalance.qty > 0)
                      .group_by(Location.id).order_by(func.sum(StockBalance.qty).desc())).all()
    if rows:
        loc, qty = rows[0]
        return {"location_id": loc.id, "code": loc.code, "reason": f"มีสินค้านี้อยู่แล้ว {dec(qty)}"}
    used = select(StockBalance.location_id).where(StockBalance.qty > 0)
    empty = db.scalar(select(Location).where(Location.warehouse_id == warehouse_id, Location.kind == "bin",
                                             Location.id.not_in(used)).order_by(Location.pick_sequence))
    if empty:
        return {"location_id": empty.id, "code": empty.code, "reason": "ตำแหน่งว่างที่ใกล้ที่สุด"}
    first = db.scalar(select(Location).where(Location.warehouse_id == warehouse_id, Location.kind == "bin")
                      .order_by(Location.pick_sequence))
    return {"location_id": first.id if first else None, "code": first.code if first else None,
            "reason": "ไม่มีตำแหน่งว่าง ใช้ตำแหน่งแรก"}


# ---------- stock counts ----------
def count_out(db: Session, c: StockCount, user: User) -> dict:
    show = "count.manage" in user.permission_codes  # blind count: staff do not see the system qty
    wh = db.get(Warehouse, c.warehouse_id)
    lines = []
    for l in c.lines:
        diff = None if l.counted_qty is None else Decimal(l.counted_qty) - Decimal(l.expected_qty)
        lines.append({"id": l.id, "product_id": l.product_id, "sku": l.product.sku, "name": l.product.name,
                      "unit": l.product.unit.name, "location_id": l.location_id, "location": l.location.code,
                      "lot_no": l.lot.lot_no if l.lot else None,
                      "exp_date": l.lot.exp_date.isoformat() if l.lot and l.lot.exp_date else None,
                      "expected_qty": dec(l.expected_qty) if show else None,
                      "counted_qty": None if l.counted_qty is None else dec(l.counted_qty),
                      "diff": dec(diff) if show and diff is not None else None,
                      "value_diff": (dec((diff * Decimal(l.product.cost_price or 0)).quantize(Decimal("0.01")))
                                     if show and diff is not None and "cost.view" in user.permission_codes else None)})
    counted = [l for l in c.lines if l.counted_qty is not None]
    match = [l for l in counted if Decimal(l.counted_qty) == Decimal(l.expected_qty)]
    return {"id": c.id, "doc_no": c.doc_no, "status": c.status, "warehouse_id": c.warehouse_id, "warehouse": wh.name,
            "zone": c.zone, "note": c.note, "created_at": c.created_at.isoformat() if c.created_at else None,
            "posted_at": c.posted_at.isoformat() if c.posted_at else None,
            "total_lines": len(c.lines), "counted_lines": len(counted),
            "accuracy": round(100 * len(match) / len(counted), 1) if counted and show else None,
            "show_expected": show, "lines": lines}


@router.get("/counts")
def list_counts(db: Session = Depends(get_db), user: User = Depends(security.need("count.enter"))):
    rows = db.scalars(select(StockCount).order_by(StockCount.id.desc()).limit(50))
    return [{k: v for k, v in count_out(db, c, user).items() if k != "lines"} for c in rows
            if security.can_use_warehouse(user, c.warehouse_id)]


def _count(db: Session, cid: int, user: User, lock: bool = False) -> StockCount:
    c = db.get(StockCount, cid, with_for_update=lock)
    if c is None:
        err(404, "NOT_FOUND", "ไม่พบรอบตรวจนับ")
    security.check_warehouse(user, c.warehouse_id)
    return c


@router.get("/counts/{cid}")
def get_count(cid: int, db: Session = Depends(get_db), user: User = Depends(security.need("count.enter"))):
    return count_out(db, _count(db, cid, user), user)


@router.post("/counts")
def open_count(body: schemas.CountIn, db: Session = Depends(get_db), user: User = Depends(security.need("count.manage"))):
    security.check_warehouse(user, body.warehouse_id)
    zone = body.zone or None
    for other in db.scalars(select(StockCount).where(StockCount.warehouse_id == body.warehouse_id,
                                                     StockCount.status == "open")):
        if other.zone is None or zone is None or other.zone == zone:
            err(409, "COUNT_OPEN", f"มีรอบนับ {other.doc_no} ที่ยังเปิดอยู่ในพื้นที่นี้ ปิดหรือยกเลิกรอบนั้นก่อน")
    q = (select(StockBalance).join(Location, StockBalance.location_id == Location.id)
         .where(Location.warehouse_id == body.warehouse_id, Location.kind == "bin", StockBalance.qty != 0))
    if body.zone:
        q = q.where(Location.zone == body.zone)
    bals = sorted(db.scalars(q), key=lambda b: (b.location.pick_sequence, b.location.code, b.product.sku))
    if not bals:
        err(422, "NOTHING_TO_COUNT", "ไม่มีสินค้าในพื้นที่ที่เลือก")
    c = StockCount(doc_no=next_doc_no(db, "CNT"), warehouse_id=body.warehouse_id, zone=body.zone or None,
                   note=body.note, created_by=user.id,
                   lines=[StockCountLine(product_id=b.product_id, location_id=b.location_id, lot_id=b.lot_id,
                                         expected_qty=b.qty) for b in bals])
    db.add(c)
    db.flush()
    audit(db, user.id, "create", "count", c.id, after={"doc_no": c.doc_no, "lines": len(bals)})
    db.commit()
    return count_out(db, c, user)


@router.post("/counts/{cid}/entries")
def enter_counts(cid: int, body: schemas.CountEntries, db: Session = Depends(get_db),
                 user: User = Depends(security.need("count.enter"))):
    c = _count(db, cid, user, lock=True)
    if c.status != "open":
        err(409, "BAD_STATUS", "รอบตรวจนับนี้ปิดแล้ว")
    by_id = {l.id: l for l in c.lines}
    for e in body.entries:
        if e.line_id:
            line = by_id.get(e.line_id) or err(404, "NOT_FOUND", "ไม่พบรายการในรอบนับนี้")
        else:  # something on the shelf that the system did not expect
            if not (e.product_id and e.location_id):
                err(422, "BAD_ENTRY", "รายการใหม่ต้องระบุสินค้าและตำแหน่ง")
            loc = db.get(Location, e.location_id)
            if loc is None or loc.warehouse_id != c.warehouse_id or loc.kind != "bin":
                err(422, "BAD_LOCATION", "ตำแหน่งต้องเป็นชั้นวางในคลังที่กำลังนับ (ไม่ใช่จุดแพ็ก)")
            product = db.get(Product, e.product_id) or err(404, "NOT_FOUND", "ไม่พบสินค้า")
            try:
                lot = get_or_make_lot(db, product, e.lot_no, e.exp_date)
            except StockError as ex:
                err(422, ex.code, ex.message)
            lot_id = lot.id if lot else None
            line = next((l for l in c.lines if l.product_id == e.product_id and l.location_id == e.location_id
                         and l.lot_id == lot_id), None)
            if line is None:
                line = StockCountLine(product_id=e.product_id, location_id=e.location_id, lot_id=lot_id,
                                      expected_qty=Decimal(0))
                c.lines.append(line)
        line.counted_qty, line.counted_by, line.counted_at = e.counted_qty, user.id, datetime.now()
    db.flush()
    audit(db, user.id, "count", "count", c.id, after={"entries": len(body.entries)})
    db.commit()
    db.refresh(c)
    return count_out(db, c, user)


@router.post("/counts/{cid}/post")
def post_count(cid: int, db: Session = Depends(get_db), user: User = Depends(security.need("count.manage"))):
    """Close the count and write ADJUST movements for every difference. Lines not counted are left as they are."""
    c = _count(db, cid, user, lock=True)
    if c.status != "open":
        err(409, "BAD_STATUS", "รอบตรวจนับนี้ปิดแล้ว")
    counted = [l for l in c.lines if l.counted_qty is not None]
    if not counted:
        err(422, "NOTHING_COUNTED", "ยังไม่ได้บันทึกยอดนับเลย")
    changed = 0
    lock_products(db, [l.product_id for l in counted])
    try:
        for l in counted:
            bal = db.scalar(select(StockBalance).where(
                StockBalance.product_id == l.product_id, StockBalance.location_id == l.location_id,
                StockBalance.lot_id.is_(None) if l.lot_id is None else StockBalance.lot_id == l.lot_id))
            now_qty = Decimal(bal.qty) if bal else Decimal(0)
            # the shelf held counted_qty when it was counted; keep any movement made after that moment
            after = db.scalar(select(func.coalesce(func.sum(StockMovement.qty), 0)).where(
                StockMovement.product_id == l.product_id, StockMovement.location_id == l.location_id,
                StockMovement.lot_id.is_(None) if l.lot_id is None else StockMovement.lot_id == l.lot_id,
                StockMovement.moved_at > (l.counted_at or c.created_at))) or 0
            target = max(Decimal(l.counted_qty) + Decimal(after), Decimal(0))
            delta = target - now_qty
            if adjust(db, product_id=l.product_id, location_id=l.location_id, lot_id=l.lot_id, delta=delta,
                      doc_type="CNT", doc_id=c.id, user_id=user.id):
                changed += 1
    except StockError as e:
        db.rollback()
        err(409, e.code, e.message)
    c.status, c.posted_at = "posted", datetime.now()
    audit(db, user.id, "post", "count", c.id, after={"doc_no": c.doc_no, "adjusted": changed})
    db.commit()
    return count_out(db, c, user)


@router.post("/counts/{cid}/cancel")
def cancel_count(cid: int, db: Session = Depends(get_db), user: User = Depends(security.need("count.manage"))):
    c = _count(db, cid, user, lock=True)
    if c.status != "open":
        err(409, "BAD_STATUS", "ยกเลิกได้เฉพาะรอบที่ยังเปิดอยู่")
    c.status = "cancelled"
    audit(db, user.id, "cancel", "count", c.id)
    db.commit()
    return count_out(db, c, user)
