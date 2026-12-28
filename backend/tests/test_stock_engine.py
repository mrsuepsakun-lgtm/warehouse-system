from datetime import date, timedelta
from decimal import Decimal

import pytest
from sqlalchemy import select

from app import seed
from app.models import Alert, Location, Product, StockBalance, StockMovement, Unit, Warehouse
from app.stock_engine import StockError, issue, plan_issue, product_total, receive, reverse, scan_expiry

D = Decimal


@pytest.fixture()
def setup(db):
    seed.base(db)
    w = Warehouse(code="W1", name="คลังทดสอบ")
    db.add(w)
    db.flush()
    a = Location(warehouse_id=w.id, code="A-01")
    b = Location(warehouse_id=w.id, code="B-01")
    db.add_all([a, b])
    unit = db.scalar(select(Unit).where(Unit.code == "EA"))
    plain = Product(sku="P1", name="ของทั่วไป", base_unit_id=unit.id, reorder_point=5)
    food = Product(sku="F1", name="ของมีวันหมดอายุ", base_unit_id=unit.id, track_lot=True, track_expiry=True)
    db.add_all([plain, food])
    db.flush()
    return db, w, a, b, plain, food


def test_receive_updates_balance_ledger_and_average_cost(setup):
    db, w, a, b, plain, food = setup
    receive(db, product_id=plain.id, location_id=a.id, qty=D(10), unit_cost=D(100))
    receive(db, product_id=plain.id, location_id=a.id, qty=D(10), unit_cost=D(200))
    assert product_total(db, plain.id) == 20
    assert D(plain.cost_price) == D(150)
    moves = db.scalars(select(StockMovement).where(StockMovement.product_id == plain.id)).all()
    assert [D(m.qty) for m in moves] == [10, 10]
    assert D(moves[-1].balance_after) == 20


def test_lot_and_expiry_required_for_tracked_product(setup):
    db, w, a, b, plain, food = setup
    with pytest.raises(StockError) as e:
        receive(db, product_id=food.id, location_id=a.id, qty=D(5), unit_cost=D(1))
    assert e.value.code == "LOT_REQUIRED"
    with pytest.raises(StockError) as e:
        receive(db, product_id=food.id, location_id=a.id, qty=D(5), unit_cost=D(1), lot_no="L1")
    assert e.value.code == "EXPIRY_REQUIRED"


def test_issue_uses_fefo_before_fifo(setup):
    db, w, a, b, plain, food = setup
    today = date.today()
    receive(db, product_id=food.id, location_id=a.id, qty=D(5), unit_cost=D(1), lot_no="LATE",
            exp_date=today + timedelta(days=90))
    receive(db, product_id=food.id, location_id=b.id, qty=D(5), unit_cost=D(1), lot_no="SOON",
            exp_date=today + timedelta(days=10))
    picks = plan_issue(db, food.id, D(7), w.id)
    assert [(p.lot_no, p.qty) for p in picks] == [("SOON", 5), ("LATE", 2)]
    issue(db, product_id=food.id, qty=D(7), warehouse_id=w.id)
    left = {bal.lot.lot_no: D(bal.qty) for bal in db.scalars(select(StockBalance).where(
        StockBalance.product_id == food.id))}
    assert left == {"SOON": 0, "LATE": 3}


def test_issue_uses_fifo_without_expiry(setup):
    db, w, a, b, plain, food = setup
    receive(db, product_id=plain.id, location_id=b.id, qty=D(3), unit_cost=D(1))
    receive(db, product_id=plain.id, location_id=a.id, qty=D(3), unit_cost=D(1))
    picks = plan_issue(db, plain.id, D(4), w.id)
    assert [(p.location_code, p.qty) for p in picks] == [("B-01", 3), ("A-01", 1)]


def test_no_negative_stock(setup):
    db, w, a, b, plain, food = setup
    receive(db, product_id=plain.id, location_id=a.id, qty=D(2), unit_cost=D(1))
    with pytest.raises(StockError) as e:
        issue(db, product_id=plain.id, qty=D(3), warehouse_id=w.id)
    assert e.value.code == "INSUFFICIENT_STOCK"
    assert e.value.details["available"] == "2"


def test_bad_quantity_rejected(setup):
    db, w, a, b, plain, food = setup
    with pytest.raises(StockError):
        receive(db, product_id=plain.id, location_id=a.id, qty=D(0), unit_cost=D(1))
    with pytest.raises(StockError):
        issue(db, product_id=plain.id, qty=D(-1), warehouse_id=w.id)


def test_low_stock_alert_once(setup):
    db, w, a, b, plain, food = setup
    receive(db, product_id=plain.id, location_id=a.id, qty=D(10), unit_cost=D(1))
    issue(db, product_id=plain.id, qty=D(6), warehouse_id=w.id)
    issue(db, product_id=plain.id, qty=D(1), warehouse_id=w.id)
    alerts = db.scalars(select(Alert).where(Alert.type == "low_stock")).all()
    assert len(alerts) == 1


def test_reverse_receipt_and_issue(setup):
    db, w, a, b, plain, food = setup
    receive(db, product_id=plain.id, location_id=a.id, qty=D(10), unit_cost=D(1), doc_type="GR", doc_id=1)
    issue(db, product_id=plain.id, qty=D(4), warehouse_id=w.id, doc_type="IS", doc_id=1)
    reverse(db, "IS", 1)
    assert product_total(db, plain.id) == 10
    reverse(db, "GR", 1)
    assert product_total(db, plain.id) == 0
    # ledger keeps every row, nothing deleted
    assert db.scalar(select(StockMovement).where(StockMovement.move_type == "REVERSAL")) is not None


def test_cannot_cancel_receipt_already_sold(setup):
    db, w, a, b, plain, food = setup
    receive(db, product_id=plain.id, location_id=a.id, qty=D(5), unit_cost=D(1), doc_type="GR", doc_id=2)
    issue(db, product_id=plain.id, qty=D(4), warehouse_id=w.id)
    with pytest.raises(StockError) as e:
        reverse(db, "GR", 2)
    assert e.value.code == "CANNOT_CANCEL"


def test_expiry_scan(setup):
    db, w, a, b, plain, food = setup
    today = date.today()
    receive(db, product_id=food.id, location_id=a.id, qty=D(5), unit_cost=D(1), lot_no="X",
            exp_date=today + timedelta(days=5))
    receive(db, product_id=food.id, location_id=a.id, qty=D(5), unit_cost=D(1), lot_no="Y",
            exp_date=today + timedelta(days=200))
    assert scan_expiry(db, today, 30) == 1
    assert scan_expiry(db, today, 30) == 0  # no duplicate alerts
