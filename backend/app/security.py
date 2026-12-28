from datetime import datetime, timedelta, timezone

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import VerifyMismatchError
from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.orm import Session

from . import config
from .db import get_db
from .models import User

_ph = PasswordHasher()
_bearer = HTTPBearer(auto_error=False)


def hash_password(raw: str) -> str:
    return _ph.hash(raw)


def verify_password(raw: str, hashed: str) -> bool:
    try:
        return _ph.verify(hashed, raw)
    except VerifyMismatchError:
        return False


def _token(user: User, kind: str, lifetime: timedelta) -> str:
    now = datetime.now(timezone.utc)
    payload = {"sub": str(user.id), "kind": kind, "ver": user.token_version, "iat": now, "exp": now + lifetime}
    return jwt.encode(payload, config.JWT_SECRET, algorithm="HS256")


def make_tokens(user: User) -> dict:
    return {
        "access_token": _token(user, "access", timedelta(minutes=config.ACCESS_MINUTES)),
        "refresh_token": _token(user, "refresh", timedelta(days=config.REFRESH_DAYS)),
        "token_type": "bearer",
    }


def decode(token: str, kind: str) -> dict:
    try:
        data = jwt.decode(token, config.JWT_SECRET, algorithms=["HS256"])
    except jwt.PyJWTError:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, {"code": "BAD_TOKEN", "message": "กรุณาเข้าสู่ระบบใหม่"})
    if data.get("kind") != kind:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, {"code": "BAD_TOKEN", "message": "กรุณาเข้าสู่ระบบใหม่"})
    return data


def current_user(cred: HTTPAuthorizationCredentials | None = Depends(_bearer), db: Session = Depends(get_db)) -> User:
    if not cred:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, {"code": "NO_TOKEN", "message": "กรุณาเข้าสู่ระบบ"})
    data = decode(cred.credentials, "access")
    user = db.get(User, int(data["sub"]))
    if not user or not user.is_active or data.get("ver") != user.token_version:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, {"code": "BAD_TOKEN", "message": "กรุณาเข้าสู่ระบบใหม่"})
    return user


def need(code: str):
    """Dependency: the user's role must hold this permission code."""
    def checker(user: User = Depends(current_user)) -> User:
        if code not in user.permission_codes:
            raise HTTPException(status.HTTP_403_FORBIDDEN, {"code": "FORBIDDEN", "message": "คุณไม่มีสิทธิ์ทำรายการนี้"})
        return user
    return checker


def can_use_warehouse(user: User, warehouse_id: int) -> bool:
    """Admins and users with no warehouse list may use every warehouse; others only their own."""
    if "admin.users" in user.permission_codes or not user.warehouses:
        return True
    return any(w.id == warehouse_id for w in user.warehouses)


def check_warehouse(user: User, *warehouse_ids: int):
    for wid in warehouse_ids:
        if wid is not None and not can_use_warehouse(user, wid):
            raise HTTPException(status.HTTP_403_FORBIDDEN, {"code": "FORBIDDEN_WAREHOUSE",
                                                            "message": "คุณไม่มีสิทธิ์ใช้คลังนี้"})
