from decimal import Decimal

from conftest import login


def first_ids(client, h):
    w = client.get("/api/v1/warehouses", headers=h).json()[0]
    loc = client.get(f"/api/v1/warehouses/{w['id']}/locations", headers=h).json()[0]
    prod = client.get("/api/v1/products?q=HOM-001", headers=h).json()[0]
    return w, loc, prod


def test_login_and_me(client):
    h = login(client, "manager")
    me = client.get("/api/v1/auth/me", headers=h).json()
    assert me["role"] == "manager" and "receipt.confirm" in me["permissions"]


def test_bad_login(client):
    r = client.post("/api/v1/auth/login", json={"username": "manager", "password": "wrong"})
    assert r.status_code == 401 and r.json()["code"] == "BAD_LOGIN"


def test_requires_token(client):
    assert client.get("/api/v1/products").status_code == 401


def test_sales_cannot_edit_products_or_see_cost(client):
    h = login(client, "sales")
    r = client.post("/api/v1/products", headers=h, json={"sku": "X", "name": "X", "base_unit_id": 1})
    assert r.status_code == 403
    prod = client.get("/api/v1/products", headers=h).json()[0]
    assert prod["cost_price"] is None


def test_barcode_lookup(client):
    h = login(client, "staff")
    prod = client.get("/api/v1/products?q=BEV-001", headers=h).json()[0]
    code = prod["barcodes"][0]["barcode"]
    assert client.get(f"/api/v1/products/by-barcode/{code}", headers=h).json()["sku"] == "BEV-001"


def test_receipt_confirm_and_cancel_flow(client):
    h = login(client, "manager")
    w, loc, prod = first_ids(client, h)
    before = Decimal(prod["on_hand"])
    r = client.post("/api/v1/receipts", headers=h, json={"warehouse_id": w["id"], "supplier_name": "บริษัท ทดสอบ",
                    "lines": [{"product_id": prod["id"], "location_id": loc["id"], "qty": 12, "unit_cost": 120}]})
    assert r.status_code == 200
    gr = r.json()
    assert gr["status"] == "draft" and gr["doc_no"].startswith("GR-")
    # draft does not change stock
    assert Decimal(client.get(f"/api/v1/products/{prod['id']}", headers=h).json()["on_hand"]) == before
    r = client.post(f"/api/v1/receipts/{gr['id']}/confirm", headers={**h, "Idempotency-Key": "k1"})
    assert r.json()["status"] == "confirmed"
    # double tap with same key does nothing more
    r = client.post(f"/api/v1/receipts/{gr['id']}/confirm", headers={**h, "Idempotency-Key": "k1"})
    assert r.status_code == 200
    assert Decimal(client.get(f"/api/v1/products/{prod['id']}", headers=h).json()["on_hand"]) == before + 12
    card = client.get(f"/api/v1/stock/card/{prod['id']}", headers=h).json()
    assert card[0]["move_type"] == "RECEIPT"
    r = client.post(f"/api/v1/receipts/{gr['id']}/cancel", headers=h)
    assert r.json()["status"] == "cancelled"
    assert Decimal(client.get(f"/api/v1/products/{prod['id']}", headers=h).json()["on_hand"]) == before


def test_sale_preview_confirm_and_shortage(client):
    h = login(client, "sales")
    w, loc, _ = first_ids(client, h)
    prod = client.get("/api/v1/products?q=BEV-001", headers=h).json()[0]
    stock = client.get(f"/api/v1/stock?product_id={prod['id']}&warehouse_id={w['id']}", headers=h).json()
    have = sum(Decimal(s["qty"]) for s in stock)
    body = {"type": "SALE", "warehouse_id": w["id"], "lines": [{"product_id": prod["id"], "qty": 1, "unit_price": 55}]}
    prev = client.post("/api/v1/issues/preview-lots", headers=h, json=body).json()
    assert prev[0]["picks"][0]["lot_no"]
    doc = client.post("/api/v1/issues", headers=h, json=body).json()
    assert doc["doc_no"].startswith("SO-")
    assert client.post(f"/api/v1/issues/{doc['id']}/confirm", headers=h).json()["status"] == "confirmed"
    too_much = {**body, "lines": [{"product_id": prod["id"], "qty": str(have + 1000)}]}
    doc2 = client.post("/api/v1/issues", headers=h, json=too_much).json()
    r = client.post(f"/api/v1/issues/{doc2['id']}/confirm", headers=h)
    assert r.status_code == 409 and r.json()["code"] == "INSUFFICIENT_STOCK"


def test_sales_cannot_cancel(client):
    h = login(client, "sales")
    w, loc, prod = first_ids(client, h)
    doc = client.post("/api/v1/issues", headers=h, json={"warehouse_id": w["id"],
                      "lines": [{"product_id": prod["id"], "qty": 1}]}).json()
    assert client.post(f"/api/v1/issues/{doc['id']}/cancel", headers=h).status_code == 403


def test_duplicate_sku_and_barcode(client):
    h = login(client, "manager")
    r = client.post("/api/v1/products", headers=h, json={"sku": "BEV-001", "name": "ซ้ำ", "base_unit_id": 1})
    assert r.json()["code"] == "DUPLICATE_SKU"
    r = client.post("/api/v1/products", headers=h, json={"sku": "NEW-1", "name": "ใหม่", "base_unit_id": 1,
                                                          "barcodes": ["8851000000000"]})
    assert r.json()["code"] == "DUPLICATE_BARCODE"
    r = client.post("/api/v1/products", headers=h, json={"sku": "NEW-1", "name": "ใหม่", "base_unit_id": 1,
                                                          "barcodes": ["123"]})
    assert r.status_code == 200


def test_dashboard_and_audit(client):
    h = login(client, "admin")
    d = client.get("/api/v1/dashboard/summary", headers=h).json()
    assert d["product_count"] == 12 and len(d["last7"]) == 7 and d["stock_value"] is not None
    assert d["by_category"] and d["recent_moves"] and 0 <= d["healthy_pct"] <= 100
    assert sum(float(x["out"]) for x in d["last7"]) > 0 and len(d["top_out"]) <= 5
    s = client.get("/api/v1/dashboard/summary", headers=login(client, "sales")).json()
    assert s["stock_value"] is None and all(c["value"] is None for c in s["by_category"])
    logs = client.get("/api/v1/audit-logs", headers=h).json()
    assert any(l["action"] == "login" for l in logs)
    assert client.get("/api/v1/audit-logs", headers=login(client, "staff")).status_code == 403
