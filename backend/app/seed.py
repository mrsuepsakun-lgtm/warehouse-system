"""Create roles, permissions, demo users and sample data.

Run:  python -m app.seed            (sample data)
      python -m app.seed --minimal  (roles + admin only)
Demo passwords are printed once; change them before real use.
"""
import os
import random
import sys
from datetime import date, datetime, timedelta
from decimal import Decimal

from sqlalchemy import select

from .db import Base, SessionLocal, engine
from .models import (Category, Customer, Location, Permission, Product, ProductBarcode, Role, StockMovement,
                     Supplier, Unit, User, Warehouse)
from .security import hash_password
from .stock_engine import issue, receive

PERMS = {
    "stock.view": "ดูสินค้าและยอดคงเหลือ", "product.edit": "เพิ่ม/แก้สินค้าและราคา", "cost.view": "ดูราคาทุน",
    "receipt.create": "สร้างใบรับเข้า", "receipt.confirm": "ยืนยันใบรับเข้า", "issue.create": "ขาย/เบิกออก",
    "doc.cancel": "ยกเลิกเอกสารที่ยืนยันแล้ว", "transfer.create": "โอนย้ายสินค้า",
    "count.enter": "บันทึกยอดตรวจนับ", "count.manage": "เปิด/ปิดรอบตรวจนับและปรับยอด",
    "po.create": "สร้างใบสั่งซื้อ", "po.approve": "อนุมัติใบสั่งซื้อ", "partner.edit": "แก้ข้อมูลผู้ขายและลูกค้า",
    "so.create": "สร้างใบสั่งขาย", "pick.run": "หยิบ แพ็ก และส่งของ", "report.view": "ดูรายงานและตัวชี้วัด",
    "import.run": "นำเข้าสินค้าจากไฟล์", "admin.users": "จัดการผู้ใช้ สิทธิ์ และตั้งค่า", "audit.view": "ดู audit log",
    "setup.edit": "ตั้งค่าคลัง ชั้นวาง และหมวดสินค้า", "stock.writeoff": "ตัดของเสียหรือหมดอายุ",
}
ROLES = {
    "owner": ("เจ้าของ/แอดมิน", list(PERMS)),
    "manager": ("ผู้จัดการ", ["stock.view", "product.edit", "cost.view", "receipt.create", "receipt.confirm",
                             "issue.create", "doc.cancel", "transfer.create", "count.enter", "count.manage",
                             "po.create", "po.approve", "partner.edit", "so.create", "pick.run", "report.view",
                             "import.run", "setup.edit", "stock.writeoff"]),
    "staff": ("พนักงานคลัง", ["stock.view", "receipt.create", "receipt.confirm", "issue.create", "transfer.create",
                              "count.enter", "pick.run"]),
    "sales": ("พนักงานขาย", ["stock.view", "issue.create", "so.create"]),
    "viewer": ("บัญชี/ดูอย่างเดียว", ["stock.view", "cost.view", "report.view", "audit.view"]),
}
DEMO_USERS = [("admin", "ผู้ดูแลระบบ", "owner"), ("manager", "สมชาย ใจดี", "manager"),
              ("staff", "สมหญิง ขยัน", "staff"), ("sales", "มานะ ขายเก่ง", "sales"), ("viewer", "บัญชี ตรวจดี", "viewer")]

SAMPLE = [  # sku, name, category, unit, cost, price, reorder, track_expiry
    ("GLU-001", "กาวแท่ง 8 กรัม (แพ็ก 4)", "กาวและเทป", "PK", 42, 55, 30, True),
    ("PEN-001", "ปากกาเจล 0.5 มม. สีน้ำเงิน", "ปากกาและดินสอ", "EA", 11, 15, 48, True),
    ("ART-001", "ดินน้ำมันไร้สารพิษ 1 กก.", "อุปกรณ์ศิลปะ", "BAG", 165, 199, 20, True),
    ("ART-002", "สีโปสเตอร์ 12 สี (ลัง 6 ชุด)", "อุปกรณ์ศิลปะ", "CS", 150, 180, 15, True),
    ("INK-001", "หมึกเติมอิงค์เจ็ท สีดำ 100 มล.", "หมึกและอุปกรณ์พิมพ์", "BTL", 48, 59, 24, True),
    ("OFF-001", "หนังยางวงเล็ก 500 กรัม", "อุปกรณ์สำนักงาน", "BAG", 120, 149, 10, False),
    ("PAP-001", "กระดาษ A4 80 แกรม (500 แผ่น)", "กระดาษและสมุด", "PK", 145, 179, 150, False),
    ("GLU-002", "กาวน้ำใส 50 มล.", "กาวและเทป", "BTL", 28, 35, 24, False),
    ("PEN-002", "ปากกาลบคำผิด 7 มล.", "ปากกาและดินสอ", "EA", 45, 59, 20, True),
    ("PAP-002", "สมุดปกอ่อน 60 แผ่น (แพ็ก 4)", "กระดาษและสมุด", "PK", 52, 65, 15, False),
    ("PEN-003", "ปากกาลูกลื่น 0.5 มม. น้ำเงิน (แพ็ก 12)", "ปากกาและดินสอ", "PK", 60, 79, 120, False),
    ("FIL-001", "แฟ้มสันกว้าง 2 นิ้ว A4", "แฟ้มและจัดเก็บเอกสาร", "EA", 39, 55, 20, False),
]
SUPPLIERS = [("SUP-01", "บริษัท ปากกาไทย ซัพพลาย จำกัด", "02-111-2233", 3),
             ("SUP-02", "หจก. กระดาษดีค้าส่ง", "042-511-222", 5),
             ("SUP-03", "บริษัท ศิลป์สยาม อาร์ตซัพพลาย จำกัด", "02-333-4455", 7),
             ("SUP-04", "หจก. หมึกพิมพ์และอุปกรณ์สำนักงาน", "043-222-333", 4)]
CUSTOMERS = [("CUS-01", "โรงเรียนบ้านหนองแสง", "081-111-1111", "อ.เมือง จ.นครพนม"),
             ("CUS-02", "บริษัท นครพนมการบัญชี จำกัด", "082-222-2222", "อ.เมือง จ.ขอนแก่น"),
             ("CUS-03", "ร้านถ่ายเอกสารริมโขง", "083-333-3333", "อ.ท่าอุเทน จ.นครพนม")]
UNITS = [("EA", "ชิ้น"), ("PK", "แพ็ก"), ("CS", "ลัง"), ("BAG", "ถุง"), ("BTL", "ขวด")]


def base(db):
    perms = {}
    for code, name in PERMS.items():
        p = db.scalar(select(Permission).where(Permission.code == code)) or Permission(code=code, name=name)
        db.add(p)
        perms[code] = p
    roles = {}
    for code, (name, codes) in ROLES.items():
        r = db.scalar(select(Role).where(Role.code == code)) or Role(code=code, name=name)
        r.permissions = [perms[c] for c in codes]
        db.add(r)
        roles[code] = r
    for code, name in UNITS:
        if not db.scalar(select(Unit).where(Unit.code == code)):
            db.add(Unit(code=code, name=name))
    db.flush()
    return roles


def users(db, roles, password: str, only_admin: bool = False):
    for username, full, role in DEMO_USERS[:1] if only_admin else DEMO_USERS:
        if not db.scalar(select(User).where(User.username == username)):
            db.add(User(username=username, full_name=full, role=roles[role], password_hash=hash_password(password)))
    db.flush()


def sample(db, seed: int = 7):
    rnd = random.Random(seed)
    if db.scalar(select(Warehouse)):
        return
    wh = [Warehouse(code="BKK", name="คลังกรุงเทพ"), Warehouse(code="NKP", name="คลังนครพนม"),
          Warehouse(code="KKN", name="คลังขอนแก่น")]
    db.add_all(wh)
    db.flush()
    locs = {}
    for w in wh:
        locs[w.id] = []
        for zone in "AB":
            for rack in range(1, 4):
                loc = Location(warehouse_id=w.id, code=f"{zone}-{rack:02d}-01", pick_sequence=len(locs[w.id]),
                               zone=zone)
                db.add(loc)
                locs[w.id].append(loc)
        db.add(Location(warehouse_id=w.id, code="PACK", name="จุดแพ็กของ", kind="staging", pick_sequence=999))
    cats = {}
    units = {u.code: u for u in db.scalars(select(Unit))}
    db.flush()
    today = date.today()
    admin = db.scalar(select(User).where(User.username == "admin"))
    sups = [Supplier(code=c, name=n, phone=ph, lead_days=ld) for c, n, ph, ld in SUPPLIERS]
    db.add_all(sups)
    db.add_all([Customer(code=c, name=n, phone=ph, address=a) for c, n, ph, a in CUSTOMERS])
    db.flush()
    sup_of = {"ปากกาและดินสอ": 0, "กาวและเทป": 0, "กระดาษและสมุด": 1, "แฟ้มและจัดเก็บเอกสาร": 1, "อุปกรณ์ศิลปะ": 2, "หมึกและอุปกรณ์พิมพ์": 3, "อุปกรณ์สำนักงาน": 3}
    for i, (sku, name, cat, unit, cost, price, rp, exp) in enumerate(SAMPLE):
        if cat not in cats:
            cats[cat] = Category(name=cat)
            db.add(cats[cat])
            db.flush()
        p = Product(sku=sku, name=name, category_id=cats[cat].id, base_unit_id=units[unit].id, sale_price=price,
                    reorder_point=rp, reorder_qty=rp * 3, track_lot=exp, track_expiry=exp,
                    supplier_id=sups[sup_of[cat]].id,
                    barcodes=[ProductBarcode(barcode=f"885{1000000000 + i * 7919:010d}")])
        db.add(p)
        db.flush()
        for w in wh:
            for n in range(2):
                exp_date = today + timedelta(days=rnd.choice([12, 25, 60, 120, 240])) if exp else None
                receive(db, product_id=p.id, location_id=rnd.choice(locs[w.id]).id, qty=Decimal(rnd.randint(10, 60)),
                        unit_cost=Decimal(cost), lot_no=f"L{today:%y%m}{i:02d}{n}{w.code}" if exp else None,
                        exp_date=exp_date, doc_type="OPEN", doc_id=0, user_id=admin.id, move_type="OPENING")
            for _ in range(3):  # a few sales spread over the week, so the dashboard charts have history
                try:
                    issue(db, product_id=p.id, qty=Decimal(rnd.randint(2, 17)), warehouse_id=w.id, doc_type="OPEN",
                          doc_id=0, user_id=admin.id, move_type="SALE")
                except Exception:
                    pass
    db.flush()
    now = datetime.now()
    for m in db.scalars(select(StockMovement).where(StockMovement.doc_type == "OPEN").order_by(StockMovement.id)):
        back = rnd.randint(5, 6) if m.qty > 0 else rnd.randint(0, 4)
        m.moved_at = now - timedelta(days=back, hours=rnd.randint(0, 6))
    db.flush()


def main():
    Base.metadata.create_all(engine)
    # on a public server set DEMO_PASSWORD (or ADMIN_PASSWORD for --minimal); demo1234 is only for a laptop
    minimal = "--minimal" in sys.argv
    password = os.getenv("ADMIN_PASSWORD" if minimal else "DEMO_PASSWORD") or os.getenv("DEMO_PASSWORD") or "demo1234"
    with SessionLocal() as db:
        roles = base(db)
        users(db, roles, password, only_admin=minimal)
        if not minimal:
            sample(db)
        db.commit()
    names = "admin" if minimal else ", ".join(u for u, _, _ in DEMO_USERS)
    shown = password if password == "demo1234" else "(the password you set)"
    print(f"Seeded. Users: {names} / password: {shown}")


if __name__ == "__main__":
    main()
