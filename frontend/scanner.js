/* Camera barcode scanner (free, no server).
   - Uses the phone's built-in BarcodeDetector when the browser has one (Chrome on Android does).
   - Otherwise loads ZXing (Apache-2.0, vendor/zxing.min.js) the first time it is needed.
   - If the live camera is not allowed (for example inside an embedded page), the person can take a photo
     of the barcode instead; the photo is read on this device and never uploaded.
   window.WHScan.open(onCode) shows the scanner; onCode(text) gets the first barcode read. */
(function () {
  const FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'itf', 'qr_code'];
  let zxingLoading = null, nativeP = null, current = null;

  // the phone's own detector, asked once (a promise, so frames read while it answers wait for it)
  function nativeDetector() {
    if (!nativeP) {
      nativeP = (async () => {
        try {
          if ('BarcodeDetector' in window) {
            const ok = await window.BarcodeDetector.getSupportedFormats();
            const use = FORMATS.filter((f) => ok.includes(f));
            if (use.length) return new window.BarcodeDetector({ formats: use });
          }
        } catch (e) { /* no native detector */ }
        return null;
      })();
    }
    return nativeP;
  }

  function loadZxing() {
    if (window.ZXing) return Promise.resolve(window.ZXing);
    if (!zxingLoading) {
      zxingLoading = new Promise((ok, bad) => {
        const s = document.createElement('script');
        s.src = 'vendor/zxing.min.js';
        s.onload = () => ok(window.ZXing);
        s.onerror = () => { zxingLoading = null; bad(new Error('โหลดตัวอ่านบาร์โค้ดไม่สำเร็จ')); };
        document.head.appendChild(s);
      });
    }
    return zxingLoading;
  }

  let zxReader = null;
  async function zxingRead(canvas) {
    const Z = await loadZxing();
    if (!zxReader) {
      zxReader = new Z.MultiFormatReader();
      const hints = new Map();
      hints.set(Z.DecodeHintType.POSSIBLE_FORMATS, [Z.BarcodeFormat.EAN_13, Z.BarcodeFormat.EAN_8, Z.BarcodeFormat.UPC_A,
        Z.BarcodeFormat.UPC_E, Z.BarcodeFormat.CODE_128, Z.BarcodeFormat.CODE_39, Z.BarcodeFormat.ITF, Z.BarcodeFormat.QR_CODE]);
      hints.set(Z.DecodeHintType.TRY_HARDER, true);
      zxReader.setHints(hints);
    }
    try {
      const bmp = new Z.BinaryBitmap(new Z.HybridBinarizer(new Z.HTMLCanvasElementLuminanceSource(canvas)));
      return zxReader.decodeWithState(bmp).getText();   // decodeWithState keeps the format list and TRY_HARDER
    } catch (e) { return null; }   // nothing found in this frame
  }

  /** Read one barcode from a canvas. Returns the text or null. */
  async function readCanvas(canvas) {
    const d = await nativeDetector();
    if (d) {
      // with a native detector, an empty frame is simply empty: no second decoder on every frame
      try { const found = await d.detect(canvas); return found && found.length ? found[0].rawValue : null; } catch (e) { /* fall back once below */ }
    }
    return zxingRead(canvas);
  }

  /** Read a barcode from a photo file (used when the live camera is not available). */
  function readFile(file) {
    return new Promise((ok) => {
      const img = new Image();
      img.onload = async () => {
        const c = document.createElement('canvas');
        const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
        c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(img.src);
        ok(await readCanvas(c));
      };
      img.onerror = () => ok(null);
      img.src = URL.createObjectURL(file);
    });
  }

  function el(tag, attrs, kids) {
    const n = document.createElement(tag);
    Object.entries(attrs || {}).forEach(([k, v]) => { if (k === 'text') n.textContent = v; else n.setAttribute(k, v); });
    (kids || []).forEach((k) => n.appendChild(k));
    return n;
  }

  function open(onCode) {
    if (current) return current;   // one scanner at a time
    let stream = null, timer = null, done = false;
    const video = el('video', { playsinline: '', muted: '', autoplay: '', class: 'scan-video' });
    video.muted = true;
    const note = el('p', { class: 'scan-note', text: 'กำลังเปิดกล้อง…' });
    const photoIn = el('input', { type: 'file', accept: 'image/*', capture: 'environment', id: 'scan-photo', class: 'hidden-file' });
    const photoBtn = el('label', { for: 'scan-photo', class: 'btn-like' }, [document.createTextNode('ถ่ายรูปบาร์โค้ดแทน')]);
    const close = el('button', { type: 'button', class: 'scan-close', 'aria-label': 'ปิดกล้อง', text: 'ปิด' });
    const frame = el('div', { class: 'scan-frame' }, [video, el('div', { class: 'scan-line' })]);
    const box = el('div', { class: 'scan-box', role: 'dialog', 'aria-label': 'สแกนบาร์โค้ดด้วยกล้อง' },
      [el('div', { class: 'scan-head' }, [el('b', { text: 'สแกนบาร์โค้ดหรือ QR' }), close]), frame, note, el('div', { class: 'scan-actions' }, [photoBtn, photoIn])]);
    const wrap = el('div', { class: 'scan-wrap', id: 'scan-sheet' }, [box]);
    document.body.appendChild(wrap);

    function onKey(e) { if (e.key === 'Escape') stop(); }
    function onHide() { if (document.visibilityState === 'hidden') stop(); }
    // the camera is switched off whenever the scanner closes, the page changes or the app goes to the background
    function stop() {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (stream) stream.getTracks().forEach((t) => t.stop());
      wrap.remove();
      window.removeEventListener('hashchange', stop);
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('visibilitychange', onHide);
      current = null;
    }
    window.addEventListener('hashchange', stop);
    window.addEventListener('keydown', onKey);
    document.addEventListener('visibilitychange', onHide);
    current = { stop };
    setTimeout(() => { try { close.focus(); } catch (e) { /* ignore */ } }, 0);
    function hit(text) {
      if (done || !text) return;
      try { if (navigator.vibrate) navigator.vibrate(80); } catch (e) { /* no vibration */ }
      stop();
      onCode(String(text).trim());
    }
    close.onclick = stop;
    wrap.onclick = (e) => { if (e.target === wrap) stop(); };
    photoIn.onchange = async () => {
      const f = photoIn.files && photoIn.files[0]; if (!f) return;
      note.textContent = 'กำลังอ่านรูป…';
      const text = await readFile(f);
      if (text) hit(text); else note.textContent = 'อ่านบาร์โค้ดในรูปไม่ได้ ลองถ่ายใกล้ขึ้น ให้แท่งบาร์โค้ดชัดและเต็มกรอบ';
      photoIn.value = '';
    };

    const canvas = document.createElement('canvas');
    async function tick() {
      if (done) return;
      if (video.readyState >= 2 && video.videoWidth) {
        // read the middle band of the picture, where the guide line is
        const w = video.videoWidth, h = video.videoHeight, ch = Math.round(h * 0.6);
        canvas.width = w; canvas.height = ch;
        canvas.getContext('2d').drawImage(video, 0, Math.round((h - ch) / 2), w, ch, 0, 0, w, ch);
        const text = await readCanvas(canvas);
        if (text) return hit(text);
      }
      timer = setTimeout(tick, 180);
    }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      note.textContent = 'เบราว์เซอร์นี้เปิดกล้องสดไม่ได้ กด "ถ่ายรูปบาร์โค้ดแทน" ได้เลย';
      frame.style.display = 'none';
      return current;
    }
    navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false })
      .then((s) => {
        if (done) { s.getTracks().forEach((t) => t.stop()); return; }
        stream = s; video.srcObject = s;
        const p = video.play(); if (p && p.catch) p.catch(() => {});
        note.textContent = 'เล็งบาร์โค้ดให้อยู่ในกรอบ ระบบอ่านให้เอง';
        nativeDetector().then((d) => { if (!d) loadZxing().catch(() => {}); });
        tick();
      })
      .catch((e) => {
        frame.style.display = 'none';
        note.textContent = e && e.name === 'NotAllowedError'
          ? 'ไม่ได้รับอนุญาตให้ใช้กล้อง (หรือหน้านี้เปิดกล้องสดไม่ได้) กด "ถ่ายรูปบาร์โค้ดแทน" ได้เลย'
          : 'เปิดกล้องไม่ได้ กด "ถ่ายรูปบาร์โค้ดแทน" ได้เลย';
      });
    return current;
  }

  window.WHScan = { open, readCanvas, readFile };
})();
