"""Tests for phases 2-4: transfers, counts, putaway, purchasing, sales orders and picking,
reports, KPIs, users/roles, import, warehouse limits and safe retries."""
import io
from decimal import Decimal

from conftest import login

API = "/api/v1"


def wh(client, h, i=0):
    return client.get(f"{API}/warehouses", headers=h).json()[i]


def locs(client, h, wid, kind="bin"):
    return [l for l in client.get(f"{API}/warehouses/{wid}/locations", headers=h).json() if l["kind"] == kind]


def product(client, h, sku):
    return client.get(f"{API}/products?q={sku}", headers=h).json()[0]


def total(client, h, pid):
    return sum(Decimal(r["qty"]) for r in client.get(f"{API}/stock?product_id={pid}", headers=h).json())


def ledger_matches(db):
    """Sum of the ledger must equal the cached balances for every product."""
    from sqlalchemy import func, select
    from app.models import StockBalance, StockMovement
    moves = dict(db.execute(select(StockMovement.product_id, func.sum(StockMovement.qty)).group_by(StockMovement.product_id)).all())
    bals = dict(db.execute(select(StockBalance.product_id, func.sum(StockBalance.qty)).group_by(StockBalance.product_id)).all())
    return all(Decimal(moves.get(k, 0)) == Decimal(bals.get(k, 0)) for k in set(moves) | set(bals))


# ---------- phase 2 ----------
def test_transfer_between_warehouses_keeps_lot_and_total(client, session_factory):
    h = login(client, "staff")
    a, b = wh(client, h, 0), wh(client, h, 1)
    p = product(client, h, "BEV-001")
    before = total(client, h, p["id"])
    to = locs(client, h, b["id"])[0]
    r = client.post(f"{API}/transfers?confirm=true", headers=h, json={
        "from_warehouse_id": a["id"], "to_warehouse_id": b["id"],
        "lines": [{"product_id": p["id"], "qty": 3, "to_location_id": to["id"]}]})
    assert r.status_code == 200, r.text
    t = r.json()
    assert t["status"] == "confirmed" and t["doc_no"].startswith("TR-")
    assert total(client, h, p["id"]) == before
    rows = [x for x in client.get(f"{API}/stock?product_id={p['id']}&warehouse_id={b['id']}", headers=h).json()
            if x["location_code"] == to["code"]]
    assert rows and all(x["lot_no"] for x in rows)  # lot travels with the goods
    s = session_factory()
    assert ledger_matches(s)
    s.close()


def test_transfer_rejects_wrong_location_and_too_much(client):
    h = login(client, "staff")
    a, b = wh(client, h, 0), wh(client, h, 1)
    p = product(client, h, "HOM-001")
    wrong = locs(client, h, a["id"])[0]
    r = client.post(f"{API}/transfers", headers=h, json={"from_warehouse_id": a["id"], "to_warehouse_id": b["id"],
                                                         "lines": [{"product_id": p["id"], "qty": 1, "to_location_id": wrong["id"]}]})
    assert r.status_code == 422
    good = locs(client, h, b["id"])[0]
    r = client.post(f"{API}/transfers?confirm=true", headers=h, json={
        "from_warehouse_id": a["id"], "to_warehouse_id": b["id"],
        "lines": [{"product_id": p["id"], "qty": 99999, "to_location_id": good["id"]}]})
    assert r.status_code == 409 and r.json()["code"] == "INSUFFICIENT_STOCK"


def test_transfer_cancel_moves_back(client):
    h = login(client, "manager")
    a = wh(client, h, 0)
    p = product(client, h, "HOM-002")
    bins = locs(client, h, a["id"])
    src = client.get(f"{API}/stock?product_id={p['id']}&warehouse_id={a['id']}", headers=h).json()[0]
    dst = next(l for l in bins if l["code"] != src["location_code"])
    t = client.post(f"{API}/transfers?confirm=true", headers=h, json={
        "from_warehouse_id": a["id"], "to_warehouse_id": a["id"],
        "lines": [{"product_id": p["id"], "qty": 1, "to_location_id": dst["id"]}]}).json()
    r = client.post(f"{API}/transfers/{t['id']}/cancel", headers=h)
    assert r.status_code == 200 and r.json()["status"] == "cancelled"


def test_putaway_prefers_bin_with_same_product(client):
    h = login(client, "staff")
    a = wh(client, h, 0)
    p = product(client, h, "FOO-001")
    s = client.get(f"{API}/putaway/suggest?product_id={p['id']}&warehouse_id={a['id']}", headers=h).json()
    have = {x["location_code"] for x in client.get(f"{API}/stock?product_id={p['id']}&warehouse_id={a['id']}", headers=h).json()}
    assert s["code"] in have


def test_count_blind_for_staff_and_adjusts_on_post(client, session_factory):
    m, st = login(client, "manager"), login(client, "staff")
    a = wh(client, m, 0)
    c = client.post(f"{API}/counts", headers=m, json={"warehouse_id": a["id"], "zone": "A"}).json()
    assert c["doc_no"].startswith("CNT-") and c["lines"]
    seen = client.get(f"{API}/counts/{c['id']}", headers=st).json()
    assert seen["show_expected"] is False and all(l["expected_qty"] is None for l in seen["lines"])
    line = c["lines"][0]
    exp = Decimal(line["expected_qty"])
    pid = line["product_id"]
    before = total(client, m, pid)
    r = client.post(f"{API}/counts/{c['id']}/entries", headers=st,
                    json={"entries": [{"line_id": line["id"], "counted_qty": str(exp - 2)}]})
    assert r.status_code == 200
    assert client.post(f"{API}/counts/{c['id']}/post", headers=st).status_code == 403  # staff cannot post
    done = client.post(f"{API}/counts/{c['id']}/post", headers=m).json()
    assert done["status"] == "posted" and done["accuracy"] == 0.0
    assert total(client, m, pid) == before - 2
    s = session_factory()
    assert ledger_matches(s)
    s.close()


def test_count_found_item_adds_stock(client):
    m = login(client, "manager")
    a = wh(client, m, 0)
    c = client.post(f"{API}/counts", headers=m, json={"warehouse_id": a["id"]}).json()
    p = product(client, m, "HOM-003")  # no expiry tracking
    loc = locs(client, m, a["id"])[-1]
    before = total(client, m, p["id"])
    r = client.post(f"{API}/counts/{c['id']}/entries", headers=m, json={"entries": [
        {"product_id": p["id"], "location_id": loc["id"], "counted_qty": "4"}]})
    assert r.status_code == 200
    line = next(l for l in r.json()["lines"] if l["product_id"] == p["id"] and l["location_id"] == loc["id"])
    extra = Decimal(line["counted_qty"]) - Decimal(line["expected_qty"])
    client.post(f"{API}/counts/{c['id']}/post", headers=m)
    assert total(client, m, p["id"]) == before + extra


def test_line_alert_hook_collects_messages(client, monkeypatch):
    from app import notify
    sent = []
    monkeypatch.setattr(notify, "push", lambda token, to, text, timeout=8.0: (sent.append(text) or (True, "200")))
    m = login(client, "admin")
    assert client.put(f"{API}/settings/line", headers=m, json={"line_token": "tok-1234567890", "line_to": "U123"}).json()["configured"]
    a = wh(client, m, 0)
    p = client.get(f"{API}/products?low=true", headers=m).json()[0]  # already low, so any sale raises an alert
    for al in client.get(f"{API}/alerts", headers=m).json():
        client.post(f"{API}/alerts/{al['id']}/read", headers=m)
    r = client.post(f"{API}/issues/quick", headers=m, json={"warehouse_id": a["id"], "type": "SALE",
                                                            "lines": [{"product_id": p["id"], "qty": 1}]})
    assert r.status_code == 200, r.text
    import time
    for _ in range(20):
        if sent:
            break
        time.sleep(0.05)
    assert sent and p["name"] in sent[0]


# ---------- phase 3 ----------
def test_po_suggest_create_approve_receive_partial_then_full(client):
    m = login(client, "manager")
    a = wh(client, m, 0)
    groups = client.get(f"{API}/purchase-orders/suggest", headers=m).json()
    assert groups and groups[0]["items"]
    g = groups[0]
    item = g["items"][0]
    po = client.post(f"{API}/purchase-orders", headers=m, json={
        "supplier_id": g["supplier_id"], "warehouse_id": a["id"],
        "lines": [{"product_id": item["product_id"], "qty": 10, "unit_cost": 5}]}).json()
    assert po["status"] == "draft" and po["doc_no"].startswith("PO-")
    assert client.post(f"{API}/purchase-orders/{po['id']}/receive", headers=m, json={"lines": [
        {"po_line_id": po["lines"][0]["id"], "qty": 1, "location_id": locs(client, m, a["id"])[0]["id"]}]}).status_code == 409
    po = client.post(f"{API}/purchase-orders/{po['id']}/approve", headers=m).json()
    line = po["lines"][0]
    lot = {"lot_no": "PO-LOT-1", "exp_date": "2027-12-31"} if line["track_expiry"] else {}
    loc = locs(client, m, a["id"])[0]["id"]
    r = client.post(f"{API}/purchase-orders/{po['id']}/receive", headers=m, json={"lines": [
        {"po_line_id": line["id"], "qty": 4, "location_id": loc, **lot}]})
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "partial" and r.json()["receipt_no"].startswith("GR-")
    over = client.post(f"{API}/purchase-orders/{po['id']}/receive", headers=m, json={"lines": [
        {"po_line_id": line["id"], "qty": 7, "location_id": loc, **lot}]})
    assert over.status_code == 409 and over.json()["code"] == "OVER_RECEIPT"
    r = client.post(f"{API}/purchase-orders/{po['id']}/receive", headers=m, json={"lines": [
        {"po_line_id": line["id"], "qty": 6, "location_id": loc, **lot}]})
    assert r.json()["status"] == "received"
    # cancelling one of the receipts puts the PO back to partial
    gr = client.get(f"{API}/receipts", headers=m).json()[0]
    assert client.post(f"{API}/receipts/{gr['id']}/cancel", headers=m).status_code == 200
    assert client.get(f"{API}/purchase-orders/{po['id']}", headers=m).json()["status"] == "partial"


def test_sales_order_wave_pick_pack_ship(client, session_factory):
    m = login(client, "manager")
    a = wh(client, m, 0)
    cust = client.get(f"{API}/customers", headers=m).json()[0]
    p1, p2 = product(client, m, "BEV-001"), product(client, m, "HOM-001")
    t1, t2 = total(client, m, p1["id"]), total(client, m, p2["id"])
    orders = []
    for lines in ([{"product_id": p1["id"], "qty": 2}], [{"product_id": p1["id"], "qty": 1}, {"product_id": p2["id"], "qty": 1}]):
        so = client.post(f"{API}/sales-orders", headers=m, json={"customer_id": cust["id"], "warehouse_id": a["id"], "lines": lines}).json()
        assert so["doc_no"].startswith("OD-")
        so = client.post(f"{API}/sales-orders/{so['id']}/confirm", headers=m).json()
        assert so["status"] == "confirmed"
        orders.append(so)
    assert client.post(f"{API}/sales-orders/{orders[0]['id']}/pack", headers=m, json={"boxes": 1}).status_code == 409
    wave = client.post(f"{API}/waves", headers=m, json={"order_ids": [o["id"] for o in orders]}).json()
    assert wave["doc_no"].startswith("WV-") and wave["total"] >= 2
    seqs = [t["seq"] for t in wave["tasks"]]
    assert seqs == sorted(seqs)
    for t in wave["tasks"]:
        wave = client.post(f"{API}/waves/{wave['id']}/tasks/{t['id']}/pick", headers=m).json()
    assert wave["status"] == "done"
    assert total(client, m, p1["id"]) == t1  # still in the warehouse, now in the PACK area
    pack_rows = [r for r in client.get(f"{API}/stock?product_id={p1['id']}&warehouse_id={a['id']}", headers=m).json()
                 if r["location_code"] == "PACK"]
    assert sum(Decimal(r["qty"]) for r in pack_rows) == 3
    for o in orders:
        assert client.get(f"{API}/sales-orders/{o['id']}", headers=m).json()["status"] == "picked"
        assert client.post(f"{API}/sales-orders/{o['id']}/pack", headers=m, json={"boxes": 1}).json()["status"] == "packed"
        r = client.post(f"{API}/sales-orders/{o['id']}/ship", headers=m, json={"carrier": "ไปรษณีย์ไทย", "tracking_no": "EF123TH"})
        assert r.json()["status"] == "shipped", r.text
    assert total(client, m, p1["id"]) == t1 - 3 and total(client, m, p2["id"]) == t2 - 1
    s = session_factory()
    assert ledger_matches(s)
    s.close()


def test_quick_sale_cannot_take_goods_from_pack_area(client):
    m = login(client, "manager")
    a = wh(client, m, 0)
    p = product(client, m, "ELE-002")
    have = total(client, m, p["id"]) - sum(Decimal(r["qty"]) for r in client.get(f"{API}/stock?product_id={p['id']}", headers=m).json()
                                         if r["warehouse_id"] != a["id"])
    cust = client.get(f"{API}/customers", headers=m).json()[0]
    so = client.post(f"{API}/sales-orders", headers=m, json={"customer_id": cust["id"], "warehouse_id": a["id"],
                                                             "lines": [{"product_id": p["id"], "qty": str(have)}]}).json()
    client.post(f"{API}/sales-orders/{so['id']}/confirm", headers=m)
    w = client.post(f"{API}/waves", headers=m, json={"order_ids": [so["id"]]}).json()
    for t in w["tasks"]:
        client.post(f"{API}/waves/{w['id']}/tasks/{t['id']}/pick", headers=m)
    r = client.post(f"{API}/issues/quick", headers=m, json={"warehouse_id": a["id"], "type": "SALE",
                                                            "lines": [{"product_id": p["id"], "qty": 1}]})
    assert r.status_code == 409


def test_confirm_order_checks_stock_promised_to_other_orders(client):
    m = login(client, "manager")
    a = wh(client, m, 0)
    p = product(client, m, "PER-002")
    have = sum(Decimal(r["qty"]) for r in client.get(f"{API}/stock?product_id={p['id']}&warehouse_id={a['id']}", headers=m).json())
    cust = client.get(f"{API}/customers", headers=m).json()[0]
    mk = lambda q: client.post(f"{API}/sales-orders", headers=m, json={"customer_id": cust["id"], "warehouse_id": a["id"],
                                                                       "lines": [{"product_id": p["id"], "qty": str(q)}]}).json()
    s1, s2 = mk(have), mk(1)
    assert client.post(f"{API}/sales-orders/{s1['id']}/confirm", headers=m).status_code == 200
    r = client.post(f"{API}/sales-orders/{s2['id']}/confirm", headers=m)
    assert r.status_code == 409 and r.json()["code"] == "INSUFFICIENT_STOCK"


def test_reports_json_excel_pdf_and_cost_hidden(client):
    m, s = login(client, "manager"), login(client, "sales")
    kinds = [r["key"] for r in client.get(f"{API}/reports", headers=m).json()]
    assert {"stock", "valuation", "movements", "reorder", "expiry", "sales", "counts"} <= set(kinds)
    for k in kinds:
        r = client.get(f"{API}/reports/{k}", headers=m)
        assert r.status_code == 200, (k, r.text)
        assert "columns" in r.json()
    x = client.get(f"{API}/reports/stock?format=xlsx", headers=m)
    assert x.status_code == 200 and x.content[:2] == b"PK"
    pdf = client.get(f"{API}/reports/stock?format=pdf", headers=m)
    assert pdf.status_code == 200 and pdf.content[:4] == b"%PDF"
    assert client.get(f"{API}/reports/stock", headers=s).status_code == 403  # sales has no report.view
    v = login(client, "viewer")
    assert client.get(f"{API}/reports/stock", headers=v).status_code == 200


def test_kpis(client):
    m = login(client, "manager")
    k = client.get(f"{API}/kpis", headers=m).json()
    assert k["turnover"] >= 0 and k["days_cover"] and "orders_total" in k


# ---------- phase 4 ----------
def test_roles_and_users_admin(client):
    adm = login(client, "admin")
    perms = [p["code"] for p in client.get(f"{API}/permissions", headers=adm).json()]
    assert "count.manage" in perms
    role = client.post(f"{API}/roles", headers=adm, json={"code": "counter", "name": "คนนับสต็อก",
                                                          "permissions": ["stock.view", "count.enter"]}).json()
    a = wh(client, adm, 1)
    u = client.post(f"{API}/users", headers=adm, json={"username": "nub1", "full_name": "นับ หนึ่ง", "role_id": role["id"],
                                                        "password": "pw-test-123", "warehouse_ids": [a["id"]]}).json()
    assert u["warehouse_ids"] == [a["id"]]
    h = login(client, "nub1")
    assert [w["id"] for w in client.get(f"{API}/warehouses", headers=h).json()] == [a["id"]]
    assert client.post(f"{API}/counts", headers=h, json={"warehouse_id": a["id"]}).status_code == 403
    # role change signs the user out
    client.put(f"{API}/users/{u['id']}", headers=adm, json={"is_active": False})
    assert client.get(f"{API}/auth/me", headers=h).status_code == 401
    assert client.delete(f"{API}/roles/{role['id']}", headers=adm).status_code == 409
    assert client.get(f"{API}/users", headers=login(client, "manager")).status_code == 403


def test_admin_cannot_lock_self_out(client):
    adm = login(client, "admin")
    me = client.get(f"{API}/auth/me", headers=adm).json()
    users = client.get(f"{API}/users", headers=adm).json()
    mine = next(u for u in users if u["username"] == "admin")
    assert client.put(f"{API}/users/{mine['id']}", headers=adm, json={"is_active": False}).status_code == 409
    role = next(r for r in client.get(f"{API}/roles", headers=adm).json() if r["code"] == me["role"])
    assert client.put(f"{API}/roles/{role['id']}", headers=adm, json={"permissions": ["stock.view"]}).status_code == 409


def test_warehouse_limit_blocks_other_warehouse(client):
    adm = login(client, "admin")
    staff = next(u for u in client.get(f"{API}/users", headers=adm).json() if u["username"] == "staff")
    a, b = wh(client, adm, 0), wh(client, adm, 1)
    client.put(f"{API}/users/{staff['id']}", headers=adm, json={"warehouse_ids": [a["id"]]})
    h = login(client, "staff")
    p = product(client, h, "HOM-001")
    r = client.post(f"{API}/issues/quick", headers=h, json={"warehouse_id": b["id"], "type": "ISSUE",
                                                            "lines": [{"product_id": p["id"], "qty": 1}]})
    assert r.status_code == 403 and r.json()["code"] == "FORBIDDEN_WAREHOUSE"


def test_import_preview_errors_then_commit(client):
    m = login(client, "manager")
    csv_text = ("รหัส SKU*,ชื่อสินค้า*,หมวด,หน่วย (รหัส)*,ราคาขาย,จุดสั่งซื้อ,จำนวนสั่งต่อครั้ง,มีวันหมดอายุ (ใช่/ไม่),บาร์โค้ด,รหัสผู้ขาย\n"
                "IMP-001,น้ำปลา 700 มล.,เครื่องปรุง,BTL,25,24,72,ใช่,8850000000001,SUP-02\n"
                "IMP-002,ซอส,เครื่องปรุง,XXX,abc,,,,,\n")
    r = client.post(f"{API}/import/products", headers=m, files={"file": ("p.csv", csv_text.encode(), "text/csv")}).json()
    assert r["total"] == 2 and r["errors"] == 1 and not r["committed"]
    bad = client.post(f"{API}/import/products?commit=true", headers=m, files={"file": ("p.csv", csv_text.encode(), "text/csv")})
    assert bad.status_code == 422
    good = csv_text.splitlines()[:2]
    r = client.post(f"{API}/import/products?commit=true", headers=m,
                    files={"file": ("p.csv", ("\n".join(good) + "\n").encode(), "text/csv")}).json()
    assert r["committed"] and r["added"] == 1
    p = client.get(f"{API}/products/by-barcode/8850000000001", headers=m).json()
    assert p["sku"] == "IMP-001" and p["track_expiry"] is True
    # Excel template round trip
    t = client.get(f"{API}/import/products/template", headers=m)
    assert t.content[:2] == b"PK"
    r = client.post(f"{API}/import/products", headers=m, files={"file": ("t.xlsx", t.content, "application/octet-stream")}).json()
    assert r["total"] == 1 and r["errors"] == 0
    assert client.post(f"{API}/import/products", headers=login(client, "staff"),
                       files={"file": ("p.csv", b"x", "text/csv")}).status_code == 403


def test_offline_retry_is_done_once(client):
    h = login(client, "staff")
    a = wh(client, h, 0)
    p = product(client, h, "HOM-001")
    loc = locs(client, h, a["id"])[0]
    before = total(client, h, p["id"])
    body = {"warehouse_id": a["id"], "lines": [{"product_id": p["id"], "location_id": loc["id"], "qty": 2, "unit_cost": 100}]}
    hk = {**h, "Idempotency-Key": "offline-op-1"}
    r1 = client.post(f"{API}/receipts/quick", headers=hk, json=body).json()
    r2 = client.post(f"{API}/receipts/quick", headers=hk, json=body).json()
    assert r1["id"] == r2["id"] and total(client, h, p["id"]) == before + 2
    s1 = client.post(f"{API}/issues/quick", headers={**h, "Idempotency-Key": "offline-op-2"},
                     json={"warehouse_id": a["id"], "type": "SALE", "lines": [{"product_id": p["id"], "qty": 1}]}).json()
    s2 = client.post(f"{API}/issues/quick", headers={**h, "Idempotency-Key": "offline-op-2"},
                     json={"warehouse_id": a["id"], "type": "SALE", "lines": [{"product_id": p["id"], "qty": 1}]}).json()
    assert s1["id"] == s2["id"] and total(client, h, p["id"]) == before + 1
