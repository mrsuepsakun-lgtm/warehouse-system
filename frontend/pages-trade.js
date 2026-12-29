/* Phase 3 screens: suppliers, customers, purchase orders, sales orders, wave picking, packing and shipping. */
(function () {
  const { Vue, html, Api, store, can, toast, errText, go, num, money, timeTh, dateTh, ProductPicker, ProductImg, page, SecHead, QtyUnit, baseQty } = window.WH;
  const { reactive, ref, computed, onMounted } = Vue;
  const PO_ST = { draft: ['ร่าง', 'gray'], approved: ['อนุมัติแล้ว', ''], partial: ['รับบางส่วน', ''], received: ['รับครบ', 'ok'], closed: ['ปิดใบแล้ว', 'gray'], cancelled: ['ยกเลิก', 'gray'] };
  const SO_ST = { draft: ['ร่าง', 'gray'], confirmed: ['ยืนยันแล้ว', ''], picking: ['กำลังหยิบ', ''], picked: ['หยิบครบ', ''], packed: ['แพ็กแล้ว', ''],
    shipped: ['ส่งแล้ว', 'ok'], cancelled: ['ยกเลิก', 'gray'], open: ['กำลังหยิบ', ''], done: ['เสร็จ', 'ok'] };
  const badge = (map, st) => html`<span class=${'badge ' + (map[st] || ['', 'gray'])[1]}>${(map[st] || [st])[0]}</span>`;
  const back = (to, label) => html`<div><button class="link" onClick=${() => go(to)}>← ${label}</button></div>`;
  const field = (obj, k, label, attrs = {}) => html`<label><span>${label}</span><input id=${attrs.id || 'f-' + k} value=${obj[k] == null ? '' : obj[k]} onInput=${(e) => (obj[k] = e.target.value)} ...${attrs} /></label>`;

  // ---------- suppliers & customers ----------
  function partnerPage(kind) {
    const isSup = kind === 'suppliers';
    return {
      setup() {
        const rows = ref([]), editing = ref(null), msg = ref(''), q = ref('');
        async function load() { try { rows.value = await Api.get('/' + kind); } catch (e) { msg.value = errText(e); } }
        onMounted(load);
        const blank = () => (isSup ? { code: '', name: '', phone: '', email: '', tax_id: '', lead_days: 7, is_active: true } : { code: '', name: '', phone: '', address: '', is_active: true });
        async function save(e) {
          e.preventDefault(); msg.value = '';
          const f = editing.value, body = { ...f }; delete body.id; if (isSup) body.lead_days = +body.lead_days || 0;
          try { if (f.id) await Api.put(`/${kind}/${f.id}`, body); else await Api.post('/' + kind, body); toast('บันทึกแล้ว'); editing.value = null; load(); }
          catch (err) { msg.value = errText(err); }
        }
        const shown = computed(() => { const s = q.value.toLowerCase(); return rows.value.filter((r) => !s || r.name.toLowerCase().includes(s) || r.code.toLowerCase().includes(s)); });
        return () => html`
          <div class="spread"><h1>${isSup ? 'ผู้ขาย' : 'ลูกค้า'}</h1>${can('partner.edit') && !editing.value ? html`<button class="main" onClick=${() => (editing.value = reactive(blank()))}>+ เพิ่ม${isSup ? 'ผู้ขาย' : 'ลูกค้า'}</button>` : null}</div>
          ${editing.value ? html`<form class="panel" onSubmit=${save}><h2>${editing.value.id ? 'แก้ไข' : 'เพิ่ม'}${isSup ? 'ผู้ขาย' : 'ลูกค้า'}</h2><div class="grid2">
              ${field(editing.value, 'code', 'รหัส', { required: true, id: 'pt-code' })}${field(editing.value, 'name', 'ชื่อ', { required: true, id: 'pt-name' })}
              ${field(editing.value, 'phone', 'โทรศัพท์', { inputmode: 'tel', id: 'pt-phone' })}
              ${isSup ? html`${field(editing.value, 'email', 'อีเมล', { type: 'email', id: 'pt-email' })}${field(editing.value, 'tax_id', 'เลขผู้เสียภาษี', { id: 'pt-tax' })}${field(editing.value, 'lead_days', 'ส่งของภายใน (วัน)', { inputmode: 'numeric', id: 'pt-lead' })}`
                : field(editing.value, 'address', 'ที่อยู่', { id: 'pt-addr' })}</div>
            ${msg.value ? html`<div class="err-text">${msg.value}</div>` : null}
            <div class="row"><button class="main">บันทึก</button><button type="button" onClick=${() => (editing.value = null)}>ยกเลิก</button></div></form>` : null}
          <label><span>ค้นหา</span><input id="pt-search" value=${q.value} onInput=${(e) => (q.value = e.target.value)} placeholder="ชื่อหรือรหัส" /></label>
          <div class="list">${shown.value.map((r) => html`<div class="item"><span class="l"><b>${r.name}</b><small>${r.code}${r.phone ? ' · ' + r.phone : ''}${isSup ? ` · ส่งของภายใน ${r.lead_days} วัน` : r.address ? ' · ' + r.address : ''}</small></span>
            ${can('partner.edit') ? html`<span class="r"><button class="link" onClick=${() => (editing.value = reactive({ ...blank(), ...r }))}>แก้ไข</button></span>` : null}</div>`)}
            ${!shown.value.length ? html`<div class="muted">ไม่พบข้อมูล</div>` : null}</div>`;
      },
    };
  }
  const Suppliers = partnerPage('suppliers'), Customers = partnerPage('customers');

  // ---------- purchase orders ----------
  const POs = {
    setup() {
      const rows = ref([]), sugg = ref(null), sups = ref([]), form = ref(null), msg = ref('');
      async function load() { try { rows.value = await Api.get('/purchase-orders'); } catch (e) { msg.value = errText(e); } }
      onMounted(async () => { load(); try { sups.value = await Api.get('/suppliers'); } catch (e) { } });
      async function suggest() { try { sugg.value = await Api.get('/purchase-orders/suggest' + (store.wid ? `?warehouse_id=${store.wid}` : '')); } catch (e) { toast(errText(e), true); } }
      function fromSuggest(g) {
        form.value = reactive({ supplier_id: g.supplier_id || (sups.value[0] || {}).id, expected_date: '', note: 'สั่งตามคำแนะนำของระบบ',
          lines: g.items.map((i) => reactive({ product: { id: i.product_id, name: i.name, sku: i.sku, unit: { name: i.unit } }, qty: String(i.suggest_qty), unit_cost: i.unit_cost != null ? String(Math.round(i.unit_cost * 100) / 100) : '' })) });
        sugg.value = null;
      }
      async function create() {
        msg.value = '';
        const f = form.value;
        try {
          const po = await Api.post('/purchase-orders', { supplier_id: +f.supplier_id, warehouse_id: store.wid, expected_date: f.expected_date || null, note: f.note || null,
            lines: f.lines.map((l) => ({ product_id: l.product.id, qty: baseQty(l), unit_cost: l.unit_cost || 0 })) });
          toast(`สร้าง ${po.doc_no} แล้ว`); form.value = null; go('po-' + po.id);
        } catch (e) { msg.value = errText(e); }
      }
      return () => html`
        <div class="spread"><h1>ใบสั่งซื้อ</h1>${can('po.create') && !form.value ? html`<div class="row"><button onClick=${suggest}>ดูของที่ควรสั่ง</button>
          <button class="main" onClick=${() => (form.value = reactive({ supplier_id: (sups.value[0] || {}).id, expected_date: '', note: '', lines: [] }))}>+ สร้างใบสั่งซื้อ</button></div>` : null}</div>
        ${sugg.value ? html`<div class="panel">${SecHead('po', 'ของที่ควรสั่ง (ต่ำกว่าจุดสั่งซื้อ หักของที่สั่งไว้แล้ว)', null)}
          ${sugg.value.map((g) => html`<div class="line"><div class="spread"><b>${g.supplier}</b><button class="main sm" onClick=${() => fromSuggest(g)}>สร้างใบสั่งซื้อ ${g.items.length} รายการ</button></div>
            ${g.items.map((i) => html`<small class="muted">${i.name}: มี ${num(i.on_hand)} จุดสั่งซื้อ ${num(i.reorder_point)}${+i.on_order ? ` สั่งไว้แล้ว ${num(i.on_order)}` : ''} → ควรสั่ง ${num(i.suggest_qty)} ${i.unit}</small>`)}</div>`)}
          ${!sugg.value.length ? html`<div class="muted">ตอนนี้ไม่มีสินค้าที่ต้องสั่งเพิ่ม</div>` : null}
          <button class="link" onClick=${() => (sugg.value = null)}>ปิด</button></div>` : null}
        ${form.value ? html`<div class="panel"><h2>ใบสั่งซื้อใหม่ (เข้า${(store.warehouses.find((w) => w.id === store.wid) || {}).name || ''})</h2>
          <div class="grid2"><label><span>ผู้ขาย</span><select id="po-sup" value=${form.value.supplier_id} onChange=${(e) => (form.value.supplier_id = +e.target.value)}>${sups.value.map((s) => html`<option value=${s.id}>${s.name}</option>`)}</select></label>
            <label><span>กำหนดส่ง</span><input id="po-date" type="date" value=${form.value.expected_date} onInput=${(e) => (form.value.expected_date = e.target.value)} /></label>
            ${field(form.value, 'note', 'หมายเหตุ', { id: 'po-note' })}</div>
          <${ProductPicker} onPick=${(p) => form.value.lines.push(reactive({ product: p, qty: String(+p.reorder_qty || 1), unit_cost: p.cost_price != null ? String(Math.round(+p.cost_price * 100) / 100) : '' }))} />
          <div class="lines">${form.value.lines.map((l, i) => html`<div class="line"><div class="head"><div class="with-img"><${ProductImg} p=${l.product} cls="sm" /><div><b>${l.product.name}</b><br/><small class="muted">${l.product.sku}</small></div></div>
              <button class="link" onClick=${() => form.value.lines.splice(i, 1)}>ลบ</button></div><div class="grid2">
              <${QtyUnit} l=${l} id=${'po-qty-' + i} />
              <label><span>ราคาต่อ${l.product.unit.name} (บาท)</span><input id=${'po-cost-' + i} inputmode="decimal" value=${l.unit_cost} onInput=${(e) => (l.unit_cost = e.target.value)} placeholder="ใช้ทุนเฉลี่ย" /></label></div></div>`)}</div>
          ${msg.value ? html`<div class="err-text">${msg.value}</div>` : null}
          <div class="row"><button class="main" disabled=${!form.value.lines.length || !form.value.supplier_id || form.value.lines.some((l) => !(+l.qty > 0))} onClick=${create}>บันทึกใบสั่งซื้อ (ร่าง)</button>
            <button onClick=${() => (form.value = null)}>ยกเลิก</button></div></div>` : null}
        <div class="list">${rows.value.map((p) => html`<button class="item" onClick=${() => go('po-' + p.id)}>
          <span class="l"><b>${p.doc_no} · ${p.supplier}</b><small>${timeTh(p.created_at)} · ${p.warehouse} · ${p.lines.length} รายการ${p.expected_date ? ` · กำหนดส่ง ${dateTh(p.expected_date)}` : ''}</small></span>
          <span class="r">${badge(PO_ST, p.status)}${p.total != null ? html`<br/><small>${money(p.total)}</small>` : null}</span></button>`)}
          ${!rows.value.length ? html`<div class="panel muted">ยังไม่มีใบสั่งซื้อ</div>` : null}</div>`;
    },
  };

  const PODetail = {
    props: ['id'],
    setup(props) {
      const po = ref(null), err = ref(''), recv = reactive({}), locs = ref([]), busy = ref(false), msg = ref('');
      async function load() {
        try {
          po.value = await Api.get('/purchase-orders/' + props.id);
          locs.value = (await Api.get(`/warehouses/${po.value.warehouse_id}/locations`)).filter((l) => l.kind !== 'staging');
          po.value.lines.forEach((l) => { recv[l.id] = reactive({ qty: +l.open_qty > 0 ? String(l.open_qty) : '', location_id: (locs.value[0] || {}).id, lot_no: '', exp_date: '' }); });
          po.value.lines.forEach((l) => Api.get(`/putaway/suggest?product_id=${l.product_id}&warehouse_id=${po.value.warehouse_id}`).then((s) => { if (s.location_id) recv[l.id].location_id = s.location_id; }).catch(() => { }));
        } catch (e) { err.value = errText(e); }
      }
      onMounted(load);
      async function act(path, okMsg) { busy.value = true; try { po.value = await Api.post(`/purchase-orders/${po.value.id}/${path}`); toast(okMsg); load(); } catch (e) { toast(errText(e), true); } busy.value = false; }
      async function receive() {
        busy.value = true; msg.value = '';
        const lines = po.value.lines.filter((l) => +recv[l.id].qty > 0).map((l) => ({ po_line_id: l.id, qty: recv[l.id].qty, location_id: +recv[l.id].location_id, lot_no: recv[l.id].lot_no || null, exp_date: recv[l.id].exp_date || null }));
        try { const r = await Api.post(`/purchase-orders/${po.value.id}/receive`, { lines }); toast(`รับของแล้ว ${r.receipt_no}`); load(); }
        catch (e) { msg.value = errText(e); }
        busy.value = false;
      }
      return () => {
        if (err.value) return html`<div class="panel err-text">${err.value}</div>`;
        if (!po.value) return html`<div class="panel muted">กำลังโหลด…</div>`;
        const p = po.value, canRecv = ['approved', 'partial'].includes(p.status) && can('receipt.confirm');
        const ok = canRecv && p.lines.some((l) => +recv[l.id]?.qty > 0) && p.lines.every((l) => { const r = recv[l.id]; return !r || !(+r.qty > 0) || (r.location_id && (!l.track_expiry || (r.lot_no && r.exp_date))); });
        return html`${back('pos', 'ใบสั่งซื้อทั้งหมด')}
          <div class="spread"><div><h1>${p.doc_no}</h1><div class="muted">${p.supplier} · เข้า${p.warehouse}${p.expected_date ? ` · กำหนดส่ง ${dateTh(p.expected_date)}` : ''}</div></div>
            <span class="row">${badge(PO_ST, p.status)}<button id="po-print" onClick=${() => window.WH.printDoc({ title: 'ใบสั่งซื้อ', doc_no: p.doc_no, date: p.created_at, status: PO_ST[p.status] && PO_ST[p.status][0],
              party: ['ผู้ขาย', p.supplier], extra: [['ส่งของที่', p.warehouse], p.expected_date ? ['กำหนดส่ง', dateTh(p.expected_date)] : null], note: p.note, price: p.total != null,
              lines: p.lines.map((l) => ({ sku: l.sku, name: l.name, qty: l.qty, unit: l.unit, price: l.unit_cost })), total: p.total, sign: ['ผู้สั่งซื้อ', 'ผู้อนุมัติ'] })}>พิมพ์</button></span></div>
          <div class="panel"><table class="stack"><thead><tr><th>สินค้า</th><th class="n">สั่ง</th><th class="n">รับแล้ว</th><th class="n">ค้างรับ</th>${p.total != null ? html`<th class="n">ราคา</th>` : null}</tr></thead>
            <tbody>${p.lines.map((l) => html`<tr><td><b>${l.name}</b><br/><small class="muted">${l.sku}</small></td><td class="n">${num(l.qty)} ${l.unit}</td><td class="n">${num(l.received_qty)}</td><td class="n">${num(l.open_qty)}</td>
              ${p.total != null ? html`<td class="n">${money(l.unit_cost)}</td>` : null}</tr>`)}</tbody></table>
            ${p.total != null ? html`<div class="spread"><span class="muted">รวม</span><span class="qty">${money(p.total)}</span></div>` : null}
            ${p.note ? html`<div class="muted">${p.note}</div>` : null}
            <div class="row">${p.status === 'draft' && can('po.approve') ? html`<button class="main" disabled=${busy.value} onClick=${() => act('approve', 'อนุมัติแล้ว')}>อนุมัติใบสั่งซื้อ</button>` : null}
              ${['draft', 'approved'].includes(p.status) && can('po.approve') ? html`<button disabled=${busy.value} onClick=${() => act('cancel', 'ยกเลิกแล้ว')}>ยกเลิกใบสั่งซื้อ</button>` : null}
              ${p.status === 'partial' && can('po.approve') ? html`<button disabled=${busy.value} onClick=${() => act('close', 'ปิดใบสั่งซื้อแล้ว ของที่ค้างรับจะไม่รอแล้ว')}>ปิดใบ (ผู้ขายไม่ส่งส่วนที่เหลือ)</button>` : null}
              ${p.status === 'draft' && !can('po.approve') ? html`<span class="muted">รอผู้จัดการอนุมัติ</span>` : null}</div></div>
          ${canRecv ? html`<div class="panel">${SecHead('receive', 'รับของตามใบสั่งซื้อ', null)}<div class="muted">รับบางส่วนได้ ระบบไม่ให้รับเกินที่สั่ง</div>
            <div class="lines">${p.lines.filter((l) => +l.open_qty > 0).map((l) => html`<div class="line"><b>${l.name}</b><div class="grid2">
              <label><span>จำนวนที่รับ (ค้าง ${num(l.open_qty)})</span><input id=${'pr-qty-' + l.id} inputmode="decimal" value=${recv[l.id].qty} onInput=${(e) => (recv[l.id].qty = e.target.value)} /></label>
              <label><span>ตำแหน่งจัดเก็บ</span><select id=${'pr-loc-' + l.id} value=${recv[l.id].location_id} onChange=${(e) => (recv[l.id].location_id = e.target.value)}>${locs.value.map((c) => html`<option value=${c.id}>${c.code}</option>`)}</select></label>
              ${l.track_expiry ? html`<label><span>เลขล็อต</span><input id=${'pr-lot-' + l.id} value=${recv[l.id].lot_no} onInput=${(e) => (recv[l.id].lot_no = e.target.value)} /></label>
                <label><span>วันหมดอายุ</span><input id=${'pr-exp-' + l.id} type="date" value=${recv[l.id].exp_date} onInput=${(e) => (recv[l.id].exp_date = e.target.value)} /></label>` : null}</div></div>`)}</div>
            ${msg.value ? html`<div class="err-text">${msg.value}</div>` : null}
            <button class="dark" disabled=${!ok || busy.value} onClick=${receive}>ยืนยันรับของ</button></div>` : null}`;
      };
    },
  };

  // ---------- sales orders ----------
  const Orders = {
    setup() {
      const rows = ref([]), custs = ref([]), form = ref(null), msg = ref(''), filter = ref('');
      async function load() { try { rows.value = await Api.get('/sales-orders' + (filter.value ? '?status=' + filter.value : '')); } catch (e) { msg.value = errText(e); } }
      onMounted(async () => { load(); try { custs.value = await Api.get('/customers'); } catch (e) { } });
      async function create(confirmNow) {
        msg.value = '';
        const f = form.value;
        try {
          let so = await Api.post('/sales-orders', { customer_id: +f.customer_id, warehouse_id: store.wid, due_date: f.due_date || null, note: f.note || null,
            lines: f.lines.map((l) => ({ product_id: l.product.id, qty: baseQty(l), unit_price: l.unit_price || 0 })) });
          if (confirmNow) { try { so = await Api.post(`/sales-orders/${so.id}/confirm`); } catch (e) { toast(`บันทึก ${so.doc_no} เป็นร่างแล้ว แต่ยืนยันไม่ได้: ${errText(e)}`, true); form.value = null; go('order-' + so.id); return; } }
          toast(`${confirmNow ? 'ยืนยัน' : 'บันทึก'} ${so.doc_no} แล้ว`); form.value = null; load();
        } catch (e) { msg.value = errText(e); }
      }
      const total = computed(() => (form.value ? form.value.lines.reduce((a, l) => a + (+baseQty(l) || 0) * (+l.unit_price || 0), 0) : 0));
      return () => html`
        <div class="spread"><h1>ใบสั่งขาย</h1>${can('so.create') && !form.value ? html`<button class="main" onClick=${() => (form.value = reactive({ customer_id: (custs.value[0] || {}).id, due_date: '', note: '', lines: [] }))}>+ สร้างใบสั่งขาย</button>` : null}</div>
        ${form.value ? html`<div class="panel"><h2>ใบสั่งขายใหม่ (จาก${(store.warehouses.find((w) => w.id === store.wid) || {}).name || ''})</h2>
          <div class="grid2"><label><span>ลูกค้า</span><select id="so-cus" value=${form.value.customer_id} onChange=${(e) => (form.value.customer_id = +e.target.value)}>${custs.value.map((c) => html`<option value=${c.id}>${c.name}</option>`)}</select></label>
            <label><span>ต้องส่งภายใน</span><input id="so-due" type="date" value=${form.value.due_date} onInput=${(e) => (form.value.due_date = e.target.value)} /></label>
            ${field(form.value, 'note', 'หมายเหตุ', { id: 'so-note' })}</div>
          <${ProductPicker} onPick=${(p) => form.value.lines.push(reactive({ product: p, qty: '1', unit_price: String(p.sale_price) }))} />
          <div class="lines">${form.value.lines.map((l, i) => html`<div class="line"><div class="head"><div class="with-img"><${ProductImg} p=${l.product} cls="sm" /><div><b>${l.product.name}</b><br/><small class="muted">${l.product.sku} · มี ${num(l.product.on_hand)} ทุกคลัง</small></div></div>
              <button class="link" onClick=${() => form.value.lines.splice(i, 1)}>ลบ</button></div><div class="grid2">
              <${QtyUnit} l=${l} id=${'so-qty-' + i} />
              <label><span>ราคาต่อ${l.product.unit.name}</span><input id=${'so-price-' + i} inputmode="decimal" value=${l.unit_price} onInput=${(e) => (l.unit_price = e.target.value)} /></label></div></div>`)}</div>
          ${form.value.lines.length ? html`<div class="spread"><span class="muted">รวม</span><span class="qty">${money(total.value)}</span></div>` : null}
          ${msg.value ? html`<div class="err-text">${msg.value}</div>` : null}
          <div class="row"><button class="main" disabled=${!form.value.lines.length || form.value.lines.some((l) => !(+l.qty > 0))} onClick=${() => create(true)}>บันทึกและยืนยัน</button>
            <button disabled=${!form.value.lines.length} onClick=${() => create(false)}>บันทึกร่าง</button><button onClick=${() => (form.value = null)}>ยกเลิก</button></div></div>` : null}
        <label><span>แสดง</span><select id="so-filter" value=${filter.value} onChange=${(e) => { filter.value = e.target.value; load(); }}>
          <option value="">ทั้งหมด</option><option value="draft">ร่าง</option><option value="confirmed">รอหยิบ</option><option value="picking,picked,packed">กำลังดำเนินการ</option><option value="shipped">ส่งแล้ว</option></select></label>
        <div class="list">${rows.value.map((o) => html`<button class="item" onClick=${() => go('order-' + o.id)}>
          <span class="l"><b>${o.doc_no} · ${o.customer}</b><small>${timeTh(o.created_at)} · ${o.lines.length} รายการ${o.due_date ? ` · ส่งภายใน ${dateTh(o.due_date)}` : ''}</small></span>
          <span class="r">${badge(SO_ST, o.status)}<br/><small>${money(o.total)}</small></span></button>`)}
          ${!rows.value.length ? html`<div class="panel muted">ไม่มีใบสั่งขาย</div>` : null}</div>`;
    },
  };

  const OrderDetail = {
    props: ['id'],
    setup(props) {
      const o = ref(null), err = ref(''), boxes = ref('1'), carrier = ref(''), tracking = ref(''), busy = ref(false);
      async function load() { try { o.value = await Api.get('/sales-orders/' + props.id); } catch (e) { err.value = errText(e); } }
      onMounted(load);
      async function act(path, body, okMsg) { busy.value = true; try { o.value = await Api.post(`/sales-orders/${o.value.id}/${path}`, body); toast(okMsg); } catch (e) { toast(errText(e), true); } busy.value = false; }
      async function wave() { busy.value = true; try { const w = await Api.post('/waves', { order_ids: [o.value.id] }); toast(`สร้างรอบหยิบ ${w.doc_no} แล้ว`); go('wave-' + w.id); } catch (e) { toast(errText(e), true); } busy.value = false; }
      const STEPS = ['confirmed', 'picking', 'picked', 'packed', 'shipped'];
      return () => {
        if (err.value) return html`<div class="panel err-text">${err.value}</div>`;
        if (!o.value) return html`<div class="panel muted">กำลังโหลด…</div>`;
        const x = o.value, at = STEPS.indexOf(x.status);
        return html`${back('orders', 'ใบสั่งขายทั้งหมด')}
          <div class="spread"><div><h1>${x.doc_no}</h1><div class="muted">${x.customer} · จาก${x.warehouse}${x.due_date ? ` · ส่งภายใน ${dateTh(x.due_date)}` : ''}</div></div>
            <span class="row">${badge(SO_ST, x.status)}<button id="so-print" onClick=${() => window.WH.printDoc({ title: 'ใบส่งของ', doc_no: x.doc_no, date: x.shipped_at || x.created_at, status: SO_ST[x.status] && SO_ST[x.status][0],
              party: ['ลูกค้า', x.customer], extra: [['ส่งจาก', x.warehouse], x.carrier ? ['ส่งทาง', x.carrier] : null, x.tracking_no ? ['เลขพัสดุ', x.tracking_no] : null, x.boxes ? ['จำนวนกล่อง', String(x.boxes)] : null],
              note: x.note, price: true, lines: x.lines.map((l) => ({ sku: l.sku, name: l.name, qty: l.qty, unit: l.unit, price: l.unit_price })), total: x.total, sign: ['ผู้ส่งของ', 'ผู้รับของ'] })}>พิมพ์</button></span></div>
          ${x.status !== 'cancelled' && x.status !== 'draft' ? html`<div class="card"><div class="seg">${STEPS.map((s, i) => html`<i class=${i <= at ? 'on' : ''}></i>`)}</div>
            <div class="spread muted" style="font-size:12px"><span>ยืนยัน</span><span>หยิบ</span><span>หยิบครบ</span><span>แพ็ก</span><span>ส่งแล้ว</span></div></div>` : null}
          <div class="panel"><table class="stack"><thead><tr><th>สินค้า</th><th class="n">จำนวน</th><th class="n">ราคา</th><th class="n">รวม</th></tr></thead>
            <tbody>${x.lines.map((l) => html`<tr><td><b>${l.name}</b><br/><small class="muted">${l.sku}</small></td><td class="n">${num(l.qty)} ${l.unit}</td><td class="n">${money(l.unit_price)}</td><td class="n">${money(l.qty * l.unit_price)}</td></tr>`)}</tbody></table>
            <div class="spread"><span class="muted">รวม</span><span class="qty">${money(x.total)}</span></div>
            ${x.boxes ? html`<div class="muted">แพ็ก ${x.boxes} กล่อง${x.carrier ? ` · ส่งทาง ${x.carrier}` : ''}${x.tracking_no ? ` · เลขพัสดุ ${x.tracking_no}` : ''}</div>` : null}</div>
          <div class="panel">
            ${x.status === 'draft' && can('so.create') ? html`<div class="row"><button class="main" disabled=${busy.value} onClick=${() => act('confirm', null, 'ยืนยันใบสั่งขายแล้ว')}>ยืนยัน (ตรวจของพอ)</button>
              <button disabled=${busy.value} onClick=${() => act('cancel', null, 'ยกเลิกแล้ว')}>ยกเลิก</button></div>` : null}
            ${x.status === 'confirmed' ? html`<div class="row">${can('pick.run') ? html`<button class="main" disabled=${busy.value} onClick=${wave}>เริ่มหยิบใบนี้</button>` : null}
              ${can('so.create') ? html`<button disabled=${busy.value} onClick=${() => act('cancel', null, 'ยกเลิกแล้ว')}>ยกเลิก</button>` : null}
              <span class="muted">หรือรวมหลายใบที่หน้า "หยิบ แพ็ก ส่งของ"</span></div>` : null}
            ${x.status === 'picking' ? html`<button class="main" onClick=${() => go('wave-' + x.wave_id)}>ไปที่รอบหยิบ</button>` : null}
            ${x.status === 'picked' && can('pick.run') ? html`<div class="grid2"><label><span>จำนวนกล่อง</span><input id="so-boxes" inputmode="numeric" value=${boxes.value} onInput=${(e) => (boxes.value = e.target.value)} /></label></div>
              <button class="main" disabled=${busy.value || !(+boxes.value >= 1)} onClick=${() => act('pack', { boxes: +boxes.value }, 'แพ็กแล้ว')}>แพ็กเสร็จ</button>` : null}
            ${x.status === 'packed' && can('pick.run') ? html`<div class="grid2"><label><span>ส่งทาง</span><input id="so-carrier" value=${carrier.value} onInput=${(e) => (carrier.value = e.target.value)} placeholder="เช่น ไปรษณีย์, ขนส่งเอกชน, รถร้าน" /></label>
              <label><span>เลขพัสดุ</span><input id="so-track" value=${tracking.value} onInput=${(e) => (tracking.value = e.target.value)} placeholder="ไม่บังคับ" /></label></div>
              <button class="main" disabled=${busy.value} onClick=${() => act('ship', { carrier: carrier.value || null, tracking_no: tracking.value || null }, 'ส่งของแล้ว ตัดสต็อกเรียบร้อย')}>ยืนยันส่งของ</button>` : null}
            ${x.status === 'shipped' ? html`<div class="muted">ส่งแล้วเมื่อ ${timeTh(x.shipped_at)}</div>` : null}
            ${x.status === 'cancelled' ? html`<div class="muted">ใบนี้ถูกยกเลิก</div>` : null}</div>`;
      };
    },
  };

  // ---------- waves ----------
  const Waves = {
    setup() {
      const ready = ref([]), waves = ref([]), sel = reactive({}), busy = ref(false), work = ref([]);
      async function load() {
        try { [ready.value, waves.value, work.value] = await Promise.all([Api.get('/sales-orders?status=confirmed'), Api.get('/waves'), Api.get('/sales-orders?status=picked,packed')]); } catch (e) { }
      }
      onMounted(load);
      const mine = computed(() => ready.value.filter((o) => o.warehouse_id === store.wid));
      async function create() {
        busy.value = true;
        try { const w = await Api.post('/waves', { order_ids: Object.keys(sel).filter((k) => sel[k]).map(Number) }); toast(`สร้างรอบหยิบ ${w.doc_no} แล้ว`); go('wave-' + w.id); }
        catch (e) { toast(errText(e), true); }
        busy.value = false;
      }
      const chosen = () => Object.values(sel).filter(Boolean).length;
      return () => html`
        <h1>หยิบ แพ็ก ส่งของ</h1>
        ${can('pick.run') ? html`<div class="panel">${SecHead('wave', 'ใบสั่งขายที่รอหยิบ', [['ในคลังนี้', mine.value.length]])}
          <div class="muted">เลือกหลายใบเพื่อรวมไปหยิบรอบเดียว ระบบจะเรียงจุดหยิบตามเส้นทางในคลังและเลือกล็อตที่หมดอายุก่อน</div>
          <div class="list">${mine.value.map((o) => html`<label class="item" style="color:var(--ink)"><span class="row"><input type="checkbox" class="wv-pick" style="width:22px;min-height:22px"
              checked=${!!sel[o.id]} onChange=${(e) => (sel[o.id] = e.target.checked)} /><span class="l"><b>${o.doc_no} · ${o.customer}</b><small>${o.lines.length} รายการ${o.due_date ? ` · ส่งภายใน ${dateTh(o.due_date)}` : ''}</small></span></span></label>`)}
            ${!mine.value.length ? html`<div class="muted">ไม่มีใบที่รอหยิบในคลังนี้</div>` : null}</div>
          <button class="main" disabled=${!chosen() || busy.value} onClick=${create}>สร้างรอบหยิบ (${chosen()} ใบ)</button></div>` : null}
        ${work.value.length ? html`<div class="panel"><h2>รอแพ็กหรือรอส่ง</h2><div class="list">${work.value.map((o) => html`<button class="item" onClick=${() => go('order-' + o.id)}>
          <span class="l"><b>${o.doc_no} · ${o.customer}</b><small>${o.lines.length} รายการ</small></span><span class="r">${badge(SO_ST, o.status)}</span></button>`)}</div></div>` : null}
        <div class="panel"><h2>รอบหยิบล่าสุด</h2><div class="list">${waves.value.map((w) => html`<button class="item" onClick=${() => go('wave-' + w.id)}>
          <span class="l"><b>${w.doc_no} · ${w.warehouse}</b><small>${timeTh(w.created_at)} · ${w.orders.length} ใบสั่งขาย · หยิบแล้ว ${w.picked}/${w.total} จุด</small></span>
          <span class="r">${badge(SO_ST, w.status)}</span></button>`)}${!waves.value.length ? html`<div class="muted">ยังไม่มีรอบหยิบ</div>` : null}</div></div>`;
    },
  };

  const WaveDetail = {
    props: ['id'],
    setup(props) {
      const w = ref(null), err = ref(''), busy = ref(0);
      async function load() { try { w.value = await Api.get('/waves/' + props.id); } catch (e) { err.value = errText(e); } }
      onMounted(load);
      const sure = ref(false);
      async function cancelWave() {
        if (!sure.value) { sure.value = true; return; }
        busy.value = -1;
        try { w.value = await Api.post(`/waves/${w.value.id}/cancel`); toast('ยกเลิกรอบหยิบแล้ว ของที่หยิบไว้กลับเข้าชั้นวางเดิม'); } catch (e) { toast(errText(e), true); }
        busy.value = 0; sure.value = false;
      }
      async function pick(t) { busy.value = t.id; try { w.value = await Api.post(`/waves/${w.value.id}/tasks/${t.id}/pick`); if (w.value.status === 'done') toast('หยิบครบทุกจุดแล้ว ไปแพ็กต่อได้'); } catch (e) { toast(errText(e), true); } busy.value = 0; }
      return () => {
        if (err.value) return html`<div class="panel err-text">${err.value}</div>`;
        if (!w.value) return html`<div class="panel muted">กำลังโหลด…</div>`;
        const x = w.value;
        return html`${back('waves', 'หยิบ แพ็ก ส่งของ')}
          <div class="spread"><div><h1>${x.doc_no}</h1><div class="muted">${x.warehouse} · ${x.orders.map((o) => o.doc_no).join(', ')}</div></div>${badge(SO_ST, x.status)}</div>
          <div class="card"><div class="spread"><b>หยิบแล้ว ${x.picked}/${x.total} จุด</b><span class="muted">ของที่หยิบจะย้ายไปจุดแพ็ก (PACK)</span></div>
            <div class="seg">${x.tasks.map((t) => html`<i class=${t.picked ? 'on' : ''}></i>`)}</div></div>
          <div class="list">${x.tasks.map((t) => html`<div class=${'item' + (t.picked ? ' done' : '')}>
            <span class="l"><b>${t.seq}. ${t.location} → ${t.name}</b><small>${t.sku}${t.lot_no ? ` · ล็อต ${t.lot_no}` : ''}${t.exp_date ? ` · หมดอายุ ${dateTh(t.exp_date)}` : ''}</small></span>
            <span class="r"><span class="qty">${num(t.qty)}</span> <small>${t.unit}</small><br/>
              ${t.picked ? html`<span class="badge ok">หยิบแล้ว</span>` : can('pick.run') && x.status === 'open' ? html`<button class="main sm" disabled=${busy.value === t.id} onClick=${() => pick(t)}>หยิบแล้ว</button>` : null}</span></div>`)}</div>
          ${x.status === 'done' ? html`<div class="panel"><h2>ขั้นต่อไป: แพ็กและส่ง</h2><div class="list">${x.orders.map((o) => html`<button class="item" onClick=${() => go('order-' + o.id)}>
            <span class="l"><b>${o.doc_no} · ${o.customer}</b></span><span class="r">${badge(SO_ST, o.status)}</span></button>`)}</div></div>` : null}
          ${['open', 'done'].includes(x.status) && can('pick.run') && x.orders.every((o) => ['picking', 'picked'].includes(o.status)) ? html`<div class="row">
            <button class=${sure.value ? 'danger' : ''} disabled=${busy.value === -1} onClick=${cancelWave}>${sure.value ? 'แตะอีกครั้งเพื่อยืนยันยกเลิกรอบหยิบ' : 'ยกเลิกรอบหยิบ'}</button>
            ${sure.value ? html`<span class="muted">ของที่หยิบแล้วจะกลับเข้าชั้นวางเดิม ใบสั่งขายกลับไปรอหยิบ</span>` : null}</div>` : null}`;
      };
    },
  };

  page((r) => r === 'suppliers', () => html`<${Suppliers} />`);
  page((r) => r === 'customers', () => html`<${Customers} />`);
  page((r) => r === 'pos', () => html`<${POs} />`);
  page((r) => /^po-\d+$/.test(r), (r) => html`<${PODetail} key=${r} id=${+r.slice(3)} />`);
  page((r) => r === 'orders', () => html`<${Orders} />`);
  page((r) => /^order-\d+$/.test(r), (r) => html`<${OrderDetail} key=${r} id=${+r.slice(6)} />`);
  page((r) => r === 'waves', () => html`<${Waves} />`);
  page((r) => /^wave-\d+$/.test(r), (r) => html`<${WaveDetail} key=${r} id=${+r.slice(5)} />`);
})();
