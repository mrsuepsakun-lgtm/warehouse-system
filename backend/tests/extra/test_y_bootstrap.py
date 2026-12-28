"""Tester 2: first-start bootstrap and DATABASE_URL normalisation (run in subprocesses, own SQLite files)."""
import json
import os
import sqlite3
import subprocess
import sys
from pathlib import Path

import pytest

BACKEND = Path(__file__).resolve().parents[2]


def run(code_or_mod, env_extra, module=False):
    env = {k: v for k, v in os.environ.items() if k not in ("DATABASE_URL", "SEED_DEMO", "APP_ENV")}
    env.update(env_extra)
    env.setdefault("JWT_SECRET", "test-secret-that-is-long-enough-1234567890")
    env["DISABLE_SCHEDULER"] = "1"
    cmd = [sys.executable, "-m", code_or_mod] if module else [sys.executable, "-c", code_or_mod]
    return subprocess.run(cmd, cwd=BACKEND, env=env, capture_output=True, text=True, timeout=180)


def counts(db):
    con = sqlite3.connect(db)
    try:
        return {t: con.execute(f"select count(*) from {t}").fetchone()[0]
                for t in ("users", "roles", "products", "warehouses", "stock_movements")}
    finally:
        con.close()


def usernames(db):
    con = sqlite3.connect(db)
    try:
        return sorted(r[0] for r in con.execute("select username from users"))
    finally:
        con.close()


def test_bootstrap_demo_twice_is_safe(tmp_path):
    db = tmp_path / "demo.db"
    env = {"DATABASE_URL": f"sqlite:///{db}", "SEED_DEMO": "1"}
    r1 = run("app.bootstrap", env, module=True)
    assert r1.returncode == 0, r1.stderr[-2000:]
    c1 = counts(db)
    assert c1["users"] >= 5 and c1["products"] > 0 and c1["stock_movements"] > 0, c1
    r2 = run("app.bootstrap", env, module=True)
    assert r2.returncode == 0, r2.stderr[-2000:]
    assert "nothing to do" in r2.stdout
    assert counts(db) == c1


def test_bootstrap_demo_users_can_log_in(tmp_path):
    db = tmp_path / "login.db"
    env = {"DATABASE_URL": f"sqlite:///{db}", "SEED_DEMO": "1"}
    assert run("app.bootstrap", env, module=True).returncode == 0
    code = ("from fastapi.testclient import TestClient\nfrom app.main import app\nimport json\n"
            "with TestClient(app) as c:\n"
            "  r = c.post('/api/v1/auth/login', json={'username':'admin','password':'demo1234'})\n"
            "  t = r.json().get('access_token')\n"
            "  w = c.get('/api/v1/warehouses', headers={'Authorization':'Bearer '+str(t)})\n"
            "  print(json.dumps([r.status_code, w.status_code, len(w.json()) if w.status_code==200 else 0]))\n")
    r = run(code, env)
    assert r.returncode == 0, r.stderr[-2000:]
    st, ws, n = json.loads(r.stdout.strip().splitlines()[-1])
    assert st == 200 and ws == 200 and n >= 1


def test_bootstrap_minimal_has_no_demo_data(tmp_path):
    db = tmp_path / "min.db"
    env = {"DATABASE_URL": f"sqlite:///{db}"}
    r = run("app.bootstrap", env, module=True)
    assert r.returncode == 0, r.stderr[-2000:]
    c = counts(db)
    assert c["products"] == 0 and c["stock_movements"] == 0, c
    assert c["roles"] >= 1 and c["users"] >= 1
    assert run("app.bootstrap", env, module=True).returncode == 0
    assert counts(db) == c


def test_bootstrap_minimal_only_admin_user(tmp_path):
    """bootstrap.py docstring: without SEED_DEMO -> roles and the admin user only. Extra accounts with the
    published password demo1234 on a real server would let anyone in as manager/staff."""
    db = tmp_path / "min2.db"
    r = run("app.bootstrap", {"DATABASE_URL": f"sqlite:///{db}"}, module=True)
    assert r.returncode == 0, r.stderr[-2000:]
    assert usernames(db) == ["admin"], usernames(db)


def test_bootstrap_existing_tables_without_users(tmp_path):
    """Tables already created (e.g. by a previous half-finished start) but no users: bootstrap seeds."""
    db = tmp_path / "half.db"
    env = {"DATABASE_URL": f"sqlite:///{db}", "SEED_DEMO": "1"}
    r = run("from app.db import Base, engine\nimport app.models\nBase.metadata.create_all(engine)", env)
    assert r.returncode == 0, r.stderr
    assert run("app.bootstrap", env, module=True).returncode == 0
    assert counts(db)["users"] >= 5


@pytest.mark.parametrize("given,want", [
    ("postgres://u:p@host:5432/db", "postgresql+psycopg://u:p@host:5432/db"),
    ("postgresql://u:p@host/db?sslmode=require", "postgresql+psycopg://u:p@host/db?sslmode=require"),
    ("postgresql+psycopg://u:p@h/db", "postgresql+psycopg://u:p@h/db"),
    ("sqlite:///./x.db", "sqlite:///./x.db"),
])
def test_database_url_normalised(given, want):
    r = run("from app import config; print(config.DATABASE_URL)", {"DATABASE_URL": given})
    assert r.returncode == 0, r.stderr
    assert r.stdout.strip() == want


def test_database_url_postgres_engine_uses_psycopg_driver():
    r = run("from app.db import make_engine\nfrom app import config\ne = make_engine(config.DATABASE_URL)\n"
            "print(e.dialect.name, e.dialect.driver)", {"DATABASE_URL": "postgres://u:p@localhost:1/db"})
    if "No module named 'psycopg'" in r.stderr:
        pytest.skip("psycopg not installed here")
    assert r.returncode == 0, r.stderr[-1500:]
    assert r.stdout.split() == ["postgresql", "psycopg"]


def test_production_refuses_weak_secret():
    r = run("import app.config", {"APP_ENV": "production", "JWT_SECRET": "short",
                                  "DATABASE_URL": "sqlite://"})
    assert r.returncode != 0 and "JWT_SECRET" in r.stderr
