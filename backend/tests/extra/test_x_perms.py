"""Tester: permissions per role, custom role, warehouse-limited users, idempotency."""
import pytest

from helpers import API, invariants, locs, login, make_so, new_product, receive_quick, sell_quick, wh_total, whs

ROLE_PERMS = {
    "manager": {"stock.view", "product.edit", "cost.view", "receipt.create", "receipt.confirm", "issue.create",
                "doc.cancel", "transfer.create", "count.enter", "count.manage", "po.create", "po.approve",
                "partner.edit", "so.create", "pick.run", "report.view", "import.run"},
    "staff": {"stock.view", "receipt.create", "receipt.confirm", "issue.create", "transfer.create", "count.enter",
              "pick.run"},
    "sales": {"stock.view", "issue.create", "so.create"},
    "viewer": {"stock.view", "cost.view", "report.view", "audit.view"},
}

# (method, path, permission needed, json body)
ENDPOINTS = [
    ("GET", "/transfers", "stock.view", None),
    ("POST", "/transfers", "transfer.create", {"from_warehouse_id": 1, "to_warehouse_id": 1, "lines": []}),
    ("POST", "/transfers/999/confirm", "transfer.create", None),
    ("POST", "/transfers/999/cancel", "doc.cancel", None),
    ("GET", "/putaway/suggest?product_id=1&warehouse_id=1", "stock.view", None),
    ("GET", "/counts", "count.enter", None),
    ("POST", "/counts", "count.manage", {"warehouse_id": 1}),
    ("POST", "/counts/999/entries", "count.enter", {"entries": []}),
    ("POST", "/counts/999/post", "count.manage", None),
    ("POST", "/counts/999/cancel", "count.manage", None),
    ("GET", "/suppliers", "stock.view", None),
    ("POST", "/suppliers", "partner.edit", {}),
    ("PUT", "/customers/999", "partner.edit", {}),
    ("GET", "/purchase-orders", "stock.view", None),
    ("GET", "/purchase-orders/suggest", "po.create", None),
    ("POST", "/purchase-orders", "po.create", {}),
    ("POST", "/purchase-orders/999/approve", "po.approve", None),
    ("POST", "/purchase-orders/999/cancel", "po.approve", None),
    ("POST", "/purchase-orders/999/receive", "receipt.confirm", {"lines": []}),
    ("GET", "/sales-orders", "stock.view", None),
    ("POST", "/sales-orders", "so.create", {}),
    ("POST", "/sales-orders/999/confirm", "so.create", None),
    ("POST", "/sales-orders/999/cancel", "so.create", None),
    ("POST", "/sales-orders/999/pack", "pick.run", {"boxes": 1}),
    ("POST", "/sales-orders/999/ship", "pick.run", {}),
    ("GET", "/waves", "stock.view", None),
    ("POST", "/waves", "pick.run", {"order_ids": []}),
    ("POST", "/waves/999/tasks/1/pick", "pick.run", None),
    ("GET", "/reports", "report.view", None),
    ("GET", "/reports/stock", "report.view", None),
    ("GET", "/kpis", "report.view", None),
    ("GET", "/users", "admin.users", None),
    ("POST", "/users", "admin.users", {}),
    ("GET", "/permissions", "admin.users", None),
    ("POST", "/roles", "admin.users", {}),
    ("DELETE", "/roles/999", "admin.users", None),
    ("GET", "/settings/line", "admin.users", None),
    ("PUT", "/settings/line", "admin.users", {}),
    ("POST", "/import/products/rows", "import.run", {"rows": []}),
    ("GET", "/import/products/template", "import.run", None),
    ("GET", "/audit-logs", "audit.view", None),
]


@pytest.mark.parametrize("role", ["manager", "staff", "sales", "viewer"])
def test_role_matrix(client, role):
    h = login(client, role)
    bad = []
    for method, path, perm, body in ENDPOINTS:
        r = client.request(method, API + path, headers=h, json=body)
        allowed = perm in ROLE_PERMS[role]
        if allowed and r.status_code in (401, 403):
            bad.append(f"{method} {path}: {role} has {perm} but got {r.status_code}")
        if not allowed and r.status_code != 403:
            bad.append(f"{method} {path}: {role} lacks {perm} but got {r.status_code}")
        if r.status_code >= 500:
            bad.append(f"{method} {path}: 5xx {r.status_code}")
    assert bad == [], "\n".join(bad)


def test_unauthenticated_gets_401(client):
    bad = [f"{m} {p} -> {client.request(m, API + p, json=b).status_code}" for m, p, _, b in ENDPOINTS
           if client.request(m, API + p, json=b).status_code != 401]
    assert bad == []


def _custom_user(client, perms, username="custom1", warehouse_ids=()):
    ha = login(client, "admin")
    r = client.post(f"{API}/roles", headers=ha, json={"code": "r_" + username, "name": "ทดสอบ", "permissions": perms})
    assert r.status_code == 200, r.text
    r = client.post(f"{API}/users", headers=ha, json={"username": username, "full_name": "ทดสอบ", "role_id": r.json()["id"],
                    "password": "pw-test-123", "warehouse_ids": list(warehouse_ids)})
    assert r.status_code == 200, r.text
    return login(client, username)


def test_custom_role_report_without_cost(client):
    h = _custom_user(client, ["stock.view", "report.view"])
    for kind in ["stock", "movements", "reorder", "expiry", "sales", "counts"]:
        r = client.get(f"{API}/reports/{kind}", headers=h)
        assert r.status_code == 200, (kind, r.text)
        keys = {c["key"] for c in r.json()["columns"]}
        assert not keys & {"cost", "value", "cogs", "margin", "value_diff"}, (kind, keys)
    assert client.get(f"{API}/reports/valuation", headers=h).status_code == 403
    k = client.get(f"{API}/kpis", headers=h).json()
    assert k["inventory_value"] is None and k["cogs_30d"] is None


def test_custom_role_count_enter_only_is_blind(client):
    ha = login(client, "admin")
    w = whs(client, ha)[0]["id"]
    c = client.post(f"{API}/counts", headers=ha, json={"warehouse_id": w}).json()
    h = _custom_user(client, ["count.enter"])
    r = client.get(f"{API}/counts/{c['id']}", headers=h)
    assert r.status_code == 200 and all(l["expected_qty"] is None for l in r.json()["lines"])
    assert client.post(f"{API}/counts/{c['id']}/post", headers=h).status_code == 403
    assert client.get(f"{API}/stock", headers=h).status_code == 403


def test_custom_role_quick_receipt_needs_both_permissions(client):
    ha = login(client, "admin")
    w = whs(client, ha)[0]["id"]
    l = locs(client, ha, w)[0]["id"]
    h = _custom_user(client, ["stock.view", "receipt.create"])
    assert receive_quick(client, h, w, l, 1, 1).status_code == 403
    h2 = _custom_user(client, ["stock.view", "receipt.confirm"], "custom2")
    assert receive_quick(client, h2, w, l, 1, 1).status_code == 403


def test_role_change_signs_user_out(client):
    ha = login(client, "admin")
    h = login(client, "staff")
    users = {u["username"]: u for u in client.get(f"{API}/users", headers=ha).json()}
    roles = {r["code"]: r for r in client.get(f"{API}/roles", headers=ha).json()}
    client.put(f"{API}/users/{users['staff']['id']}", headers=ha, json={"role_id": roles["sales"]["id"]})
    assert client.get(f"{API}/auth/me", headers=h).status_code == 401


def test_role_permission_change_takes_effect(client):
    """Removing a permission from a role: does an already-logged-in user lose it at once?"""
    ha = login(client, "admin")
    h = login(client, "viewer")
    roles = {r["code"]: r for r in client.get(f"{API}/roles", headers=ha).json()}
    v = roles["viewer"]
    client.put(f"{API}/roles/{v['id']}", headers=ha, json={"permissions": ["stock.view"]})
    assert client.get(f"{API}/reports", headers=h).status_code == 403


# ---------- warehouse-limited users ----------
@pytest.fixture()
def limited(client):
    """'lstaff' (staff role) and 'lman' (manager role) limited to warehouse A. Docs exist in warehouse B."""
    ha = login(client, "admin")
    w = whs(client, ha)
    a, b = w[0]["id"], w[1]["id"]
    roles = {r["code"]: r["id"] for r in client.get(f"{API}/roles", headers=ha).json()}
    for u, role in (("lstaff", "staff"), ("lman", "manager")):
        r = client.post(f"{API}/users", headers=ha, json={"username": u, "full_name": u, "role_id": roles[role],
                        "password": "pw-test-123", "warehouse_ids": [a]})
        assert r.status_code == 200, r.text
    lb = locs(client, ha, b)
    p = new_product(client, ha, "LIM-1")
    receive_quick(client, ha, b, lb[0]["id"], p["id"], 20)
    return {"ha": ha, "a": a, "b": b, "la": locs(client, ha, a), "lb": lb, "p": p,
            "staff": login(client, "lstaff"), "man": login(client, "lman")}


def test_limited_user_cannot_create_in_other_warehouse(client, limited):
    L = limited
    p, b, a = L["p"]["id"], L["b"], L["a"]
    bad = []
    r = client.post(f"{API}/transfers?confirm=true", headers=L["staff"], json={"from_warehouse_id": b, "to_warehouse_id": a,
                    "lines": [{"product_id": p, "qty": 1, "to_location_id": L["la"][0]["id"]}]})
    bad += [] if r.status_code == 403 else [f"transfer B->A {r.status_code}"]
    r = client.post(f"{API}/counts", headers=L["man"], json={"warehouse_id": b})
    bad += [] if r.status_code == 403 else [f"open count B {r.status_code}"]
    sup = client.get(f"{API}/suppliers", headers=L["man"]).json()[0]["id"]
    r = client.post(f"{API}/purchase-orders", headers=L["man"], json={"supplier_id": sup, "warehouse_id": b,
                    "lines": [{"product_id": p, "qty": 1}]})
    bad += [] if r.status_code == 403 else [f"PO in B {r.status_code}"]
    cust = client.get(f"{API}/customers", headers=L["man"]).json()[0]["id"]
    r = client.post(f"{API}/sales-orders", headers=L["man"], json={"customer_id": cust, "warehouse_id": b,
                    "lines": [{"product_id": p, "qty": 1}]})
    bad += [] if r.status_code == 403 else [f"SO in B {r.status_code}"]
    r = sell_quick(client, L["staff"], b, p, 1)
    bad += [] if r.status_code == 403 else [f"quick sale B {r.status_code}"]
    assert bad == []


def test_limited_user_cannot_act_on_other_warehouse_documents(client, limited):
    """Documents created in B by admin; a user limited to A then confirms/cancels/picks/posts them."""
    L = limited
    ha, p, b, a = L["ha"], L["p"]["id"], L["b"], L["a"]
    bad = []
    # draft receipt + draft issue + draft transfer in B
    gr = client.post(f"{API}/receipts", headers=ha, json={"warehouse_id": b, "lines": [
        {"product_id": p, "location_id": L["lb"][1]["id"], "qty": 1}]}).json()
    r = client.post(f"{API}/receipts/{gr['id']}/confirm", headers=L["staff"])
    bad += [] if r.status_code == 403 else [f"confirm draft receipt in B: {r.status_code}"]
    iss = client.post(f"{API}/issues", headers=ha, json={"warehouse_id": b, "lines": [{"product_id": p, "qty": 1}]}).json()
    r = client.post(f"{API}/issues/{iss['id']}/confirm", headers=L["staff"])
    bad += [] if r.status_code == 403 else [f"confirm draft sale in B: {r.status_code}"]
    tr = client.post(f"{API}/transfers", headers=ha, json={"from_warehouse_id": b, "to_warehouse_id": b, "lines": [
        {"product_id": p, "qty": 1, "to_location_id": L["lb"][2]["id"]}]}).json()
    r = client.post(f"{API}/transfers/{tr['id']}/confirm", headers=L["staff"])
    bad += [] if r.status_code == 403 else [f"confirm draft transfer in B: {r.status_code}"]
    tr2 = client.post(f"{API}/transfers?confirm=true", headers=ha, json={"from_warehouse_id": b, "to_warehouse_id": b,
                      "lines": [{"product_id": p, "qty": 1, "to_location_id": L["lb"][3]["id"]}]}).json()
    r = client.post(f"{API}/transfers/{tr2['id']}/cancel", headers=L["man"])
    bad += [] if r.status_code == 403 else [f"cancel transfer in B: {r.status_code}"]
    sale = sell_quick(client, ha, b, p, 1).json()
    r = client.post(f"{API}/issues/{sale['id']}/cancel", headers=L["man"])
    bad += [] if r.status_code == 403 else [f"cancel sale in B: {r.status_code}"]
    # count in B
    c = client.post(f"{API}/counts", headers=ha, json={"warehouse_id": b}).json()
    r = client.get(f"{API}/counts/{c['id']}", headers=L["man"])
    bad += [] if r.status_code == 403 else [f"read count in B (sees expected qty): {r.status_code}"]
    r = client.post(f"{API}/counts/{c['id']}/entries", headers=L["staff"], json={"entries": [
        {"line_id": c["lines"][0]["id"], "counted_qty": 0}]})
    bad += [] if r.status_code == 403 else [f"enter count in B: {r.status_code}"]
    r = client.post(f"{API}/counts/{c['id']}/post", headers=L["man"])
    bad += [] if r.status_code == 403 else [f"post count in B: {r.status_code}"]
    # PO in B
    sup = client.get(f"{API}/suppliers", headers=ha).json()[0]["id"]
    po = client.post(f"{API}/purchase-orders", headers=ha, json={"supplier_id": sup, "warehouse_id": b,
                     "lines": [{"product_id": p, "qty": 5}]}).json()
    r = client.post(f"{API}/purchase-orders/{po['id']}/approve", headers=L["man"])
    bad += [] if r.status_code == 403 else [f"approve PO in B: {r.status_code}"]
    # SO + wave in B
    so = make_so(client, ha, b, p, 2).json()
    r = client.post(f"{API}/waves", headers=L["staff"], json={"order_ids": [so["id"]]})
    bad += [] if r.status_code == 403 else [f"wave for B order: {r.status_code}"]
    w = client.post(f"{API}/waves", headers=ha, json={"order_ids": [so["id"]]}).json()
    r = client.post(f"{API}/waves/{w['id']}/tasks/{w['tasks'][0]['id']}/pick", headers=L["staff"])
    bad += [] if r.status_code == 403 else [f"pick task of B wave: {r.status_code}"]
    for t in w["tasks"]:
        client.post(f"{API}/waves/{w['id']}/tasks/{t['id']}/pick", headers=ha)
    r = client.post(f"{API}/sales-orders/{so['id']}/pack", headers=L["staff"], json={"boxes": 1})
    bad += [] if r.status_code == 403 else [f"pack B order: {r.status_code}"]
    client.post(f"{API}/sales-orders/{so['id']}/pack", headers=ha, json={"boxes": 1})
    r = client.post(f"{API}/sales-orders/{so['id']}/ship", headers=L["staff"], json={"carrier": "x", "tracking_no": "1"})
    bad += [] if r.status_code == 403 else [f"ship B order: {r.status_code}"]
    so2 = make_so(client, ha, b, p, 1, confirm=False)
    r = client.post(f"{API}/sales-orders/{so2['id']}/confirm", headers=L["man"])
    bad += [] if r.status_code == 403 else [f"confirm SO in B: {r.status_code}"]
    assert bad == [], "\n".join(bad)


def test_limited_user_receipt_with_location_in_other_warehouse(client, limited):
    """Limited to A: receipt says warehouse A, but the location belongs to B."""
    L = limited
    r = receive_quick(client, L["staff"], L["a"], L["lb"][0]["id"], L["p"]["id"], 5)
    assert r.status_code in (403, 422), f"limited user put stock into warehouse B: {r.status_code}"


def test_limited_user_transfer_from_location_in_other_warehouse(client, limited):
    L = limited
    r = client.post(f"{API}/transfers?confirm=true", headers=L["staff"], json={"from_warehouse_id": L["a"], "to_warehouse_id": L["a"],
                    "lines": [{"product_id": L["p"]["id"], "qty": 1, "from_location_id": L["lb"][0]["id"],
                               "to_location_id": L["la"][0]["id"]}]})
    assert r.status_code in (403, 422)


# ---------- idempotency ----------
def _ctx(client):
    h = login(client, "admin")
    w = whs(client, h)
    a, b = w[0]["id"], w[1]["id"]
    p = new_product(client, h, "IDEM-1")
    return h, a, b, locs(client, h, a), locs(client, h, b), p["id"]


def test_idempotent_quick_receipt_and_issue(client, session_factory):
    h, a, b, la, lb, p = _ctx(client)
    r1 = receive_quick(client, h, a, la[0]["id"], p, 5, key="k-rec-1")
    r2 = receive_quick(client, h, a, la[0]["id"], p, 5, key="k-rec-1")
    assert r1.status_code == r2.status_code == 200 and r1.json()["id"] == r2.json()["id"]
    s1 = sell_quick(client, h, a, p, 2, key="k-iss-1")
    s2 = sell_quick(client, h, a, p, 2, key="k-iss-1")
    assert s1.json()["id"] == s2.json()["id"]
    assert wh_total(client, h, p, a) == 3
    assert invariants(session_factory) == []


def test_idempotent_transfer(client):
    h, a, b, la, lb, p = _ctx(client)
    receive_quick(client, h, a, la[0]["id"], p, 5)
    body = {"from_warehouse_id": a, "to_warehouse_id": b, "lines": [{"product_id": p, "qty": 2, "to_location_id": lb[0]["id"]}]}
    r1 = client.post(f"{API}/transfers?confirm=true", headers={**h, "Idempotency-Key": "k-tr-1"}, json=body)
    r2 = client.post(f"{API}/transfers?confirm=true", headers={**h, "Idempotency-Key": "k-tr-1"}, json=body)
    assert r1.json()["id"] == r2.json()["id"] and wh_total(client, h, p, b) == 2


def test_same_key_reused_for_different_kind(client, session_factory):
    h, a, b, la, lb, p = _ctx(client)
    assert receive_quick(client, h, a, la[0]["id"], p, 5, key="k-shared").status_code == 200
    r = sell_quick(client, h, a, p, 1, key="k-shared")
    assert r.status_code < 500, f"reusing a key for another kind -> {r.status_code}"
    assert r.status_code in (409, 422), f"-> {r.status_code}"
    assert invariants(session_factory) == []


def test_key_longer_than_80_chars_collides(client):
    h, a, b, la, lb, p = _ctx(client)
    base = "x" * 80
    r1 = receive_quick(client, h, a, la[0]["id"], p, 1, key=base + "AAA")
    r2 = receive_quick(client, h, a, la[0]["id"], p, 1, key=base + "BBB")
    assert r1.status_code == r2.status_code == 200
    assert r1.json()["id"] != r2.json()["id"], "two different keys >80 chars are treated as the same request"


def test_key_from_other_user_returns_their_document(client):
    h, a, b, la, lb, p = _ctx(client)
    r1 = receive_quick(client, h, a, la[0]["id"], p, 1, key="k-user-a")
    hs = login(client, "staff")
    r2 = receive_quick(client, hs, a, la[0]["id"], p, 9, key="k-user-a")
    assert not (r2.status_code == 200 and r2.json()["id"] == r1.json()["id"]), \
        "staff's different receipt (qty 9) silently answered with admin's receipt (qty 1); nothing saved"
