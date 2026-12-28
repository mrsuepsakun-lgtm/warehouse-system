"""Chat assistant endpoint and its AI settings."""
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from .. import assistant, security
from ..db import get_db
from ..models import Setting, User
from ..services import audit

router = APIRouter()


def err(status: int, code: str, message: str):
    raise HTTPException(status, {"code": code, "message": message, "details": {}})


class ChatMsg(BaseModel):
    role: str = Field(pattern="^(user|assistant)$")
    content: str = Field(max_length=12000)


class ChatIn(BaseModel):
    message: str = Field(min_length=1, max_length=12000)
    history: list[ChatMsg] = Field(default_factory=list, max_length=20)
    lang: str = Field(default="th", max_length=5)


@router.post("/assistant/chat")
def chat(body: ChatIn, db: Session = Depends(get_db), user: User = Depends(security.need("stock.view"))):
    if not assistant.allow(user.id):
        err(429, "SLOW_DOWN", "ถามถี่เกินไป รอสักครู่แล้วถามใหม่")
    facts = assistant.gather(db, user, body.message)
    cfg = assistant.ai_config(db)
    note = None
    if cfg["enabled"] and cfg["api_key"]:
        try:
            reply = assistant.ai_answer(cfg, [m.model_dump() for m in body.history], body.message, facts, lang=body.lang)
            if reply:
                return {"reply": reply, "mode": "ai", "model": cfg["model"], "topics": facts.topics,
                        "links": [{"label": a, "route": b} for a, b in facts.links]}
        except assistant.AIError as e:
            note = str(e)
    reply = assistant.local_answer(body.message, facts)
    return {"reply": reply, "mode": "local", "note": note, "topics": facts.topics,
            "links": [{"label": a, "route": b} for a, b in facts.links]}


def _mask(v: str | None) -> str | None:
    return None if not v else (v[:4] + "…" + v[-4:] if len(v) > 12 else "…")


@router.get("/settings/ai")
def get_ai(db: Session = Depends(get_db), _: User = Depends(security.need("admin.users"))):
    cfg = assistant.ai_config(db)
    return {"provider": cfg["provider"], "base_url": cfg["base_url"], "model": cfg["model"],
            "api_key": _mask(cfg["api_key"]), "enabled": cfg["enabled"],
            "presets": [{"key": k, **v} for k, v in assistant.PRESETS.items()]}


class AISettingsIn(BaseModel):
    provider: str | None = Field(None, pattern="^(gemini|typhoon|groq|openrouter|custom)$")
    base_url: str | None = Field(None, max_length=300)
    model: str | None = Field(None, max_length=120)
    api_key: str | None = Field(None, max_length=400)
    enabled: bool | None = None


@router.put("/settings/ai")
def set_ai(body: AISettingsIn, db: Session = Depends(get_db), me: User = Depends(security.need("admin.users"))):
    if body.base_url and not body.base_url.strip().startswith("https://"):
        err(422, "BAD_URL", "ที่อยู่ของ AI ต้องขึ้นต้นด้วย https://")
    vals = {"ai_provider": body.provider, "ai_base_url": body.base_url, "ai_model": body.model, "ai_api_key": body.api_key,
            "ai_enabled": None if body.enabled is None else ("1" if body.enabled else "0")}
    if body.provider and body.provider != "custom" and body.base_url is None:
        vals["ai_base_url"] = ""      # a preset brings its own address and model
        if body.model is None:
            vals["ai_model"] = ""
    for k, v in vals.items():
        if v is not None:
            row = db.get(Setting, k) or Setting(key=k)
            row.value = v.strip() or None
            db.add(row)
    audit(db, me.id, "update", "settings", None, after={"ai": "changed"})
    db.commit()
    return get_ai(db, me)


@router.post("/settings/ai/test")
def test_ai(db: Session = Depends(get_db), _: User = Depends(security.need("admin.users"))):
    cfg = assistant.ai_config(db)
    if not cfg["api_key"]:
        err(422, "AI_NOT_SET", "ยังไม่ได้ใส่คีย์ AI")
    try:
        text = assistant.call_model(cfg, [{"role": "user", "content": "ตอบคำว่า พร้อมใช้งาน เท่านั้น"}], timeout=20)
    except assistant.AIError as e:
        err(502, "AI_FAILED", str(e))
    return {"ok": True, "reply": text[:200], "model": cfg["model"]}
