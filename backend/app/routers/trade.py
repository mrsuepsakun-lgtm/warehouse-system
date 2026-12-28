"""Phase 3: suppliers and purchase orders, customers and sales orders, wave picking, packing and shipping.

Flow of a sales order:
  draft -> confirmed (stock checked) -> picking (in a wave) -> picked (goods moved to the PACK area)
  -> packed (boxes counted) -> shipped (stock leaves the PACK area as a SALE movement)
"""
from collections import defaultdict
from datetime import datetime
from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import schemas, security
from ..db import get_db
from ..models import (Customer, GoodsReceipt, GoodsReceiptLine, Location, PickTask, PickWave, POLine, Product,
                      PurchaseOrder, SalesOrder, SOLine, StockBalance, Supplier, User, Warehouse)
from ..services import audit, dec, next_doc_no
from ..stock_engine import StockError, issue, lock_products, move_stock, plan_issue, product_total, receive, wave_holds

router = APIRouter()


def err(status: int, code: str, message: str, details: dict | None = None):
    raise HTTPException(status, {"code": code, "message": message, "details": details or {}})


def _wh_name(db: Session, wid: int) -> str:
    w = db.get(Warehouse, wid)
    return w.name if w else "-"


# ---------- suppliers & customers ----------
def partner_out(p) -> dict:
    d = {k: getattr(p, k) for k in ("id", "code", "name", "phone", "is_active")}
    for k in ("email", "tax_id", "lead_days", "address"):
        if hasattr(p, k):
            d[k] = getattr(p, k)
    return d


def _crud(model, name: str, kind: str):
    @router.get(f"/{name}")
    def list_(db: Session = Depends(get_db), _: User = Depends(security.need("stock.view"))):
        return [partner_out(p) for p in db.scalars(select(model).order_by(model.code))]

    def save(db, user, body, obj=None):
        dup = db.scalar(select(model).where(model.code == body.code))
        if dup and (obj is None or dup.id != obj.id):
            err(409, "DUPLICATE_CODE", f"รหัส {body.code} มีอยู่แล้ว")
        obj = obj or model()
        for k, v in body.model_dump().items():
            setattr(obj, k, v)
        db.add(obj)
        db.flush()
        audit(db, user.id, "save", kind, obj.id, after=body.model_dump())
        db.commit()
        return partner_out(obj)

    schema = schemas.SupplierIn if kind == "supplier" else schemas.CustomerIn

    @router.post(f"/{name}")
    def create(body: schema, db: Session = Depends(get_db), user: User = Depends(security.need("partner.edit"))):
        return save(db, user, body)

    @router.put(f"/{name}/{{pid}}")
    def update(pid: int, body: schema, db: Session = Depends(get_db),
               user: User = Depends(security.need("partner.edit"))):
        return save(db, user, body, db.get(model, pid) or err(404, "NOT_FOUND", "ไม่พบข้อมูล"))


_crud(Supplier, "suppliers", "supplier")
_crud(Customer, "customers", "customer")


# ---------- purchase orders ----------
def po_out(db: Session, po: PurchaseOrder, user: User) -> dict:
    cost = "cost.view" in user.permission_codes
    total = sum(Decimal(l.qty) * Decimal(l.unit_cost) for l in po.lines)
    return {"id": po.id, "doc_no": po.doc_no, "status": po.status, "supplier_id": po.supplier_id,
            "supplier": po.supplier.name, "warehouse_id": po.warehouse_id, "warehouse": _wh_name(db, po.warehouse_id),
            "expected_date": po.expected_date.isoformat() if po.expected_date else None, "note": po.note,
            "created_at": po.created_at.isoformat() if po.created_at else None,
            "received_at": po.received_at.isoformat() if po.received_at else None,
            "total": dec(total.quantize(Decimal("0.01"))) if cost else None,
            "lines": [{"id": l.id, "product_id": l.product_id, "sku": l.product.sku, "name": l.product.name,
                       "unit": l.product.unit.name, "track_expiry": l.product.track_expiry,
                       "track_lot": l.product.track_lot, "qty": dec(l.qty),
                       "unit_cost": dec(l.unit_cost) if cost else None, "received_qty": dec(l.received_qty),
                       "open_qty": dec(Decimal(l.qty) - Decimal(l.received_qty))} for l in po.lines]}


@router.get("/purchase-orders")
def list_pos(status: str | None = None, db: Session = Depends(get_db), user: User = Depends(security.need("stock.view"))):
    q = select(PurchaseOrder).order_by(PurchaseOrder.id.desc()).limit(100)
    if status:
        q = q.where(PurchaseOrder.status == status)
    return [po_out(db, p, user) for p in db.scalars(q) if security.can_use_warehouse(user, p.warehouse_id)]


@router.get("/purchase-orders/suggest")
def suggest_po(warehouse_id: int | None = None, db: Session = Depends(get_db),
               user: User = Depends(security.need("po.create"))):
    """Products at or below their reorder point, grouped by usual supplier, minus what is already on order."""
    on_order = defaultdict(Decimal)
    for pl in db.scalars(select(POLine).join(PurchaseOrder).where(
            PurchaseOrder.status.in_(["draft", "approved", "partial"]))):
        on_order[pl.product_id] += Decimal(pl.qty) - Decimal(pl.received_qty)
    out = defaultdict(list)
    for p in db.scalars(select(Product).where(Product.is_active.is_(True), Product.reorder_point > 0)):
        have = product_total(db, p.id)
        if have + on_order[p.id] <= Decimal(p.reorder_point):
            qty = Decimal(p.reorder_qty or 0) or max(Decimal(p.reorder_point) * 2 - have, Decimal(1))
            out[p.supplier_id].append({"product_id": p.id, "sku": p.sku, "name": p.name, "unit": p.unit.name,
                                       "on_hand": dec(have), "reorder_point": dec(p.reorder_point),
                                       "on_order": dec(on_order[p.id]), "suggest_qty": dec(qty),
                                       "unit_cost": dec(p.cost_price) if "cost.view" in user.permission_codes else None})
    sups = {s.id: s for s in db.scalars(select(Supplier))}
    return [{"supplier_id": sid, "supplier": sups[sid].name if sid in sups else "ยังไม่กำหนดผู้ขาย", "items": items}
            for sid, items in out.items()]


@router.get("/purchase-orders/{pid}")
def get_po(pid: int, db: Session = Depends(get_db), user: User = Depends(security.need("stock.view"))):
    po = db.get(PurchaseOrder, pid)
    if po is None or not security.can_use_warehouse(user, po.warehouse_id):
        err(404, "NOT_FOUND", "ไม่พบใบสั่งซื้อ")
    return po_out(db, po, user)


@router.post("/purchase-orders")
def create_po(body: schemas.POIn, db: Session = Depends(get_db), user: User = Depends(security.need("po.create"))):
    security.check_warehouse(user, body.warehouse_id)
    if not db.get(Supplier, body.supplier_id):
        err(404, "NOT_FOUND", "ไม่พบผู้ขาย")
    lines = []
    for l in body.lines:
        p = db.get(Product, l.product_id) or err(404, "NOT_FOUND", "ไม่พบสินค้า")
        cost = l.unit_cost if l.unit_cost > 0 else Decimal(p.cost_price or 0)
        lines.append(POLine(product_id=l.product_id, qty=l.qty, unit_cost=cost))
    po = PurchaseOrder(doc_no=next_doc_no(db, "PO"), supplier_id=body.supplier_id, warehouse_id=body.warehouse_id,
                       expected_date=body.expected_date, note=body.note, created_by=user.id, lines=lines)
    db.add(po)
    db.flush()
    audit(db, user.id, "create", "po", po.id, after={"doc_no": po.doc_no, "lines": len(lines)})
    db.commit()
    return po_out(db, po, user)


@router.post("/purchase-orders/{pid}/approve")
def approve_po(pid: int, db: Session = Depends(get_db), user: User = Depends(security.need("po.approve"))):
    po = db.get(PurchaseOrder, pid, with_for_update=True) or err(404, "NOT_FOUND", "ไม่พบใบสั่งซื้อ")
    security.check_warehouse(user, po.warehouse_id)
    if po.status != "draft":
        err(409, "BAD_STATUS", "อนุมัติได้เฉพาะใบร่าง")
    po.status, po.approved_by = "approved", user.id
    audit(db, user.id, "approve", "po", po.id, after={"doc_no": po.doc_no})
    db.commit()
    return po_out(db, po, user)


@router.post("/purchase-orders/{pid}/cancel")
def cancel_po(pid: int, db: Session = Depends(get_db), user: User = Depends(security.need("po.approve"))):
    po = db.get(PurchaseOrder, pid, with_for_update=True) or err(404, "NOT_FOUND", "ไม่พบใบสั่งซื้อ")
    security.check_warehouse(user, po.warehouse_id)
    if po.status not in ("draft", "approved"):
        err(409, "BAD_STATUS", "ยกเลิกได้เฉพาะใบที่ยังไม่ได้รับของ ถ้ารับมาบางส่วนแล้วให้กดปิดใบแทน")
    po.status = "cancelled"
    audit(db, user.id, "cancel", "po", po.id)
    db.commit()
    return po_out(db, po, user)


@router.post("/purchase-orders/{pid}/close")
def close_po(pid: int, db: Session = Depends(get_db), user: User = Depends(security.need("po.approve"))):
    """Short-close a PO that was partly delivered: the supplier will not send the rest."""
    po = db.get(PurchaseOrder, pid, with_for_update=True) or err(404, "NOT_FOUND", "ไม่พบใบสั่งซื้อ")
    security.check_warehouse(user, po.warehouse_id)
    if po.status != "partial":
        err(409, "BAD_STATUS", "ปิดใบได้เฉพาะใบที่รับของมาบางส่วนแล้ว")
    po.status = "closed"
    audit(db, user.id, "close", "po", po.id, after={"doc_no": po.doc_no})
    db.commit()
    return po_out(db, po, user)


@router.post("/purchase-orders/{pid}/receive")
def receive_po(pid: int, body: schemas.POReceiveIn, db: Session = Depends(get_db),
               user: User = Depends(security.need("receipt.confirm"))):
    """Receive goods against an approved PO. Partial deliveries are fine; receiving more than ordered is not."""
    po = db.get(PurchaseOrder, pid, with_for_update=True) or err(404, "NOT_FOUND", "ไม่พบใบสั่งซื้อ")
    security.check_warehouse(user, po.warehouse_id)
    if po.status not in ("approved", "partial"):
        err(409, "BAD_STATUS", "รับของได้เฉพาะใบสั่งซื้อที่อนุมัติแล้ว")
    by_id = {l.id: l for l in po.lines}
    lock_products(db, [by_id[r.po_line_id].product_id for r in body.lines if r.po_line_id in by_id])
    gr = GoodsReceipt(doc_no=next_doc_no(db, "GR"), warehouse_id=po.warehouse_id, supplier_name=po.supplier.name,
                      po_id=po.id, note=body.note or f"รับตาม {po.doc_no}", created_by=user.id)
    db.add(gr)
    db.flush()
    try:
        for r in body.lines:
            pl = by_id.get(r.po_line_id) or err(404, "NOT_FOUND", "รายการไม่อยู่ในใบสั่งซื้อนี้")
            open_qty = Decimal(pl.qty) - Decimal(pl.received_qty)
            if r.qty > open_qty:
                err(409, "OVER_RECEIPT", f"{pl.product.name} รับเกินที่สั่ง (ค้างรับ {dec(open_qty)})")
            loc = db.get(Location, r.location_id)
            if loc is None or loc.warehouse_id != po.warehouse_id or loc.kind != "bin" or not loc.is_active:
                err(422, "BAD_LOCATION", "ตำแหน่งต้องเป็นชั้นวางในคลังของใบสั่งซื้อ (ไม่ใช่จุดแพ็ก)")
            gr.lines.append(GoodsReceiptLine(product_id=pl.product_id, location_id=r.location_id, qty=r.qty,
                                             unit_cost=pl.unit_cost, lot_no=r.lot_no, exp_date=r.exp_date,
                                             po_line_id=pl.id))
            receive(db, product_id=pl.product_id, location_id=r.location_id, qty=r.qty, unit_cost=pl.unit_cost,
                    lot_no=r.lot_no, exp_date=r.exp_date, doc_type="GR", doc_id=gr.id, user_id=user.id)
            pl.received_qty = Decimal(pl.received_qty) + r.qty
    except StockError as e:
        db.rollback()
        err(409, e.code, e.message, e.details)
    gr.status, gr.confirmed_at = "confirmed", datetime.now()
    full = all(Decimal(l.received_qty) >= Decimal(l.qty) for l in po.lines)
    po.status = "received" if full else "partial"
    if full:
        po.received_at = datetime.now()
    audit(db, user.id, "receive", "po", po.id, after={"doc_no": po.doc_no, "receipt": gr.doc_no})
    db.commit()
    out = po_out(db, po, user)
    out["receipt_no"] = gr.doc_no
    return out


# ---------- sales orders ----------
def so_out(db: Session, so: SalesOrder) -> dict:
    total = sum(Decimal(l.qty) * Decimal(l.unit_price) for l in so.lines)
    return {"id": so.id, "doc_no": so.doc_no, "status": so.status, "customer_id": so.customer_id,
            "customer": so.customer.name, "warehouse_id": so.warehouse_id, "warehouse": _wh_name(db, so.warehouse_id),
            "due_date": so.due_date.isoformat() if so.due_date else None, "note": so.note, "wave_id": so.wave_id,
            "boxes": so.boxes, "carrier": so.carrier, "tracking_no": so.tracking_no,
            "created_at": so.created_at.isoformat() if so.created_at else None,
            "shipped_at": so.shipped_at.isoformat() if so.shipped_at else None,
            "total": dec(total.quantize(Decimal("0.01"))),
            "lines": [{"id": l.id, "product_id": l.product_id, "sku": l.product.sku, "name": l.product.name,
                       "unit": l.product.unit.name, "qty": dec(l.qty), "unit_price": dec(l.unit_price)}
                      for l in so.lines]}


@router.get("/sales-orders")
def list_sos(status: str | None = None, db: Session = Depends(get_db), user: User = Depends(security.need("stock.view"))):
    q = select(SalesOrder).order_by(SalesOrder.id.desc()).limit(100)
    if status:
        q = q.where(SalesOrder.status.in_(status.split(",")))
    return [so_out(db, s) for s in db.scalars(q) if security.can_use_warehouse(user, s.warehouse_id)]


def _so(db: Session, sid: int, user: User, lock: bool = False) -> SalesOrder:
    so = db.get(SalesOrder, sid, with_for_update=lock)
    if so is None:
        err(404, "NOT_FOUND", "ไม่พบใบสั่งขาย")
    security.check_warehouse(user, so.warehouse_id)
    return so


@router.get("/sales-orders/{sid}")
def get_so(sid: int, db: Session = Depends(get_db), user: User = Depends(security.need("stock.view"))):
    return so_out(db, _so(db, sid, user))


@router.post("/sales-orders")
def create_so(body: schemas.SOIn, db: Session = Depends(get_db), user: User = Depends(security.need("so.create"))):
    security.check_warehouse(user, body.warehouse_id)
    if not db.get(Customer, body.customer_id):
        err(404, "NOT_FOUND", "ไม่พบลูกค้า")
    lines = []
    for l in body.lines:
        p = db.get(Product, l.product_id) or err(404, "NOT_FOUND", "ไม่พบสินค้า")
        lines.append(SOLine(product_id=p.id, qty=l.qty, unit_price=l.unit_price if l.unit_price > 0 else p.sale_price))
    so = SalesOrder(doc_no=next_doc_no(db, "OD"), customer_id=body.customer_id, warehouse_id=body.warehouse_id,
                    due_date=body.due_date, note=body.note, created_by=user.id, lines=lines)
    db.add(so)
    db.flush()
    audit(db, user.id, "create", "so", so.id, after={"doc_no": so.doc_no})
    db.commit()
    return so_out(db, so)


def _committed(db: Session, warehouse_id: int, exclude_id: int | None = None) -> dict[int, Decimal]:
    """Qty already promised: confirmed orders, plus stops of open waves that are not picked yet.
    Goods already picked sit in the PACK area, which is not counted as free stock anyway."""
    out = defaultdict(Decimal)
    for so in db.scalars(select(SalesOrder).where(SalesOrder.warehouse_id == warehouse_id,
                                                  SalesOrder.status == "confirmed")):
        if so.id != exclude_id:
            for l in so.lines:
                out[l.product_id] += Decimal(l.qty)
    for t in db.scalars(select(PickTask).join(PickWave, PickTask.wave_id == PickWave.id).where(
            PickWave.warehouse_id == warehouse_id, PickWave.status == "open", PickTask.picked.is_(False))):
        out[t.product_id] += Decimal(t.qty)
    return out


def _free_qty(db: Session, product_id: int, warehouse_id: int) -> Decimal:
    rows = db.scalars(select(StockBalance).join(Location, StockBalance.location_id == Location.id).where(
        StockBalance.product_id == product_id, Location.warehouse_id == warehouse_id, Location.kind == "bin"))
    return sum((Decimal(b.qty) for b in rows), Decimal(0))


@router.post("/sales-orders/{sid}/confirm")
def confirm_so(sid: int, db: Session = Depends(get_db), user: User = Depends(security.need("so.create"))):
    so = _so(db, sid, user, lock=True)
    security.check_warehouse(user, so.warehouse_id)
    if so.status != "draft":
        err(409, "BAD_STATUS", "ยืนยันได้เฉพาะใบร่าง")
    need = defaultdict(Decimal)
    for l in so.lines:
        need[l.product_id] += Decimal(l.qty)
    lock_products(db, list(need))   # same lock a counter sale takes, so the two cannot both pass the check
    committed = _committed(db, so.warehouse_id, so.id)
    short = []
    for pid, q in need.items():
        free = _free_qty(db, pid, so.warehouse_id) - committed[pid]
        if free < q:
            short.append(f"{db.get(Product, pid).name} (ว่าง {dec(max(free, Decimal(0)))})")
    if short:
        err(409, "INSUFFICIENT_STOCK", "สินค้าไม่พอสำหรับใบสั่งขายนี้: " + ", ".join(short))
    so.status = "confirmed"
    audit(db, user.id, "confirm", "so", so.id, after={"doc_no": so.doc_no})
    db.commit()
    return so_out(db, so)


@router.post("/sales-orders/{sid}/cancel")
def cancel_so(sid: int, db: Session = Depends(get_db), user: User = Depends(security.need("so.create"))):
    so = _so(db, sid, user, lock=True)
    security.check_warehouse(user, so.warehouse_id)
    if so.status not in ("draft", "confirmed"):
        err(409, "BAD_STATUS", "ยกเลิกได้เฉพาะก่อนเริ่มหยิบสินค้า ถ้าอยู่ในรอบหยิบแล้วให้ยกเลิกรอบหยิบก่อน")
    so.status = "cancelled"
    audit(db, user.id, "cancel", "so", so.id)
    db.commit()
    return so_out(db, so)


def _staging(db: Session, warehouse_id: int) -> Location:
    loc = db.scalar(select(Location).where(Location.warehouse_id == warehouse_id, Location.kind == "staging"))
    if loc is None:
        loc = Location(warehouse_id=warehouse_id, code="PACK", name="จุดแพ็กของ", kind="staging", pick_sequence=999)
        db.add(loc)
        db.flush()
    return loc


@router.post("/sales-orders/{sid}/pack")
def pack_so(sid: int, body: schemas.PackIn, db: Session = Depends(get_db), user: User = Depends(security.need("pick.run"))):
    so = _so(db, sid, user, lock=True)
    security.check_warehouse(user, so.warehouse_id)
    if so.status != "picked":
        err(409, "BAD_STATUS", "แพ็กได้หลังหยิบสินค้าครบแล้ว")
    so.status, so.boxes = "packed", body.boxes
    audit(db, user.id, "pack", "so", so.id, after={"boxes": body.boxes})
    db.commit()
    return so_out(db, so)


@router.post("/sales-orders/{sid}/ship")
def ship_so(sid: int, body: schemas.ShipIn, db: Session = Depends(get_db), user: User = Depends(security.need("pick.run"))):
    so = _so(db, sid, user, lock=True)
    security.check_warehouse(user, so.warehouse_id)
    if so.status != "packed":
        err(409, "BAD_STATUS", "ส่งของได้หลังแพ็กแล้ว")
    pack = _staging(db, so.warehouse_id)
    lock_products(db, [l.product_id for l in so.lines])
    try:
        for l in so.lines:
            issue(db, product_id=l.product_id, qty=l.qty, warehouse_id=so.warehouse_id, location_id=pack.id,
                  doc_type="SO", doc_id=so.id, user_id=user.id, move_type="SALE")
    except StockError as e:
        db.rollback()
        err(409, e.code, "ของที่จุดแพ็กไม่ครบ: " + e.message, e.details)
    so.status, so.carrier, so.tracking_no, so.shipped_at = "shipped", body.carrier, body.tracking_no, datetime.now()
    audit(db, user.id, "ship", "so", so.id, after={"doc_no": so.doc_no, "tracking_no": body.tracking_no})
    db.commit()
    return so_out(db, so)


# ---------- wave picking ----------
def wave_out(db: Session, w: PickWave) -> dict:
    orders = db.scalars(select(SalesOrder).where(SalesOrder.wave_id == w.id)).all()
    return {"id": w.id, "doc_no": w.doc_no, "status": w.status, "warehouse_id": w.warehouse_id,
            "warehouse": _wh_name(db, w.warehouse_id), "created_at": w.created_at.isoformat() if w.created_at else None,
            "orders": [{"id": o.id, "doc_no": o.doc_no, "customer": o.customer.name, "status": o.status} for o in orders],
            "picked": sum(1 for t in w.tasks if t.picked), "total": len(w.tasks),
            "tasks": [{"id": t.id, "seq": t.seq, "product_id": t.product_id, "sku": t.product.sku, "name": t.product.name,
                       "unit": t.product.unit.name, "location": t.location.code, "lot_no": t.lot.lot_no if t.lot else None,
                       "exp_date": t.lot.exp_date.isoformat() if t.lot and t.lot.exp_date else None,
                       "qty": dec(t.qty), "picked": t.picked} for t in w.tasks]}


@router.get("/waves")
def list_waves(db: Session = Depends(get_db), user: User = Depends(security.need("stock.view"))):
    return [{k: v for k, v in wave_out(db, w).items() if k != "tasks"}
            for w in db.scalars(select(PickWave).order_by(PickWave.id.desc()).limit(50))
            if security.can_use_warehouse(user, w.warehouse_id)]


def _wave(db: Session, wid: int, user: User, lock: bool = False) -> PickWave:
    w = db.get(PickWave, wid, with_for_update=lock)
    if w is None:
        err(404, "NOT_FOUND", "ไม่พบรอบหยิบ")
    security.check_warehouse(user, w.warehouse_id)
    return w


@router.get("/waves/{wid}")
def get_wave(wid: int, db: Session = Depends(get_db), user: User = Depends(security.need("stock.view"))):
    return wave_out(db, _wave(db, wid, user))


@router.post("/waves")
def create_wave(body: schemas.WaveIn, db: Session = Depends(get_db), user: User = Depends(security.need("pick.run"))):
    """Group confirmed orders into one picking trip. Lots are chosen FEFO and stops are sorted along the route."""
    # lock in id order so two people building waves at once cannot deadlock
    orders = [db.get(SalesOrder, i, with_for_update=True) for i in sorted(set(body.order_ids))]
    if any(o is None for o in orders):
        err(404, "NOT_FOUND", "ไม่พบใบสั่งขายบางใบ")
    whs = {o.warehouse_id for o in orders}
    if len(whs) != 1:
        err(422, "MIXED_WAREHOUSE", "ใบสั่งขายในรอบเดียวกันต้องมาจากคลังเดียวกัน")
    bad = [o.doc_no for o in orders if o.status != "confirmed"]
    if bad:
        err(409, "BAD_STATUS", "ใบสั่งขายต้องยืนยันแล้วและยังไม่อยู่ในรอบหยิบ: " + ", ".join(bad))
    wid = whs.pop()
    security.check_warehouse(user, wid)
    need = defaultdict(Decimal)
    lock_products(db, [l.product_id for o in orders for l in o.lines])
    for o in orders:
        for l in o.lines:
            need[l.product_id] += Decimal(l.qty)
    stops = []
    try:
        for pid, q in need.items():
            # skip stock that earlier open waves already plan to pick, so two waves never count on the same box
            for p in plan_issue(db, pid, q, wid, held=wave_holds(db, pid, wid)):
                loc = db.get(Location, p.location_id)
                stops.append((loc.pick_sequence, loc.code, pid, p))
    except StockError as e:
        err(409, e.code, "สินค้าในคลังไม่พอสำหรับรอบนี้", e.details)
    stops.sort(key=lambda s: (s[0], s[1]))
    wave = PickWave(doc_no=next_doc_no(db, "WV"), warehouse_id=wid, created_by=user.id,
                    tasks=[PickTask(seq=i + 1, product_id=pid, location_id=p.location_id, lot_id=p.lot_id, qty=p.qty)
                           for i, (_, _, pid, p) in enumerate(stops)])
    db.add(wave)
    db.flush()
    for o in orders:
        o.status, o.wave_id = "picking", wave.id
    audit(db, user.id, "create", "wave", wave.id, after={"doc_no": wave.doc_no, "orders": [o.doc_no for o in orders]})
    db.commit()
    return wave_out(db, wave)


@router.post("/waves/{wid}/tasks/{tid}/pick")
def pick_task(wid: int, tid: int, db: Session = Depends(get_db), user: User = Depends(security.need("pick.run"))):
    """Tick one stop: the goods move from the bin to the PACK area right away."""
    w = _wave(db, wid, user, lock=True)
    security.check_warehouse(user, w.warehouse_id)
    if w.status != "open":
        err(409, "BAD_STATUS", "รอบหยิบนี้ปิดแล้ว")
    t = next((t for t in w.tasks if t.id == tid), None) or err(404, "NOT_FOUND", "ไม่พบรายการหยิบ")
    if t.picked:
        return wave_out(db, w)
    pack = _staging(db, w.warehouse_id)
    try:
        move_stock(db, product_id=t.product_id, qty=t.qty, to_location_id=pack.id, warehouse_id=w.warehouse_id,
                   from_location_id=t.location_id, doc_type="WV", doc_id=w.id, user_id=user.id,
                   out_type="PICK_OUT", in_type="PICK_IN", lot_id=t.lot_id)
    except StockError as e:
        db.rollback()
        err(409, e.code, f"หยิบไม่ได้: ที่ {t.location.code} มีของล็อตนี้ไม่พอแล้ว ยกเลิกรอบหยิบนี้แล้วสร้างใหม่ได้",
            e.details)
    t.picked = True
    if all(x.picked for x in w.tasks):
        w.status, w.done_at = "done", datetime.now()
        for o in db.scalars(select(SalesOrder).where(SalesOrder.wave_id == w.id)):
            o.status = "picked"
    db.commit()
    return wave_out(db, w)


@router.post("/waves/{wid}/cancel")
def cancel_wave(wid: int, db: Session = Depends(get_db), user: User = Depends(security.need("pick.run"))):
    """Undo a wave: goods already picked go back from PACK to the bin and lot they came from,
    and the orders go back to "confirmed" so they can join a new wave or be cancelled."""
    w = _wave(db, wid, user, lock=True)
    security.check_warehouse(user, w.warehouse_id)
    if w.status == "cancelled":
        err(409, "BAD_STATUS", "รอบหยิบนี้ถูกยกเลิกแล้ว")
    orders = db.scalars(select(SalesOrder).where(SalesOrder.wave_id == w.id).order_by(SalesOrder.id)
                        .with_for_update()).all()
    late = [o.doc_no for o in orders if o.status not in ("picking", "picked")]
    if late:
        err(409, "BAD_STATUS", "ยกเลิกไม่ได้ เพราะมีใบสั่งขายที่แพ็กหรือส่งไปแล้ว: " + ", ".join(late))
    pack = _staging(db, w.warehouse_id)
    lock_products(db, [t.product_id for t in w.tasks if t.picked])
    try:
        for t in w.tasks:
            if t.picked:
                move_stock(db, product_id=t.product_id, qty=t.qty, to_location_id=t.location_id,
                           warehouse_id=w.warehouse_id, from_location_id=pack.id, doc_type="WV", doc_id=w.id,
                           user_id=user.id, out_type="PICK_OUT", in_type="PICK_IN", lot_id=t.lot_id)
                t.picked = False
    except StockError as e:
        db.rollback()
        err(409, e.code, "ของที่จุดแพ็กไม่ครบ คืนของกลับชั้นวางไม่ได้", e.details)
    for o in orders:
        o.status, o.wave_id = "confirmed", None
    w.status = "cancelled"
    audit(db, user.id, "cancel", "wave", w.id, after={"doc_no": w.doc_no, "orders": [o.doc_no for o in orders]})
    db.commit()
    return wave_out(db, w)
