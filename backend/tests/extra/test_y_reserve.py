"""Tester 2: stock reservation (open pick waves + confirmed sales orders) vs counter sales and transfers."""
from decimal import Decimal

from helpers import (API, invariants, locs, login, make_so, new_product, receive_quick, sell_quick, stock_rows,
                     wh_total, whs)


def base(client, sku, track=False):
    h = login(client, "admin")
    w = whs(client, h)
    a, b = w[0]["id"], w[1]["id"]
    return h, a, b, locs(client, h, a), locs(client, h, b), new_product(client, h, sku, track)


def recv(client, h, a, loc, pid, qty, **kw):
    r = receive_quick(client, h, a, loc, pid, qty, **kw)
    assert r.status_code == 200, r.text


def wave(client, h, *so_ids):
    r = client.post(f"{API}/waves", headers=h, json={"order_ids": list(so_ids)})
    assert r.status_code == 200, r.text
    return r.json()


def pick_all(client, h, w):
    for t in w["tasks"]:
        r = client.post(f"{API}/waves/{w['id']}/tasks/{t['id']}/pick", headers=h)
        assert r.status_code == 200, r.text


def transfer(client, h, a, b, pid, qty, to_loc, from_loc=None, confirm=True):
    line = {"product_id": pid, "qty": str(qty), "to_location_id": to_loc}
    if from_loc:
        line["from_location_id"] = from_loc
    return client.post(f"{API}/transfers" + ("?confirm=true" if confirm else ""), headers=h,
                       json={"from_warehouse_id": a, "to_warehouse_id": b, "lines": [line]})


def bin_qty(client, h, pid, wid, code, lot=None):
    return sum(Decimal(x["qty"]) for x in stock_rows(client, h, pid, wid)
               if x["location_code"] == code and (lot is None or x.get("lot_no") == lot))


# ---- counter sale ----
def test_quick_sale_blocked_by_wave_hold_then_pick_works(client, session_factory):
    h, a, b, la, lb, p = base(client, "Y-R1")
    recv(client, h, a, la[0]["id"], p["id"], 10)
    so = make_so(client, h, a, p["id"], 6).json()
    w = wave(client, h, so["id"])
    r = sell_quick(client, h, a, p["id"], 5)
    assert r.status_code == 409, r.text
    assert sell_quick(client, h, a, p["id"], 4).status_code == 200
    assert sell_quick(client, h, a, p["id"], "0.001").status_code == 409
    pick_all(client, h, w)
    assert wh_total(client, h, p["id"], a) == 6
    assert invariants(session_factory) == []


def test_quick_sale_blocked_by_confirmed_order_without_wave(client, session_factory):
    h, a, b, la, lb, p = base(client, "Y-R2")
    recv(client, h, a, la[0]["id"], p["id"], 10)
    assert make_so(client, h, a, p["id"], 6).status_code == 200
    r = sell_quick(client, h, a, p["id"], 5)
    assert r.status_code == 409 and r.json()["code"] == "RESERVED", r.text
    assert sell_quick(client, h, a, p["id"], 4).status_code == 200
    assert invariants(session_factory) == []


def test_draft_so_does_not_reserve(client):
    h, a, b, la, lb, p = base(client, "Y-R2b")
    recv(client, h, a, la[0]["id"], p["id"], 10)
    make_so(client, h, a, p["id"], 10, confirm=False)
    assert sell_quick(client, h, a, p["id"], 10).status_code == 200


def test_same_product_twice_in_one_sale_counted_together(client, session_factory):
    h, a, b, la, lb, p = base(client, "Y-R3")
    recv(client, h, a, la[0]["id"], p["id"], 10)
    make_so(client, h, a, p["id"], 6)
    r = client.post(f"{API}/issues/quick", headers=h, json={"warehouse_id": a, "lines": [
        {"product_id": p["id"], "qty": "3"}, {"product_id": p["id"], "qty": "3"}]})
    assert r.status_code == 409, r.text
    assert wh_total(client, h, p["id"], a) == 10
    assert invariants(session_factory) == []


def test_draft_issue_made_before_order_confirm_is_refused(client, session_factory):
    h, a, b, la, lb, p = base(client, "Y-R4")
    recv(client, h, a, la[0]["id"], p["id"], 10)
    r = client.post(f"{API}/issues", headers=h, json={"warehouse_id": a, "type": "ISSUE",
                                                      "lines": [{"product_id": p["id"], "qty": "5"}]})
    assert r.status_code == 200, r.text
    iid = r.json()["id"]
    assert make_so(client, h, a, p["id"], 8).status_code == 200
    r = client.post(f"{API}/issues/{iid}/confirm", headers=h)
    assert r.status_code == 409, r.text
    assert client.get(f"{API}/issues/{iid}", headers=h).json()["status"] == "draft"
    assert wh_total(client, h, p["id"], a) == 10
    assert invariants(session_factory) == []


def test_holds_in_other_warehouse_do_not_block(client):
    h, a, b, la, lb, p = base(client, "Y-R5")
    recv(client, h, a, la[0]["id"], p["id"], 5)
    recv(client, h, b, lb[0]["id"], p["id"], 5)
    so = make_so(client, h, a, p["id"], 5).json()
    wave(client, h, so["id"])
    assert sell_quick(client, h, a, p["id"], 1).status_code == 409
    assert sell_quick(client, h, b, p["id"], 5).status_code == 200


def test_sale_takes_free_bin_not_held_bin(client, session_factory):
    h, a, b, la, lb, p = base(client, "Y-R6")
    recv(client, h, a, la[0]["id"], p["id"], 5)   # received first -> wave plans it (FIFO)
    recv(client, h, a, la[1]["id"], p["id"], 5)
    so = make_so(client, h, a, p["id"], 5).json()
    w = wave(client, h, so["id"])
    planned = {t["location"] for t in w["tasks"]}
    assert sell_quick(client, h, a, p["id"], 5).status_code == 200
    pick_all(client, h, w)   # must still find its goods
    assert wh_total(client, h, p["id"], a) == 5
    for code in planned:
        assert bin_qty(client, h, p["id"], a, code) == 0
    assert invariants(session_factory) == []


def test_wave_over_two_bins_and_sale(client, session_factory):
    h, a, b, la, lb, p = base(client, "Y-R7")
    recv(client, h, a, la[0]["id"], p["id"], 3)
    recv(client, h, a, la[1]["id"], p["id"], 3)
    so = make_so(client, h, a, p["id"], 5).json()
    w = wave(client, h, so["id"])
    assert len(w["tasks"]) == 2
    assert sell_quick(client, h, a, p["id"], 2).status_code == 409
    assert sell_quick(client, h, a, p["id"], 1).status_code == 200
    pick_all(client, h, w)
    assert client.post(f"{API}/sales-orders/{so['id']}/pack", headers=h, json={"boxes": 1}).status_code == 200
    assert client.post(f"{API}/sales-orders/{so['id']}/ship", headers=h, json={"carrier": "x", "tracking_no": "1"}).status_code == 200
    assert wh_total(client, h, p["id"], a) == 0
    assert invariants(session_factory) == []


# ---- FEFO + lots ----
def test_fefo_wave_takes_earliest_lot_sale_takes_next_free(client, session_factory):
    h, a, b, la, lb, p = base(client, "Y-R8", track=True)
    recv(client, h, a, la[0]["id"], p["id"], 5, lot="LATE", exp="2029-01-01")
    recv(client, h, a, la[0]["id"], p["id"], 5, lot="EARLY", exp="2027-06-01")
    so = make_so(client, h, a, p["id"], 3).json()
    w = wave(client, h, so["id"])
    assert [t["lot_no"] for t in w["tasks"]] == ["EARLY"], w["tasks"]
    assert sell_quick(client, h, a, p["id"], 3).status_code == 200
    # free EARLY = 2, then LATE 1
    assert bin_qty(client, h, p["id"], a, la[0]["code"], "EARLY") == 3
    assert bin_qty(client, h, p["id"], a, la[0]["code"], "LATE") == 4
    pick_all(client, h, w)
    assert bin_qty(client, h, p["id"], a, la[0]["code"], "EARLY") == 0
    assert invariants(session_factory) == []


def test_two_waves_never_plan_same_stock(client, session_factory):
    h, a, b, la, lb, p = base(client, "Y-R9", track=True)
    recv(client, h, a, la[0]["id"], p["id"], 4, lot="A", exp="2027-03-01")
    recv(client, h, a, la[1]["id"], p["id"], 4, lot="B", exp="2027-04-01")
    recv(client, h, a, la[0]["id"], p["id"], 4, lot="C", exp="2027-05-01")
    so1 = make_so(client, h, a, p["id"], 5).json()
    so2 = make_so(client, h, a, p["id"], 5).json()
    w1 = wave(client, h, so1["id"])
    w2 = wave(client, h, so2["id"])
    plan = {}
    for t in w1["tasks"] + w2["tasks"]:
        k = (t["location"], t["lot_no"])
        plan[k] = plan.get(k, 0) + Decimal(t["qty"])
    assert plan == {(la[0]["code"], "A"): 4, (la[1]["code"], "B"): 4, (la[0]["code"], "C"): 2}, plan
    # third order cannot be confirmed for more than 2
    assert make_so(client, h, a, p["id"], 3).status_code == 409
    assert sell_quick(client, h, a, p["id"], 3).status_code == 409
    pick_all(client, h, w2)
    pick_all(client, h, w1)
    assert wh_total(client, h, p["id"], a) == 12  # all in PACK now
    assert invariants(session_factory) == []


# ---- wave cancel ----
def test_wave_cancel_releases_hold_order_still_reserves(client, session_factory):
    h, a, b, la, lb, p = base(client, "Y-R10")
    recv(client, h, a, la[0]["id"], p["id"], 3)
    recv(client, h, a, la[1]["id"], p["id"], 3)
    so = make_so(client, h, a, p["id"], 6).json()
    w = wave(client, h, so["id"])
    t0 = w["tasks"][0]
    assert client.post(f"{API}/waves/{w['id']}/tasks/{t0['id']}/pick", headers=h).status_code == 200
    assert client.post(f"{API}/waves/{w['id']}/cancel", headers=h).status_code == 200
    assert bin_qty(client, h, p["id"], a, la[0]["code"]) == 3 and bin_qty(client, h, p["id"], a, la[1]["code"]) == 3
    assert sell_quick(client, h, a, p["id"], 1).status_code == 409   # order is confirmed again
    assert client.post(f"{API}/sales-orders/{so['id']}/cancel", headers=h).status_code == 200
    assert sell_quick(client, h, a, p["id"], 6).status_code == 200
    assert invariants(session_factory) == []


def test_new_wave_after_cancel_can_use_released_stock(client, session_factory):
    h, a, b, la, lb, p = base(client, "Y-R11")
    recv(client, h, a, la[0]["id"], p["id"], 5)
    so = make_so(client, h, a, p["id"], 5).json()
    w = wave(client, h, so["id"])
    assert client.post(f"{API}/waves/{w['id']}/cancel", headers=h).status_code == 200
    w2 = wave(client, h, so["id"])
    pick_all(client, h, w2)
    assert client.post(f"{API}/waves/{w['id']}/cancel", headers=h).status_code == 409
    assert invariants(session_factory) == []


# ---- transfers ----
def test_transfer_blocked_by_wave_hold(client, session_factory):
    h, a, b, la, lb, p = base(client, "Y-T1")
    recv(client, h, a, la[0]["id"], p["id"], 10)
    so = make_so(client, h, a, p["id"], 6).json()
    w = wave(client, h, so["id"])
    assert transfer(client, h, a, b, p["id"], 5, lb[0]["id"]).status_code == 409
    assert transfer(client, h, a, b, p["id"], 4, lb[0]["id"]).status_code == 200
    pick_all(client, h, w)
    assert invariants(session_factory) == []


def test_transfer_bin_to_bin_of_held_stock_refused(client, session_factory):
    h, a, b, la, lb, p = base(client, "Y-T2")
    recv(client, h, a, la[0]["id"], p["id"], 5)
    recv(client, h, a, la[1]["id"], p["id"], 5)
    so = make_so(client, h, a, p["id"], 5).json()
    w = wave(client, h, so["id"])
    held_code = w["tasks"][0]["location"]
    held = [l for l in la if l["code"] == held_code][0]
    other = [l for l in la[:2] if l["code"] != held_code][0]
    assert transfer(client, h, a, a, p["id"], 1, la[2]["id"], from_loc=held["id"]).status_code == 409
    assert transfer(client, h, a, a, p["id"], 1, la[2]["id"], from_loc=other["id"]).status_code == 200
    pick_all(client, h, w)
    assert invariants(session_factory) == []


def test_transfer_draft_then_confirm_blocked_by_wave(client, session_factory):
    h, a, b, la, lb, p = base(client, "Y-T3")
    recv(client, h, a, la[0]["id"], p["id"], 5)
    r = transfer(client, h, a, b, p["id"], 5, lb[0]["id"], confirm=False)
    assert r.status_code == 200, r.text
    so = make_so(client, h, a, p["id"], 5).json()
    w = wave(client, h, so["id"])
    assert client.post(f"{API}/transfers/{r.json()['id']}/confirm", headers=h).status_code == 409
    pick_all(client, h, w)
    assert invariants(session_factory) == []


def test_transfer_to_other_warehouse_must_not_take_confirmed_order_stock(client, session_factory):
    """Order confirmed, no wave yet: moving the promised goods to warehouse B leaves the order unfillable."""
    h, a, b, la, lb, p = base(client, "Y-T4")
    recv(client, h, a, la[0]["id"], p["id"], 10)
    so = make_so(client, h, a, p["id"], 6).json()
    r = transfer(client, h, a, b, p["id"], 5, lb[0]["id"])
    assert r.status_code == 409, f"transfer took promised stock: {r.status_code} {r.text[:200]}"
    assert transfer(client, h, a, b, p["id"], 4, lb[0]["id"]).status_code == 200
    pick_all(client, h, wave(client, h, so["id"]))
    assert invariants(session_factory) == []


def test_transfer_draft_confirm_must_not_take_confirmed_order_stock(client):
    h, a, b, la, lb, p = base(client, "Y-T5")
    recv(client, h, a, la[0]["id"], p["id"], 5)
    r = transfer(client, h, a, b, p["id"], 5, lb[0]["id"], confirm=False)
    so = make_so(client, h, a, p["id"], 5).json()
    r2 = client.post(f"{API}/transfers/{r.json()['id']}/confirm", headers=h)
    assert r2.status_code == 409, f"draft transfer confirmed over a confirmed order: {r2.status_code}"


def test_counter_sale_message_reports_available_and_held(client):
    h, a, b, la, lb, p = base(client, "Y-R12")
    recv(client, h, a, la[0]["id"], p["id"], 10)
    make_so(client, h, a, p["id"], 7)
    r = sell_quick(client, h, a, p["id"], 4)
    assert r.status_code == 409
    d = r.json()["details"]
    assert Decimal(d["available"]) == 3 and Decimal(d["held"]) == 7, d


def test_idempotent_quick_sale_retry_after_reservation(client, session_factory):
    """A retried counter sale (same key) must return the first sale even if an order was confirmed since."""
    h, a, b, la, lb, p = base(client, "Y-R13")
    recv(client, h, a, la[0]["id"], p["id"], 10)
    r1 = sell_quick(client, h, a, p["id"], 4, key="k-y-r13")
    assert r1.status_code == 200
    make_so(client, h, a, p["id"], 6)
    r2 = sell_quick(client, h, a, p["id"], 4, key="k-y-r13")
    assert r2.status_code == 200 and r2.json()["id"] == r1.json()["id"]
    assert wh_total(client, h, p["id"], a) == 6
    assert invariants(session_factory) == []


def test_cancelled_order_releases_reservation(client):
    h, a, b, la, lb, p = base(client, "Y-R14")
    recv(client, h, a, la[0]["id"], p["id"], 4)
    so = make_so(client, h, a, p["id"], 4).json()
    assert sell_quick(client, h, a, p["id"], 1).status_code == 409
    assert client.post(f"{API}/sales-orders/{so['id']}/cancel", headers=h).status_code == 200
    assert sell_quick(client, h, a, p["id"], 4).status_code == 200
