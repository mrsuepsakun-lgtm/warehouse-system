"""Warehouse/shelf set-up, customer and supplier returns, write-offs, pack units, backup export and safe upgrades."""
import io
from decimal import Decimal

from sqlalchemy import create_engine, inspect, select, text
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from conftest import login

API = "/api/v1"


def first_wh(client, h):
    w = client.get(f"{API}/warehouses", headers=h).json()[0]
    bins = [l for l in client.get(f"{API}/warehouses/{w['id']}/locations", headers=h).json() if l["kind"] == "bin"]
    return w, bins


def product(client, h, sku):
    return client.get(f"{API}/products/by-barcode/{sku}", headers=h).json()


def on_hand(client, h, pid):
    return Decimal(client.get(f"{API}/products/{pid}", headers=h).json()["on_hand"])


# ---------- set-up: warehouses, shelves, categories ----------
def test_add_warehouse_gets_packing_area_and_shelves(client):
    h = login(client, "admin")
    r = client.post(f"{API}/warehouses", headers=h, json={"code": "udn", "name": "คลังอุดร"})
    assert r.status_code == 200 and r.json()["code"] == "UDN"
    wid = r.json()["id"]
    assert client.post(f"{API}/warehouses", headers=h, json={"code": "UDN", "name": "ซ้ำ"}).status_code == 409
    locs = client.get(f"{API}/warehouses/{wid}/locations", headers=h).json()
    assert [l["kind"] for l in locs] == ["staging"]
    r = client.post(f"{API}/warehouses/{wid}/locations", headers=h, json={"code": "c-01-01", "zone": "C", "pick_sequence": 5})
    assert r.status_code == 200 and r.json()["code"] == "C-01-01"
    assert client.post(f"{API}/warehouses/{wid}/locations", headers=h, json={"code": "C-01-01"}).status_code == 409
    assert client.post(f"{API}/warehouses/{wid}/locations", headers=h, json={"code": "PK2", "kind": "staging"}).status_code == 422
    assert client.post(f"{API}/warehouses/{wid}/locations", headers=h, json={"code": "bad code!"}).status_code == 422


def test_staff_cannot_change_setup(client):
    h = login(client, "staff")
    assert client.post(f"{API}/warehouses", headers=h, json={"code": "X1", "name": "x"}).status_code == 403
    m = login(client, "manager")
    assert client.post(f"{API}/warehouses", headers=m, json={"code": "X1", "name": "x"}).status_code == 200


def test_close_shelf_only_when_empty_and_hidden_afterwards(client):
    h = login(client, "admin")
    w, bins = first_wh(client, h)
    stocked = client.get(f"{API}/stock?warehouse_id={w['id']}", headers=h).json()[0]
    r = client.put(f"{API}/locations/{stocked['location_id']}", headers=h, json={"is_active": False})
    assert r.status_code == 409 and "HAS_STOCK" in r.text
    new = client.post(f"{API}/warehouses/{w['id']}/locations", headers=h, json={"code": "Z-99"}).json()
    assert client.put(f"{API}/locations/{new['id']}", headers=h, json={"is_active": False, "zone": "Z"}).status_code == 200
    codes = [l["code"] for l in client.get(f"{API}/warehouses/{w['id']}/locations", headers=h).json()]
    assert "Z-99" not in codes
    codes_all = [l["code"] for l in client.get(f"{API}/warehouses/{w['id']}/locations?all=1", headers=h).json()]
    assert "Z-99" in codes_all
    p = product(client, h, "OFF-001")
    r = client.post(f"{API}/receipts/quick", headers=h, json={"warehouse_id": w["id"], "lines": [
        {"product_id": p["id"], "location_id": new["id"], "qty": 1}]})
    assert r.status_code == 422


def test_close_warehouse_needs_it_empty(client):
    h = login(client, "admin")
    w, _ = first_wh(client, h)
    assert client.put(f"{API}/warehouses/{w['id']}", headers=h, json={"is_active": False}).status_code == 409
    e = client.post(f"{API}/warehouses", headers=h, json={"code": "EMP", "name": "ว่าง"}).json()
    assert client.put(f"{API}/warehouses/{e['id']}", headers=h, json={"is_active": False, "name": "ว่าง (ปิด)"}).status_code == 200
    assert "EMP" not in [x["code"] for x in client.get(f"{API}/warehouses", headers=h).json()]
    assert "EMP" in [x["code"] for x in client.get(f"{API}/warehouses?all=1", headers=h).json()]


def test_categories_rename_and_delete(client):
    h = login(client, "admin")
    c = client.post(f"{API}/categories", headers=h, json={"name": "เครื่องเขียน"}).json()
    assert client.post(f"{API}/categories", headers=h, json={"name": "เครื่องเขียน"}).status_code == 409
    assert client.put(f"{API}/categories/{c['id']}", headers=h, json={"name": "เครื่องเขียน/สำนักงาน"}).json()["name"] == "เครื่องเขียน/สำนักงาน"
    used = [x for x in client.get(f"{API}/categories", headers=h).json() if x["name"] == "กาวและเทป"][0]
    assert client.delete(f"{API}/categories/{used['id']}", headers=h).status_code == 409
    assert client.delete(f"{API}/categories/{c['id']}", headers=h).status_code == 200


# ---------- returns and write-offs ----------
def test_customer_return_adds_stock_without_changing_cost(client):
    h = login(client, "admin")
    w, bins = first_wh(client, h)
    p = product(client, h, "OFF-001")
    before, cost = on_hand(client, h, p["id"]), Decimal(p["cost_price"])
    r = client.post(f"{API}/receipts/quick", headers=h, json={
        "warehouse_id": w["id"], "kind": "RETURN", "supplier_name": "โรงเรียนบ้านหนองแสง", "note": "แพ็กเกจบุบ",
        "lines": [{"product_id": p["id"], "location_id": bins[0]["id"], "qty": 2, "unit_cost": 1}]})
    assert r.status_code == 200, r.text
    assert r.json()["doc_no"].startswith("RT") and r.json()["kind"] == "RETURN"
    after = client.get(f"{API}/products/{p['id']}", headers=h).json()
    assert Decimal(after["on_hand"]) == before + 2
    assert abs(Decimal(after["cost_price"]) - cost) < Decimal("0.01")
    rep = client.get(f"{API}/reports/returns", headers=h).json()
    assert any(x["type"] == "ลูกค้าคืน" and x["doc_no"] == r.json()["doc_no"] for x in rep["rows"])


def test_supplier_return_needs_purchasing_permission(client):
    h = login(client, "staff")
    w, _ = first_wh(client, h)
    p = product(client, h, "OFF-001")
    body = {"type": "RETURN", "warehouse_id": w["id"], "customer_name": "บริษัท ศิลป์สยาม อาร์ตซัพพลาย จำกัด",
            "lines": [{"product_id": p["id"], "qty": 1}]}
    assert client.post(f"{API}/issues/quick", headers=h, json=body).status_code == 403
    m = login(client, "manager")
    before = on_hand(client, m, p["id"])
    r = client.post(f"{API}/issues/quick", headers=m, json=body)
    assert r.status_code == 200 and r.json()["doc_no"].startswith("RS")
    assert on_hand(client, m, p["id"]) == before - 1


def test_writeoff_needs_reason_and_permission_and_takes_chosen_lot(client):
    m = login(client, "manager")
    w, _ = first_wh(client, m)
    p = product(client, m, "GLU-001")
    bal = [b for b in client.get(f"{API}/stock?product_id={p['id']}&warehouse_id={w['id']}", headers=m).json()
           if b["location_kind"] == "bin"]
    late = sorted(bal, key=lambda b: b["exp_date"] or "")[-1]   # not the lot FEFO would take
    assert late["lot_id"]
    line = {"product_id": p["id"], "qty": 1, "location_id": late["location_id"], "lot_id": late["lot_id"]}
    body = {"type": "WRITEOFF", "warehouse_id": w["id"], "lines": [line]}
    assert client.post(f"{API}/issues/quick", headers=m, json=body).status_code == 422   # no reason
    s = login(client, "staff")
    assert client.post(f"{API}/issues/quick", headers=s, json={**body, "reason": "DAMAGED"}).status_code == 403
    r = client.post(f"{API}/issues/quick", headers=m, json={**body, "reason": "DAMAGED", "note": "กล่องแตก"})
    assert r.status_code == 200, r.text
    assert r.json()["doc_no"].startswith("WO") and r.json()["reason"] == "DAMAGED"
    after = [b for b in client.get(f"{API}/stock?product_id={p['id']}&warehouse_id={w['id']}", headers=m).json()
             if b["location_id"] == late["location_id"] and b["lot_no"] == late["lot_no"]]
    assert Decimal(after[0]["qty"]) == Decimal(late["qty"]) - 1
    rep = client.get(f"{API}/reports/returns", headers=m).json()
    row = [x for x in rep["rows"] if x["doc_no"] == r.json()["doc_no"]][0]
    assert row["reason"] == "เสียหาย" and row["type"] == "ตัดของเสีย"
    assert Decimal(rep["summary"]["มูลค่าของเสียที่ตัดทิ้ง"]) > 0


def test_sale_cannot_choose_lot(client):
    h = login(client, "admin")
    w, bins = first_wh(client, h)
    p = product(client, h, "OFF-001")
    r = client.post(f"{API}/issues/quick", headers=h, json={"type": "SALE", "warehouse_id": w["id"], "lines": [
        {"product_id": p["id"], "qty": 1, "location_id": bins[0]["id"]}]})
    assert r.status_code == 422


def test_cancelled_return_leaves_report(client):
    h = login(client, "admin")
    w, bins = first_wh(client, h)
    p = product(client, h, "OFF-001")
    r = client.post(f"{API}/receipts/quick", headers=h, json={"warehouse_id": w["id"], "kind": "RETURN", "lines": [
        {"product_id": p["id"], "location_id": bins[0]["id"], "qty": 1}]}).json()
    assert client.post(f"{API}/receipts/{r['id']}/cancel", headers=h).status_code == 200
    rep = client.get(f"{API}/reports/returns", headers=h).json()
    assert not [x for x in rep["rows"] if x["doc_no"] == r["doc_no"]]


# ---------- pack units ----------
def test_packs_saved_and_found_by_barcode(client):
    h = login(client, "admin")
    units = {u["code"]: u["id"] for u in client.get(f"{API}/units", headers=h).json()}
    p = product(client, h, "PEN-001")
    r = client.put(f"{API}/products/{p['id']}", headers=h, json={"packs": [
        {"unit_id": units["CS"], "factor": 24, "barcode": "18851000000021"}, {"unit_id": units["PK"], "factor": 6}]})
    assert r.status_code == 200, r.text
    assert [(x["unit"]["code"], Decimal(x["factor"])) for x in r.json()["packs"]] == [("PK", 6), ("CS", 24)]
    got = client.get(f"{API}/products/by-barcode/18851000000021", headers=h).json()
    assert got["id"] == p["id"] and Decimal(got["scanned_pack"]["factor"]) == 24
    assert client.get(f"{API}/products/by-barcode/PEN-001", headers=h).json()["scanned_pack"] is None
    assert [x["id"] for x in client.get(f"{API}/products?q=18851000000021", headers=h).json()] == [p["id"]]
    # the same barcode on another product, or the base unit as a pack, is refused
    other = product(client, h, "GLU-001")
    assert client.put(f"{API}/products/{other['id']}", headers=h, json={"barcodes": ["18851000000021"]}).status_code == 409
    assert client.put(f"{API}/products/{other['id']}", headers=h, json={"packs": [
        {"unit_id": units["CS"], "factor": 2, "barcode": "18851000000021"}]}).status_code == 409
    assert client.put(f"{API}/products/{p['id']}", headers=h, json={"packs": [
        {"unit_id": p["unit"]["id"], "factor": 2}]}).status_code == 422
    assert client.put(f"{API}/products/{p['id']}", headers=h, json={"packs": [
        {"unit_id": units["CS"], "factor": 1}]}).status_code == 422
    # saving the same packs again keeps the barcode
    again = client.put(f"{API}/products/{p['id']}", headers=h, json={"packs": [
        {"unit_id": units["CS"], "factor": 24, "barcode": "18851000000021"}]})
    assert again.status_code == 200 and len(again.json()["packs"]) == 1


# ---------- backup ----------
def test_export_has_every_table_but_no_secrets(client):
    from openpyxl import load_workbook
    h = login(client, "admin")
    assert client.get(f"{API}/admin/export", headers=login(client, "manager")).status_code == 403
    r = client.get(f"{API}/admin/export", headers=h)
    assert r.status_code == 200 and "warehouse-backup-" in r.headers["content-disposition"]
    wb = load_workbook(io.BytesIO(r.content), read_only=True)
    names = set(wb.sheetnames)
    assert {"README", "products", "stock_balances", "stock_movements", "users", "warehouses", "locations"} <= names
    assert "settings" not in names and "product_images" not in names
    users = list(wb["users"].iter_rows(values_only=True))
    assert "password_hash" not in users[0] and any("admin" in (r or ()) for r in users[1:])
    assert len(list(wb["products"].iter_rows(values_only=True))) == 13


# ---------- safe upgrade of an older database ----------
def test_migrate_adds_new_columns_and_permissions_keeping_data():
    from app import migrate, seed
    from app.db import Base
    from app.models import Permission, Role
    eng = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(eng)
    S = sessionmaker(bind=eng, expire_on_commit=False)
    with S() as s:
        roles = seed.base(s)
        seed.users(s, roles, "pw-test-123")
        seed.sample(s)
        s.commit()
    with eng.begin() as c:   # make it look like the database of the last version
        for t, col in [("goods_receipts", "kind"), ("issues", "reason"), ("warehouses", "is_active"),
                       ("locations", "is_active")]:
            c.execute(text(f'ALTER TABLE "{t}" DROP COLUMN "{col}"'))
        # SQLite cannot drop a column with a foreign key, so rebuild that table without them
        c.execute(text("CREATE TABLE il_old AS SELECT id, issue_id, product_id, qty, unit_price FROM issue_lines"))
        c.execute(text("DROP TABLE issue_lines"))
        c.execute(text("ALTER TABLE il_old RENAME TO issue_lines"))
        c.execute(text('DROP TABLE product_packs'))
        c.execute(text("DELETE FROM role_permissions WHERE permission_id IN "
                       "(SELECT id FROM permissions WHERE code IN ('setup.edit','stock.writeoff'))"))
        c.execute(text("DELETE FROM permissions WHERE code IN ('setup.edit','stock.writeoff')"))
        n_moves = c.execute(text("SELECT count(*) FROM stock_movements")).scalar()
    migrate.run(eng, S)
    insp = inspect(eng)
    assert "kind" in {c["name"] for c in insp.get_columns("goods_receipts")}
    assert "is_active" in {c["name"] for c in insp.get_columns("locations")}
    assert "product_packs" in insp.get_table_names()
    assert {"lot_id", "location_id"} <= {c["name"] for c in insp.get_columns("issue_lines")}
    with eng.begin() as c:
        assert c.execute(text("SELECT count(*) FROM stock_movements")).scalar() == n_moves
        assert c.execute(text("SELECT count(*) FROM locations WHERE is_active = 1")).scalar() > 0
        assert set(r[0] for r in c.execute(text("SELECT DISTINCT kind FROM goods_receipts"))) <= {"PURCHASE"}
    with S() as s:
        mgr = s.scalar(select(Role).where(Role.code == "manager"))
        staff = s.scalar(select(Role).where(Role.code == "staff"))
        assert {"setup.edit", "stock.writeoff"} <= {p.code for p in mgr.permissions}
        assert "stock.writeoff" not in {p.code for p in staff.permissions}
        assert s.scalar(select(Permission).where(Permission.code == "setup.edit")) is not None
    assert migrate.add_missing_columns(eng) == []   # running again changes nothing


def test_long_scanned_code_is_refused_cleanly(client):
    owner_headers = login(client, "admin")
    """A QR code longer than the 64-character column is a 422, not a database error."""
    unit = client.get("/api/v1/units", headers=owner_headers).json()[0]["id"]
    r = client.post("/api/v1/products", headers=owner_headers,
                    json={"sku": "QR-LONG", "name": "QR long", "base_unit_id": unit, "barcodes": ["x" * 65]})
    assert r.status_code == 422
    r = client.post("/api/v1/products", headers=owner_headers,
                    json={"sku": "QR-OK", "name": "QR ok", "base_unit_id": unit, "barcodes": ["https://example.com/p/123"]})
    assert r.status_code in (200, 201), r.text
    found = client.get(f"{API}/products/by-barcode/" + "https%3A%2F%2Fexample.com%2Fp%2F123", headers=owner_headers)
    assert found.status_code == 200 and found.json()["sku"] == "QR-OK", found.text


def test_restyle_renames_untouched_grocery_sample_only(session_factory, seeded):
    """The one-time switch renames old sample rows that nobody changed, keeps ids and stock, and runs once."""
    from app import restyle
    from app.models import Category, Product, Setting, Supplier
    with session_factory() as db:
        db.execute(text("DELETE FROM settings WHERE key = 'sample_theme'"))
        glue = db.scalar(select(Product).where(Product.sku == "GLU-001"))
        pen = db.scalar(select(Product).where(Product.sku == "PEN-001"))
        old_cat = Category(name="เครื่องดื่ม")
        db.add(old_cat)
        db.flush()
        glue.sku, glue.name, glue.category_id = "BEV-001", "น้ำดื่ม 600 มล. (แพ็ก 12)", old_cat.id  # untouched old sample
        pen.sku, pen.name = "BEV-002", "กาแฟเย็นของฉัน"                                              # renamed by a person
        sup = db.scalar(select(Supplier).where(Supplier.code == "SUP-01"))
        sup.name = "บริษัท น้ำใส เบฟเวอเรจ จำกัด"
        gid = glue.id
        db.commit()
    assert restyle.run(session_factory) == "renamed 1"
    with session_factory() as db:
        g = db.get(Product, gid)
        assert g.sku == "GLU-001" and g.name.startswith("กาวแท่ง") and g.category.name == "กาวและเทป"
        assert db.scalar(select(Product).where(Product.sku == "BEV-002")).name == "กาแฟเย็นของฉัน"
        assert not db.scalar(select(Category).where(Category.name == "เครื่องดื่ม"))
        assert db.scalar(select(Supplier).where(Supplier.code == "SUP-01")).name.startswith("บริษัท ปากกาไทย")
        assert db.get(Setting, "sample_theme")
    assert restyle.run(session_factory) == "already done"


# ---------- SKU must be barcode-safe (Thai typed by mistake broke the label) ----------
def test_sku_rejects_thai_and_spaces_and_can_be_corrected(client):
    h = login(client, "admin")
    unit = client.get(f"{API}/units", headers=h).json()[0]["id"]
    body = {"name": "ปากกา", "base_unit_id": unit, "sale_price": "10"}
    for bad in ("\u0e35\u0e4a", "ปากกา-01", "PEN 01", "-PEN"):
        r = client.post(f"{API}/products", headers=h, json={**body, "sku": bad})
        assert r.status_code == 422 and r.json()["code"] == "BAD_SKU", bad
    r = client.post(f"{API}/products", headers=h, json={**body, "sku": "PEN-0099"})
    assert r.status_code == 200
    pid = r.json()["id"]
    # the SKU can now be changed on edit, checked the same way
    assert client.put(f"{API}/products/{pid}", headers=h, json={"sku": "ปากกา"}).json()["code"] == "BAD_SKU"
    assert client.put(f"{API}/products/{pid}", headers=h, json={"sku": "PEN-001"}).status_code == 409
    r = client.put(f"{API}/products/{pid}", headers=h, json={"sku": "PEN-0100", "sale_price": "12"})
    assert r.status_code == 200 and r.json()["sku"] == "PEN-0100"
    assert product(client, h, "PEN-0100")["id"] == pid


def test_old_product_with_bad_sku_can_still_be_edited(client, session_factory):
    h = login(client, "admin")
    unit = client.get(f"{API}/units", headers=h).json()[0]["id"]
    pid = client.post(f"{API}/products", headers=h, json={"sku": "TMP-1", "name": "ปากกา", "base_unit_id": unit}).json()["id"]
    with session_factory() as s:   # a row saved before the check existed
        s.execute(text("UPDATE products SET sku = :s WHERE id = :i"), {"s": "\u0e35\u0e4a", "i": pid})
        s.commit()
    r = client.put(f"{API}/products/{pid}", headers=h, json={"sku": "\u0e35\u0e4a", "sale_price": "15"})
    assert r.status_code == 200 and r.json()["sale_price"] in ("15", "15.00", "15.0000")


def test_import_flags_thai_sku(client):
    m = login(client, "manager")
    csv_text = ("sku,name,unit\n" "ปากกา01,ปากกา,EA\n" "PEN-9001,ปากกา,EA\n")
    r = client.post(f"{API}/import/products", headers=m, files={"file": ("p.csv", csv_text.encode(), "text/csv")}).json()
    assert r["errors"] == 1
    bad = [x for x in r["rows"] if x["errors"]][0]
    assert any("SKU ใช้ได้เฉพาะ" in e for e in bad["errors"])
