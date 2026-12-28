"""Asking for an account, admin approval with role and warehouses, closing sign-up, changing your own password."""
from conftest import login

from app.routers import accounts

API = "/api/v1"


def setup_function():
    accounts._recent.clear()


def register(client, username="newbie", password="newpass123", **kw):
    return client.post(f"{API}/auth/register", json={"username": username, "full_name": "พนักงาน ใหม่",
                                                       "password": password, **kw})


def role_id(client, h, code):
    return next(r["id"] for r in client.get(f"{API}/roles", headers=h).json() if r["code"] == code)


def test_request_pending_then_approve_with_role_and_warehouse(client):
    assert client.get(f"{API}/auth/signup-open").json() == {"open": True}
    r = register(client, note="แผนกคลังขอนแก่น")
    assert r.status_code == 200, r.text
    # cannot sign in yet, and is told why
    r = client.post(f"{API}/auth/login", json={"username": "newbie", "password": "newpass123"})
    assert r.status_code == 403 and r.json()["code"] == "PENDING"
    # a wrong password says nothing about the request
    r = client.post(f"{API}/auth/login", json={"username": "newbie", "password": "wrongpass1"})
    assert r.status_code == 401
    # duplicate names are refused (existing user and pending request)
    assert register(client, "admin").status_code == 409
    assert register(client, "newbie").status_code == 409

    admin = login(client, "admin")
    reqs = client.get(f"{API}/account-requests", headers=admin).json()
    assert [x["username"] for x in reqs] == ["newbie"] and reqs[0]["note"] == "แผนกคลังขอนแก่น"
    assert "password_hash" not in reqs[0]
    wh = client.get(f"{API}/warehouses", headers=admin).json()[0]["id"]
    r = client.post(f"{API}/account-requests/{reqs[0]['id']}/approve", headers=admin,
                    json={"role_id": role_id(client, admin, "staff"), "warehouse_ids": [wh]})
    assert r.status_code == 200, r.text
    assert client.get(f"{API}/account-requests", headers=admin).json() == []
    r = client.post(f"{API}/account-requests/{reqs[0]['id']}/approve", headers=admin,
                    json={"role_id": role_id(client, admin, "staff")})
    assert r.status_code == 409

    r = client.post(f"{API}/auth/login", json={"username": "newbie", "password": "newpass123"})
    assert r.status_code == 200, r.text
    h = {"Authorization": "Bearer " + r.json()["access_token"]}
    me = client.get(f"{API}/auth/me", headers=h).json()
    assert me["role"] == "staff" and "admin.users" not in me["permissions"]
    u = next(x for x in client.get(f"{API}/users", headers=admin).json() if x["username"] == "newbie")
    assert u["warehouse_ids"] == [wh]


def test_only_admins_see_and_decide_requests(client):
    register(client)
    staff = login(client, "staff")
    assert client.get(f"{API}/account-requests", headers=staff).status_code == 403
    assert client.post(f"{API}/account-requests/1/reject", headers=staff).status_code == 403
    assert client.put(f"{API}/settings/signup", headers=staff, json={"open": False}).status_code == 403
    admin = login(client, "admin")
    rid = client.get(f"{API}/account-requests", headers=admin).json()[0]["id"]
    assert client.post(f"{API}/account-requests/{rid}/reject", headers=admin).status_code == 200
    r = client.post(f"{API}/auth/login", json={"username": "newbie", "password": "newpass123"})
    assert r.status_code == 401
    assert register(client).status_code == 200      # may ask again after a rejection


def test_admin_can_close_signup(client):
    admin = login(client, "admin")
    assert client.put(f"{API}/settings/signup", headers=admin, json={"open": False}).json() == {"open": False}
    assert client.get(f"{API}/auth/signup-open").json() == {"open": False}
    r = register(client)
    assert r.status_code == 403 and r.json()["code"] == "SIGNUP_CLOSED"


def test_register_validation_and_rate_limit(client):
    assert register(client, "a").status_code == 422
    assert register(client, "bad name").status_code == 422
    assert register(client, password="short").status_code == 422
    codes = [register(client, f"user{i}").status_code for i in range(6)]
    assert codes[:5] == [200] * 5 and codes[5] == 429


def test_change_own_password(client):
    h = login(client, "staff")
    r = client.post(f"{API}/auth/change-password", headers=h, json={"old_password": "wrong", "new_password": "brandnew99"})
    assert r.status_code == 400 and r.json()["code"] == "BAD_PASSWORD"
    r = client.post(f"{API}/auth/change-password", headers=h, json={"old_password": "pw-test-123", "new_password": "x"})
    assert r.status_code == 422
    r = client.post(f"{API}/auth/change-password", headers=h, json={"old_password": "pw-test-123", "new_password": "brandnew99"})
    assert r.status_code == 200 and r.json()["access_token"]
    # the old token is signed out, the new one works
    assert client.get(f"{API}/auth/me", headers=h).status_code == 401
    new = {"Authorization": "Bearer " + r.json()["access_token"]}
    assert client.get(f"{API}/auth/me", headers=new).status_code == 200
    assert client.post(f"{API}/auth/login", json={"username": "staff", "password": "pw-test-123"}).status_code == 401
    assert client.post(f"{API}/auth/login", json={"username": "staff", "password": "brandnew99"}).status_code == 200
