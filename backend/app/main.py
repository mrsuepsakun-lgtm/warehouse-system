from fastapi.encoders import jsonable_encoder
import os
from datetime import date
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

from .db import Base, SessionLocal, engine
from . import notify  # noqa: F401  (registers the LINE alert hook)
from .routers import accounts, admin, assistant, core, documents, images, ops, reports, trade
from .stock_engine import scan_expiry

app = FastAPI(title="Warehouse API", version="1.0.0")
app.include_router(core.router, prefix="/api/v1")
app.include_router(documents.router, prefix="/api/v1")
for r in (ops, trade, reports, admin, images, assistant, accounts):
    app.include_router(r.router, prefix="/api/v1")


@app.exception_handler(HTTPException)
async def http_error(_: Request, exc: HTTPException):
    body = exc.detail if isinstance(exc.detail, dict) else {"code": "ERROR", "message": str(exc.detail)}
    return JSONResponse(body, status_code=exc.status_code)


@app.exception_handler(RequestValidationError)
async def validation_error(_: Request, exc: RequestValidationError):
    return JSONResponse({"code": "INVALID", "message": "ข้อมูลไม่ถูกต้อง",
                         "details": {"errors": jsonable_encoder(exc.errors())}},
                        status_code=422)


@app.get("/api/v1/health")
def health():
    return {"ok": True}


@app.on_event("startup")
def startup():
    if os.getenv("AUTO_CREATE_TABLES", "1") == "1":
        from . import migrate
        migrate.run(engine, SessionLocal)
    if os.getenv("DISABLE_SCHEDULER") != "1":
        from apscheduler.schedulers.background import BackgroundScheduler  # optional dependency

        def daily():
            with SessionLocal() as db:
                scan_expiry(db, date.today())
                db.commit()
        daily()  # check once at start-up, then every morning at 07:00
        s = BackgroundScheduler(timezone="Asia/Bangkok")
        s.add_job(daily, "cron", hour=7, minute=0)
        s.start()


# Serve the web app (frontend/) from the same server when it exists, e.g. for a laptop demo.
_front = Path(__file__).resolve().parents[2] / "frontend"
if _front.exists():
    app.mount("/", StaticFiles(directory=_front, html=True), name="web")
