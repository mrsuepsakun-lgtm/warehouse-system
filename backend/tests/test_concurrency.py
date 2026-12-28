"""Two people sell the last items at the same moment: only one sale may succeed (PostgreSQL only)."""
import os
import threading
from decimal import Decimal

import pytest
from sqlalchemy import select

from app import seed
from app.models import Location, Product, Unit, Warehouse
from app.stock_engine import StockError, issue, product_total, receive

pytestmark = pytest.mark.skipif(os.environ["DATABASE_URL"].startswith("sqlite"), reason="needs PostgreSQL row locks")


def test_parallel_sales_never_go_negative(session_factory):
    with session_factory() as db:
        seed.base(db)
        w = Warehouse(code="W", name="W")
        db.add(w)
        db.flush()
        loc = Location(warehouse_id=w.id, code="A")
        db.add(loc)
        p = Product(sku="ONE", name="last items", base_unit_id=db.scalar(select(Unit)).id)
        db.add(p)
        db.flush()
        receive(db, product_id=p.id, location_id=loc.id, qty=Decimal(5), unit_cost=Decimal(1))
        db.commit()
        pid, wid = p.id, w.id

    results, barrier = [], threading.Barrier(2)

    def sell():
        with session_factory() as s:
            barrier.wait()
            try:
                issue(s, product_id=pid, qty=Decimal(4), warehouse_id=wid)
                s.commit()
                results.append("ok")
            except StockError:
                s.rollback()
                results.append("short")

    ts = [threading.Thread(target=sell) for _ in range(2)]
    [t.start() for t in ts]
    [t.join() for t in ts]
    assert sorted(results) == ["ok", "short"]
    with session_factory() as db:
        assert product_total(db, pid) == 1
