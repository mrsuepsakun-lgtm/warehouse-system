"""Asking for an account from the sign-in page, admin approval with role and warehouses, and changing your own password."""
import time
from collections import defaultdict
from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import schemas, security
from ..db import get_db
from ..models import AccountRequest, Role, Setting, User, Warehouse
from ..services import audit

router = APIRouter(tags=["accounts"])
SIGNUP_KEY = "signup_open"


def err(status: int, code: str, message: str):
    raise HTTPException(status, {"code": code, "message": message})


def signup_open(db: Session) -> bool:
    row = db.get(Setting, SIGNUP_KEY)
    return row is None or row.value != "0"          # open unless an admin closed it


_recent: dict[str, list[float]] = defaultdict(list)


def _limit(key: str, per_hour: int = 5):
    now = time.time()
    hits = [t for t in _recent[key] if now - t < 3600]
    if len(hits) >= per_hour:
        err(429, "TOO_MANY", "ส่งคำขอบ่อยเกินไป ลองใหม่ภายหลัง")
    _recent[key] = hits + [now]


def request_out(r: AccountRequest) -> dict:
    return {"id": r.id, "username": r.username, "full_name": r.full_name, "note": r.note, "status": r.status,
            "created_at": r.created_at.isoformat() if r.created_at else None}


@router.get("/auth/signup-open")
def get_signup_open(db: Session = Depends(get_db)):
    return {"open": signup_open(db)}


@router.post("/auth/register")
def register(body: schemas.RegisterIn, request: Request, db: Session = Depends(get_db)):
    if not signup_open(db):
        err(403, "SIGNUP_CLOSED", "ระบบปิดรับคำขอเปิดบัญชี ติดต่อผู้ดูแลระบบ")
    _limit(request.client.host if request.client else "?")
    name = body.username.lower()
    if db.scalar(select(User).where(User.username == name)) or db.scalar(
            select(AccountRequest).where(AccountRequest.username == name, AccountRequest.status == "pending")):
        err(409, "DUPLICATE_USER", "ชื่อผู้ใช้นี้มีอยู่แล้ว หรือมีคำขอรออนุมัติอยู่")
    r = AccountRequest(username=name, full_name=body.full_name.strip(), note=(body.note or "").strip() or None,
                       password_hash=security.hash_password(body.password))
    db.add(r)
    db.flush()
    audit(db, None, "request", "account", r.id, after={"username": name})
    db.commit()
    return {"ok": True, "message": "ส่งคำขอแล้ว รอผู้ดูแลระบบอนุมัติและกำหนดสิทธิ์"}


def pending_request(db: Session, username: str) -> AccountRequest | None:
    return db.scalar(select(AccountRequest).where(AccountRequest.username == username.lower(),
                                                  AccountRequest.status == "pending"))


@router.get("/account-requests")
def list_requests(db: Session = Depends(get_db), _: User = Depends(security.need("admin.users"))):
    rows = db.scalars(select(AccountRequest).where(AccountRequest.status == "pending").order_by(AccountRequest.id))
    return [request_out(r) for r in rows]


@router.post("/account-requests/{rid}/approve")
def approve(rid: int, body: schemas.ApproveIn, db: Session = Depends(get_db),
            me: User = Depends(security.need("admin.users"))):
    r = db.get(AccountRequest, rid) or err(404, "NOT_FOUND", "ไม่พบคำขอ")
    if r.status != "pending":
        err(409, "ALREADY_DONE", "คำขอนี้ดำเนินการไปแล้ว")
    if not db.get(Role, body.role_id):
        err(404, "NOT_FOUND", "ไม่พบบทบาท")
    if db.scalar(select(User).where(User.username == r.username)):
        err(409, "DUPLICATE_USER", "ชื่อผู้ใช้นี้มีอยู่แล้ว")
    whs = [db.get(Warehouse, i) for i in dict.fromkeys(body.warehouse_ids)]
    if any(w is None for w in whs):
        err(404, "NOT_FOUND", "ไม่พบคลังบางคลัง")
    u = User(username=r.username, full_name=r.full_name, role_id=body.role_id, password_hash=r.password_hash,
             warehouses=whs)
    db.add(u)
    r.status, r.decided_by, r.decided_at = "approved", me.id, datetime.now()
    db.flush()
    audit(db, me.id, "approve", "account", r.id, after={"username": u.username, "role_id": u.role_id, "user_id": u.id})
    db.commit()
    return {"ok": True, "user_id": u.id}


@router.post("/account-requests/{rid}/reject")
def reject(rid: int, db: Session = Depends(get_db), me: User = Depends(security.need("admin.users"))):
    r = db.get(AccountRequest, rid) or err(404, "NOT_FOUND", "ไม่พบคำขอ")
    if r.status != "pending":
        err(409, "ALREADY_DONE", "คำขอนี้ดำเนินการไปแล้ว")
    r.status, r.decided_by, r.decided_at = "rejected", me.id, datetime.now()
    audit(db, me.id, "reject", "account", r.id, after={"username": r.username})
    db.commit()
    return {"ok": True}


class SignupIn(BaseModel):
    open: bool


@router.get("/settings/signup")
def get_signup(db: Session = Depends(get_db), _: User = Depends(security.need("admin.users"))):
    return {"open": signup_open(db)}


@router.put("/settings/signup")
def put_signup(body: SignupIn, db: Session = Depends(get_db), me: User = Depends(security.need("admin.users"))):
    row = db.get(Setting, SIGNUP_KEY) or Setting(key=SIGNUP_KEY)
    row.value = "1" if body.open else "0"
    db.add(row)
    audit(db, me.id, "update", "settings", None, after={"signup_open": body.open})
    db.commit()
    return {"open": body.open}


@router.post("/auth/change-password")
def change_password(body: schemas.PasswordChangeIn, db: Session = Depends(get_db),
                    user: User = Depends(security.current_user)):
    if not security.verify_password(body.old_password, user.password_hash):
        err(400, "BAD_PASSWORD", "รหัสผ่านเดิมไม่ถูกต้อง")
    if body.old_password == body.new_password:
        err(400, "SAME_PASSWORD", "รหัสผ่านใหม่ต้องไม่ซ้ำกับรหัสเดิม")
    user.password_hash = security.hash_password(body.new_password)
    user.token_version += 1           # signs out other devices; this one gets new tokens below
    audit(db, user.id, "change_password", "user", user.id)
    db.commit()
    return security.make_tokens(user)
