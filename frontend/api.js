/* One door to the back end. In demo mode the same calls go to DemoAPI inside the browser.
   Writes that fail because there is no connection wait in an outbox and are sent again later;
   each one carries its own Idempotency-Key, so the server never does it twice. */
(function () {
  const cfg = window.APP_CONFIG || { mode: 'api', apiBase: '/api/v1' };
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch (e) { } },
    json(k, d) { try { return JSON.parse(localStorage.getItem(k)) || d; } catch (e) { return d; } },
  };
  let access = store.get('wh-access'), refreshTok = store.get('wh-refresh');
  let simulatedOffline = store.get('wh-sim-offline') === '1';
  const listeners = new Set();
  const changed = () => listeners.forEach((f) => { try { f(); } catch (e) { } });

  class ApiError extends Error {
    constructor(status, body) { super((body && body.message) || 'เกิดข้อผิดพลาด'); this.status = status; this.body = body || {}; }
  }
  const offlineError = () => new ApiError(0, { code: 'OFFLINE', message: 'ไม่มีอินเทอร์เน็ต รายการจะถูกส่งเมื่อกลับมาออนไลน์' });
  const isOffline = () => simulatedOffline || (typeof navigator !== 'undefined' && navigator.onLine === false);

  async function raw(method, path, body, extraHeaders) {
    if (cfg.mode === 'demo') {
      if (simulatedOffline && method !== 'GET' && !path.startsWith('/auth/')) throw offlineError();
      try { return await window.DemoAPI.handle(method, path, body, access, extraHeaders || {}); }
      catch (e) { throw new ApiError(e.status || 500, e.body || { message: e.message }); }
    }
    if (simulatedOffline && method !== 'GET') throw offlineError();
    const headers = { 'Content-Type': 'application/json', ...(extraHeaders || {}) };
    if (access) headers.Authorization = `Bearer ${access}`;
    let res;
    try { res = await fetch(cfg.apiBase + path, { method, headers, body: body ? JSON.stringify(body) : undefined }); }
    catch (e) { throw offlineError(); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, data);
    return data;
  }

  async function withRefresh(fn, path) {
    try { return await fn(); }
    catch (e) {
      if (e.status === 401 && refreshTok && cfg.mode !== 'demo' && !path.startsWith('/auth/')) {
        try { setTokens(await raw('POST', '/auth/refresh', { refresh_token: refreshTok })); return await fn(); }
        catch (e2) { setTokens(null); throw e2; }
      }
      throw e;
    }
  }
  const call = (method, path, body, headers) => withRefresh(() => raw(method, path, body, headers), path);

  function setTokens(t) {
    access = t ? t.access_token : null; refreshTok = t ? t.refresh_token : null;
    store.set('wh-access', access); store.set('wh-refresh', refreshTok);
  }

  const key = () => (window.crypto && crypto.randomUUID ? crypto.randomUUID() : `k${Date.now()}${Math.random().toString(16).slice(2)}`);

  // ---------- outbox for offline work ----------
  const OUT = 'wh-outbox', FAILED = 'wh-outbox-failed';
  const outbox = () => store.json(OUT, []);
  const saveOutbox = (list) => { store.set(OUT, JSON.stringify(list)); changed(); };
  let flushing = false;
  // each saved write belongs to the person who made it, so it is only sent while that person is signed in
  const who = () => store.get('wh-user') || '';
  // a write is kept for later when there is no connection, the server is busy or broken (5xx, 429),
  // or the sign-in ran out (401); only a clear "no" from the server (4xx) moves it to the failed list
  const retryLater = (e) => e.status === 0 || e.status === 401 || e.status === 429 || e.status >= 500;

  /** Send a write now; if there is no connection, keep it and send it later. Returns the result or {queued:true}. */
  async function send(method, path, body, label) {
    const op = { id: key(), method, path, body, label, user: who(), at: new Date().toISOString() };
    if (isOffline()) { saveOutbox([...outbox(), op]); return { queued: true, op }; }
    try { return await call(method, path, body, { 'Idempotency-Key': op.id }); }
    catch (e) {
      if (e.status === 0 || e.status === 429 || e.status >= 500) { saveOutbox([...outbox(), op]); return { queued: true, op }; }
      throw e;
    }
  }

  async function flush() {
    if (flushing || isOffline() || !access) return { sent: 0 };
    flushing = true;
    let sent = 0;
    try {
      for (const op of outbox()) {
        if ((op.user || '') !== who()) continue;   // someone else's saved work waits for them to sign in
        try { await call(op.method, op.path, op.body, { 'Idempotency-Key': op.id }); sent++; }
        catch (e) {
          if (retryLater(e)) break; // try again later, in the same order
          const failed = store.json(FAILED, []);
          failed.push({ ...op, error: e.message, failed_at: new Date().toISOString() });
          store.set(FAILED, JSON.stringify(failed.slice(-50)));
        }
        saveOutbox(outbox().filter((x) => x.id !== op.id));
      }
    } finally { flushing = false; changed(); }
    return { sent };
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('online', () => flush());
    setInterval(() => { if (outbox().length) flush(); }, 30000);
  }

  // ---------- reads that still work offline ----------
  async function getCached(path, cacheKey) {
    try { const data = await call('GET', path); store.set(cacheKey, JSON.stringify(data)); return data; }
    catch (e) {
      const c = store.json(cacheKey, null);
      if (e.status === 0 && c) return c;
      throw e;
    }
  }

  async function download(path, filename) {
    if (cfg.mode === 'demo') throw new ApiError(422, { message: 'เดโมสร้างไฟล์ที่เครื่องนี้แทน' });
    const go = async () => {
      let res;
      try { res = await fetch(cfg.apiBase + path, { headers: access ? { Authorization: `Bearer ${access}` } : {} }); }
      catch (e) { throw offlineError(); }
      if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => ({})));
      return res.blob();
    };
    saveBlob(await withRefresh(go, path), filename);
  }

  async function upload(path, file) {
    const go = async () => {
      const fd = new FormData(); fd.append('file', file);
      let res;
      try { res = await fetch(cfg.apiBase + path, { method: 'POST', body: fd, headers: access ? { Authorization: `Bearer ${access}` } : {} }); }
      catch (e) { throw offlineError(); }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new ApiError(res.status, data);
      return data;
    };
    return withRefresh(go, path);
  }

  // ---------- product photos ----------
  const imgCache = new Map();
  /** A URL an <img> can show. The server needs the sign-in token, so the picture is fetched and kept as a blob URL. */
  async function imageUrl(pid, ver, size) {
    const k = `${pid}|${ver}|${size}`;
    if (imgCache.has(k)) return imgCache.get(k);
    const job = (async () => {
      if (cfg.mode === 'demo') return (await raw('GET', `/products/${pid}/image?size=${size}&v=${ver}`)).url;
      const go = async () => {
        let res;
        try { res = await fetch(`${cfg.apiBase}/products/${pid}/image?size=${size}&v=${ver}`, { headers: access ? { Authorization: `Bearer ${access}` } : {} }); }
        catch (e) { throw offlineError(); }
        if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => ({})));
        return URL.createObjectURL(await res.blob());
      };
      return withRefresh(go, '/products');
    })();
    imgCache.set(k, job);
    job.catch(() => imgCache.delete(k));
    return job;
  }

  // demo: the browser keeps small JPEG copies itself, so photos stay on this device only
  function toDataUrl(blob, maxPx, quality) {
    return new Promise((ok, bad) => {
      const img = new Image();
      img.onload = () => {
        const sc = Math.min(1, maxPx / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.width * sc)); c.height = Math.max(1, Math.round(img.height * sc));
        const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(img.src);
        ok(c.toDataURL('image/jpeg', quality));
      };
      img.onerror = () => bad(new ApiError(415, { message: 'เปิดรูปนี้ไม่ได้' }));
      img.src = URL.createObjectURL(blob);
    });
  }

  async function uploadImage(pid, blob) {
    if (cfg.mode === 'demo') {
      const [full, thumb] = await Promise.all([toDataUrl(blob, 640, 0.72), toDataUrl(blob, 160, 0.72)]);
      return raw('POST', `/products/${pid}/image`, { full, thumb });
    }
    const file = new File([blob], 'photo.jpg', { type: blob.type || 'image/jpeg' });
    return upload(`/products/${pid}/image`, file);
  }

  function saveBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename; a.rel = 'noopener';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  window.Api = {
    mode: cfg.mode, ApiError, setTokens, hasToken: () => !!access,
    get: (p) => call('GET', p),
    getCached,
    post: (p, b, h) => call('POST', p, b, h),
    put: (p, b) => call('PUT', p, b),
    del: (p) => call('DELETE', p),
    confirm: (p) => call('POST', p, null, { 'Idempotency-Key': key() }),
    send, flush, outbox: () => outbox().filter((op) => (op.user || '') === who()), failed: () => store.json(FAILED, []), clearFailed: () => { store.set(FAILED, null); changed(); },
    isOffline, simulatedOffline: () => simulatedOffline,
    setSimulatedOffline(v) { simulatedOffline = !!v; store.set('wh-sim-offline', v ? '1' : null); changed(); if (!v) flush(); },
    onChange(f) { listeners.add(f); return () => listeners.delete(f); },
    download, upload, saveBlob, imageUrl, uploadImage,
    async login(username, password) { const t = await raw('POST', '/auth/login', { username, password }); store.set('wh-user', String(username).trim().toLowerCase()); setTokens(t); flush(); return t; },
    logout() { setTokens(null); },
    async changePassword(oldPw, newPw) { const t = await call('POST', '/auth/change-password', { old_password: oldPw, new_password: newPw }); setTokens(t); return t; },
  };
})();
