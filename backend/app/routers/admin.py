"""Phase 4: users and roles (fine-grained permissions), LINE settings, and product import from Excel/CSV."""
import csv
import io
from decimal import Decimal, InvalidOperation

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import notify, schemas, security
from . import core
from ..db import get_db
from ..models import Category, Permission, Product, ProductBarcode, Role, Setting, Supplier, Unit, User, Warehouse
from ..services import audit

router = APIRouter()


def err(status: int, code: str, message: str, details: dict | None = None):
    raise HTTPException(status, {"code": code, "message": message, "details": details or {}})


# ---------- users ----------
def user_out(u: User) -> dict:
    return {"id": u.id, "username": u.username, "full_name": u.full_name, "role_id": u.role_id, "role": u.role.name,
            "is_active": u.is_active, "warehouse_ids": [w.id for w in u.warehouses],
            "created_at": u.created_at.isoformat() if u.created_at else None}


@router.get("/users")
def list_users(db: Session = Depends(get_db), _: User = Depends(security.need("admin.users"))):
    return [user_out(u) for u in db.scalars(select(User).order_by(User.id))]


def _warehouses(db: Session, ids: list[int]) -> list[Warehouse]:
    rows = [db.get(Warehouse, i) for i in dict.fromkeys(ids)]
    if any(w is None for w in rows):
        err(404, "NOT_FOUND", "ไม่พบคลังบางคลัง")
    return rows


@router.post("/users")
def create_user(body: schemas.UserIn, db: Session = Depends(get_db), me: User = Depends(security.need("admin.users"))):
    if db.scalar(select(User).where(User.username == body.username.lower())):
        err(409, "DUPLICATE_USER", "ชื่อผู้ใช้นี้มีอยู่แล้ว")
    if not db.get(Role, body.role_id):
        err(404, "NOT_FOUND", "ไม่พบบทบาท")
    u = User(username=body.username.lower(), full_name=body.full_name, role_id=body.role_id,
             password_hash=security.hash_password(body.password), warehouses=_warehouses(db, body.warehouse_ids))
    db.add(u)
    db.flush()
    audit(db, me.id, "create", "user", u.id, after={"username": u.username, "role_id": u.role_id})
    db.commit()
    db.refresh(u)
    return user_out(u)


@router.put("/users/{uid}")
def update_user(uid: int, body: schemas.UserUpdate, db: Session = Depends(get_db),
                me: User = Depends(security.need("admin.users"))):
    u = db.get(User, uid) or err(404, "NOT_FOUND", "ไม่พบผู้ใช้")
    ch = body.model_dump(exclude_unset=True)
    if u.id == me.id and (ch.get("is_active") is False or ("role_id" in ch and ch["role_id"] != u.role_id)):
        err(409, "SELF_LOCKOUT", "เปลี่ยนบทบาทหรือปิดบัญชีของตัวเองไม่ได้")
    if "role_id" in ch:
        if not db.get(Role, ch["role_id"]):
            err(404, "NOT_FOUND", "ไม่พบบทบาท")
        u.role_id = ch["role_id"]
    if "full_name" in ch:
        u.full_name = ch["full_name"]
    if "warehouse_ids" in ch:
        u.warehouses = _warehouses(db, ch["warehouse_ids"])
    if "is_active" in ch:
        u.is_active = ch["is_active"]
    if ch.get("password"):
        u.password_hash = security.hash_password(ch["password"])
    if {"role_id", "is_active", "password"} & set(ch):
        u.token_version += 1  # sign the user out everywhere
    audit(db, me.id, "update", "user", u.id, after={k: v for k, v in ch.items() if k != "password"})
    db.commit()
    db.refresh(u)
    return user_out(u)


# ---------- roles & permissions ----------
def role_out(r: Role, db: Session) -> dict:
    return {"id": r.id, "code": r.code, "name": r.name, "permissions": sorted(p.code for p in r.permissions),
            "users": len(db.scalars(select(User.id).where(User.role_id == r.id)).all())}


@router.get("/permissions")
def permissions(db: Session = Depends(get_db), _: User = Depends(security.need("admin.users"))):
    return [{"code": p.code, "name": p.name} for p in db.scalars(select(Permission).order_by(Permission.id))]


@router.get("/roles")
def roles(db: Session = Depends(get_db), _: User = Depends(security.current_user)):
    return [role_out(r, db) for r in db.scalars(select(Role).order_by(Role.id))]


def _perms(db: Session, codes: list[str]) -> list[Permission]:
    rows = {p.code: p for p in db.scalars(select(Permission))}
    bad = [c for c in codes if c not in rows]
    if bad:
        err(422, "BAD_PERMISSION", "ไม่มีสิทธิ์: " + ", ".join(bad))
    return [rows[c] for c in dict.fromkeys(codes)]


@router.post("/roles")
def create_role(body: schemas.RoleIn, db: Session = Depends(get_db), me: User = Depends(security.need("admin.users"))):
    if db.scalar(select(Role).where(Role.code == body.code)):
        err(409, "DUPLICATE_ROLE", "รหัสบทบาทนี้มีอยู่แล้ว")
    r = Role(code=body.code, name=body.name, permissions=_perms(db, body.permissions))
    db.add(r)
    db.flush()
    audit(db, me.id, "create", "role", r.id, after=body.model_dump())
    db.commit()
    return role_out(r, db)


@router.put("/roles/{rid}")
def update_role(rid: int, body: schemas.RoleUpdate, db: Session = Depends(get_db),
                me: User = Depends(security.need("admin.users"))):
    r = db.get(Role, rid) or err(404, "NOT_FOUND", "ไม่พบบทบาท")
    if body.permissions is not None:
        if r.id == me.role_id and "admin.users" not in body.permissions:
            err(409, "SELF_LOCKOUT", "เอาสิทธิ์จัดการผู้ใช้ออกจากบทบาทของตัวเองไม่ได้")
        before = sorted(p.code for p in r.permissions)
        r.permissions = _perms(db, body.permissions)
        audit(db, me.id, "update", "role", r.id, before={"permissions": before}, after={"permissions": body.permissions})
    if body.name:
        r.name = body.name
    db.commit()
    return role_out(r, db)


@router.delete("/roles/{rid}")
def delete_role(rid: int, db: Session = Depends(get_db), me: User = Depends(security.need("admin.users"))):
    r = db.get(Role, rid) or err(404, "NOT_FOUND", "ไม่พบบทบาท")
    if db.scalar(select(User).where(User.role_id == rid)):
        err(409, "ROLE_IN_USE", "ยังมีผู้ใช้ในบทบาทนี้ ย้ายผู้ใช้ออกก่อน")
    db.delete(r)
    audit(db, me.id, "delete", "role", rid)
    db.commit()
    return {"ok": True}


# ---------- LINE settings ----------
def _mask(v: str | None) -> str | None:
    return None if not v else (v[:4] + "…" + v[-4:] if len(v) > 10 else "…")


@router.get("/settings/line")
def get_line(db: Session = Depends(get_db), _: User = Depends(security.need("admin.users"))):
    token, to = notify.line_config(db)
    return {"configured": bool(token and to), "line_token": _mask(token), "line_to": _mask(to),
            "recent": notify.sent_log[-5:]}


@router.put("/settings/line")
def set_line(body: schemas.LineSettingsIn, db: Session = Depends(get_db), me: User = Depends(security.need("admin.users"))):
    for k in ("line_token", "line_to"):
        v = getattr(body, k)
        if v is not None:
            row = db.get(Setting, k) or Setting(key=k)
            row.value = v.strip() or None
            db.add(row)
    audit(db, me.id, "update", "settings", None, after={"line": "changed"})
    db.commit()
    return get_line(db, me)


@router.post("/settings/line/test")
def test_line(db: Session = Depends(get_db), _: User = Depends(security.need("admin.users"))):
    token, to = notify.line_config(db)
    if not (token and to):
        err(422, "LINE_NOT_SET", "ยังไม่ได้ตั้งค่า LINE")
    ok, info = notify.push(token, to, "ทดสอบการแจ้งเตือนจากระบบคลังสินค้าร้านเครื่องเขียน")
    if not ok:
        err(502, "LINE_FAILED", "ส่งไป LINE ไม่สำเร็จ: " + info[:120])
    return {"ok": True}


# ---------- product import ----------
IMPORT_COLS = ["sku", "name", "category", "unit", "sale_price", "reorder_point", "reorder_qty", "track_expiry",
               "barcode", "supplier_code"]
IMPORT_LABELS = ["รหัส SKU*", "ชื่อสินค้า*", "หมวด", "หน่วย (รหัส)*", "ราคาขาย", "จุดสั่งซื้อ", "จำนวนสั่งต่อครั้ง",
                 "มีวันหมดอายุ (ใช่/ไม่)", "บาร์โค้ด", "รหัสผู้ขาย"]
ALIASES = {**{l: c for l, c in zip(IMPORT_LABELS, IMPORT_COLS)}, **{c: c for c in IMPORT_COLS}}


class ImportRows(BaseModel):
    rows: list[dict]
    commit: bool = False


def _read_file(name: str, data: bytes) -> list[dict]:
    if name.lower().endswith((".xlsx", ".xlsm")):
        from openpyxl import load_workbook
        ws = load_workbook(io.BytesIO(data), read_only=True, data_only=True).active
        it = ws.iter_rows(values_only=True)
        head = [str(h or "").strip() for h in next(it, [])]
        return [dict(zip(head, r)) for r in it if any(v not in (None, "") for v in r)]
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError:   # Thai Excel on Windows often saves CSV as TIS-620 / cp874
        text = data.decode("cp874", errors="replace")
    return [r for r in csv.DictReader(io.StringIO(text)) if any((v or "").strip() for v in r.values())]


def _num(v, field, errors):
    if v in (None, ""):
        return Decimal(0)
    try:
        d = Decimal(str(v).replace(",", ""))
        if not d.is_finite() or d < 0 or d > Decimal("99999999999"):
            raise InvalidOperation
        return d
    except (InvalidOperation, ValueError):
        errors.append(f"{field} ต้องเป็นตัวเลขไม่ติดลบ และไม่เกิน 99,999,999,999")
        return Decimal(0)


def check_rows(db: Session, raw: list[dict]) -> list[dict]:
    units = {u.code.upper(): u for u in db.scalars(select(Unit))}
    sups = {s.code.upper(): s for s in db.scalars(select(Supplier))}
    existing_skus = {p.sku.upper(): p for p in db.scalars(select(Product))}
    seen_sku, seen_bc, out = set(), set(), []
    for i, r in enumerate(raw[:5000], start=2):
        row = {ALIASES.get(str(k).strip(), str(k).strip()): ("" if v is None else str(v).strip()) for k, v in r.items()}
        e = []
        sku, name = row.get("sku", ""), row.get("name", "")
        if not sku:
            e.append("ไม่มี SKU")
        if not name:
            e.append("ไม่มีชื่อสินค้า")
        old = existing_skus.get(sku.upper())
        if old is not None:
            sku = old.sku          # SKU is matched without caring about upper/lower case
        elif sku and not core.SKU_RE.match(sku):
            e.append("SKU ใช้ได้เฉพาะ A-Z 0-9 และ - _ . / (ไม่มีภาษาไทยหรือช่องว่าง)")
        if sku.upper() in seen_sku:
            e.append("SKU ซ้ำในไฟล์")
        seen_sku.add(sku.upper())
        for key, label, most in (("sku", "SKU", 50), ("name", "ชื่อสินค้า", 200), ("category", "หมวด", 100),
                                 ("barcode", "บาร์โค้ด", 64)):
            if len(sku if key == "sku" else row.get(key, "")) > most:
                e.append(f"{label} ยาวเกิน {most} ตัวอักษร")
        unit = units.get(row.get("unit", "").upper())
        if not unit:
            e.append(f"ไม่รู้จักหน่วย '{row.get('unit', '')}' (ใช้ {', '.join(units)})")
        bc = row.get("barcode", "")
        if bc:
            if bc in seen_bc:
                e.append("บาร์โค้ดซ้ำในไฟล์")
            seen_bc.add(bc)
            other = db.scalar(select(ProductBarcode).where(ProductBarcode.barcode == bc))
            if other and (old is None or other.product_id != old.id):
                e.append("บาร์โค้ดนี้เป็นของสินค้าอื่นแล้ว")
        sup = row.get("supplier_code", "")
        if sup and sup.upper() not in sups:
            e.append(f"ไม่พบผู้ขาย {sup}")
        vals = {"sale_price": _num(row.get("sale_price"), "ราคาขาย", e),
                "reorder_point": _num(row.get("reorder_point"), "จุดสั่งซื้อ", e),
                "reorder_qty": _num(row.get("reorder_qty"), "จำนวนสั่ง", e)}
        exp = row.get("track_expiry", "").lower() in ("ใช่", "y", "yes", "true", "1", "มี")
        exists = old is not None
        out.append({"row": i, "sku": sku, "name": name, "category": row.get("category", ""),
                    "unit": unit.code if unit else row.get("unit", ""), **{k: f"{v.normalize():f}" for k, v in vals.items()},
                    "track_expiry": exp, "barcode": bc, "supplier_code": sup.upper(),
                    "action": "แก้ไข" if exists else "เพิ่มใหม่", "errors": e})
    return out


def apply_rows(db: Session, rows: list[dict], me: User) -> dict:
    units = {u.code: u for u in db.scalars(select(Unit))}
    sups = {s.code.upper(): s for s in db.scalars(select(Supplier))}
    cats = {c.name: c for c in db.scalars(select(Category))}
    added = updated = 0
    for r in rows:
        cat = None
        if r["category"]:
            cat = cats.get(r["category"]) or Category(name=r["category"])
            cats[r["category"]] = cat
            db.add(cat)
            db.flush()
        p = db.scalar(select(Product).where(Product.sku == r["sku"]))
        if p is None:
            p = Product(sku=r["sku"])
            db.add(p)
            added += 1
        else:
            updated += 1
        p.name, p.base_unit_id, p.category_id = r["name"], units[r["unit"]].id, cat.id if cat else None
        p.sale_price, p.reorder_point, p.reorder_qty = Decimal(r["sale_price"]), Decimal(r["reorder_point"]), Decimal(r["reorder_qty"])
        p.track_expiry = p.track_lot = bool(r["track_expiry"])
        if r["supplier_code"]:
            p.supplier_id = sups[r["supplier_code"]].id
        db.flush()
        if r["barcode"] and r["barcode"] not in [b.barcode for b in p.barcodes]:
            p.barcodes.append(ProductBarcode(barcode=r["barcode"]))
    audit(db, me.id, "import", "product", None, after={"added": added, "updated": updated})
    db.commit()
    return {"added": added, "updated": updated}


def _answer(db: Session, raw: list[dict], commit: bool, me: User):
    rows = check_rows(db, raw)
    bad = [r for r in rows if r["errors"]]
    result = {"rows": rows, "total": len(rows), "errors": len(bad), "committed": False}
    if commit:
        if bad:
            err(422, "IMPORT_HAS_ERRORS", f"มีแถวที่ผิด {len(bad)} แถว แก้ไฟล์ก่อนแล้วลองใหม่")
        result.update(apply_rows(db, rows, me), committed=True)
    return result


@router.post("/import/products")
def import_products(commit: bool = False, file: UploadFile = File(...), db: Session = Depends(get_db),
                    me: User = Depends(security.need("import.run"))):
    data = file.file.read(5_000_001)
    if len(data) > 5_000_000:
        err(413, "FILE_TOO_BIG", "ไฟล์ใหญ่เกิน 5 MB")
    try:
        raw = _read_file(file.filename or "", data)
    except Exception:
        err(422, "BAD_FILE", "อ่านไฟล์ไม่ได้ ใช้ไฟล์ .xlsx หรือ .csv ตามแบบฟอร์ม")
    return _answer(db, raw, commit, me)


@router.post("/import/products/rows")
def import_rows(body: ImportRows, db: Session = Depends(get_db), me: User = Depends(security.need("import.run"))):
    """Same as above, for rows the browser already read from the file."""
    return _answer(db, body.rows, body.commit, me)


@router.get("/import/products/template")
def import_template(_: User = Depends(security.need("import.run"))):
    from openpyxl import Workbook
    wb = Workbook()
    ws = wb.active
    ws.title = "products"
    ws.append(IMPORT_LABELS)
    ws.append(["DEMO-001", "ตัวอย่าง น้ำปลา 700 มล.", "เครื่องปรุง", "BTL", 25, 24, 72, "ใช่", "8850000000999", "SUP-02"])
    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    return StreamingResponse(buf, media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                             headers={"Content-Disposition": 'attachment; filename="product-import-template.xlsx"'})


# ---------- backup: every table to one Excel file ----------
EXPORT_SKIP_TABLES = {"product_images", "idempotency_keys", "settings"}   # photos, technical, and secret keys
EXPORT_SKIP_COLUMNS = {"password_hash", "token_version"}
EXPORT_MAX_ROWS = 200_000   # Excel holds about a million rows a sheet; this keeps the file reasonable


def _cell(v):
    from datetime import date, datetime
    if v is None or isinstance(v, (int, float, str, bool, date, datetime)):
        return v
    if isinstance(v, Decimal):
        return float(v)
    if isinstance(v, (bytes, bytearray)):
        return None
    return str(v)


@router.get("/admin/export")
def export_all(db: Session = Depends(get_db), user: User = Depends(security.need("admin.users"))):
    """A backup copy of the data that a person can open in Excel: one sheet per table.
    Product photos, password hashes and stored keys (AI, LINE) are left out on purpose."""
    from datetime import datetime
    from openpyxl import Workbook
    from ..db import Base
    wb = Workbook(write_only=True)
    info = wb.create_sheet("README")
    info.append(["สำรองข้อมูลระบบคลังสินค้าร้านเครื่องเขียน", datetime.now().strftime("%Y-%m-%d %H:%M")])
    info.append(["ไม่รวม", "รูปสินค้า รหัสผ่าน และคีย์ AI/LINE (ต้องตั้งค่าใหม่ถ้าย้ายระบบ)"])
    counts = []
    for table in Base.metadata.sorted_tables:
        if table.name in EXPORT_SKIP_TABLES:
            continue
        cols = [c for c in table.columns if c.name not in EXPORT_SKIP_COLUMNS]
        ws = wb.create_sheet(table.name[:31])
        ws.append([c.name for c in cols])
        n = 0
        for row in db.execute(select(*cols).order_by(*table.primary_key.columns).limit(EXPORT_MAX_ROWS)):
            ws.append([_cell(v) for v in row])
            n += 1
        counts.append([table.name, n])
    info.append([])
    info.append(["ตาราง", "จำนวนแถว"])
    for c in counts:
        info.append(c)
    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    audit(db, user.id, "export", "backup", 0, after={"tables": len(counts)})
    db.commit()
    name = f"warehouse-backup-{datetime.now():%Y%m%d-%H%M}.xlsx"
    return StreamingResponse(buf, media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                             headers={"Content-Disposition": f'attachment; filename="{name}"'})
