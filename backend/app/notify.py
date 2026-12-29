"""Send new alerts to LINE (LINE Messaging API push message, free plan).

LINE Notify closed in 2025, so this uses a LINE Official Account bot instead:
  LINE_CHANNEL_TOKEN = channel access token (long-lived) from LINE Developers console
  LINE_TO            = user ID or group ID that should get the messages
Both can also be saved in the settings screen (table `settings`). Without them nothing is sent.
"""
import logging
import os
import threading

import httpx
from sqlalchemy import event, select
from sqlalchemy.orm import Session

log = logging.getLogger("notify")
PUSH_URL = "https://api.line.me/v2/bot/message/push"
sent_log: list[str] = []  # last messages, for tests and the settings screen


def line_config(db: Session) -> tuple[str | None, str | None]:
    from .models import Setting
    vals = {s.key: s.value for s in db.scalars(select(Setting).where(Setting.key.in_(["line_token", "line_to"])))}
    return (vals.get("line_token") or os.getenv("LINE_CHANNEL_TOKEN"), vals.get("line_to") or os.getenv("LINE_TO"))


def push(token: str, to: str, text: str, timeout: float = 8.0) -> tuple[bool, str]:
    try:
        r = httpx.post(PUSH_URL, timeout=timeout, headers={"Authorization": f"Bearer {token}"},
                       json={"to": to, "messages": [{"type": "text", "text": text[:4900]}]})
        return r.status_code == 200, f"{r.status_code} {r.text[:200]}"
    except httpx.HTTPError as e:
        return False, str(e)


def _send_later(token, to, lines):
    text = "แจ้งเตือนคลังเครื่องเขียน\n" + "\n".join(f"• {l}" for l in lines[:20])
    if len(lines) > 20:
        text += f"\n…และอีก {len(lines) - 20} รายการ"
    sent_log.append(text)
    del sent_log[:-20]
    ok, info = push(token, to, text)
    if not ok:
        log.warning("LINE push failed: %s", info)


@event.listens_for(Session, "after_commit")
def _after_commit(session: Session):
    lines = session.info.pop("new_alerts", None)
    if not lines:
        return
    token, to = session.info.pop("line_cfg", (None, None))
    if token and to:
        threading.Thread(target=_send_later, args=(token, to, lines), daemon=True).start()


@event.listens_for(Session, "before_commit")
def _before_commit(session: Session):
    # read the LINE settings while the session can still query
    if session.info.get("new_alerts"):
        try:
            session.info["line_cfg"] = line_config(session)
        except Exception:  # settings table missing during first setup
            session.info["line_cfg"] = (None, None)


@event.listens_for(Session, "after_rollback")
def _after_rollback(session: Session):
    session.info.pop("new_alerts", None)
