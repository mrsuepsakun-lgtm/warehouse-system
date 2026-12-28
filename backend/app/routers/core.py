"""Auth, master data (products, categories, units, warehouses, locations) and stock views."""
from datetime import date, timedelta
from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from .. import schemas, security
from ..db import get_db
from ..models import (Alert, AuditLog, Category, Location, Lot, Product, ProductBarcode, StockBalance, StockMovement,
                      Unit, User, Warehouse)
from ..services import audit, not_cancelled_out
from ..stock_engine import product_total

router = APIRouter()


def err(status: int, code: str, message: str):
    raise HTTPException(status, {"code": code, "message": message})


# ---------- auth ----------
_failed: dict[str, list] = {}


@router.post("/auth/login")
def login(body: schemas.LoginIn, request: Request, db: Session = Depends(get_db)):
    import time
    key = body.username.lower()
    recent = [t for t in _failed.get(key, []) if time.time() - t < 15 * 60]
    if len(recent) >= 5:
        err(429, "LOCKED", "ใส่รหัสผิดหลายครั้ง กรุณารอ 15 นาที")
    user = db.scalar(select(User).where(User.username == key))
    if not user or not user.is_active or not security.verify_password(body.password, user.password_hash):
        _failed[key] = recent + [time.time()]
        if not user:
            from .accounts import pending_request
            req = pending_request(db, key)
            if req and security.verify_password(body.password, req.password_hash):
                err(403, "PENDING", "บัญชีนี้รอผู้ดูแลระบบอนุมัติ ลองเข้าอีกครั้งหลังได้รับอนุมัติ")
        err(401, "BAD_LOGIN", "ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง")
    _failed.pop(key, None)
    audit(db, user.id, "login", "user", user.id, ip=request.client.host if request.client else None)
    db.commit()
    return security.make_tokens(user)


@router.post("/auth/refresh")
def refresh(body: schemas.RefreshIn, db: Session = Depends(get_db)):
    data = security.decode(body.refresh_token, "refresh")
    user = db.get(User, int(data["sub"]))
    if not user or not user.is_active or data.get("ver") != user.token_version:
        err(401, "BAD_TOKEN", "กรุณาเข้าสู่ระบบใหม่")
    return security.make_tokens(user)


@router.get("/auth/me")
def me(user: User = Depends(security.current_user)):
    return {"id": user.id, "username": user.username, "full_name": user.full_name, "role": user.role.code,
            "role_name": user.role.name, "permissions": sorted(user.permission_codes)}


# ---------- master data ----------
@router.get("/units", response_model=list[schemas.UnitOut])
def units(db: Session = Depends(get_db), _: User = Depends(security.current_user)):
    return db.scalars(select(Unit).order_by(Unit.id)).all()


@router.get("/categories", response_model=list[schemas.CategoryOut])
def categories(db: Session = Depends(get_db), _: User = Depends(security.current_user)):
    return db.scalars(select(Category).order_by(Category.name)).all()


@router.post("/categories", response_model=schemas.CategoryOut)
def add_category(body: schemas.CategoryIn, db: Session = Depends(get_db),
                 user: User = Depends(security.need("product.edit"))):
    c = Category(**body.model_dump())
    db.add(c)
    db.flush()
    audit(db, user.id, "create", "category", c.id, after=body.model_dump())
    db.commit()
    return c


def product_out(p: Product, db: Session, user: User, on_hand: Decimal | None = None) -> schemas.ProductOut:
    out = schemas.ProductOut.model_validate(p)
    out.on_hand = product_total(db, p.id) if on_hand is None else Decimal(on_hand)
    if "cost.view" not in user.permission_codes:
        out.cost_price = None
    return out


@router.get("/products", response_model=list[schemas.ProductOut])
def list_products(q: str = "", active: bool = True, low: bool = False, page: int = 1,
                  size: int = Query(50, le=200), db: Session = Depends(get_db),
                  user: User = Depends(security.need("stock.view"))):
    stmt = select(Product).where(Product.is_active == active)
    if q:
        like = f"%{q}%"
        stmt = stmt.where(or_(Product.name.ilike(like), Product.sku.ilike(like),
                              Product.id.in_(select(ProductBarcode.product_id).where(ProductBarcode.barcode == q))))
    products = db.scalars(stmt.order_by(Product.sku)).all()
    totals = dict(db.execute(select(StockBalance.product_id, func.coalesce(func.sum(StockBalance.qty), 0))
                             .where(StockBalance.product_id.in_([p.id for p in products]))
                             .group_by(StockBalance.product_id)).all()) if products else {}
    rows = [product_out(p, db, user, totals.get(p.id, 0)) for p in products]   # one query for all totals
    if low:
        rows = [r for r in rows if r.reorder_point > 0 and r.on_hand <= r.reorder_point]
    return rows[(page - 1) * size: page * size]


@router.get("/products/by-barcode/{code}", response_model=schemas.ProductOut)
def by_barcode(code: str, db: Session = Depends(get_db), user: User = Depends(security.need("stock.view"))):
    p = db.scalar(select(Product).join(ProductBarcode).where(ProductBarcode.barcode == code))
    p = p or db.scalar(select(Product).where(Product.sku == code))
    if not p:
        err(404, "NOT_FOUND", f"ไม่พบสินค้าบาร์โค้ด {code}")
    return product_out(p, db, user)


@router.get("/products/{pid}", response_model=schemas.ProductOut)
def get_product(pid: int, db: Session = Depends(get_db), user: User = Depends(security.need("stock.view"))):
    p = db.get(Product, pid) or err(404, "NOT_FOUND", "ไม่พบสินค้า")
    return product_out(p, db, user)


def _check_barcodes(db: Session, codes: list[str], pid: int | None = None):
    for c in codes:
        other = db.scalar(select(ProductBarcode).where(ProductBarcode.barcode == c))
        if other and other.product_id != pid:
            err(409, "DUPLICATE_BARCODE", f"บาร์โค้ด {c} ใช้กับสินค้าอื่นแล้ว")


@router.post("/products", response_model=schemas.ProductOut)
def create_product(body: schemas.ProductIn, db: Session = Depends(get_db),
                   user: User = Depends(security.need("product.edit"))):
    if db.scalar(select(Product).where(Product.sku == body.sku)):
        err(409, "DUPLICATE_SKU", f"รหัส SKU {body.sku} มีอยู่แล้ว")
    _check_barcodes(db, body.barcodes)
    data = body.model_dump(exclude={"barcodes"})
    p = Product(**data, barcodes=[ProductBarcode(barcode=c) for c in dict.fromkeys(body.barcodes)])
    db.add(p)
    db.flush()
    audit(db, user.id, "create", "product", p.id, after=body.model_dump())
    db.commit()
    return product_out(p, db, user)


@router.put("/products/{pid}", response_model=schemas.ProductOut)
def update_product(pid: int, body: schemas.ProductUpdate, db: Session = Depends(get_db),
                   user: User = Depends(security.need("product.edit"))):
    p = db.get(Product, pid) or err(404, "NOT_FOUND", "ไม่พบสินค้า")
    changes = body.model_dump(exclude_unset=True)
    before = {k: getattr(p, k) for k in changes if k != "barcodes"}
    if "barcodes" in changes:
        _check_barcodes(db, changes["barcodes"], pid)
        p.barcodes = [ProductBarcode(barcode=c) for c in dict.fromkeys(changes.pop("barcodes"))]
    for k, v in changes.items():
        setattr(p, k, v)
    audit(db, user.id, "update", "product", pid, before=before, after=changes)
    db.commit()
    return product_out(p, db, user)


@router.get("/warehouses", response_model=list[schemas.WarehouseOut])
def warehouses(db: Session = Depends(get_db), user: User = Depends(security.current_user)):
    rows = db.scalars(select(Warehouse).order_by(Warehouse.code)).all()
    if user.warehouses and "admin.users" not in user.permission_codes:
        allowed = {w.id for w in user.warehouses}
        rows = [w for w in rows if w.id in allowed]
    return rows


@router.post("/warehouses", response_model=schemas.WarehouseOut)
def add_warehouse(body: schemas.WarehouseIn, db: Session = Depends(get_db),
                  user: User = Depends(security.need("admin.users"))):
    w = Warehouse(**body.model_dump())
    db.add(w)
    db.flush()
    audit(db, user.id, "create", "warehouse", w.id, after=body.model_dump())
    db.commit()
    return w


@router.get("/warehouses/{wid}/locations", response_model=list[schemas.LocationOut])
def locations(wid: int, db: Session = Depends(get_db), _: User = Depends(security.current_user)):
    return db.scalars(select(Location).where(Location.warehouse_id == wid)
                      .order_by(Location.pick_sequence, Location.code)).all()


@router.post("/warehouses/{wid}/locations", response_model=schemas.LocationOut)
def add_location(wid: int, body: schemas.LocationIn, db: Session = Depends(get_db),
                 user: User = Depends(security.need("admin.users"))):
    loc = Location(warehouse_id=wid, **body.model_dump())
    db.add(loc)
    db.flush()
    audit(db, user.id, "create", "location", loc.id, after=body.model_dump())
    db.commit()
    return loc


# ---------- stock ----------
@router.get("/stock", response_model=list[schemas.BalanceOut])
def stock(product_id: int | None = None, warehouse_id: int | None = None, db: Session = Depends(get_db),
          _: User = Depends(security.need("stock.view"))):
    stmt = (select(StockBalance, Product, Location, Warehouse, Lot)
            .join(Product, StockBalance.product_id == Product.id)
            .join(Location, StockBalance.location_id == Location.id)
            .join(Warehouse, Location.warehouse_id == Warehouse.id)
            .outerjoin(Lot, StockBalance.lot_id == Lot.id).where(StockBalance.qty != 0))
    if product_id:
        stmt = stmt.where(StockBalance.product_id == product_id)
    if warehouse_id:
        stmt = stmt.where(Location.warehouse_id == warehouse_id)
    return [schemas.BalanceOut(product_id=p.id, sku=p.sku, name=p.name, warehouse_id=w.id, warehouse_code=w.code,
                               location_id=loc.id, location_code=loc.code, location_kind=loc.kind, lot_no=lot.lot_no if lot else None,
                               exp_date=lot.exp_date if lot else None, qty=b.qty)
            for b, p, loc, w, lot in db.execute(stmt.order_by(Product.sku, Location.code))]


@router.get("/stock/card/{product_id}", response_model=list[schemas.MovementOut])
def stock_card(product_id: int, limit: int = Query(100, le=1000), db: Session = Depends(get_db),
               _: User = Depends(security.need("stock.view"))):
    rows = db.scalars(select(StockMovement).where(StockMovement.product_id == product_id)
                      .order_by(StockMovement.id.desc()).limit(limit))
    return [schemas.MovementOut(id=m.id, moved_at=m.moved_at, move_type=m.move_type, doc_type=m.doc_type,
                                doc_id=m.doc_id, qty=m.qty, balance_after=m.balance_after,
                                location_code=m.location.code, lot_no=m.lot.lot_no if m.lot else None)
            for m in rows]


# ---------- alerts, dashboard, audit ----------
@router.get("/alerts", response_model=list[schemas.AlertOut])
def alerts(unread: bool = True, db: Session = Depends(get_db), _: User = Depends(security.need("stock.view"))):
    stmt = select(Alert).order_by(Alert.id.desc())
    if unread:
        stmt = stmt.where(Alert.is_read.is_(False))
    return db.scalars(stmt.limit(200)).all()


@router.post("/alerts/{aid}/read")
def read_alert(aid: int, db: Session = Depends(get_db), _: User = Depends(security.need("stock.view"))):
    a = db.get(Alert, aid) or err(404, "NOT_FOUND", "ไม่พบการแจ้งเตือน")
    a.is_read = True
    db.commit()
    return {"ok": True}


@router.get("/dashboard/summary")
def dashboard(db: Session = Depends(get_db), user: User = Depends(security.need("stock.view"))):
    products = db.scalars(select(Product).where(Product.is_active.is_(True))).all()
    totals = dict(db.execute(select(StockBalance.product_id, func.sum(StockBalance.qty))
                             .group_by(StockBalance.product_id)).all())
    value = sum(Decimal(totals.get(p.id, 0) or 0) * Decimal(p.cost_price or 0) for p in products)
    low = [p for p in products if Decimal(p.reorder_point or 0) > 0
           and Decimal(totals.get(p.id, 0) or 0) <= Decimal(p.reorder_point)]
    soon = date.today() + timedelta(days=30)
    near = db.scalar(select(func.count(func.distinct(Lot.id))).join(StockBalance, StockBalance.lot_id == Lot.id)
                     .where(StockBalance.qty > 0, Lot.exp_date.is_not(None), Lot.exp_date <= soon)) or 0
    week = date.today() - timedelta(days=6)
    ins, outs = {}, {}
    for m in db.scalars(select(StockMovement).where(StockMovement.moved_at >= week)):
        k = m.moved_at.date().isoformat()
        (ins if m.qty > 0 else outs)[k] = (ins if m.qty > 0 else outs).get(k, 0) + abs(Decimal(m.qty))
    days = [(week + timedelta(days=i)).isoformat() for i in range(7)]
    return {
        "product_count": len(products),
        "stock_value": str(value.quantize(Decimal("0.01"))) if "cost.view" in user.permission_codes else None,
        "low_stock": len(low),
        "near_expiry_lots": near,
        "unread_alerts": db.scalar(select(func.count(Alert.id)).where(Alert.is_read.is_(False))) or 0,
        "last7": [{"day": d, "in": str(ins.get(d, 0)), "out": str(outs.get(d, 0))} for d in days],
        **_charts(db, products, totals, show_value="cost.view" in user.permission_codes),
    }


MOVE_LABEL = {"OPENING": "ยอดยกมา", "RECEIPT": "รับเข้า", "SALE": "ขาย", "ISSUE": "เบิก", "REVERSAL": "ยกเลิก"}


def _charts(db: Session, products, totals, show_value: bool):
    """Extra figures for the dashboard charts: stock by category, top sellers, health gauge, recent moves."""
    cats = {c.id: c.name for c in db.scalars(select(Category))}
    by_cat: dict[str, dict] = {}
    for p in products:
        name = cats.get(p.category_id, "ไม่ระบุหมวด")
        q = Decimal(totals.get(p.id, 0) or 0)
        row = by_cat.setdefault(name, {"name": name, "qty": Decimal(0), "value": Decimal(0)})
        row["qty"] += q
        row["value"] += q * Decimal(p.cost_price or 0)
    by_category = sorted(by_cat.values(), key=lambda r: r["qty"], reverse=True)
    month = date.today() - timedelta(days=29)
    out_rows = db.execute(select(StockMovement.product_id, func.sum(StockMovement.qty))
                          .where(StockMovement.qty < 0, StockMovement.moved_at >= month,
                                 StockMovement.move_type.in_(["SALE", "ISSUE"]), not_cancelled_out())
                          .group_by(StockMovement.product_id)).all()
    names = {p.id: p.name for p in products}
    top_out = sorted(({"name": names.get(pid, "-"), "qty": -Decimal(q)} for pid, q in out_rows if pid in names),
                     key=lambda r: r["qty"], reverse=True)[:5]
    watched = [p for p in products if Decimal(p.reorder_point or 0) > 0]
    healthy = [p for p in watched if Decimal(totals.get(p.id, 0) or 0) > Decimal(p.reorder_point)]
    healthy_pct = round(100 * len(healthy) / len(watched), 1) if watched else 100.0
    recent = db.scalars(select(StockMovement).order_by(StockMovement.moved_at.desc(), StockMovement.id.desc()).limit(8)).all()
    return {
        "by_category": [{"name": r["name"], "qty": str(r["qty"]),
                         "value": str(r["value"].quantize(Decimal("0.01"))) if show_value else None}
                        for r in by_category],
        "top_out": [{"name": r["name"], "qty": str(r["qty"])} for r in top_out],
        "healthy_pct": healthy_pct,
        "recent_moves": [{"id": m.id, "product": names.get(m.product_id, "-"), "qty": str(m.qty),
                          "type": m.move_type, "label": MOVE_LABEL.get(m.move_type, m.move_type),
                          "at": m.moved_at.isoformat() if m.moved_at else None} for m in recent],
    }


@router.get("/audit-logs")
def audit_logs(limit: int = Query(100, le=500), db: Session = Depends(get_db),
               _: User = Depends(security.need("audit.view"))):
    rows = db.scalars(select(AuditLog).order_by(AuditLog.id.desc()).limit(limit))
    return [{"id": r.id, "user_id": r.user_id, "action": r.action, "entity": r.entity, "entity_id": r.entity_id,
             "before": r.before_json, "after": r.after_json, "at": r.at.isoformat()} for r in rows]
