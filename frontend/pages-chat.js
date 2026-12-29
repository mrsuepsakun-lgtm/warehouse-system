/* Assistant chat: ask about stock, sales, low stock, expiry, orders, or how to use the system; paste text to summarise.
   The server reads only what the question is about, with the user's own rights, and an AI model (if set up) writes
   the answer. In the demo the answer is made in this browser from the demo data. */
(function () {
  const { Vue, html, Api, store, can, errText, go, page, Icon } = window.WH;
  const { ref, onMounted, nextTick } = Vue;

  const SUGGEST = ['ของใกล้หมดมีอะไรบ้าง', 'สินค้าใกล้หมดอายุ 30 วัน', 'ยอดขาย 7 วัน', 'กาวแท่ง เหลือเท่าไร',
    'ใบสั่งขายค้างส่ง', 'ใบสั่งซื้อค้างรับ', 'สรุปภาพรวมวันนี้', 'วิธีตรวจนับสต็อก'];
  const KEY = () => 'wh-chat-' + ((store.me && store.me.username) || '');

  const Chat = {
    setup() {
      const msgs = ref([]), text = ref(''), busy = ref(false), box = ref(null);
      try { msgs.value = JSON.parse(sessionStorage.getItem(KEY()) || '[]'); } catch (e) { msgs.value = []; }
      const keep = () => { try { sessionStorage.setItem(KEY(), JSON.stringify(msgs.value.slice(-30))); } catch (e) { /* full */ } };
      const down = () => nextTick(() => { const el = box.value; if (el) el.scrollTop = el.scrollHeight; });
      onMounted(down);

      async function send(q) {
        const message = String(q || text.value).trim();
        if (!message || busy.value) return;
        const history = msgs.value.filter((m) => !m.error).slice(-8).map((m) => ({ role: m.role, content: m.content }));
        msgs.value = [...msgs.value, { role: 'user', content: message }];
        text.value = ''; busy.value = true; down();
        try {
          const r = await Api.post('/assistant/chat', { message, history, lang: window.WH_LANG || 'th' });
          msgs.value = [...msgs.value, { role: 'assistant', content: r.reply, mode: r.mode, model: r.model, note: r.note, links: r.links || [] }];
        } catch (e) {
          msgs.value = [...msgs.value, { role: 'assistant', content: e.status === 0 ? 'ตอนนี้ไม่มีอินเทอร์เน็ต ผู้ช่วยตอบไม่ได้ ลองใหม่เมื่อออนไลน์' : errText(e), error: true }];
        }
        busy.value = false; keep(); down();
      }
      function clear() { msgs.value = []; keep(); }
      function onKey(e) { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }

      return () => html`<div class="chat">
        <div class="spread"><h1>ผู้ช่วย AI</h1>${msgs.value.length ? html`<button type="button" class="link" onClick=${clear}>เริ่มบทสนทนาใหม่</button>` : null}</div>
        <div class="chat-log" ref=${box} aria-live="polite">
          ${!msgs.value.length ? html`<div class="chat-hello">
            <p>ถามเรื่องสต็อก ยอดขาย ของใกล้หมด วันหมดอายุ ใบสั่งซื้อ/ขาย หรือวิธีใช้ระบบได้เลย วางข้อความยาว ๆ แล้วพิมพ์ว่า "สรุป" ให้ช่วยย่อได้ด้วย</p>
            <p class="muted">ผู้ช่วยอ่านข้อมูลได้อย่างเดียว ไม่ทำรายการแทน และเห็นเฉพาะข้อมูลที่บทบาทของคุณดูได้</p></div>` : null}
          ${msgs.value.map((m) => html`<div class=${'bubble ' + m.role + (m.error ? ' err' : '')}>
            <div class="btext">${m.content}</div>
            ${m.role === 'assistant' && !m.error ? html`<div class="bmeta">
              ${(m.links || []).map((l) => html`<button type="button" class="chip" onClick=${() => go(l.route)}>${l.label}</button>`)}
              <small class="muted">${m.mode === 'ai' ? 'ตอบโดย AI จากข้อมูลในระบบ' : 'ตอบจากข้อมูลในระบบ'}${m.note ? ' · ' + m.note : ''}</small></div>` : null}
          </div>`)}
          ${busy.value ? html`<div class="bubble assistant typing"><span></span><span></span><span></span></div>` : null}
        </div>
        <div class="chips">${SUGGEST.map((s) => html`<button type="button" class="chip" disabled=${busy.value} onClick=${() => send(s)}>${s}</button>`)}</div>
        <form class="chat-input" onSubmit=${(e) => { e.preventDefault(); send(); }}>
          <textarea id="chat-text" rows="2" maxlength="12000" placeholder="พิมพ์คำถาม หรือวางข้อความที่จะให้สรุป" value=${text.value}
            onInput=${(e) => (text.value = e.target.value)} onKeydown=${onKey}></textarea>
          <button class="main" id="chat-send" disabled=${busy.value || !text.value.trim()} aria-label="ส่ง">ส่ง</button>
        </form>
        ${can('admin.users') ? html`<div class="muted small">ผู้ดูแลระบบเลือกโมเดล AI ได้ที่หน้า <a href="#settings">ตั้งค่า</a></div>` : null}
      </div>`;
    },
  };

  page((r) => r === 'assistant', () => html`<${Chat} />`);
  window.WH.Chat = Chat;
})();
