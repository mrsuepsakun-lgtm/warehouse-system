"""Goods receipts and issues/sales. Stock changes only when a document is confirmed."""
from datetime import datetime
from decimal import Decimal

from fastapi import APIRouter, Depends, Header, HTTPException
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .. import schemas, security
from ..db import get_db
from ..models import GoodsReceipt, GoodsReceiptLine, Issue, IssueLine, Location, POLine, Product, PurchaseOrder, User
from ..services import audit, commit_once, idem_lookup, idem_save, next_doc_no
from ..stock_engine import ANY, StockError, issue, lock_products, order_holds, plan_issue, receive, reverse, wave_holds
from ..models import StockBalance

router = APIRouter()


def err(status: int, code: str, message: str, details: dict | None = None):
    raise HTTPException(status, {"code": code, "message": message, "details": details or {}})


def stock_error(e: StockError):
    err(409, e.code, e.message, e.details)


def check_bin(db: Session, location_id: int, warehouse_id: int):
    """A location typed in by a person must be a normal bin of the document's warehouse (not the PACK area)."""
    loc = db.get(Location, location_id)
    if loc is None or loc.warehouse_id != warehouse_id:
        err(422, "BAD_LOCATION", "ตำแหน่งจัดเก็บต้องอยู่ในคลังของเอกสาร")
    if loc.kind != "bin":
        err(422, "BAD_LOCATION", f"ตำแหน่ง {loc.code} เป็นจุดแพ็กของ ใช้รับหรือย้ายของเข้าไม่ได้")
    if not loc.is_active:
        err(422, "BAD_LOCATION", f"ตำแหน่ง {loc.code} ปิดใช้งานแล้ว")
    return loc


def visible(user: User, warehouse_id: int) -> bool:
    return security.can_use_warehouse(user, warehouse_id)


# ---------- receipts ----------
def receipt_out(gr: GoodsReceipt, user: User) -> schemas.ReceiptOut:
    out = schemas.ReceiptOut.model_validate(gr)
    if "cost.view" not in user.permission_codes:
        for l in out.lines:
            l.unit_cost = None
    return out


def _receipt_lines(db: Session, body: schemas.ReceiptIn, user: User) -> list[GoodsReceiptLine]:
    lines = []
    for l in body.lines:
        check_bin(db, l.location_id, body.warehouse_id)
        p = db.get(Product, l.product_id) or err(404, "NOT_FOUND", "ไม่พบสินค้า")
        data = l.model_dump()
        # without cost.view (or with no cost typed) the goods come in at today's average cost,
        # so staff cannot change the cost they are not allowed to see.
        # A customer return always comes back at today's average cost, so it never moves the cost.
        if data["unit_cost"] is None or "cost.view" not in user.permission_codes or body.kind == "RETURN":
            data["unit_cost"] = Decimal(p.cost_price or 0)
        lines.append(GoodsReceiptLine(**data))
    return lines


@router.get("/receipts", response_model=list[schemas.ReceiptOut])
def list_receipts(status: str | None = None, db: Session = Depends(get_db),
                  user: User = Depends(security.need("stock.view"))):
    stmt = select(GoodsReceipt).order_by(GoodsReceipt.id.desc()).limit(100)
    if status:
        stmt = stmt.where(GoodsReceipt.status == status)
    return [receipt_out(g, user) for g in db.scalars(stmt) if visible(user, g.warehouse_id)]


@router.get("/receipts/{rid}", response_model=schemas.ReceiptOut)
def get_receipt(rid: int, db: Session = Depends(get_db), user: User = Depends(security.need("stock.view"))):
    gr = db.get(GoodsReceipt, rid)
    if gr is None or not visible(user, gr.warehouse_id):
        err(404, "NOT_FOUND", "ไม่พบใบรับสินค้า")
    return receipt_out(gr, user)


def _new_receipt(db: Session, body: schemas.ReceiptIn, user: User) -> GoodsReceipt:
    return GoodsReceipt(doc_no=next_doc_no(db, "RT" if body.kind == "RETURN" else "GR"), kind=body.kind,
                        warehouse_id=body.warehouse_id, supplier_name=body.supplier_name, note=body.note,
                        created_by=user.id, lines=_receipt_lines(db, body, user))


@router.post("/receipts", response_model=schemas.ReceiptOut)
def create_receipt(body: schemas.ReceiptIn, db: Session = Depends(get_db),
                   user: User = Depends(security.need("receipt.create"))):
    security.check_warehouse(user, body.warehouse_id)
    gr = _new_receipt(db, body, user)
    db.add(gr)
    db.flush()
    audit(db, user.id, "create", "receipt", gr.id, after={"doc_no": gr.doc_no, "lines": len(body.lines)})
    db.commit()
    return receipt_out(gr, user)


def _confirm_receipt(db: Session, gr: GoodsReceipt, user: User):
    lock_products(db, [l.product_id for l in gr.lines])
    try:
        for l in gr.lines:
            receive(db, product_id=l.product_id, location_id=l.location_id, qty=l.qty, unit_cost=l.unit_cost,
                    lot_no=l.lot_no, mfg_date=l.mfg_date, exp_date=l.exp_date, doc_type="GR", doc_id=gr.id,
                    user_id=user.id, move_type="RETURN_IN" if gr.kind == "RETURN" else "RECEIPT")
    except StockError as e:
        db.rollback()
        stock_error(e)
    gr.status, gr.confirmed_at = "confirmed", datetime.now()
    audit(db, user.id, "confirm", "receipt", gr.id, after={"doc_no": gr.doc_no})


@router.post("/receipts/quick", response_model=schemas.ReceiptOut)
def quick_receipt(body: schemas.ReceiptIn, db: Session = Depends(get_db),
                  idem: str | None = Header(None, alias="Idempotency-Key"),
                  user: User = Depends(security.need("receipt.confirm"))):
    """Create and confirm in one step. Used by the app, including scans saved while offline."""
    done = idem_lookup(db, idem, "receipt.quick", user.id)
    if done:
        return receipt_out(db.get(GoodsReceipt, done), user)
    if "receipt.create" not in user.permission_codes:
        err(403, "FORBIDDEN", "คุณไม่มีสิทธิ์ทำรายการนี้")
    security.check_warehouse(user, body.warehouse_id)
    lock_products(db, [l.product_id for l in body.lines])
    gr = _new_receipt(db, body, user)
    db.add(gr)
    db.flush()
    _confirm_receipt(db, gr, user)
    idem_save(db, idem, "receipt.quick", gr.id, user.id)
    twin = commit_once(db, idem, "receipt.quick", user.id)
    return receipt_out(db.get(GoodsReceipt, twin) if twin else gr, user)


@router.post("/receipts/{rid}/confirm", response_model=schemas.ReceiptOut)
def confirm_receipt(rid: int, db: Session = Depends(get_db), idem: str | None = Header(None, alias="Idempotency-Key"),
                    user: User = Depends(security.need("receipt.confirm"))):
    kind = f"receipt.confirm.{rid}"
    if idem_lookup(db, idem, kind, user.id):
        return receipt_out(db.get(GoodsReceipt, rid), user)
    gr = db.get(GoodsReceipt, rid, with_for_update=True) or err(404, "NOT_FOUND", "ไม่พบใบรับสินค้า")
    security.check_warehouse(user, gr.warehouse_id)
    if gr.status != "draft":
        err(409, "BAD_STATUS", f"ใบรับสินค้านี้อยู่ในสถานะ {gr.status} แล้ว")
    _confirm_receipt(db, gr, user)
    idem_save(db, idem, kind, gr.id, user.id)
    commit_once(db, idem, kind, user.id)
    return receipt_out(gr, user)


@router.post("/receipts/{rid}/cancel", response_model=schemas.ReceiptOut)
def cancel_receipt(rid: int, db: Session = Depends(get_db), user: User = Depends(security.need("doc.cancel"))):
    gr = db.get(GoodsReceipt, rid, with_for_update=True) or err(404, "NOT_FOUND", "ไม่พบใบรับสินค้า")
    security.check_warehouse(user, gr.warehouse_id)
    if gr.status == "cancelled":
        err(409, "BAD_STATUS", "ใบรับสินค้านี้ถูกยกเลิกแล้ว")
    try:
        if gr.status == "confirmed":
            lock_products(db, [l.product_id for l in gr.lines])
            reverse(db, "GR", gr.id, user.id)
    except StockError as e:
        db.rollback()
        stock_error(e)
    before = gr.status
    gr.status = "cancelled"
    if before == "confirmed" and gr.po_id:
        undo_po_receipt(db, gr)
    audit(db, user.id, "cancel", "receipt", gr.id, before={"status": before}, after={"status": "cancelled"})
    db.commit()
    return receipt_out(gr, user)


def undo_po_receipt(db: Session, gr: GoodsReceipt):
    po = db.get(PurchaseOrder, gr.po_id, with_for_update=True)
    for l in gr.lines:
        if l.po_line_id:
            pl = db.get(POLine, l.po_line_id)
            pl.received_qty = max(Decimal(0), Decimal(pl.received_qty) - Decimal(l.qty))
    got = sum(Decimal(pl.received_qty) for pl in po.lines)
    if po.status != "closed":
        po.status = "approved" if got == 0 else "partial"
    po.received_at = None


# ---------- issues / sales ----------
@router.get("/issues", response_model=list[schemas.IssueOut])
def list_issues(status: str | None = None, db: Session = Depends(get_db),
                user: User = Depends(security.need("stock.view"))):
    stmt = select(Issue).order_by(Issue.id.desc()).limit(100)
    if status:
        stmt = stmt.where(Issue.status == status)
    return [d for d in db.scalars(stmt) if visible(user, d.warehouse_id)]


@router.get("/issues/{iid}", response_model=schemas.IssueOut)
def get_issue(iid: int, db: Session = Depends(get_db), user: User = Depends(security.need("stock.view"))):
    doc = db.get(Issue, iid)
    if doc is None or not visible(user, doc.warehouse_id):
        err(404, "NOT_FOUND", "ไม่พบเอกสาร")
    return doc


@router.post("/issues/preview-lots", response_model=list[schemas.PreviewLineOut])
def preview_lots(body: schemas.IssueIn, db: Session = Depends(get_db),
                 user: User = Depends(security.need("issue.create"))):
    security.check_warehouse(user, body.warehouse_id)
    out = []
    try:
        for l in body.lines:
            picks = plan_issue(db, l.product_id, l.qty, body.warehouse_id,
                               held=wave_holds(db, l.product_id, body.warehouse_id))
            out.append(schemas.PreviewLineOut(product_id=l.product_id, picks=[
                schemas.PickOut(location_code=p.location_code, lot_no=p.lot_no, exp_date=p.exp_date, qty=p.qty)
                for p in picks]))
    except StockError as e:
        stock_error(e)
    return out


ISSUE_PREFIX = {"SALE": "SO", "ISSUE": "IS", "RETURN": "RS", "WRITEOFF": "WO"}
ISSUE_PERM = {"RETURN": "po.create", "WRITEOFF": "stock.writeoff"}  # on top of issue.create


def check_issue_kind(user: User, body: schemas.IssueIn):
    need = ISSUE_PERM.get(body.type)
    if need and need not in user.permission_codes:
        err(403, "FORBIDDEN", "คุณไม่มีสิทธิ์ทำรายการนี้")
    if body.type == "WRITEOFF" and not body.reason:
        err(422, "NEED_REASON", "เลือกเหตุผลที่ตัดของ")


def _new_issue(db: Session, body: schemas.IssueIn, user: User) -> Issue:
    for l in body.lines:
        if not db.get(Product, l.product_id):
            err(404, "NOT_FOUND", "ไม่พบสินค้า")
        if l.location_id is not None or l.lot_id is not None:
            if body.type not in ("RETURN", "WRITEOFF"):
                err(422, "BAD_LINE", "เลือกล็อตเองได้เฉพาะการคืนผู้ขายและการตัดของเสีย")
            if l.location_id is not None:
                loc = db.get(Location, l.location_id)
                if loc is None or loc.warehouse_id != body.warehouse_id or loc.kind != "bin":
                    err(422, "BAD_LOCATION", "ตำแหน่งต้องเป็นชั้นวางในคลังของเอกสาร")
    return Issue(doc_no=next_doc_no(db, ISSUE_PREFIX[body.type]), type=body.type,
                 reason=body.reason if body.type == "WRITEOFF" else None,
                 warehouse_id=body.warehouse_id, customer_name=body.customer_name, note=body.note,
                 created_by=user.id, lines=[IssueLine(**l.model_dump()) for l in body.lines])


@router.post("/issues", response_model=schemas.IssueOut)
def create_issue(body: schemas.IssueIn, db: Session = Depends(get_db),
                 user: User = Depends(security.need("issue.create"))):
    security.check_warehouse(user, body.warehouse_id)
    check_issue_kind(user, body)
    doc = _new_issue(db, body, user)
    db.add(doc)
    db.flush()
    audit(db, user.id, "create", "issue", doc.id, after={"doc_no": doc.doc_no, "lines": len(body.lines)})
    db.commit()
    return doc


def _free_for_counter(db: Session, product_id: int, warehouse_id: int) -> tuple[Decimal, Decimal]:
    """Shelf stock a counter sale may take: everything on normal shelves, minus stock held for open pick waves
    and qty promised to confirmed sales orders that are not in a wave yet. Returns (free, held)."""
    on_shelf = db.scalar(select(func.coalesce(func.sum(StockBalance.qty), 0))
                         .join(Location, StockBalance.location_id == Location.id)
                         .where(StockBalance.product_id == product_id, Location.warehouse_id == warehouse_id,
                                Location.kind == "bin")) or 0
    held = order_holds(db, product_id, warehouse_id)
    for (loc_id, lot_id), q in wave_holds(db, product_id, warehouse_id).items():
        # a wave can only hold what is still in that bin (a count may have lowered it since)
        bal = db.scalar(select(StockBalance).where(
            StockBalance.product_id == product_id, StockBalance.location_id == loc_id,
            StockBalance.lot_id.is_(None) if lot_id is None else StockBalance.lot_id == lot_id))
        held += min(q, max(Decimal(bal.qty) if bal else Decimal(0), Decimal(0)))
    return Decimal(on_shelf) - held, held


def _confirm_issue(db: Session, doc: Issue, user: User):
    lock_products(db, [l.product_id for l in doc.lines])
    need: dict[int, Decimal] = {}
    for l in doc.lines:
        need[l.product_id] = need.get(l.product_id, Decimal(0)) + Decimal(l.qty)
    for pid, q in need.items():
        free, held = _free_for_counter(db, pid, doc.warehouse_id)
        if free < q and held > 0:
            db.rollback()
            p = db.get(Product, pid)
            err(409, "RESERVED", f"{p.name} ขายได้อีก {max(free, Decimal(0)).normalize():f} เพราะอีก {held.normalize():f} "
                                 "ถูกจองให้ใบสั่งขายหรือรอบหยิบไว้แล้ว",
                {"product_id": pid, "requested": f"{q.normalize():f}", "available": f"{max(free, Decimal(0)).normalize():f}",
                 "held": f"{held.normalize():f}"})
    try:
        for l in doc.lines:
            issue(db, product_id=l.product_id, qty=l.qty, warehouse_id=doc.warehouse_id, doc_type="IS",
                  doc_id=doc.id, user_id=user.id, move_type=doc.type,
                  held=wave_holds(db, l.product_id, doc.warehouse_id), location_id=l.location_id,
                  lot_id=l.lot_id if (l.lot_id is not None or l.location_id is not None) else ANY)
    except StockError as e:
        db.rollback()
        stock_error(e)
    doc.status, doc.confirmed_at = "confirmed", datetime.now()
    audit(db, user.id, "confirm", "issue", doc.id, after={"doc_no": doc.doc_no})


@router.post("/issues/quick", response_model=schemas.IssueOut)
def quick_issue(body: schemas.IssueIn, db: Session = Depends(get_db),
                idem: str | None = Header(None, alias="Idempotency-Key"),
                user: User = Depends(security.need("issue.create"))):
    done = idem_lookup(db, idem, "issue.quick", user.id)
    if done:
        return db.get(Issue, done)
    security.check_warehouse(user, body.warehouse_id)
    check_issue_kind(user, body)
    lock_products(db, [l.product_id for l in body.lines])
    doc = _new_issue(db, body, user)
    db.add(doc)
    db.flush()
    _confirm_issue(db, doc, user)
    idem_save(db, idem, "issue.quick", doc.id, user.id)
    twin = commit_once(db, idem, "issue.quick", user.id)
    return db.get(Issue, twin) if twin else doc


@router.post("/issues/{iid}/confirm", response_model=schemas.IssueOut)
def confirm_issue(iid: int, db: Session = Depends(get_db), idem: str | None = Header(None, alias="Idempotency-Key"),
                  user: User = Depends(security.need("issue.create"))):
    kind = f"issue.confirm.{iid}"
    if idem_lookup(db, idem, kind, user.id):
        return db.get(Issue, iid)
    doc = db.get(Issue, iid, with_for_update=True) or err(404, "NOT_FOUND", "ไม่พบเอกสาร")
    security.check_warehouse(user, doc.warehouse_id)
    if doc.status != "draft":
        err(409, "BAD_STATUS", f"เอกสารนี้อยู่ในสถานะ {doc.status} แล้ว")
    _confirm_issue(db, doc, user)
    idem_save(db, idem, kind, doc.id, user.id)
    commit_once(db, idem, kind, user.id)
    return doc


@router.post("/issues/{iid}/cancel", response_model=schemas.IssueOut)
def cancel_issue(iid: int, db: Session = Depends(get_db), user: User = Depends(security.need("doc.cancel"))):
    doc = db.get(Issue, iid, with_for_update=True) or err(404, "NOT_FOUND", "ไม่พบเอกสาร")
    security.check_warehouse(user, doc.warehouse_id)
    if doc.status == "cancelled":
        err(409, "BAD_STATUS", "เอกสารนี้ถูกยกเลิกแล้ว")
    if doc.status == "confirmed":
        lock_products(db, [l.product_id for l in doc.lines])
        reverse(db, "IS", doc.id, user.id)
    before = doc.status
    doc.status = "cancelled"
    audit(db, user.id, "cancel", "issue", doc.id, before={"status": before}, after={"status": "cancelled"})
    db.commit()
    return doc
