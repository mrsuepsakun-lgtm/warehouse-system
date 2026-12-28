import os
import sys
from pathlib import Path

os.environ.setdefault("DATABASE_URL", "sqlite://")
os.environ["DISABLE_SCHEDULER"] = "1"
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app import db as dbmod
from app.db import Base
import app.models  # noqa: F401  (every table must be known before create_all)


@pytest.fixture()
def session_factory():
    url = os.environ["DATABASE_URL"]
    if url.startswith("sqlite"):
        eng = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    else:
        eng = create_engine(url)
    Base.metadata.drop_all(eng)
    Base.metadata.create_all(eng)
    yield sessionmaker(bind=eng, autoflush=False, expire_on_commit=False)
    Base.metadata.drop_all(eng)
    eng.dispose()


@pytest.fixture()
def db(session_factory):
    s = session_factory()
    yield s
    s.close()


@pytest.fixture()
def seeded(db):
    from app import seed
    roles = seed.base(db)
    seed.users(db, roles, "pw-test-123")
    seed.sample(db)
    db.commit()
    return db


@pytest.fixture()
def client(session_factory, seeded):
    from app.main import app

    def override():
        s = session_factory()
        try:
            yield s
        finally:
            s.close()
    app.dependency_overrides[dbmod.get_db] = override
    with TestClient(app) as c:
        yield c
    app.dependency_overrides.clear()


def login(client, username):
    r = client.post("/api/v1/auth/login", json={"username": username, "password": "pw-test-123"})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}
