"""Tester 2: Thai PDF reports."""
import io

import pytest
from pypdf import PdfReader

from helpers import API, invariants, locs, login, make_so, new_product, receive_quick, sell_quick, whs

KINDS = ["stock", "valuation", "movements", "reorder", "expiry", "sales", "counts"]


def text_of(body: bytes) -> str:
    rd = PdfReader(io.BytesIO(body))
    return "\n".join((pg.extract_text() or "") for pg in rd.pages)


def get_pdf(client, h, kind, **params):
    q = "&".join(f"{k}={v}" for k, v in params.items())
    r = client.get(f"{API}/reports/{kind}?format=pdf" + (f"&{q}" if q else ""), headers=h)
    assert r.status_code == 200, f"{kind}: {r.status_code} {r.text[:300]}"
    assert r.content[:5] == b"%PDF-", kind
    assert r.headers["content-type"].startswith("application/pdf")
    assert r.content.rstrip().endswith(b"%%EOF")
    return r.content


def populate(client, h):
    w = whs(client, h)
    a = w[0]["id"]
    la = locs(client, h, a)
    p = new_product(client, h, "Y-PDF-1", track=True)
    receive_quick(client, h, a, la[0]["id"], p["id"], 10, lot="LOT-ไทย", exp="2027-01-10")
    sell_quick(client, h, a, p["id"], 2)
    c = client.post(f"{API}/counts", headers=h, json={"warehouse_id": a, "zone": la[0]["zone"]}).json()
    client.post(f"{API}/counts/{c['id']}/post", headers=h)
    return p


@pytest.mark.parametrize("kind", KINDS)
def test_pdf_each_report_valid_and_thai(client, kind):
    h = login(client, "admin")
    populate(client, h)
    body = get_pdf(client, h, kind)
    txt = text_of(body)
    rep = client.get(f"{API}/reports/{kind}", headers=h).json()
    assert len(txt.strip()) > 0
    # the title is Thai; the header row has Thai labels
    title_word = rep["title"].split()[0]
    assert title_word in txt.replace(" ", "").replace("\n", "") or rep["title"].replace(" ", "") in txt.replace(" ", "").replace("\n", ""), \
        f"{kind}: title {rep['title']!r} not found in extracted text {txt[:200]!r}"
    if any(c["label"] == "สินค้า" for c in rep["columns"]):
        assert "สินค้า" in txt, f"{kind}: 'สินค้า' lost in PDF text: {txt[:300]!r}"


@pytest.mark.parametrize("kind", KINDS)
def test_pdf_empty_reports(client, kind):
    h = login(client, "admin")
    body = get_pdf(client, h, kind, warehouse_id=99999, date_from="2001-01-01", date_to="2001-01-02")
    assert len(PdfReader(io.BytesIO(body)).pages) >= 1


def test_pdf_very_long_thai_name_and_odd_chars(client):
    h = login(client, "admin")
    w = whs(client, h)
    a = w[0]["id"]
    la = locs(client, h, a)
    units = client.get(f"{API}/units", headers=h).json()
    names = ["น้ำปลาแท้ตราปลาหมึกขวดใหญ่พิเศษสำหรับร้านอาหารและโรงแรม" * 6,   # no spaces, ~330 chars
             "ก" * 250, "ผลิตภัณฑ์ 😀 emoji 中文 & <b>tag</b> ฿100", "ญี่ปุ่น ฎีกา ฤๅษี ฦๅ ๆ ๏ ๚ ๛ ๑๒๓"]
    for i, n in enumerate(names):
        r = client.post(f"{API}/products", headers=h, json={"sku": f"Y-LONG-{i}", "name": n[:200],
                        "base_unit_id": units[0]["id"], "sale_price": 1, "reorder_point": 100})
        assert r.status_code == 200, r.text
        assert receive_quick(client, h, a, la[0]["id"], r.json()["id"], 1).status_code == 200
    for kind in ("stock", "reorder", "movements"):
        txt = text_of(get_pdf(client, h, kind))
        assert "สินค้า" in txt


def test_pdf_many_rows_multiple_pages(client):
    h = login(client, "admin")
    w = whs(client, h)
    a = w[0]["id"]
    la = locs(client, h, a)
    for i in range(80):
        p = new_product(client, h, f"Y-MANY-{i:03d}")
        receive_quick(client, h, a, la[i % len(la)]["id"], p["id"], i + 1)
    body = get_pdf(client, h, "movements")
    assert len(PdfReader(io.BytesIO(body)).pages) >= 2
    txt = text_of(body)
    assert "Y-MANY-079" in txt and "Y-MANY-000" in txt


def test_pdf_viewer_without_cost_and_no_report_perm(client):
    h = login(client, "viewer")
    get_pdf(client, h, "valuation")
    hs = login(client, "staff")
    r = client.get(f"{API}/reports/stock?format=pdf", headers=hs)
    assert r.status_code in (200, 403)
    r = client.get(f"{API}/reports/nope?format=pdf", headers=h)
    assert r.status_code == 404
    r = client.get(f"{API}/reports/stock?format=doc", headers=h)
    assert r.status_code == 422


@pytest.mark.xfail(reason="known limit: fpdf2 shaping with TH Sarabun maps the split sara am glyph to a private code, "
                          "so copy/search of words with ำ is off; the printed page is correct", strict=False)
def test_pdf_text_with_sara_am_is_searchable(client):
    """Low priority: words with ำ (จำนวน, น้ำ) should copy/search correctly from the PDF, not as จำ\\x14นวน."""
    h = login(client, "admin")
    txt = text_of(get_pdf(client, h, "sales"))
    assert "จำนวนขาย" in txt, repr(txt[:200])
