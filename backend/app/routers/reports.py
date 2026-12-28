"""Phase 3: reports (screen, Excel, PDF) and KPIs."""
import io
from collections import defaultdict
from datetime import date, datetime, timedelta
from decimal import Decimal
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import StreamingResponse
from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import security
from ..db import get_db
from ..models import (Category, GoodsReceipt, Issue, IssueLine, Location, Lot, Product, PurchaseOrder, SalesOrder, SOLine,
                      StockBalance, StockCount, StockMovement, User, Warehouse)
from ..services import dec, not_cancelled_out

router = APIRouter()
FONT_DIR = Path(__file__).resolve().parent.parent / "fonts"
TYPES = {"OPENING": "ยอดยกมา", "RECEIPT": "รับเข้า", "SALE": "ขาย", "ISSUE": "เบิก", "REVERSAL": "ยกเลิก",
         "TRANSFER_OUT": "โอนออก", "TRANSFER_IN": "โอนเข้า", "ADJUST": "ปรับยอด", "PICK_OUT": "หยิบออก",
         "PICK_IN": "เข้าจุดแพ็ก", "RETURN_IN": "ลูกค้าคืน", "RETURN": "คืนผู้ขาย", "WRITEOFF": "ตัดของเสีย"}
REPORTS = {"stock": "ยอดคงเหลือตามคลัง", "valuation": "มูลค่าสต็อกตามหมวด", "movements": "ความเคลื่อนไหวสินค้า",
           "reorder": "สินค้าที่ควรสั่งซื้อ", "expiry": "ล็อตใกล้หมดอายุ", "sales": "ยอดขายตามสินค้า",
           "counts": "ผลการตรวจนับ", "returns": "คืนของและตัดของเสีย"}
REASONS = {"EXPIRED": "หมดอายุ", "DAMAGED": "เสียหาย", "LOST": "สูญหาย", "OTHER": "อื่น ๆ"}


def err(status: int, code: str, message: str):
    raise HTTPException(status, {"code": code, "message": message})


def _col(key, label, num=False):
    return {"key": key, "label": label, "num": num}


def _range(date_from: date | None, date_to: date | None):
    t = date_to or date.today()
    f = date_from or (t - timedelta(days=29))
    return f, t, datetime.combine(f, datetime.min.time()), datetime.combine(t + timedelta(days=1), datetime.min.time())


def build(kind: str, db: Session, user: User, warehouse_id: int | None, date_from: date | None,
          date_to: date | None, days: int) -> dict:
    cost = "cost.view" in user.permission_codes
    whs = {w.id: w for w in db.scalars(select(Warehouse))}
    f, t, start, end = _range(date_from, date_to)
    period = f"{f.isoformat()} ถึง {t.isoformat()}"
    if kind == "stock":
        q = (select(StockBalance, Product, Location).join(Product, StockBalance.product_id == Product.id)
             .join(Location, StockBalance.location_id == Location.id).where(StockBalance.qty != 0))
        if warehouse_id:
            q = q.where(Location.warehouse_id == warehouse_id)
        agg = defaultdict(Decimal)
        prods = {}
        for b, p, loc in db.execute(q):
            agg[(p.id, loc.warehouse_id)] += Decimal(b.qty)
            prods[p.id] = p
        rows = []
        for (pid, wid), qty in sorted(agg.items(), key=lambda x: (prods[x[0][0]].sku, x[0][1])):
            p = prods[pid]
            r = {"sku": p.sku, "name": p.name, "category": p.category.name if p.category else "-",
                 "warehouse": whs[wid].name, "qty": dec(qty), "unit": p.unit.name}
            if cost:
                r["cost"], r["value"] = dec(Decimal(p.cost_price).quantize(Decimal("0.01"))), dec((qty * Decimal(p.cost_price)).quantize(Decimal("0.01")))
            rows.append(r)
        cols = [_col("sku", "SKU"), _col("name", "สินค้า"), _col("category", "หมวด"), _col("warehouse", "คลัง"),
                _col("qty", "คงเหลือ", True), _col("unit", "หน่วย")]
        if cost:
            cols += [_col("cost", "ทุนเฉลี่ย", True), _col("value", "มูลค่า", True)]
        summary = {"รายการ": len(rows)}
        if cost:
            summary["มูลค่ารวม"] = dec(sum(Decimal(r["value"]) for r in rows))
        return {"title": REPORTS[kind], "columns": cols, "rows": rows, "summary": summary}
    if kind == "valuation":
        if not cost:
            err(403, "FORBIDDEN", "รายงานนี้ต้องมีสิทธิ์ดูราคาทุน")
        agg = defaultdict(lambda: [Decimal(0), Decimal(0), set()])
        q = select(StockBalance, Product, Location).join(Product).join(Location)
        if warehouse_id:
            q = q.where(Location.warehouse_id == warehouse_id)
        for b, p, _ in db.execute(q):
            a = agg[p.category.name if p.category else "ไม่ระบุหมวด"]
            a[0] += Decimal(b.qty)
            a[1] += Decimal(b.qty) * Decimal(p.cost_price)
            a[2].add(p.id)
        total = sum(v[1] for v in agg.values()) or Decimal(1)
        rows = [{"category": k, "products": len(v[2]), "qty": dec(v[0]), "value": dec(v[1].quantize(Decimal("0.01"))),
                 "share": f"{(100 * v[1] / total):.1f}%"} for k, v in sorted(agg.items(), key=lambda x: -x[1][1])]
        return {"title": REPORTS[kind], "rows": rows, "summary": {"มูลค่ารวม": dec(total.quantize(Decimal("0.01")))},
                "columns": [_col("category", "หมวด"), _col("products", "จำนวนสินค้า", True), _col("qty", "จำนวนชิ้น", True),
                            _col("value", "มูลค่า", True), _col("share", "สัดส่วน", True)]}
    if kind == "movements":
        q = (select(StockMovement, Product, Location).join(Product, StockMovement.product_id == Product.id)
             .join(Location, StockMovement.location_id == Location.id)
             .where(StockMovement.moved_at >= start, StockMovement.moved_at < end).order_by(StockMovement.id.desc()))
        if warehouse_id:
            q = q.where(Location.warehouse_id == warehouse_id)
        rows = [{"at": m.moved_at.strftime("%Y-%m-%d %H:%M"), "type": TYPES.get(m.move_type, m.move_type),
                 "sku": p.sku, "name": p.name, "warehouse": whs[loc.warehouse_id].name, "location": loc.code,
                 "qty": dec(m.qty), "balance": dec(m.balance_after)} for m, p, loc in db.execute(q.limit(2000))]
        return {"title": f"{REPORTS[kind]} {period}", "rows": rows, "summary": {"รายการ": len(rows)},
                "columns": [_col("at", "เวลา"), _col("type", "ประเภท"), _col("sku", "SKU"), _col("name", "สินค้า"),
                            _col("warehouse", "คลัง"), _col("location", "ตำแหน่ง"), _col("qty", "จำนวน", True),
                            _col("balance", "คงเหลือรวม", True)]}
    if kind == "returns":
        q = (select(StockMovement, Product, Location).join(Product, StockMovement.product_id == Product.id)
             .join(Location, StockMovement.location_id == Location.id)
             .where(StockMovement.move_type.in_(["RETURN_IN", "RETURN", "WRITEOFF"]), StockMovement.moved_at >= start,
                    StockMovement.moved_at < end, not_cancelled_out(),
                    ~((StockMovement.doc_type == "GR") & StockMovement.doc_id.in_(
                        select(GoodsReceipt.id).where(GoodsReceipt.status == "cancelled"))))
             .order_by(StockMovement.id.desc()))
        if warehouse_id:
            q = q.where(Location.warehouse_id == warehouse_id)
        found = db.execute(q.limit(2000)).all()
        gids = {m.doc_id for m, _, _ in found if m.doc_type == "GR"}
        iids = {m.doc_id for m, _, _ in found if m.doc_type == "IS"}
        grs = {g.id: g for g in db.scalars(select(GoodsReceipt).where(GoodsReceipt.id.in_(gids or [0])))}
        iss = {i.id: i for i in db.scalars(select(Issue).where(Issue.id.in_(iids or [0])))}
        rows, total = [], Decimal(0)
        for m, p, loc in found:
            d = grs.get(m.doc_id) if m.doc_type == "GR" else iss.get(m.doc_id)
            r = {"at": m.moved_at.strftime("%Y-%m-%d %H:%M"), "type": TYPES.get(m.move_type, m.move_type),
                 "doc_no": d.doc_no if d else "", "who": (getattr(d, "supplier_name", None) if m.doc_type == "GR"
                                                          else getattr(d, "customer_name", None)) or "",
                 "reason": REASONS.get(getattr(d, "reason", None) or "", "") if m.move_type == "WRITEOFF" else "",
                 "sku": p.sku, "name": p.name, "warehouse": whs[loc.warehouse_id].name, "qty": dec(m.qty)}
            if cost:
                v = (Decimal(m.qty) * Decimal(m.unit_cost)).quantize(Decimal("0.01"))
                r["value"] = dec(v)
                if m.move_type == "WRITEOFF":
                    total += -v
            rows.append(r)
        cols = [_col("at", "เวลา"), _col("type", "ประเภท"), _col("doc_no", "เลขที่"), _col("who", "ลูกค้า/ผู้ขาย"),
                _col("reason", "เหตุผล"), _col("sku", "SKU"), _col("name", "สินค้า"), _col("warehouse", "คลัง"),
                _col("qty", "จำนวน", True)]
        summary = {"รายการ": len(rows)}
        if cost:
            cols.append(_col("value", "มูลค่าทุน", True))
            summary["มูลค่าของเสียที่ตัดทิ้ง"] = dec(total)
        return {"title": f"{REPORTS[kind]} {period}", "rows": rows, "summary": summary, "columns": cols}
    if kind == "reorder":
        rows = []
        for p in db.scalars(select(Product).where(Product.is_active.is_(True), Product.reorder_point > 0).order_by(Product.sku)):
            bq = select(StockBalance).join(Location, StockBalance.location_id == Location.id).where(
                StockBalance.product_id == p.id)
            if warehouse_id:   # reorder point is checked against the stock of the chosen warehouse only
                bq = bq.where(Location.warehouse_id == warehouse_id)
            have = sum((Decimal(b.qty) for b in db.scalars(bq)), Decimal(0))
            if have <= Decimal(p.reorder_point):
                rows.append({"sku": p.sku, "name": p.name, "on_hand": dec(have), "reorder_point": dec(p.reorder_point),
                             "suggest": dec(Decimal(p.reorder_qty) or Decimal(p.reorder_point) * 2), "unit": p.unit.name})
        return {"title": REPORTS[kind], "rows": rows, "summary": {"รายการ": len(rows)},
                "columns": [_col("sku", "SKU"), _col("name", "สินค้า"), _col("on_hand", "คงเหลือ", True),
                            _col("reorder_point", "จุดสั่งซื้อ", True), _col("suggest", "ควรสั่ง", True), _col("unit", "หน่วย")]}
    if kind == "expiry":
        limit = date.today() + timedelta(days=days)
        q = (select(StockBalance, Lot, Product, Location).join(Lot, StockBalance.lot_id == Lot.id)
             .join(Product, StockBalance.product_id == Product.id).join(Location, StockBalance.location_id == Location.id)
             .where(StockBalance.qty > 0, Lot.exp_date.is_not(None), Lot.exp_date <= limit).order_by(Lot.exp_date))
        if warehouse_id:
            q = q.where(Location.warehouse_id == warehouse_id)
        rows = [{"exp_date": lot.exp_date.isoformat(), "days": (lot.exp_date - date.today()).days, "sku": p.sku,
                 "name": p.name, "lot_no": lot.lot_no, "warehouse": whs[loc.warehouse_id].name, "location": loc.code,
                 "qty": dec(b.qty)} for b, lot, p, loc in db.execute(q)]
        return {"title": f"{REPORTS[kind]} (ภายใน {days} วัน)", "rows": rows, "summary": {"ล็อต": len(rows)},
                "columns": [_col("exp_date", "วันหมดอายุ"), _col("days", "เหลือ (วัน)", True), _col("sku", "SKU"),
                            _col("name", "สินค้า"), _col("lot_no", "ล็อต"), _col("warehouse", "คลัง"),
                            _col("location", "ตำแหน่ง"), _col("qty", "จำนวน", True)]}
    if kind == "sales":
        agg = defaultdict(lambda: [Decimal(0), Decimal(0)])
        q = (select(IssueLine, Issue).join(Issue, IssueLine.issue_id == Issue.id)
             .where(Issue.type == "SALE", Issue.status == "confirmed", Issue.confirmed_at >= start, Issue.confirmed_at < end))
        if warehouse_id:
            q = q.where(Issue.warehouse_id == warehouse_id)
        for l, _ in db.execute(q):
            agg[l.product_id][0] += Decimal(l.qty)
            agg[l.product_id][1] += Decimal(l.qty) * Decimal(l.unit_price)
        q = (select(SOLine, SalesOrder).join(SalesOrder, SOLine.order_id == SalesOrder.id)
             .where(SalesOrder.status == "shipped", SalesOrder.shipped_at >= start, SalesOrder.shipped_at < end))
        if warehouse_id:
            q = q.where(SalesOrder.warehouse_id == warehouse_id)
        for l, _ in db.execute(q):
            agg[l.product_id][0] += Decimal(l.qty)
            agg[l.product_id][1] += Decimal(l.qty) * Decimal(l.unit_price)
        cogs = defaultdict(Decimal)
        q = (select(StockMovement).join(Location, StockMovement.location_id == Location.id)
             .where(StockMovement.move_type == "SALE", StockMovement.moved_at >= start, StockMovement.moved_at < end,
                    StockMovement.doc_type.in_(["IS", "SO"]), not_cancelled_out()))
        if warehouse_id:
            q = q.where(Location.warehouse_id == warehouse_id)
        for m in db.scalars(q):
            cogs[m.product_id] += -Decimal(m.qty) * Decimal(m.unit_cost)
        prods = {p.id: p for p in db.scalars(select(Product).where(Product.id.in_(list(agg) or [0])))}
        rows = []
        for pid, (qty, rev) in sorted(agg.items(), key=lambda x: -x[1][1]):
            r = {"sku": prods[pid].sku, "name": prods[pid].name, "qty": dec(qty), "revenue": dec(rev.quantize(Decimal("0.01")))}
            if cost:
                r["cogs"] = dec(cogs[pid].quantize(Decimal("0.01")))
                r["margin"] = dec((rev - cogs[pid]).quantize(Decimal("0.01")))
            rows.append(r)
        cols = [_col("sku", "SKU"), _col("name", "สินค้า"), _col("qty", "จำนวนขาย", True), _col("revenue", "ยอดขาย", True)]
        if cost:
            cols += [_col("cogs", "ต้นทุนขาย", True), _col("margin", "กำไรขั้นต้น", True)]
        return {"title": f"{REPORTS[kind]} {period}", "columns": cols, "rows": rows,
                "summary": {"ยอดขายรวม": dec(sum((Decimal(r["revenue"]) for r in rows), Decimal(0)))}}
    if kind == "counts":
        rows = []
        cq = select(StockCount).where(StockCount.status == "posted")
        if warehouse_id:
            cq = cq.where(StockCount.warehouse_id == warehouse_id)
        if date_from or date_to:
            cq = cq.where(StockCount.posted_at >= start, StockCount.posted_at < end)
        for c in db.scalars(cq.order_by(StockCount.id.desc()).limit(200)):
            counted = [l for l in c.lines if l.counted_qty is not None]
            diff = [l for l in counted if Decimal(l.counted_qty) != Decimal(l.expected_qty)]
            val = sum((abs(Decimal(l.counted_qty) - Decimal(l.expected_qty)) * Decimal(l.product.cost_price) for l in diff), Decimal(0))
            r = {"doc_no": c.doc_no, "warehouse": whs[c.warehouse_id].name, "zone": c.zone or "ทั้งคลัง",
                 "posted_at": c.posted_at.strftime("%Y-%m-%d") if c.posted_at else "-", "counted": len(counted),
                 "diff": len(diff), "accuracy": f"{(100 * (len(counted) - len(diff)) / len(counted)):.1f}%" if counted else "-"}
            if cost:
                r["value_diff"] = dec(val.quantize(Decimal("0.01")))
            rows.append(r)
        cols = [_col("doc_no", "เลขที่"), _col("warehouse", "คลัง"), _col("zone", "โซน"), _col("posted_at", "วันที่ปิด"),
                _col("counted", "นับแล้ว", True), _col("diff", "ไม่ตรง", True), _col("accuracy", "ความแม่นยำ", True)]
        if cost:
            cols.append(_col("value_diff", "มูลค่าผลต่าง", True))
        return {"title": REPORTS[kind], "columns": cols, "rows": rows, "summary": {"รอบนับ": len(rows)}}
    err(404, "NOT_FOUND", "ไม่มีรายงานนี้")


def to_xlsx(rep: dict) -> bytes:
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill
    wb = Workbook()
    ws = wb.active
    ws.title = "report"
    ws.append([rep["title"]])
    ws["A1"].font = Font(bold=True, size=14)
    ws.append([f"พิมพ์เมื่อ {datetime.now():%Y-%m-%d %H:%M}"])
    ws.append([])
    ws.append([c["label"] for c in rep["columns"]])
    for cell in ws[4]:
        cell.font, cell.fill = Font(bold=True, color="FFFFFF"), PatternFill("solid", fgColor="1C2541")
    for r in rep["rows"]:
        vals = []
        for c in rep["columns"]:
            v = r.get(c["key"])
            if c["num"] and isinstance(v, str):
                try:
                    v = float(v.rstrip("%")) if not v.endswith("%") else v
                except ValueError:
                    pass
            vals.append(v)
        ws.append(vals)
    ws.append([])
    for k, v in rep.get("summary", {}).items():
        ws.append([k, v])
    for i, c in enumerate(rep["columns"], start=1):
        width = max([len(str(c["label"]))] + [len(str(r.get(c["key"], ""))) for r in rep["rows"][:300]]) + 3
        ws.column_dimensions[ws.cell(row=4, column=i).column_letter].width = min(max(width, 8), 45)
        if c["num"]:
            for row in ws.iter_rows(min_row=5, min_col=i, max_col=i):
                row[0].alignment = Alignment(horizontal="right")
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def to_pdf(rep: dict) -> bytes:
    """PDF with proper Thai: fpdf2 shapes text with HarfBuzz, so vowels and tone marks sit in the right place."""
    from fpdf import FPDF
    from fpdf.fonts import FontFace
    cols = rep["columns"]
    wide = len(cols) > 6
    pdf = FPDF(orientation="L" if wide else "P", unit="mm", format="A4")
    pdf.set_margins(10, 10, 10)
    pdf.set_auto_page_break(True, 12)
    pdf.add_font("Sarabun", "", str(FONT_DIR / "THSarabunNew.ttf"))
    pdf.add_font("Sarabun", "B", str(FONT_DIR / "THSarabunNew-Bold.ttf"))
    pdf.set_text_shaping(use_shaping_engine=True, script="thai", language="tha")
    pdf.set_title(rep["title"])
    pdf.alias_nb_pages()
    pdf.add_page()
    pdf.set_font("Sarabun", "B", 20)
    pdf.cell(0, 9, rep["title"], new_x="LMARGIN", new_y="NEXT")
    pdf.set_font("Sarabun", "", 13)
    summary = "  ·  ".join(f"{k}: {v}" for k, v in rep.get("summary", {}).items())
    pdf.multi_cell(0, 6, f"พิมพ์เมื่อ {datetime.now():%Y-%m-%d %H:%M}" + (f"  ·  {summary}" if summary else ""),
                   new_x="LMARGIN", new_y="NEXT")
    pdf.ln(2)
    rows = [[str(r.get(c["key"], "") if r.get(c["key"]) is not None else "") for c in cols] for r in rep["rows"]]
    # column width follows the longest text in it (header included), capped so one long name cannot take over
    pdf.set_font("Sarabun", "", 12)
    need = []
    for i, c in enumerate(cols):
        texts = [c["label"]] + [r[i] for r in rows[:300]]
        need.append(min(max(pdf.get_string_width(t) for t in texts) + 4, 70))
    room = pdf.epw
    widths = [w * room / sum(need) for w in need]
    head = FontFace(family="Sarabun", emphasis="BOLD", color=(255, 255, 255), fill_color=(28, 37, 65))
    with pdf.table(col_widths=widths, line_height=6.5, headings_style=head, first_row_as_headings=True,
                   text_align=tuple("RIGHT" if c["num"] else "LEFT" for c in cols),
                   cell_fill_color=(244, 245, 249), cell_fill_mode="ROWS", borders_layout="HORIZONTAL_LINES",
                   repeat_headings=1) as table:
        table.row([c["label"] for c in cols])
        for r in rows:
            table.row(r)
    if not rows:
        pdf.ln(3)
        pdf.cell(0, 6, "ไม่มีข้อมูลในช่วงที่เลือก")
    return bytes(pdf.output())


@router.get("/reports")
def list_reports(_: User = Depends(security.need("report.view"))):
    return [{"key": k, "title": v} for k, v in REPORTS.items()]


@router.get("/reports/{kind}")
def report(kind: str, format: str = Query("json", pattern="^(json|xlsx|pdf)$"), warehouse_id: int | None = None,
           date_from: date | None = None, date_to: date | None = None, days: int = Query(30, ge=1, le=365),
           db: Session = Depends(get_db), user: User = Depends(security.need("report.view"))):
    if kind not in REPORTS:
        err(404, "NOT_FOUND", "ไม่มีรายงานนี้")
    rep = build(kind, db, user, warehouse_id, date_from, date_to, days)
    if format == "json":
        return rep
    name = f"{kind}-{date.today():%Y%m%d}.{format}"
    body = to_xlsx(rep) if format == "xlsx" else to_pdf(rep)
    mime = ("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" if format == "xlsx" else "application/pdf")
    return StreamingResponse(io.BytesIO(body), media_type=mime, headers={"Content-Disposition": f'attachment; filename="{name}"'})


@router.get("/kpis")
def kpis(warehouse_id: int | None = None, db: Session = Depends(get_db), user: User = Depends(security.need("report.view"))):
    """Key figures for the last 30 days."""
    today = date.today()
    start = datetime.combine(today - timedelta(days=29), datetime.min.time())
    q = select(StockMovement, Location).join(Location, StockMovement.location_id == Location.id).where(
        StockMovement.moved_at >= start, StockMovement.move_type.in_(["SALE", "ISSUE"]), not_cancelled_out())
    if warehouse_id:
        q = q.where(Location.warehouse_id == warehouse_id)
    out_qty, cogs = defaultdict(Decimal), Decimal(0)
    for m, _ in db.execute(q):
        out_qty[m.product_id] += -Decimal(m.qty)
        cogs += -Decimal(m.qty) * Decimal(m.unit_cost)
    bq = select(StockBalance, Product, Location).join(Product).join(Location)
    if warehouse_id:
        bq = bq.where(Location.warehouse_id == warehouse_id)
    on_hand, value = defaultdict(Decimal), Decimal(0)
    for b, p, _ in db.execute(bq):
        on_hand[p.id] += Decimal(b.qty)
        value += Decimal(b.qty) * Decimal(p.cost_price)
    turnover = (cogs / value * Decimal(365) / Decimal(30)) if value > 0 else Decimal(0)  # yearly rate from 30 days
    covers = []
    prods = {p.id: p for p in db.scalars(select(Product).where(Product.is_active.is_(True)))}
    for pid, p in prods.items():
        daily = out_qty[pid] / Decimal(30)
        days = (on_hand[pid] / daily) if daily > 0 else None
        covers.append({"sku": p.sku, "name": p.name, "on_hand": dec(on_hand[pid]), "daily_out": f"{daily:.2f}",
                       "days_cover": None if days is None else round(float(days), 1)})
    covers.sort(key=lambda x: (x["days_cover"] is None, x["days_cover"] or 0))
    counted = matched = 0
    wh = (lambda col: col == warehouse_id) if warehouse_id else (lambda col: True)
    for c in db.scalars(select(StockCount).where(StockCount.status == "posted", StockCount.posted_at >= start,
                                                 wh(StockCount.warehouse_id))):
        for l in c.lines:
            if l.counted_qty is not None:
                counted += 1
                matched += Decimal(l.counted_qty) == Decimal(l.expected_qty)
    pos = db.scalars(select(PurchaseOrder).where(PurchaseOrder.status == "received", PurchaseOrder.received_at >= start,
                                                 wh(PurchaseOrder.warehouse_id))).all()
    on_time = [po for po in pos if po.expected_date is None or po.received_at.date() <= po.expected_date]
    sos = db.scalars(select(SalesOrder).where(SalesOrder.created_at >= start, SalesOrder.status != "cancelled",
                                              SalesOrder.status != "draft", wh(SalesOrder.warehouse_id))).all()
    shipped = [s for s in sos if s.status == "shipped"]
    late = [s for s in sos if s.status != "shipped" and s.due_date and s.due_date < today]
    return {
        "period_days": 30,
        "turnover": round(float(turnover), 2),
        "inventory_value": dec(value.quantize(Decimal("0.01"))) if "cost.view" in user.permission_codes else None,
        "cogs_30d": dec(cogs.quantize(Decimal("0.01"))) if "cost.view" in user.permission_codes else None,
        "count_accuracy": round(100 * matched / counted, 1) if counted else None,
        "po_on_time": round(100 * len(on_time) / len(pos), 1) if pos else None,
        "orders_total": len(sos), "orders_shipped": len(shipped), "orders_late": len(late),
        "ship_rate": round(100 * len(shipped) / len(sos), 1) if sos else None,
        "days_cover": covers[:10],
        "dead_stock": [c for c in covers if c["days_cover"] is None and Decimal(c["on_hand"]) > 0][:10],
    }
