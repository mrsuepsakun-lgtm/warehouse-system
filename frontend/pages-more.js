/* Set-up of warehouses, shelves and categories; customer and supplier returns and write-offs; printable documents and
   barcode labels; and the backup download. */
(function () {
  const { Vue, html, Api, store, can, toast, errText, go, num, money, today, timeTh, dateTh, daysLeft, ProductPicker, ProductImg,
    page, QtyUnit, baseQty, bump, DocList, queuedMsg } = window.WH;
  const { reactive, ref, computed, onMounted, watch, createApp, h } = Vue;
  const demo = Api.mode === 'demo';
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const nowLocal = () => { const d = new Date(); return `${today()}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
  const whName = (id) => (store.warehouses.find((w) => w.id === id) || {}).name || '';

  // ---------- print sheet: shown over the app, printed alone (Save as PDF works from the print dialog) ----------
  const ps = reactive({ open: false, kind: '', data: null, opt: {} });
  function openSheet(kind, data, opt) {
    Object.assign(ps, { open: true, kind, data, opt: opt || {} });
    document.body.classList.add('printing');
  }
  function closeSheet() { ps.open = false; document.body.classList.remove('printing'); }
  window.addEventListener('hashchange', () => { if (ps.open) closeSheet(); });   // a tap on the bottom bar or menu leaves the preview
  function doPrint() { try { window.print(); } catch (e) { toast('เบราว์เซอร์นี้สั่งพิมพ์จากหน้านี้ไม่ได้', true); } }

  function docHtml(d) {
    const hasPrice = !!d.price;
    const rows = d.lines.map((l, i) => `<tr><td class="c">${i + 1}</td><td>${esc(l.sku)}</td><td>${esc(l.name)}</td><td class="n">${esc(num(l.qty))}</td><td>${esc(l.unit || '')}</td>
      ${hasPrice ? `<td class="n">${l.price == null ? '' : esc(money(l.price))}</td><td class="n">${l.price == null ? '' : esc(money(+l.qty * +l.price))}</td>` : ''}</tr>`).join('');
    const extra = (d.extra || []).filter(Boolean).filter((x) => x[1]).map(([k, v]) => `<div><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('');
    return `<div class="doc">
      <div class="doc-head"><div><div class="doc-brand">ระบบคลังสินค้าร้านเครื่องเขียน</div>${extra ? `<div class="doc-meta">${extra}</div>` : ''}</div>
        <div class="doc-title"><h2>${esc(d.title)}</h2><div>เลขที่ <b>${esc(d.doc_no)}</b></div><div>วันที่ ${esc(d.date ? timeTh(d.date) : dateTh(today()))}</div>
          ${d.status ? `<div>สถานะ ${esc(d.status)}</div>` : ''}${window.WH_barcodeSvg(d.doc_no, { height: 34 })}</div></div>
      ${d.party ? `<div class="doc-party"><span>${esc(d.party[0])}</span> <b>${esc(d.party[1] || '-')}</b></div>` : ''}
      <table class="doc-table"><thead><tr><th class="c">#</th><th>รหัส</th><th>สินค้า</th><th class="n">จำนวน</th><th>หน่วย</th>${hasPrice ? '<th class="n">ราคา/หน่วย</th><th class="n">จำนวนเงิน</th>' : ''}</tr></thead>
        <tbody>${rows}</tbody>
        ${hasPrice && d.total != null ? `<tfoot><tr><td colspan="6" class="n"><b>รวมทั้งสิ้น</b></td><td class="n"><b>${esc(money(d.total))}</b></td></tr></tfoot>` : ''}</table>
      ${d.note ? `<div class="doc-note">หมายเหตุ: ${esc(d.note)}</div>` : ''}
      <div class="doc-sign">${(d.sign || ['ผู้ส่ง', 'ผู้รับ']).map((s) => `<div><div class="sign-line"></div><div>(${'.'.repeat(30)})</div><div>${esc(s)}</div><div>วันที่ ......../......../........</div></div>`).join('')}</div>
      <div class="doc-foot">พิมพ์เมื่อ ${esc(timeTh(nowLocal()))}</div></div>`;
  }

  // a label shows the product's own barcode when it has one, so the till or the app can scan it; else the SKU
  const codeOf = (p) => (p.barcodes && p.barcodes[0] ? p.barcodes[0].barcode || p.barcodes[0] : p.sku);
  // Code 128 holds only English letters, digits and symbols; any other code (Thai, for example) prints as a QR code,
  // which the app's camera scanner reads too
  const codeImg = (code, h) => window.WH_barcodeSvg(code, { height: h })
    || (window.WH_qrSvg ? `<div class="qr-wrap">${window.WH_qrSvg(code, { size: h + 30 })}</div>` : '');
  function labelsHtml(items, opt) {
    const cards = [];
    items.forEach((x) => { for (let i = 0; i < (x.copies || 1); i++) cards.push(x); });
    return `<div class="labels ${opt.size === 'big' ? 'big' : ''}">${cards.map((x) => x.loc
      ? `<div class="label loc"><div class="lc">${esc(x.code)}</div>${codeImg(x.code, 40)}<small>${esc(x.wh)}${x.zone ? ' · โซน ' + esc(x.zone) : ''}</small></div>`
      : `<div class="label"><div class="ln">${esc(x.name)}</div><div class="lr"><small>${esc(x.sku)}</small>${opt.price ? `<b>${esc(money(x.sale_price))}</b>` : ''}</div>
          ${codeImg(codeOf(x), 38)}<small class="code">${esc(codeOf(x))}</small></div>`).join('')}</div>`;
  }

  const PrintLayer = {
    setup() {
      return () => (ps.open ? html`<div class="print-layer" role="dialog" aria-label="ตัวอย่างก่อนพิมพ์">
        <div class="print-bar no-print"><b>ตัวอย่างก่อนพิมพ์</b><span class="row"><button class="main" id="print-go" onClick=${doPrint}>พิมพ์ / บันทึก PDF</button><button id="print-close" onClick=${closeSheet}>← กลับ</button></span></div>
        <div class="print-sheet" innerHTML=${ps.kind === 'doc' ? docHtml(ps.data) : labelsHtml(ps.data, ps.opt)}></div></div>` : null);
    },
  };
  const host = document.createElement('div'); host.id = 'print-root'; document.body.appendChild(host);
  createApp(PrintLayer).mount(host);
  window.WH.printDoc = (d) => openSheet('doc', d);
  window.WH.printLabels = (products, opt) => openSheet('labels', products.map((p) => ({ ...p, copies: p.copies || 1 })), opt || { price: true });

  // ---------- set-up ----------
  const Setup = {
    setup() {
      const whs = ref([]), wid = ref(store.wid), locs = ref([]), msg = ref(''), busy = ref(false);
      const nw = reactive({ code: '', name: '', address: '' }), nl = reactive({ code: '', zone: '', name: '' });
      const gen = reactive({ zone: 'A', rows: '1', rowTo: '3', levels: '1', levelTo: '3' });
      const editW = ref(null), editL = ref(null), nc = ref(''), editC = ref(null);
      async function loadWh() {
        whs.value = await Api.get('/warehouses?all=1');
        store.warehouses = await Api.get('/warehouses');
        if (!whs.value.find((w) => w.id === wid.value)) wid.value = (whs.value[0] || {}).id;
      }
      async function loadLocs() { if (wid.value) locs.value = await Api.get(`/warehouses/${wid.value}/locations?all=1`); try { localStorage.removeItem('wh-cache-locs-' + wid.value); } catch (e) { } }
      async function loadCats() { store.cats = await Api.get('/categories'); }
      onMounted(async () => { try { await loadWh(); await loadLocs(); } catch (e) { msg.value = errText(e); } });
      watch(wid, () => loadLocs().catch((e) => (msg.value = errText(e))));
      async function run(fn, ok) { busy.value = true; msg.value = ''; try { await fn(); if (ok) toast(ok); } catch (e) { msg.value = errText(e); } busy.value = false; }
      const addWh = () => run(async () => { const w = await Api.post('/warehouses', { code: nw.code.trim(), name: nw.name.trim(), address: nw.address.trim() || null });
        Object.assign(nw, { code: '', name: '', address: '' }); await loadWh(); wid.value = w.id; }, 'เพิ่มคลังแล้ว');
      const saveWh = (w) => run(async () => { await Api.put('/warehouses/' + w.id, { name: editW.value.name, address: editW.value.address || null }); editW.value = null; await loadWh(); }, 'บันทึกแล้ว');
      const toggleWh = (w) => run(async () => { await Api.put('/warehouses/' + w.id, { is_active: !w.is_active }); await loadWh(); }, w.is_active ? 'ปิดคลังแล้ว' : 'เปิดคลังแล้ว');
      const nextSeq = () => Math.max(0, ...locs.value.filter((l) => l.kind === 'bin').map((l) => l.pick_sequence)) + 10;
      const addLoc = () => run(async () => { await Api.post(`/warehouses/${wid.value}/locations`, { code: nl.code.trim(), zone: nl.zone.trim() || null, name: nl.name.trim() || null, pick_sequence: nextSeq() });
        Object.assign(nl, { code: '', name: '' }); await loadLocs(); }, 'เพิ่มตำแหน่งแล้ว');
      const pad2 = (n) => String(n).padStart(2, '0');
      const genCodes = computed(() => { const out = []; const z = gen.zone.trim().toUpperCase();
        for (let r = +gen.rows; r <= +gen.rowTo && out.length <= 200; r++) for (let v = +gen.levels; v <= +gen.levelTo && out.length <= 200; v++) out.push(`${z}-${pad2(r)}-${pad2(v)}`);
        return z && /^[A-Z0-9]+$/.test(z) ? out : []; });
      const addMany = () => run(async () => {
        const have = new Set(locs.value.map((l) => l.code)); let seq = nextSeq(), made = 0;
        for (const code of genCodes.value) { if (have.has(code)) continue; await Api.post(`/warehouses/${wid.value}/locations`, { code, zone: gen.zone.trim().toUpperCase(), pick_sequence: seq }); seq += 10; made++; }
        await loadLocs(); toast(`เพิ่ม ${made} ตำแหน่ง${genCodes.value.length - made ? ` (มีอยู่แล้ว ${genCodes.value.length - made})` : ''}`);
      });
      const saveLoc = (l) => run(async () => { await Api.put('/locations/' + l.id, { zone: editL.value.zone || null, name: editL.value.name || null, pick_sequence: +editL.value.pick_sequence || 0 }); editL.value = null; await loadLocs(); }, 'บันทึกแล้ว');
      const toggleLoc = (l) => run(async () => { await Api.put('/locations/' + l.id, { is_active: !l.is_active }); await loadLocs(); }, l.is_active ? 'ปิดตำแหน่งแล้ว' : 'เปิดตำแหน่งแล้ว');
      const addCat = () => run(async () => { await Api.post('/categories', { name: nc.value.trim() }); nc.value = ''; await loadCats(); }, 'เพิ่มหมวดแล้ว');
      const saveCat = (c) => run(async () => { await Api.put('/categories/' + c.id, { name: editC.value.name.trim() }); editC.value = null; await loadCats(); }, 'บันทึกแล้ว');
      const delCat = (c) => run(async () => { await Api.del('/categories/' + c.id); await loadCats(); }, 'ลบหมวดแล้ว');
      return () => html`
        <h1>คลัง ชั้นวาง และหมวด</h1>
        ${msg.value ? html`<div class="panel err-text">${msg.value}</div>` : null}
        <div class="panel"><h2>คลังสินค้า</h2>
          <div class="list">${whs.value.map((w) => html`<div class="item">${editW.value && editW.value.id === w.id ? html`<span class="l grid2" style="flex:1">
              <label><span>ชื่อคลัง</span><input id="wh-edit-name" value=${editW.value.name} onInput=${(e) => (editW.value.name = e.target.value)} /></label>
              <label><span>ที่อยู่</span><input id="wh-edit-addr" value=${editW.value.address || ''} onInput=${(e) => (editW.value.address = e.target.value)} /></label></span>
              <span class="r"><button class="link" disabled=${busy.value} onClick=${() => saveWh(w)}>บันทึก</button><button class="link" onClick=${() => (editW.value = null)}>ยกเลิก</button></span>`
            : html`<span class="l"><b>${w.code} · ${w.name}</b><small>${w.address || 'ไม่มีที่อยู่'}</small></span>
              <span class="r">${w.is_active ? html`<span class="badge ok">ใช้งาน</span>` : html`<span class="badge gray">ปิดแล้ว</span>`}<br/>
                <button class="link" onClick=${() => (editW.value = { id: w.id, name: w.name, address: w.address })}>แก้ไข</button>
                <button class="link" disabled=${busy.value} onClick=${() => toggleWh(w)}>${w.is_active ? 'ปิดคลัง' : 'เปิดใช้'}</button></span>`}</div>`)}</div>
          <div class="grid2"><label><span>รหัสคลัง (A-Z 0-9)</span><input id="wh-new-code" value=${nw.code} onInput=${(e) => (nw.code = e.target.value)} placeholder="เช่น UDN" /></label>
            <label><span>ชื่อคลัง</span><input id="wh-new-name" value=${nw.name} onInput=${(e) => (nw.name = e.target.value)} placeholder="เช่น คลังอุดรธานี" /></label>
            <label><span>ที่อยู่</span><input id="wh-new-addr" value=${nw.address} onInput=${(e) => (nw.address = e.target.value)} placeholder="ไม่บังคับ" /></label></div>
          <button class="dark" id="wh-add" disabled=${busy.value || !nw.code.trim() || !nw.name.trim()} onClick=${addWh}>+ เพิ่มคลัง</button>
          <small class="muted">คลังใหม่มีจุดแพ็กของให้เอง ปิดคลังได้เมื่อไม่มีของเหลือ ข้อมูลเก่ายังอยู่ครบ</small></div>

        <div class="panel"><div class="spread"><h2>ชั้นวาง / ตำแหน่งจัดเก็บ</h2>
          <select id="loc-wh" aria-label="เลือกคลัง" value=${wid.value} onChange=${(e) => (wid.value = +e.target.value)} style="max-width:220px">${whs.value.map((w) => html`<option value=${w.id}>${w.name}</option>`)}</select></div>
          <table class="stack"><thead><tr><th>รหัส</th><th>โซน</th><th>ชื่อ</th><th class="n">ลำดับทางเดิน</th><th>สถานะ</th><th></th></tr></thead>
            <tbody>${locs.value.map((l) => editL.value && editL.value.id === l.id ? html`<tr><td><b>${l.code}</b></td>
                <td><input id="loc-edit-zone" aria-label="โซน" value=${editL.value.zone || ''} onInput=${(e) => (editL.value.zone = e.target.value)} /></td>
                <td><input id="loc-edit-name" aria-label="ชื่อ" value=${editL.value.name || ''} onInput=${(e) => (editL.value.name = e.target.value)} /></td>
                <td><input id="loc-edit-seq" aria-label="ลำดับทางเดิน" inputmode="numeric" value=${editL.value.pick_sequence} onInput=${(e) => (editL.value.pick_sequence = e.target.value)} /></td>
                <td></td><td><button class="link" onClick=${() => saveLoc(l)}>บันทึก</button><button class="link" onClick=${() => (editL.value = null)}>ยกเลิก</button></td></tr>`
              : html`<tr><td><b>${l.code}</b></td><td>${l.zone || ''}</td><td>${l.kind === 'staging' ? 'จุดแพ็กของ' : l.name || ''}</td><td class="n">${l.pick_sequence}</td>
                <td>${l.is_active ? 'ใช้งาน' : html`<span class="badge gray">ปิดแล้ว</span>`}</td>
                <td>${l.kind === 'bin' ? html`<button class="link" onClick=${() => (editL.value = { id: l.id, zone: l.zone, name: l.name, pick_sequence: l.pick_sequence })}>แก้ไข</button>
                  <button class="link" disabled=${busy.value} onClick=${() => toggleLoc(l)}>${l.is_active ? 'ปิด' : 'เปิดใช้'}</button>` : null}</td></tr>`)}</tbody></table>
          <div class="grid2"><label><span>รหัสตำแหน่ง</span><input id="loc-new-code" value=${nl.code} onInput=${(e) => (nl.code = e.target.value)} placeholder="เช่น C-01-01" /></label>
            <label><span>โซน</span><input id="loc-new-zone" value=${nl.zone} onInput=${(e) => (nl.zone = e.target.value)} placeholder="เช่น C" /></label>
            <label><span>ชื่อ</span><input id="loc-new-name" value=${nl.name} onInput=${(e) => (nl.name = e.target.value)} placeholder="ไม่บังคับ" /></label></div>
          <div class="row"><button class="dark" id="loc-add" disabled=${busy.value || !nl.code.trim() || !wid.value} onClick=${addLoc}>+ เพิ่มตำแหน่ง</button>
            <button id="loc-labels" onClick=${() => window.WH.printLabels(locs.value.filter((l) => l.kind === 'bin' && l.is_active).map((l) => ({ loc: true, code: l.code, zone: l.zone, wh: whName(wid.value) || (whs.value.find((w) => w.id === wid.value) || {}).name })), { size: 'big' })}>พิมพ์ป้ายชั้นวาง</button></div>
          <details class="gen"><summary>สร้างหลายตำแหน่งในครั้งเดียว</summary>
            <div class="grid2"><label><span>โซน</span><input id="gen-zone" value=${gen.zone} onInput=${(e) => (gen.zone = e.target.value)} /></label>
              <label><span>แถวที่ (จาก–ถึง)</span><span class="row"><input id="gen-row1" inputmode="numeric" value=${gen.rows} onInput=${(e) => (gen.rows = e.target.value)} /><input id="gen-row2" inputmode="numeric" value=${gen.rowTo} onInput=${(e) => (gen.rowTo = e.target.value)} /></span></label>
              <label><span>ชั้นที่ (จาก–ถึง)</span><span class="row"><input id="gen-lv1" inputmode="numeric" value=${gen.levels} onInput=${(e) => (gen.levels = e.target.value)} /><input id="gen-lv2" inputmode="numeric" value=${gen.levelTo} onInput=${(e) => (gen.levelTo = e.target.value)} /></span></label></div>
            <small class="muted">${genCodes.value.length ? `จะได้ ${genCodes.value.length} ตำแหน่ง: ${genCodes.value.slice(0, 4).join(', ')}${genCodes.value.length > 4 ? ' …' : ''}` : 'ใส่โซนเป็นตัวอักษรหรือตัวเลข'}</small>
            <button class="dark" id="gen-add" disabled=${busy.value || !genCodes.value.length || genCodes.value.length > 200} onClick=${addMany}>สร้างตำแหน่ง</button></details></div>

        <div class="panel"><h2>หมวดสินค้า</h2>
          <div class="list">${store.cats.map((c) => html`<div class="item">${editC.value && editC.value.id === c.id
            ? html`<span class="l" style="flex:1"><input id="cat-edit" aria-label="ชื่อหมวด" value=${editC.value.name} onInput=${(e) => (editC.value.name = e.target.value)} /></span>
              <span class="r"><button class="link" onClick=${() => saveCat(c)}>บันทึก</button><button class="link" onClick=${() => (editC.value = null)}>ยกเลิก</button></span>`
            : html`<span class="l"><b>${c.name}</b></span><span class="r"><button class="link" onClick=${() => (editC.value = { id: c.id, name: c.name })}>แก้ชื่อ</button>
              <button class="link" disabled=${busy.value} onClick=${() => delCat(c)}>ลบ</button></span>`}</div>`)}</div>
          <div class="row"><input id="cat-new" aria-label="หมวดใหม่" value=${nc.value} onInput=${(e) => (nc.value = e.target.value)} placeholder="ชื่อหมวดใหม่" style="flex:1" />
            <button class="dark" id="cat-add" disabled=${busy.value || !nc.value.trim()} onClick=${addCat}>+ เพิ่ม</button></div>
          <small class="muted">ลบได้เฉพาะหมวดที่ไม่มีสินค้า</small></div>`;
    },
  };

  // ---------- returns and write-offs ----------
  const REASONS = [['EXPIRED', 'หมดอายุ'], ['DAMAGED', 'เสียหาย'], ['LOST', 'สูญหาย'], ['OTHER', 'อื่น ๆ']];
  const Returns = {
    setup() {
      const tabs = [['customer', 'ลูกค้าคืนของ', 'receipt.create'], ['supplier', 'คืนของให้ผู้ขาย', 'po.create'], ['writeoff', 'ตัดของเสีย', 'stock.writeoff']].filter((t) => can(t[2]));
      const tab = ref((tabs[0] || [])[0]);
      const lines = ref([]), who = ref(''), note = ref(''), reason = ref('DAMAGED'), busy = ref(false), msg = ref('');
      const locs = ref([]), partners = ref([]), recent = ref([]), expired = ref([]), asking = ref(null);
      async function loadLocs() { if (store.wid) locs.value = (await Api.get(`/warehouses/${store.wid}/locations`)).filter((l) => l.kind === 'bin'); }
      async function loadPartners() {
        try { partners.value = tab.value === 'customer' ? await Api.get('/customers') : tab.value === 'supplier' ? await Api.get('/suppliers') : []; } catch (e) { partners.value = []; }
      }
      async function loadExpired() {
        if (tab.value !== 'writeoff' || !store.wid) return;
        try { expired.value = (await Api.get('/stock?warehouse_id=' + store.wid)).filter((b) => b.location_kind === 'bin' && +b.qty > 0 && b.exp_date && daysLeft(b.exp_date) < 0); } catch (e) { expired.value = []; }
      }
      async function loadRecent() {
        try {
          const [g, i] = await Promise.all([Api.get('/receipts'), Api.get('/issues')]);
          recent.value = [...g.filter((d) => d.kind === 'RETURN'), ...i.filter((d) => d.type === 'RETURN' || d.type === 'WRITEOFF')]
            .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).slice(0, 10);
        } catch (e) { }
      }
      onMounted(() => { loadLocs(); loadPartners(); loadRecent(); loadExpired(); });
      watch(() => store.wid, () => { loadLocs(); loadExpired(); lines.value = []; });
      watch(tab, () => { lines.value = []; who.value = ''; note.value = ''; msg.value = ''; loadPartners(); loadExpired(); });
      function add(p) {
        const same = tab.value !== 'customer' || !p.track_expiry ? lines.value.find((l) => l.product.id === p.id) : null;
        if (same) { bump(same, p); return; }
        lines.value.push(reactive({ product: p, qty: '1', location_id: (locs.value[0] || {}).id || '', lot_no: '', exp_date: '' }));
      }
      const ready = computed(() => lines.value.length && lines.value.every((l) => +l.qty > 0 && (tab.value !== 'customer' || (l.location_id && (!l.product.track_expiry || (l.lot_no && l.exp_date))))));
      async function submit() {
        busy.value = true; msg.value = '';
        try {
          let d; const n = lines.value.length;
          if (tab.value === 'customer') {
            const label = `รับคืน ${n} รายการ`;
            d = await Api.send('POST', '/receipts/quick', { warehouse_id: store.wid, kind: 'RETURN', supplier_name: who.value || null, note: note.value || null,
              lines: lines.value.map((l) => ({ product_id: l.product.id, location_id: +l.location_id, qty: baseQty(l), lot_no: l.lot_no || null, exp_date: l.exp_date || null })) }, label);
            if (d.queued) queuedMsg(label); else toast(`รับคืนแล้ว ${d.doc_no}`);
          } else {
            const type = tab.value === 'supplier' ? 'RETURN' : 'WRITEOFF', label = `${type === 'RETURN' ? 'คืนผู้ขาย' : 'ตัดของเสีย'} ${n} รายการ`;
            d = await Api.send('POST', '/issues/quick', { type, reason: type === 'WRITEOFF' ? reason.value : null, warehouse_id: store.wid, customer_name: who.value || null, note: note.value || null,
              lines: lines.value.map((l) => ({ product_id: l.product.id, qty: baseQty(l) })) }, label);
            if (d.queued) queuedMsg(label); else toast(`บันทึกแล้ว ${d.doc_no}`);
          }
          lines.value = []; who.value = ''; note.value = ''; loadRecent(); loadExpired();
        } catch (e) { msg.value = errText(e); }
        busy.value = false;
      }
      async function dropLot(b) {
        busy.value = true; msg.value = '';
        try {
          const d = await Api.post('/issues/quick', { type: 'WRITEOFF', reason: 'EXPIRED', warehouse_id: store.wid, note: `ตัดล็อต ${b.lot_no} ที่หมดอายุ`,
            lines: [{ product_id: b.product_id, qty: b.qty, location_id: b.location_id, lot_id: b.lot_id }] }, { 'Idempotency-Key': 'wo-' + Date.now() + Math.random() });
          toast(`ตัดของหมดอายุแล้ว ${d.doc_no}`); loadExpired(); loadRecent();
        } catch (e) { msg.value = errText(e); }
        busy.value = false; asking.value = null;
      }
      async function dropAll() {
        busy.value = true; msg.value = '';
        try {
          const d = await Api.post('/issues/quick', { type: 'WRITEOFF', reason: 'EXPIRED', warehouse_id: store.wid, note: 'ตัดของหมดอายุทั้งหมดในคลัง',
            lines: expired.value.map((b) => ({ product_id: b.product_id, qty: b.qty, location_id: b.location_id, lot_id: b.lot_id })) }, { 'Idempotency-Key': 'wo-' + Date.now() + Math.random() });
          toast(`ตัดของหมดอายุแล้ว ${d.doc_no}`); loadExpired(); loadRecent();
        } catch (e) { msg.value = errText(e); }
        busy.value = false; asking.value = null;
      }
      async function cancel(d) {
        try { await Api.post(d.supplier_name !== undefined ? `/receipts/${d.id}/cancel` : `/issues/${d.id}/cancel`); toast(`ยกเลิก ${d.doc_no} แล้ว`); loadRecent(); loadExpired(); }
        catch (e) { toast(errText(e), true); }
      }
      const HINT = { customer: 'ของที่ลูกค้าคืนกลับเข้าชั้นวางที่ราคาทุนเฉลี่ยเดิม ถ้าของเสียหาย ให้ตัดทิ้งต่อที่แท็บตัดของเสีย',
        supplier: 'ส่งของคืนผู้ขาย เช่น ของชำรุดหรือส่งผิด ระบบตัดล็อตที่หมดอายุก่อนออกก่อน',
        writeoff: 'ตัดของหมดอายุ เสียหาย หรือสูญหายออกจากสต็อก ทุกครั้งบันทึกเหตุผลไว้ในรายงาน "คืนของและตัดของเสีย"' };
      return () => html`
        <h1>คืนของ / ตัดของเสีย</h1>
        <div class="chips">${tabs.map(([k, l]) => html`<button id=${'rt-tab-' + k} class=${'chip' + (tab.value === k ? ' on' : '')} onClick=${() => (tab.value = k)}>${l}</button>`)}</div>
        ${tab.value === 'writeoff' && expired.value.length ? html`<div class="panel"><div class="spread"><h2>ล็อตที่หมดอายุแล้วในคลังนี้</h2>
            ${asking.value === 'all' ? html`<span class="row"><button class="main" id="rt-drop-all-ok" disabled=${busy.value} onClick=${dropAll}>ยืนยันตัดทั้งหมด</button><button onClick=${() => (asking.value = null)}>ไม่</button></span>`
              : html`<button id="rt-drop-all" onClick=${() => (asking.value = 'all')}>ตัดทิ้งทั้งหมด ${expired.value.length} ล็อต</button>`}</div>
          <div class="list">${expired.value.map((b, i) => html`<div class="item"><span class="l"><b>${b.name}</b><small>ล็อต ${b.lot_no} · หมดอายุ ${dateTh(b.exp_date)} · ${b.location_code}</small></span>
            <span class="r"><span class="qty">${num(b.qty)}</span><br/>${asking.value === i ? html`<button class="link" id=${'rt-drop-ok-' + i} onClick=${() => dropLot(b)}>ยืนยันตัดทิ้ง</button>`
              : html`<button class="link" id=${'rt-drop-' + i} onClick=${() => (asking.value = i)}>ตัดทิ้ง</button>`}</span></div>`)}</div></div>` : null}
        ${tab.value ? html`<div class="panel">
          <div class="muted">${HINT[tab.value]}</div>
          <div class="grid2">
            ${tab.value === 'writeoff' ? html`<label><span>เหตุผล</span><select id="rt-reason" value=${reason.value} onChange=${(e) => (reason.value = e.target.value)}>${REASONS.map(([k, t]) => html`<option value=${k}>${t}</option>`)}</select></label>`
              : html`<label><span>${tab.value === 'customer' ? 'ลูกค้า' : 'ผู้ขาย'}</span><input id="rt-who" list="rt-who-list" value=${who.value} onInput=${(e) => (who.value = e.target.value)} placeholder="พิมพ์หรือเลือก" />
                <datalist id="rt-who-list">${partners.value.map((x) => html`<option value=${x.name}></option>`)}</datalist></label>`}
            <label><span>หมายเหตุ / สาเหตุ</span><input id="rt-note" value=${note.value} onInput=${(e) => (note.value = e.target.value)} placeholder="เช่น กล่องบุบ ส่งผิดรุ่น" /></label>
          </div>
          <${ProductPicker} onPick=${add} />
          <div class="lines">${lines.value.map((l, i) => html`<div class="line">
            <div class="head"><div class="with-img"><${ProductImg} p=${l.product} cls="sm" /><div><b>${l.product.name}</b><br/><small class="muted">${l.product.sku}</small></div></div>
              <button class="link" onClick=${() => lines.value.splice(i, 1)}>ลบ</button></div>
            <div class="grid2"><${QtyUnit} l=${l} id=${'rt-qty-' + i} />
              ${tab.value === 'customer' ? html`<label><span>เก็บที่ตำแหน่ง</span><select id=${'rt-loc-' + i} value=${l.location_id} onChange=${(e) => (l.location_id = e.target.value)}><option value="">เลือก</option>${locs.value.map((c) => html`<option value=${c.id}>${c.code}</option>`)}</select></label>
                ${l.product.track_expiry ? html`<label><span>เลขล็อต</span><input id=${'rt-lot-' + i} value=${l.lot_no} onInput=${(e) => (l.lot_no = e.target.value)} /></label>
                  <label><span>วันหมดอายุ</span><input id=${'rt-exp-' + i} type="date" value=${l.exp_date} onInput=${(e) => (l.exp_date = e.target.value)} /></label>` : null}` : null}
            </div></div>`)}</div>
          ${!lines.value.length ? html`<div class="muted">สแกนหรือค้นหาสินค้าเพื่อเพิ่มรายการ</div>` : null}
          ${msg.value ? html`<div class="err-text">${msg.value}</div>` : null}
          <button class="main" id="rt-submit" disabled=${!ready.value || busy.value} onClick=${submit}>${busy.value ? 'กำลังบันทึก…' : `ยืนยัน${tabs.find((t) => t[0] === tab.value)[1]} ${lines.value.length} รายการ`}</button>
        </div>` : html`<div class="panel muted">ไม่มีสิทธิ์</div>`}
        <${DocList} title="คืนของและตัดของเสียล่าสุด" rows=${recent.value} onCancel=${cancel} />`;
    },
  };

  // ---------- labels ----------
  const Labels = {
    setup() {
      const mode = ref('products'), rows = ref([]), chosen = reactive({}), copies = ref('1'), price = ref(true), filter = ref('all'), q = ref('');
      const locs = ref([]), wid = ref(store.wid), pickedLoc = reactive({});
      async function load() {
        rows.value = await Api.get('/products?size=200' + (filter.value === 'low' ? '&low=true' : ''));
        rows.value.forEach((p) => { if (chosen[p.id] == null) chosen[p.id] = true; });
      }
      async function loadLocs() { if (wid.value) locs.value = (await Api.get(`/warehouses/${wid.value}/locations`)).filter((l) => l.kind === 'bin'); locs.value.forEach((l) => { if (pickedLoc[l.id] == null) pickedLoc[l.id] = true; }); }
      onMounted(() => { load().catch(() => { }); loadLocs().catch(() => { }); });
      watch(filter, () => load().catch(() => { }));
      watch(wid, () => loadLocs().catch(() => { }));
      const shown = computed(() => rows.value.filter((p) => !q.value || (p.name + p.sku).toLowerCase().includes(q.value.toLowerCase())));
      const picked = computed(() => shown.value.filter((p) => chosen[p.id]));
      const printProducts = () => window.WH.printLabels(picked.value.map((p) => ({ ...p, copies: Math.max(1, Math.min(50, +copies.value || 1)) })), { price: price.value });
      const printLocs = () => window.WH.printLabels(locs.value.filter((l) => pickedLoc[l.id]).map((l) => ({ loc: true, code: l.code, zone: l.zone, wh: whName(wid.value) })), { size: 'big' });
      return () => html`
        <h1>พิมพ์ฉลากบาร์โค้ด</h1>
        <div class="chips"><button id="lb-mode-p" class=${'chip' + (mode.value === 'products' ? ' on' : '')} onClick=${() => (mode.value = 'products')}>ฉลากสินค้า</button>
          <button id="lb-mode-l" class=${'chip' + (mode.value === 'locations' ? ' on' : '')} onClick=${() => (mode.value = 'locations')}>ป้ายชั้นวาง</button></div>
        ${mode.value === 'products' ? html`<div class="panel">
          <div class="muted">ฉลากใช้บาร์โค้ดของสินค้า (หรือรหัส SKU ถ้าไม่มี) สแกนด้วยกล้องในระบบหรือเครื่องสแกนได้ พิมพ์บนกระดาษ A4 หรือสติกเกอร์</div>
          <div class="grid2"><label><span>สินค้า</span><select id="lb-filter" value=${filter.value} onChange=${(e) => (filter.value = e.target.value)}><option value="all">ทั้งหมด</option><option value="low">เฉพาะของใกล้หมด</option></select></label>
            <label><span>ค้นหา</span><input id="lb-q" value=${q.value} onInput=${(e) => (q.value = e.target.value)} placeholder="ชื่อหรือ SKU" /></label>
            <label><span>จำนวนดวงต่อสินค้า</span><input id="lb-copies" inputmode="numeric" value=${copies.value} onInput=${(e) => (copies.value = e.target.value)} /></label>
            <label class="row" style="color:var(--ink);align-self:end"><input id="lb-price" type="checkbox" style="width:22px;min-height:22px" checked=${price.value} onChange=${(e) => (price.value = e.target.checked)} /> แสดงราคา</label></div>
          <div class="row"><button class="link" onClick=${() => shown.value.forEach((p) => (chosen[p.id] = true))}>เลือกทั้งหมด</button><button class="link" onClick=${() => shown.value.forEach((p) => (chosen[p.id] = false))}>ไม่เลือกเลย</button></div>
          <div class="list">${shown.value.map((p) => html`<label class="item"><span class="l row"><input type="checkbox" style="width:22px;min-height:22px" checked=${!!chosen[p.id]} onChange=${(e) => (chosen[p.id] = e.target.checked)} />
            <span><b>${p.name}</b><br/><small class="muted">${p.sku} · ${codeOf(p)}</small></span></span><span class="r">${money(p.sale_price)}</span></label>`)}</div>
          <button class="main" id="lb-print" disabled=${!picked.value.length} onClick=${printProducts}>ดูตัวอย่างและพิมพ์ ${picked.value.length} สินค้า</button></div>`
        : html`<div class="panel">
          <div class="muted">ป้ายติดชั้นวาง บอกรหัสตำแหน่งตัวใหญ่พร้อมบาร์โค้ด</div>
          <label><span>คลัง</span><select id="lb-wh" value=${wid.value} onChange=${(e) => (wid.value = +e.target.value)}>${store.warehouses.map((w) => html`<option value=${w.id}>${w.name}</option>`)}</select></label>
          <div class="list">${locs.value.map((l) => html`<label class="item"><span class="l row"><input type="checkbox" style="width:22px;min-height:22px" checked=${!!pickedLoc[l.id]} onChange=${(e) => (pickedLoc[l.id] = e.target.checked)} />
            <b>${l.code}</b></span><span class="r muted">${l.zone ? 'โซน ' + l.zone : ''}</span></label>`)}</div>
          <button class="main" id="lb-print-loc" disabled=${!locs.value.some((l) => pickedLoc[l.id])} onClick=${printLocs}>ดูตัวอย่างและพิมพ์ป้าย</button></div>`}`;
    },
  };

  // ---------- backup ----------
  const Backup = {
    setup() {
      const busy = ref(false), msg = ref('');
      async function download() {
        busy.value = true; msg.value = '';
        const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
        try {
          if (demo) {
            const data = await Api.get('/admin/export');
            Api.saveBlob(new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }), `warehouse-demo-backup-${stamp}.json`);
            toast('ดาวน์โหลดไฟล์สำรองของเดโมแล้ว');
          } else { await Api.download('/admin/export', `warehouse-backup-${stamp}.xlsx`); toast('ดาวน์โหลดไฟล์สำรองข้อมูลแล้ว'); }
        } catch (e) { msg.value = errText(e); }
        busy.value = false;
      }
      return () => html`
        <h1>สำรองข้อมูล</h1>
        <div class="panel">
          <p>ดาวน์โหลดข้อมูลทั้งหมดของระบบเป็นไฟล์ Excel หนึ่งไฟล์ แต่ละตารางอยู่คนละแผ่นงาน เช่น สินค้า ยอดคงเหลือ ความเคลื่อนไหว ใบรับ ใบขาย ใบสั่งซื้อ ผู้ใช้</p>
          <p class="muted">ไม่รวมรูปสินค้า รหัสผ่าน และคีย์ AI/LINE เพื่อความปลอดภัย แนะนำให้ดาวน์โหลดเก็บไว้สัปดาห์ละครั้ง และเก็บไว้ในที่ที่คนอื่นเปิดไม่ได้ เพราะไฟล์มีข้อมูลทั้งร้าน</p>
          ${demo ? html`<p class="muted">ในเดโมจะได้ไฟล์ JSON ของข้อมูลในเครื่องนี้แทน ระบบจริงได้ไฟล์ Excel</p>` : null}
          ${msg.value ? html`<div class="err-text">${msg.value}</div>` : null}
          <button class="main" id="bk-download" disabled=${busy.value} onClick=${download}>${busy.value ? 'กำลังเตรียมไฟล์…' : 'ดาวน์โหลดข้อมูลทั้งหมด'}</button>
        </div>
        <div class="panel"><h2>อัปเดตระบบโดยข้อมูลไม่หาย</h2>
          <div class="muted">เวลาเพิ่มฟีเจอร์ใหม่ ระบบจะเพิ่มตารางและช่องข้อมูลที่ขาดให้เองตอนเปิดเซิร์ฟเวอร์ ข้อมูลเดิมอยู่ครบ ไม่มีการลบหรือสร้างฐานข้อมูลใหม่</div></div>`;
    },
  };

  page((r) => r === 'setup', () => html`<${Setup} />`);
  page((r) => r === 'returns', () => html`<${Returns} />`);
  page((r) => r === 'labels', () => html`<${Labels} />`);
  page((r) => r === 'backup', () => html`<${Backup} />`);
})();
