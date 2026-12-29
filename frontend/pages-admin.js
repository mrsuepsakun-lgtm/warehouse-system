/* Phase 3-4 screens: reports, KPIs, product import, users and roles, LINE settings, and the in-app manual. */
(function () {
  const { Vue, html, Api, store, can, toast, errText, go, num, money, today, timeTh, page, SecHead, Gauge } = window.WH;
  const { reactive, ref, computed, onMounted } = Vue;
  const demo = Api.mode === 'demo';

  function toCsv(rep) {
    const esc = (v) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const lines = [rep.columns.map((c) => esc(c.label)).join(',')];
    rep.rows.forEach((r) => lines.push(rep.columns.map((c) => esc(r[c.key])).join(',')));
    return '\ufeff' + lines.join('\n');
  }

  // ---------- reports ----------
  const Reports = {
    setup() {
      const list = ref([]), kind = ref('stock'), rep = ref(null), err = ref(''), busy = ref(false), printing = ref(false);
      const f = reactive({ warehouse_id: '', date_from: '', date_to: today(), days: 30 });
      const qs = (fmt) => `?format=${fmt}${f.warehouse_id ? '&warehouse_id=' + f.warehouse_id : ''}${f.date_from ? '&date_from=' + f.date_from : ''}${f.date_to ? '&date_to=' + f.date_to : ''}&days=${f.days}`;
      async function run() { busy.value = true; err.value = ''; try { rep.value = await Api.get(`/reports/${kind.value}${qs('json')}`); } catch (e) { err.value = errText(e); rep.value = null; } busy.value = false; }
      onMounted(async () => { try { list.value = await Api.get('/reports'); } catch (e) { err.value = errText(e); } run(); });
      async function excel() {
        const name = `${kind.value}-${today()}`;
        try { if (demo) { Api.saveBlob(new Blob([toCsv(rep.value)], { type: 'text/csv;charset=utf-8' }), name + '.csv'); toast('ดาวน์โหลดไฟล์ CSV แล้ว (เปิดด้วย Excel ได้)'); }
          else { await Api.download(`/reports/${kind.value}${qs('xlsx')}`, name + '.xlsx'); toast('ดาวน์โหลดไฟล์ Excel แล้ว'); } }
        catch (e) { toast('ดาวน์โหลดไม่ได้ในหน้านี้: ' + errText(e), true); }
      }
      async function pdf() {
        if (!demo) { try { await Api.download(`/reports/${kind.value}${qs('pdf')}`, `${kind.value}-${today()}.pdf`); toast('ดาวน์โหลด PDF แล้ว'); return; } catch (e) { toast(errText(e), true); return; } }
        printing.value = true;
        setTimeout(() => { try { window.print(); } catch (e) { toast('เบราว์เซอร์นี้สั่งพิมพ์จากหน้านี้ไม่ได้', true); } }, 100);
      }
      return () => html`
        <div class=${printing.value ? 'print-mode' : ''}>
        <h1 class="no-print">รายงาน</h1>
        <div class="panel no-print"><div class="grid2">
          <label><span>รายงาน</span><select id="rp-kind" value=${kind.value} onChange=${(e) => { kind.value = e.target.value; run(); }}>${list.value.map((r) => html`<option value=${r.key}>${r.title}</option>`)}</select></label>
          <label><span>คลัง</span><select id="rp-wh" value=${f.warehouse_id} onChange=${(e) => { f.warehouse_id = e.target.value; run(); }}><option value="">ทุกคลัง</option>${store.warehouses.map((w) => html`<option value=${w.id}>${w.name}</option>`)}</select></label>
          ${['movements', 'sales'].includes(kind.value) ? html`<label><span>ตั้งแต่</span><input id="rp-from" type="date" value=${f.date_from} onChange=${(e) => { f.date_from = e.target.value; run(); }} /></label>
            <label><span>ถึง</span><input id="rp-to" type="date" value=${f.date_to} onChange=${(e) => { f.date_to = e.target.value; run(); }} /></label>` : null}
          ${kind.value === 'expiry' ? html`<label><span>หมดอายุภายใน (วัน)</span><input id="rp-days" inputmode="numeric" value=${f.days} onChange=${(e) => { f.days = +e.target.value || 30; run(); }} /></label>` : null}
        </div>
        <div class="row"><button class="dark sm" disabled=${!rep.value} onClick=${excel}>${demo ? 'ดาวน์โหลด CSV' : 'ดาวน์โหลด Excel'}</button>
          <button class="sm" disabled=${!rep.value} onClick=${pdf}>${demo ? 'พิมพ์ / บันทึก PDF' : 'ดาวน์โหลด PDF'}</button>
          ${printing.value ? html`<button class="link" onClick=${() => (printing.value = false)}>ออกจากหน้าพิมพ์</button>` : null}</div>
        ${demo ? html`<div class="muted">เดโมสร้างไฟล์จากข้อมูลในเครื่อง เมื่อติดตั้งบนเซิร์ฟเวอร์จะได้ไฟล์ Excel (.xlsx) และ PDF ภาษาไทยจากระบบโดยตรง</div>` : null}</div>
        ${err.value ? html`<div class="panel err-text">${err.value}</div>` : null}
        ${busy.value && !rep.value ? html`<div class="panel muted">กำลังโหลด…</div>` : null}
        ${rep.value ? html`<div class="panel report">
          <div class="spread"><h2>${rep.value.title}</h2><span class="muted">${today()}</span></div>
          <div class="sec"><div class="stats" style="margin-inline-start:0">${Object.entries(rep.value.summary || {}).map(([k, v]) => html`<span>${k}: <b>${isNaN(+v) || String(v).includes('%') ? v : num(v)}</b></span>`)}</div></div>
          <div class="scroll"><table class="stack"><thead><tr>${rep.value.columns.map((c) => html`<th class=${c.num ? 'n' : ''}>${c.label}</th>`)}</tr></thead>
            <tbody>${rep.value.rows.slice(0, 500).map((r) => html`<tr>${rep.value.columns.map((c) => html`<td class=${c.num ? 'n' : ''}>${c.num && r[c.key] != null && !String(r[c.key]).includes('%') ? num(r[c.key]) : r[c.key]}</td>`)}</tr>`)}</tbody></table></div>
          ${rep.value.rows.length > 500 ? html`<div class="muted">แสดง 500 แถวแรกจาก ${rep.value.rows.length} แถว ดาวน์โหลดไฟล์เพื่อดูทั้งหมด</div>` : null}
          ${!rep.value.rows.length ? html`<div class="muted">ไม่มีข้อมูลในช่วงนี้</div>` : null}</div>` : null}
        </div>`;
    },
  };

  const Kpis = {
    setup() {
      const k = ref(null), err = ref('');
      onMounted(async () => { try { k.value = await Api.get('/kpis' + (store.wid ? `?warehouse_id=${store.wid}` : '')); } catch (e) { err.value = errText(e); } });
      const pct = (v) => (v == null ? 'ยังไม่มีข้อมูล' : v + '%');
      return () => {
        if (err.value) return html`<div class="panel err-text">${err.value}</div>`;
        if (!k.value) return html`<div class="panel muted">กำลังโหลด…</div>`;
        const x = k.value;
        return html`<h1>ตัวชี้วัด 30 วันล่าสุด</h1><div class="muted">เฉพาะคลังที่เลือกอยู่ด้านบน</div>
          <div class="kpis">
            <div class="kpi"><small>อัตราหมุนเวียนสินค้า</small><b>${x.turnover}</b><span>รอบต่อปี (คิดจาก 30 วัน)</span></div>
            <div class="kpi"><small>ความแม่นยำสต็อก</small><b>${pct(x.count_accuracy)}</b><span>จากรอบตรวจนับที่ปิดแล้ว</span></div>
            <div class="kpi"><small>ผู้ขายส่งทันกำหนด</small><b>${pct(x.po_on_time)}</b><span>ใบสั่งซื้อที่รับครบแล้ว</span></div>
            <div class=${'kpi' + (x.orders_late ? ' hot' : '')}><small>ใบสั่งขายเลยกำหนด</small><b>${x.orders_late}</b><span>ส่งแล้ว ${x.orders_shipped}/${x.orders_total} ใบ</span></div>
          </div>
          <div class="charts">
            <div class="card">${SecHead('kpi', 'อัตราส่งของสำเร็จ', null)}${x.ship_rate == null ? html`<div class="muted center" style="padding:28px 0">ยังไม่มีใบสั่งขายที่ยืนยัน</div>` : Gauge(x.ship_rate, 'ส่งของสำเร็จ')}<div class="muted center">ใบสั่งขายที่ส่งแล้วจากที่ยืนยัน</div></div>
            <div class="card wide">${SecHead('low', 'ของจะหมดในกี่วัน (เรียงจากน้อยไปมาก)', null)}
              <table class="stack"><thead><tr><th>สินค้า</th><th class="n">คงเหลือ</th><th class="n">ออกเฉลี่ย/วัน</th><th class="n">พอขายอีก</th></tr></thead>
                <tbody>${x.days_cover.filter((c) => c.days_cover != null).map((c) => html`<tr><td>${c.name}</td><td class="n">${num(c.on_hand)}</td><td class="n">${c.daily_out}</td>
                  <td class="n"><b class=${c.days_cover < 7 ? 'err-text' : ''}>${c.days_cover} วัน</b></td></tr>`)}</tbody></table></div>
            ${x.dead_stock.length ? html`<div class="card wide">${SecHead('stock', 'ของที่ไม่เคลื่อนไหวใน 30 วัน', null)}<div class="list">${x.dead_stock.map((c) => html`<div class="item"><span class="l"><b>${c.name}</b><small>${c.sku}</small></span><span class="r">${num(c.on_hand)}</span></div>`)}</div></div>` : null}
            ${x.inventory_value != null ? html`<div class="card"><small class="muted">มูลค่าสต็อก</small><b class="qty">${money(x.inventory_value)}</b><small class="muted">ต้นทุนขาย 30 วัน ${money(x.cogs_30d)}</small></div>` : null}
          </div>`;
      };
    },
  };

  // ---------- import ----------
  const SAMPLE_CSV = 'รหัส SKU*,ชื่อสินค้า*,หมวด,หน่วย (รหัส)*,ราคาขาย,จุดสั่งซื้อ,จำนวนสั่งต่อครั้ง,มีวันหมดอายุ (ใช่/ไม่),บาร์โค้ด,รหัสผู้ขาย\n'
    + 'MKR-001,ปากกาเคมี 2 หัว สีดำ,ปากกาและดินสอ,EA,25,24,72,ใช่,8850000100017,SUP-01\n'
    + 'MKR-002,ปากกาเน้นข้อความ สีเหลือง,ปากกาและดินสอ,EA,29,24,72,ใช่,8850000100024,SUP-01\n'
    + 'TAP-001,เทปใส 1 นิ้ว (แพ็ก 6),กาวและเทป,PK,45,20,60,ไม่,8850000100031,SUP-01\n'
    + 'ERR-001,ตัวอย่างแถวที่ผิด,ทดสอบ,XYZ,abc,,,,,\n';

  function parseCsv(text) {
    const rows = []; let row = [], cell = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) { if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch; }
      else if (ch === '"') q = true; else if (ch === ',') { row.push(cell); cell = ''; }
      else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
      else cell += ch;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    const head = (rows.shift() || []).map((x) => x.replace(/^\ufeff/, '').trim());
    return rows.filter((r) => r.some((x) => x.trim())).map((r) => Object.fromEntries(head.map((h2, i) => [h2, r[i] || ''])));
  }

  const Import = {
    setup() {
      const result = ref(null), busy = ref(false), msg = ref(''), source = ref(null);
      async function check(raw, file) {
        busy.value = true; msg.value = '';
        try { result.value = file ? await Api.upload('/import/products', file) : await Api.post('/import/products/rows', { rows: raw, commit: false }); source.value = { raw, file }; }
        catch (e) { msg.value = errText(e); result.value = null; }
        busy.value = false;
      }
      async function onFile(e) {
        const file = e.target.files && e.target.files[0]; if (!file) return;
        if (!demo) return check(null, file);
        if (!/\.csv$/i.test(file.name)) { msg.value = 'เดโมรับไฟล์ .csv (ในระบบจริงรับ .xlsx ได้ด้วย) บันทึกจาก Excel เป็น CSV UTF-8 แล้วลองใหม่'; return; }
        check(parseCsv(await file.text()));
      }
      async function commit() {
        busy.value = true; msg.value = '';
        try {
          const s = source.value;
          const r = s.file ? await (async () => { const fd = s.file; return Api.upload('/import/products?commit=true', fd); })() : await Api.post('/import/products/rows', { rows: s.raw, commit: true });
          toast(`นำเข้าแล้ว เพิ่มใหม่ ${r.added} แก้ไข ${r.updated} รายการ`); result.value = null; source.value = null;
          Api.getCached('/products?size=200', 'wh-cache-products').catch(() => { });
        } catch (e) { msg.value = errText(e); }
        busy.value = false;
      }
      async function template() {
        try { if (demo) { Api.saveBlob(new Blob(['\ufeff' + SAMPLE_CSV.split('\n')[0] + '\n'], { type: 'text/csv;charset=utf-8' }), 'product-import-template.csv'); }
          else await Api.download('/import/products/template', 'product-import-template.xlsx'); }
        catch (e) { toast('ดาวน์โหลดไม่ได้ในหน้านี้: ' + errText(e), true); }
      }
      return () => html`
        <h1>นำเข้าสินค้าจากไฟล์</h1>
        <div class="panel">${SecHead('upload', 'ขั้นตอน', null)}
          <ol class="steps"><li>ดาวน์โหลดแบบฟอร์ม แล้วกรอกสินค้า 1 แถวต่อ 1 รายการ</li><li>เลือกไฟล์ ระบบจะตรวจทุกแถวก่อน ยังไม่บันทึก</li><li>ถ้าไม่มีแถวที่ผิด กดยืนยันนำเข้า (SKU ที่มีอยู่แล้วจะถูกแก้ไข)</li></ol>
          <div class="row"><button class="sm" onClick=${template}>ดาวน์โหลดแบบฟอร์ม</button>
            <label class="filebtn"><input id="imp-file" type="file" accept=${demo ? '.csv,text/csv' : '.xlsx,.csv'} onChange=${onFile} /><span>เลือกไฟล์ ${demo ? '.csv' : '.xlsx / .csv'}</span></label>
            <button class="sm" onClick=${() => check(parseCsv(SAMPLE_CSV))}>ลองกับข้อมูลตัวอย่าง</button></div>
          <div class="muted">รหัสหน่วยที่ใช้ได้: ${store.units.map((u) => `${u.code} (${u.name})`).join(', ')}</div>
          ${msg.value ? html`<div class="err-text">${msg.value}</div>` : null}</div>
        ${result.value ? html`<div class="panel">
          <div class="spread"><h2>ผลการตรวจ ${result.value.total} แถว</h2>${result.value.errors ? html`<span class="badge">ผิด ${result.value.errors} แถว</span>` : html`<span class="badge ok">ถูกทั้งหมด</span>`}</div>
          <div class="list">${result.value.rows.map((r) => html`<div class="item"><span class="l"><b>แถว ${r.row}: ${r.sku || '-'} ${r.name}</b>
            <small>${r.unit} · ราคา ${num(r.sale_price)} · จุดสั่งซื้อ ${num(r.reorder_point)}${r.track_expiry ? ' · มีวันหมดอายุ' : ''}${r.barcode ? ' · ' + r.barcode : ''}</small>
            ${r.errors.length ? html`<small class="err-text">${r.errors.join(' · ')}</small>` : null}</span>
            <span class="r"><span class=${'badge ' + (r.errors.length ? '' : r.action === 'เพิ่มใหม่' ? 'ok' : 'gray')}>${r.errors.length ? 'ผิด' : r.action}</span></span></div>`)}</div>
          ${result.value.errors ? html`<div class="muted">แก้แถวที่ผิดในไฟล์ แล้วเลือกไฟล์ใหม่อีกครั้ง</div>` : null}
          <button class="main" disabled=${busy.value || !!result.value.errors} onClick=${commit}>ยืนยันนำเข้า ${result.value.total} รายการ</button></div>` : null}`;
    },
  };

  // ---------- users & roles ----------
  const Users = {
    setup() {
      const users = ref([]), roles = ref([]), perms = ref([]), reqs = ref([]), signup = ref(true), tab = ref('users'), editU = ref(null), editR = ref(null), msg = ref('');
      const pick = reactive({});   // request id -> { role_id, warehouse_ids }
      async function load() { try { [users.value, roles.value, perms.value, reqs.value, signup.value] = await Promise.all([Api.get('/users'), Api.get('/roles'), Api.get('/permissions'), Api.get('/account-requests'), Api.get('/settings/signup').then((x) => x.open)]); if (reqs.value.length && tab.value === 'users' && !load.seen) { tab.value = 'requests'; } load.seen = true; } catch (e) { msg.value = errText(e); } }
      const pickOf = (q) => pick[q.id] || (pick[q.id] = reactive({ role_id: (roles.value.find((r) => r.code === 'staff') || roles.value[0] || {}).id, warehouse_ids: [] }));
      async function approve(q) { msg.value = ''; const p = pickOf(q); try { await Api.post(`/account-requests/${q.id}/approve`, { role_id: +p.role_id, warehouse_ids: p.warehouse_ids }); toast(`อนุมัติ ${q.full_name} แล้ว`); load(); } catch (e) { msg.value = errText(e); } }
      async function reject(q) { msg.value = ''; try { await Api.post(`/account-requests/${q.id}/reject`); toast('ปฏิเสธคำขอแล้ว'); load(); } catch (e) { msg.value = errText(e); } }
      async function setSignup(v) { try { signup.value = (await Api.put('/settings/signup', { open: v })).open; toast(v ? 'เปิดรับคำขอเปิดบัญชีแล้ว' : 'ปิดรับคำขอเปิดบัญชีแล้ว'); } catch (e) { msg.value = errText(e); } }
      const permNames = (rid) => { const r = roles.value.find((x) => x.id === +rid); return r ? r.permissions.map((c) => (perms.value.find((p) => p.code === c) || {}).name || c).join(', ') : ''; };
      onMounted(load);
      async function saveUser(e) {
        e.preventDefault(); msg.value = '';
        const u = editU.value;
        try {
          if (u.id) { const body = { full_name: u.full_name, role_id: +u.role_id, is_active: u.is_active, warehouse_ids: u.warehouse_ids }; if (u.password) body.password = u.password; await Api.put('/users/' + u.id, body); }
          else await Api.post('/users', { username: u.username, full_name: u.full_name, role_id: +u.role_id, password: u.password, warehouse_ids: u.warehouse_ids });
          toast('บันทึกผู้ใช้แล้ว'); editU.value = null; load();
        } catch (err) { msg.value = errText(err); }
      }
      async function saveRole(e) {
        e.preventDefault(); msg.value = '';
        const r = editR.value;
        try { if (r.id) await Api.put('/roles/' + r.id, { name: r.name, permissions: r.permissions }); else await Api.post('/roles', { code: r.code, name: r.name, permissions: r.permissions });
          toast('บันทึกบทบาทแล้ว'); editR.value = null; load(); } catch (err) { msg.value = errText(err); }
      }
      async function delRole(r) { try { await Api.del('/roles/' + r.id); toast('ลบบทบาทแล้ว'); editR.value = null; load(); } catch (e) { msg.value = errText(e); } }
      const toggle = (arr, v) => { const i = arr.indexOf(v); if (i >= 0) arr.splice(i, 1); else arr.push(v); };
      const whName = (id) => (store.warehouses.find((w) => w.id === id) || {}).name || id;
      return () => html`
        <h1>ผู้ใช้และสิทธิ์</h1>
        <div class="row seg-tabs"><button class=${tab.value === 'users' ? 'dark sm' : 'sm'} onClick=${() => (tab.value = 'users')}>ผู้ใช้ (${users.value.length})</button>
          <button class=${tab.value === 'requests' ? 'dark sm' : 'sm'} id="tab-requests" onClick=${() => (tab.value = 'requests')}>คำขอเปิดบัญชี${reqs.value.length ? ` (${reqs.value.length})` : ''}</button>
          <button class=${tab.value === 'roles' ? 'dark sm' : 'sm'} onClick=${() => (tab.value = 'roles')}>บทบาทและสิทธิ์ (${roles.value.length})</button></div>
        ${msg.value ? html`<div class="panel err-text">${msg.value}</div>` : null}
        ${tab.value === 'requests' ? html`
          <div class="panel"><label class="row" style="color:var(--ink)"><input id="signup-open" type="checkbox" style="width:22px;min-height:22px" checked=${signup.value} onChange=${(e) => setSignup(e.target.checked)} /> ให้พนักงานขอเปิดบัญชีเองจากหน้าเข้าสู่ระบบ</label>
            <div class="muted">คำขอจะยังเข้าใช้ไม่ได้ จนกว่าคุณจะอนุมัติและเลือกบทบาทกับคลังให้</div></div>
          ${!reqs.value.length ? html`<div class="panel muted">ยังไม่มีคำขอที่รออนุมัติ</div>` : null}
          ${reqs.value.map((q) => { const p = pickOf(q); return html`<div class="panel req-card">
            <div class="spread"><div><b>${q.full_name}</b><div class="muted">${q.username} · ขอเมื่อ ${timeTh(q.created_at)}</div>${q.note ? html`<div>${q.note}</div>` : null}</div></div>
            <label><span>บทบาท</span><select id=${'rq-role-' + q.id} value=${p.role_id} onChange=${(e) => (p.role_id = +e.target.value)}>${roles.value.map((r) => html`<option value=${r.id}>${r.name}</option>`)}</select></label>
            <div class="muted">สิทธิ์ของบทบาทนี้: ${permNames(p.role_id) || '-'}</div>
            <div><b>คลังที่ใช้ได้</b> <small class="muted">ไม่เลือกเลย = ใช้ได้ทุกคลัง</small></div>
            <div class="row">${store.warehouses.map((w) => html`<label class="chip"><input type="checkbox" checked=${p.warehouse_ids.includes(w.id)} onChange=${() => toggle(p.warehouse_ids, w.id)} />${w.name}</label>`)}</div>
            <div class="row"><button class="main" id=${'rq-ok-' + q.id} onClick=${() => approve(q)}>อนุมัติ</button><button id=${'rq-no-' + q.id} onClick=${() => reject(q)}>ปฏิเสธ</button></div></div>`; })}`
        : tab.value === 'users' ? html`
          ${editU.value ? html`<form class="panel" onSubmit=${saveUser}><h2>${editU.value.id ? 'แก้ไขผู้ใช้' : 'เพิ่มผู้ใช้'}</h2><div class="grid2">
              ${editU.value.id ? html`<label><span>ชื่อผู้ใช้</span><input disabled value=${editU.value.username} /></label>` : field(editU.value, 'username', 'ชื่อผู้ใช้ (a-z 0-9)', 'us-name', { required: true, autocapitalize: 'none' })}
              ${field(editU.value, 'full_name', 'ชื่อ-นามสกุล', 'us-full', { required: true })}
              <label><span>บทบาท</span><select id="us-role" value=${editU.value.role_id} onChange=${(e) => (editU.value.role_id = +e.target.value)}>${roles.value.map((r) => html`<option value=${r.id}>${r.name}</option>`)}</select></label>
              ${field(editU.value, 'password', editU.value.id ? 'ตั้งรหัสผ่านใหม่ (เว้นว่างถ้าไม่เปลี่ยน)' : 'รหัสผ่าน (อย่างน้อย 8 ตัว)', 'us-pass', { type: 'password', autocomplete: 'new-password', required: !editU.value.id })}</div>
            <div><b>คลังที่ใช้ได้</b> <small class="muted">ไม่เลือกเลย = ใช้ได้ทุกคลัง</small></div>
            <div class="row">${store.warehouses.map((w) => html`<label class="chip"><input type="checkbox" checked=${editU.value.warehouse_ids.includes(w.id)} onChange=${() => toggle(editU.value.warehouse_ids, w.id)} />${w.name}</label>`)}</div>
            ${editU.value.id ? html`<label class="row" style="color:var(--ink)"><input type="checkbox" style="width:22px;min-height:22px" checked=${editU.value.is_active} onChange=${(e) => (editU.value.is_active = e.target.checked)} /> เปิดใช้งานบัญชีนี้</label>` : null}
            <div class="row"><button class="main">บันทึก</button><button type="button" onClick=${() => (editU.value = null)}>ยกเลิก</button></div></form>`
          : html`<button class="main" onClick=${() => (editU.value = reactive({ username: '', full_name: '', role_id: (roles.value.find((r) => r.code === 'staff') || roles.value[0] || {}).id, password: '', warehouse_ids: [], is_active: true }))}>+ เพิ่มผู้ใช้</button>`}
          <div class="list">${users.value.map((u) => html`<div class="item"><span class="l"><b>${u.full_name}</b><small>${u.username} · ${u.role}${u.warehouse_ids.length ? ' · ' + u.warehouse_ids.map(whName).join(', ') : ' · ทุกคลัง'}</small></span>
            <span class="r">${u.is_active ? null : html`<span class="badge gray">ปิดใช้งาน</span>`}<button class="link" onClick=${() => (editU.value = reactive({ ...u, password: '', warehouse_ids: [...u.warehouse_ids] }))}>แก้ไข</button></span></div>`)}</div>`
        : html`
          ${editR.value ? html`<form class="panel" onSubmit=${saveRole}><h2>${editR.value.id ? 'แก้ไขบทบาท' : 'เพิ่มบทบาท'}</h2><div class="grid2">
              ${editR.value.id ? html`<label><span>รหัส</span><input disabled value=${editR.value.code} /></label>` : field(editR.value, 'code', 'รหัส (a-z 0-9 _)', 'ro-code', { required: true, autocapitalize: 'none' })}
              ${field(editR.value, 'name', 'ชื่อบทบาท', 'ro-name', { required: true })}</div>
            <div class="perm-grid">${perms.value.map((p) => html`<label class="chip"><input type="checkbox" checked=${editR.value.permissions.includes(p.code)} onChange=${() => toggle(editR.value.permissions, p.code)} />${p.name}</label>`)}</div>
            <div class="row"><button class="main">บันทึก</button><button type="button" onClick=${() => (editR.value = null)}>ยกเลิก</button>
              ${editR.value.id && !editR.value.users ? html`<button type="button" class="link" onClick=${() => delRole(editR.value)}>ลบบทบาทนี้</button>` : null}</div></form>`
          : html`<button class="main" onClick=${() => (editR.value = reactive({ code: '', name: '', permissions: ['stock.view'] }))}>+ เพิ่มบทบาท</button>`}
          <div class="list">${roles.value.map((r) => html`<div class="item"><span class="l"><b>${r.name}</b><small>${r.code} · ${r.users} คน · ${r.permissions.length} สิทธิ์</small></span>
            <span class="r"><button class="link" onClick=${() => (editR.value = reactive({ ...r, permissions: [...r.permissions] }))}>แก้ไข</button></span></div>`)}</div>`}`;
    },
  };
  const field = (obj, k, label, id, attrs = {}) => html`<label><span>${label}</span><input id=${id} value=${obj[k] == null ? '' : obj[k]} onInput=${(e) => (obj[k] = e.target.value)} ...${attrs} /></label>`;

  // ---------- LINE settings ----------
  const Settings = {
    setup() {
      const s = ref(null), f = reactive({ line_token: '', line_to: '' }), msg = ref('');
      onMounted(async () => { try { s.value = await Api.get('/settings/line'); } catch (e) { msg.value = errText(e); } });
      async function save(e) { e.preventDefault(); try { s.value = await Api.put('/settings/line', { line_token: f.line_token || null, line_to: f.line_to || null }); f.line_token = ''; f.line_to = ''; toast('บันทึกแล้ว'); } catch (err) { msg.value = errText(err); } }
      async function test() { try { await Api.post('/settings/line/test'); toast('ส่งข้อความทดสอบเข้า LINE แล้ว'); } catch (e) { toast(errText(e), true); } }
      return () => html`<h1>ตั้งค่า LINE และ AI</h1>
        <div class="panel">${SecHead('bell', 'สถานะ', null)}
          ${s.value ? html`<div>${s.value.configured ? html`<span class="badge ok">ตั้งค่าแล้ว</span> token ${s.value.line_token} · ส่งถึง ${s.value.line_to}` : html`<span class="badge gray">ยังไม่ได้ตั้งค่า</span>`}</div>` : null}
          <div class="muted">เมื่อมีของใกล้หมดหรือล็อตใกล้หมดอายุ ระบบจะส่งข้อความเข้า LINE ใช้บัญชี LINE Official Account แบบฟรี (LINE Notify ปิดบริการแล้วตั้งแต่ปี 2025)</div>
          <ol class="steps"><li>สร้าง Messaging API channel ที่ developers.line.biz (ฟรี)</li><li>ออก Channel access token (long-lived) แล้ววางด้านล่าง</li>
            <li>เพิ่มบอทเป็นเพื่อนหรือเชิญเข้ากลุ่ม แล้วใส่ User ID หรือ Group ID ที่จะรับข้อความ</li></ol>
          <form onSubmit=${save} style="display:grid;gap:12px"><div class="grid2">
            <label><span>Channel access token</span><input id="ln-token" type="password" autocomplete="off" value=${f.line_token} onInput=${(e) => (f.line_token = e.target.value)} placeholder="วางเพื่อเปลี่ยน" /></label>
            <label><span>ส่งถึง (User ID / Group ID)</span><input id="ln-to" value=${f.line_to} onInput=${(e) => (f.line_to = e.target.value)} placeholder="U… หรือ C…" /></label></div>
            ${msg.value ? html`<div class="err-text">${msg.value}</div>` : null}
            <div class="row"><button class="main">บันทึก</button><button type="button" onClick=${test}>ส่งข้อความทดสอบ</button></div></form>
          ${demo ? html`<div class="muted">เดโมในเบราว์เซอร์ส่ง LINE จริงไม่ได้ ใช้ได้เมื่อติดตั้งบนเซิร์ฟเวอร์</div>` : null}</div>
        <${AISettings} />`;
    },
  };

  // ---------- AI model for the assistant ----------
  const AISettings = {
    setup() {
      const s = ref(null), f = reactive({ provider: 'gemini', model: '', base_url: '', api_key: '', enabled: false }), msg = ref(''), busy = ref(false), testMsg = ref('');
      function fill(v) { s.value = v; Object.assign(f, { provider: v.provider, model: v.model, base_url: v.base_url, api_key: '', enabled: v.enabled }); }
      onMounted(async () => { try { fill(await Api.get('/settings/ai')); } catch (e) { msg.value = errText(e); } });
      function choose(k) {
        const p = (s.value.presets || []).find((x) => x.key === k) || {};
        Object.assign(f, { provider: k, model: p.model || '', base_url: p.base_url || '' });
      }
      async function save(e) {
        e.preventDefault(); busy.value = true; msg.value = '';
        const preset = (s.value.presets || []).find((x) => x.key === f.provider) || {};
        try {
          fill(await Api.put('/settings/ai', { provider: f.provider, model: f.model || null,
            base_url: f.provider === 'custom' ? (f.base_url || null) : (f.base_url && f.base_url !== preset.base_url ? f.base_url : null),
            api_key: f.api_key || null, enabled: f.enabled }));
          toast('บันทึกการตั้งค่า AI แล้ว');
        } catch (err) { msg.value = errText(err); }
        busy.value = false;
      }
      async function test() {
        testMsg.value = 'กำลังทดสอบ…';
        try { const r = await Api.post('/settings/ai/test'); testMsg.value = `ใช้งานได้ (${r.model}) ตอบว่า: ${r.reply}`; } catch (e) { testMsg.value = errText(e); }
      }
      return () => html`<div class="panel" id="ai-settings">${SecHead('chat', 'ผู้ช่วย AI', null)}
        ${s.value ? html`<div>${s.value.enabled && s.value.api_key ? html`<span class="badge ok">เปิดใช้ AI แล้ว</span> ${s.value.model} · คีย์ ${s.value.api_key}` : html`<span class="badge gray">ยังไม่เปิด AI</span> ผู้ช่วยยังตอบได้จากข้อมูลในระบบ แต่สรุปข้อความยาวไม่ได้`}</div>` : null}
        <div class="muted">แนะนำ Google Gemini แผนฟรี: ขอคีย์ได้ที่ aistudio.google.com (กด Get API key) ไม่ต้องใส่บัตร ภาษาไทยดี ทางเลือกฟรีอื่น: Typhoon (โมเดลภาษาไทย ขอคีย์ที่ opentyphoon.ai), Groq, OpenRouter</div>
        <div class="muted">เมื่อเปิดใช้ คำถามและข้อมูลคลังที่เกี่ยวกับคำถามจะถูกส่งไปยังผู้ให้บริการ AI ที่เลือก แผนฟรีบางเจ้านำข้อมูลไปพัฒนาบริการได้ อย่าใช้กับข้อมูลลับ</div>
        ${s.value ? html`<form onSubmit=${save} style="display:grid;gap:12px"><div class="grid2">
          <label><span>ผู้ให้บริการ</span><select id="ai-provider" value=${f.provider} onChange=${(e) => choose(e.target.value)}>
            ${(s.value.presets || []).map((p) => html`<option value=${p.key}>${p.label}</option>`)}</select></label>
          <label><span>โมเดล</span><input id="ai-model" value=${f.model} onInput=${(e) => (f.model = e.target.value)} /></label>
          ${f.provider === 'custom' ? html`<label><span>ที่อยู่ API (https://…/v1)</span><input id="ai-base" value=${f.base_url} onInput=${(e) => (f.base_url = e.target.value)} /></label>` : null}
          <label><span>API key</span><input id="ai-key" type="password" autocomplete="off" value=${f.api_key} onInput=${(e) => (f.api_key = e.target.value)} placeholder=${s.value.api_key ? 'วางเพื่อเปลี่ยน' : 'วางคีย์ที่นี่'} /></label>
          </div>
          <label class="row" style="color:var(--ink)"><input id="ai-on" type="checkbox" style="width:22px;min-height:22px" checked=${f.enabled} onChange=${(e) => (f.enabled = e.target.checked)} /> เปิดใช้ AI ตอบคำถามและสรุป</label>
          ${msg.value ? html`<div class="err-text">${msg.value}</div>` : null}
          <div class="row"><button class="main" disabled=${busy.value}>บันทึก</button><button type="button" onClick=${test}>ทดสอบ AI</button></div>
          ${testMsg.value ? html`<div class="muted">${testMsg.value}</div>` : null}</form>` : null}
      </div>`;
    },
  };

  // ---------- manual ----------
  const SECTIONS = [
    ['เริ่มต้น', ['เข้าสู่ระบบด้วยชื่อผู้ใช้ที่ผู้ดูแลสร้างให้ เมนูจะแสดงเฉพาะสิ่งที่บทบาทของคุณทำได้', 'เลือกคลังที่มุมบนขวาก่อนทำรายการ ทุกเอกสารจะใช้คลังนี้',
      'บนมือถือ แตะชื่อหน้าด้านบนเพื่อเปิดเมนูทั้งหมด แถบล่างมี หน้าแรก ค้นหา แจ้งเตือน และโปรไฟล์',
      'เมนู "ผู้ช่วย AI" ถามเรื่องสต็อก ยอดขาย ของใกล้หมด วันหมดอายุ ใบสั่งซื้อ/ขาย หรือวิธีใช้ระบบเป็นภาษาไทยได้ ผู้ช่วยอ่านข้อมูลอย่างเดียว ไม่ทำรายการแทน']],
    ['รับสินค้าเข้า', ['สแกนบาร์โค้ดหรือพิมพ์ชื่อสินค้า ระบบแนะนำตำแหน่งเก็บให้ (ที่มีสินค้านี้อยู่แล้ว หรือที่ว่างใกล้สุด)', 'สินค้าที่มีวันหมดอายุต้องใส่เลขล็อตและวันหมดอายุ',
      'ถ้าสั่งซื้อไว้ ให้รับจากหน้าใบสั่งซื้อแทน ระบบจะนับยอดค้างรับให้และไม่ให้รับเกิน']],
    ['ขายและเบิก', ['ขายหน้าร้าน: สแกนสินค้า ระบบแสดงว่าจะหยิบล็อตไหน (หมดอายุก่อนออกก่อน) ก่อนกดยืนยัน', 'ขายส่ง: สร้างใบสั่งขาย กดยืนยัน (ระบบตรวจว่าของพอ) แล้วไปหยิบที่หน้า "หยิบ แพ็ก ส่งของ"',
      'รวมหลายใบสั่งขายเป็นรอบหยิบเดียว ระบบเรียงจุดหยิบตามทางเดิน กด "หยิบแล้ว" ทีละจุด แล้วแพ็กและยืนยันส่ง สต็อกจะตัดตอนส่ง']],
    ['โอนย้ายและตรวจนับ', ['โอนย้าย: เลือกคลังปลายทาง สินค้า และตำแหน่ง ล็อตจะติดไปกับของ ยกเลิกได้ถ้าของยังอยู่ที่ปลายทาง',
      'ตรวจนับ: ผู้จัดการเปิดรอบ (ทั้งคลังหรือรายโซน) พนักงานกรอกจำนวนที่เห็นจริงโดยไม่เห็นยอดในระบบ', 'ผู้จัดการปิดรอบเพื่อปรับยอด ทุกการปรับบันทึกในบัตรคุมสินค้า']],
    ['คืนของและตัดของเสีย', ['ลูกค้าคืนของ: เลือกสินค้า จำนวน และชั้นวางที่จะเก็บ ของกลับเข้าสต็อกที่ราคาทุนเฉลี่ยเดิม',
      'คืนของให้ผู้ขาย: ใช้กับของชำรุดหรือส่งผิด สต็อกลดตามล็อตที่หมดอายุก่อน', 'ตัดของเสีย: เลือกเหตุผล (หมดอายุ เสียหาย สูญหาย) ล็อตที่หมดอายุแล้วมีปุ่มตัดทิ้งให้กดได้เลย']],
    ['หน่วยแพ็กและฉลาก', ['ตั้งหน่วยแพ็กในหน้าแก้ไขสินค้า เช่น 1 ลัง = 24 ชิ้น แล้วรับหรือขายเป็นลังได้ ระบบแปลงเป็นชิ้นให้เอง สแกนบาร์โค้ดลังก็ได้',
      'พิมพ์ฉลากบาร์โค้ดสินค้าและป้ายชั้นวางได้ที่เมนู "พิมพ์ฉลากบาร์โค้ด" ใบสั่งซื้อ ใบส่งของ และเอกสารทุกใบมีปุ่มพิมพ์ บันทึกเป็น PDF ได้จากหน้าต่างพิมพ์']],
    ['รายงานและตัวชี้วัด', ['เลือกรายงาน กรองคลังหรือช่วงวันที่ แล้วดาวน์โหลด Excel หรือ PDF', 'ตัวชี้วัดแสดงอัตราหมุนเวียน ความแม่นยำสต็อก การส่งของทันเวลา และของที่จะหมดในไม่กี่วัน']],
    ['ไม่มีอินเทอร์เน็ต', ['รับเข้า ขาย/เบิก โอนย้าย และยอดตรวจนับ บันทึกได้ตอนออฟไลน์ ระบบเก็บในเครื่องแล้วส่งเองเมื่อออนไลน์', 'แถบด้านบนบอกจำนวนรายการที่รอส่ง ดูรายละเอียดได้ที่หน้าโปรไฟล์',
      'แต่ละรายการมีรหัสเฉพาะ ส่งซ้ำกี่ครั้งเซิร์ฟเวอร์ก็บันทึกครั้งเดียว']],
    ['ผู้ดูแลระบบ', ['เพิ่มผู้ใช้ กำหนดบทบาท และจำกัดคลังที่ใช้ได้ที่หน้า "ผู้ใช้และสิทธิ์"', 'สร้างบทบาทใหม่และติ๊กสิทธิ์ทีละข้อได้ เช่น คนนับสต็อกที่นับได้อย่างเดียว',
      'นำเข้าสินค้าจากไฟล์ Excel/CSV ตรวจทุกแถวก่อนบันทึก', 'ตั้งค่า LINE เพื่อรับแจ้งเตือนของใกล้หมดและใกล้หมดอายุ',
      'เพิ่มคลัง ชั้นวาง และหมวดสินค้าเองได้ที่เมนู "คลัง ชั้นวาง และหมวด" สร้างชั้นวางหลายช่องได้ในครั้งเดียว', 'ดาวน์โหลดข้อมูลทั้งหมดเป็นไฟล์ Excel ได้ที่เมนู "สำรองข้อมูล" ควรเก็บไว้สัปดาห์ละครั้ง']],
  ];
  window.WH_HELP = SECTIONS;   // the demo assistant answers "how do I…" questions from these
  const Help = { setup() { return () => html`<h1>คู่มือการใช้งาน</h1>
    ${SECTIONS.map(([t, items]) => html`<div class="panel"><h2>${t}</h2><ul class="steps">${items.map((i) => html`<li>${i}</li>`)}</ul></div>`)}
    <div class="muted">คู่มือฉบับเต็มอยู่ในไฟล์ docs/MANUAL.md ของโปรเจกต์</div>`; } };

  page((r) => r === 'reports' && can('report.view'), () => html`<${Reports} />`);
  page((r) => r === 'kpis' && can('report.view'), () => html`<${Kpis} />`);
  page((r) => r === 'import' && can('import.run'), () => html`<${Import} />`);
  page((r) => r === 'users' && can('admin.users'), () => html`<${Users} />`);
  page((r) => r === 'settings' && can('admin.users'), () => html`<${Settings} />`);
  page((r) => r === 'help', () => html`<${Help} />`);
})();
