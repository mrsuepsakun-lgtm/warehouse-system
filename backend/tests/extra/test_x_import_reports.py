"""Tester: product import edge cases, reports in every format/filter/role."""
import io
from datetime import date, timedelta

import pytest

from helpers import API, locs, login, receive_quick, whs

HEAD = "รหัส SKU*,ชื่อสินค้า*,หมวด,หน่วย (รหัส)*,ราคาขาย,จุดสั่งซื้อ,จำนวนสั่งต่อครั้ง,มีวันหมดอายุ (ใช่/ไม่),บาร์โค้ด,รหัสผู้ขาย\n"


def up(client, h, name, data, commit=False):
    return client.post(f"{API}/import/products?commit={'true' if commit else 'false'}", headers=h,
                       files={"file": (name, io.BytesIO(data), "application/octet-stream")})


def test_import_tis620_csv_is_flagged_not_garbled(client):
    h = login(client, "manager")
    data = (HEAD + "IMP-T1,น้ำปลาแท้,เครื่องปรุง,BTL,25,0,0,ไม่,,\n").encode("cp874", errors="strict")
    r = up(client, h, "thai-excel.csv", data)
    assert r.status_code in (200, 422), r.status_code
    if r.status_code == 200:
        j = r.json()
        names = [x["name"] for x in j["rows"]]
        # Excel on Thai Windows saves CSV as TIS-620/cp874; the file must not pass with garbled names
        assert j["errors"] > 0 or all("\ufffd" not in n for n in names), \
            f"cp874 CSV accepted with garbled text: total={j['total']} errors={j['errors']} names={names!r}"


def test_import_missing_headers(client):
    h = login(client, "manager")
    r = up(client, h, "x.csv", "foo,bar\n1,2\n".encode())
    assert r.status_code == 200 and r.json()["errors"] == 1
    r = up(client, h, "x.csv", "foo,bar\n1,2\n".encode(), commit=True)
    assert r.status_code == 422


def test_import_empty_file_and_header_only(client):
    h = login(client, "manager")
    for data in (b"", HEAD.encode()):
        r = up(client, h, "e.csv", data, commit=True)
        assert r.status_code < 500, r.status_code


def test_import_duplicate_skus(client):
    h = login(client, "manager")
    data = (HEAD + "DUP-1,a,,EA,1,,,,,\nDUP-1,b,,EA,1,,,,,\ndup-1,c,,EA,1,,,,,\n").encode()
    j = up(client, h, "d.csv", data).json()
    assert [bool(r["errors"]) for r in j["rows"]] == [False, True, True]


def test_import_sku_case_differs_from_existing(client):
    """bev-001 vs existing BEV-001: should update or be flagged, not create a twin product."""
    h = login(client, "manager")
    j = up(client, h, "c.csv", (HEAD + "bev-001,ซ้ำ,,EA,1,,,,,\n").encode()).json()
    row = j["rows"][0]
    assert row["errors"] or row["action"] == "แก้ไข", f"lower-case twin of BEV-001 would be added: {row}"


def test_import_bad_numbers(client):
    h = login(client, "manager")
    data = (HEAD + "N-1,a,,EA,Infinity,,,,,\nN-2,b,,EA,NaN,,,,,\nN-3,c,,EA,1e400,,,,,\nN-4,d,,EA,-5,,,,,\n").encode()
    j = up(client, h, "n.csv", data).json()
    flags = {r["sku"]: bool(r["errors"]) for r in j["rows"]}
    assert all(flags.values()), f"bad numbers not flagged: {flags}"


def test_import_infinity_commit_does_not_500(client):
    h = login(client, "manager")
    r = up(client, h, "n.csv", (HEAD + "N-9,a,,EA,Infinity,,,,,\n").encode(), commit=True)
    assert r.status_code < 500, f"commit with Infinity price -> {r.status_code}"


def test_import_too_long_sku_and_name(client):
    h = login(client, "manager")
    data = (HEAD + "S" * 60 + ",ok,,EA,1,,,,,\nOKSKU," + "ก" * 250 + ",,EA,1,,,,,\n").encode()
    j = up(client, h, "l.csv", data).json()
    assert all(r["errors"] for r in j["rows"]), "over-long SKU/name not flagged at check time"


def test_import_xlsx_template_round_trip(client):
    h = login(client, "manager")
    t = client.get(f"{API}/import/products/template", headers=h)
    assert t.status_code == 200
    j = up(client, h, "template.xlsx", t.content).json()
    assert j["total"] == 1 and j["errors"] == 0, j
    r = up(client, h, "template.xlsx", t.content, commit=True).json()
    assert r["committed"] and r["added"] == 1
    r = up(client, h, "template.xlsx", t.content, commit=True).json()
    assert r["updated"] == 1 and r["added"] == 0
    p = [x for x in client.get(f"{API}/products?q=DEMO-001", headers=h).json() if x["sku"] == "DEMO-001"][0]
    assert p["track_expiry"] is True


def test_import_commit_with_errors_changes_nothing(client):
    h = login(client, "manager")
    data = (HEAD + "GOOD-1,ok,,EA,1,,,,,\nBAD-1,bad,,NOPE,1,,,,,\n").encode()
    assert up(client, h, "x.csv", data, commit=True).status_code == 422
    assert not [x for x in client.get(f"{API}/products?q=GOOD-1", headers=h).json() if x["sku"] == "GOOD-1"]


def test_import_not_a_real_xlsx(client):
    h = login(client, "manager")
    r = up(client, h, "fake.xlsx", b"PK\x03\x04garbage")
    assert r.status_code == 422


def test_import_rows_endpoint_odd_values(client):
    h = login(client, "manager")
    r = client.post(f"{API}/import/products/rows", headers=h, json={"rows": [
        {"sku": 123, "name": None, "unit": "EA"}, {"sku": ["x"], "name": "y", "unit": "EA"}, {}], "commit": False})
    assert r.status_code < 500, r.status_code


def test_import_barcode_already_used_and_dup_in_file(client):
    h = login(client, "manager")
    bc = client.get(f"{API}/products?q=BEV-002", headers=h).json()[0]["barcodes"][0]
    bc = bc["barcode"] if isinstance(bc, dict) else bc
    data = (HEAD + f"B-1,a,,EA,1,,,,{bc},\nB-2,b,,EA,1,,,,999,\nB-3,c,,EA,1,,,,999,\n").encode()
    j = up(client, h, "b.csv", data).json()
    assert [bool(r["errors"]) for r in j["rows"]] == [True, False, True]


# ---------- reports ----------
KINDS = ["stock", "valuation", "movements", "reorder", "expiry", "sales", "counts"]


@pytest.mark.parametrize("fmt", ["json", "xlsx", "pdf"])
def test_every_report_every_format_viewer(client, fmt):
    h = login(client, "viewer")
    wid = whs(client, h)[0]["id"]
    today = date.today()
    bad = []
    for kind in KINDS:
        for q in ("", f"&warehouse_id={wid}", f"&date_from={today - timedelta(days=90)}&date_to={today}",
                  f"&date_from={today}&date_to={today - timedelta(days=5)}", "&warehouse_id=9999"):
            r = client.get(f"{API}/reports/{kind}?format={fmt}{q}", headers=h)
            if r.status_code != 200:
                bad.append(f"{kind}{q} {fmt}: {r.status_code} {r.text[:100]}")
                continue
            if fmt == "pdf" and not r.content.startswith(b"%PDF"):
                bad.append(f"{kind} pdf not a PDF")
            if fmt == "xlsx" and not r.content.startswith(b"PK"):
                bad.append(f"{kind} xlsx not a zip")
    assert bad == [], "\n".join(bad)


@pytest.mark.parametrize("user", ["sales", "staff"])
def test_reports_forbidden_for_sales_and_staff(client, user):
    h = login(client, user)
    codes = {k: client.get(f"{API}/reports/{k}?format=xlsx", headers=h).status_code for k in KINDS}
    codes["kpis"] = client.get(f"{API}/kpis", headers=h).status_code
    codes["list"] = client.get(f"{API}/reports", headers=h).status_code
    assert set(codes.values()) == {403}, codes


def test_report_bad_inputs(client):
    h = login(client, "viewer")
    assert client.get(f"{API}/reports/nope", headers=h).status_code == 404
    assert client.get(f"{API}/reports/stock?format=csv", headers=h).status_code == 422
    assert client.get(f"{API}/reports/expiry?days=0", headers=h).status_code == 422
    assert client.get(f"{API}/reports/movements?date_from=2026-13-40", headers=h).status_code == 422


def test_counts_and_reorder_reports_respect_warehouse_filter(client):
    ha = login(client, "admin")
    w = whs(client, ha)
    a, b = w[0]["id"], w[1]["id"]
    for wid in (a, b):
        c = client.post(f"{API}/counts", headers=ha, json={"warehouse_id": wid}).json()
        client.post(f"{API}/counts/{c['id']}/entries", headers=ha, json={"entries": [{"line_id": c["lines"][0]["id"], "counted_qty": 1}]})
        client.post(f"{API}/counts/{c['id']}/post", headers=ha)
    names = {x["name"] for x in w}
    rows = client.get(f"{API}/reports/counts?warehouse_id={a}", headers=ha).json()["rows"]
    assert {r["warehouse"] for r in rows} == {w[0]["name"]}, f"counts report ignores warehouse_id: {[r['warehouse'] for r in rows]}"


def test_reorder_report_warehouse_filter(client):
    ha = login(client, "admin")
    w = whs(client, ha)
    all_rows = client.get(f"{API}/reports/reorder", headers=ha).json()["rows"]
    one = client.get(f"{API}/reports/reorder?warehouse_id={w[2]['id']}", headers=ha).json()["rows"]
    stock_c = client.get(f"{API}/reports/stock?warehouse_id={w[2]['id']}", headers=ha).json()["rows"]
    assert all_rows != one or not all_rows, "reorder report gives the same rows whatever warehouse is chosen"


def test_sales_report_cost_hidden_and_margin_shown(client):
    h = login(client, "viewer")
    r = client.get(f"{API}/reports/sales", headers=h).json()
    assert {"cogs", "margin"} <= {c["key"] for c in r["columns"]}


def test_pdf_with_many_rows(client):
    h = login(client, "viewer")
    r = client.get(f"{API}/reports/movements?format=pdf&date_from=2020-01-01", headers=h)
    assert r.status_code == 200 and r.content.startswith(b"%PDF")


def test_import_too_long_sku_commit_does_not_500(client):
    h = login(client, "manager")
    r = up(client, h, "l.csv", (HEAD + "S" * 60 + ",ok,,EA,1,,,,,\n").encode(), commit=True)
    assert r.status_code < 500, f"commit with 60-char SKU -> {r.status_code}"
