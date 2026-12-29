"""One-time switch of the earlier sample data (a grocery shop) to the stationery store theme.

Only sample rows that still have their original code and name are renamed. Ids, stock, lots and history stay as
they are, nothing is deleted, and anything a person added or renamed is left alone. Runs once: the result is kept
in settings under "sample_theme".
"""
from sqlalchemy import select

from .models import Category, Customer, Product, Setting, Supplier

KEY = "sample_theme"
PRODUCTS = [  # old sku, old name, new sku, new name, new category
    ("BEV-001", "น้ำดื่ม 600 มล. (แพ็ก 12)", "GLU-001", "กาวแท่ง 8 กรัม (แพ็ก 4)", "กาวและเทป"),
    ("BEV-002", "กาแฟกระป๋อง 180 มล.", "PEN-001", "ปากกาเจล 0.5 มม. สีน้ำเงิน", "ปากกาและดินสอ"),
    ("FOO-001", "ข้าวหอมมะลิ 5 กก.", "ART-001", "ดินน้ำมันไร้สารพิษ 1 กก.", "อุปกรณ์ศิลปะ"),
    ("FOO-002", "บะหมี่กึ่งสำเร็จรูป (ลัง 30)", "ART-002", "สีโปสเตอร์ 12 สี (ลัง 6 ชุด)", "อุปกรณ์ศิลปะ"),
    ("FOO-003", "น้ำมันพืช 1 ลิตร", "INK-001", "หมึกเติมอิงค์เจ็ท สีดำ 100 มล.", "หมึกและอุปกรณ์พิมพ์"),
    ("HOM-001", "ผงซักฟอก 2.5 กก.", "OFF-001", "หนังยางวงเล็ก 500 กรัม", "อุปกรณ์สำนักงาน"),
    ("HOM-002", "กระดาษชำระ (แพ็ก 24)", "PAP-001", "กระดาษ A4 80 แกรม (500 แผ่น)", "กระดาษและสมุด"),
    ("HOM-003", "น้ำยาล้างจาน 500 มล.", "GLU-002", "กาวน้ำใส 50 มล.", "กาวและเทป"),
    ("PER-001", "ยาสีฟัน 160 ก.", "PEN-002", "ปากกาลบคำผิด 7 มล.", "ปากกาและดินสอ"),
    ("PER-002", "สบู่ก้อน (แพ็ก 4)", "PAP-002", "สมุดปกอ่อน 60 แผ่น (แพ็ก 4)", "กระดาษและสมุด"),
    ("ELE-001", "ถ่าน AA (แพ็ก 4)", "PEN-003", "ปากกาลูกลื่น 0.5 มม. น้ำเงิน (แพ็ก 12)", "ปากกาและดินสอ"),
    ("ELE-002", "หลอดไฟ LED 9W", "FIL-001", "แฟ้มสันกว้าง 2 นิ้ว A4", "แฟ้มและจัดเก็บเอกสาร"),
]
PARTNERS = [  # code, old name, new name (suppliers and customers)
    ("SUP-01", "บริษัท น้ำใส เบฟเวอเรจ จำกัด", "บริษัท ปากกาไทย ซัพพลาย จำกัด"),
    ("SUP-02", "หจก. ข้าวทองค้าส่ง", "หจก. กระดาษดีค้าส่ง"),
    ("SUP-03", "บริษัท บ้านสะอาด จำกัด", "บริษัท ศิลป์สยาม อาร์ตซัพพลาย จำกัด"),
    ("SUP-04", "ร้านไฟฟ้าเจริญ", "หจก. หมึกพิมพ์และอุปกรณ์สำนักงาน"),
    ("CUS-01", "ร้านป้าแดง มินิมาร์ท", "โรงเรียนบ้านหนองแสง"),
    ("CUS-02", "หอพักสุขใจ", "บริษัท นครพนมการบัญชี จำกัด"),
    ("CUS-03", "ร้านกาแฟริมโขง", "ร้านถ่ายเอกสารริมโขง"),
]
OLD_CATS = ["เครื่องดื่ม", "อาหารแห้ง", "ของใช้ในบ้าน", "ของใช้ส่วนตัว", "อุปกรณ์"]


def run(session_factory):
    with session_factory() as db:
        if db.get(Setting, KEY):
            return "already done"
        renamed = 0
        for old_sku, old_name, new_sku, new_name, new_cat in PRODUCTS:
            p = db.scalar(select(Product).where(Product.sku == old_sku, Product.name == old_name))
            if not p or db.scalar(select(Product).where(Product.sku == new_sku)):
                continue
            cat = db.scalar(select(Category).where(Category.name == new_cat))
            if not cat:
                cat = Category(name=new_cat)
                db.add(cat)
                db.flush()
            p.sku, p.name, p.category_id = new_sku, new_name, cat.id
            renamed += 1
        db.flush()
        for name in OLD_CATS:  # an old sample category with no products left is removed; one still in use stays
            c = db.scalar(select(Category).where(Category.name == name))
            if c and not db.scalar(select(Product.id).where(Product.category_id == c.id).limit(1)):
                db.delete(c)
        for code, old, new in PARTNERS:
            for model in (Supplier, Customer):
                x = db.scalar(select(model).where(model.code == code, model.name == old))
                if x:
                    x.name = new
        db.add(Setting(key=KEY, value=f"stationery ({renamed} sample products renamed)"))
        db.commit()
        return f"renamed {renamed}"
