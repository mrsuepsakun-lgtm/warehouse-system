/* Warehouse web app, core: helpers, shell and phase-1 pages. Vue 3 runtime + htm templates: no build step, no eval.
   pages-*.js add the other modules through WH.page(); main.js mounts the app. */
const WH_SKU_RE = /^[A-Za-z0-9][A-Za-z0-9._\/-]{0,49}$/;
const WH_SKU_MSG = 'รหัส SKU ใช้ได้เฉพาะตัวอักษรอังกฤษ A-Z ตัวเลข 0-9 และ - _ . / ไม่มีภาษาไทยหรือช่องว่าง (ถ้าพิมพ์แล้วเป็นภาษาไทย ให้สลับแป้นเป็นภาษาอังกฤษ)';
window.WH_SKU_RE = WH_SKU_RE; window.WH_SKU_MSG = WH_SKU_MSG;
{
  const { createApp, reactive, ref, computed, onMounted, onUnmounted, watch, h } = Vue;
  const html = htm.bind(h);
  const Api = window.Api;

  // ---------- helpers ----------
  const LOC = window.WH_LOCALE || 'th-TH';
  const nf = new Intl.NumberFormat(LOC, { maximumFractionDigits: 3 });
  const mf = new Intl.NumberFormat(LOC, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const num = (x) => nf.format(Number(x || 0));
  const money = (x) => (x == null ? '-' : '฿' + mf.format(Number(x)));
  const pad = (n) => String(n).padStart(2, '0');
  const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
  const dateTh = (s) => { if (!s) return '-'; const [y, m, d] = s.slice(0, 10).split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString(LOC, { day: 'numeric', month: 'short', year: '2-digit' }); };
  const timeTh = (s) => (s ? `${dateTh(s)} ${s.slice(11, 16)}` : '-');
  const daysLeft = (s) => { if (!s) return null; const [y, m, d] = s.split('-').map(Number); const t = new Date(); return Math.round((new Date(y, m - 1, d) - new Date(t.getFullYear(), t.getMonth(), t.getDate())) / 864e5); };
  const MOVE = { RECEIPT: 'รับเข้า', OPENING: 'ยอดยกมา', SALE: 'ขาย', ISSUE: 'เบิก', REVERSAL: 'ยกเลิก', TRANSFER_OUT: 'โอนออก', TRANSFER_IN: 'โอนเข้า',
    ADJUST: 'ปรับยอดจากการนับ', PICK_OUT: 'หยิบออก', PICK_IN: 'เข้าจุดแพ็ก', RETURN_IN: 'ลูกค้าคืน', RETURN: 'คืนผู้ขาย', WRITEOFF: 'ตัดของเสีย' };

  const store = reactive({ q: '', qn: 0, unread: 0, sheet: false, me: null, warehouses: [], wid: null, route: 'home', toast: null, units: [], cats: [], booting: true });
  const can = (p) => !!store.me && store.me.permissions.includes(p);
  const cachedProducts = () => { try { return JSON.parse(localStorage.getItem('wh-cache-products')) || []; } catch (e) { return []; } };
  const net = reactive({ outbox: Api.outbox().length, offline: Api.isOffline(), failed: Api.failed().length });
  const syncNet = () => { net.outbox = Api.outbox().length; net.offline = Api.isOffline(); net.failed = Api.failed().length; };
  Api.onChange(syncNet); addEventListener('online', syncNet); addEventListener('offline', syncNet);
  const queuedMsg = (label) => toast(`ยังไม่มีอินเทอร์เน็ต: เก็บ "${label}" ไว้ในเครื่อง จะส่งให้เองเมื่อออนไลน์`);
  let toastTimer;
  function toast(text, err) { store.toast = { text, err }; clearTimeout(toastTimer); toastTimer = setTimeout(() => (store.toast = null), 3500); }
  const errText = (e) => (e && e.body && e.body.message) || (e && e.message) || 'เกิดข้อผิดพลาด';

  function go(r) { if (location.hash !== '#' + r) location.hash = r; else store.route = r; }
  function readHash() { store.route = location.hash.slice(1) || 'home'; }
  addEventListener('hashchange', () => { readHash(); scrollTo(0, 0); });

  async function boot() {
    readHash();
    if (Api.hasToken()) {
      try { await afterLogin(); } catch (e) { Api.logout(); }
    }
    store.booting = false;
  }
  async function afterLogin() {
    store.me = await Api.get('/auth/me');
    const [w, u, c] = await Promise.all([Api.get('/warehouses'), Api.get('/units'), Api.get('/categories')]);
    store.warehouses = w; store.units = u; store.cats = c;
    Api.get('/alerts').then((a) => (store.unread = a.length)).catch(() => { });
    Api.getCached('/products?size=200', 'wh-cache-products').catch(() => { });
    Api.flush();
    let saved = null; try { saved = +localStorage.getItem('wh-wid'); } catch (e) { }
    store.wid = (w.find((x) => x.id === saved) || w[0] || {}).id || null;
  }
  watch(() => store.wid, (v) => { try { localStorage.setItem('wh-wid', v); } catch (e) { } });

  const P = (d) => `<path d="${d}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`;
  const ICONS = {
    home: P('M3 11 12 4l9 7v9h-6v-6H9v6H3z'),
    chat: P('M4 5h16v11H9l-5 4zM8 9h8M8 12h5'),
    camera: P('M4 8h3l2-3h6l2 3h3v11H4zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z'),
    dash: P('M4 4h7v7H4zM13 4h7v4h-7zM13 10h7v10h-7zM4 13h7v7H4z'),
    products: P('M21 8 12 3 3 8v8l9 5 9-5zM3 8l9 5 9-5M12 13v8'),
    stock: P('M12 3 3 7.5 12 12l9-4.5zM3 12l9 4.5 9-4.5M3 16.5 12 21l9-4.5'),
    low: P('M3 7l6 6 4-4 8 8M21 11v6h-6'),
    receive: P('M12 3v12M7 10l5 5 5-5M4 19h16'),
    issue: P('M12 21V9M7 14l5-5 5 5M4 5h16'),
    bell: P('M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4'),
    user: P('M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0'),
    search: P('M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4'),
    chev: P('m6 9 6 6 6-6'),
    right: P('m9 6 6 6-6 6'),
    out: P('M7 17 17 7M8 7h9v9'),
    plus: P('M12 5v14M5 12h14'),
    logout: P('M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10'),
    grid: P('M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z'),
    cal: P('M4 6h16v14H4zM4 10h16M8 3v4M16 3v4'),
    check: P('m5 12 5 5 9-10'),
    transfer: P('M4 8h13l-3-3M20 16H7l3 3'),
    count: P('M9 4h6v3H9zM7 5H5v16h14V5h-2M9 12l2 2 4-4M9 17h6'),
    po: P('M3 4h2l2 11h11l2-8H6M9 20h.01M17 20h.01'),
    truck: P('M3 6h11v10H3zM14 9h4l3 3v4h-7M7 19a2 2 0 1 0 0-.01M17 19a2 2 0 1 0 0-.01'),
    order: P('M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6'),
    wave: P('M4 19V9M10 19V5M16 19v-7M22 19H2'),
    people: P('M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21a7 7 0 0 1 14 0M16 4a4 4 0 0 1 0 7M18 14a6 6 0 0 1 4 7'),
    report: P('M4 20V4h11l5 5v11zM14 4v6h6M8 16v-3M12 16v-6M16 16v-2'),
    kpi: P('M4 18a8 8 0 1 1 16 0M12 18l4-6'),
    upload: P('M12 16V4M7 9l5-5 5 5M4 20h16'),
    shield: P('M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6zM9 12l2 2 4-4'),
    gear: P('M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19 12l2-1-2-4-2 1-2-1-1-2h-4l-1 2-2 1-2-1-2 4 2 1v0l-2 1 2 4 2-1 2 1 1 2h4l1-2 2-1 2 1 2-4z'),
    book: P('M4 5a2 2 0 0 1 2-2h14v16H6a2 2 0 0 0-2 2zM4 19V5M8 7h8'),
    cloud: P('M7 18h10a4 4 0 0 0 .5-8A6 6 0 0 0 6 9a4.5 4.5 0 0 0 1 9zM4 4l16 16'),
    ret: P('M9 14 4 9l5-5M4 9h11a5 5 0 0 1 0 10h-3'),
    tag: P('M3 12V4h8l10 10-8 8zM7.5 8.5h.01'),
    wh: P('M3 21V8l9-5 9 5v13M7 21v-8h10v8M7 17h10'),
    save: P('M12 4v11M7 10l5 5 5-5M5 20h14'),
    more: '<circle cx="5" cy="12" r="2" fill="currentColor"/><circle cx="12" cy="12" r="2" fill="currentColor"/><circle cx="19" cy="12" r="2" fill="currentColor"/>',
  };
  const Icon = (name) => h('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true', innerHTML: ICONS[name] });

  // first-steps checklist on the home page (kept in this browser)
  const STEP_KEY = 'wh-steps';
  const stepsAll = reactive((() => { try { return JSON.parse(localStorage.getItem(STEP_KEY)) || {}; } catch (e) { return {}; } })());
  const stepDone = (k) => !!store.me && !!(stepsAll[store.me.username] || {})[k];
  function saveSteps() { try { localStorage.setItem(STEP_KEY, JSON.stringify(stepsAll)); } catch (e) { } }
  function markStep(k) { if (!store.me || stepDone(k)) return; const u = store.me.username; stepsAll[u] = { ...(stepsAll[u] || {}), [k]: true }; saveSteps(); }
  function clearSteps() { Object.keys(stepsAll).forEach((k) => delete stepsAll[k]); saveSteps(); }

  // ---------- shared pieces ----------
  /** Shrink a photo on the phone before sending it: saves mobile data and time. Returns a JPEG Blob. */
  function shrinkPhoto(file, maxPx = 1280, quality = 0.85) {
    return new Promise((ok, bad) => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, maxPx / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.width * scale)); c.height = Math.max(1, Math.round(img.height * scale));
        const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(img.src);
        c.toBlob((b) => (b ? ok(b) : bad(new Error('ย่อรูปไม่สำเร็จ'))), 'image/jpeg', quality);
      };
      img.onerror = () => { URL.revokeObjectURL(img.src); bad(new Error('เปิดรูปนี้ไม่ได้ ลองรูป JPG หรือ PNG')); };
      img.src = URL.createObjectURL(file);
    });
  }

  /** Product photo, or a coloured tile with the first letter when there is none. */
  const ProductImg = {
    props: ['p', 'size', 'cls'],
    setup(props) {
      const url = ref(null);
      async function load() {
        url.value = null;
        const p = props.p;
        if (!p || !p.image_ver) return;
        try { url.value = await Api.imageUrl(p.id, p.image_ver, props.size || 'thumb'); } catch (e) { url.value = null; }
      }
      watch(() => props.p && `${props.p.id}|${props.p.image_ver}|${props.size}`, load, { immediate: true });
      return () => {
        const p = props.p || {}, cls = 'pimg ' + (props.cls || '');
        if (url.value) return html`<img class=${cls} src=${url.value} alt=${p.name || 'รูปสินค้า'} loading="lazy" />`;
        const ch = (p.name || '?').trim().charAt(0);
        const hue = [...String(p.sku || p.name || '')].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 7);
        return html`<span class=${cls + ' ph'} style=${{ background: `hsl(${hue} 45% 92%)`, color: `hsl(${hue} 45% 32%)` }} aria-hidden="true">${ch}</span>`;
      };
    },
  };

  /** Photo of one product with buttons to take, choose or remove it (needs product.edit to change). */
  const PhotoEdit = {
    props: ['p', 'onChanged'],
    setup(props) {
      const busy = ref(false), sure = ref(false), msg = ref('');
      async function pick(e) {
        const f = e.target.files && e.target.files[0]; e.target.value = '';
        if (!f) return;
        busy.value = true; msg.value = '';
        try {
          const blob = await shrinkPhoto(f);
          const r = await Api.uploadImage(props.p.id, blob);
          toast('บันทึกรูปสินค้าแล้ว'); props.onChanged(r.image_ver);
        } catch (err) { msg.value = err.message && !err.status ? err.message : errText(err); }
        busy.value = false;
      }
      async function remove() {
        if (!sure.value) { sure.value = true; return; }
        busy.value = true;
        try { await Api.del(`/products/${props.p.id}/image`); toast('ลบรูปแล้ว'); props.onChanged(null); } catch (err) { msg.value = errText(err); }
        busy.value = false; sure.value = false;
      }
      return () => html`<div class="photo-box">
        <${ProductImg} p=${props.p} size="full" cls="big" />
        ${can('product.edit') ? html`<div class="photo-actions">
          <label class=${'btn-like' + (busy.value ? ' dis' : '')}>${Icon('camera')} ถ่ายรูป<input id="photo-camera" class="hidden-file" type="file" accept="image/*" capture="environment" disabled=${busy.value} onChange=${pick} /></label>
          <label class=${'btn-like' + (busy.value ? ' dis' : '')}>เลือกจากเครื่อง<input id="photo-file" class="hidden-file" type="file" accept="image/jpeg,image/png,image/webp" disabled=${busy.value} onChange=${pick} /></label>
          ${props.p.image_ver ? html`<button type="button" id="photo-delete" class=${sure.value ? 'danger' : ''} disabled=${busy.value} onClick=${remove}>${sure.value ? 'แตะอีกครั้งเพื่อลบรูป' : 'ลบรูป'}</button>` : null}
        </div>` : null}
        ${busy.value ? html`<div class="muted">กำลังบันทึกรูป…</div>` : null}
        ${msg.value ? html`<div class="err-text">${msg.value}</div>` : null}
      </div>`;
    },
  };

  const ProductPicker = {
    props: ['placeholder', 'onPick'],
    setup(props) {
      const q = ref(''), list = ref([]), open = ref(false), errMsg = ref('');
      let t;
      watch(q, (v) => {
        clearTimeout(t); errMsg.value = '';
        if (!v.trim()) { list.value = []; return; }
        t = setTimeout(async () => {
          try { list.value = (await Api.get('/products?q=' + encodeURIComponent(v.trim()))).slice(0, 8); open.value = true; }
          catch (e) {
            if (e.status !== 0) { errMsg.value = errText(e); return; }
            const s2 = v.trim().toLowerCase();  // offline: search the copy saved on this device
            list.value = cachedProducts().filter((p) => p.name.toLowerCase().includes(s2) || p.sku.toLowerCase().includes(s2) || p.barcodes.some((b) => b.barcode === v.trim())).slice(0, 8);
            open.value = true;
          }
        }, 200);
      });
      function choose(p) { props.onPick(p); q.value = ''; list.value = []; open.value = false; }
      async function enter(e) {
        if (e) e.preventDefault();
        const v = q.value.trim(); if (!v) return;
        try { choose(await Api.get('/products/by-barcode/' + encodeURIComponent(v))); }
        catch (err) {
          const hit = err.status === 0 && cachedProducts().find((p) => p.sku === v || p.barcodes.some((b) => b.barcode === v));
          const packHit = !hit && err.status === 0 && cachedProducts().find((p) => (p.packs || []).some((k) => k.barcode === v));   // a case barcode, offline
          if (packHit) choose({ ...packHit, scanned_pack: packHit.packs.find((k) => k.barcode === v) });
          else if (hit) choose(hit); else if (list.value.length === 1) choose(list.value[0]); else errMsg.value = errText(err);
        }
      }
      let scanner = null;
      function camera() {
        if (!window.WHScan) { errMsg.value = 'เปิดกล้องไม่ได้ในเบราว์เซอร์นี้'; return; }
        scanner = window.WHScan.open((code) => { q.value = code; enter(); });
      }
      onUnmounted(() => { if (scanner) scanner.stop(); });
      return () => html`<div class="scan">
        <form onSubmit=${enter}>
          <label><span>สแกนบาร์โค้ด หรือพิมพ์ชื่อ / SKU</span>
            <div class="scan-row">
              <input id="scan-input" inputmode="search" enterkeyhint="search" autocomplete="off" placeholder=${props.placeholder || 'เช่น 8851000000000 หรือ ปากกา'}
                value=${q.value} onInput=${(e) => (q.value = e.target.value)} onFocus=${() => (open.value = true)} />
              <button type="button" id="scan-camera" class="cam-btn" aria-label="สแกนด้วยกล้อง" title="สแกนด้วยกล้อง" onClick=${camera}>${Icon('camera')}</button>
            </div></label>
        </form>
        ${errMsg.value ? html`<div class="err-text">${errMsg.value}</div>` : null}
        ${open.value && list.value.length ? html`<div class="sugg">${list.value.map((p) => html`
          <button type="button" class="with-img" onClick=${() => choose(p)}><${ProductImg} p=${p} cls="sm" /><span><b>${p.name}</b><br/><small class="muted">${p.sku} · คงเหลือ ${num(p.on_hand)} ${p.unit.name}</small></span></button>`)}</div>` : null}
      </div>`;
    },
  };

  // ---------- pages ----------
  const LangBtn = (extra) => h('button', { type: 'button', class: 'lang-btn' + (extra ? ' ' + extra : ''), id: 'lang-btn', translate: 'no',
    'aria-label': window.WH_LANG === 'en' ? 'เปลี่ยนเป็นภาษาไทย' : 'Switch to English', onClick: () => window.WH_setLang(window.WH_LANG === 'en' ? 'th' : 'en'),
    innerHTML: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M3 12h18M12 3c2.6 2.6 3.8 5.6 3.8 9s-1.2 6.4-3.8 9c-2.6-2.6-3.8-5.6-3.8-9S9.4 5.6 12 3z" fill="none" stroke="currentColor" stroke-width="1.8"/></svg><span>' + (window.WH_LANG === 'en' ? 'ไทย' : 'EN') + '</span>' });

  const PwInput = (id, val, set, auto, ph) => {
    const show = ref(false);
    return () => html`<span class="pw-wrap"><input id=${id} type=${show.value ? 'text' : 'password'} autocomplete=${auto} placeholder=${ph || ''} value=${val()} onInput=${(e) => set(e.target.value)} />
      <button type="button" class="pw-eye" aria-label=${show.value ? 'ซ่อนรหัสผ่าน' : 'แสดงรหัสผ่าน'} onClick=${() => (show.value = !show.value)}>${show.value ? 'ซ่อน' : 'แสดง'}</button></span>`;
  };

  const Login = {
    setup() {
      const username = ref(''), password = ref(''), busy = ref(false), msg = ref(''), mode = ref('login'), open = ref(null), done = ref('');
      const reg = reactive({ username: '', full_name: '', password: '', password2: '', note: '' });
      const pwLogin = PwInput('login-pass', () => password.value, (v) => (password.value = v), 'current-password');
      const pwReg = PwInput('reg-pass', () => reg.password, (v) => (reg.password = v), 'new-password', 'อย่างน้อย 8 ตัว');
      const pwReg2 = PwInput('reg-pass2', () => reg.password2, (v) => (reg.password2 = v), 'new-password');
      onMounted(async () => { try { open.value = (await Api.get('/auth/signup-open')).open; } catch (e) { open.value = false; } });
      async function submit(e) {
        e && e.preventDefault(); busy.value = true; msg.value = '';
        try { await Api.login(username.value.trim(), password.value); await afterLogin(); go('home'); }
        catch (err) { msg.value = errText(err); }
        busy.value = false;
      }
      async function register(e) {
        e && e.preventDefault(); msg.value = '';
        if (!/^[a-zA-Z0-9_.-]{3,50}$/.test(reg.username.trim())) { msg.value = 'ชื่อผู้ใช้ใช้ได้เฉพาะ a-z 0-9 _ . - อย่างน้อย 3 ตัว'; return; }
        if (!reg.full_name.trim()) { msg.value = 'กรุณาใส่ชื่อ-นามสกุล'; return; }
        if (reg.password.length < 8) { msg.value = 'รหัสผ่านต้องมีอย่างน้อย 8 ตัว'; return; }
        if (reg.password !== reg.password2) { msg.value = 'รหัสผ่านสองช่องไม่ตรงกัน'; return; }
        busy.value = true;
        try {
          const r = await Api.post('/auth/register', { username: reg.username.trim(), full_name: reg.full_name.trim(), password: reg.password, note: reg.note.trim() || null });
          done.value = r.message; username.value = reg.username.trim().toLowerCase(); password.value = '';
          Object.assign(reg, { username: '', full_name: '', password: '', password2: '', note: '' }); mode.value = 'login';
        } catch (err) { msg.value = errText(err); }
        busy.value = false;
      }
      const toMode = (m) => { mode.value = m; msg.value = ''; done.value = ''; };
      function quick(u) { username.value = u; password.value = 'demo1234'; submit(); }
      return () => html`<div class="login"><div class="card">
        <div class="brand spread" style="color:var(--ink)"><span class="row" style="gap:10px">${Logo()} ระบบคลังสินค้าร้านเครื่องเขียน</span>${LangBtn()}</div>
        ${mode.value === 'login' ? html`
        <h1>เข้าสู่ระบบ</h1>
        ${done.value ? html`<div class="ok-text">${done.value}</div>` : null}
        <form onSubmit=${submit} style="display:grid;gap:12px">
          <label><span>ชื่อผู้ใช้</span><input id="login-user" autocomplete="username" autocapitalize="none" value=${username.value} onInput=${(e) => (username.value = e.target.value)} /></label>
          <label><span>รหัสผ่าน</span>${pwLogin()}</label>
          ${msg.value ? html`<div class="err-text">${msg.value}</div>` : null}
          <button class="main" disabled=${busy.value}>${busy.value ? 'กำลังเข้า…' : 'เข้าสู่ระบบ'}</button>
        </form>
        ${open.value == null ? null : open.value ? html`<div class="center muted">ยังไม่มีบัญชี? <button type="button" class="link" id="to-register" onClick=${() => toMode('register')}>ขอเปิดบัญชีใหม่</button></div>`
          : html`<div class="center muted">ยังไม่มีบัญชี ให้ผู้ดูแลระบบสร้างให้ที่เมนูผู้ใช้และสิทธิ์</div>`}` : html`
        <h1>ขอเปิดบัญชีใหม่</h1>
        <div class="muted">ผู้ดูแลระบบจะอนุมัติและกำหนดบทบาทกับคลังที่ใช้ได้ก่อน จึงจะเข้าใช้ได้</div>
        <form onSubmit=${register} style="display:grid;gap:12px">
          <label><span>ชื่อ-นามสกุล</span><input id="reg-name" autocomplete="name" value=${reg.full_name} onInput=${(e) => (reg.full_name = e.target.value)} /></label>
          <label><span>ชื่อผู้ใช้ (ภาษาอังกฤษหรือตัวเลข)</span><input id="reg-user" autocomplete="username" autocapitalize="none" value=${reg.username} onInput=${(e) => (reg.username = e.target.value)} /></label>
          <label><span>รหัสผ่าน</span>${pwReg()}</label>
          <label><span>ยืนยันรหัสผ่าน</span>${pwReg2()}</label>
          <label><span>ตำแหน่งหรือคลังที่ทำงาน (ไม่บังคับ)</span><input id="reg-note" maxlength="300" placeholder="เช่น พนักงานคลังขอนแก่น" value=${reg.note} onInput=${(e) => (reg.note = e.target.value)} /></label>
          ${msg.value ? html`<div class="err-text">${msg.value}</div>` : null}
          <button class="main" disabled=${busy.value}>${busy.value ? 'กำลังส่ง…' : 'ส่งคำขอ'}</button>
          <button type="button" onClick=${() => toMode('login')}>กลับไปเข้าสู่ระบบ</button>
        </form>`}
        ${Api.mode === 'demo' && mode.value === 'login' ? html`<div class="who-list">
          <div class="demo-note">เดโม: แตะเพื่อเข้าในบทบาทต่าง ๆ (รหัสผ่าน demo1234) ข้อมูลเป็นตัวอย่างและเก็บในเครื่องนี้เท่านั้น</div>
          ${window.DemoAPI.users.map((u) => html`<button type="button" class="item" onClick=${() => quick(u.username)}>
            <span class="l"><b>${u.role_name}</b><small>${u.full_name} · ${u.username}</small></span><span class="badge gray">เข้าใช้</span></button>`)}
        </div>` : null}
      </div></div>`;
    },
  };

  const ChangePassword = {
    setup() {
      const f = reactive({ old: '', pw: '', pw2: '' }), msg = ref(''), busy = ref(false), openForm = ref(false);
      const a = PwInput('cp-old', () => f.old, (v) => (f.old = v), 'current-password');
      const b = PwInput('cp-new', () => f.pw, (v) => (f.pw = v), 'new-password', 'อย่างน้อย 8 ตัว');
      const c = PwInput('cp-new2', () => f.pw2, (v) => (f.pw2 = v), 'new-password');
      async function save(e) {
        e.preventDefault(); msg.value = '';
        if (f.pw.length < 8) { msg.value = 'รหัสผ่านใหม่ต้องมีอย่างน้อย 8 ตัว'; return; }
        if (f.pw !== f.pw2) { msg.value = 'รหัสผ่านใหม่สองช่องไม่ตรงกัน'; return; }
        busy.value = true;
        try { await Api.changePassword(f.old, f.pw); Object.assign(f, { old: '', pw: '', pw2: '' }); openForm.value = false; toast('เปลี่ยนรหัสผ่านแล้ว เครื่องอื่นที่เข้าไว้จะต้องเข้าสู่ระบบใหม่'); }
        catch (err) { msg.value = errText(err); }
        busy.value = false;
      }
      return () => html`<div class="panel"><div class="sec"><span class="dot">${Icon('user')}</span><h2>รหัสผ่าน</h2></div>
        ${openForm.value ? html`<form onSubmit=${save} style="display:grid;gap:10px">
          <label><span>รหัสผ่านเดิม</span>${a()}</label><label><span>รหัสผ่านใหม่</span>${b()}</label><label><span>ยืนยันรหัสผ่านใหม่</span>${c()}</label>
          ${msg.value ? html`<div class="err-text">${msg.value}</div>` : null}
          <div class="row"><button class="main" disabled=${busy.value}>บันทึกรหัสผ่านใหม่</button><button type="button" onClick=${() => (openForm.value = false)}>ยกเลิก</button></div></form>`
          : html`<button id="cp-open" onClick=${() => (openForm.value = true)}>เปลี่ยนรหัสผ่าน</button>`}</div>`;
    },
  };

  const CHART = ['#d7182a', '#1c2541', '#9aa0b2', '#f2848d', '#46557d', '#d5d8e1'];
  const greet = () => { const hr = new Date().getHours(); return hr < 12 ? 'สวัสดีตอนเช้า' : hr < 17 ? 'สวัสดีตอนบ่าย' : 'สวัสดีตอนเย็น'; };
  const shortDay = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString(LOC, { weekday: 'short', day: 'numeric' }); };
  const SecHead = (icon, title, stats) => html`<div class="sec"><span class="dot">${Icon(icon)}</span><h2>${title}</h2>
    ${stats ? html`<div class="stats">${stats.map(([k, v]) => html`<span>${k}: <b>${v}</b></span>`)}</div>` : null}</div>`;
  const STEP_ICON = { products: 'search', receive: 'receive', issue: 'issue', alerts: 'bell' };

  const FirstSteps = {
    setup() {
      return () => {
        if (stepDone('hidden')) return null;
        const list = [
          ['search', 'ค้นหาสินค้า', 'พิมพ์ชื่อ SKU หรือสแกนบาร์โค้ด', 'products', true],
          ['receive', 'รับสินค้าเข้า', 'บันทึกใบรับพร้อมล็อตและวันหมดอายุ', 'receive', can('receipt.create')],
          ['issue', 'ขาย / เบิกออก', 'ระบบเลือกล็อตที่หมดอายุก่อนให้เอง', 'issue', can('issue.create')],
          ['alerts', 'ดูการแจ้งเตือน', 'ของใกล้หมดและล็อตใกล้หมดอายุ', 'alerts', true],
        ].filter((x) => x[4]);
        const done = list.filter((x) => stepDone(x[0])).length;
        const next = list.find((x) => !stepDone(x[0]));
        return html`<div class="card greet">
          <div class="spread"><div><h2>${greet()}, ${store.me.full_name}</h2><div class="muted">ทำแล้ว ${done} จาก ${list.length} ขั้นตอนเริ่มต้น</div></div>
            <button class="link" onClick=${() => markStep('hidden')}>ซ่อน</button></div>
          <div class="seg">${list.map((x) => html`<i class=${stepDone(x[0]) ? 'on' : ''}></i>`)}</div>
          ${next ? html`<div class="step"><span class="sq">${Icon(STEP_ICON[next[3]])}</span><span class="l"><b>${next[1]}</b><small>${next[2]}</small></span>
              <span class="r"><button class="link" onClick=${() => markStep(next[0])}>ข้าม</button><button class="main sm" onClick=${() => go(next[3])}>เริ่ม</button></span></div>`
            : html`<div class="step"><span class="sq ok">${Icon('check')}</span><span class="l"><b>ครบทุกขั้นแล้ว</b><small>ลองใช้งานต่อได้ตามสบาย</small></span></div>`}
        </div>`;
      };
    },
  };

  function Gauge(pct, label = 'สต็อกเพียงพอ') {
    const p = Math.max(0, Math.min(100, Number(pct) || 0));
    return h('svg', { class: 'gauge', viewBox: '0 0 200 118', role: 'img', 'aria-label': `${label} ${p}%`,
      innerHTML: `<path d="M20 100 A80 80 0 0 1 180 100" pathLength="100" fill="none" stroke="#e6e8ef" stroke-width="18" stroke-linecap="round"/>
        <path d="M20 100 A80 80 0 0 1 180 100" pathLength="100" fill="none" stroke="#d7182a" stroke-width="18" stroke-linecap="round" stroke-dasharray="${p} 100"/>
        <text x="100" y="92" text-anchor="middle" font-size="30" font-weight="700" fill="currentColor">${p}%</text>
        <text x="20" y="116" text-anchor="middle" font-size="11" fill="#6b7287">0</text><text x="180" y="116" text-anchor="middle" font-size="11" fill="#6b7287">100</text>` });
  }

  const Home = {
    setup() {
      const d = ref(null), err = ref('');
      async function load() { try { d.value = await Api.get('/dashboard/summary'); store.unread = d.value.unread_alerts; } catch (e) { err.value = errText(e); } }
      onMounted(load);
      return () => {
        if (err.value) return html`<div class="panel err-text">${err.value}</div>`;
        if (!d.value) return html`<div class="panel muted">กำลังโหลด…</div>`;
        const D = d.value;
        const max = Math.max(1, ...D.last7.flatMap((x) => [+x.in, +x.out]));
        const totIn = D.last7.reduce((a, x) => a + +x.in, 0), totOut = D.last7.reduce((a, x) => a + +x.out, 0);
        const catTotal = D.by_category.reduce((a, c) => a + +c.qty, 0) || 1;
        let acc = 0;
        const stops = D.by_category.map((c, i) => { const a0 = acc; acc += 360 * c.qty / catTotal; return `${CHART[i % CHART.length]} ${a0}deg ${acc}deg`; }).join(',');
        const topMax = Math.max(1, ...D.top_out.map((x) => +x.qty));
        return html`
          <${FirstSteps} />
          <div class="quick">
            ${can('receipt.create') ? html`<button class="qrow" onClick=${() => go('receive')}><span>รับสินค้าเข้าใหม่</span>${Icon('out')}</button>` : null}
            ${can('issue.create') ? html`<button class="qrow" onClick=${() => go('issue')}><span>ขาย / เบิกออกใหม่</span>${Icon('out')}</button>` : null}
            ${can('product.edit') ? html`<button class="qrow" onClick=${() => go('product-new')}><span>เพิ่มสินค้าใหม่</span>${Icon('out')}</button>`
              : html`<button class="qrow" onClick=${() => go('products')}><span>ค้นหาสินค้า</span>${Icon('out')}</button>`}
          </div>
          ${SecHead('dash', 'ภาพรวมคลัง', [['สินค้า', D.product_count], ['ใกล้หมด', D.low_stock], ['ใกล้หมดอายุ', D.near_expiry_lots]])}
          <div class="kpis">
            <div class="kpi"><small>มูลค่าสต็อก</small><b>${D.stock_value == null ? 'ไม่มีสิทธิ์ดู' : money(D.stock_value)}</b><span>${D.product_count} รายการ · รวมทุกคลัง · ราคาทุนเฉลี่ย</span></div>
            <button class=${'kpi' + (D.low_stock ? ' hot' : '')} onClick=${() => go('stock-low')}><small>ของใกล้หมด</small><b>${D.low_stock}</b><span>ต่ำกว่าจุดสั่งซื้อ</span></button>
            <button class=${'kpi' + (D.near_expiry_lots ? ' hot' : '')} onClick=${() => go('alerts')}><small>ล็อตใกล้หมดอายุ</small><b>${D.near_expiry_lots}</b><span>ภายใน 30 วัน</span></button>
            <button class="kpi" onClick=${() => go('alerts')}><small>แจ้งเตือนที่ยังไม่อ่าน</small><b>${D.unread_alerts}</b><span>แตะเพื่อดู</span></button>
          </div>
          <div class="charts">
            <div class="card wide">${SecHead('cal', 'เข้า–ออก 7 วันล่าสุด', [['รับเข้า', num(totIn)], ['จ่ายออก', num(totOut)]])}
              <div class="legend"><span class="k-in">รับเข้า</span><span class="k-out">จ่ายออก</span></div>
              <div class="vbars">${D.last7.map((x) => html`<div class="vb"><div class="cols">
                <i class="in" style=${{ height: (100 * x.in / max) + '%' }} title=${'รับเข้า ' + num(x.in)}></i>
                <i class="out" style=${{ height: (100 * x.out / max) + '%' }} title=${'จ่ายออก ' + num(x.out)}></i></div><span>${shortDay(x.day)}</span></div>`)}</div>
            </div>
            <div class="card">${SecHead('stock', 'สต็อกตามหมวด', [['รวม', num(catTotal)]])}
              <div class="donut-wrap"><div class="donut" style=${{ background: `conic-gradient(${stops || '#e6e8ef 0deg 360deg'})` }}><span><b>${D.by_category.length}</b><small>หมวด</small></span></div>
                <ul class="legend-list">${D.by_category.map((c, i) => html`<li><i style=${{ background: CHART[i % CHART.length] }}></i><span>${c.name}</span><b>${Math.round(100 * c.qty / catTotal)}%</b></li>`)}</ul></div>
            </div>
            <div class="card">${SecHead('check', 'สุขภาพสต็อก', null)}
              ${Gauge(D.healthy_pct)}<div class="muted center">สัดส่วนสินค้าที่มีของมากกว่าจุดสั่งซื้อ</div>
            </div>
            <div class="card">${SecHead('issue', 'ขายออกมากสุด 30 วัน', null)}
              <div class="hbars">${D.top_out.map((x) => html`<div class="hb"><span class="nm">${x.name}</span><span class="t"><i style=${{ width: (100 * x.qty / topMax) + '%' }}></i></span><b>${num(x.qty)}</b></div>`)}
                ${!D.top_out.length ? html`<div class="muted">ยังไม่มีการขายใน 30 วัน</div>` : null}</div>
            </div>
            <div class="card wide">${SecHead('stock', 'ความเคลื่อนไหวล่าสุด', [['แจ้งเตือนค้าง', D.unread_alerts]])}
              <table class="stack"><thead><tr><th>เวลา</th><th>สินค้า</th><th>ประเภท</th><th class="n">จำนวน</th></tr></thead>
                <tbody>${D.recent_moves.map((m) => html`<tr><td data-l="เวลา">${timeTh(m.at)}</td><td data-l="สินค้า">${m.product}</td>
                  <td data-l="ประเภท"><span class=${'pill p-' + m.type}>${m.label}</span></td>
                  <td data-l="จำนวน" class=${'n ' + (+m.qty < 0 ? 'neg' : 'pos')}>${+m.qty > 0 ? '+' : ''}${num(m.qty)}</td></tr>`)}</tbody></table>
            </div>
          </div>`;
      };
    },
  };

  const Products = {
    props: ['lowOnly', 'startAdd'],
    setup(props) {
      const q = ref(store.q || ''), rows = ref([]), err = ref(''), loaded = ref(false), adding = ref(!!props.startAdd && can('product.edit'));
      store.q = ''; markStep('search');
      let t;
      async function load() { try { rows.value = await Api.get(`/products?q=${encodeURIComponent(q.value)}${props.lowOnly ? '&low=true' : ''}`); err.value = ''; } catch (e) { err.value = errText(e); } loaded.value = true; }
      watch(q, () => { clearTimeout(t); t = setTimeout(load, 200); });
      onMounted(load);
      return () => html`
        <div class="spread"><h1>${props.lowOnly ? 'ของใกล้หมด' : 'สินค้า'}</h1>${can('product.edit') && !props.lowOnly ? html`<button class="main" onClick=${() => (adding.value = !adding.value)}>${adding.value ? 'ปิด' : '+ เพิ่มสินค้า'}</button>` : null}</div>
        ${adding.value ? html`<${ProductForm} onDone=${() => { adding.value = false; load(); }} />` : null}
        <label><span>ค้นหา / สแกนบาร์โค้ด</span><input id="product-search" inputmode="search" value=${q.value} onInput=${(e) => (q.value = e.target.value)} placeholder="ชื่อ, SKU หรือบาร์โค้ด" /></label>
        ${err.value ? html`<div class="err-text">${err.value}</div>` : null}
        <div class="list">${rows.value.map((p) => {
          const low = p.reorder_point > 0 && +p.on_hand <= +p.reorder_point;
          return html`<button class="item with-img" onClick=${() => go('product-' + p.id)}>
            <${ProductImg} p=${p} />
            <span class="l"><b>${p.name}</b><small>${p.sku} · ${p.category ? p.category.name : 'ไม่มีหมวด'}${p.track_expiry ? ' · มีวันหมดอายุ' : ''}</small></span>
            <span class="r"><span class="qty">${num(p.on_hand)}</span> <small>${p.unit.name}</small><br/>${low ? html`<span class="badge">ใกล้หมด</span>` : html`<span class="badge ok">พอ</span>`}</span></button>`;
        })}${!rows.value.length ? html`<div class="muted">${loaded.value ? 'ไม่พบสินค้า' : 'กำลังโหลด…'}</div>` : null}</div>`;
    },
  };

  /** Add a product, or edit one (props.edit). Packs: bigger units it is bought or sold in, e.g. 1 ลัง = 24 ชิ้น. */
  const ProductForm = {
    props: ['onDone', 'edit'],
    setup(props) {
      const e0 = props.edit;
      const f = reactive(e0 ? { sku: e0.sku, name: e0.name, category_id: e0.category ? e0.category.id : '', base_unit_id: e0.unit.id, sale_price: String(+e0.sale_price),
        reorder_point: String(+e0.reorder_point), reorder_qty: String(+e0.reorder_qty), track_expiry: e0.track_expiry, barcode: e0.barcodes.map((b) => b.barcode).join(', '), is_active: e0.is_active }
        : { sku: '', name: '', category_id: '', base_unit_id: store.units[0] && store.units[0].id, sale_price: '', reorder_point: '', reorder_qty: '', track_expiry: false, barcode: '', is_active: true });
      const packs = ref((e0 ? e0.packs : []).map((k) => reactive({ unit_id: k.unit_id, factor: String(+k.factor), barcode: k.barcode || '' })));
      const msg = ref(''), busy = ref(false), photo = ref(null), preview = ref(null);
      async function choosePhoto(e) {
        const file = e.target.files && e.target.files[0]; e.target.value = '';
        if (!file) return;
        try { photo.value = await shrinkPhoto(file); if (preview.value) URL.revokeObjectURL(preview.value); preview.value = URL.createObjectURL(photo.value); }
        catch (err) { msg.value = err.message; }
      }
      const skuChanged = () => !e0 || f.sku.trim() !== e0.sku;
      const skuBad = () => !!f.sku.trim() && skuChanged() && !WH_SKU_RE.test(f.sku.trim());
      const codes = () => [...new Set(f.barcode.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean))];
      const packBody = () => packs.value.filter((k) => k.unit_id && +k.factor > 0).map((k) => ({ unit_id: +k.unit_id, factor: k.factor, barcode: k.barcode.trim() || null }));
      async function save(e) {
        e.preventDefault(); busy.value = true; msg.value = '';
        if (packs.value.some((k) => k.unit_id && !(+k.factor > 1))) { msg.value = 'หน่วยแพ็กต้องมีจำนวนมากกว่า 1'; busy.value = false; return; }
        if (skuBad()) { msg.value = WH_SKU_MSG; busy.value = false; return; }
        try {
          const common = { name: f.name.trim(), category_id: f.category_id ? +f.category_id : null, sale_price: f.sale_price || 0, reorder_point: f.reorder_point || 0,
            reorder_qty: f.reorder_qty || 0, track_lot: f.track_expiry, track_expiry: f.track_expiry, barcodes: codes(), packs: packBody() };
          const made = e0 ? await Api.put('/products/' + e0.id, { ...common, is_active: f.is_active, ...(skuChanged() ? { sku: f.sku.trim() } : {}) })
            : await Api.post('/products', { ...common, sku: f.sku.trim(), base_unit_id: +f.base_unit_id });
          if (photo.value) {
            try { await Api.uploadImage(made.id, photo.value); } catch (err) { toast('เพิ่มสินค้าแล้ว แต่บันทึกรูปไม่สำเร็จ: ' + errText(err), true); props.onDone(made); busy.value = false; return; }
          }
          toast(e0 ? 'บันทึกสินค้าแล้ว' : 'เพิ่มสินค้าแล้ว'); props.onDone(made);
        } catch (err) { msg.value = errText(err); }
        busy.value = false;
      }
      // camera scan (barcode or QR) straight into a field, so codes need not be typed
      let scanner = null;
      function scanInto(set, max) {
        if (!window.WHScan) { msg.value = 'เปิดกล้องไม่ได้ในเบราว์เซอร์นี้'; return; }
        scanner = window.WHScan.open((code) => {
          const v = String(code || '').trim();
          if (!v) return;
          if (v.length > max) { msg.value = `รหัสที่สแกนยาว ${v.length} ตัว เกินที่ช่องนี้รับได้ (${max} ตัว)`; return; }
          msg.value = ''; set(v);
        });
      }
      onUnmounted(() => { if (scanner) scanner.stop(); });
      const addCode = (v) => { const list = codes(); if (!list.includes(v)) f.barcode = [...list, v].join(', '); };
      const camBtn = (id, label, onClick) => html`<button type="button" id=${id} class="cam-btn" aria-label=${label} title=${label} onClick=${onClick}>${Icon('camera')}</button>`;
      const field = (k, label, attrs = {}, scan = null) => html`<label><span>${label}</span>${scan
        ? html`<div class="scan-row"><input id=${'pf-' + k} value=${f[k]} onInput=${(e) => (f[k] = e.target.value)} ...${attrs} />${camBtn('pf-' + k + '-scan', 'สแกนบาร์โค้ดหรือ QR ด้วยกล้อง', scan)}</div>`
        : html`<input id=${'pf-' + k} value=${f[k]} onInput=${(e) => (f[k] = e.target.value)} ...${attrs} />`}</label>`;
      const baseName = () => (store.units.find((u) => String(u.id) === String(f.base_unit_id)) || {}).name || '';
      return () => html`<form class="panel" onSubmit=${save}><h2>${e0 ? 'แก้ไขสินค้า' : 'เพิ่มสินค้าใหม่'}</h2>
        <div class="grid2">
          <div>${field('sku', 'รหัส SKU (A-Z 0-9 - _ . /)', { required: true, maxlength: 50 }, () => scanInto((v) => (f.sku = v), 50))}${skuBad() ? html`<div class="err-line" id="pf-sku-warn">${WH_SKU_MSG}</div>` : null}</div>${field('name', 'ชื่อสินค้า', { required: true })}
          <label><span>หมวด</span><select id="pf-cat" value=${f.category_id} onChange=${(e) => (f.category_id = e.target.value)}><option value="">ไม่ระบุ</option>${store.cats.map((c) => html`<option value=${c.id}>${c.name}</option>`)}</select></label>
          <label><span>หน่วยนับหลัก</span><select id="pf-unit" disabled=${!!e0} value=${f.base_unit_id} onChange=${(e) => (f.base_unit_id = e.target.value)}>${store.units.map((u) => html`<option value=${u.id}>${u.name}</option>`)}</select></label>
          ${field('sale_price', 'ราคาขาย (บาท)', { inputmode: 'decimal' })}${field('reorder_point', 'จุดสั่งซื้อ', { inputmode: 'decimal' })}
          ${field('reorder_qty', 'จำนวนสั่งต่อครั้ง', { inputmode: 'decimal' })}${field('barcode', 'บาร์โค้ด / QR (หลายอันคั่นด้วยจุลภาค)', {}, () => scanInto(addCode, 64))}
        </div>
        <div class="packs"><b>หน่วยแพ็ก</b> <small class="muted">เช่น 1 ลัง = 24 ${baseName() || 'ชิ้น'} รับหรือขายเป็นลังได้ ระบบนับสต็อกเป็น${baseName() || 'หน่วยหลัก'}</small>
          ${packs.value.map((k, i) => html`<div class="pack-row">
            <select id=${'pf-pack-unit-' + i} aria-label="หน่วยแพ็ก" value=${k.unit_id} onChange=${(e) => (k.unit_id = e.target.value)}><option value="">เลือกหน่วย</option>${store.units.filter((u) => String(u.id) !== String(f.base_unit_id)).map((u) => html`<option value=${u.id}>${u.name}</option>`)}</select>
            <span>=</span><input id=${'pf-pack-factor-' + i} aria-label="จำนวนต่อแพ็ก" inputmode="decimal" value=${k.factor} onInput=${(e) => (k.factor = e.target.value)} /><span>${baseName()}</span>
            <input id=${'pf-pack-barcode-' + i} aria-label="บาร์โค้ดของแพ็ก" placeholder="บาร์โค้ดแพ็ก (ไม่บังคับ)" value=${k.barcode} onInput=${(e) => (k.barcode = e.target.value)} />
            ${camBtn('pf-pack-scan-' + i, 'สแกนบาร์โค้ดแพ็กด้วยกล้อง', () => scanInto((v) => (k.barcode = v), 64))}
            <button type="button" class="link" onClick=${() => packs.value.splice(i, 1)}>ลบ</button></div>`)}
          ${packs.value.length < 5 ? html`<button type="button" id="pf-add-pack" class="link" onClick=${() => packs.value.push(reactive({ unit_id: '', factor: '', barcode: '' }))}>+ เพิ่มหน่วยแพ็ก</button>` : null}</div>
        ${e0 ? null : html`<div class="photo-pick">${preview.value ? html`<img class="pimg big" src=${preview.value} alt="รูปสินค้าที่เลือก" />` : html`<span class="pimg big ph">ยังไม่มีรูป</span>`}
          <div class="photo-actions"><label class="btn-like">${Icon('camera')} ถ่ายรูปสินค้า<input id="pf-photo-camera" class="hidden-file" type="file" accept="image/*" capture="environment" onChange=${choosePhoto} /></label>
          <label class="btn-like">เลือกรูปจากเครื่อง<input id="pf-photo" class="hidden-file" type="file" accept="image/jpeg,image/png,image/webp" onChange=${choosePhoto} /></label>
          ${preview.value ? html`<button type="button" onClick=${() => { URL.revokeObjectURL(preview.value); preview.value = null; photo.value = null; }}>ไม่ใส่รูป</button>` : null}</div></div>`}
        <label class="row" style="color:var(--ink)"><input id="pf-exp" type="checkbox" style="width:22px;min-height:22px" checked=${f.track_expiry} onChange=${(e) => (f.track_expiry = e.target.checked)} /> มีล็อตและวันหมดอายุ (ตัดสต็อกแบบ FEFO)</label>
        ${e0 ? html`<label class="row" style="color:var(--ink)"><input id="pf-active" type="checkbox" style="width:22px;min-height:22px" checked=${f.is_active} onChange=${(e) => (f.is_active = e.target.checked)} /> ใช้งานสินค้านี้ (เอาออกเพื่อซ่อนจากรายการ)</label>` : null}
        ${msg.value ? html`<div class="err-text">${msg.value}</div>` : null}
        <div class="row"><button class="main" disabled=${busy.value}>บันทึกสินค้า</button>${e0 ? html`<button type="button" onClick=${() => props.onDone(null)}>ยกเลิก</button>` : null}</div></form>`;
    },
  };

  const ProductDetail = {
    props: ['id'],
    setup(props) {
      const p = ref(null), bal = ref([]), card = ref([]), err = ref(''), editing = ref(false), wo = ref(null), woBusy = ref(false);
      async function load() {
        try { [p.value, bal.value, card.value] = await Promise.all([Api.get('/products/' + props.id), Api.get('/stock?product_id=' + props.id), Api.get('/stock/card/' + props.id)]); }
        catch (e) { err.value = errText(e); }
      }
      onMounted(load);
      const REASON = [['EXPIRED', 'หมดอายุ'], ['DAMAGED', 'เสียหาย'], ['LOST', 'สูญหาย'], ['OTHER', 'อื่น ๆ']];
      function startWo(b) { const dl = daysLeft(b.exp_date); wo.value = reactive({ b, qty: String(+b.qty), reason: dl != null && dl < 0 ? 'EXPIRED' : 'DAMAGED', note: '', msg: '' }); }
      async function writeOff() {
        const w = wo.value; woBusy.value = true; w.msg = '';
        try {
          const d = await Api.post('/issues/quick', { type: 'WRITEOFF', reason: w.reason, note: w.note || null, warehouse_id: w.b.warehouse_id,
            lines: [{ product_id: +props.id, qty: w.qty, location_id: w.b.location_id, lot_id: w.b.lot_id }] }, { 'Idempotency-Key': 'wo-' + Date.now() + Math.random() });
          toast(`ตัดของแล้ว ${d.doc_no}`); wo.value = null; load();
        } catch (e) { w.msg = errText(e); }
        woBusy.value = false;
      }
      return () => {
        if (err.value) return html`<div class="panel err-text">${err.value}</div>`;
        if (!p.value) return html`<div class="panel muted">กำลังโหลด…</div>`;
        const x = p.value;
        if (editing.value) return html`<${ProductForm} edit=${x} onDone=${(made) => { editing.value = false; if (made) p.value = { ...x, ...made, on_hand: x.on_hand }; }} />`;
        return html`
          <div class="spread"><button class="link" onClick=${() => history.back()}>← กลับ</button>
            <span class="row">${can('product.edit') ? html`<button id="pd-edit" onClick=${() => (editing.value = true)}>แก้ไขสินค้า</button>` : null}
              <button id="pd-label" onClick=${() => window.WH.printLabels([x])}>พิมพ์ฉลาก</button></span></div>
          <${PhotoEdit} p=${x} onChanged=${(v) => { p.value = { ...x, image_ver: v }; }} />
          <div class="spread"><div><h1>${x.name}</h1><div class="muted">${x.sku} · ${x.barcodes.map((b) => b.barcode).join(', ') || 'ไม่มีบาร์โค้ด'}</div></div>
            <div style="text-align:end"><div class="qty" style="font-size:34px">${num(x.on_hand)}</div><small class="muted">${x.unit.name} คงเหลือทุกคลัง</small></div></div>
          <div class="tiles">
            <div class="tile"><small>ราคาขาย</small><b>${money(x.sale_price)}</b></div>
            <div class="tile"><small>ต้นทุนเฉลี่ย</small><b>${x.cost_price == null ? 'ไม่มีสิทธิ์' : money(x.cost_price)}</b></div>
            <div class="tile"><small>จุดสั่งซื้อ</small><b>${num(x.reorder_point)}</b></div>
            <div class="tile"><small>การตัดสต็อก</small><b style="font-size:20px">${x.track_expiry ? 'FEFO' : 'FIFO'}</b></div>
          </div>
          ${(x.packs || []).length ? html`<div class="muted">หน่วยแพ็ก: ${x.packs.map((k) => `1 ${k.unit.name} = ${num(k.factor)} ${x.unit.name}${k.barcode ? ' (' + k.barcode + ')' : ''}`).join(' · ')}</div>` : null}
          <div class="panel"><h2>อยู่ที่ไหนบ้าง</h2>
            <table class="stack"><thead><tr><th>คลัง</th><th>ตำแหน่ง</th><th>ล็อต</th><th>หมดอายุ</th><th class="n">คงเหลือ</th>${can('stock.writeoff') ? html`<th></th>` : null}</tr></thead>
            <tbody>${bal.value.map((b, i) => { const dl = daysLeft(b.exp_date); return html`<tr><td>${b.warehouse_code}</td><td>${b.location_code}</td><td>${b.lot_no || ''}</td>
              <td>${b.exp_date ? html`${dateTh(b.exp_date)} ${dl != null && dl <= 30 ? html`<span class="badge">${dl < 0 ? 'หมดแล้ว' : dl + ' วัน'}</span>` : null}` : ''}</td><td class="n"><b>${num(b.qty)}</b></td>
              ${can('stock.writeoff') ? html`<td>${b.location_kind === 'bin' && +b.qty > 0 ? html`<button class="link" id=${'pd-wo-' + i} onClick=${() => startWo(b)}>ตัดทิ้ง</button>` : null}</td>` : null}</tr>`; })}</tbody></table>
            ${wo.value ? html`<div class="wo-box"><b>ตัดของเสีย: ${wo.value.b.location_code}${wo.value.b.lot_no ? ' · ล็อต ' + wo.value.b.lot_no : ''}</b>
              <div class="grid2"><label><span>จำนวน (${x.unit.name}) มี ${num(wo.value.b.qty)}</span><input id="pd-wo-qty" inputmode="decimal" value=${wo.value.qty} onInput=${(e) => (wo.value.qty = e.target.value)} /></label>
                <label><span>เหตุผล</span><select id="pd-wo-reason" value=${wo.value.reason} onChange=${(e) => (wo.value.reason = e.target.value)}>${REASON.map(([k, t]) => html`<option value=${k}>${t}</option>`)}</select></label>
                <label><span>หมายเหตุ</span><input id="pd-wo-note" value=${wo.value.note} onInput=${(e) => (wo.value.note = e.target.value)} placeholder="ไม่บังคับ" /></label></div>
              ${wo.value.msg ? html`<div class="err-text">${wo.value.msg}</div>` : null}
              <div class="row"><button class="main" id="pd-wo-ok" disabled=${woBusy.value || !(+wo.value.qty > 0) || +wo.value.qty > +wo.value.b.qty} onClick=${writeOff}>ยืนยันตัดทิ้ง</button><button onClick=${() => (wo.value = null)}>ยกเลิก</button></div></div>` : null}
            ${!bal.value.length ? html`<div class="muted">ไม่มีของในคลัง</div>` : null}</div>
          <div class="panel"><h2>บัตรคุมสินค้า (ล่าสุด)</h2>
            <table class="stack"><thead><tr><th>เวลา</th><th>รายการ</th><th>ตำแหน่ง / ล็อต</th><th class="n">เข้า/ออก</th><th class="n">คงเหลือ</th></tr></thead>
            <tbody>${card.value.slice(0, 30).map((m) => html`<tr><td>${timeTh(m.moved_at)}</td><td>${MOVE[m.move_type] || m.move_type}</td><td>${m.location_code}${m.lot_no ? ' · ' + m.lot_no : ''}</td>
              <td class="n" style=${{ color: +m.qty > 0 ? 'var(--ok)' : 'var(--acc)' }}>${+m.qty > 0 ? '+' : ''}${num(m.qty)}</td><td class="n">${num(m.balance_after)}</td></tr>`)}</tbody></table></div>`;
      };
    },
  };

  // ---------- pack units: type 2 ลัง and the server gets 48 ชิ้น (stock is always kept in the base unit) ----------
  const r3 = (x) => Math.round(x * 1000) / 1000;
  const baseQty = (l) => String(r3((+l.qty || 0) * (+l.factor || 1)));
  const scanStep = (p) => (p && p.scanned_pack ? +p.scanned_pack.factor : 1);   // one scan of a case barcode = one case
  function bump(line, p) { line.qty = String(r3((+line.qty || 0) + scanStep(p) / (+line.factor || 1))); }
  const QtyUnit = {
    props: ['l', 'id', 'label'],
    setup(props) {
      const l = props.l;
      if (l.factor == null) l.factor = scanStep(l.product);
      return () => {
        const packs = l.product.packs || [], u = l.product.unit.name;
        if (!packs.length) return html`<label><span>${props.label || 'จำนวน'} (${u})</span><input id=${props.id} inputmode="decimal" value=${l.qty} onInput=${(e) => (l.qty = e.target.value)} /></label>`;
        return html`<label><span>${props.label || 'จำนวน'}</span><div class="qty-unit">
          <input id=${props.id} inputmode="decimal" value=${l.qty} onInput=${(e) => (l.qty = e.target.value)} />
          <select id=${props.id + '-unit'} aria-label="หน่วย" value=${String(+l.factor)} onChange=${(e) => (l.factor = +e.target.value)}>
            <option value="1">${u}</option>${packs.map((k) => html`<option value=${String(+k.factor)}>${k.unit.name} (${num(k.factor)} ${u})</option>`)}</select></div>
          ${+l.factor > 1 && +l.qty > 0 ? html`<small class="muted">= ${num(baseQty(l))} ${u}</small>` : null}</label>`;
      };
    },
  };

  const Receive = {
    setup() {
      const lines = ref([]), supplier = ref(''), locs = ref([]), busy = ref(false), msg = ref(''), recent = ref([]);
      async function loadLocs() { if (store.wid) locs.value = (await Api.getCached(`/warehouses/${store.wid}/locations`, 'wh-cache-locs-' + store.wid)).filter((l) => l.kind !== 'staging'); }
      async function loadRecent() { try { recent.value = (await Api.get('/receipts')).slice(0, 8); } catch (e) { } }
      onMounted(() => { loadLocs(); loadRecent(); });
      watch(() => store.wid, () => { loadLocs(); lines.value.forEach((l) => (l.location_id = '')); });
      function add(p) {
        const same = lines.value.find((l) => l.product.id === p.id && !p.track_expiry);
        if (same) { bump(same, p); return; }
        const line = reactive({ product: p, qty: '1', unit_cost: p.cost_price != null ? String(Math.round(+p.cost_price * 100) / 100) : '', lot_no: '', exp_date: '', location_id: (locs.value[0] || {}).id || '', hint: '' });
        lines.value.push(line);
        Api.get(`/putaway/suggest?product_id=${p.id}&warehouse_id=${store.wid}`).then((s2) => { if (s2.location_id) { line.location_id = s2.location_id; line.hint = `แนะนำ ${s2.code}: ${s2.reason}`; } }).catch(() => { });
      }
      async function submit() {
        msg.value = ''; busy.value = true;
        try {
          const label = `รับเข้า ${lines.value.length} รายการ`;
          const g = await Api.send('POST', '/receipts/quick', { warehouse_id: store.wid, supplier_name: supplier.value || null,
            lines: lines.value.map((l) => ({ product_id: l.product.id, location_id: +l.location_id, qty: baseQty(l), unit_cost: can('cost.view') && l.unit_cost !== '' ? l.unit_cost : null, lot_no: l.lot_no || null, exp_date: l.exp_date || null })) }, label);
          if (g.queued) queuedMsg(label); else toast(`รับเข้าแล้ว ${g.doc_no}`);
          markStep('receive'); lines.value = []; supplier.value = ''; loadRecent();
        } catch (e) { msg.value = errText(e); }
        busy.value = false;
      }
      async function cancel(g) {
        try { await Api.post(`/receipts/${g.id}/cancel`); toast(`ยกเลิก ${g.doc_no} แล้ว`); loadRecent(); } catch (e) { toast(errText(e), true); }
      }
      const ready = computed(() => lines.value.length && lines.value.every((l) => +l.qty > 0 && l.location_id && (!l.product.track_expiry || (l.lot_no && l.exp_date))));
      return () => html`
        <h1>รับสินค้าเข้า</h1>
        <div class="panel">
          <label><span>ผู้จำหน่าย</span><input id="gr-supplier" value=${supplier.value} onInput=${(e) => (supplier.value = e.target.value)} placeholder="เช่น บริษัท ปากกาไทย ซัพพลาย จำกัด" /></label>
          <${ProductPicker} onPick=${add} />
          <div class="lines">${lines.value.map((l, i) => html`<div class="line">
            <div class="head"><div class="with-img"><${ProductImg} p=${l.product} cls="sm" /><div><b>${l.product.name}</b><br/><small class="muted">${l.product.sku}${l.product.track_expiry ? ' · ต้องระบุล็อตและวันหมดอายุ' : ''}</small></div></div>
              <button class="link" onClick=${() => lines.value.splice(i, 1)} aria-label="ลบรายการ">ลบ</button></div>
            <div class="grid2">
              <${QtyUnit} l=${l} id=${'gr-qty-' + i} />
              ${can('cost.view') ? html`<label><span>ต้นทุนต่อ${l.product.unit.name} (บาท) เว้นว่าง = ใช้ทุนเฉลี่ยเดิม</span><input id=${'gr-cost-' + i} inputmode="decimal" value=${l.unit_cost} onInput=${(e) => (l.unit_cost = e.target.value)} /></label>` : null}
              <label><span>ตำแหน่งจัดเก็บ</span><select id=${'gr-loc-' + i} value=${l.location_id} onChange=${(e) => (l.location_id = e.target.value)}><option value="">เลือก</option>${locs.value.map((c) => html`<option value=${c.id}>${c.code}</option>`)}</select>${l.hint ? html`<small class="muted">${l.hint}</small>` : null}</label>
              ${l.product.track_expiry ? html`
                <label><span>เลขล็อต</span><input id=${'gr-lot-' + i} value=${l.lot_no} onInput=${(e) => (l.lot_no = e.target.value)} /></label>
                <label><span>วันหมดอายุ</span><input id=${'gr-exp-' + i} type="date" value=${l.exp_date} onInput=${(e) => (l.exp_date = e.target.value)} /></label>` : null}
            </div></div>`)}</div>
          ${!lines.value.length ? html`<div class="muted">สแกนหรือค้นหาสินค้าเพื่อเพิ่มรายการ</div>` : null}
          ${msg.value ? html`<div class="err-text">${msg.value}</div>` : null}
          <button class="dark" disabled=${!ready.value || busy.value} onClick=${submit}>${busy.value ? 'กำลังบันทึก…' : `ยืนยันรับเข้า ${lines.value.length} รายการ`}</button>
        </div>
        <${DocList} title="ใบรับสินค้าล่าสุด" rows=${recent.value} onCancel=${cancel} />`;
    },
  };

  const DocList = {
    props: ['title', 'rows', 'onCancel'],
    setup(props) {
      const asking = ref(null);
      const ST = { draft: ['ร่าง', 'gray'], confirmed: ['ยืนยันแล้ว', 'ok'], cancelled: ['ยกเลิก', ''] };
      const TITLE = { PURCHASE: 'ใบรับสินค้า', RETURN_IN: 'ใบรับคืนสินค้าจากลูกค้า', SALE: 'ใบขายสินค้า', ISSUE: 'ใบเบิกสินค้า', RETURN: 'ใบคืนสินค้าให้ผู้ขาย', WRITEOFF: 'ใบตัดของเสีย' };
      const REASON = { EXPIRED: 'หมดอายุ', DAMAGED: 'เสียหาย', LOST: 'สูญหาย', OTHER: 'อื่น ๆ' };
      function print(d) {
        const isGr = d.supplier_name !== undefined, kind = isGr ? (d.kind === 'RETURN' ? 'RETURN_IN' : 'PURCHASE') : d.type;
        const party = isGr ? [d.kind === 'RETURN' ? 'ลูกค้า' : 'ผู้จำหน่าย', d.supplier_name] : [{ SALE: 'ลูกค้า', ISSUE: 'แผนกที่เบิก', RETURN: 'ผู้ขาย', WRITEOFF: 'เหตุผล' }[d.type] || 'ลูกค้า', d.type === 'WRITEOFF' ? REASON[d.reason] : d.customer_name];
        const priced = !isGr && d.type === 'SALE';
        window.WH.printDoc({ title: TITLE[kind] || 'เอกสาร', doc_no: d.doc_no, date: d.confirmed_at || d.created_at, status: ST[d.status][0], party: party[1] ? party : null,
          extra: [['คลัง', (store.warehouses.find((w) => w.id === d.warehouse_id) || {}).name]], note: d.note, price: priced,
          lines: d.lines.map((l) => ({ sku: l.product.sku, name: l.product.name, qty: l.qty, price: priced ? l.unit_price : null })),
          total: priced ? d.lines.reduce((a, l) => a + +l.qty * +l.unit_price, 0) : null,
          sign: kind === 'SALE' ? ['ผู้ขาย', 'ผู้ซื้อ'] : kind === 'WRITEOFF' ? ['ผู้ตัดของ', 'ผู้อนุมัติ'] : ['ผู้ส่ง', 'ผู้รับ'] });
      }
      return () => html`<div class="panel"><h2>${props.title}</h2><div class="list">${(props.rows || []).map((d) => html`<div class="item">
        <span class="l"><b>${d.doc_no}</b><small>${timeTh(d.created_at)} · ${d.lines.length} รายการ${d.supplier_name ? ' · ' + d.supplier_name : ''}${d.customer_name ? ' · ' + d.customer_name : ''}</small>
          <small>${d.lines.slice(0, 2).map((l) => `${l.product.name} × ${num(l.qty)}`).join(', ')}${d.lines.length > 2 ? ' …' : ''}</small></span>
        <span class="r"><span class=${'badge ' + ST[d.status][1]}>${ST[d.status][0]}</span><br/><button class="link" onClick=${() => print(d)}>พิมพ์</button>
          ${can('doc.cancel') && d.status !== 'cancelled' ? (asking.value === d.id
            ? html`<button class="link" onClick=${() => { asking.value = null; props.onCancel(d); }}>ยืนยันยกเลิก</button><button class="link" style="color:var(--soft)" onClick=${() => (asking.value = null)}>ไม่</button>`
            : html`<button class="link" onClick=${() => (asking.value = d.id)}>ยกเลิก</button>`) : null}</span></div>`)}
        ${!(props.rows || []).length ? html`<div class="muted">ยังไม่มีเอกสาร</div>` : null}</div></div>`;
    },
  };

  const IssuePage = {
    setup() {
      const lines = ref([]), type = ref('SALE'), customer = ref(''), busy = ref(false), msg = ref(''), preview = ref({}), recent = ref([]);
      async function loadRecent() { try { recent.value = (await Api.get('/issues')).slice(0, 8); } catch (e) { } }
      onMounted(loadRecent);
      function add(p) {
        const same = lines.value.find((l) => l.product.id === p.id);
        if (same) bump(same, p);
        else lines.value.push(reactive({ product: p, qty: '1', unit_price: String(p.sale_price) }));
      }
      let t;
      watch(() => [store.wid, lines.value.map((l) => `${l.product.id}:${baseQty(l)}`).join()], () => {
        clearTimeout(t);
        t = setTimeout(async () => {
          const out = {};
          for (const l of lines.value) {
            if (!(+l.qty > 0)) continue;
            try { out[l.product.id] = { picks: (await Api.post('/issues/preview-lots', { warehouse_id: store.wid, lines: [{ product_id: l.product.id, qty: baseQty(l) }] }))[0].picks }; }
            catch (e) { out[l.product.id] = e.status === 0 ? { offline: true } : { error: errText(e), details: e.body && e.body.details }; }
          }
          preview.value = out;
        }, 250);
      }, { deep: true });
      const totalAmt = computed(() => lines.value.reduce((a, l) => a + (+baseQty(l) || 0) * (+l.unit_price || 0), 0));
      const ready = computed(() => lines.value.length && lines.value.every((l) => +l.qty > 0 && preview.value[l.product.id] && !preview.value[l.product.id].error));
      async function submit() {
        busy.value = true; msg.value = '';
        try {
          const label = `${type.value === 'SALE' ? 'ขาย' : 'เบิก'} ${lines.value.length} รายการ`;
          const d = await Api.send('POST', '/issues/quick', { type: type.value, warehouse_id: store.wid, customer_name: customer.value || null,
            lines: lines.value.map((l) => ({ product_id: l.product.id, qty: baseQty(l), unit_price: l.unit_price || 0 })) }, label);
          if (d.queued) queuedMsg(label); else toast(`${type.value === 'SALE' ? 'ขาย' : 'เบิก'}แล้ว ${d.doc_no}`);
          markStep('issue'); lines.value = []; customer.value = ''; preview.value = {}; loadRecent();
        } catch (e) { msg.value = errText(e); }
        busy.value = false;
      }
      async function cancel(d) { try { await Api.post(`/issues/${d.id}/cancel`); toast(`ยกเลิก ${d.doc_no} แล้ว`); loadRecent(); } catch (e) { toast(errText(e), true); } }
      return () => html`
        <h1>ขาย / เบิกออก</h1>
        <div class="panel">
          <div class="grid2">
            <label><span>ประเภท</span><select id="is-type" value=${type.value} onChange=${(e) => (type.value = e.target.value)}><option value="SALE">ขาย</option><option value="ISSUE">เบิกใช้ภายใน</option></select></label>
            <label><span>${type.value === 'SALE' ? 'ลูกค้า' : 'แผนกที่เบิก'}</span><input id="is-customer" value=${customer.value} onInput=${(e) => (customer.value = e.target.value)} placeholder="ไม่บังคับ" /></label>
          </div>
          <${ProductPicker} onPick=${add} />
          <div class="lines">${lines.value.map((l, i) => { const pv = preview.value[l.product.id]; return html`<div class="line">
            <div class="head"><div class="with-img"><${ProductImg} p=${l.product} cls="sm" /><div><b>${l.product.name}</b><br/><small class="muted">${l.product.sku} · มีในคลังนี้ตามล็อตด้านล่าง</small></div></div>
              <button class="link" onClick=${() => lines.value.splice(i, 1)}>ลบ</button></div>
            <div class="grid2">
              <${QtyUnit} l=${l} id=${'is-qty-' + i} />
              <label><span>ราคาต่อ${l.product.unit.name} (บาท)</span><input id=${'is-price-' + i} inputmode="decimal" value=${l.unit_price} onInput=${(e) => (l.unit_price = e.target.value)} /></label>
            </div>
            <div class="picks">${!pv ? 'กำลังเลือกล็อต…' : pv.offline ? 'ออฟไลน์: ระบบจะเลือกล็อตให้ตอนส่งข้อมูล' : pv.error ? html`<span class="err-text">${pv.error}${pv.details && pv.details.available ? ` (มี ${num(pv.details.available)})` : ''}</span>`
              : html`<span>ระบบจะหยิบ (${l.product.track_expiry ? 'หมดอายุก่อนออกก่อน' : 'เข้าก่อนออกก่อน'}):</span>${pv.picks.map((p) => html`<span>• ${p.location_code}${p.lot_no ? ' · ล็อต ' + p.lot_no : ''}${p.exp_date ? ' · หมดอายุ ' + dateTh(p.exp_date) : ''} → ${num(p.qty)}</span>`)}`}</div>
          </div>`; })}</div>
          ${!lines.value.length ? html`<div class="muted">สแกนหรือค้นหาสินค้าเพื่อเพิ่มรายการ</div>` : html`<div class="spread"><span class="muted">รวม</span><span class="qty">${money(totalAmt.value)}</span></div>`}
          ${msg.value ? html`<div class="err-text">${msg.value}</div>` : null}
          <button class="main" disabled=${!ready.value || busy.value} onClick=${submit}>${busy.value ? 'กำลังบันทึก…' : `ยืนยัน${type.value === 'SALE' ? 'ขาย' : 'เบิก'} ${lines.value.length} รายการ`}</button>
        </div>
        <${DocList} title="เอกสารขาย/เบิกล่าสุด" rows=${recent.value} onCancel=${cancel} />`;
    },
  };

  const Stock = {
    setup() {
      const rows = ref([]), q = ref(''), all = ref(false);
      async function load() { rows.value = await Api.get('/stock' + (all.value ? '' : '?warehouse_id=' + store.wid)); }
      onMounted(load); watch(() => [store.wid, all.value], load);
      const shown = computed(() => { const s = q.value.toLowerCase(); return rows.value.filter((r) => !s || r.name.toLowerCase().includes(s) || r.sku.toLowerCase().includes(s) || r.location_code.toLowerCase().includes(s)); });
      return () => html`
        <div class="spread"><h1>ยอดคงเหลือ</h1><button class="link" onClick=${() => go('stock-low')}>ดูของใกล้หมด</button></div>
        <div class="grid2"><label><span>กรอง</span><input id="stock-filter" value=${q.value} onInput=${(e) => (q.value = e.target.value)} placeholder="ชื่อ, SKU หรือตำแหน่ง" /></label>
          <label class="row" style="color:var(--ink);align-self:end"><input id="stock-all" type="checkbox" style="width:22px;min-height:22px" checked=${all.value} onChange=${(e) => (all.value = e.target.checked)} /> แสดงทุกคลัง</label></div>
        <div class="panel"><table class="stack"><thead><tr><th>สินค้า</th><th>คลัง</th><th>ตำแหน่ง</th><th>ล็อต / หมดอายุ</th><th class="n">คงเหลือ</th></tr></thead>
          <tbody>${shown.value.map((r) => html`<tr><td><a href=${'#product-' + r.product_id} style="color:inherit"><b>${r.name}</b></a><br/><small class="muted">${r.sku}</small></td><td>${r.warehouse_code}</td><td>${r.location_code}</td>
            <td>${r.lot_no ? `${r.lot_no} · ${dateTh(r.exp_date)}` : ''}</td><td class="n"><b>${num(r.qty)}</b></td></tr>`)}</tbody></table>
          ${!shown.value.length ? html`<div class="muted">ไม่มีข้อมูล</div>` : null}</div>`;
    },
  };

  const Alerts = {
    setup() {
      const rows = ref([]);
      async function load() { rows.value = await Api.get('/alerts'); store.unread = rows.value.length; }
      markStep('alerts');
      async function read(a) { await Api.post(`/alerts/${a.id}/read`); load(); }
      onMounted(load);
      return () => html`<h1>แจ้งเตือน</h1><div class="list">${rows.value.map((a) => html`<div class="item">
        <span class="l"><span>${a.message}</span><small>${timeTh(a.created_at)} · <span class=${'badge' + (a.type === 'low_stock' ? '' : ' gray')}>${a.type === 'low_stock' ? 'ใกล้หมด' : 'ใกล้หมดอายุ'}</span></small></span>
        <span class="r"><button class="link" onClick=${() => go('product-' + a.product_id)}>ดูสินค้า</button><button onClick=${() => read(a)}>อ่านแล้ว</button></span></div>`)}
        ${!rows.value.length ? html`<div class="panel muted">ไม่มีแจ้งเตือนค้าง</div>` : null}</div>`;
    },
  };

  const More = {
    setup() {
      const logs = ref(null), confirmReset = ref(false);
      async function loadLogs() { logs.value = await Api.get('/audit-logs'); }
      function reset() { window.DemoAPI.reset(); clearSteps(); confirmReset.value = false; toast('ล้างข้อมูลเดโมแล้ว'); go('home'); }
      return () => html`<h1>โปรไฟล์และตั้งค่า</h1>
        <div class="panel"><div class="spread"><div><b>${store.me.full_name}</b><div class="muted">${store.me.username} · ${store.me.role_name}</div></div><button onClick=${logout}>ออกจากระบบ</button></div>
          <div class="muted">สิทธิ์: ${store.me.permissions.join(', ')}</div></div>
        <div class="panel"><div class="spread"><div><b>ภาษา / Language</b><div class="muted">${window.WH_LANG === 'en' ? 'English' : 'ไทย'}</div></div>${LangBtn()}</div></div>
        <${ChangePassword} />
        <div class="panel"><div class="sec"><span class="dot">${Icon('cloud')}</span><h2>ทำงานตอนไม่มีอินเทอร์เน็ต</h2></div>
          <div class="muted">รับเข้า ขาย/เบิก โอนย้าย และยอดตรวจนับ ที่บันทึกตอนออฟไลน์ จะเก็บไว้ในเครื่องแล้วส่งให้เองเมื่อกลับมาออนไลน์ ไม่ส่งซ้ำ</div>
          <label class="row" style="color:var(--ink)"><input id="sim-offline" type="checkbox" style="width:22px;min-height:22px" checked=${net.offline && Api.simulatedOffline()}
            onChange=${(e) => Api.setSimulatedOffline(e.target.checked)} /> จำลองว่าไม่มีอินเทอร์เน็ต (สำหรับทดสอบ)</label>
          <div class="list">${Api.outbox().map((o) => html`<div class="item"><span class="l"><b>${o.label || o.path}</b><small>${timeTh(o.at.slice(0, 19))} · รอส่ง</small></span></div>`)}
            ${Api.failed().map((o) => html`<div class="item"><span class="l"><b>${o.label || o.path}</b><small class="err-text">ส่งไม่ผ่าน: ${o.error}</small></span></div>`)}</div>
          <div class="row">${net.outbox && !net.offline ? html`<button class="main sm" onClick=${() => Api.flush()}>ส่งที่ค้างตอนนี้ (${net.outbox})</button>` : null}
            ${net.failed ? html`<button class="sm" onClick=${() => Api.clearFailed()}>ล้างรายการที่ส่งไม่ผ่าน</button>` : null}
            ${!net.outbox && !net.failed ? html`<span class="muted">ไม่มีรายการค้างส่ง${net.outbox === 0 ? '' : ''}</span>` : null}</div></div>
        <div class="actions"><button onClick=${() => go('stock')}>ยอดคงเหลือ</button><button onClick=${() => go('alerts')}>แจ้งเตือน</button><button onClick=${() => go('stock-low')}>ของใกล้หมด</button>
          ${can('audit.view') ? html`<button onClick=${loadLogs}>บันทึกการใช้งาน</button>` : null}</div>
        ${logs.value ? html`<div class="panel"><h2>บันทึกการใช้งาน (audit log)</h2><table class="stack"><thead><tr><th>เวลา</th><th>ผู้ใช้</th><th>การกระทำ</th><th>รายการ</th></tr></thead>
          <tbody>${logs.value.slice(0, 50).map((l) => html`<tr><td>${timeTh(l.at)}</td><td>${l.user || l.user_id || '-'}</td><td>${l.action}</td><td>${l.entity} ${l.entity_id || ''} ${l.after && l.after.doc_no ? l.after.doc_no : ''}</td></tr>`)}</tbody></table></div>` : null}
        ${Api.mode === 'demo' ? html`<div class="panel"><h2>ข้อมูลเดโม</h2><div class="muted">ข้อมูลเป็นตัวอย่าง เก็บในเบราว์เซอร์เครื่องนี้เท่านั้น ระบบจริงเก็บใน PostgreSQL บนเซิร์ฟเวอร์</div>
          ${confirmReset.value ? html`<div class="row"><button class="main" onClick=${reset}>ล้างและเริ่มใหม่</button><button onClick=${() => (confirmReset.value = false)}>ไม่ล้าง</button></div>`
            : html`<button onClick=${() => (confirmReset.value = true)}>ล้างข้อมูลเดโม</button>`}</div>` : null}`;
    },
  };

  function Logo() { return h('svg', { viewBox: '0 0 512 512', 'aria-hidden': 'true', innerHTML: '<rect width="512" height="512" rx="112" fill="#d7182a"/><path d="M110 226 256 146l146 80v150H110z" fill="none" stroke="#fff" stroke-width="30" stroke-linejoin="round"/><rect x="190" y="270" width="58" height="52" fill="#fff"/><rect x="264" y="270" width="58" height="52" fill="#fff" opacity=".7"/><rect x="227" y="208" width="58" height="52" fill="#fff" opacity=".85"/>' }); }

  const NAV = [
    ['หลัก', [['home', 'แดชบอร์ด', 'dash'], ['assistant', 'ผู้ช่วย AI', 'chat']]],
    ['คลังสินค้า', [['products', 'สินค้า', 'products'], ['stock', 'ยอดคงเหลือ', 'stock'], ['stock-low', 'ของใกล้หมด', 'low'],
      ['transfers', 'โอนย้ายสินค้า', 'transfer', 'stock.view'], ['counts', 'ตรวจนับสต็อก', 'count', 'count.enter'],
      ['returns', 'คืนของ / ตัดของเสีย', 'ret', ['receipt.create', 'po.create', 'stock.writeoff']], ['labels', 'พิมพ์ฉลากบาร์โค้ด', 'tag', 'stock.view']]],
    ['จัดซื้อและรับเข้า', [['receive', 'รับสินค้าเข้า', 'receive', 'receipt.create'], ['pos', 'ใบสั่งซื้อ', 'po'], ['suppliers', 'ผู้ขาย', 'truck']]],
    ['ขายและส่งของ', [['issue', 'ขายหน้าร้าน / เบิก', 'issue', 'issue.create'], ['orders', 'ใบสั่งขาย', 'order'], ['waves', 'หยิบ แพ็ก ส่งของ', 'wave'],
      ['customers', 'ลูกค้า', 'people']]],
    ['รายงาน', [['reports', 'รายงาน', 'report', 'report.view'], ['kpis', 'ตัวชี้วัด', 'kpi', 'report.view']]],
    ['ระบบ', [['alerts', 'แจ้งเตือน', 'bell'], ['import', 'นำเข้าสินค้า', 'upload', 'import.run'], ['users', 'ผู้ใช้และสิทธิ์', 'shield', 'admin.users'],
      ['setup', 'คลัง ชั้นวาง และหมวด', 'wh', 'setup.edit'], ['settings', 'ตั้งค่า LINE และ AI', 'gear', 'admin.users'],
      ['backup', 'สำรองข้อมูล', 'save', 'admin.users'], ['help', 'คู่มือการใช้งาน', 'book'], ['more', 'โปรไฟล์', 'user']]],
  ];
  const DESC = { home: 'ภาพรวม กราฟ และรายการลัด', assistant: 'ถามเรื่องสต็อก ยอดขาย หรือให้ช่วยสรุป', products: 'ค้นหา เพิ่ม และดูการ์ดสินค้า', stock: 'ยอดตามคลัง ตำแหน่ง และล็อต', 'stock-low': 'รายการที่ต่ำกว่าจุดสั่งซื้อ',
    transfers: 'ย้ายของระหว่างชั้นวางหรือระหว่างคลัง', counts: 'นับของจริงแล้วปรับยอดให้ตรง', receive: 'บันทึกใบรับสินค้าเข้าคลัง', pos: 'สั่งซื้อ อนุมัติ และรับของตามใบ',
    suppliers: 'รายชื่อผู้ขายและระยะส่งของ', issue: 'ขายหรือเบิก ระบบเลือกล็อตให้', orders: 'ใบสั่งขายของลูกค้า', waves: 'รวมใบสั่งขายไปหยิบทีเดียว แล้วแพ็กส่ง',
    customers: 'รายชื่อลูกค้า', reports: 'ดูบนจอ ดาวน์โหลด Excel และ PDF', kpis: 'อัตราหมุนเวียน ความแม่นยำ ส่งทันเวลา', alerts: 'ของใกล้หมดและใกล้หมดอายุ',
    import: 'เพิ่มสินค้าทีละมากจาก Excel หรือ CSV', users: 'เพิ่มผู้ใช้ กำหนดบทบาท สิทธิ์ และคลัง', settings: 'ส่งการแจ้งเตือนเข้า LINE', help: 'วิธีใช้แต่ละหน้า',
    more: 'บัญชี โหมดออฟไลน์ และบันทึกการใช้งาน', returns: 'ลูกค้าคืน คืนผู้ขาย และตัดของหมดอายุหรือเสียหาย', labels: 'ฉลากสินค้าและป้ายชั้นวางพร้อมบาร์โค้ด',
    setup: 'เพิ่มคลัง ชั้นวาง และหมวดสินค้า', backup: 'ดาวน์โหลดข้อมูลทั้งหมดเป็นไฟล์ Excel' };
  const EXTRA = [];  // pages added by pages-*.js: [test(route), render(route)]
  const page = (test, render) => EXTRA.push([test, render]);
  const MOBILE_TABS = [['home', 'หน้าแรก', 'home'], ['products', 'ค้นหา', 'search'], ['alerts', 'แจ้งเตือน', 'bell'], ['more', 'โปรไฟล์', 'user']];
  const allowed = (x) => !x[3] || (Array.isArray(x[3]) ? x[3].some((c) => can(c)) : can(x[3]));
  const navItems = () => NAV.flatMap((g) => g[1]).filter(allowed);
  const PREFIX = [['product', 'products'], ['count-', 'counts'], ['po-', 'pos'], ['order-', 'orders'], ['wave-', 'waves']];
  const navKey = (r) => { const hit = PREFIX.find(([pf]) => r.startsWith(pf)); return hit ? hit[1] : r; };
  const titleOf = (r) => (r.startsWith('product-') && r !== 'product-new' ? 'รายละเอียดสินค้า' : (NAV.flatMap((g) => g[1]).find((x) => x[0] === navKey(r)) || [0, 'แดชบอร์ด'])[1]);
  function logout() { Api.logout(); store.me = null; go('home'); }
  addEventListener('hashchange', () => { store.sheet = false; });
  addEventListener('keydown', (e) => { if (e.key === 'Escape') store.sheet = false; });

  const Sheet = () => html`<div class="sheet-bg" onClick=${() => (store.sheet = false)}></div>
    <div class="sheet" role="dialog" aria-modal="true" aria-label="เมนูทั้งหมด"><div class="grip"></div>
      <div class="spread"><h2>เมนู</h2><button class="link" onClick=${() => (store.sheet = false)}>ปิด</button></div>
      <div class="mods">${navItems().map(([k, l, ic]) => html`<a href=${'#' + k} class="mod"><span class="sq">${Icon(ic)}</span><span>${l}</span></a>`)}</div>
      <div class="menu">${navItems().map(([k, l, ic]) => html`<a href=${'#' + k} class="mrow"><span class="ic">${Icon(ic)}</span><span class="l"><b>${l}</b><small>${DESC[k]}</small></span>${Icon('right')}</a>`)}</div>
    </div>`;

  const App = {
    setup() {
      onMounted(boot);
      function search(e) { e.preventDefault(); const f = e.target.elements.q; store.q = f.value.trim(); store.qn = (store.qn || 0) + 1; f.value = ''; go('products'); }
      return () => {
        if (store.booting) return html`<div class="login"><div class="card muted">กำลังเปิด…</div></div>`;
        if (!store.me) return html`<${Login} />`;
        const r = store.route;
        const key = navKey(r);
        let page;  // eslint-disable-line no-shadow
        if (r === 'products') page = html`<${Products} key=${'all' + (store.qn || 0)} />`;
        else if (r === 'product-new') page = html`<${Products} key="new" startAdd=${true} />`;
        else if (r === 'stock-low') page = html`<${Products} key="low" lowOnly=${true} />`;
        else if (r.startsWith('product-')) page = html`<${ProductDetail} key=${r} id=${+r.slice(8)} />`;
        else if (r === 'receive' && can('receipt.create')) page = html`<${Receive} />`;
        else if (r === 'issue' && can('issue.create')) page = html`<${IssuePage} />`;
        else if (r === 'stock') page = html`<${Stock} />`;
        else if (r === 'alerts') page = html`<${Alerts} />`;
        else if (r === 'more') page = html`<${More} />`;
        else if (r === 'receive' || r === 'issue') page = html`<div class="panel">บทบาท ${store.me.role_name} ไม่มีสิทธิ์ทำรายการนี้</div>`;
        else { const ex = EXTRA.find(([test]) => test(r)); page = ex ? ex[1](r) : html`<${Home} />`; }
        const title = r === 'home' || !r ? 'หน้าแรก' : titleOf(r);
        const badge = store.unread ? html`<em>${store.unread > 99 ? '99+' : store.unread}</em>` : null;
        return html`<div class="app">
          <aside class="side">
            <div class="brand">${Logo()}<span>คลังเครื่องเขียน<small>${Api.mode === 'demo' ? 'เดโม' : 'Stationery'}</small></span></div>
            <form class="sbox" role="search" onSubmit=${search}>${Icon('search')}<input name="q" id="side-search" placeholder="ค้นหาสินค้า" aria-label="ค้นหาสินค้า" autocomplete="off" /></form>
            <nav>${NAV.map(([g, items]) => {
              const shown = items.filter(allowed);
              return shown.length ? html`<div class="grp"><div class="gl">${g}</div>${shown.map(([k, l, ic]) => html`<a href=${'#' + k} class=${key === k ? 'on' : ''}>${Icon(ic)}<span>${l}</span>${k === 'alerts' ? badge : null}</a>`)}</div>` : null;
            })}</nav>
            <button class="logout" onClick=${logout}>${Icon('logout')}<span>ออกจากระบบ</span></button>
          </aside>
          <div class="col">
            <header class="top">
              <button class="ttl" onClick=${() => (store.sheet = true)} aria-haspopup="dialog" aria-label=${'เมนู: ' + title}>${Icon('grid')}<span>${title}</span>${Icon('chev')}</button>
              <div class="tr">
                <span class="date">${Icon('cal')}${dateTh(today())}</span>
                <select id="wh-select" aria-label="เลือกคลัง" value=${store.wid} onChange=${(e) => (store.wid = +e.target.value)}>${store.warehouses.map((w) => html`<option value=${w.id}>${w.name}</option>`)}</select>
                <a class="bell" href="#alerts" aria-label="แจ้งเตือน">${Icon('bell')}${badge}</a>
                <a class="me" href="#more" aria-label="โปรไฟล์"><span class="av">${(store.me.full_name || '?').trim().charAt(0)}</span><span class="nm"><b>${store.me.full_name}</b><small>${store.me.role_name}</small></span></a>
              </div>
            </header>
            ${net.offline || net.outbox || net.failed ? html`<div class=${'netbar' + (net.offline ? ' off' : '')} role="status">${Icon('cloud')}
              <span>${net.offline ? 'ออฟไลน์อยู่' : 'ออนไลน์'}${net.outbox ? ` · รอส่ง ${net.outbox} รายการ` : ''}${net.failed ? ` · ส่งไม่ผ่าน ${net.failed} รายการ` : ''}</span>
              ${!net.offline && net.outbox ? html`<button class="link" onClick=${() => Api.flush()}>ส่งตอนนี้</button>` : html`<a href="#more">ดูรายละเอียด</a>`}</div>` : null}
            <main>${page}</main>
          </div>
          <nav class="tabs">${MOBILE_TABS.map(([k, label, icon]) => html`<a href=${'#' + k} class=${key === k ? 'on' : ''}><span class="ti">${Icon(icon)}${k === 'alerts' ? badge : null}</span><span>${label}</span></a>`)}</nav>
          ${store.sheet ? Sheet() : null}
          ${store.toast ? html`<div class=${'toast' + (store.toast.err ? ' err' : '')} role="status">${store.toast.text}</div>` : null}
        </div>`;
      };
    },
  };

  window.WH = { QtyUnit, baseQty, bump, Vue, html, h, Api, store, can, toast, errText, go, num, money, pad, today, dateTh, timeTh, daysLeft, MOVE, Icon, ICONS, ProductPicker, ProductImg, PhotoEdit, shrinkPhoto, DocList,
    page, markStep, net, queuedMsg, cachedProducts, SecHead, Gauge, CHART, App, labelTables: () => labelTables() };

  // phones show each table row as a card: copy the column names into each cell's label
  function labelTables() {
    document.querySelectorAll('table.stack').forEach((t) => {
      const heads = [...t.querySelectorAll('thead th')].map((th) => th.textContent.trim());
      t.querySelectorAll('tbody tr').forEach((tr) => [...tr.children].forEach((td, i) => { if (!td.hasAttribute('data-l') && heads[i]) td.setAttribute('data-l', heads[i]); }));
    });
  }
  window.WH.startLabels = () => { try { new MutationObserver(labelTables).observe(document.getElementById('app'), { childList: true, subtree: true }); } catch (e) { } };


}
