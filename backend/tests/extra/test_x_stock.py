"""Tester: stock invariants after mixed operations (edge cases)."""
from decimal import Decimal

from helpers import (API, invariants, locs, login, make_so, new_product, receive_quick, sell_quick, stock_rows,
                     wh_total, whs)


def setup(client, sku="X-1", qty=10, track=False):
    h = login(client, "admin")
    w = whs(client, h)
    a, b = w[0]["id"], w[1]["id"]
    la, lb = locs(client, h, a), locs(client, h, b)
    p = new_product(client, h, sku, track)
    if qty:
        r = receive_quick(client, h, a, la[0]["id"], p["id"], qty, lot="L1" if track else None)
        assert r.status_code == 200, r.text
    return h, a, b, la, lb, p


def test_transfer_cancel_after_goods_sold_at_destination(client, session_factory):
    h, a, b, la, lb, p = setup(client)
    r = client.post(f"{API}/transfers?confirm=true", headers=h, json={"from_warehouse_id": a, "to_warehouse_id": b,
                    "lines": [{"product_id": p["id"], "qty": 6, "to_location_id": lb[0]["id"]}]})
    assert r.status_code == 200, r.text
    tid = r.json()["id"]
    assert sell_quick(client, h, b, p["id"], 4).status_code == 200
    r = client.post(f"{API}/transfers/{tid}/cancel", headers=h)
    assert r.status_code == 409, r.text
    assert wh_total(client, h, p["id"], a) == 4 and wh_total(client, h, p["id"], b) == 2
    assert invariants(session_factory) == []


def test_transfer_from_pack_area_must_be_refused(client, session_factory):
    """Goods picked into PACK belong to an order; a transfer must not take them (manual 5.3)."""
    h, a, b, la, lb, p = setup(client, qty=5)
    so = make_so(client, h, a, p["id"], 5).json()
    w = client.post(f"{API}/waves", headers=h, json={"order_ids": [so["id"]]}).json()
    for t in w["tasks"]:
        assert client.post(f"{API}/waves/{w['id']}/tasks/{t['id']}/pick", headers=h).status_code == 200
    pack = locs(client, h, a, kind="staging")[0]
    r = client.post(f"{API}/transfers?confirm=true", headers=h, json={"from_warehouse_id": a, "to_warehouse_id": a,
                    "lines": [{"product_id": p["id"], "qty": 5, "from_location_id": pack["id"],
                               "to_location_id": la[1]["id"]}]})
    assert r.status_code in (409, 422), f"transfer out of PACK allowed: {r.status_code} {r.text[:200]}"


def test_transfer_into_pack_area_should_be_refused(client):
    h, a, b, la, lb, p = setup(client, qty=5)
    pack = locs(client, h, a, kind="staging")[0]
    r = client.post(f"{API}/transfers?confirm=true", headers=h, json={"from_warehouse_id": a, "to_warehouse_id": a,
                    "lines": [{"product_id": p["id"], "qty": 5, "to_location_id": pack["id"]}]})
    assert r.status_code in (409, 422), f"transfer into PACK allowed: {r.status_code}"


def test_count_post_when_stock_changed_after_open(client, session_factory):
    h, a, b, la, lb, p = setup(client, qty=10)
    r = client.post(f"{API}/counts", headers=h, json={"warehouse_id": a, "zone": la[0]["zone"]})
    assert r.status_code == 200, r.text
    c = r.json()
    line = [l for l in c["lines"] if l["product_id"] == p["id"]][0]
    # 4 units move to another bin while the count is open
    r = client.post(f"{API}/transfers?confirm=true", headers=h, json={"from_warehouse_id": a, "to_warehouse_id": a,
                    "lines": [{"product_id": p["id"], "qty": 4, "from_location_id": la[0]["id"], "to_location_id": lb[0]["id"] if False else la[3]["id"]}]})
    assert r.status_code == 200, r.text
    # the counter walks up afterwards and sees the 6 that are really on the shelf
    r = client.post(f"{API}/counts/{c['id']}/entries", headers=h, json={"entries": [{"line_id": line["id"], "counted_qty": 6}]})
    assert r.status_code == 200
    r = client.post(f"{API}/counts/{c['id']}/post", headers=h)
    assert r.status_code == 200, r.text
    bin_qty = sum(Decimal(x["qty"]) for x in stock_rows(client, h, p["id"], a) if x["location_code"] == la[0]["code"])
    assert invariants(session_factory) == []
    assert bin_qty == 6, f"shelf really holds 6 but system now says {bin_qty} (delta applied against stale snapshot)"


def test_count_post_twice_and_cancel_after_post(client):
    h, a, b, la, lb, p = setup(client, qty=3)
    c = client.post(f"{API}/counts", headers=h, json={"warehouse_id": a, "zone": la[0]["zone"]}).json()
    line = [l for l in c["lines"] if l["product_id"] == p["id"]][0]
    client.post(f"{API}/counts/{c['id']}/entries", headers=h, json={"entries": [{"line_id": line["id"], "counted_qty": 1}]})
    assert client.post(f"{API}/counts/{c['id']}/post", headers=h).status_code == 200
    assert client.post(f"{API}/counts/{c['id']}/post", headers=h).status_code == 409
    assert client.post(f"{API}/counts/{c['id']}/cancel", headers=h).status_code == 409
    assert wh_total(client, h, p["id"], a) == 1


def test_count_found_item_in_pack_location_should_be_refused(client):
    h, a, b, la, lb, p = setup(client, qty=3)
    c = client.post(f"{API}/counts", headers=h, json={"warehouse_id": a}).json()
    pack = locs(client, h, a, kind="staging")[0]
    r = client.post(f"{API}/counts/{c['id']}/entries", headers=h, json={"entries": [
        {"product_id": p["id"], "location_id": pack["id"], "counted_qty": 50}]})
    assert r.status_code == 422, f"count entry for PACK (staging) accepted: {r.status_code}"


def _po(client, h, a, pid, qty=10):
    sup = client.get(f"{API}/suppliers", headers=h).json()[0]
    po = client.post(f"{API}/purchase-orders", headers=h, json={"supplier_id": sup["id"], "warehouse_id": a,
                     "lines": [{"product_id": pid, "qty": qty, "unit_cost": 5}]}).json()
    assert client.post(f"{API}/purchase-orders/{po['id']}/approve", headers=h).status_code == 200
    return po


def test_po_receipt_cancel_restores_open_qty(client, session_factory):
    h, a, b, la, lb, p = setup(client, qty=0)
    po = _po(client, h, a, p["id"])
    line = po["lines"][0]
    r = client.post(f"{API}/purchase-orders/{po['id']}/receive", headers=h, json={"lines": [
        {"po_line_id": line["id"], "qty": 10, "location_id": la[0]["id"]}]})
    assert r.status_code == 200 and r.json()["status"] == "received"
    gr = [g for g in client.get(f"{API}/receipts", headers=h).json() if g["doc_no"] == r.json()["receipt_no"]][0]
    r = client.post(f"{API}/receipts/{gr['id']}/cancel", headers=h)
    assert r.status_code == 200, r.text
    po2 = client.get(f"{API}/purchase-orders/{po['id']}", headers=h).json()
    assert po2["status"] == "approved" and Decimal(po2["lines"][0]["open_qty"]) == 10
    assert wh_total(client, h, p["id"], a) == 0
    assert invariants(session_factory) == []


def test_po_receipt_cancel_refused_after_goods_sold(client, session_factory):
    h, a, b, la, lb, p = setup(client, qty=0)
    po = _po(client, h, a, p["id"])
    r = client.post(f"{API}/purchase-orders/{po['id']}/receive", headers=h, json={"lines": [
        {"po_line_id": po["lines"][0]["id"], "qty": 4, "location_id": la[0]["id"]}]})
    no = r.json()["receipt_no"]
    gr = [g for g in client.get(f"{API}/receipts", headers=h).json() if g["doc_no"] == no][0]
    assert sell_quick(client, h, a, p["id"], 3).status_code == 200
    assert client.post(f"{API}/receipts/{gr['id']}/cancel", headers=h).status_code == 409
    po2 = client.get(f"{API}/purchase-orders/{po['id']}", headers=h).json()
    assert po2["status"] == "partial" and Decimal(po2["lines"][0]["received_qty"]) == 4
    assert invariants(session_factory) == []


def test_po_over_receipt_same_line_twice_in_one_request(client, session_factory):
    h, a, b, la, lb, p = setup(client, qty=0)
    po = _po(client, h, a, p["id"], qty=10)
    lid = po["lines"][0]["id"]
    r = client.post(f"{API}/purchase-orders/{po['id']}/receive", headers=h, json={"lines": [
        {"po_line_id": lid, "qty": 8, "location_id": la[0]["id"]}, {"po_line_id": lid, "qty": 8, "location_id": la[1]["id"]}]})
    assert r.status_code == 409
    assert client.post(f"{API}/purchase-orders/{po['id']}/receive", headers=h, json={"lines": [
        {"po_line_id": lid, "qty": "10.001", "location_id": la[0]["id"]}]}).status_code == 409
    assert wh_total(client, h, p["id"], a) == 0
    assert invariants(session_factory) == []


def test_po_receive_into_other_warehouse_location_refused(client):
    h, a, b, la, lb, p = setup(client, qty=0)
    po = _po(client, h, a, p["id"])
    r = client.post(f"{API}/purchase-orders/{po['id']}/receive", headers=h, json={"lines": [
        {"po_line_id": po["lines"][0]["id"], "qty": 1, "location_id": lb[0]["id"]}]})
    assert r.status_code == 422


def test_quick_receipt_into_location_of_other_warehouse_refused(client, session_factory):
    """Receipt says warehouse A but the line's location is in warehouse B."""
    h, a, b, la, lb, p = setup(client, qty=0)
    r = receive_quick(client, h, a, lb[0]["id"], p["id"], 5)
    assert r.status_code == 422, f"accepted ({r.status_code}): stock lands in warehouse B under a warehouse-A receipt"


def test_quick_receipt_into_pack_location_refused(client):
    h, a, b, la, lb, p = setup(client, qty=0)
    pack = locs(client, h, a, kind="staging")[0]
    r = receive_quick(client, h, a, pack["id"], p["id"], 5)
    assert r.status_code == 422, f"receipt straight into PACK accepted ({r.status_code})"


def test_pick_task_twice_moves_once(client, session_factory):
    h, a, b, la, lb, p = setup(client, qty=5)
    so = make_so(client, h, a, p["id"], 5).json()
    w = client.post(f"{API}/waves", headers=h, json={"order_ids": [so["id"]]}).json()
    t = w["tasks"][0]
    assert client.post(f"{API}/waves/{w['id']}/tasks/{t['id']}/pick", headers=h).status_code == 200
    assert client.post(f"{API}/waves/{w['id']}/tasks/{t['id']}/pick", headers=h).status_code in (200, 409)
    pack = locs(client, h, a, kind="staging")[0]
    in_pack = sum(Decimal(x["qty"]) for x in stock_rows(client, h, p["id"], a) if x["location_code"] == pack["code"])
    assert in_pack == 5
    assert invariants(session_factory) == []


def test_quick_sale_cannot_use_pack_goods_and_ship_works(client, session_factory):
    h, a, b, la, lb, p = setup(client, qty=5)
    so = make_so(client, h, a, p["id"], 5).json()
    w = client.post(f"{API}/waves", headers=h, json={"order_ids": [so["id"]]}).json()
    for t in w["tasks"]:
        client.post(f"{API}/waves/{w['id']}/tasks/{t['id']}/pick", headers=h)
    assert sell_quick(client, h, a, p["id"], 1).status_code == 409
    assert client.post(f"{API}/sales-orders/{so['id']}/pack", headers=h, json={"boxes": 1}).status_code == 200
    r = client.post(f"{API}/sales-orders/{so['id']}/ship", headers=h, json={"carrier": "Kerry", "tracking_no": "T1"})
    assert r.status_code == 200, r.text
    assert wh_total(client, h, p["id"], a) == 0
    assert invariants(session_factory) == []


def test_ship_one_order_cannot_take_another_orders_pack_goods(client, session_factory):
    """Order 1 picked 5, order 2 picked 0 so far: shipping order 2 must not consume order 1's PACK goods."""
    h, a, b, la, lb, p = setup(client, qty=10)
    so1 = make_so(client, h, a, p["id"], 5).json()
    so2 = make_so(client, h, a, p["id"], 5).json()
    w1 = client.post(f"{API}/waves", headers=h, json={"order_ids": [so1["id"]]}).json()
    w2 = client.post(f"{API}/waves", headers=h, json={"order_ids": [so2["id"]]}).json()
    for t in w1["tasks"]:
        client.post(f"{API}/waves/{w1['id']}/tasks/{t['id']}/pick", headers=h)
    # order 2 is not picked: status is 'picking', so pack/ship must refuse
    assert client.post(f"{API}/sales-orders/{so2['id']}/pack", headers=h, json={"boxes": 1}).status_code == 409
    assert invariants(session_factory) == []


def test_so_confirm_must_count_orders_already_in_a_wave(client):
    """Stock 10. Order 1 (10) confirmed and put in a wave (not yet picked). Order 2 (10) must be refused."""
    h, a, b, la, lb, p = setup(client, qty=10)
    so1 = make_so(client, h, a, p["id"], 10).json()
    assert client.post(f"{API}/waves", headers=h, json={"order_ids": [so1["id"]]}).status_code == 200
    r = make_so(client, h, a, p["id"], 10)
    assert r.status_code == 409, f"order 2 confirmed although all stock is promised to order 1 in a wave ({r.status_code})"


def test_wave_stock_is_held_from_counter_sales_and_transfers(client, session_factory):
    """Stock held by an open wave cannot be sold at the counter or moved away; the picker still finds it."""
    h, a, b, la, lb, p = setup(client, qty=5)
    so = make_so(client, h, a, p["id"], 5).json()
    w = client.post(f"{API}/waves", headers=h, json={"order_ids": [so["id"]]}).json()
    r = sell_quick(client, h, a, p["id"], 1)
    assert r.status_code == 409 and r.json()["code"] == "RESERVED", r.text
    r = client.post(f"{API}/transfers?confirm=true", headers=h, json={"from_warehouse_id": a, "to_warehouse_id": a,
                    "lines": [{"product_id": p["id"], "qty": 1, "to_location_id": la[3]["id"]}]})
    assert r.status_code == 409, r.text
    t = w["tasks"][0]
    assert client.post(f"{API}/waves/{w['id']}/tasks/{t['id']}/pick", headers=h).status_code == 200
    assert invariants(session_factory) == []


def test_confirmed_order_holds_stock_from_counter_sale(client):
    """Stock 5, order for 3 confirmed (not in a wave yet): the counter may sell 2, not 3."""
    h, a, b, la, lb, p = setup(client, qty=5)
    assert make_so(client, h, a, p["id"], 3).status_code == 200
    assert sell_quick(client, h, a, p["id"], 3).status_code == 409
    assert sell_quick(client, h, a, p["id"], 2).status_code == 200


def test_two_waves_never_plan_the_same_stock(client):
    """Two waves built one after the other plan different boxes, so both can be picked."""
    h, a, b, la, lb, p = setup(client, qty=0)
    receive_quick(client, h, a, la[0]["id"], p["id"], 4)
    receive_quick(client, h, a, la[1]["id"], p["id"], 4)
    so1 = make_so(client, h, a, p["id"], 4).json()
    w1 = client.post(f"{API}/waves", headers=h, json={"order_ids": [so1["id"]]}).json()
    so2 = make_so(client, h, a, p["id"], 4).json()
    w2 = client.post(f"{API}/waves", headers=h, json={"order_ids": [so2["id"]]}).json()
    for w in (w2, w1):
        for t in w["tasks"]:
            r = client.post(f"{API}/waves/{w['id']}/tasks/{t['id']}/pick", headers=h)
            assert r.status_code == 200, r.text


def test_wave_cancel_returns_picked_goods(client, session_factory):
    """Cancel a half-picked wave: picked goods go back to their shelf, the order can be cancelled."""
    h, a, b, la, lb, p = setup(client, qty=0)
    receive_quick(client, h, a, la[0]["id"], p["id"], 2)
    receive_quick(client, h, a, la[1]["id"], p["id"], 3)
    so = make_so(client, h, a, p["id"], 5).json()
    w = client.post(f"{API}/waves", headers=h, json={"order_ids": [so["id"]]}).json()
    t = w["tasks"][0]
    assert client.post(f"{API}/waves/{w['id']}/tasks/{t['id']}/pick", headers=h).status_code == 200
    assert client.post(f"{API}/waves/{w['id']}/cancel", headers=h).status_code == 200
    assert client.post(f"{API}/sales-orders/{so['id']}/cancel", headers=h).status_code == 200
    assert sell_quick(client, h, a, p["id"], 5).status_code == 200
    assert invariants(session_factory) == []


def test_pick_takes_the_planned_lot(client):
    h, a, b, la, lb, p = setup(client, qty=0, track=True)
    loc = la[0]["id"]
    receive_quick(client, h, a, loc, p["id"], 5, lot="LATE", exp="2031-01-01")
    so = make_so(client, h, a, p["id"], 5).json()
    w = client.post(f"{API}/waves", headers=h, json={"order_ids": [so["id"]]}).json()
    # an earlier-expiring lot arrives in the same bin after the wave was planned
    receive_quick(client, h, a, loc, p["id"], 5, lot="EARLY", exp="2027-06-01")
    t = w["tasks"][0]
    assert t["lot_no"] == "LATE"
    client.post(f"{API}/waves/{w['id']}/tasks/{t['id']}/pick", headers=h)
    rows = [x for x in stock_rows(client, h, p["id"], a) if x["location_code"] == la[0]["code"]]
    left = {x["lot_no"]: Decimal(x["qty"]) for x in rows}
    assert left.get("LATE", 0) == 0, f"picked a different lot than the task says: bin now {left}"


def test_decimal_quantities(client, session_factory):
    h, a, b, la, lb, p = setup(client, qty=0)
    assert receive_quick(client, h, a, la[0]["id"], p["id"], "0.5").status_code == 200
    assert sell_quick(client, h, a, p["id"], "0.25").status_code == 200
    r = client.post(f"{API}/transfers?confirm=true", headers=h, json={"from_warehouse_id": a, "to_warehouse_id": b,
                    "lines": [{"product_id": p["id"], "qty": "0.125", "to_location_id": lb[0]["id"]}]})
    assert r.status_code == 200, r.text
    assert wh_total(client, h, p["id"], a) == Decimal("0.125")
    assert wh_total(client, h, p["id"], b) == Decimal("0.125")
    assert sell_quick(client, h, a, p["id"], "0.126").status_code == 409
    assert invariants(session_factory) == []


def test_qty_with_more_than_3_decimals(client, session_factory):
    """Columns keep 3 decimals. 0.0004 or 0.9995 must be refused or rounded consistently."""
    h, a, b, la, lb, p = setup(client, qty=1)
    r1 = receive_quick(client, h, a, la[0]["id"], p["id"], "0.0004")
    r2 = sell_quick(client, h, a, p["id"], "0.0005")
    probs = invariants(session_factory)
    assert probs == [], f"receipt 0.0004 -> {r1.status_code}, sale 0.0005 -> {r2.status_code}; {probs[:3]}"
    assert r1.status_code == 422 and r2.status_code == 422, (r1.status_code, r2.status_code)


def test_huge_quantity(client, session_factory):
    h, a, b, la, lb, p = setup(client, qty=0)
    r = receive_quick(client, h, a, la[0]["id"], p["id"], "1e15")
    assert r.status_code in (200, 422), f"huge qty -> {r.status_code}"
    assert invariants(session_factory) == []


def test_issue_cancel_restores_stock(client, session_factory):
    h, a, b, la, lb, p = setup(client, qty=5)
    r = sell_quick(client, h, a, p["id"], 5)
    assert client.post(f"{API}/issues/{r.json()['id']}/cancel", headers=h).status_code == 200
    assert client.post(f"{API}/issues/{r.json()['id']}/cancel", headers=h).status_code == 409
    assert wh_total(client, h, p["id"], a) == 5
    assert invariants(session_factory) == []


def test_draft_receipt_cancel_then_confirm_refused(client, session_factory):
    h, a, b, la, lb, p = setup(client, qty=0)
    gr = client.post(f"{API}/receipts", headers=h, json={"warehouse_id": a, "lines": [
        {"product_id": p["id"], "location_id": la[0]["id"], "qty": 3}]}).json()
    assert client.post(f"{API}/receipts/{gr['id']}/cancel", headers=h).status_code == 200
    assert client.post(f"{API}/receipts/{gr['id']}/confirm", headers=h).status_code == 409
    assert wh_total(client, h, p["id"], a) == 0


def test_mixed_sequence_keeps_invariants(client, session_factory):
    h, a, b, la, lb, p = setup(client, qty=20, track=True)
    receive_quick(client, h, a, la[1]["id"], p["id"], 7, lot="L2", exp="2028-01-01")
    sell_quick(client, h, a, p["id"], 9)
    t = client.post(f"{API}/transfers?confirm=true", headers=h, json={"from_warehouse_id": a, "to_warehouse_id": b,
                    "lines": [{"product_id": p["id"], "qty": 8, "to_location_id": lb[2]["id"]}]}).json()
    client.post(f"{API}/transfers/{t['id']}/cancel", headers=h)
    so = make_so(client, h, a, p["id"], 6).json()
    w = client.post(f"{API}/waves", headers=h, json={"order_ids": [so["id"]]}).json()
    for x in w["tasks"]:
        client.post(f"{API}/waves/{w['id']}/tasks/{x['id']}/pick", headers=h)
    client.post(f"{API}/sales-orders/{so['id']}/pack", headers=h, json={"boxes": 2})
    client.post(f"{API}/sales-orders/{so['id']}/ship", headers=h, json={"carrier": "x", "tracking_no": "y"})
    c = client.post(f"{API}/counts", headers=h, json={"warehouse_id": a}).json()
    ent = [{"line_id": l["id"], "counted_qty": 0} for l in c["lines"] if l["product_id"] == p["id"]]
    client.post(f"{API}/counts/{c['id']}/entries", headers=h, json={"entries": ent})
    client.post(f"{API}/counts/{c['id']}/post", headers=h)
    assert wh_total(client, h, p["id"], a) == 0
    assert invariants(session_factory) == []
