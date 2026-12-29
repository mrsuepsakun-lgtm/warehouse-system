"""Chat assistant: local answers from data, AI mode with a fake model, fallback, permissions, settings."""
from conftest import login

from app import assistant

API = "/api/v1"


def ask(client, h, text, history=None):
    return client.post(f"{API}/assistant/chat", headers=h, json={"message": text, "history": history or []})


def setup_function():
    assistant._recent.clear()


def test_stock_question_names_product_and_qty(client):
    h = login(client, "admin")
    r = ask(client, h, "GLU-001 เหลือเท่าไร")
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["mode"] == "local" and "stock" in j["topics"]
    assert "GLU-001" in j["reply"] and "รวม" in j["reply"]
    assert any(l["route"] == "products" for l in j["links"])


def test_low_stock_expiry_sales_orders_pos(client):
    h = login(client, "admin")
    for text, topic in (("ของใกล้หมดมีอะไรบ้าง", "low"), ("สินค้าใกล้หมดอายุ 60 วัน", "expiry"),
                        ("ยอดขาย 7 วัน", "sales"), ("ใบสั่งขายค้างส่ง", "orders"), ("ใบสั่งซื้อค้างรับ", "pos"),
                        ("สรุปภาพรวมวันนี้", "overview"), ("วิธีตรวจนับสต็อก", "howto")):
        j = ask(client, h, text).json()
        assert topic in j["topics"], (text, j["topics"])
        assert j["reply"].strip()
    j = ask(client, h, "ยอดขาย 7 วัน").json()
    assert "7 วันล่าสุด" in j["reply"]
    j = ask(client, h, "วิธีตรวจนับสต็อก").json()
    assert "ตรวจนับ" in j["reply"]


def test_cost_hidden_from_staff(client):
    staff = login(client, "staff")
    j = ask(client, staff, "GLU-001 เหลือเท่าไร").json()
    assert "ทุนเฉลี่ย" not in j["reply"]
    admin = login(client, "admin")
    assert "ทุนเฉลี่ย" in ask(client, admin, "GLU-001 เหลือเท่าไร").json()["reply"]


def test_needs_sign_in(client):
    assert client.post(f"{API}/assistant/chat", json={"message": "สวัสดี"}).status_code == 401


def test_ai_mode_uses_facts_and_keeps_read_only_prompt(client, monkeypatch):
    admin = login(client, "admin")
    assert client.put(f"{API}/settings/ai", headers=admin,
                      json={"provider": "gemini", "api_key": "AIza-test-key-1234567890", "enabled": True}).status_code == 200
    seen = {}

    def fake(cfg, messages, timeout=40):
        seen["cfg"], seen["messages"] = cfg, messages
        return "<think>x</think>กาวแท่งเหลือ 106 แพ็กครับ"
    monkeypatch.setattr(assistant, "call_model", fake)
    j = ask(client, admin, "GLU-001 เหลือเท่าไร", [{"role": "user", "content": "สวัสดี"}, {"role": "assistant", "content": "สวัสดีครับ"}]).json()
    assert j["mode"] == "ai" and j["reply"] == "กาวแท่งเหลือ 106 แพ็กครับ"
    msgs = seen["messages"]
    assert msgs[0]["role"] == "system" and "อ่านข้อมูลได้อย่างเดียว" in msgs[0]["content"]
    assert "<data>" in msgs[-1]["content"] and "GLU-001" in msgs[-1]["content"]
    assert [m["role"] for m in msgs[1:3]] == ["user", "assistant"]
    assert seen["cfg"]["base_url"].startswith("https://generativelanguage.googleapis.com")


def test_ai_failure_falls_back_to_local(client, monkeypatch):
    admin = login(client, "admin")
    client.put(f"{API}/settings/ai", headers=admin, json={"provider": "groq", "api_key": "gsk-test-key-1234567890", "enabled": True})

    def boom(cfg, messages, timeout=40):
        raise assistant.AIError("โควตาฟรีของ AI เต็มชั่วคราว ลองใหม่อีกสักครู่")
    monkeypatch.setattr(assistant, "call_model", boom)
    j = ask(client, admin, "ของใกล้หมดมีอะไรบ้าง").json()
    assert j["mode"] == "local" and "โควตา" in j["note"] and j["reply"]


def test_pasted_text_summary_without_ai_says_how_to_enable(client):
    h = login(client, "admin")
    j = ask(client, h, "ช่วยสรุปข้อความนี้ " + "ประชุมเรื่องการจัดชั้นวางใหม่ " * 30).json()
    assert "text" in j["topics"] and "ผู้ช่วย AI" in j["reply"]


def test_settings_masked_admin_only_and_https(client):
    admin = login(client, "admin")
    r = client.put(f"{API}/settings/ai", headers=admin, json={"provider": "custom", "base_url": "http://evil.local/v1",
                                                               "model": "x", "api_key": "k"})
    assert r.status_code == 422
    r = client.put(f"{API}/settings/ai", headers=admin, json={"provider": "typhoon", "api_key": "sk-typhoon-secret-999999", "enabled": True})
    j = r.json()
    assert j["api_key"] != "sk-typhoon-secret-999999" and j["api_key"].endswith("9999")
    assert j["base_url"] == "https://api.opentyphoon.ai/v1" and j["model"].startswith("typhoon")
    staff = login(client, "staff")
    assert client.get(f"{API}/settings/ai", headers=staff).status_code == 403
    assert client.put(f"{API}/settings/ai", headers=staff, json={"enabled": False}).status_code == 403


def test_rate_limit(client):
    h = login(client, "viewer")
    codes = [ask(client, h, "สรุปภาพรวมวันนี้").status_code for _ in range(14)]
    assert codes.count(429) >= 1 and codes[0] == 200


def test_near_expiry_is_not_low_stock(client):
    h = login(client, "admin")
    j = ask(client, h, "สินค้าใกล้หมดอายุ 30 วัน").json()
    assert "expiry" in j["topics"] and "low" not in j["topics"]
    j = ask(client, h, "วิธีตรวจนับสต็อก").json()
    assert j["topics"] == ["howto"]


def test_call_model_http_errors(monkeypatch):
    import httpx

    class R:
        def __init__(self, code, body=None):
            self.status_code, self._b = code, body
            self.text = ""

        def json(self):
            return self._b
    cfg = {"base_url": "https://x.test/v1", "api_key": "k", "model": "m"}
    for code, word in ((429, "โควตา"), (401, "คีย์"), (500, "500")):
        monkeypatch.setattr(httpx, "post", lambda *a, code=code, **k: R(code, {}))
        try:
            assistant.call_model(cfg, [])
            raise AssertionError("no error")
        except assistant.AIError as e:
            assert word in str(e)
    sent = {}

    def ok(url, **k):
        sent["url"], sent["json"], sent["headers"] = url, k["json"], k["headers"]
        return R(200, {"choices": [{"message": {"content": "สวัสดี"}}]})
    monkeypatch.setattr(httpx, "post", ok)
    assert assistant.call_model(cfg, [{"role": "user", "content": "hi"}]) == "สวัสดี"
    assert sent["url"] == "https://x.test/v1/chat/completions" and sent["headers"]["Authorization"] == "Bearer k"
    assert sent["json"]["model"] == "m"


def test_gemini_uses_native_endpoint_with_retry_and_fallback(monkeypatch):
    import httpx
    monkeypatch.setattr(assistant.time, "sleep", lambda s: None)

    class R:
        def __init__(self, code, body=None, text=""):
            self.status_code, self._b, self.text = code, body, text

        def json(self):
            return self._b
    calls = []

    def post(url, **k):
        calls.append((url, k["headers"], k["json"]))
        if "gemini-flash-latest" in url:
            return R(503, {}, '{"error":{"status":"UNAVAILABLE"}}')
        return R(200, {"candidates": [{"content": {"parts": [{"text": "คิด", "thought": True}, {"text": "พร้อมใช้งาน"}]}}]})
    monkeypatch.setattr(httpx, "post", post)
    cfg = {"provider": "gemini", "base_url": "https://generativelanguage.googleapis.com/v1beta/openai",
           "api_key": "AQ.test-key", "model": "gemini-flash-latest"}
    out = assistant.call_model(cfg, [{"role": "system", "content": "กฎ"}, {"role": "user", "content": "ทดสอบ"},
                                     {"role": "assistant", "content": "ครับ"}, {"role": "user", "content": "อีกที"}])
    assert out == "พร้อมใช้งาน"
    urls = [c[0] for c in calls]
    assert urls[0].endswith("/v1beta/models/gemini-flash-latest:generateContent") and urls[1] == urls[0]   # one retry
    assert urls[2].endswith("/models/gemini-flash-lite-latest:generateContent")                           # then fallback
    url, headers, body = calls[0]
    assert headers["x-goog-api-key"] == "AQ.test-key" and "Authorization" not in headers
    assert body["systemInstruction"]["parts"][0]["text"] == "กฎ"
    assert [c["role"] for c in body["contents"]] == ["user", "model", "user"]
    assert body["generationConfig"]["thinkingConfig"] == {"thinkingLevel": "low"}
    assert assistant._thinking("gemini-2.5-flash") == {"thinkingBudget": 0}

    # a timeout on the first model moves on to the next one
    seen = []

    def slow_then_ok(url, **k):
        seen.append(url)
        if len(seen) == 1:
            raise httpx.ReadTimeout("slow")
        return R(200, {"candidates": [{"content": {"parts": [{"text": "ตอบแล้ว"}]}}]})
    monkeypatch.setattr(httpx, "post", slow_then_ok)
    assert assistant.call_model(cfg, [{"role": "user", "content": "x"}]) == "ตอบแล้ว" and len(seen) == 2

    # a model that refuses the thinking setting is asked again without it
    sent2 = []

    def no_thinking(url, **k):
        sent2.append(k["json"])
        if "thinkingConfig" in k["json"]["generationConfig"]:
            return R(400, {}, '{"error":{"message":"thinking_level is not supported"}}')
        return R(200, {"candidates": [{"content": {"parts": [{"text": "ok"}]}}]})
    monkeypatch.setattr(httpx, "post", no_thinking)
    assert assistant.call_model(cfg, [{"role": "user", "content": "x"}]) == "ok" and len(sent2) == 2

    monkeypatch.setattr(httpx, "post", lambda url, **k: R(400, {}, '{"error":{"message":"API key not valid"}}'))
    try:
        assistant.call_model(cfg, [{"role": "user", "content": "x"}])
        raise AssertionError("no error")
    except assistant.AIError as e:
        assert "400" in str(e) and "API key not valid" in str(e)

    monkeypatch.setattr(httpx, "post", lambda url, **k: R(503, {}, ""))
    try:
        assistant.call_model(cfg, [{"role": "user", "content": "x"}])
        raise AssertionError("no error")
    except assistant.AIError as e:
        assert "ชั่วคราว" in str(e)


def test_ai_answers_in_english_when_asked(client, monkeypatch):
    admin = login(client, "admin")
    client.put(f"{API}/settings/ai", headers=admin, json={"provider": "gemini", "api_key": "AIza-test-key-1234567890", "enabled": True})
    seen = {}

    def fake(cfg, messages, timeout=40):
        seen["messages"] = messages
        return "Drinking water: 106 packs left."
    monkeypatch.setattr(assistant, "call_model", fake)
    r = client.post(f"{API}/assistant/chat", headers=admin, json={"message": "How much GLU-001 is left?", "lang": "en"})
    assert r.status_code == 200 and r.json()["reply"].startswith("Drinking water")
    assert "ภาษาอังกฤษ" in seen["messages"][0]["content"]
    client.post(f"{API}/assistant/chat", headers=admin, json={"message": "GLU-001 เหลือเท่าไร"})
    assert "ภาษาอังกฤษ" not in seen["messages"][0]["content"]
