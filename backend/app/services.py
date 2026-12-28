from datetime import date
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from .models import AuditLog, DocSequence


def next_doc_no(db: Session, prefix: str, today: date | None = None) -> str:
    """GR-2569-00001 style numbers, Thai Buddhist year, one counter per prefix per year."""
    today = today or date.today()
    year = today.year + 543
    q = select(DocSequence).where(DocSequence.prefix == prefix, DocSequence.year == year).with_for_update()
    seq = db.scalar(q)
    if seq is None:
        # first document of this kind this year: two requests may try to create the counter at once
        try:
            with db.begin_nested():
                db.add(DocSequence(prefix=prefix, year=year, last_no=0))
        except IntegrityError:
            pass
        seq = db.scalar(q)
    seq.last_no += 1
    db.flush()
    return f"{prefix}-{year}-{seq.last_no:05d}"


def _plain(v):
    if isinstance(v, Decimal):
        return str(v)
    if isinstance(v, date):
        return v.isoformat()
    return v


def audit(db: Session, user_id: int | None, action: str, entity: str, entity_id: int | None,
          before: dict | None = None, after: dict | None = None, ip: str | None = None):
    clean = lambda d: None if d is None else {k: _plain(v) for k, v in d.items()}
    db.add(AuditLog(user_id=user_id, action=action, entity=entity, entity_id=entity_id,
                    before_json=clean(before), after_json=clean(after), ip=ip))


def _idem_hash(user_id: int | None, key: str) -> str:
    import hashlib
    return hashlib.sha256(f"{user_id}|{key}".encode()).hexdigest()


def idem_lookup(db: Session, key: str | None, kind: str, user_id: int | None = None) -> int | None:
    """Return the document id saved for this Idempotency-Key, if this user already did this request."""
    from .models import IdempotencyKey
    if not key:
        return None
    row = db.get(IdempotencyKey, _idem_hash(user_id, key))
    if row is None:
        return None
    if row.kind != kind[:60]:
        from fastapi import HTTPException
        raise HTTPException(409, {"code": "KEY_REUSED", "details": {},
                                  "message": "รหัสคำขอนี้ถูกใช้กับรายการอื่นไปแล้ว กรุณาลองใหม่"})
    return row.ref_id


def idem_save(db: Session, key: str | None, kind: str, ref_id: int, user_id: int | None = None):
    from .models import IdempotencyKey
    if key:
        db.add(IdempotencyKey(key=_idem_hash(user_id, key), kind=kind[:60], ref_id=ref_id))


def commit_once(db: Session, key: str | None, kind: str, user_id: int | None) -> int | None:
    """Commit; if a twin request with the same key won the race, roll back and return its document id."""
    try:
        db.commit()
        return None
    except IntegrityError:
        db.rollback()
        done = idem_lookup(db, key, kind, user_id)
        if done is None:
            raise
        return done


def dec(x) -> str:
    """Decimal as a short string: 12.500 -> '12.5'."""
    return f"{Decimal(x or 0).normalize():f}"


def not_cancelled_out():
    """SQL condition for stock movements that still count as goods out: a cancelled sale or issue keeps its
    original SALE/ISSUE movement in the ledger (plus a reversal), so sales figures must skip it."""
    from sqlalchemy import and_, not_, select as _select
    from .models import Issue, StockMovement
    dead = _select(Issue.id).where(Issue.status == "cancelled")
    return not_(and_(StockMovement.doc_type == "IS", StockMovement.doc_id.in_(dead)))
