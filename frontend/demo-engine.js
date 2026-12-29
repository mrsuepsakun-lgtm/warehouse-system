/* Demo back end that runs inside the browser.
   It answers the same /api/v1 paths as the FastAPI server, with the same rules
   (FEFO then FIFO, no negative stock, draft -> confirmed, cancel by reversal),
   and keeps its data in this browser only. Used for the demo link. */
(function () {
  const KEY = 'wh-demo-v4';   // photos live under KEY + '-img' so the main state stays small
  const PERM_NAMES = {
    'stock.view': 'ดูสินค้าและยอดคงเหลือ', 'product.edit': 'เพิ่ม/แก้สินค้าและราคา', 'cost.view': 'ดูราคาทุน',
    'receipt.create': 'สร้างใบรับเข้า', 'receipt.confirm': 'ยืนยันใบรับเข้า', 'issue.create': 'ขาย/เบิกออก',
    'doc.cancel': 'ยกเลิกเอกสารที่ยืนยันแล้ว', 'transfer.create': 'โอนย้ายสินค้า',
    'count.enter': 'บันทึกยอดตรวจนับ', 'count.manage': 'เปิด/ปิดรอบตรวจนับและปรับยอด',
    'po.create': 'สร้างใบสั่งซื้อ', 'po.approve': 'อนุมัติใบสั่งซื้อ', 'partner.edit': 'แก้ข้อมูลผู้ขายและลูกค้า',
    'so.create': 'สร้างใบสั่งขาย', 'pick.run': 'หยิบ แพ็ก และส่งของ', 'report.view': 'ดูรายงานและตัวชี้วัด',
    'import.run': 'นำเข้าสินค้าจากไฟล์', 'admin.users': 'จัดการผู้ใช้ สิทธิ์ และตั้งค่า', 'audit.view': 'ดู audit log',
    'setup.edit': 'ตั้งค่าคลัง ชั้นวาง และหมวดสินค้า', 'stock.writeoff': 'ตัดของเสียหรือหมดอายุ',
  };
  const NEW_PERMS = ['setup.edit', 'stock.writeoff'];   // added after the first demo; old saved demos get them on load
  const PERMS = Object.keys(PERM_NAMES);
  const ROLES = {
    owner: ['เจ้าของ/แอดมิน', PERMS],
    manager: ['ผู้จัดการ', ['stock.view', 'product.edit', 'cost.view', 'receipt.create', 'receipt.confirm', 'issue.create', 'doc.cancel',
      'transfer.create', 'count.enter', 'count.manage', 'po.create', 'po.approve', 'partner.edit', 'so.create', 'pick.run', 'report.view', 'import.run', 'setup.edit', 'stock.writeoff']],
    staff: ['พนักงานคลัง', ['stock.view', 'receipt.create', 'receipt.confirm', 'issue.create', 'transfer.create', 'count.enter', 'pick.run']],
    sales: ['พนักงานขาย', ['stock.view', 'issue.create', 'so.create']],
    viewer: ['บัญชี/ดูอย่างเดียว', ['stock.view', 'cost.view', 'report.view', 'audit.view']],
  };
  const USERS = [['admin', 'ผู้ดูแลระบบ', 'owner'], ['manager', 'สมชาย ใจดี', 'manager'], ['staff', 'สมหญิง ขยัน', 'staff'],
    ['sales', 'มานะ ขายเก่ง', 'sales'], ['viewer', 'บัญชี ตรวจดี', 'viewer']];
  const UNITS = [['EA', 'ชิ้น'], ['PK', 'แพ็ก'], ['CS', 'ลัง'], ['BAG', 'ถุง'], ['BTL', 'ขวด']];
  const SAMPLE = [
    ['GLU-001', 'กาวแท่ง 8 กรัม (แพ็ก 4)', 'กาวและเทป', 'PK', 42, 55, 30, true],
    ['PEN-001', 'ปากกาเจล 0.5 มม. สีน้ำเงิน', 'ปากกาและดินสอ', 'EA', 11, 15, 48, true],
    ['ART-001', 'ดินน้ำมันไร้สารพิษ 1 กก.', 'อุปกรณ์ศิลปะ', 'BAG', 165, 199, 20, true],
    ['ART-002', 'สีโปสเตอร์ 12 สี (ลัง 6 ชุด)', 'อุปกรณ์ศิลปะ', 'CS', 150, 180, 15, true],
    ['INK-001', 'หมึกเติมอิงค์เจ็ท สีดำ 100 มล.', 'หมึกและอุปกรณ์พิมพ์', 'BTL', 48, 59, 24, true],
    ['OFF-001', 'หนังยางวงเล็ก 500 กรัม', 'อุปกรณ์สำนักงาน', 'BAG', 120, 149, 10, false],
    ['PAP-001', 'กระดาษ A4 80 แกรม (500 แผ่น)', 'กระดาษและสมุด', 'PK', 145, 179, 150, false],
    ['GLU-002', 'กาวน้ำใส 50 มล.', 'กาวและเทป', 'BTL', 28, 35, 24, false],
    ['PEN-002', 'ปากกาลบคำผิด 7 มล.', 'ปากกาและดินสอ', 'EA', 45, 59, 20, true],
    ['PAP-002', 'สมุดปกอ่อน 60 แผ่น (แพ็ก 4)', 'กระดาษและสมุด', 'PK', 52, 65, 15, false],
    ['PEN-003', 'ปากกาลูกลื่น 0.5 มม. น้ำเงิน (แพ็ก 12)', 'ปากกาและดินสอ', 'PK', 60, 79, 120, false],
    ['FIL-001', 'แฟ้มสันกว้าง 2 นิ้ว A4', 'แฟ้มและจัดเก็บเอกสาร', 'EA', 39, 55, 20, false],
  ];

  let S = null;
  const pad = (n, w) => String(n).padStart(w, '0');
  const localDay = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1, 2)}-${pad(d.getDate(), 2)}`;
  const addDays = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return localDay(d); };
  const nowIso = () => { const d = new Date(); return `${localDay(d)}T${pad(d.getHours(), 2)}:${pad(d.getMinutes(), 2)}:${pad(d.getSeconds(), 2)}`; };
  const r2 = (x) => Math.round(x * 1000) / 1000;
  const nextId = (t) => (S.seq[t] = (S.seq[t] || 0) + 1);

  function fail(status, code, message, details) { const e = new Error(message); e.status = status; e.body = { code, message, details: details || {} }; throw e; }

  function save() { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { /* private mode: keep in memory */ } }
  function load() {
    try { const raw = localStorage.getItem(KEY); if (raw) { S = JSON.parse(raw); upgrade(); return; } } catch (e) { }
    seed();
  }
  // a demo saved by an older version: give the built-in roles the permissions added since (same as backend/app/migrate.py)
  // demos saved before the stationery theme: rename the untouched sample rows (ids, stock and history stay)
  const RESTYLE = [["GLU-001", "กาวแท่ง 8 กรัม (แพ็ก 4)", "GLU-001", "กาวแท่ง 8 กรัม (แพ็ก 4)", "กาวและเทป"], ["PEN-001", "ปากกาเจล 0.5 มม. สีน้ำเงิน", "PEN-001", "ปากกาเจล 0.5 มม. สีน้ำเงิน", "ปากกาและดินสอ"], ["ART-001", "ดินน้ำมันไร้สารพิษ 1 กก.", "ART-001", "ดินน้ำมันไร้สารพิษ 1 กก.", "อุปกรณ์ศิลปะ"], ["ART-002", "สีโปสเตอร์ 12 สี (ลัง 6 ชุด)", "ART-002", "สีโปสเตอร์ 12 สี (ลัง 6 ชุด)", "อุปกรณ์ศิลปะ"], ["INK-001", "หมึกเติมอิงค์เจ็ท สีดำ 100 มล.", "INK-001", "หมึกเติมอิงค์เจ็ท สีดำ 100 มล.", "หมึกและอุปกรณ์พิมพ์"], ["OFF-001", "หนังยางวงเล็ก 500 กรัม", "OFF-001", "หนังยางวงเล็ก 500 กรัม", "อุปกรณ์สำนักงาน"], ["PAP-001", "กระดาษ A4 80 แกรม (500 แผ่น)", "PAP-001", "กระดาษ A4 80 แกรม (500 แผ่น)", "กระดาษและสมุด"], ["GLU-002", "กาวน้ำใส 50 มล.", "GLU-002", "กาวน้ำใส 50 มล.", "กาวและเทป"], ["PEN-002", "ปากกาลบคำผิด 7 มล.", "PEN-002", "ปากกาลบคำผิด 7 มล.", "ปากกาและดินสอ"], ["PAP-002", "สมุดปกอ่อน 60 แผ่น (แพ็ก 4)", "PAP-002", "สมุดปกอ่อน 60 แผ่น (แพ็ก 4)", "กระดาษและสมุด"], ["PEN-003", "ปากกาลูกลื่น 0.5 มม. น้ำเงิน (แพ็ก 12)", "PEN-003", "ปากกาลูกลื่น 0.5 มม. น้ำเงิน (แพ็ก 12)", "ปากกาและดินสอ"], ["FIL-001", "แฟ้มสันกว้าง 2 นิ้ว A4", "FIL-001", "แฟ้มสันกว้าง 2 นิ้ว A4", "แฟ้มและจัดเก็บเอกสาร"]];
  const RESTYLE_PARTNERS = [["SUP-01", "บริษัท ปากกาไทย ซัพพลาย จำกัด", "บริษัท ปากกาไทย ซัพพลาย จำกัด"], ["SUP-02", "หจก. กระดาษดีค้าส่ง", "หจก. กระดาษดีค้าส่ง"], ["SUP-03", "บริษัท ศิลป์สยาม อาร์ตซัพพลาย จำกัด", "บริษัท ศิลป์สยาม อาร์ตซัพพลาย จำกัด"], ["SUP-04", "หจก. หมึกพิมพ์และอุปกรณ์สำนักงาน", "หจก. หมึกพิมพ์และอุปกรณ์สำนักงาน"], ["CUS-01", "โรงเรียนบ้านหนองแสง", "โรงเรียนบ้านหนองแสง"], ["CUS-02", "บริษัท นครพนมการบัญชี จำกัด", "บริษัท นครพนมการบัญชี จำกัด"], ["CUS-03", "ร้านถ่ายเอกสารริมโขง", "ร้านถ่ายเอกสารริมโขง"]];
  const OLD_CATS = ["กาวและเทป", "อาหารแห้ง", "ของใช้ในบ้าน", "ของใช้ส่วนตัว", "อุปกรณ์"];
  function upgrade() {
    const known = S.permsKnown || PERMS.filter((c) => !NEW_PERMS.includes(c));
    PERMS.filter((c) => !known.includes(c)).forEach((c) => {
      S.roles.forEach((r) => { if (ROLES[r.code] && ROLES[r.code][1].includes(c) && !r.permissions.includes(c)) r.permissions.push(c); });
    });
    S.permsKnown = PERMS.slice();
    S.products.forEach((p) => { if (!p.packs) p.packs = []; });
    if (!S.theme) {
      for (const [oSku, oName, nSku, nName, nCat] of RESTYLE) {
        const p = S.products.find((x) => x.sku === oSku && x.name === oName);
        if (!p || S.products.some((x) => x.sku === nSku)) continue;
        let c = S.cats.find((x) => x.name === nCat);
        if (!c) { c = { id: nextId('cats'), name: nCat }; S.cats.push(c); }
        Object.assign(p, { sku: nSku, name: nName, category_id: c.id });
      }
      S.cats = S.cats.filter((c) => !OLD_CATS.includes(c.name) || S.products.some((p) => p.category_id === c.id));
      for (const [code, oName, nName] of RESTYLE_PARTNERS) {
        for (const x of [...(S.suppliers || []), ...(S.customers || [])]) if (x.code === code && x.name === oName) x.name = nName;
      }
      S.theme = 'stationery';
    }
  }

  function rng(seed) { let x = seed; return () => (x = (x * 16807) % 2147483647) / 2147483647; }

  function seed() {
    S = { seq: {}, users: [], units: [], cats: [], products: [], warehouses: [], locations: [], lots: [], balances: [],
      moves: [], receipts: [], issues: [], alerts: [], audit: [], docseq: {}, roles: [], idem: {}, settings: {},
      transfers: [], counts: [], suppliers: [], customers: [], pos: [], sos: [], waves: [], theme: 'stationery' };
    Object.entries(ROLES).forEach(([code, [name, perms]]) => S.roles.push({ id: nextId('roles'), code, name, permissions: perms.slice() }));
    S.permsKnown = PERMS.slice();
    USERS.forEach(([u, n, r]) => S.users.push({ id: nextId('users'), username: u, full_name: n, role: r, password: 'demo1234', is_active: true, warehouse_ids: [], created_at: nowIso() }));
    UNITS.forEach(([c, n]) => S.units.push({ id: nextId('units'), code: c, name: n }));
    const rand = rng(7);
    const pick = (arr) => arr[Math.floor(rand() * arr.length)];
    const whs = [['BKK', 'คลังกรุงเทพ'], ['NKP', 'คลังนครพนม'], ['KKN', 'คลังขอนแก่น']];
    whs.forEach(([c, n]) => {
      const w = { id: nextId('warehouses'), code: c, name: n };
      S.warehouses.push(w);
      let i = 0;
      for (const z of 'AB') for (let r = 1; r <= 3; r++) S.locations.push({ id: nextId('locations'), warehouse_id: w.id, code: `${z}-${pad(r, 2)}-01`, pick_sequence: i++, zone: z, kind: 'bin' });
      S.locations.push({ id: nextId('locations'), warehouse_id: w.id, code: 'PACK', name: 'จุดแพ็กของ', pick_sequence: 999, zone: null, kind: 'staging' });
    });
    if (window.DemoExtra) window.DemoExtra.seedPartners();
    SAMPLE.forEach(([sku, name, cat, unit, cost, price, rp, exp], i) => {
      let c = S.cats.find((x) => x.name === cat);
      if (!c) { c = { id: nextId('cats'), name: cat }; S.cats.push(c); }
      const p = { id: nextId('products'), sku, name, category_id: c.id, unit_id: S.units.find((u) => u.code === unit).id,
        cost_price: 0, sale_price: price, reorder_point: rp, reorder_qty: rp * 3, track_lot: exp, track_expiry: exp,
        is_active: true, barcodes: [`885${pad(1000000000 + i * 7919, 10)}`], supplier_id: window.DemoExtra ? window.DemoExtra.supplierFor(cat) : null, packs: [] };
      if (sku === 'PEN-001') p.packs = [{ id: nextId('packs'), unit_id: S.units.find((x) => x.code === 'CS').id, factor: 24, barcode: '18851000000021' }];
      S.products.push(p);
      S.warehouses.forEach((w) => {
        const locs = S.locations.filter((l) => l.warehouse_id === w.id && l.kind === 'bin');
        for (let n = 0; n < 2; n++) {
          const ymd = localDay().replace(/-/g, '').slice(2, 6);
          receive({ product_id: p.id, location_id: pick(locs).id, qty: 10 + Math.floor(rand() * 51), unit_cost: cost,
            lot_no: exp ? `L${ymd}${pad(i, 2)}${n}${w.code}` : null, exp_date: exp ? addDays(pick([12, 25, 60, 120, 240])) : null,
            doc_type: 'OPEN', doc_id: 0, user: 'admin', move_type: 'OPENING' });
        }
        for (let k = 0; k < 3; k++) {
          try { issue({ product_id: p.id, qty: 2 + Math.floor(rand() * 16), warehouse_id: w.id, doc_type: 'OPEN', doc_id: 0, user: 'admin', move_type: 'SALE' }); } catch (e) { }
        }
      });
    });
    // spread the opening history over the past week so the dashboard charts have something to show
    S.moves.forEach((m) => {
      const back = m.qty > 0 ? 5 + Math.floor(rand() * 2) : Math.floor(rand() * 5);
      m.moved_at = `${addDays(-back)}T${pad(8 + Math.floor(rand() * 9), 2)}:${pad(Math.floor(rand() * 60), 2)}:00`;
    });
    save();
  }

  // ---------- stock engine (same rules as backend/app/stock_engine.py) ----------
  const total = (pid) => r2(S.balances.filter((b) => b.product_id === pid).reduce((a, b) => a + b.qty, 0));
  const lotOf = (id) => S.lots.find((l) => l.id === id) || null;
  const locOf = (id) => S.locations.find((l) => l.id === id);
  const prodOf = (id) => S.products.find((p) => p.id === id) || fail(404, 'NOT_FOUND', 'ไม่พบสินค้า');

  function receive({ product_id, location_id, qty, unit_cost, lot_no, mfg_date, exp_date, doc_type, doc_id, user, move_type }) {
    qty = Number(qty); unit_cost = Number(unit_cost || 0);
    if (!(qty > 0)) fail(409, 'BAD_QTY', 'จำนวนต้องมากกว่า 0');
    const p = prodOf(product_id);
    if (!locOf(location_id)) fail(404, 'NOT_FOUND', 'ไม่พบตำแหน่งจัดเก็บ');
    let lot = null;
    if (!lot_no) { if (p.track_lot || p.track_expiry) fail(409, 'LOT_REQUIRED', `สินค้า ${p.sku} ต้องระบุเลขล็อต`); }
    else {
      lot = S.lots.find((l) => l.product_id === p.id && l.lot_no === lot_no);
      if (!lot) {
        if (p.track_expiry && !exp_date) fail(409, 'EXPIRY_REQUIRED', `สินค้า ${p.sku} ต้องระบุวันหมดอายุ`);
        lot = { id: nextId('lots'), product_id: p.id, lot_no, mfg_date: mfg_date || null, exp_date: exp_date || null };
        S.lots.push(lot);
      }
    }
    const old = total(p.id);
    if (old + qty > 0) p.cost_price = r2((old * p.cost_price + qty * unit_cost) / (old + qty));
    let b = S.balances.find((x) => x.product_id === p.id && x.location_id === location_id && x.lot_id === (lot ? lot.id : null));
    if (!b) { b = { id: nextId('balances'), product_id: p.id, location_id, lot_id: lot ? lot.id : null, qty: 0, received_at: nowIso() }; S.balances.push(b); }
    b.qty = r2(b.qty + qty);
    S.moves.push({ id: nextId('moves'), product_id: p.id, location_id, lot_id: b.lot_id, qty, unit_cost, move_type: move_type || 'RECEIPT',
      doc_type, doc_id, balance_after: r2(old + qty), moved_at: nowIso(), user });
  }

  // stock held for open pick waves: "location|lot" -> qty planned but not picked yet
  function waveHolds(product_id, warehouse_id) {
    const out = {};
    (S.waves || []).filter((w) => w.status === 'open' && (!warehouse_id || w.warehouse_id === warehouse_id))
      .forEach((w) => w.tasks.filter((t) => !t.picked && t.product_id === product_id).forEach((t) => { const k = `${t.location_id}|${t.lot_id}`; out[k] = r2((out[k] || 0) + t.qty); }));
    return out;
  }
  // a counter sale may not take stock held for waves or promised to confirmed orders not in a wave yet
  function counterCheck(lines, warehouse_id, verb) {
    const need = {}; lines.forEach((l) => { need[l.product_id] = r2((need[l.product_id] || 0) + Number(l.qty)); });
    Object.entries(need).forEach(([pid, q]) => {
      pid = +pid;
      const shelf = S.balances.filter((b) => b.product_id === pid && locOf(b.location_id).warehouse_id === warehouse_id && locOf(b.location_id).kind === 'bin').reduce((a, b) => a + b.qty, 0);
      // a wave can only hold what is still in that bin (a count may have lowered it since)
      const held = r2(Object.entries(waveHolds(pid, warehouse_id)).reduce((a, [k, x]) => { const [loc, lot] = k.split('|');
        const b = S.balances.find((y) => y.product_id === pid && y.location_id === +loc && String(y.lot_id) === lot); return a + Math.min(x, Math.max(0, b ? b.qty : 0)); }, 0)
        + (S.sos || []).filter((o) => o.status === 'confirmed' && o.warehouse_id === warehouse_id).reduce((a, o) => a + o.lines.filter((l) => l.product_id === pid).reduce((b, l) => b + l.qty, 0), 0));
      const free = r2(shelf - held);
      if (free < q && held > 0) fail(409, 'RESERVED', `${prodOf(pid).name} ${verb || 'ขาย'}ได้อีก ${Math.max(0, free)} เพราะอีก ${held} ถูกจองให้ใบสั่งขายหรือรอบหยิบไว้แล้ว`,
        { product_id: pid, requested: String(q), available: String(Math.max(0, free)), held: String(held) });
    });
  }

  function plan(product_id, qty, warehouse_id, location_id, lot_id, held) {
    qty = Number(qty); held = held || {};
    const rows = S.balances.filter((b) => b.product_id === product_id && b.qty > 0 && (!warehouse_id || locOf(b.location_id).warehouse_id === warehouse_id)
      && (location_id ? b.location_id === location_id : locOf(b.location_id).kind !== 'staging') && (lot_id === undefined || b.lot_id === lot_id));
    rows.sort((a, b) => {
      const ea = (lotOf(a.lot_id) || {}).exp_date || '9999-12-31', eb = (lotOf(b.lot_id) || {}).exp_date || '9999-12-31';
      return ea < eb ? -1 : ea > eb ? 1 : a.received_at < b.received_at ? -1 : a.received_at > b.received_at ? 1 : a.id - b.id;
    });
    const picks = []; let left = qty; let heldHere = 0;
    for (const b of rows) {
      if (left <= 0) break;
      const hold = held[`${b.location_id}|${b.lot_id}`] || 0; heldHere += Math.min(hold, b.qty);
      const take = r2(Math.min(b.qty - hold, left));
      if (take <= 0) continue;
      const lot = lotOf(b.lot_id);
      picks.push({ balance_id: b.id, location_id: b.location_id, location_code: locOf(b.location_id).code, lot_id: b.lot_id,
        lot_no: lot ? lot.lot_no : null, exp_date: lot ? lot.exp_date : null, qty: r2(take) });
      left = r2(left - take);
    }
    if (left > 0) fail(409, 'INSUFFICIENT_STOCK', 'สินค้าคงเหลือไม่พอ' + (heldHere > 0 ? ` (อีก ${r2(heldHere)} ถูกจองให้รอบหยิบที่ยังหยิบไม่เสร็จ)` : ''), { product_id, requested: String(qty), available: String(r2(qty - left)) });
    return picks;
  }

  function issue({ product_id, qty, warehouse_id, doc_type, doc_id, user, move_type, location_id, held, lot_id }) {
    qty = Number(qty);
    if (!(qty > 0)) fail(409, 'BAD_QTY', 'จำนวนต้องมากกว่า 0');
    const p = prodOf(product_id);
    const picks = plan(product_id, qty, warehouse_id, location_id, lot_id, held);
    let t = total(p.id);
    for (const k of picks) {
      const b = S.balances.find((x) => x.id === k.balance_id);
      b.qty = r2(b.qty - k.qty); t = r2(t - k.qty);
      S.moves.push({ id: nextId('moves'), product_id: p.id, location_id: k.location_id, lot_id: k.lot_id, qty: -k.qty, unit_cost: p.cost_price,
        move_type: move_type || 'ISSUE', doc_type, doc_id, balance_after: t, moved_at: nowIso(), user });
    }
    lowStock(p);
  }

  function reverse(doc_type, doc_id, user) {
    const moves = S.moves.filter((m) => m.doc_type === doc_type && m.doc_id === doc_id && m.move_type !== 'REVERSAL');
    for (const m of moves) {
      const b = S.balances.find((x) => x.product_id === m.product_id && x.location_id === m.location_id && x.lot_id === m.lot_id);
      if (m.qty > 0 && (!b || b.qty < m.qty)) fail(409, 'CANNOT_CANCEL', 'ยกเลิกไม่ได้ เพราะสินค้าจากเอกสารนี้ถูกจ่ายออกไปแล้ว');
      if (m.qty > 0 && b.qty - (waveHolds(m.product_id, locOf(m.location_id).warehouse_id)[`${m.location_id}|${m.lot_id}`] || 0) < m.qty)
        fail(409, 'CANNOT_CANCEL', 'ยกเลิกไม่ได้ เพราะสินค้าจากเอกสารนี้ถูกจองให้รอบหยิบอยู่ ยกเลิกรอบหยิบนั้นก่อน');
    }
    for (const m of moves) {
      const b = S.balances.find((x) => x.product_id === m.product_id && x.location_id === m.location_id && x.lot_id === m.lot_id);
      b.qty = r2(b.qty - m.qty);
      S.moves.push({ ...m, id: nextId('moves'), qty: -m.qty, move_type: 'REVERSAL', balance_after: total(m.product_id), moved_at: nowIso(), user });
    }
  }

  function lowStock(p) {
    const t = total(p.id);
    if (p.reorder_point > 0 && t <= p.reorder_point && !S.alerts.find((a) => a.type === 'low_stock' && a.product_id === p.id && !a.is_read)) {
      S.alerts.push({ id: nextId('alerts'), type: 'low_stock', product_id: p.id, message: `${p.name} เหลือ ${t} ต่ำกว่าจุดสั่งซื้อ ${p.reorder_point}`, is_read: false, created_at: nowIso() });
    }
  }

  function scanExpiry() {
    const limit = addDays(30), today = localDay();
    S.balances.filter((b) => b.qty > 0 && b.lot_id).forEach((b) => {
      const lot = lotOf(b.lot_id);
      if (lot.exp_date && lot.exp_date <= limit && !S.alerts.find((a) => a.type === 'near_expiry' && a.lot_id === lot.id && !a.is_read)) {
        const days = Math.round((new Date(lot.exp_date) - new Date(today)) / 864e5);
        const p = prodOf(lot.product_id);
        S.alerts.push({ id: nextId('alerts'), type: 'near_expiry', product_id: p.id, lot_id: lot.id,
          message: `${p.name} ล็อต ${lot.lot_no} ${days < 0 ? 'หมดอายุแล้ว' : `หมดอายุใน ${days} วัน`}`, is_read: false, created_at: nowIso() });
      }
    });
  }

  function docNo(prefix) {
    const y = new Date().getFullYear() + 543, k = `${prefix}-${y}`;
    S.docseq[k] = (S.docseq[k] || 0) + 1;
    return `${prefix}-${y}-${pad(S.docseq[k], 5)}`;
  }
  function audit(user, action, entity, entity_id, after) {
    S.audit.push({ id: nextId('audit'), user_id: (S.users.find((u) => u.username === user) || {}).id, user, action, entity, entity_id, after: after || null, at: nowIso() });
  }

  // ---------- API ----------
  function userFromToken(token) {
    const u = token && S.users.find((x) => `demo-${x.username}` === token);
    if (!u) fail(401, 'NO_TOKEN', 'กรุณาเข้าสู่ระบบ');
    if (u.is_active === false) fail(401, 'BAD_TOKEN', 'กรุณาเข้าสู่ระบบใหม่');
    const r = S.roles.find((x) => x.code === u.role) || { permissions: [], name: u.role };
    return { ...u, perms: r.permissions, role_name: r.name };
  }
  function canWh(u, wid) { return !wid || u.perms.includes('admin.users') || !(u.warehouse_ids || []).length || u.warehouse_ids.includes(+wid); }
  function checkWh(u, ...ids) { ids.forEach((w) => { if (!canWh(u, w)) fail(403, 'FORBIDDEN_WAREHOUSE', 'คุณไม่มีสิทธิ์ใช้คลังนี้'); }); }
  function need(u, code) { if (!u.perms.includes(code)) fail(403, 'FORBIDDEN', 'คุณไม่มีสิทธิ์ทำรายการนี้'); }

  function productOut(p, u) {
    const c = S.cats.find((x) => x.id === p.category_id); const un = S.units.find((x) => x.id === p.unit_id);
    return { id: p.id, sku: p.sku, name: p.name, category: c ? { id: c.id, name: c.name } : null, unit: un, sale_price: p.sale_price,
      cost_price: u.perms.includes('cost.view') ? p.cost_price : null, reorder_point: p.reorder_point, reorder_qty: p.reorder_qty,
      track_lot: p.track_lot, track_expiry: p.track_expiry, is_active: p.is_active, supplier_id: p.supplier_id || null, barcodes: p.barcodes.map((b) => ({ barcode: b })), on_hand: total(p.id), image_ver: p.image_ver || null,
      packs: (p.packs || []).slice().sort((a, b) => a.factor - b.factor).map((k) => ({ ...k, unit: S.units.find((x) => x.id === k.unit_id) })), scanned_pack: null };
  }
  const packCodes = (p) => (p.packs || []).map((k) => k.barcode).filter(Boolean);
  const SKU_RE = /^[A-Za-z0-9][A-Za-z0-9._\/-]{0,49}$/;
  const checkSku = (sku) => { if (!SKU_RE.test(sku || '')) fail(422, 'BAD_SKU', 'รหัส SKU ใช้ได้เฉพาะตัวอักษรอังกฤษ A-Z ตัวเลข 0-9 และ - _ . / ไม่มีภาษาไทยหรือช่องว่าง (ถ้าพิมพ์แล้วเป็นภาษาไทย ให้สลับแป้นเป็นภาษาอังกฤษ)'); };
  function checkCodes(codes, packs, pid) {
    const pc = (packs || []).map((k) => k.barcode).filter(Boolean);
    if ([...codes, ...pc].some((c) => String(c).length > 64)) fail(422, 'VALIDATION', 'บาร์โค้ดยาวได้ไม่เกิน 64 ตัว');
    if (new Set([...codes, ...pc]).size < codes.length + pc.length) fail(409, 'DUPLICATE_BARCODE', 'บาร์โค้ดซ้ำกันในสินค้านี้');
    for (const c of [...codes, ...pc]) { const o = S.products.find((x) => x.id !== pid && (x.barcodes.includes(c) || packCodes(x).includes(c))); if (o) fail(409, 'DUPLICATE_BARCODE', `บาร์โค้ด ${c} ใช้กับสินค้าอื่นแล้ว`); }
  }
  function makePacks(packs, baseUnit) {
    const seen = new Set();
    return (packs || []).map((k) => {
      if (!S.units.find((x) => x.id === +k.unit_id)) fail(422, 'BAD_UNIT', 'ไม่รู้จักหน่วย');
      if (+k.unit_id === baseUnit || seen.has(+k.unit_id)) fail(422, 'BAD_UNIT', 'หน่วยแพ็กต้องไม่ซ้ำกันและไม่ซ้ำกับหน่วยนับหลัก');
      if (!(+k.factor > 1)) fail(422, 'VALIDATION', 'จำนวนต่อแพ็กต้องมากกว่า 1');
      seen.add(+k.unit_id);
      return { id: nextId('packs'), unit_id: +k.unit_id, factor: +k.factor, barcode: k.barcode || null };
    });
  }
  const brief = (pid) => { const p = prodOf(pid); return { id: p.id, sku: p.sku, name: p.name }; };
  // the cost of goods is hidden from people without cost.view
  const receiptOut = (g, u) => ({ ...g, lines: g.lines.map((l) => ({ ...l, unit_cost: !u || u.perms.includes('cost.view') ? l.unit_cost : null, product: brief(l.product_id) })) });
  // a person picks a shelf of the document's warehouse, never the PACK area
  function checkBin(location_id, warehouse_id) {
    const loc = locOf(location_id);
    if (!loc || loc.warehouse_id !== warehouse_id) fail(422, 'BAD_LOCATION', 'ตำแหน่งจัดเก็บต้องอยู่ในคลังของเอกสาร');
    if (loc.kind !== 'bin') fail(422, 'BAD_LOCATION', `ตำแหน่ง ${loc.code} เป็นจุดแพ็กของ ใช้รับหรือย้ายของเข้าไม่ได้`);
    if (loc.is_active === false) fail(422, 'BAD_LOCATION', `ตำแหน่ง ${loc.code} ปิดใช้งานแล้ว`);
  }
  // without cost.view, or with no cost typed, goods come in at today's average cost
  const costFor = (l, u) => (l.unit_cost == null || l.unit_cost === '' || !u.perms.includes('cost.view') ? prodOf(l.product_id).cost_price : +l.unit_cost);
  // a cancelled sale or issue keeps its SALE/ISSUE movement (plus a reversal), so sales figures skip it
  const liveOut = (m) => !(m.doc_type === 'IS' && (S.issues.find((d) => d.id === m.doc_id) || {}).status === 'cancelled');
  const issueOut = (d) => ({ ...d, lines: d.lines.map((l) => ({ ...l, product: brief(l.product_id) })) });

  // sales, internal use, returns to the supplier and write-offs (same rules as backend/app/routers/documents.py)
  const ISSUE_PREFIX = { SALE: 'SO', ISSUE: 'IS', RETURN: 'RS', WRITEOFF: 'WO' };
  const ISSUE_PERM = { RETURN: 'po.create', WRITEOFF: 'stock.writeoff' };
  function newIssue(b, u, status) {
    const type = b.type || 'SALE';
    if (!ISSUE_PREFIX[type]) fail(422, 'VALIDATION', 'ข้อมูลไม่ถูกต้อง');
    if (ISSUE_PERM[type]) need(u, ISSUE_PERM[type]);
    if (type === 'WRITEOFF' && !b.reason) fail(422, 'NEED_REASON', 'เลือกเหตุผลที่ตัดของ');
    if (!b.lines || !b.lines.length) fail(422, 'INVALID', 'ต้องมีสินค้าอย่างน้อย 1 รายการ');
    b.lines.forEach((l) => {
      prodOf(l.product_id);
      if (l.location_id != null || l.lot_id != null) {
        if (type !== 'RETURN' && type !== 'WRITEOFF') fail(422, 'BAD_LINE', 'เลือกล็อตเองได้เฉพาะการคืนผู้ขายและการตัดของเสีย');
        const loc = l.location_id != null && locOf(+l.location_id);
        if (l.location_id != null && (!loc || loc.warehouse_id !== b.warehouse_id || loc.kind !== 'bin')) fail(422, 'BAD_LOCATION', 'ตำแหน่งต้องเป็นชั้นวางในคลังของเอกสาร');
      }
    });
    return { id: nextId('issues'), doc_no: docNo(ISSUE_PREFIX[type]), type, reason: type === 'WRITEOFF' ? b.reason : null, warehouse_id: b.warehouse_id,
      customer_name: b.customer_name || null, note: b.note || null, status, created_at: nowIso(), confirmed_at: status === 'confirmed' ? nowIso() : null,
      lines: b.lines.map((l) => ({ id: nextId('isl'), product_id: l.product_id, qty: +l.qty, unit_price: +l.unit_price || 0,
        lot_id: l.lot_id != null ? +l.lot_id : null, location_id: l.location_id != null ? +l.location_id : null })) };
  }
  function issueLine(d, l, u) {
    const chosen = l.location_id != null || l.lot_id != null;
    issue({ product_id: l.product_id, qty: l.qty, warehouse_id: d.warehouse_id, doc_type: 'IS', doc_id: d.id, user: u.username, move_type: d.type,
      held: waveHolds(l.product_id, d.warehouse_id), location_id: l.location_id || null, lot_id: chosen ? (l.lot_id == null ? null : l.lot_id) : undefined });
  }

  function transact(fn) {
    const backup = JSON.stringify(S);
    try { const out = fn(); save(); return out; } catch (e) { S = JSON.parse(backup); throw e; }
  }

  const routes = [
    ['POST', /^\/auth\/login$/, (m, b) => {
      const u = S.users.find((x) => x.username === String(b.username || '').toLowerCase());
      if (!u) {
        const req = (S.requests || []).find((x) => x.username === String(b.username || '').toLowerCase() && x.status === 'pending');
        if (req && req.password === b.password) fail(403, 'PENDING', 'บัญชีนี้รอผู้ดูแลระบบอนุมัติ ลองเข้าอีกครั้งหลังได้รับอนุมัติ');
      }
      if (!u || b.password !== (u.password || 'demo1234') || u.is_active === false) fail(401, 'BAD_LOGIN', 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง');
      audit(u.username, 'login', 'user', u.id); save();
      return { access_token: `demo-${u.username}`, refresh_token: `demo-${u.username}`, token_type: 'bearer' };
    }],
    ['GET', /^\/auth\/me$/, (m, b, u) => ({ id: u.id, username: u.username, full_name: u.full_name, role: u.role, role_name: u.role_name, permissions: u.perms })],
    ['GET', /^\/units$/, () => S.units],
    ['GET', /^\/categories$/, () => S.cats],
    ['GET', /^\/products$/, (m, b, u, q) => {
      need(u, 'stock.view');
      const s = (q.get('q') || '').toLowerCase();
      let rows = S.products.filter((p) => p.is_active && (!s || p.name.toLowerCase().includes(s) || p.sku.toLowerCase().includes(s) || p.barcodes.includes(s) || packCodes(p).includes(s)));
      rows = rows.sort((a, b) => (a.sku < b.sku ? -1 : 1)).map((p) => productOut(p, u));
      if (q.get('low') === 'true') rows = rows.filter((r) => r.reorder_point > 0 && r.on_hand <= r.reorder_point);
      return rows;
    }],
    ['GET', /^\/products\/by-barcode\/(.+)$/, (m, b, u) => {
      need(u, 'stock.view');
      const code = decodeURIComponent(m[1]);
      let p = S.products.find((x) => x.barcodes.includes(code) || x.sku === code), pack = null;
      if (!p) { p = S.products.find((x) => packCodes(x).includes(code)); pack = p && p.packs.find((k) => k.barcode === code); }
      if (!p) fail(404, 'NOT_FOUND', `ไม่พบสินค้าบาร์โค้ด ${code}`);
      const out = productOut(p, u);
      if (pack) out.scanned_pack = { ...pack, unit: S.units.find((x) => x.id === pack.unit_id) };
      return out;
    }],
    ['GET', /^\/products\/(\d+)$/, (m, b, u) => { need(u, 'stock.view'); return productOut(prodOf(+m[1]), u); }],
    ['POST', /^\/products$/, (m, b, u) => transact(() => {
      need(u, 'product.edit');
      checkSku(b.sku);
      if (S.products.find((p) => p.sku === b.sku)) fail(409, 'DUPLICATE_SKU', `รหัส SKU ${b.sku} มีอยู่แล้ว`);
      checkCodes(b.barcodes || [], b.packs, null);
      const p = { id: nextId('products'), sku: b.sku, name: b.name, category_id: b.category_id || null, unit_id: b.base_unit_id, cost_price: 0,
        sale_price: +b.sale_price || 0, reorder_point: +b.reorder_point || 0, reorder_qty: +b.reorder_qty || 0, track_lot: !!b.track_lot,
        track_expiry: !!b.track_expiry, is_active: true, barcodes: [...new Set(b.barcodes || [])], supplier_id: b.supplier_id || null, packs: makePacks(b.packs, b.base_unit_id) };
      S.products.push(p); audit(u.username, 'create', 'product', p.id, { sku: p.sku, name: p.name });
      return productOut(p, u);
    })],
    ['PUT', /^\/products\/(\d+)$/, (m, b, u) => transact(() => {
      need(u, 'product.edit');
      const p = prodOf(+m[1]);
      const nsku = 'sku' in b ? String(b.sku || '').trim() : p.sku;
      if (nsku !== p.sku) { checkSku(nsku); if (S.products.some((x) => x.sku === nsku && x.id !== p.id)) fail(409, 'DUPLICATE_SKU', `รหัส SKU ${nsku} มีอยู่แล้ว`); }
      checkCodes('barcodes' in b ? b.barcodes : p.barcodes, 'packs' in b ? b.packs : null, p.id);
      p.sku = nsku;
      ['name', 'category_id', 'supplier_id', 'sale_price', 'reorder_point', 'reorder_qty', 'track_lot', 'track_expiry', 'is_active', 'barcodes'].forEach((k) => { if (k in b) p[k] = b[k]; });
      if ('packs' in b) p.packs = makePacks(b.packs, p.unit_id);
      audit(u.username, 'update', 'product', p.id, b);
      return productOut(p, u);
    })],
    ['GET', /^\/warehouses$/, (m, b, u, q) => S.warehouses.filter((w) => canWh(u, w.id) && (w.is_active !== false || (q.get('all') && u.perms.includes('setup.edit')))).map((w) => ({ is_active: true, ...w }))],
    ['GET', /^\/warehouses\/(\d+)\/locations$/, (m, b, u, q) => S.locations.filter((l) => l.warehouse_id === +m[1] && (l.is_active !== false || (q.get('all') && u.perms.includes('setup.edit'))))
      .map((l) => ({ is_active: true, ...l })).sort((a, b) => a.pick_sequence - b.pick_sequence || (a.code < b.code ? -1 : 1))],
    ['GET', /^\/stock$/, (m, b, u, q) => {
      need(u, 'stock.view');
      const pid = +q.get('product_id') || null, wid = +q.get('warehouse_id') || null;
      return S.balances.filter((x) => x.qty !== 0 && (!pid || x.product_id === pid) && (!wid || locOf(x.location_id).warehouse_id === wid))
        .map((x) => { const p = prodOf(x.product_id), l = locOf(x.location_id), w = S.warehouses.find((w) => w.id === l.warehouse_id), lot = lotOf(x.lot_id);
          return { product_id: p.id, sku: p.sku, name: p.name, warehouse_id: w.id, warehouse_code: w.code, location_id: l.id, location_code: l.code, location_kind: l.kind, lot_id: x.lot_id, lot_no: lot ? lot.lot_no : null, exp_date: lot ? lot.exp_date : null, qty: x.qty }; })
        .sort((a, b) => (a.sku + a.location_code < b.sku + b.location_code ? -1 : 1));
    }],
    ['GET', /^\/stock\/card\/(\d+)$/, (m, b, u) => {
      need(u, 'stock.view');
      return S.moves.filter((x) => x.product_id === +m[1]).slice(-100).reverse().map((x) => ({ id: x.id, moved_at: x.moved_at, move_type: x.move_type,
        doc_type: x.doc_type, doc_id: x.doc_id, qty: x.qty, balance_after: x.balance_after, location_code: locOf(x.location_id).code, lot_no: (lotOf(x.lot_id) || {}).lot_no || null }));
    }],
    ['GET', /^\/receipts$/, (m, b, u) => { need(u, 'stock.view'); return S.receipts.filter((g) => canWh(u, g.warehouse_id)).reverse().map((g) => receiptOut(g, u)); }],
    ['POST', /^\/receipts$/, (m, b, u) => transact(() => {
      need(u, 'receipt.create'); checkWh(u, b.warehouse_id);
      if (!b.lines || !b.lines.length) fail(422, 'INVALID', 'ต้องมีสินค้าอย่างน้อย 1 รายการ');
      const ret = b.kind === 'RETURN';
      const g = { id: nextId('receipts'), doc_no: docNo(ret ? 'RT' : 'GR'), kind: ret ? 'RETURN' : 'PURCHASE', warehouse_id: b.warehouse_id, supplier_name: b.supplier_name || null, note: b.note || null,
        status: 'draft', created_at: nowIso(), confirmed_at: null, lines: b.lines.map((l) => { checkBin(l.location_id, b.warehouse_id); return { id: nextId('grl'), ...l, qty: +l.qty, unit_cost: ret ? prodOf(l.product_id).cost_price : costFor(l, u) }; }) };
      S.receipts.push(g); audit(u.username, 'create', 'receipt', g.id, { doc_no: g.doc_no });
      return receiptOut(g, u);
    })],
    ['POST', /^\/receipts\/(\d+)\/confirm$/, (m, b, u) => transact(() => {
      need(u, 'receipt.confirm');
      const g = S.receipts.find((x) => x.id === +m[1]) || fail(404, 'NOT_FOUND', 'ไม่พบใบรับสินค้า');
      checkWh(u, g.warehouse_id);
      if (g.status !== 'draft') fail(409, 'BAD_STATUS', `ใบรับสินค้านี้อยู่ในสถานะ ${g.status} แล้ว`);
      g.lines.forEach((l) => receive({ ...l, doc_type: 'GR', doc_id: g.id, user: u.username, move_type: g.kind === 'RETURN' ? 'RETURN_IN' : 'RECEIPT' }));
      g.status = 'confirmed'; g.confirmed_at = nowIso(); audit(u.username, 'confirm', 'receipt', g.id, { doc_no: g.doc_no });
      return receiptOut(g, u);
    })],
    ['POST', /^\/receipts\/(\d+)\/cancel$/, (m, b, u) => transact(() => {
      need(u, 'doc.cancel');
      const g = S.receipts.find((x) => x.id === +m[1]) || fail(404, 'NOT_FOUND', 'ไม่พบใบรับสินค้า');
      checkWh(u, g.warehouse_id);
      if (g.status === 'cancelled') fail(409, 'BAD_STATUS', 'ใบรับสินค้านี้ถูกยกเลิกแล้ว');
      const was = g.status;
      if (was === 'confirmed') reverse('GR', g.id, u.username);
      g.status = 'cancelled'; audit(u.username, 'cancel', 'receipt', g.id, { doc_no: g.doc_no });
      if (was === 'confirmed' && g.po_id) {   // the PO is open again for what this receipt brought in
        const po = (S.pos || []).find((p) => p.id === g.po_id);
        if (po) {
          g.lines.forEach((l) => { const pl = po.lines.find((x) => x.id === l.po_line_id); if (pl) pl.received_qty = Math.max(0, r2(pl.received_qty - l.qty)); });
          if (po.status !== 'closed') po.status = po.lines.some((x) => x.received_qty > 0) ? 'partial' : 'approved';
          po.received_at = null;
        }
      }
      return receiptOut(g, u);
    })],
    ['GET', /^\/issues$/, (m, b, u) => { need(u, 'stock.view'); return S.issues.slice().reverse().map(issueOut); }],
    ['POST', /^\/issues\/preview-lots$/, (m, b, u) => {
      need(u, 'issue.create');
      return b.lines.map((l) => ({ product_id: l.product_id, picks: plan(l.product_id, l.qty, b.warehouse_id, null, undefined, waveHolds(l.product_id, b.warehouse_id)).map(({ location_code, lot_no, exp_date, qty }) => ({ location_code, lot_no, exp_date, qty })) }));
    }],
    ['POST', /^\/issues$/, (m, b, u) => transact(() => {
      need(u, 'issue.create'); checkWh(u, b.warehouse_id);
      const d = newIssue(b, u, 'draft');
      S.issues.push(d); audit(u.username, 'create', 'issue', d.id, { doc_no: d.doc_no });
      return issueOut(d);
    })],
    ['POST', /^\/issues\/(\d+)\/confirm$/, (m, b, u) => transact(() => {
      need(u, 'issue.create');
      const d = S.issues.find((x) => x.id === +m[1]) || fail(404, 'NOT_FOUND', 'ไม่พบเอกสาร');
      checkWh(u, d.warehouse_id);
      if (d.status !== 'draft') fail(409, 'BAD_STATUS', `เอกสารนี้อยู่ในสถานะ ${d.status} แล้ว`);
      counterCheck(d.lines, d.warehouse_id);
      d.lines.forEach((l) => issueLine(d, l, u));
      d.status = 'confirmed'; d.confirmed_at = nowIso(); audit(u.username, 'confirm', 'issue', d.id, { doc_no: d.doc_no });
      return issueOut(d);
    })],
    ['POST', /^\/issues\/(\d+)\/cancel$/, (m, b, u) => transact(() => {
      need(u, 'doc.cancel');
      const d = S.issues.find((x) => x.id === +m[1]) || fail(404, 'NOT_FOUND', 'ไม่พบเอกสาร');
      checkWh(u, d.warehouse_id);
      if (d.status === 'cancelled') fail(409, 'BAD_STATUS', 'เอกสารนี้ถูกยกเลิกแล้ว');
      if (d.status === 'confirmed') reverse('IS', d.id, u.username);
      d.status = 'cancelled'; audit(u.username, 'cancel', 'issue', d.id, { doc_no: d.doc_no });
      return issueOut(d);
    })],
    ['GET', /^\/alerts$/, (m, b, u) => { need(u, 'stock.view'); scanExpiry(); save(); return S.alerts.filter((a) => !a.is_read).slice().reverse(); }],
    ['POST', /^\/alerts\/(\d+)\/read$/, (m) => transact(() => { const a = S.alerts.find((x) => x.id === +m[1]); if (a) a.is_read = true; return { ok: true }; })],
    ['GET', /^\/dashboard\/summary$/, (m, b, u) => {
      need(u, 'stock.view'); scanExpiry();
      const prods = S.products.filter((p) => p.is_active);
      const value = prods.reduce((a, p) => a + total(p.id) * p.cost_price, 0);
      const soon = addDays(30);
      const near = new Set(S.balances.filter((x) => x.qty > 0 && x.lot_id && (lotOf(x.lot_id).exp_date || '9999') <= soon).map((x) => x.lot_id)).size;
      const days = [...Array(7)].map((_, i) => addDays(i - 6));
      const last7 = days.map((d) => { const ms = S.moves.filter((x) => x.moved_at.slice(0, 10) === d);
        return { day: d, in: r2(ms.filter((x) => x.qty > 0).reduce((a, x) => a + x.qty, 0)), out: r2(ms.filter((x) => x.qty < 0).reduce((a, x) => a - x.qty, 0)) }; });
      return { product_count: prods.length, stock_value: u.perms.includes('cost.view') ? value.toFixed(2) : null,
        low_stock: prods.filter((p) => p.reorder_point > 0 && total(p.id) <= p.reorder_point).length, near_expiry_lots: near,
        unread_alerts: S.alerts.filter((a) => !a.is_read).length, last7, ...charts(prods, u.perms.includes('cost.view')) };
    }],
    ['GET', /^\/audit-logs$/, (m, b, u) => { need(u, 'audit.view'); return S.audit.slice(-200).reverse(); }],
  ];

  const MOVE_LABEL = { OPENING: 'ยอดยกมา', RECEIPT: 'รับเข้า', SALE: 'ขาย', ISSUE: 'เบิก', REVERSAL: 'ยกเลิก', TRANSFER_OUT: 'โอนออก',
    TRANSFER_IN: 'โอนเข้า', ADJUST: 'ปรับยอด', PICK_OUT: 'หยิบออก', PICK_IN: 'เข้าจุดแพ็ก', RETURN_IN: 'ลูกค้าคืน', RETURN: 'คืนผู้ขาย', WRITEOFF: 'ตัดของเสีย' };
  function charts(prods, showValue) {
    const byCat = {};
    prods.forEach((p) => {
      const c = S.cats.find((x) => x.id === p.category_id); const name = c ? c.name : 'ไม่ระบุหมวด';
      const row = byCat[name] || (byCat[name] = { name, qty: 0, value: 0 });
      row.qty += total(p.id); row.value += total(p.id) * p.cost_price;
    });
    const month = addDays(-29); const outs = {};
    S.moves.filter((m) => m.qty < 0 && m.moved_at.slice(0, 10) >= month && (m.move_type === 'SALE' || m.move_type === 'ISSUE') && liveOut(m))
      .forEach((m) => { outs[m.product_id] = (outs[m.product_id] || 0) - m.qty; });
    const watched = prods.filter((p) => p.reorder_point > 0);
    const healthy = watched.filter((p) => total(p.id) > p.reorder_point);
    const name = (id) => (S.products.find((p) => p.id === id) || {}).name || '-';
    return {
      by_category: Object.values(byCat).sort((a, b) => b.qty - a.qty).map((r) => ({ name: r.name, qty: r2(r.qty), value: showValue ? r.value.toFixed(2) : null })),
      top_out: Object.entries(outs).map(([id, q]) => ({ name: name(Number(id)), qty: r2(q) })).sort((a, b) => b.qty - a.qty).slice(0, 5),
      healthy_pct: watched.length ? Math.round(1000 * healthy.length / watched.length) / 10 : 100,
      recent_moves: S.moves.slice().sort((a, b) => String(b.moved_at).localeCompare(String(a.moved_at)) || b.id - a.id).slice(0, 8).map((m) => ({ id: m.id, product: name(m.product_id), qty: m.qty, type: m.move_type, label: MOVE_LABEL[m.move_type] || m.move_type, at: m.moved_at })),
    };
  }

  // pieces that demo-engine-more.js builds on
  window.DemoCore = {
    st: () => S, routes, fail, nextId, nowIso, localDay, addDays, r2, pad, total, lotOf, locOf, prodOf, receive, plan, issue, reverse,
    lowStock, docNo, audit, need, canWh, checkWh, transact, productOut, receiptOut, issueOut, checkBin, costFor, liveOut, waveHolds, counterCheck, save, PERM_NAMES, MOVE_LABEL,
    newIssue, issueLine,
  };

  async function handle(method, path, body, token, headers) {
    if (!S) load();
    const url = new URL(path, 'https://demo.local');
    for (const [verb, re, fn] of routes) {
      const m = url.pathname.match(re);
      if (verb === method && m) {
        const isPublic = /login|signup-open|register/.test(re.source);
        const u = isPublic ? null : userFromToken(token);
        return JSON.parse(JSON.stringify(fn(m, body || {}, u, url.searchParams, headers || {})));
      }
    }
    fail(404, 'NOT_FOUND', `ไม่มี ${method} ${url.pathname}`);
  }

  window.DemoAPI = { handle, reset: () => { seed(); try { localStorage.removeItem(KEY + '-img'); } catch (e) { /* ignore */ } }, users: USERS.map(([u, n, r]) => ({ username: u, full_name: n, role: r, role_name: ROLES[r][0] })) };
  window.DemoCore.load = () => { if (!S) load(); return S; };
})();
