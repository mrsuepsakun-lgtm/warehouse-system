/* Demo back end, phases 2-4. Same paths and rules as the FastAPI routers ops.py, trade.py, reports.py and admin.py. */
(function () {
  const C = window.DemoCore;
  const S = () => C.st();
  const { fail, nextId, nowIso, localDay, addDays, r2, total, lotOf, locOf, prodOf, docNo, audit, need, checkWh, canWh, transact } = C;
  const num = (x) => Number(x || 0);
  const whName = (id) => (S().warehouses.find((w) => w.id === id) || {}).name || '-';
  const unitName = (p) => (S().units.find((u) => u.id === p.unit_id) || {}).name || '';
  const today = () => localDay();
  const pathId = (m) => +m[1];

  const SUPPLIERS = [['SUP-01', 'บริษัท ปากกาไทย ซัพพลาย จำกัด', '02-111-2233', 3], ['SUP-02', 'หจก. กระดาษดีค้าส่ง', '042-511-222', 5],
    ['SUP-03', 'บริษัท ศิลป์สยาม อาร์ตซัพพลาย จำกัด', '02-333-4455', 7], ['SUP-04', 'หจก. หมึกพิมพ์และอุปกรณ์สำนักงาน', '043-222-333', 4]];
  const CUSTOMERS = [['CUS-01', 'โรงเรียนบ้านหนองแสง', '081-111-1111', 'อ.เมือง จ.นครพนม'], ['CUS-02', 'บริษัท นครพนมการบัญชี จำกัด', '082-222-2222', 'อ.เมือง จ.ขอนแก่น'],
    ['CUS-03', 'ร้านถ่ายเอกสารริมโขง', '083-333-3333', 'อ.ท่าอุเทน จ.นครพนม']];
  const SUP_OF = { 'ปากกาและดินสอ': 0, 'กาวและเทป': 0, 'กระดาษและสมุด': 1, 'แฟ้มและจัดเก็บเอกสาร': 1, 'อุปกรณ์ศิลปะ': 2, 'หมึกและอุปกรณ์พิมพ์': 3, 'อุปกรณ์สำนักงาน': 3 };

  window.DemoExtra = {
    seedPartners() {
      const st = S();
      SUPPLIERS.forEach(([code, name, phone, lead]) => st.suppliers.push({ id: nextId('suppliers'), code, name, phone, email: null, tax_id: null, lead_days: lead, is_active: true }));
      CUSTOMERS.forEach(([code, name, phone, address]) => st.customers.push({ id: nextId('customers'), code, name, phone, address, is_active: true }));
    },
    supplierFor(cat) { const i = SUP_OF[cat]; return i == null ? null : S().suppliers[i].id; },
  };

  function addToBin(product_id, location_id, lot_id, qty, received_at) {
    let b = S().balances.find((x) => x.product_id === product_id && x.location_id === location_id && x.lot_id === lot_id);
    if (!b) { b = { id: nextId('balances'), product_id, location_id, lot_id, qty: 0, received_at: received_at || nowIso() }; S().balances.push(b); }
    b.qty = r2(b.qty + qty);
    return b;
  }

  function moveStock({ product_id, qty, to_location_id, warehouse_id, from_location_id, doc_type, doc_id, user, out_type, in_type, lot_id, held }) {
    qty = num(qty);
    if (!(qty > 0)) fail(409, 'BAD_QTY', 'จำนวนต้องมากกว่า 0');
    const p = prodOf(product_id);
    if (!locOf(to_location_id)) fail(404, 'NOT_FOUND', 'ไม่พบตำแหน่งปลายทาง');
    if (from_location_id && from_location_id === to_location_id) fail(409, 'SAME_LOCATION', 'ตำแหน่งต้นทางและปลายทางต้องไม่ซ้ำกัน');
    const picks = C.plan(product_id, qty, warehouse_id, from_location_id || null, lot_id, held);
    const t = total(p.id);
    for (const k of picks) {
      const src = S().balances.find((x) => x.id === k.balance_id);
      src.qty = r2(src.qty - k.qty);
      S().moves.push({ id: nextId('moves'), product_id: p.id, location_id: k.location_id, lot_id: k.lot_id, qty: -k.qty, unit_cost: p.cost_price,
        move_type: out_type || 'TRANSFER_OUT', doc_type, doc_id, balance_after: r2(t - k.qty), moved_at: nowIso(), user });
      addToBin(p.id, to_location_id, k.lot_id, k.qty, src.received_at);
      S().moves.push({ id: nextId('moves'), product_id: p.id, location_id: to_location_id, lot_id: k.lot_id, qty: k.qty, unit_cost: p.cost_price,
        move_type: in_type || 'TRANSFER_IN', doc_type, doc_id, balance_after: t, moved_at: nowIso(), user });
    }
  }

  function adjust({ product_id, location_id, lot_id, delta, doc_type, doc_id, user }) {
    delta = r2(num(delta));
    if (!delta) return false;
    const p = prodOf(product_id);
    if (delta < 0) {
      const b = S().balances.find((x) => x.product_id === product_id && x.location_id === location_id && x.lot_id === lot_id);
      if (!b || b.qty < -delta) fail(409, 'INSUFFICIENT_STOCK', 'ยอดในตำแหน่งนี้เปลี่ยนไประหว่างนับ กรุณาเปิดรอบนับใหม่');
      b.qty = r2(b.qty + delta);
    } else addToBin(product_id, location_id, lot_id, delta);
    S().moves.push({ id: nextId('moves'), product_id, location_id, lot_id, qty: delta, unit_cost: p.cost_price, move_type: 'ADJUST',
      doc_type, doc_id, balance_after: total(product_id), moved_at: nowIso(), user });
    if (delta < 0) C.lowStock(p);
    return true;
  }

  function lotFor(p, lot_no, exp_date) {
    if (!lot_no) { if (p.track_lot || p.track_expiry) fail(422, 'LOT_REQUIRED', `สินค้า ${p.sku} ต้องระบุเลขล็อต`); return null; }
    let lot = S().lots.find((l) => l.product_id === p.id && l.lot_no === lot_no);
    if (!lot) {
      if (p.track_expiry && !exp_date) fail(422, 'EXPIRY_REQUIRED', `สินค้า ${p.sku} ต้องระบุวันหมดอายุ`);
      lot = { id: nextId('lots'), product_id: p.id, lot_no, mfg_date: null, exp_date: exp_date || null };
      S().lots.push(lot);
    }
    return lot;
  }

  function idem(headers, kind, fn) {
    const k = headers && headers['Idempotency-Key'];
    if (k && S().idem[k]) {
      if (S().idem[k].kind !== kind) fail(409, 'KEY_REUSED', 'รหัสคำขอนี้ถูกใช้กับรายการอื่นไปแล้ว กรุณาลองใหม่');
      return S().idem[k].out;
    }
    const out = fn();
    if (k) S().idem[k] = { kind, out };
    return out;
  }

  // ---------- serializers ----------
  const transferOut = (t) => ({ ...t, from_warehouse: whName(t.from_warehouse_id), to_warehouse: whName(t.to_warehouse_id),
    lines: t.lines.map((l) => { const p = prodOf(l.product_id); return { ...l, sku: p.sku, name: p.name,
      from_location: l.from_location_id ? locOf(l.from_location_id).code : 'อัตโนมัติ (FEFO)', to_location: locOf(l.to_location_id).code }; }) });

  function countOf(m, u) {
    const c = S().counts.find((x) => x.id === pathId(m)) || fail(404, 'NOT_FOUND', 'ไม่พบรอบตรวจนับ');
    checkWh(u, c.warehouse_id);
    return c;
  }

  function countOut(c, u) {
    const show = u.perms.includes('count.manage'), cost = u.perms.includes('cost.view');
    const lines = c.lines.map((l) => {
      const p = prodOf(l.product_id), lot = lotOf(l.lot_id);
      const diff = l.counted_qty == null ? null : r2(l.counted_qty - l.expected_qty);
      return { id: l.id, product_id: p.id, sku: p.sku, name: p.name, unit: unitName(p), location_id: l.location_id, location: locOf(l.location_id).code,
        lot_no: lot ? lot.lot_no : null, exp_date: lot ? lot.exp_date : null, expected_qty: show ? l.expected_qty : null,
        counted_qty: l.counted_qty, diff: show ? diff : null, value_diff: show && cost && diff != null ? (diff * p.cost_price).toFixed(2) : null };
    });
    const counted = c.lines.filter((l) => l.counted_qty != null), match = counted.filter((l) => l.counted_qty === l.expected_qty);
    return { ...c, warehouse: whName(c.warehouse_id), total_lines: c.lines.length, counted_lines: counted.length,
      accuracy: counted.length && show ? Math.round(1000 * match.length / counted.length) / 10 : null, show_expected: show, lines };
  }

  function poOut(po, u) {
    const cost = u.perms.includes('cost.view');
    const sup = S().suppliers.find((s) => s.id === po.supplier_id) || {};
    return { ...po, supplier: sup.name, warehouse: whName(po.warehouse_id),
      total: cost ? po.lines.reduce((a, l) => a + l.qty * l.unit_cost, 0).toFixed(2) : null,
      lines: po.lines.map((l) => { const p = prodOf(l.product_id); return { ...l, sku: p.sku, name: p.name, unit: unitName(p), track_expiry: p.track_expiry,
        track_lot: p.track_lot, unit_cost: cost ? l.unit_cost : null, open_qty: r2(l.qty - l.received_qty) }; }) };
  }

  function soOut(so) {
    const cus = S().customers.find((c) => c.id === so.customer_id) || {};
    return { ...so, customer: cus.name, warehouse: whName(so.warehouse_id), total: so.lines.reduce((a, l) => a + l.qty * l.unit_price, 0).toFixed(2),
      lines: so.lines.map((l) => { const p = prodOf(l.product_id); return { ...l, sku: p.sku, name: p.name, unit: unitName(p) }; }) };
  }

  function waveOut(w) {
    const orders = S().sos.filter((o) => o.wave_id === w.id);
    return { ...w, warehouse: whName(w.warehouse_id), orders: orders.map((o) => ({ id: o.id, doc_no: o.doc_no, status: o.status,
      customer: (S().customers.find((c) => c.id === o.customer_id) || {}).name })), picked: w.tasks.filter((t) => t.picked).length, total: w.tasks.length,
      tasks: w.tasks.map((t) => { const p = prodOf(t.product_id), lot = lotOf(t.lot_id); return { ...t, sku: p.sku, name: p.name, unit: unitName(p),
        location: locOf(t.location_id).code, lot_no: lot ? lot.lot_no : null, exp_date: lot ? lot.exp_date : null }; }) };
  }

  const staging = (wid) => S().locations.find((l) => l.warehouse_id === wid && l.kind === 'staging');
  const freeQty = (pid, wid) => r2(S().balances.filter((b) => b.product_id === pid && locOf(b.location_id).warehouse_id === wid && locOf(b.location_id).kind === 'bin').reduce((a, b) => a + b.qty, 0));

  function partnerRoutes(name, list, kind) {
    return [
      ['GET', new RegExp(`^/${name}$`), (m, b, u) => { need(u, 'stock.view'); return S()[list].slice().sort((a, c) => (a.code < c.code ? -1 : 1)); }],
      ['POST', new RegExp(`^/${name}$`), (m, b, u) => transact(() => {
        need(u, 'partner.edit');
        if (!b.code || !b.name) fail(422, 'INVALID', 'ต้องมีรหัสและชื่อ');
        if (S()[list].find((x) => x.code === b.code)) fail(409, 'DUPLICATE_CODE', `รหัส ${b.code} มีอยู่แล้ว`);
        const row = { id: nextId(list), code: b.code, name: b.name, phone: b.phone || null, is_active: b.is_active !== false,
          ...(kind === 'supplier' ? { email: b.email || null, tax_id: b.tax_id || null, lead_days: +b.lead_days || 7 } : { address: b.address || null }) };
        S()[list].push(row); audit(u.username, 'save', kind, row.id, { code: row.code });
        return row;
      })],
      ['PUT', new RegExp(`^/${name}/(\\d+)$`), (m, b, u) => transact(() => {
        need(u, 'partner.edit');
        const row = S()[list].find((x) => x.id === pathId(m)) || fail(404, 'NOT_FOUND', 'ไม่พบข้อมูล');
        const dup = S()[list].find((x) => x.code === b.code && x.id !== row.id);
        if (dup) fail(409, 'DUPLICATE_CODE', `รหัส ${b.code} มีอยู่แล้ว`);
        Object.assign(row, b); audit(u.username, 'save', kind, row.id, { code: row.code });
        return row;
      })],
    ];
  }

  // ---------- reports ----------
  const TYPES = C.MOVE_LABEL;
  const REPORTS = { stock: 'ยอดคงเหลือตามคลัง', valuation: 'มูลค่าสต็อกตามหมวด', movements: 'ความเคลื่อนไหวสินค้า', reorder: 'สินค้าที่ควรสั่งซื้อ',
    expiry: 'ล็อตใกล้หมดอายุ', sales: 'ยอดขายตามสินค้า', counts: 'ผลการตรวจนับ', returns: 'คืนของและตัดของเสีย' };
  const REASONS = { EXPIRED: 'หมดอายุ', DAMAGED: 'เสียหาย', LOST: 'สูญหาย', OTHER: 'อื่น ๆ' };
  const col = (key, label, n) => ({ key, label, num: !!n });

  function report(kind, u, q) {
    const cost = u.perms.includes('cost.view');
    const wid = +q.get('warehouse_id') || null;
    const to = q.get('date_to') || today(), from = q.get('date_from') || addDays(-29), days = +q.get('days') || 30;
    const inWh = (locId) => !wid || locOf(locId).warehouse_id === wid;
    const catName = (p) => (S().cats.find((c) => c.id === p.category_id) || {}).name || '-';
    if (kind === 'stock') {
      const agg = {};
      S().balances.filter((b) => b.qty !== 0 && inWh(b.location_id)).forEach((b) => { const k = `${b.product_id}|${locOf(b.location_id).warehouse_id}`; agg[k] = r2((agg[k] || 0) + b.qty); });
      const rows = Object.entries(agg).map(([k, qty]) => { const [pid, w] = k.split('|').map(Number); const p = prodOf(pid);
        const r = { sku: p.sku, name: p.name, category: catName(p), warehouse: whName(w), qty, unit: unitName(p) };
        if (cost) { r.cost = p.cost_price.toFixed(2); r.value = (qty * p.cost_price).toFixed(2); } return r; }).sort((a, b) => (a.sku + a.warehouse < b.sku + b.warehouse ? -1 : 1));
      const cols = [col('sku', 'SKU'), col('name', 'สินค้า'), col('category', 'หมวด'), col('warehouse', 'คลัง'), col('qty', 'คงเหลือ', 1), col('unit', 'หน่วย')];
      if (cost) cols.push(col('cost', 'ทุนเฉลี่ย', 1), col('value', 'มูลค่า', 1));
      const summary = { 'รายการ': rows.length }; if (cost) summary['มูลค่ารวม'] = rows.reduce((a, r) => a + +r.value, 0).toFixed(2);
      return { title: REPORTS.stock, columns: cols, rows, summary };
    }
    if (kind === 'valuation') {
      if (!cost) fail(403, 'FORBIDDEN', 'รายงานนี้ต้องมีสิทธิ์ดูราคาทุน');
      const agg = {};
      S().balances.filter((b) => inWh(b.location_id)).forEach((b) => { const p = prodOf(b.product_id), c = catName(p);
        const a = agg[c] || (agg[c] = { qty: 0, value: 0, prods: new Set() }); a.qty += b.qty; a.value += b.qty * p.cost_price; a.prods.add(p.id); });
      const tot = Object.values(agg).reduce((a, v) => a + v.value, 0) || 1;
      const rows = Object.entries(agg).sort((a, b) => b[1].value - a[1].value).map(([c, v]) => ({ category: c, products: v.prods.size, qty: r2(v.qty), value: v.value.toFixed(2), share: (100 * v.value / tot).toFixed(1) + '%' }));
      return { title: REPORTS.valuation, rows, summary: { 'มูลค่ารวม': tot.toFixed(2) },
        columns: [col('category', 'หมวด'), col('products', 'จำนวนสินค้า', 1), col('qty', 'จำนวนชิ้น', 1), col('value', 'มูลค่า', 1), col('share', 'สัดส่วน', 1)] };
    }
    if (kind === 'returns') {
      const dead = (m) => (m.doc_type === 'GR' ? (S().receipts.find((g) => g.id === m.doc_id) || {}).status === 'cancelled' : !C.liveOut(m));
      let lost = 0;
      const rows = S().moves.filter((m) => ['RETURN_IN', 'RETURN', 'WRITEOFF'].includes(m.move_type) && m.moved_at.slice(0, 10) >= from && m.moved_at.slice(0, 10) <= to && inWh(m.location_id) && !dead(m))
        .slice(-2000).reverse().map((m) => { const p = prodOf(m.product_id), l = locOf(m.location_id);
          const d = m.doc_type === 'GR' ? S().receipts.find((g) => g.id === m.doc_id) : S().issues.find((x) => x.id === m.doc_id);
          const r = { at: m.moved_at.slice(0, 16).replace('T', ' '), type: TYPES[m.move_type] || m.move_type, doc_no: d ? d.doc_no : '',
            who: (d && (m.doc_type === 'GR' ? d.supplier_name : d.customer_name)) || '', reason: m.move_type === 'WRITEOFF' && d ? REASONS[d.reason] || '' : '',
            sku: p.sku, name: p.name, warehouse: whName(l.warehouse_id), qty: m.qty };
          if (cost) { const v = m.qty * m.unit_cost; r.value = v.toFixed(2); if (m.move_type === 'WRITEOFF') lost -= v; } return r; });
      const cols = [col('at', 'เวลา'), col('type', 'ประเภท'), col('doc_no', 'เลขที่'), col('who', 'ลูกค้า/ผู้ขาย'), col('reason', 'เหตุผล'), col('sku', 'SKU'), col('name', 'สินค้า'), col('warehouse', 'คลัง'), col('qty', 'จำนวน', 1)];
      const summary = { 'รายการ': rows.length };
      if (cost) { cols.push(col('value', 'มูลค่าทุน', 1)); summary['มูลค่าของเสียที่ตัดทิ้ง'] = lost.toFixed(2); }
      return { title: `${REPORTS.returns} ${from} ถึง ${to}`, columns: cols, rows, summary };
    }
    if (kind === 'movements') {
      const rows = S().moves.filter((m) => m.moved_at.slice(0, 10) >= from && m.moved_at.slice(0, 10) <= to && inWh(m.location_id)).slice(-2000).reverse()
        .map((m) => { const p = prodOf(m.product_id), l = locOf(m.location_id); return { at: m.moved_at.slice(0, 16).replace('T', ' '), type: TYPES[m.move_type] || m.move_type,
          sku: p.sku, name: p.name, warehouse: whName(l.warehouse_id), location: l.code, qty: m.qty, balance: m.balance_after }; });
      return { title: `${REPORTS.movements} ${from} ถึง ${to}`, rows, summary: { 'รายการ': rows.length },
        columns: [col('at', 'เวลา'), col('type', 'ประเภท'), col('sku', 'SKU'), col('name', 'สินค้า'), col('warehouse', 'คลัง'), col('location', 'ตำแหน่ง'), col('qty', 'จำนวน', 1), col('balance', 'คงเหลือรวม', 1)] };
    }
    if (kind === 'reorder') {
      // with a warehouse chosen, the reorder point is checked against that warehouse's stock only
      const have = (pid) => r2(S().balances.filter((b) => b.product_id === pid && inWh(b.location_id)).reduce((a, b) => a + b.qty, 0));
      const rows = S().products.filter((p) => p.is_active && p.reorder_point > 0 && have(p.id) <= p.reorder_point).sort((a, b) => (a.sku < b.sku ? -1 : 1))
        .map((p) => ({ sku: p.sku, name: p.name, on_hand: have(p.id), reorder_point: p.reorder_point, suggest: p.reorder_qty || p.reorder_point * 2, unit: unitName(p) }));
      return { title: REPORTS.reorder, rows, summary: { 'รายการ': rows.length },
        columns: [col('sku', 'SKU'), col('name', 'สินค้า'), col('on_hand', 'คงเหลือ', 1), col('reorder_point', 'จุดสั่งซื้อ', 1), col('suggest', 'ควรสั่ง', 1), col('unit', 'หน่วย')] };
    }
    if (kind === 'expiry') {
      const limit = addDays(days);
      const rows = S().balances.filter((b) => b.qty > 0 && b.lot_id && lotOf(b.lot_id).exp_date && lotOf(b.lot_id).exp_date <= limit && inWh(b.location_id))
        .map((b) => { const lot = lotOf(b.lot_id), p = prodOf(b.product_id), l = locOf(b.location_id);
          return { exp_date: lot.exp_date, days: Math.round((new Date(lot.exp_date) - new Date(today())) / 864e5), sku: p.sku, name: p.name, lot_no: lot.lot_no, warehouse: whName(l.warehouse_id), location: l.code, qty: b.qty }; })
        .sort((a, b) => (a.exp_date < b.exp_date ? -1 : 1));
      return { title: `${REPORTS.expiry} (ภายใน ${days} วัน)`, rows, summary: { 'ล็อต': rows.length },
        columns: [col('exp_date', 'วันหมดอายุ'), col('days', 'เหลือ (วัน)', 1), col('sku', 'SKU'), col('name', 'สินค้า'), col('lot_no', 'ล็อต'), col('warehouse', 'คลัง'), col('location', 'ตำแหน่ง'), col('qty', 'จำนวน', 1)] };
    }
    if (kind === 'sales') {
      const agg = {}; const add = (pid, q, price) => { const a = agg[pid] || (agg[pid] = [0, 0]); a[0] += q; a[1] += q * price; };
      const inRange = (d) => d && d.slice(0, 10) >= from && d.slice(0, 10) <= to;
      S().issues.filter((d) => d.type === 'SALE' && d.status === 'confirmed' && inRange(d.confirmed_at) && (!wid || d.warehouse_id === wid)).forEach((d) => d.lines.forEach((l) => add(l.product_id, l.qty, l.unit_price)));
      S().sos.filter((o) => o.status === 'shipped' && inRange(o.shipped_at) && (!wid || o.warehouse_id === wid)).forEach((o) => o.lines.forEach((l) => add(l.product_id, l.qty, l.unit_price)));
      const cogs = {}; S().moves.filter((m) => m.move_type === 'SALE' && ['IS', 'SO'].includes(m.doc_type) && inRange(m.moved_at) && C.liveOut(m) && (!wid || locOf(m.location_id).warehouse_id === wid)).forEach((m) => { cogs[m.product_id] = (cogs[m.product_id] || 0) - m.qty * m.unit_cost; });
      const rows = Object.entries(agg).sort((a, b) => b[1][1] - a[1][1]).map(([pid, [q, rev]]) => { const p = prodOf(+pid);
        const r = { sku: p.sku, name: p.name, qty: r2(q), revenue: rev.toFixed(2) }; if (cost) { r.cogs = (cogs[pid] || 0).toFixed(2); r.margin = (rev - (cogs[pid] || 0)).toFixed(2); } return r; });
      const cols = [col('sku', 'SKU'), col('name', 'สินค้า'), col('qty', 'จำนวนขาย', 1), col('revenue', 'ยอดขาย', 1)];
      if (cost) cols.push(col('cogs', 'ต้นทุนขาย', 1), col('margin', 'กำไรขั้นต้น', 1));
      return { title: `${REPORTS.sales} ${from} ถึง ${to}`, columns: cols, rows, summary: { 'ยอดขายรวม': rows.reduce((a, r) => a + +r.revenue, 0).toFixed(2) } };
    }
    if (kind === 'counts') {
      const rows = S().counts.filter((c) => c.status === 'posted' && (!wid || c.warehouse_id === wid) && (!q.get('date_from') && !q.get('date_to') || ((c.posted_at || '').slice(0, 10) >= from && (c.posted_at || '').slice(0, 10) <= to))).reverse().map((c) => {
        const counted = c.lines.filter((l) => l.counted_qty != null), diff = counted.filter((l) => l.counted_qty !== l.expected_qty);
        const r = { doc_no: c.doc_no, warehouse: whName(c.warehouse_id), zone: c.zone || 'ทั้งคลัง', posted_at: (c.posted_at || '').slice(0, 10), counted: counted.length,
          diff: diff.length, accuracy: counted.length ? (100 * (counted.length - diff.length) / counted.length).toFixed(1) + '%' : '-' };
        if (cost) r.value_diff = diff.reduce((a, l) => a + Math.abs(l.counted_qty - l.expected_qty) * prodOf(l.product_id).cost_price, 0).toFixed(2);
        return r;
      });
      const cols = [col('doc_no', 'เลขที่'), col('warehouse', 'คลัง'), col('zone', 'โซน'), col('posted_at', 'วันที่ปิด'), col('counted', 'นับแล้ว', 1), col('diff', 'ไม่ตรง', 1), col('accuracy', 'ความแม่นยำ', 1)];
      if (cost) cols.push(col('value_diff', 'มูลค่าผลต่าง', 1));
      return { title: REPORTS.counts, columns: cols, rows, summary: { 'รอบนับ': rows.length } };
    }
    fail(404, 'NOT_FOUND', 'ไม่มีรายงานนี้');
  }

  function kpis(u, q) {
    const wid = +q.get('warehouse_id') || null, start = addDays(-29);
    const inWh = (locId) => !wid || locOf(locId).warehouse_id === wid;
    const out = {}; let cogs = 0;
    S().moves.filter((m) => m.moved_at.slice(0, 10) >= start && ['SALE', 'ISSUE'].includes(m.move_type) && inWh(m.location_id) && C.liveOut(m))
      .forEach((m) => { out[m.product_id] = (out[m.product_id] || 0) - m.qty; cogs += -m.qty * m.unit_cost; });
    const onHand = {}; let value = 0;
    S().balances.filter((b) => inWh(b.location_id)).forEach((b) => { onHand[b.product_id] = (onHand[b.product_id] || 0) + b.qty; value += b.qty * prodOf(b.product_id).cost_price; });
    const covers = S().products.filter((p) => p.is_active).map((p) => { const daily = (out[p.id] || 0) / 30;
      return { sku: p.sku, name: p.name, on_hand: r2(onHand[p.id] || 0), daily_out: daily.toFixed(2), days_cover: daily > 0 ? Math.round(10 * (onHand[p.id] || 0) / daily) / 10 : null }; })
      .sort((a, b) => (a.days_cover == null) - (b.days_cover == null) || (a.days_cover || 0) - (b.days_cover || 0));
    let counted = 0, matched = 0;
    S().counts.filter((c) => c.status === 'posted' && (c.posted_at || '').slice(0, 10) >= start).forEach((c) => c.lines.forEach((l) => { if (l.counted_qty != null) { counted++; if (l.counted_qty === l.expected_qty) matched++; } }));
    const pos = S().pos.filter((p) => p.status === 'received' && (p.received_at || '').slice(0, 10) >= start);
    const onTime = pos.filter((p) => !p.expected_date || p.received_at.slice(0, 10) <= p.expected_date);
    const sos = S().sos.filter((o) => o.created_at.slice(0, 10) >= start && !['cancelled', 'draft'].includes(o.status));
    const shipped = sos.filter((o) => o.status === 'shipped'), late = sos.filter((o) => o.status !== 'shipped' && o.due_date && o.due_date < today());
    const cost = u.perms.includes('cost.view');
    return { period_days: 30, turnover: value > 0 ? Math.round(100 * cogs / value * 365 / 30) / 100 : 0, inventory_value: cost ? value.toFixed(2) : null,
      cogs_30d: cost ? cogs.toFixed(2) : null, count_accuracy: counted ? Math.round(1000 * matched / counted) / 10 : null,
      po_on_time: pos.length ? Math.round(1000 * onTime.length / pos.length) / 10 : null, orders_total: sos.length, orders_shipped: shipped.length,
      orders_late: late.length, ship_rate: sos.length ? Math.round(1000 * shipped.length / sos.length) / 10 : null,
      days_cover: covers.slice(0, 10), dead_stock: covers.filter((c) => c.days_cover == null && c.on_hand > 0).slice(0, 10) };
  }

  // ---------- import ----------
  const IMPORT_COLS = ['sku', 'name', 'category', 'unit', 'sale_price', 'reorder_point', 'reorder_qty', 'track_expiry', 'barcode', 'supplier_code'];
  const IMPORT_LABELS = ['รหัส SKU*', 'ชื่อสินค้า*', 'หมวด', 'หน่วย (รหัส)*', 'ราคาขาย', 'จุดสั่งซื้อ', 'จำนวนสั่งต่อครั้ง', 'มีวันหมดอายุ (ใช่/ไม่)', 'บาร์โค้ด', 'รหัสผู้ขาย'];
  const ALIAS = Object.fromEntries([...IMPORT_LABELS.map((l, i) => [l, IMPORT_COLS[i]]), ...IMPORT_COLS.map((c) => [c, c])]);

  function checkRows(raw) {
    const seenSku = new Set(), seenBc = new Set();
    return raw.slice(0, 5000).map((r, i) => {
      const row = {}; Object.entries(r).forEach(([k, v]) => { row[ALIAS[String(k).trim()] || String(k).trim()] = v == null ? '' : String(v).trim(); });
      const e = [], name = row.name || '';
      const old = S().products.find((p) => p.sku.toUpperCase() === (row.sku || '').toUpperCase());
      const sku = old ? old.sku : row.sku || '';   // SKU is matched without caring about upper/lower case
      [['sku', 'SKU', 50], ['name', 'ชื่อสินค้า', 200], ['category', 'หมวด', 100], ['barcode', 'บาร์โค้ด', 64]]
        .forEach(([k, label, most]) => { if ((row[k] || '').length > most) e.push(`${label} ยาวเกิน ${most} ตัวอักษร`); });
      if (!sku) e.push('ไม่มี SKU'); if (!name) e.push('ไม่มีชื่อสินค้า');
      if (sku && !old && !/^[A-Za-z0-9][A-Za-z0-9._\/-]{0,49}$/.test(sku)) e.push('SKU ใช้ได้เฉพาะ A-Z 0-9 และ - _ . / (ไม่มีภาษาไทยหรือช่องว่าง)');
      if (seenSku.has(sku.toUpperCase())) e.push('SKU ซ้ำในไฟล์'); seenSku.add(sku.toUpperCase());
      const unit = S().units.find((u) => u.code === (row.unit || '').toUpperCase());
      if (!unit) e.push(`ไม่รู้จักหน่วย '${row.unit || ''}' (ใช้ ${S().units.map((u) => u.code).join(', ')})`);
      const bc = row.barcode || '', existing = old;
      if (bc) { if (seenBc.has(bc)) e.push('บาร์โค้ดซ้ำในไฟล์'); seenBc.add(bc);
        const other = S().products.find((p) => p.barcodes.includes(bc)); if (other && (!existing || other.id !== existing.id)) e.push('บาร์โค้ดนี้เป็นของสินค้าอื่นแล้ว'); }
      const sup = (row.supplier_code || '').toUpperCase(); if (sup && !S().suppliers.find((s) => s.code.toUpperCase() === sup)) e.push(`ไม่พบผู้ขาย ${row.supplier_code}`);
      const n = (v, label) => { if (v === '' || v == null) return 0; const x = Number(String(v).replace(/,/g, '')); if (!(x >= 0 && Number.isFinite(x) && x <= 99999999999)) { e.push(`${label} ต้องเป็นตัวเลขไม่ติดลบ`); return 0; } return x; };
      const vals = { sale_price: n(row.sale_price, 'ราคาขาย'), reorder_point: n(row.reorder_point, 'จุดสั่งซื้อ'), reorder_qty: n(row.reorder_qty, 'จำนวนสั่ง') };
      return { row: i + 2, sku, name, category: row.category || '', unit: unit ? unit.code : row.unit || '', ...vals,
        track_expiry: ['ใช่', 'y', 'yes', 'true', '1', 'มี'].includes((row.track_expiry || '').toLowerCase()), barcode: bc, supplier_code: sup,
        action: existing ? 'แก้ไข' : 'เพิ่มใหม่', errors: e };
    });
  }

  function applyRows(rows, u) {
    let added = 0, updated = 0;
    rows.forEach((r) => {
      let cat = null;
      if (r.category) { cat = S().cats.find((c) => c.name === r.category); if (!cat) { cat = { id: nextId('cats'), name: r.category }; S().cats.push(cat); } }
      let p = S().products.find((x) => x.sku === r.sku);
      if (!p) { p = { id: nextId('products'), sku: r.sku, cost_price: 0, is_active: true, barcodes: [] }; S().products.push(p); added++; } else updated++;
      Object.assign(p, { name: r.name, unit_id: S().units.find((x) => x.code === r.unit).id, category_id: cat ? cat.id : null, sale_price: r.sale_price,
        reorder_point: r.reorder_point, reorder_qty: r.reorder_qty, track_expiry: r.track_expiry, track_lot: r.track_expiry });
      if (r.supplier_code) p.supplier_id = S().suppliers.find((s) => s.code.toUpperCase() === r.supplier_code).id;
      if (r.barcode && !p.barcodes.includes(r.barcode)) p.barcodes.push(r.barcode);
    });
    audit(u.username, 'import', 'product', null, { added, updated });
    return { added, updated };
  }

  const roleOut = (r) => ({ id: r.id, code: r.code, name: r.name, permissions: r.permissions.slice().sort(), users: S().users.filter((u) => u.role === r.code).length });
  const userOut = (x) => { const r = S().roles.find((y) => y.code === x.role) || {}; return { id: x.id, username: x.username, full_name: x.full_name, role_id: r.id, role: r.name, is_active: x.is_active !== false, warehouse_ids: x.warehouse_ids || [], created_at: x.created_at }; };

  // ---------- product photos (kept in this browser only, apart from the main demo data) ----------
  const IMG_KEY = 'wh-demo-v4-img';
  let imgs = null;
  const photos = () => { if (!imgs) { try { imgs = JSON.parse(localStorage.getItem(IMG_KEY) || '{}'); } catch (e) { imgs = {}; } } return imgs; };
  function savePhotos() {
    try { localStorage.setItem(IMG_KEY, JSON.stringify(photos())); }
    catch (e) { fail(413, 'STORAGE_FULL', 'พื้นที่เก็บรูปในเบราว์เซอร์นี้เต็มแล้ว ลบรูปสินค้าบางรูปก่อน (เดโมเก็บรูปในเครื่อง ระบบจริงเก็บในฐานข้อมูล)'); }
  }
  const isJpeg = (s, most) => typeof s === 'string' && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(s) && s.length <= most;

  // ---------- assistant (demo: answers are made in this browser from the demo data; no AI key in a browser) ----------
  const has = (q, words) => words.some((w) => q.includes(w));
  function askDays(q, d) {
    if (has(q, ['วันนี้', 'today'])) return 1;
    let m = q.match(/(\d{1,3})\s*(วัน|day)/); if (m) return Math.max(1, Math.min(+m[1], 365));
    m = q.match(/(\d{1,2})\s*(สัปดาห์|อาทิตย์|week)/); if (m) return Math.min(+m[1] * 7, 365);
    m = q.match(/(\d{1,2})\s*(เดือน|month)/); if (m) return Math.min(+m[1] * 30, 365);
    if (has(q, ['สัปดาห์', 'อาทิตย์', 'week'])) return 7;
    if (has(q, ['เดือน', 'month'])) return 30;
    return d;
  }
  const fmt = (x) => { const v = r2(x); return Number.isInteger(v) ? v.toLocaleString('en-US') : v.toLocaleString('en-US', { maximumFractionDigits: 2 }); };
  const TOPICS = {
    low: ['ใกล้หมด', 'จะหมด', 'ต่ำกว่าจุดสั่ง', 'ควรสั่ง', 'ต้องสั่ง', 'เติมของ', 'reorder', 'low stock'],
    expiry: ['หมดอายุ', 'expire', 'expiry', 'ล็อตเก่า'],
    sales: ['ยอดขาย', 'ขายดี', 'ขายได้', 'ขายไป', 'รายได้', 'sales', 'revenue'],
    orders: ['ใบสั่งขาย', 'ออเดอร์', 'ค้างส่ง', 'ยังไม่ส่ง', 'รอส่ง', 'order'],
    pos: ['ใบสั่งซื้อ', 'po ', 'ค้างรับ', 'รอของเข้า', 'purchase'],
    overview: ['สรุป', 'ภาพรวม', 'วันนี้', 'dashboard', 'summary', 'overview'],
    howto: ['วิธี', 'ทำยังไง', 'ทำอย่างไร', 'ยังไง', 'อย่างไร', 'ขั้นตอน', 'คืออะไร', 'ใช้งาน', 'how to', 'how do'],
    stock: ['คงเหลือ', 'เหลือ', 'มีกี่', 'มีเท่าไร', 'มีเท่าไหร่', 'สต็อก', 'stock', 'อยู่ที่ไหน', 'อยู่ตรงไหน'],
  };
  function matchProducts(question) {
    const ql = question.toLowerCase();
    return S().products.filter((p) => p.is_active).map((p) => {
      const name = p.name.toLowerCase(), core = name.split(/[\s(]/)[0];
      const score = ql.includes(p.sku.toLowerCase()) ? 100 : ql.includes(name) ? 90 : p.barcodes.some((b) => question.includes(b)) ? 95 : core.length >= 3 && ql.includes(core) ? 50 + core.length : 0;
      return [score, p];
    }).filter(([sc]) => sc > 0).sort((a, b) => b[0] - a[0]).slice(0, 5).map(([, p]) => p);
  }
  const grams = (t) => { const x = String(t).toLowerCase().replace(/\s+/g, ''); const g = new Set(); for (let i = 0; i + 3 <= x.length; i++) g.add(x.slice(i, i + 3)); return g; };
  function assistantAnswer(u, question) {
    const q = ' ' + question.trim().toLowerCase() + ' ';
    const ok = (wid) => C.canWh(u, wid), cost = u.perms.includes('cost.view');
    if (question.length > 400 && has(q, ['สรุป', 'summar', 'ย่อ'])) {
      return { reply: 'การสรุปข้อความที่วางมาต้องใช้ AI ซึ่งเปิดได้บนเซิร์ฟเวอร์จริง (ตั้งค่า > ผู้ช่วย AI) เดโมในเบราว์เซอร์ใส่คีย์ AI ไม่ได้เพราะคีย์จะเปิดเผยต่อทุกคน', topics: ['text'], links: [] };
    }
    const want = new Set(Object.keys(TOPICS).filter((t) => has(q, TOPICS[t])));
    if (want.has('expiry') && !has(q.replace(/ใกล้หมดอายุ|หมดอายุ/g, ''), TOPICS.low)) want.delete('low');  // near expiry is not low stock
    const prods = matchProducts(question);
    if (prods.length && ![...want].some((t) => !['stock', 'overview', 'howto'].includes(t))) want.add('stock');
    if (want.has('stock') && !prods.length) { want.delete('stock'); if (!want.has('howto')) want.add('overview'); }
    if (!want.size) { want.add('overview'); want.add('howto'); }
    const out = [], links = [], topics = [];
    const sec = (topic, title, lines, link) => { topics.push(topic); out.push(title, ...(lines.length ? lines.slice(0, 15) : ['- ไม่มีรายการตอนนี้']), ...(lines.length > 15 ? [`- …และอีก ${lines.length - 15} รายการ`] : []), ''); if (link) links.push(link); };
    if (want.has('stock')) {
      sec('stock', 'ยอดคงเหลือของสินค้าที่ถาม (ตอนนี้)', prods.map((p) => {
        const per = {}; S().balances.filter((b) => b.product_id === p.id && b.qty !== 0 && ok(locOf(b.location_id).warehouse_id)).forEach((b) => { const w = locOf(b.location_id).warehouse_id; per[w] = (per[w] || 0) + b.qty; });
        const tot = Object.values(per).reduce((a, x) => a + x, 0);
        const parts = Object.entries(per).map(([w, x]) => `${whName(+w)} ${fmt(x)}`).join(', ') || 'ไม่มีของ';
        return `- ${p.name} (${p.sku}): รวม ${fmt(tot)} ${unitName(p)} [${parts}] · ราคาขาย ${fmt(p.sale_price)} บาท${cost ? ` · ทุนเฉลี่ย ${fmt(p.cost_price)} บาท` : ''} · จุดสั่งซื้อ ${fmt(p.reorder_point)}${p.reorder_point > 0 && tot <= p.reorder_point ? ' · ต่ำกว่าจุดสั่งซื้อ' : ''}`;
      }), { label: 'เปิดหน้าสินค้า', route: 'products' });
    }
    if (want.has('low')) {
      const lines = S().products.filter((p) => p.is_active && p.reorder_point > 0 && total(p.id) <= p.reorder_point)
        .map((p) => `- ${p.name} (${p.sku}): เหลือ ${fmt(total(p.id))} ${unitName(p)} จุดสั่งซื้อ ${fmt(p.reorder_point)} ควรสั่ง ${fmt(p.reorder_qty || p.reorder_point * 2)}`);
      sec('low', `สินค้าที่ถึงจุดสั่งซื้อ (${lines.length} รายการ)`, lines, { label: 'เปิดของใกล้หมด', route: 'stock-low' });
    }
    if (want.has('expiry')) {
      const days = /\d/.test(q) ? askDays(q, 30) : 30, limit = addDays(days), now = today();
      const lines = S().balances.filter((b) => b.qty > 0 && b.lot_id && lotOf(b.lot_id).exp_date && lotOf(b.lot_id).exp_date <= limit && ok(locOf(b.location_id).warehouse_id))
        .sort((a, b) => (lotOf(a.lot_id).exp_date < lotOf(b.lot_id).exp_date ? -1 : 1)).map((b) => {
          const lot = lotOf(b.lot_id), p = prodOf(b.product_id), left = Math.round((new Date(lot.exp_date) - new Date(now)) / 864e5);
          return `- ${p.name} ล็อต ${lot.lot_no} หมดอายุ ${lot.exp_date} (${left < 0 ? 'หมดอายุแล้ว' : 'อีก ' + left + ' วัน'}) · ${fmt(b.qty)} ${unitName(p)} ที่ ${locOf(b.location_id).code}`;
        });
      sec('expiry', `ล็อตที่หมดอายุภายใน ${days} วัน (${lines.length} ล็อต)`, lines, { label: 'เปิดรายงาน', route: 'reports' });
    }
    if (want.has('sales')) {
      const days = askDays(q, 30), from = addDays(-(days - 1)), qty = {}, rev = {};
      const add = (pid, n, price) => { qty[pid] = (qty[pid] || 0) + n; rev[pid] = (rev[pid] || 0) + n * price; };
      S().issues.filter((d) => d.type === 'SALE' && d.status === 'confirmed' && (d.confirmed_at || '').slice(0, 10) >= from && ok(d.warehouse_id)).forEach((d) => d.lines.forEach((l) => add(l.product_id, l.qty, l.unit_price)));
      S().sos.filter((o) => o.status === 'shipped' && (o.shipped_at || '').slice(0, 10) >= from && ok(o.warehouse_id)).forEach((o) => o.lines.forEach((l) => add(l.product_id, l.qty, l.unit_price)));
      const sum = Object.values(rev).reduce((a, x) => a + x, 0);
      sec('sales', 'ยอดขาย (ขายหน้าร้านที่ยืนยัน + ใบสั่งขายที่ส่งแล้ว)', [`ช่วง ${days} วันล่าสุด (${from} ถึง ${today()})`, `ยอดขายรวม ${fmt(sum)} บาท จาก ${Object.keys(qty).length} สินค้า`,
        ...Object.keys(rev).sort((a, b) => rev[b] - rev[a]).slice(0, 10).map((k) => `- ${prodOf(+k).name}: ขาย ${fmt(qty[k])} ${unitName(prodOf(+k))} เป็นเงิน ${fmt(rev[k])} บาท`)], { label: 'เปิดรายงานยอดขาย', route: 'reports' });
    }
    if (want.has('orders')) {
      const names = { draft: 'ร่าง', confirmed: 'รอหยิบ', picking: 'กำลังหยิบ', picked: 'หยิบแล้ว รอแพ็ก', packed: 'แพ็กแล้ว รอส่ง' };
      const lines = S().sos.filter((o) => names[o.status] && ok(o.warehouse_id)).map((o) => `- ${o.doc_no} ${(S().customers.find((c) => c.id === o.customer_id) || {}).name || ''}: ${names[o.status]}${o.due_date ? ' · ส่งภายใน ' + o.due_date : ''}${o.due_date && o.due_date < today() ? ' · เลยกำหนดแล้ว' : ''}`);
      sec('orders', `ใบสั่งขายที่ยังไม่ส่ง (${lines.length} ใบ)`, lines, { label: 'เปิดใบสั่งขาย', route: 'orders' });
    }
    if (want.has('pos')) {
      const names = { draft: 'รออนุมัติ', approved: 'อนุมัติแล้ว รอของ', partial: 'รับมาบางส่วน' };
      const lines = S().pos.filter((po) => names[po.status] && ok(po.warehouse_id)).map((po) => `- ${po.doc_no} ${(S().suppliers.find((x) => x.id === po.supplier_id) || {}).name || ''}: ${names[po.status]} ค้างรับ ${fmt(po.lines.reduce((a, l) => a + l.qty - l.received_qty, 0))} หน่วย${po.expected_date ? ' · นัดส่ง ' + po.expected_date : ''}`);
      sec('pos', `ใบสั่งซื้อที่ยังไม่ปิด (${lines.length} ใบ)`, lines, { label: 'เปิดใบสั่งซื้อ', route: 'pos' });
    }
    if (want.has('overview')) {
      const label = { RECEIPT: 'รับเข้า', SALE: 'ขาย', ISSUE: 'เบิก', TRANSFER_IN: 'โอนเข้า', TRANSFER_OUT: 'โอนออก', ADJUST: 'ปรับยอด', REVERSAL: 'ยกเลิก', PICK_IN: 'หยิบเข้าจุดแพ็ก', PICK_OUT: 'หยิบออกจากชั้น' };
      const by = {}; S().moves.filter((m) => (m.moved_at || '').slice(0, 10) === today()).forEach((m) => { const b = by[m.move_type] || (by[m.move_type] = [0, 0]); b[0]++; b[1] += Math.abs(m.qty); });
      const lines = [`วันที่ ${today()} · สินค้าที่ใช้งาน ${S().products.filter((p) => p.is_active).length} รายการ`];
      if (cost) lines.push(`มูลค่าสต็อกตามทุนเฉลี่ย ${fmt(S().balances.filter((b) => ok(locOf(b.location_id).warehouse_id)).reduce((a, b) => a + b.qty * prodOf(b.product_id).cost_price, 0))} บาท`);
      const mv = Object.entries(by).map(([t, [n, x]]) => `- วันนี้${label[t] || t} ${n} รายการ รวม ${fmt(x)} หน่วย`);
      lines.push(...(mv.length ? mv : ['- วันนี้ยังไม่มีการเคลื่อนไหวสต็อก']));
      sec('overview', 'ภาพรวมวันนี้', lines, { label: 'เปิดแดชบอร์ด', route: 'home' });
    }
    if (want.has('howto')) {
      const qg = grams(question);
      const best = (window.WH_HELP || []).map(([t, items]) => { const body = items.join(' '); const sc = [...qg].filter((g) => grams(t).has(g)).length * 3 + [...qg].filter((g) => grams(body).has(g)).length; return [sc, t, items]; })
        .sort((a, b) => b[0] - a[0]).filter((x) => x[0] >= 4).slice(0, 2);
      sec('howto', 'จากคู่มือการใช้งาน', best.flatMap(([, t, items]) => [`[คู่มือ: ${t}]`, ...items.map((i) => '- ' + i)]), { label: 'เปิดคู่มือ', route: 'help' });
    }
    return { reply: out.join('\n').trim(), topics, links };
  }

  C.routes.push(
    ['POST', /^\/assistant\/chat$/, (m, b, u) => {
      need(u, 'stock.view');
      const message = String(b.message || '').trim();
      if (!message) fail(422, 'INVALID', 'พิมพ์คำถามก่อน');
      if (message.length > 12000) fail(422, 'INVALID', 'ข้อความยาวเกินไป');
      return { ...assistantAnswer(u, message), mode: 'local', note: null };
    }],
    ['GET', /^\/settings\/ai$/, (m, b, u) => { need(u, 'admin.users');
      return { provider: 'gemini', base_url: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-flash-latest', api_key: null, enabled: false,
        presets: [{ key: 'gemini', label: 'Google Gemini (แนะนำ: ฟรี ภาษาไทยดี)', model: 'gemini-flash-latest', base_url: 'https://generativelanguage.googleapis.com/v1beta/openai' },
          { key: 'typhoon', label: 'Typhoon (โมเดลภาษาไทย ฟรี)', model: 'typhoon-v2.5-30b-a3b-instruct', base_url: 'https://api.opentyphoon.ai/v1' },
          { key: 'groq', label: 'Groq (ฟรี ตอบเร็ว)', model: 'llama-3.3-70b-versatile', base_url: 'https://api.groq.com/openai/v1' },
          { key: 'openrouter', label: 'OpenRouter (โมเดลฟรี)', model: 'meta-llama/llama-3.3-70b-instruct:free', base_url: 'https://openrouter.ai/api/v1' },
          { key: 'custom', label: 'กำหนดเอง (OpenAI-compatible)', model: '', base_url: '' }] }; }],
    ['PUT', /^\/settings\/ai$/, (m, b, u) => { need(u, 'admin.users'); fail(422, 'DEMO_ONLY', 'เดโมในเบราว์เซอร์ใส่คีย์ AI ไม่ได้ เพราะคีย์จะเปิดเผยต่อทุกคน ตั้งค่าได้เมื่อติดตั้งบนเซิร์ฟเวอร์'); }],
    ['POST', /^\/settings\/ai\/test$/, (m, b, u) => { need(u, 'admin.users'); fail(422, 'DEMO_ONLY', 'เดโมในเบราว์เซอร์ทดสอบ AI ไม่ได้ ใช้ได้เมื่อติดตั้งบนเซิร์ฟเวอร์'); }],
  );

  C.routes.push(
    ['GET', /^\/products\/(\d+)\/image$/, (m, b, u, q) => {
      need(u, 'stock.view');
      const ph = photos()[pathId(m)] || fail(404, 'NOT_FOUND', 'สินค้านี้ยังไม่มีรูป');
      return { url: q.get('size') === 'full' ? ph.full : ph.thumb };
    }],
    ['POST', /^\/products\/(\d+)\/image$/, (m, b, u) => transact(() => {
      need(u, 'product.edit');
      const p = prodOf(pathId(m)) || fail(404, 'NOT_FOUND', 'ไม่พบสินค้า');
      if (!isJpeg(b.full, 600000) || !isJpeg(b.thumb, 120000)) fail(415, 'BAD_IMAGE', 'ไฟล์นี้ไม่ใช่รูปภาพ หรือรูปใหญ่เกินไป');
      const before = photos()[p.id];
      photos()[p.id] = { full: b.full, thumb: b.thumb };
      try { savePhotos(); } catch (e) { if (before) photos()[p.id] = before; else delete photos()[p.id]; throw e; }
      p.image_ver = Date.now();
      audit(u.username, 'image', 'product', p.id, {});
      return { product_id: p.id, image_ver: p.image_ver };
    })],
    ['DELETE', /^\/products\/(\d+)\/image$/, (m, b, u) => transact(() => {
      need(u, 'product.edit');
      const p = prodOf(pathId(m)) || fail(404, 'NOT_FOUND', 'ไม่พบสินค้า');
      delete photos()[p.id]; savePhotos();
      p.image_ver = null; audit(u.username, 'image_delete', 'product', p.id, {});
      return { product_id: p.id, image_ver: null };
    })],

    // quick documents used by the app and the offline queue
    ['POST', /^\/receipts\/quick$/, (m, b, u, q, hd) => transact(() => idem(hd, 'receipt.quick', () => {
      need(u, 'receipt.create'); need(u, 'receipt.confirm'); checkWh(u, b.warehouse_id);
      if (!b.lines || !b.lines.length) fail(422, 'INVALID', 'ต้องมีสินค้าอย่างน้อย 1 รายการ');
      const ret = b.kind === 'RETURN';   // goods a customer brought back: always at today's average cost
      const g = { id: nextId('receipts'), doc_no: docNo(ret ? 'RT' : 'GR'), kind: ret ? 'RETURN' : 'PURCHASE', warehouse_id: b.warehouse_id, supplier_name: b.supplier_name || null, note: b.note || null, po_id: null,
        status: 'confirmed', created_at: nowIso(), confirmed_at: nowIso(), lines: b.lines.map((l) => { C.checkBin(l.location_id, b.warehouse_id); return { id: nextId('grl'), ...l, qty: +l.qty, unit_cost: ret ? prodOf(l.product_id).cost_price : C.costFor(l, u) }; }) };
      g.lines.forEach((l) => C.receive({ ...l, doc_type: 'GR', doc_id: g.id, user: u.username, move_type: ret ? 'RETURN_IN' : 'RECEIPT' }));
      S().receipts.push(g); audit(u.username, 'confirm', 'receipt', g.id, { doc_no: g.doc_no });
      return C.receiptOut(g, u);
    }))],
    ['POST', /^\/issues\/quick$/, (m, b, u, q, hd) => transact(() => idem(hd, 'issue.quick', () => {
      need(u, 'issue.create'); checkWh(u, b.warehouse_id);
      const d = C.newIssue(b, u, 'confirmed');
      C.counterCheck(d.lines, d.warehouse_id);
      d.lines.forEach((l) => C.issueLine(d, l, u));
      S().issues.push(d); audit(u.username, 'confirm', 'issue', d.id, { doc_no: d.doc_no });
      return C.issueOut(d);
    }))],

    // ---------- transfers ----------
    ['GET', /^\/transfers$/, (m, b, u) => { need(u, 'stock.view'); return S().transfers.filter((t) => canWh(u, t.from_warehouse_id) || canWh(u, t.to_warehouse_id)).reverse().slice(0, 100).map(transferOut); }],
    ['POST', /^\/transfers$/, (m, b, u, q, hd) => transact(() => idem(hd, 'transfer', () => {
      need(u, 'transfer.create'); checkWh(u, b.from_warehouse_id, b.to_warehouse_id);
      if (!b.lines || !b.lines.length) fail(422, 'INVALID', 'ต้องมีสินค้าอย่างน้อย 1 รายการ');
      b.lines.forEach((l) => {
        const to = locOf(l.to_location_id); if (!to || to.warehouse_id !== b.to_warehouse_id) fail(422, 'BAD_LOCATION', 'ตำแหน่งปลายทางต้องอยู่ในคลังปลายทาง');
        if (to.kind !== 'bin') fail(422, 'BAD_LOCATION', 'โอนเข้าจุดแพ็กของไม่ได้ จุดแพ็กใช้เฉพาะของที่หยิบตามใบสั่งขาย');
        if (to.is_active === false) fail(422, 'BAD_LOCATION', `ตำแหน่ง ${to.code} ปิดใช้งานแล้ว`);
        if (l.from_location_id) { const fr = locOf(l.from_location_id); if (!fr || fr.warehouse_id !== b.from_warehouse_id) fail(422, 'BAD_LOCATION', 'ตำแหน่งต้นทางต้องอยู่ในคลังต้นทาง');
          if (fr.kind !== 'bin') fail(422, 'BAD_LOCATION', 'ย้ายของออกจากจุดแพ็กไม่ได้ ของนั้นเป็นของใบสั่งขายที่หยิบแล้ว'); }
        if (l.from_location_id && l.from_location_id === l.to_location_id) fail(422, 'SAME_LOCATION', 'ตำแหน่งต้นทางและปลายทางต้องไม่ซ้ำกัน');
        if (!(+l.qty > 0)) fail(422, 'BAD_QTY', 'จำนวนต้องมากกว่า 0');
      });
      const t = { id: nextId('transfers'), doc_no: docNo('TR'), from_warehouse_id: b.from_warehouse_id, to_warehouse_id: b.to_warehouse_id, note: b.note || null,
        status: 'draft', created_at: nowIso(), lines: b.lines.map((l) => ({ id: nextId('trl'), product_id: l.product_id, qty: +l.qty, from_location_id: l.from_location_id || null, to_location_id: l.to_location_id })) };
      S().transfers.push(t); audit(u.username, 'create', 'transfer', t.id, { doc_no: t.doc_no });
      if (q.get('confirm') === 'true') {
        // goods leaving the warehouse must not be the ones promised to its confirmed orders or open waves
        if (t.from_warehouse_id !== t.to_warehouse_id) C.counterCheck(t.lines, t.from_warehouse_id, 'โอนออก');
        t.lines.forEach((l) => moveStock({ product_id: l.product_id, qty: l.qty, to_location_id: l.to_location_id, warehouse_id: t.from_warehouse_id, held: C.waveHolds(l.product_id, t.from_warehouse_id),
          from_location_id: l.from_location_id, doc_type: 'TR', doc_id: t.id, user: u.username }));
        t.status = 'confirmed'; t.confirmed_at = nowIso();
      }
      return transferOut(t);
    }))],
    ['POST', /^\/transfers\/(\d+)\/cancel$/, (m, b, u) => transact(() => {
      need(u, 'doc.cancel');
      const t = S().transfers.find((x) => x.id === pathId(m)) || fail(404, 'NOT_FOUND', 'ไม่พบใบโอนย้าย');
      checkWh(u, t.from_warehouse_id, t.to_warehouse_id);
      if (t.status === 'cancelled') fail(409, 'BAD_STATUS', 'ใบโอนย้ายนี้ถูกยกเลิกแล้ว');
      if (t.status === 'confirmed') C.reverse('TR', t.id, u.username);
      t.status = 'cancelled'; audit(u.username, 'cancel', 'transfer', t.id);
      return transferOut(t);
    })],
    ['GET', /^\/putaway\/suggest$/, (m, b, u, q) => {
      need(u, 'stock.view');
      const pid = +q.get('product_id'), wid = +q.get('warehouse_id');
      const bins = S().locations.filter((l) => l.warehouse_id === wid && l.kind === 'bin').sort((a, c) => a.pick_sequence - c.pick_sequence);
      const have = bins.map((l) => [l, S().balances.filter((x) => x.product_id === pid && x.location_id === l.id && x.qty > 0).reduce((a, x) => a + x.qty, 0)]).filter(([, qty]) => qty > 0).sort((a, c) => c[1] - a[1]);
      if (have.length) return { location_id: have[0][0].id, code: have[0][0].code, reason: `มีสินค้านี้อยู่แล้ว ${r2(have[0][1])}` };
      const empty = bins.find((l) => !S().balances.some((x) => x.location_id === l.id && x.qty > 0));
      if (empty) return { location_id: empty.id, code: empty.code, reason: 'ตำแหน่งว่างที่ใกล้ที่สุด' };
      return { location_id: bins[0] ? bins[0].id : null, code: bins[0] ? bins[0].code : null, reason: 'ไม่มีตำแหน่งว่าง ใช้ตำแหน่งแรก' };
    }],

    // ---------- counts ----------
    ['GET', /^\/counts$/, (m, b, u) => { need(u, 'count.enter'); return S().counts.filter((c) => canWh(u, c.warehouse_id)).reverse().map((c) => { const o = countOut(c, u); delete o.lines; return o; }); }],
    ['GET', /^\/counts\/(\d+)$/, (m, b, u) => { need(u, 'count.enter'); return countOut(countOf(m, u), u); }],
    ['POST', /^\/counts$/, (m, b, u) => transact(() => {
      need(u, 'count.manage'); checkWh(u, b.warehouse_id);
      const other = S().counts.find((c) => c.status === 'open' && c.warehouse_id === +b.warehouse_id && (!c.zone || !b.zone || c.zone === b.zone));
      if (other) fail(409, 'COUNT_OPEN', `มีรอบนับ ${other.doc_no} ที่ยังเปิดอยู่ในพื้นที่นี้ ปิดหรือยกเลิกรอบนั้นก่อน`);
      const bals = S().balances.filter((x) => x.qty !== 0 && locOf(x.location_id).warehouse_id === +b.warehouse_id && locOf(x.location_id).kind === 'bin' && (!b.zone || locOf(x.location_id).zone === b.zone))
        .sort((a, c) => locOf(a.location_id).pick_sequence - locOf(c.location_id).pick_sequence || (prodOf(a.product_id).sku < prodOf(c.product_id).sku ? -1 : 1));
      if (!bals.length) fail(422, 'NOTHING_TO_COUNT', 'ไม่มีสินค้าในพื้นที่ที่เลือก');
      const c = { id: nextId('counts'), doc_no: docNo('CNT'), warehouse_id: +b.warehouse_id, zone: b.zone || null, note: b.note || null, status: 'open', created_at: nowIso(), posted_at: null,
        lines: bals.map((x) => ({ id: nextId('cntl'), product_id: x.product_id, location_id: x.location_id, lot_id: x.lot_id, expected_qty: x.qty, counted_qty: null })) };
      S().counts.push(c); audit(u.username, 'create', 'count', c.id, { doc_no: c.doc_no });
      return countOut(c, u);
    })],
    ['POST', /^\/counts\/(\d+)\/entries$/, (m, b, u, q, hd) => transact(() => {
      need(u, 'count.enter');
      const c = countOf(m, u);
      if (c.status !== 'open') fail(409, 'BAD_STATUS', 'รอบตรวจนับนี้ปิดแล้ว');
      (b.entries || []).forEach((e) => {
        if (!(num(e.counted_qty) >= 0)) fail(422, 'BAD_QTY', 'ยอดนับต้องไม่ติดลบ');
        let line;
        if (e.line_id) line = c.lines.find((l) => l.id === e.line_id) || fail(404, 'NOT_FOUND', 'ไม่พบรายการในรอบนับนี้');
        else {
          if (!e.product_id || !e.location_id) fail(422, 'BAD_ENTRY', 'รายการใหม่ต้องระบุสินค้าและตำแหน่ง');
          const loc = locOf(e.location_id); if (!loc || loc.warehouse_id !== c.warehouse_id || loc.kind !== 'bin') fail(422, 'BAD_LOCATION', 'ตำแหน่งต้องเป็นชั้นวางในคลังที่กำลังนับ (ไม่ใช่จุดแพ็ก)');
          const lot = lotFor(prodOf(e.product_id), e.lot_no, e.exp_date), lot_id = lot ? lot.id : null;
          line = c.lines.find((l) => l.product_id === e.product_id && l.location_id === e.location_id && l.lot_id === lot_id);
          if (!line) { line = { id: nextId('cntl'), product_id: e.product_id, location_id: e.location_id, lot_id, expected_qty: 0, counted_qty: null }; c.lines.push(line); }
        }
        line.counted_qty = r2(num(e.counted_qty)); line.counted_by = u.username; line.counted_at = nowIso(); line.counted_move = S().moves.length;
      });
      audit(u.username, 'count', 'count', c.id, { entries: (b.entries || []).length });
      return countOut(c, u);
    })],
    ['POST', /^\/counts\/(\d+)\/post$/, (m, b, u) => transact(() => {
      need(u, 'count.manage');
      const c = countOf(m, u);
      if (c.status !== 'open') fail(409, 'BAD_STATUS', 'รอบตรวจนับนี้ปิดแล้ว');
      const counted = c.lines.filter((l) => l.counted_qty != null);
      if (!counted.length) fail(422, 'NOTHING_COUNTED', 'ยังไม่ได้บันทึกยอดนับเลย');
      counted.forEach((l) => {
        const bal = S().balances.find((x) => x.product_id === l.product_id && x.location_id === l.location_id && x.lot_id === l.lot_id);
        // the shelf held counted_qty when it was counted; keep any movement made there after that moment
        const after = S().moves.slice(l.counted_move || 0).filter((x) => x.product_id === l.product_id && x.location_id === l.location_id && x.lot_id === l.lot_id).reduce((a, x) => a + x.qty, 0);
        const now = bal ? bal.qty : 0, delta = r2(Math.max(0, l.counted_qty + after) - now);
        adjust({ product_id: l.product_id, location_id: l.location_id, lot_id: l.lot_id, delta, doc_type: 'CNT', doc_id: c.id, user: u.username });
      });
      c.status = 'posted'; c.posted_at = nowIso(); audit(u.username, 'post', 'count', c.id, { doc_no: c.doc_no });
      return countOut(c, u);
    })],
    ['POST', /^\/counts\/(\d+)\/cancel$/, (m, b, u) => transact(() => {
      need(u, 'count.manage');
      const c = countOf(m, u);
      if (c.status !== 'open') fail(409, 'BAD_STATUS', 'ยกเลิกได้เฉพาะรอบที่ยังเปิดอยู่');
      c.status = 'cancelled'; return countOut(c, u);
    })],

    // ---------- partners ----------
    ...partnerRoutes('suppliers', 'suppliers', 'supplier'),
    ...partnerRoutes('customers', 'customers', 'customer'),

    // ---------- purchase orders ----------
    ['GET', /^\/purchase-orders$/, (m, b, u, q) => { need(u, 'stock.view'); const st = q.get('status');
      return S().pos.filter((p) => !st || p.status === st).slice().reverse().slice(0, 100).map((p) => poOut(p, u)); }],
    ['GET', /^\/purchase-orders\/suggest$/, (m, b, u) => {
      need(u, 'po.create');
      const onOrder = {}; S().pos.filter((p) => ['draft', 'approved', 'partial'].includes(p.status)).forEach((p) => p.lines.forEach((l) => { onOrder[l.product_id] = (onOrder[l.product_id] || 0) + l.qty - l.received_qty; }));
      const groups = {};
      S().products.filter((p) => p.is_active && p.reorder_point > 0).forEach((p) => {
        const have = total(p.id), oo = onOrder[p.id] || 0;
        if (have + oo <= p.reorder_point) {
          const g = groups[p.supplier_id || 0] || (groups[p.supplier_id || 0] = []);
          g.push({ product_id: p.id, sku: p.sku, name: p.name, unit: unitName(p), on_hand: have, reorder_point: p.reorder_point, on_order: r2(oo),
            suggest_qty: p.reorder_qty || Math.max(p.reorder_point * 2 - have, 1), unit_cost: u.perms.includes('cost.view') ? p.cost_price : null });
        }
      });
      return Object.entries(groups).map(([sid, items]) => ({ supplier_id: +sid || null, supplier: (S().suppliers.find((s) => s.id === +sid) || {}).name || 'ยังไม่กำหนดผู้ขาย', items }));
    }],
    ['GET', /^\/purchase-orders\/(\d+)$/, (m, b, u) => { need(u, 'stock.view'); return poOut(S().pos.find((p) => p.id === pathId(m)) || fail(404, 'NOT_FOUND', 'ไม่พบใบสั่งซื้อ'), u); }],
    ['POST', /^\/purchase-orders$/, (m, b, u) => transact(() => {
      need(u, 'po.create'); checkWh(u, b.warehouse_id);
      if (!S().suppliers.find((s) => s.id === b.supplier_id)) fail(404, 'NOT_FOUND', 'ไม่พบผู้ขาย');
      if (!b.lines || !b.lines.length) fail(422, 'INVALID', 'ต้องมีสินค้าอย่างน้อย 1 รายการ');
      const po = { id: nextId('pos'), doc_no: docNo('PO'), supplier_id: b.supplier_id, warehouse_id: b.warehouse_id, expected_date: b.expected_date || null,
        note: b.note || null, status: 'draft', created_at: nowIso(), received_at: null,
        lines: b.lines.map((l) => { const p = prodOf(l.product_id); if (!(+l.qty > 0)) fail(422, 'BAD_QTY', 'จำนวนต้องมากกว่า 0');
          return { id: nextId('pol'), product_id: p.id, qty: +l.qty, unit_cost: +l.unit_cost > 0 ? +l.unit_cost : p.cost_price, received_qty: 0 }; }) };
      S().pos.push(po); audit(u.username, 'create', 'po', po.id, { doc_no: po.doc_no });
      return poOut(po, u);
    })],
    ['POST', /^\/purchase-orders\/(\d+)\/approve$/, (m, b, u) => transact(() => {
      need(u, 'po.approve');
      const po = S().pos.find((p) => p.id === pathId(m)) || fail(404, 'NOT_FOUND', 'ไม่พบใบสั่งซื้อ');
      checkWh(u, po.warehouse_id);
      if (po.status !== 'draft') fail(409, 'BAD_STATUS', 'อนุมัติได้เฉพาะใบร่าง');
      po.status = 'approved'; audit(u.username, 'approve', 'po', po.id, { doc_no: po.doc_no });
      return poOut(po, u);
    })],
    ['POST', /^\/purchase-orders\/(\d+)\/cancel$/, (m, b, u) => transact(() => {
      need(u, 'po.approve');
      const po = S().pos.find((p) => p.id === pathId(m)) || fail(404, 'NOT_FOUND', 'ไม่พบใบสั่งซื้อ');
      checkWh(u, po.warehouse_id);
      if (!['draft', 'approved'].includes(po.status)) fail(409, 'BAD_STATUS', 'ยกเลิกได้เฉพาะใบที่ยังไม่ได้รับของ ถ้ารับมาบางส่วนแล้วให้กดปิดใบแทน');
      po.status = 'cancelled'; return poOut(po, u);
    })],
    ['POST', /^\/purchase-orders\/(\d+)\/close$/, (m, b, u) => transact(() => {
      need(u, 'po.approve');
      const po = S().pos.find((p) => p.id === pathId(m)) || fail(404, 'NOT_FOUND', 'ไม่พบใบสั่งซื้อ');
      checkWh(u, po.warehouse_id);
      if (po.status !== 'partial') fail(409, 'BAD_STATUS', 'ปิดใบได้เฉพาะใบที่รับของมาบางส่วนแล้ว');
      po.status = 'closed'; audit(u.username, 'close', 'po', po.id, { doc_no: po.doc_no });
      return poOut(po, u);
    })],
    ['POST', /^\/purchase-orders\/(\d+)\/receive$/, (m, b, u) => transact(() => {
      need(u, 'receipt.confirm');
      const po = S().pos.find((p) => p.id === pathId(m)) || fail(404, 'NOT_FOUND', 'ไม่พบใบสั่งซื้อ');
      checkWh(u, po.warehouse_id);
      if (!['approved', 'partial'].includes(po.status)) fail(409, 'BAD_STATUS', 'รับของได้เฉพาะใบสั่งซื้อที่อนุมัติแล้ว');
      const sup = S().suppliers.find((s) => s.id === po.supplier_id) || {};
      const g = { id: nextId('receipts'), doc_no: docNo('GR'), warehouse_id: po.warehouse_id, supplier_name: sup.name, po_id: po.id, note: b.note || `รับตาม ${po.doc_no}`,
        status: 'confirmed', created_at: nowIso(), confirmed_at: nowIso(), lines: [] };
      (b.lines || []).forEach((r) => {
        const pl = po.lines.find((l) => l.id === r.po_line_id) || fail(404, 'NOT_FOUND', 'รายการไม่อยู่ในใบสั่งซื้อนี้');
        const open = r2(pl.qty - pl.received_qty), qty = num(r.qty);
        if (!(qty > 0)) fail(422, 'BAD_QTY', 'จำนวนต้องมากกว่า 0');
        if (qty > open) fail(409, 'OVER_RECEIPT', `${prodOf(pl.product_id).name} รับเกินที่สั่ง (ค้างรับ ${open})`);
        const loc = locOf(r.location_id); if (!loc || loc.warehouse_id !== po.warehouse_id || loc.kind !== 'bin' || loc.is_active === false) fail(422, 'BAD_LOCATION', 'ตำแหน่งต้องเป็นชั้นวางในคลังของใบสั่งซื้อ (ไม่ใช่จุดแพ็ก)');
        g.lines.push({ id: nextId('grl'), product_id: pl.product_id, location_id: r.location_id, qty, unit_cost: pl.unit_cost, lot_no: r.lot_no || null, exp_date: r.exp_date || null, po_line_id: pl.id });
        C.receive({ product_id: pl.product_id, location_id: r.location_id, qty, unit_cost: pl.unit_cost, lot_no: r.lot_no, exp_date: r.exp_date, doc_type: 'GR', doc_id: g.id, user: u.username });
        pl.received_qty = r2(pl.received_qty + qty);
      });
      if (!g.lines.length) fail(422, 'INVALID', 'ต้องมีสินค้าอย่างน้อย 1 รายการ');
      S().receipts.push(g);
      const full = po.lines.every((l) => l.received_qty >= l.qty);
      po.status = full ? 'received' : 'partial'; if (full) po.received_at = nowIso();
      audit(u.username, 'receive', 'po', po.id, { doc_no: po.doc_no, receipt: g.doc_no });
      return { ...poOut(po, u), receipt_no: g.doc_no };
    })],

    // ---------- sales orders ----------
    ['GET', /^\/sales-orders$/, (m, b, u, q) => { need(u, 'stock.view'); const st = (q.get('status') || '').split(',').filter(Boolean);
      return S().sos.filter((o) => !st.length || st.includes(o.status)).slice().reverse().slice(0, 100).map(soOut); }],
    ['GET', /^\/sales-orders\/(\d+)$/, (m, b, u) => { need(u, 'stock.view'); return soOut(S().sos.find((o) => o.id === pathId(m)) || fail(404, 'NOT_FOUND', 'ไม่พบใบสั่งขาย')); }],
    ['POST', /^\/sales-orders$/, (m, b, u) => transact(() => {
      need(u, 'so.create'); checkWh(u, b.warehouse_id);
      if (!S().customers.find((c) => c.id === b.customer_id)) fail(404, 'NOT_FOUND', 'ไม่พบลูกค้า');
      if (!b.lines || !b.lines.length) fail(422, 'INVALID', 'ต้องมีสินค้าอย่างน้อย 1 รายการ');
      const so = { id: nextId('sos'), doc_no: docNo('OD'), customer_id: b.customer_id, warehouse_id: b.warehouse_id, due_date: b.due_date || null, note: b.note || null,
        status: 'draft', wave_id: null, boxes: null, carrier: null, tracking_no: null, created_at: nowIso(), shipped_at: null,
        lines: b.lines.map((l) => { const p = prodOf(l.product_id); if (!(+l.qty > 0)) fail(422, 'BAD_QTY', 'จำนวนต้องมากกว่า 0');
          return { id: nextId('sol'), product_id: p.id, qty: +l.qty, unit_price: +l.unit_price > 0 ? +l.unit_price : p.sale_price }; }) };
      S().sos.push(so); audit(u.username, 'create', 'so', so.id, { doc_no: so.doc_no });
      return soOut(so);
    })],
    ['POST', /^\/sales-orders\/(\d+)\/confirm$/, (m, b, u) => transact(() => {
      need(u, 'so.create');
      const so = S().sos.find((o) => o.id === pathId(m)) || fail(404, 'NOT_FOUND', 'ไม่พบใบสั่งขาย');
      checkWh(u, so.warehouse_id);
      if (so.status !== 'draft') fail(409, 'BAD_STATUS', 'ยืนยันได้เฉพาะใบร่าง');
      // promised stock: confirmed orders plus stops of open waves not picked yet (picked goods are in PACK already)
      const committed = {}; S().sos.filter((o) => o.warehouse_id === so.warehouse_id && o.status === 'confirmed' && o.id !== so.id).forEach((o) => o.lines.forEach((l) => { committed[l.product_id] = (committed[l.product_id] || 0) + l.qty; }));
      S().waves.filter((w) => w.warehouse_id === so.warehouse_id && w.status === 'open').forEach((w) => w.tasks.filter((t) => !t.picked).forEach((t) => { committed[t.product_id] = (committed[t.product_id] || 0) + t.qty; }));
      const needQ = {}; so.lines.forEach((l) => { needQ[l.product_id] = (needQ[l.product_id] || 0) + l.qty; });
      const short = Object.entries(needQ).filter(([pid, q2]) => freeQty(+pid, so.warehouse_id) - (committed[pid] || 0) < q2)
        .map(([pid]) => `${prodOf(+pid).name} (ว่าง ${Math.max(0, r2(freeQty(+pid, so.warehouse_id) - (committed[pid] || 0)))})`);
      if (short.length) fail(409, 'INSUFFICIENT_STOCK', 'สินค้าไม่พอสำหรับใบสั่งขายนี้: ' + short.join(', '));
      so.status = 'confirmed'; audit(u.username, 'confirm', 'so', so.id, { doc_no: so.doc_no });
      return soOut(so);
    })],
    ['POST', /^\/sales-orders\/(\d+)\/cancel$/, (m, b, u) => transact(() => {
      need(u, 'so.create');
      const so = S().sos.find((o) => o.id === pathId(m)) || fail(404, 'NOT_FOUND', 'ไม่พบใบสั่งขาย');
      checkWh(u, so.warehouse_id);
      if (!['draft', 'confirmed'].includes(so.status)) fail(409, 'BAD_STATUS', 'ยกเลิกได้เฉพาะก่อนเริ่มหยิบสินค้า ถ้าอยู่ในรอบหยิบแล้วให้ยกเลิกรอบหยิบก่อน');
      so.status = 'cancelled'; return soOut(so);
    })],
    ['POST', /^\/sales-orders\/(\d+)\/pack$/, (m, b, u) => transact(() => {
      need(u, 'pick.run');
      const so = S().sos.find((o) => o.id === pathId(m)) || fail(404, 'NOT_FOUND', 'ไม่พบใบสั่งขาย');
      checkWh(u, so.warehouse_id);
      if (so.status !== 'picked') fail(409, 'BAD_STATUS', 'แพ็กได้หลังหยิบสินค้าครบแล้ว');
      if (!(+b.boxes >= 1)) fail(422, 'BAD_QTY', 'จำนวนกล่องต้องอย่างน้อย 1');
      so.status = 'packed'; so.boxes = +b.boxes; return soOut(so);
    })],
    ['POST', /^\/sales-orders\/(\d+)\/ship$/, (m, b, u) => transact(() => {
      need(u, 'pick.run');
      const so = S().sos.find((o) => o.id === pathId(m)) || fail(404, 'NOT_FOUND', 'ไม่พบใบสั่งขาย');
      checkWh(u, so.warehouse_id);
      if (so.status !== 'packed') fail(409, 'BAD_STATUS', 'ส่งของได้หลังแพ็กแล้ว');
      const pack = staging(so.warehouse_id);
      try { so.lines.forEach((l) => C.issue({ product_id: l.product_id, qty: l.qty, warehouse_id: so.warehouse_id, location_id: pack.id, doc_type: 'SO', doc_id: so.id, user: u.username, move_type: 'SALE' })); }
      catch (e) { fail(409, e.body ? e.body.code : 'ERROR', 'ของที่จุดแพ็กไม่ครบ: ' + e.message); }
      Object.assign(so, { status: 'shipped', carrier: b.carrier || null, tracking_no: b.tracking_no || null, shipped_at: nowIso() });
      audit(u.username, 'ship', 'so', so.id, { doc_no: so.doc_no });
      return soOut(so);
    })],

    // ---------- waves ----------
    ['GET', /^\/waves$/, (m, b, u) => { need(u, 'stock.view'); return S().waves.slice().reverse().map((w) => { const o = waveOut(w); delete o.tasks; return o; }); }],
    ['GET', /^\/waves\/(\d+)$/, (m, b, u) => { need(u, 'stock.view'); return waveOut(S().waves.find((w) => w.id === pathId(m)) || fail(404, 'NOT_FOUND', 'ไม่พบรอบหยิบ')); }],
    ['POST', /^\/waves$/, (m, b, u) => transact(() => {
      need(u, 'pick.run');
      const orders = [...new Set(b.order_ids || [])].map((id) => S().sos.find((o) => o.id === id) || fail(404, 'NOT_FOUND', 'ไม่พบใบสั่งขายบางใบ'));
      if (!orders.length) fail(422, 'INVALID', 'เลือกใบสั่งขายอย่างน้อย 1 ใบ');
      const whs = [...new Set(orders.map((o) => o.warehouse_id))];
      if (whs.length !== 1) fail(422, 'MIXED_WAREHOUSE', 'ใบสั่งขายในรอบเดียวกันต้องมาจากคลังเดียวกัน');
      const bad = orders.filter((o) => o.status !== 'confirmed').map((o) => o.doc_no);
      if (bad.length) fail(409, 'BAD_STATUS', 'ใบสั่งขายต้องยืนยันแล้วและยังไม่อยู่ในรอบหยิบ: ' + bad.join(', '));
      checkWh(u, whs[0]);
      const needQ = {}; orders.forEach((o) => o.lines.forEach((l) => { needQ[l.product_id] = (needQ[l.product_id] || 0) + l.qty; }));
      const stops = [];
      try { Object.entries(needQ).forEach(([pid, q2]) => C.plan(+pid, q2, whs[0], null, undefined, C.waveHolds(+pid, whs[0])).forEach((p) => { const loc = locOf(p.location_id); stops.push([loc.pick_sequence, loc.code, +pid, p]); })); }
      catch (e) { fail(409, 'INSUFFICIENT_STOCK', 'สินค้าในคลังไม่พอสำหรับรอบนี้'); }
      stops.sort((a, c) => a[0] - c[0] || (a[1] < c[1] ? -1 : 1));
      const w = { id: nextId('waves'), doc_no: docNo('WV'), warehouse_id: whs[0], status: 'open', created_at: nowIso(), done_at: null,
        tasks: stops.map(([, , pid, p], i) => ({ id: nextId('tasks'), seq: i + 1, product_id: pid, location_id: p.location_id, lot_id: p.lot_id, qty: p.qty, picked: false })) };
      S().waves.push(w); orders.forEach((o) => { o.status = 'picking'; o.wave_id = w.id; });
      audit(u.username, 'create', 'wave', w.id, { doc_no: w.doc_no });
      return waveOut(w);
    })],
    ['POST', /^\/waves\/(\d+)\/tasks\/(\d+)\/pick$/, (m, b, u) => transact(() => {
      need(u, 'pick.run');
      const w = S().waves.find((x) => x.id === +m[1]) || fail(404, 'NOT_FOUND', 'ไม่พบรอบหยิบ');
      checkWh(u, w.warehouse_id);
      if (w.status !== 'open') fail(409, 'BAD_STATUS', 'รอบหยิบนี้ปิดแล้ว');
      const t = w.tasks.find((x) => x.id === +m[2]) || fail(404, 'NOT_FOUND', 'ไม่พบรายการหยิบ');
      if (!t.picked) {
        try { moveStock({ product_id: t.product_id, qty: t.qty, to_location_id: staging(w.warehouse_id).id, warehouse_id: w.warehouse_id, from_location_id: t.location_id,
          doc_type: 'WV', doc_id: w.id, user: u.username, out_type: 'PICK_OUT', in_type: 'PICK_IN', lot_id: t.lot_id }); }
        catch (e) { fail(409, 'INSUFFICIENT_STOCK', `หยิบไม่ได้: ที่ ${locOf(t.location_id).code} มีของล็อตนี้ไม่พอแล้ว ยกเลิกรอบหยิบนี้แล้วสร้างใหม่ได้`); }
        t.picked = true;
        if (w.tasks.every((x) => x.picked)) { w.status = 'done'; w.done_at = nowIso(); S().sos.filter((o) => o.wave_id === w.id).forEach((o) => { o.status = 'picked'; }); }
      }
      return waveOut(w);
    })],

    ['POST', /^\/waves\/(\d+)\/cancel$/, (m, b, u) => transact(() => {
      need(u, 'pick.run');
      const w = S().waves.find((x) => x.id === +m[1]) || fail(404, 'NOT_FOUND', 'ไม่พบรอบหยิบ');
      checkWh(u, w.warehouse_id);
      if (w.status === 'cancelled') fail(409, 'BAD_STATUS', 'รอบหยิบนี้ถูกยกเลิกแล้ว');
      const orders = S().sos.filter((o) => o.wave_id === w.id);
      const late = orders.filter((o) => !['picking', 'picked'].includes(o.status)).map((o) => o.doc_no);
      if (late.length) fail(409, 'BAD_STATUS', 'ยกเลิกไม่ได้ เพราะมีใบสั่งขายที่แพ็กหรือส่งไปแล้ว: ' + late.join(', '));
      const pack = staging(w.warehouse_id);
      w.tasks.filter((t) => t.picked).forEach((t) => {   // goods go back to the bin and lot they came from
        moveStock({ product_id: t.product_id, qty: t.qty, to_location_id: t.location_id, warehouse_id: w.warehouse_id, from_location_id: pack.id,
          doc_type: 'WV', doc_id: w.id, user: u.username, out_type: 'PICK_OUT', in_type: 'PICK_IN', lot_id: t.lot_id });
        t.picked = false;
      });
      orders.forEach((o) => { o.status = 'confirmed'; o.wave_id = null; });
      w.status = 'cancelled'; audit(u.username, 'cancel', 'wave', w.id, { doc_no: w.doc_no });
      return waveOut(w);
    })],

    // ---------- reports ----------
    ['GET', /^\/reports$/, (m, b, u) => { need(u, 'report.view'); return Object.entries(REPORTS).map(([key, title]) => ({ key, title })); }],
    ['GET', /^\/reports\/(\w+)$/, (m, b, u, q) => {
      need(u, 'report.view');
      if ((q.get('format') || 'json') !== 'json') fail(422, 'DEMO_ONLY', 'เดโมสร้างไฟล์ที่เครื่องนี้แทน');
      return report(m[1], u, q);
    }],
    ['GET', /^\/kpis$/, (m, b, u, q) => { need(u, 'report.view'); return kpis(u, q); }],

    // ---------- users, roles, settings ----------
    ['GET', /^\/users$/, (m, b, u) => { need(u, 'admin.users'); return S().users.map(userOut); }],
    ['POST', /^\/users$/, (m, b, u) => transact(() => {
      need(u, 'admin.users');
      const username = String(b.username || '').toLowerCase();
      if (!/^[a-z0-9_.-]{3,50}$/.test(username)) fail(422, 'INVALID', 'ชื่อผู้ใช้ใช้ a-z 0-9 _ . - อย่างน้อย 3 ตัว');
      if (!b.full_name) fail(422, 'INVALID', 'ต้องมีชื่อ-นามสกุล');
      if (String(b.password || '').length < 8) fail(422, 'INVALID', 'รหัสผ่านอย่างน้อย 8 ตัว');
      if (S().users.find((x) => x.username === username)) fail(409, 'DUPLICATE_USER', 'ชื่อผู้ใช้นี้มีอยู่แล้ว');
      const r = S().roles.find((x) => x.id === b.role_id) || fail(404, 'NOT_FOUND', 'ไม่พบบทบาท');
      const x = { id: nextId('users'), username, full_name: b.full_name, role: r.code, password: b.password, is_active: true, warehouse_ids: (b.warehouse_ids || []).map(Number), created_at: nowIso() };
      S().users.push(x); audit(u.username, 'create', 'user', x.id, { username });
      return userOut(x);
    })],
    ['PUT', /^\/users\/(\d+)$/, (m, b, u) => transact(() => {
      need(u, 'admin.users');
      const x = S().users.find((y) => y.id === pathId(m)) || fail(404, 'NOT_FOUND', 'ไม่พบผู้ใช้');
      const r = b.role_id != null ? (S().roles.find((y) => y.id === b.role_id) || fail(404, 'NOT_FOUND', 'ไม่พบบทบาท')) : null;
      if (x.id === u.id && (b.is_active === false || (r && r.code !== x.role))) fail(409, 'SELF_LOCKOUT', 'เปลี่ยนบทบาทหรือปิดบัญชีของตัวเองไม่ได้');
      if (r) x.role = r.code;
      if ('full_name' in b) x.full_name = b.full_name;
      if ('is_active' in b) x.is_active = !!b.is_active;
      if ('warehouse_ids' in b) x.warehouse_ids = (b.warehouse_ids || []).map(Number);
      if (b.password) { if (String(b.password).length < 8) fail(422, 'INVALID', 'รหัสผ่านอย่างน้อย 8 ตัว'); x.password = b.password; }
      audit(u.username, 'update', 'user', x.id, { username: x.username });
      return userOut(x);
    })],
    // ---------- asking for an account, approval, own password ----------
    ['GET', /^\/auth\/signup-open$/, () => ({ open: S().settings.signup_open !== false })],
    ['POST', /^\/auth\/register$/, (m, b) => transact(() => {
      if (S().settings.signup_open === false) fail(403, 'SIGNUP_CLOSED', 'ระบบปิดรับคำขอเปิดบัญชี ติดต่อผู้ดูแลระบบ');
      const username = String(b.username || '').trim().toLowerCase();
      if (!/^[a-z0-9_.-]{3,50}$/.test(username)) fail(422, 'INVALID', 'ชื่อผู้ใช้ใช้ a-z 0-9 _ . - อย่างน้อย 3 ตัว');
      if (!String(b.full_name || '').trim()) fail(422, 'INVALID', 'ต้องมีชื่อ-นามสกุล');
      if (String(b.password || '').length < 8) fail(422, 'INVALID', 'รหัสผ่านอย่างน้อย 8 ตัว');
      const reqs = S().requests || (S().requests = []);
      if (S().users.find((x) => x.username === username) || reqs.find((x) => x.username === username && x.status === 'pending')) fail(409, 'DUPLICATE_USER', 'ชื่อผู้ใช้นี้มีอยู่แล้ว หรือมีคำขอรออนุมัติอยู่');
      const r = { id: nextId('requests'), username, full_name: String(b.full_name).trim(), password: b.password, note: String(b.note || '').trim() || null, status: 'pending', created_at: nowIso() };
      reqs.push(r); audit(username, 'request', 'account', r.id, { username });
      return { ok: true, message: 'ส่งคำขอแล้ว รอผู้ดูแลระบบอนุมัติและกำหนดสิทธิ์' };
    })],
    ['GET', /^\/account-requests$/, (m, b, u) => { need(u, 'admin.users');
      return (S().requests || []).filter((r) => r.status === 'pending').map(({ password, ...r }) => r); }],
    ['POST', /^\/account-requests\/(\d+)\/approve$/, (m, b, u) => transact(() => {
      need(u, 'admin.users');
      const r = (S().requests || []).find((x) => x.id === pathId(m)) || fail(404, 'NOT_FOUND', 'ไม่พบคำขอ');
      if (r.status !== 'pending') fail(409, 'ALREADY_DONE', 'คำขอนี้ดำเนินการไปแล้ว');
      const role = S().roles.find((y) => y.id === b.role_id) || fail(404, 'NOT_FOUND', 'ไม่พบบทบาท');
      if (S().users.find((x) => x.username === r.username)) fail(409, 'DUPLICATE_USER', 'ชื่อผู้ใช้นี้มีอยู่แล้ว');
      const x = { id: nextId('users'), username: r.username, full_name: r.full_name, role: role.code, password: r.password, is_active: true, warehouse_ids: (b.warehouse_ids || []).map(Number), created_at: nowIso() };
      S().users.push(x); r.status = 'approved'; audit(u.username, 'approve', 'account', r.id, { username: r.username, role: role.code });
      return { ok: true, user_id: x.id };
    })],
    ['POST', /^\/account-requests\/(\d+)\/reject$/, (m, b, u) => transact(() => {
      need(u, 'admin.users');
      const r = (S().requests || []).find((x) => x.id === pathId(m)) || fail(404, 'NOT_FOUND', 'ไม่พบคำขอ');
      if (r.status !== 'pending') fail(409, 'ALREADY_DONE', 'คำขอนี้ดำเนินการไปแล้ว');
      r.status = 'rejected'; audit(u.username, 'reject', 'account', r.id, { username: r.username });
      return { ok: true };
    })],
    ['GET', /^\/settings\/signup$/, (m, b, u) => { need(u, 'admin.users'); return { open: S().settings.signup_open !== false }; }],
    ['PUT', /^\/settings\/signup$/, (m, b, u) => transact(() => { need(u, 'admin.users'); S().settings.signup_open = !!b.open; return { open: !!b.open }; })],
    ['POST', /^\/auth\/change-password$/, (m, b, u) => transact(() => {
      const x = S().users.find((y) => y.id === u.id);
      if ((x.password || 'demo1234') !== b.old_password) fail(400, 'BAD_PASSWORD', 'รหัสผ่านเดิมไม่ถูกต้อง');
      if (String(b.new_password || '').length < 8) fail(422, 'INVALID', 'รหัสผ่านใหม่อย่างน้อย 8 ตัว');
      if (b.new_password === b.old_password) fail(400, 'SAME_PASSWORD', 'รหัสผ่านใหม่ต้องไม่ซ้ำกับรหัสเดิม');
      x.password = b.new_password; audit(u.username, 'change_password', 'user', x.id);
      return { access_token: `demo-${x.username}`, refresh_token: `demo-${x.username}`, token_type: 'bearer' };
    })],
    ['GET', /^\/permissions$/, (m, b, u) => { need(u, 'admin.users'); return Object.entries(C.PERM_NAMES).map(([code, name]) => ({ code, name })); }],
    ['GET', /^\/roles$/, () => S().roles.map(roleOut)],
    ['POST', /^\/roles$/, (m, b, u) => transact(() => {
      need(u, 'admin.users');
      if (!/^[a-z0-9_]{2,30}$/.test(b.code || '')) fail(422, 'INVALID', 'รหัสบทบาทใช้ a-z 0-9 _');
      if (S().roles.find((r) => r.code === b.code)) fail(409, 'DUPLICATE_ROLE', 'รหัสบทบาทนี้มีอยู่แล้ว');
      const bad = (b.permissions || []).filter((p) => !C.PERM_NAMES[p]); if (bad.length) fail(422, 'BAD_PERMISSION', 'ไม่มีสิทธิ์: ' + bad.join(', '));
      const r = { id: nextId('roles'), code: b.code, name: b.name || b.code, permissions: [...new Set(b.permissions || [])] };
      S().roles.push(r); audit(u.username, 'create', 'role', r.id, { code: r.code });
      return roleOut(r);
    })],
    ['PUT', /^\/roles\/(\d+)$/, (m, b, u) => transact(() => {
      need(u, 'admin.users');
      const r = S().roles.find((x) => x.id === pathId(m)) || fail(404, 'NOT_FOUND', 'ไม่พบบทบาท');
      if (b.permissions) {
        if (r.code === u.role && !b.permissions.includes('admin.users')) fail(409, 'SELF_LOCKOUT', 'เอาสิทธิ์จัดการผู้ใช้ออกจากบทบาทของตัวเองไม่ได้');
        const bad = b.permissions.filter((p) => !C.PERM_NAMES[p]); if (bad.length) fail(422, 'BAD_PERMISSION', 'ไม่มีสิทธิ์: ' + bad.join(', '));
        r.permissions = [...new Set(b.permissions)];
      }
      if (b.name) r.name = b.name;
      audit(u.username, 'update', 'role', r.id, { code: r.code });
      return roleOut(r);
    })],
    ['DELETE', /^\/roles\/(\d+)$/, (m, b, u) => transact(() => {
      need(u, 'admin.users');
      const r = S().roles.find((x) => x.id === pathId(m)) || fail(404, 'NOT_FOUND', 'ไม่พบบทบาท');
      if (S().users.some((x) => x.role === r.code)) fail(409, 'ROLE_IN_USE', 'ยังมีผู้ใช้ในบทบาทนี้ ย้ายผู้ใช้ออกก่อน');
      S().roles.splice(S().roles.indexOf(r), 1); return { ok: true };
    })],
    ['GET', /^\/settings\/line$/, (m, b, u) => { need(u, 'admin.users'); const s = S().settings;
      return { configured: !!(s.line_token && s.line_to), line_token: s.line_token ? s.line_token.slice(0, 4) + '…' : null, line_to: s.line_to ? s.line_to.slice(0, 4) + '…' : null, recent: [] }; }],
    ['PUT', /^\/settings\/line$/, (m, b, u) => transact(() => { need(u, 'admin.users');
      ['line_token', 'line_to'].forEach((k) => { if (b[k] != null) S().settings[k] = String(b[k]).trim() || null; });
      const s = S().settings; return { configured: !!(s.line_token && s.line_to), line_token: s.line_token ? s.line_token.slice(0, 4) + '…' : null, line_to: s.line_to ? s.line_to.slice(0, 4) + '…' : null, recent: [] }; })],
    ['POST', /^\/settings\/line\/test$/, (m, b, u) => { need(u, 'admin.users'); fail(422, 'DEMO_ONLY', 'เดโมในเบราว์เซอร์ส่ง LINE จริงไม่ได้ ใช้ได้เมื่อติดตั้งบนเซิร์ฟเวอร์'); }],

    // ---------- import ----------
    ['POST', /^\/import\/products\/rows$/, (m, b, u) => transact(() => {
      need(u, 'import.run');
      const rows = checkRows(b.rows || []), bad = rows.filter((r) => r.errors.length);
      const out = { rows, total: rows.length, errors: bad.length, committed: false };
      if (b.commit) { if (bad.length) fail(422, 'IMPORT_HAS_ERRORS', `มีแถวที่ผิด ${bad.length} แถว แก้ไฟล์ก่อนแล้วลองใหม่`); Object.assign(out, applyRows(rows, u), { committed: true }); }
      return out;
    })],

    // ---------- set-up: warehouses, shelves, categories (same rules as backend core.py) ----------
    ['POST', /^\/categories$/, (m, b, u) => transact(() => {
      need(u, 'product.edit');
      const name = String(b.name || '').trim(); if (!name) fail(422, 'VALIDATION', 'ข้อมูลไม่ถูกต้อง');
      if (S().cats.find((c) => c.name.toLowerCase() === name.toLowerCase())) fail(409, 'DUPLICATE', 'มีหมวดนี้อยู่แล้ว');
      const c = { id: nextId('cats'), name }; S().cats.push(c); audit(u.username, 'create', 'category', c.id, { name }); return c;
    })],
    ['PUT', /^\/categories\/(\d+)$/, (m, b, u) => transact(() => {
      need(u, 'setup.edit');
      const c = S().cats.find((x) => x.id === pathId(m)) || fail(404, 'NOT_FOUND', 'ไม่พบหมวด');
      const name = String(b.name || '').trim(); if (!name) fail(422, 'VALIDATION', 'ข้อมูลไม่ถูกต้อง');
      if (S().cats.find((x) => x.id !== c.id && x.name.toLowerCase() === name.toLowerCase())) fail(409, 'DUPLICATE', 'มีหมวดนี้อยู่แล้ว');
      c.name = name; audit(u.username, 'update', 'category', c.id, { name }); return c;
    })],
    ['DELETE', /^\/categories\/(\d+)$/, (m, b, u) => transact(() => {
      need(u, 'setup.edit');
      const c = S().cats.find((x) => x.id === pathId(m)) || fail(404, 'NOT_FOUND', 'ไม่พบหมวด');
      const used = S().products.filter((p) => p.category_id === c.id).length;
      if (used) fail(409, 'IN_USE', `ยังมีสินค้า ${used} รายการในหมวดนี้ ย้ายสินค้าไปหมวดอื่นก่อน`);
      S().cats.splice(S().cats.indexOf(c), 1); audit(u.username, 'delete', 'category', c.id); return { ok: true };
    })],
    ['POST', /^\/warehouses$/, (m, b, u) => transact(() => {
      need(u, 'setup.edit');
      const code = String(b.code || '').trim().toUpperCase(), name = String(b.name || '').trim();
      if (!/^[A-Z0-9_-]{1,20}$/.test(code) || !name) fail(422, 'VALIDATION', 'ข้อมูลไม่ถูกต้อง');
      if (S().warehouses.find((w) => w.code.toUpperCase() === code)) fail(409, 'DUPLICATE', `รหัสคลัง ${code} มีอยู่แล้ว`);
      const w = { id: nextId('warehouses'), code, name, address: b.address || null, is_active: true };
      S().warehouses.push(w);
      S().locations.push({ id: nextId('locations'), warehouse_id: w.id, code: 'PACK', name: 'จุดแพ็กของ', pick_sequence: 999, zone: null, kind: 'staging', is_active: true });
      audit(u.username, 'create', 'warehouse', w.id, { code }); return w;
    })],
    ['PUT', /^\/warehouses\/(\d+)$/, (m, b, u) => transact(() => {
      need(u, 'setup.edit');
      const w = S().warehouses.find((x) => x.id === pathId(m)) || fail(404, 'NOT_FOUND', 'ไม่พบคลัง');
      if (b.is_active === false) {
        if (S().balances.some((x) => x.qty !== 0 && locOf(x.location_id).warehouse_id === w.id)) fail(409, 'HAS_STOCK', 'ยังมีสินค้าในคลังนี้ โอนย้ายหรือตัดยอดให้หมดก่อนปิดคลัง');
        if (S().warehouses.filter((x) => x.is_active !== false).length <= 1) fail(409, 'LAST_ONE', 'ต้องเหลือคลังที่เปิดใช้งานอย่างน้อย 1 คลัง');
      }
      if (b.name != null) { if (!String(b.name).trim()) fail(422, 'VALIDATION', 'ข้อมูลไม่ถูกต้อง'); w.name = String(b.name).trim(); }
      if ('address' in b) w.address = b.address || null;
      if (b.is_active != null) w.is_active = !!b.is_active;
      audit(u.username, 'update', 'warehouse', w.id, b); return { is_active: true, ...w };
    })],
    ['POST', /^\/warehouses\/(\d+)\/locations$/, (m, b, u) => transact(() => {
      need(u, 'setup.edit');
      const wid = pathId(m); S().warehouses.find((w) => w.id === wid) || fail(404, 'NOT_FOUND', 'ไม่พบคลัง');
      const code = String(b.code || '').trim().toUpperCase();
      if (!/^[A-Z0-9_.-]{1,30}$/.test(code)) fail(422, 'VALIDATION', 'ข้อมูลไม่ถูกต้อง');
      if (b.kind === 'staging') fail(422, 'BAD_KIND', 'จุดแพ็กของมีให้คลังละ 1 จุดอยู่แล้ว');
      if (S().locations.find((l) => l.warehouse_id === wid && l.code.toUpperCase() === code)) fail(409, 'DUPLICATE', `ตำแหน่ง ${code} มีอยู่แล้วในคลังนี้`);
      const loc = { id: nextId('locations'), warehouse_id: wid, code, name: b.name || null, zone: b.zone || null, pick_sequence: +b.pick_sequence || 0, kind: 'bin', is_active: true };
      S().locations.push(loc); audit(u.username, 'create', 'location', loc.id, { code }); return loc;
    })],
    ['PUT', /^\/locations\/(\d+)$/, (m, b, u) => transact(() => {
      need(u, 'setup.edit');
      const loc = S().locations.find((l) => l.id === pathId(m)) || fail(404, 'NOT_FOUND', 'ไม่พบตำแหน่งจัดเก็บ');
      if (b.is_active === false) {
        if (loc.kind === 'staging') fail(409, 'BAD_KIND', 'ปิดจุดแพ็กของไม่ได้');
        if (S().balances.some((x) => x.qty !== 0 && x.location_id === loc.id)) fail(409, 'HAS_STOCK', `ยังมีสินค้าที่ตำแหน่ง ${loc.code} ย้ายของออกก่อนปิดตำแหน่ง`);
      }
      ['name', 'zone'].forEach((k) => { if (k in b) loc[k] = b[k] || null; });
      if (b.pick_sequence != null) loc.pick_sequence = +b.pick_sequence || 0;
      if (b.is_active != null) loc.is_active = !!b.is_active;
      audit(u.username, 'update', 'location', loc.id, b); return { is_active: true, ...loc };
    })],

    // ---------- backup: the demo hands back its own data as JSON (the server gives an Excel file) ----------
    ['GET', /^\/admin\/export$/, (m, b, u) => {
      need(u, 'admin.users');
      const copy = JSON.parse(JSON.stringify(S()));
      copy.users = copy.users.map(({ password, ...x }) => x);
      (copy.requests || []).forEach((r) => { delete r.password; });
      delete copy.settings; delete copy.idem;
      return { demo: true, exported_at: nowIso(), data: copy };
    }],
  );

  window.DemoExtra.IMPORT_LABELS = IMPORT_LABELS;
})();
