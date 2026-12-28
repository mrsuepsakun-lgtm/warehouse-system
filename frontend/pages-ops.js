/* Phase 2 screens: transfers and stock counts. */
(function () {
  const { Vue, html, Api, store, can, toast, errText, go, num, timeTh, dateTh, ProductPicker, ProductImg, page, queuedMsg, SecHead } = window.WH;
  const { reactive, ref, computed, onMounted, watch } = Vue;
  const ST = { draft: ['ร่าง', 'gray'], confirmed: ['ยืนยันแล้ว', 'ok'], cancelled: ['ยกเลิก', ''], open: ['กำลังนับ', 'gray'], posted: ['ปิดรอบแล้ว', 'ok'] };
  const badge = (st) => html`<span class=${'badge ' + (ST[st] || ['', ''])[1]}>${(ST[st] || [st])[0]}</span>`;
  const locsOf = async (wid) => (await Api.getCached(`/warehouses/${wid}/locations`, 'wh-cache-locs-' + wid)).filter((l) => l.kind !== 'staging');

  // ---------- transfers ----------
  const Transfers = {
    setup() {
      const rows = ref([]), lines = ref([]), toWid = ref(store.wid), fromLocs = ref([]), toLocs = ref([]), note = ref(''), busy = ref(false), msg = ref(''), asking = ref(null);
      async function load() { try { rows.value = await Api.get('/transfers'); } catch (e) { } }
      async function loadLocs() { try { fromLocs.value = await locsOf(store.wid); toLocs.value = await locsOf(toWid.value || store.wid); } catch (e) { } }
      onMounted(() => { load(); loadLocs(); });
      watch(() => [store.wid, toWid.value], () => { loadLocs(); lines.value.forEach((l) => { l.to = ''; l.from = ''; }); });
      function add(p) { lines.value.push(reactive({ product: p, qty: '1', from: '', to: '' })); }
      const ready = computed(() => lines.value.length && lines.value.every((l) => +l.qty > 0 && l.to && String(l.from) !== String(l.to)));
      async function submit() {
        busy.value = true; msg.value = '';
        const label = `โอนย้าย ${lines.value.length} รายการ`;
        try {
          const t = await Api.send('POST', '/transfers?confirm=true', { from_warehouse_id: store.wid, to_warehouse_id: +toWid.value, note: note.value || null,
            lines: lines.value.map((l) => ({ product_id: l.product.id, qty: l.qty, from_location_id: l.from ? +l.from : null, to_location_id: +l.to })) }, label);
          if (t.queued) queuedMsg(label); else toast(`โอนย้ายแล้ว ${t.doc_no}`);
          lines.value = []; note.value = ''; load();
        } catch (e) { msg.value = errText(e); }
        busy.value = false;
      }
      async function cancel(t) { try { await Api.post(`/transfers/${t.id}/cancel`); toast(`ยกเลิก ${t.doc_no} แล้ว`); load(); } catch (e) { toast(errText(e), true); } }
      return () => html`
        <h1>โอนย้ายสินค้า</h1>
        ${can('transfer.create') ? html`<div class="panel">
          <div class="muted">ย้ายของจากคลังที่เลือกด้านบน (${(store.warehouses.find((w) => w.id === store.wid) || {}).name || ''}) ไปชั้นวางอื่นหรือคลังอื่น ล็อตและวันหมดอายุจะติดไปกับของ</div>
          <div class="grid2"><label><span>คลังปลายทาง</span><select id="tr-to-wh" value=${toWid.value} onChange=${(e) => (toWid.value = +e.target.value)}>
            ${store.warehouses.map((w) => html`<option value=${w.id}>${w.name}${w.id === store.wid ? ' (คลังเดียวกัน: ย้ายชั้นวาง)' : ''}</option>`)}</select></label>
            <label><span>หมายเหตุ</span><input id="tr-note" value=${note.value} onInput=${(e) => (note.value = e.target.value)} placeholder="ไม่บังคับ" /></label></div>
          <${ProductPicker} onPick=${add} />
          <div class="lines">${lines.value.map((l, i) => html`<div class="line">
            <div class="head"><div class="with-img"><${ProductImg} p=${l.product} cls="sm" /><div><b>${l.product.name}</b><br/><small class="muted">${l.product.sku}</small></div></div><button class="link" onClick=${() => lines.value.splice(i, 1)}>ลบ</button></div>
            <div class="grid2">
              <label><span>จำนวน (${l.product.unit.name})</span><input id=${'tr-qty-' + i} inputmode="decimal" value=${l.qty} onInput=${(e) => (l.qty = e.target.value)} /></label>
              <label><span>จากตำแหน่ง</span><select id=${'tr-from-' + i} value=${l.from} onChange=${(e) => (l.from = e.target.value)}><option value="">อัตโนมัติ (หมดอายุก่อนออกก่อน)</option>${fromLocs.value.map((c) => html`<option value=${c.id}>${c.code}</option>`)}</select></label>
              <label><span>ไปตำแหน่ง</span><select id=${'tr-to-' + i} value=${l.to} onChange=${(e) => (l.to = e.target.value)}><option value="">เลือก</option>${toLocs.value.map((c) => html`<option value=${c.id}>${c.code}</option>`)}</select></label>
            </div></div>`)}</div>
          ${!lines.value.length ? html`<div class="muted">สแกนหรือค้นหาสินค้าที่จะย้าย</div>` : null}
          ${msg.value ? html`<div class="err-text">${msg.value}</div>` : null}
          <button class="dark" disabled=${!ready.value || busy.value} onClick=${submit}>${busy.value ? 'กำลังบันทึก…' : `ยืนยันโอนย้าย ${lines.value.length} รายการ`}</button>
        </div>` : null}
        <div class="panel"><h2>ใบโอนย้ายล่าสุด</h2><div class="list">${rows.value.map((t) => html`<div class="item">
          <span class="l"><b>${t.doc_no}</b><small>${timeTh(t.created_at)} · ${t.from_warehouse} → ${t.to_warehouse}</small>
            <small>${t.lines.slice(0, 2).map((l) => `${l.name} × ${num(l.qty)} (${l.from_location} → ${l.to_location})`).join(', ')}${t.lines.length > 2 ? ' …' : ''}</small></span>
          <span class="r">${badge(t.status)}<br/>${can('doc.cancel') && t.status === 'confirmed' ? (asking.value === t.id
            ? html`<button class="link" onClick=${() => { asking.value = null; cancel(t); }}>ยืนยันยกเลิก</button>`
            : html`<button class="link" onClick=${() => (asking.value = t.id)}>ยกเลิก</button>`) : null}</span></div>`)}
          ${!rows.value.length ? html`<div class="muted">ยังไม่มีใบโอนย้าย</div>` : null}</div></div>`;
    },
  };

  // ---------- counts ----------
  const Counts = {
    setup() {
      const rows = ref([]), zone = ref(''), busy = ref(false), msg = ref('');
      async function load() { try { rows.value = await Api.get('/counts'); } catch (e) { msg.value = errText(e); } }
      onMounted(load);
      async function open() {
        busy.value = true; msg.value = '';
        try { const c = await Api.post('/counts', { warehouse_id: store.wid, zone: zone.value || null }); toast(`เปิดรอบนับ ${c.doc_no} แล้ว`); go('count-' + c.id); }
        catch (e) { msg.value = errText(e); }
        busy.value = false;
      }
      return () => html`
        <h1>ตรวจนับสต็อก</h1>
        ${can('count.manage') ? html`<div class="panel">${SecHead('count', 'เปิดรอบนับใหม่', null)}
          <div class="muted">ระบบจะจำยอดในคอมไว้ตอนเปิดรอบ พนักงานนับโดยไม่เห็นยอดในระบบ (นับแบบปิดตา) แล้วผู้จัดการปิดรอบเพื่อปรับยอดให้ตรงของจริง</div>
          <div class="grid2"><label><span>พื้นที่ที่จะนับ</span><select id="cnt-zone" value=${zone.value} onChange=${(e) => (zone.value = e.target.value)}>
            <option value="">ทั้งคลัง</option><option value="A">โซน A</option><option value="B">โซน B</option></select></label></div>
          ${msg.value ? html`<div class="err-text">${msg.value}</div>` : null}
          <button class="main" disabled=${busy.value} onClick=${open}>เปิดรอบนับ</button></div>` : null}
        <div class="list">${rows.value.map((c) => html`<button class="item" onClick=${() => go('count-' + c.id)}>
          <span class="l"><b>${c.doc_no} · ${c.warehouse}${c.zone ? ' โซน ' + c.zone : ''}</b><small>${timeTh(c.created_at)} · นับแล้ว ${c.counted_lines}/${c.total_lines} รายการ${c.accuracy != null ? ` · ตรง ${c.accuracy}%` : ''}</small></span>
          <span class="r">${badge(c.status)}</span></button>`)}
          ${!rows.value.length ? html`<div class="panel muted">ยังไม่มีรอบนับ</div>` : null}</div>`;
    },
  };

  const CountDetail = {
    props: ['id'],
    setup(props) {
      const c = ref(null), err = ref(''), q = ref(''), draft = reactive({}), busy = ref(false), confirmPost = ref(false), extra = ref(null), locs = ref([]);
      async function load() { try { c.value = await Api.get('/counts/' + props.id); locs.value = await locsOf(c.value.warehouse_id); } catch (e) { err.value = errText(e); } }
      onMounted(load);
      const shown = computed(() => { const s = q.value.toLowerCase(); return (c.value ? c.value.lines : []).filter((l) => !s || l.name.toLowerCase().includes(s) || l.sku.toLowerCase().includes(s) || l.location.toLowerCase().includes(s)); });
      const pending = computed(() => Object.entries(draft).filter(([, v]) => v !== '' && v != null));
      async function saveEntries() {
        busy.value = true;
        const label = `ยอดนับ ${pending.value.length} รายการ (${c.value.doc_no})`;
        try {
          const r = await Api.send('POST', `/counts/${c.value.id}/entries`, { entries: pending.value.map(([id, v]) => ({ line_id: +id, counted_qty: v })) }, label);
          if (r.queued) queuedMsg(label); else { c.value = r; toast('บันทึกยอดนับแล้ว'); }
          Object.keys(draft).forEach((k) => delete draft[k]);
        } catch (e) { toast(errText(e), true); }
        busy.value = false;
      }
      async function addFound() {
        const x = extra.value;
        try { c.value = await Api.post(`/counts/${c.value.id}/entries`, { entries: [{ product_id: x.product.id, location_id: +x.location_id, lot_no: x.lot_no || null, exp_date: x.exp_date || null, counted_qty: x.qty }] });
          extra.value = null; toast('เพิ่มรายการที่เจอแล้ว'); } catch (e) { toast(errText(e), true); }
      }
      async function post() {
        busy.value = true;
        try { c.value = await Api.post(`/counts/${c.value.id}/post`); toast(`ปิดรอบ ${c.value.doc_no} และปรับยอดแล้ว`); confirmPost.value = false; } catch (e) { toast(errText(e), true); }
        busy.value = false;
      }
      async function cancel() { try { c.value = await Api.post(`/counts/${c.value.id}/cancel`); toast('ยกเลิกรอบนับแล้ว'); } catch (e) { toast(errText(e), true); } }
      return () => {
        if (err.value) return html`<div class="panel err-text">${err.value}</div>`;
        if (!c.value) return html`<div class="panel muted">กำลังโหลด…</div>`;
        const x = c.value, open = x.status === 'open';
        return html`
          <div><button class="link" onClick=${() => go('counts')}>← รอบนับทั้งหมด</button></div>
          <div class="spread"><div><h1>${x.doc_no}</h1><div class="muted">${x.warehouse}${x.zone ? ' · โซน ' + x.zone : ' · ทั้งคลัง'} · เปิด ${timeTh(x.created_at)}</div></div>${badge(x.status)}</div>
          <div class="kpis">
            <div class="kpi"><small>นับแล้ว</small><b>${x.counted_lines}/${x.total_lines}</b><span>รายการ</span></div>
            ${x.show_expected ? html`<div class=${'kpi' + (x.accuracy != null && x.accuracy < 95 ? ' hot' : '')}><small>ตรงกับระบบ</small><b>${x.accuracy == null ? '-' : x.accuracy + '%'}</b><span>ของรายการที่นับแล้ว</span></div>` : null}
          </div>
          <div class="panel">
            <div class="grid2"><label><span>ค้นหาในรอบนี้</span><input id="cnt-filter" value=${q.value} onInput=${(e) => (q.value = e.target.value)} placeholder="ชื่อ SKU หรือตำแหน่ง" /></label></div>
            ${!x.show_expected ? html`<div class="muted">นับแบบปิดตา: กรอกจำนวนที่เห็นจริงบนชั้นวาง</div>` : null}
            <div class="list">${shown.value.map((l) => html`<div class="item">
              <span class="l"><b>${l.location} · ${l.name}</b><small>${l.sku}${l.lot_no ? ` · ล็อต ${l.lot_no}` : ''}${l.exp_date ? ` · หมดอายุ ${dateTh(l.exp_date)}` : ''}${x.show_expected ? ` · ระบบ ${num(l.expected_qty)}` : ''}</small>
                ${l.counted_qty != null ? html`<small>นับได้ <b>${num(l.counted_qty)}</b> ${l.unit}${l.diff != null && +l.diff !== 0 ? html` · <span class="err-text">ต่าง ${+l.diff > 0 ? '+' : ''}${num(l.diff)}</span>` : l.diff != null ? html` · <span class="badge ok">ตรง</span>` : ''}</small>` : null}</span>
              ${open ? html`<span class="r"><input class="cnt-in" aria-label=${'จำนวนนับ ' + l.name} inputmode="decimal" style="width:96px" placeholder=${l.counted_qty != null ? num(l.counted_qty) : 'จำนวน'}
                value=${draft[l.id] == null ? '' : draft[l.id]} onInput=${(e) => (draft[l.id] = e.target.value)} /></span>` : null}</div>`)}</div>
            ${open ? html`<button class="dark" disabled=${!pending.value.length || busy.value} onClick=${saveEntries}>บันทึกยอดนับ ${pending.value.length} รายการ</button>` : null}
          </div>
          ${open ? html`<div class="panel"><h2>เจอสินค้าที่ไม่อยู่ในรายการ</h2>
            ${extra.value ? html`<div class="line"><b>${extra.value.product.name}</b><div class="grid2">
                <label><span>ตำแหน่ง</span><select id="cnt-x-loc" value=${extra.value.location_id} onChange=${(e) => (extra.value.location_id = e.target.value)}><option value="">เลือก</option>${locs.value.map((o) => html`<option value=${o.id}>${o.code}</option>`)}</select></label>
                <label><span>จำนวนที่นับได้</span><input id="cnt-x-qty" inputmode="decimal" value=${extra.value.qty} onInput=${(e) => (extra.value.qty = e.target.value)} /></label>
                ${extra.value.product.track_expiry ? html`<label><span>เลขล็อต</span><input id="cnt-x-lot" value=${extra.value.lot_no} onInput=${(e) => (extra.value.lot_no = e.target.value)} /></label>
                  <label><span>วันหมดอายุ</span><input id="cnt-x-exp" type="date" value=${extra.value.exp_date} onInput=${(e) => (extra.value.exp_date = e.target.value)} /></label>` : null}</div>
              <div class="row"><button class="main sm" disabled=${!extra.value.location_id || !(+extra.value.qty >= 0) || extra.value.qty === ''} onClick=${addFound}>เพิ่มรายการ</button><button class="sm" onClick=${() => (extra.value = null)}>ยกเลิก</button></div></div>`
            : html`<${ProductPicker} onPick=${(p) => (extra.value = reactive({ product: p, location_id: '', qty: '', lot_no: '', exp_date: '' }))} />`}</div>` : null}
          ${open && can('count.manage') ? html`<div class="panel"><h2>ปิดรอบและปรับยอด</h2>
            <div class="muted">ระบบจะปรับยอดเฉพาะรายการที่นับแล้ว ส่วนที่ยังไม่นับจะไม่เปลี่ยน ทุกการปรับยอดบันทึกในบัตรคุมสินค้าเป็น "ปรับยอดจากการนับ"</div>
            ${confirmPost.value ? html`<div class="row"><button class="main" disabled=${busy.value} onClick=${post}>ยืนยันปิดรอบ ${x.counted_lines} รายการ</button><button onClick=${() => (confirmPost.value = false)}>ยังไม่ปิด</button></div>`
              : html`<div class="row"><button class="main" disabled=${!x.counted_lines} onClick=${() => (confirmPost.value = true)}>ปิดรอบนับ</button><button onClick=${cancel}>ยกเลิกรอบนี้</button></div>`}</div>` : null}`;
      };
    },
  };

  page((r) => r === 'transfers', () => html`<${Transfers} />`);
  page((r) => r === 'counts' && can('count.enter'), () => html`<${Counts} />`);
  page((r) => /^count-\d+$/.test(r) && can('count.enter'), (r) => html`<${CountDetail} key=${r} id=${+r.slice(6)} />`);
})();
