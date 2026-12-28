from decimal import Decimal

from sqlalchemy import func, select

API = "/api/v1"


def login(client, username, password="pw-test-123"):
    r = client.post(f"{API}/auth/login", json={"username": username, "password": password})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def whs(client, h):
    return client.get(f"{API}/warehouses", headers=h).json()


def locs(client, h, wid, kind="bin"):
    return [l for l in client.get(f"{API}/warehouses/{wid}/locations", headers=h).json() if kind is None or l["kind"] == kind]


def product(client, h, sku):
    return [p for p in client.get(f"{API}/products?q={sku}", headers=h).json() if p["sku"] == sku][0]


def stock_rows(client, h, pid, wid=None):
    url = f"{API}/stock?product_id={pid}" + (f"&warehouse_id={wid}" if wid else "")
    return client.get(url, headers=h).json()


def wh_total(client, h, pid, wid):
    return sum(Decimal(r["qty"]) for r in stock_rows(client, h, pid, wid))


def invariants(session_factory):
    """Return a list of problems: ledger sum != balance sum per product, or negative balances."""
    from app.models import StockBalance, StockMovement
    s = session_factory()
    try:
        moves = dict(s.execute(select(StockMovement.product_id, func.sum(StockMovement.qty))
                               .group_by(StockMovement.product_id)).all())
        bals = dict(s.execute(select(StockBalance.product_id, func.sum(StockBalance.qty))
                              .group_by(StockBalance.product_id)).all())
        probs = [f"product {k}: ledger {moves.get(k, 0)} != balances {bals.get(k, 0)}"
                 for k in set(moves) | set(bals) if Decimal(str(moves.get(k, 0))) != Decimal(str(bals.get(k, 0)))]
        # per bin too
        mb = {(a, b, c): q for a, b, c, q in s.execute(select(StockMovement.product_id, StockMovement.location_id,
              StockMovement.lot_id, func.sum(StockMovement.qty)).group_by(StockMovement.product_id,
              StockMovement.location_id, StockMovement.lot_id)).all()}
        bb = {(a, b, c): q for a, b, c, q in s.execute(select(StockBalance.product_id, StockBalance.location_id,
              StockBalance.lot_id, func.sum(StockBalance.qty)).group_by(StockBalance.product_id,
              StockBalance.location_id, StockBalance.lot_id)).all()}
        probs += [f"bin {k}: ledger {mb.get(k, 0)} != balance {bb.get(k, 0)}" for k in set(mb) | set(bb)
                  if Decimal(str(mb.get(k, 0))) != Decimal(str(bb.get(k, 0)))]
        neg = s.execute(select(StockBalance.id, StockBalance.qty).where(StockBalance.qty < 0)).all()
        probs += [f"negative balance id={i} qty={q}" for i, q in neg]
        return probs
    finally:
        s.close()


def receive_quick(client, h, wid, loc_id, pid, qty, lot=None, exp=None, key=None, cost=10):
    line = {"product_id": pid, "location_id": loc_id, "qty": str(qty), "unit_cost": cost}
    if lot:
        line.update(lot_no=lot, exp_date=exp or "2030-01-01")
    hdr = dict(h)
    if key:
        hdr["Idempotency-Key"] = key
    return client.post(f"{API}/receipts/quick", headers=hdr, json={"warehouse_id": wid, "lines": [line]})


def sell_quick(client, h, wid, pid, qty, key=None, type_="SALE"):
    hdr = dict(h)
    if key:
        hdr["Idempotency-Key"] = key
    return client.post(f"{API}/issues/quick", headers=hdr, json={
        "warehouse_id": wid, "type": type_, "lines": [{"product_id": pid, "qty": str(qty), "unit_price": 1}]})


def new_product(client, h, sku, track=False):
    units = client.get(f"{API}/units", headers=h).json()
    r = client.post(f"{API}/products", headers=h, json={"sku": sku, "name": "ทดสอบ " + sku, "base_unit_id": units[0]["id"],
                                                          "sale_price": 10, "track_lot": track, "track_expiry": track})
    assert r.status_code == 200, r.text
    return r.json()


def make_so(client, h, wid, pid, qty, confirm=True):
    cust = client.get(f"{API}/customers", headers=h).json()[0]
    r = client.post(f"{API}/sales-orders", headers=h, json={"customer_id": cust["id"], "warehouse_id": wid,
                                                            "lines": [{"product_id": pid, "qty": str(qty)}]})
    assert r.status_code == 200, r.text
    so = r.json()
    if confirm:
        r = client.post(f"{API}/sales-orders/{so['id']}/confirm", headers=h)
        return r
    return so
