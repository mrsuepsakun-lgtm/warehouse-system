"""First start on a fresh server: create the tables and, if the database has no users yet, add them.

SEED_DEMO=1  -> sample data (for a teacher demo), users admin/manager/staff/sales/viewer, password demo1234
otherwise    -> roles and the admin user only (change the password right after the first sign-in)
Run before the web server:  python -m app.bootstrap && uvicorn app.main:app
"""
import os
import sys

from sqlalchemy import func, select

from . import migrate, restyle
from .db import SessionLocal, engine
from .models import User


def main():
    migrate.run(engine, SessionLocal)  # new tables and columns are added; existing data stays
    print('restyle:', restyle.run(SessionLocal))  # earlier grocery sample -> stationery sample, once
    with SessionLocal() as db:
        if db.scalar(select(func.count()).select_from(User)):
            print("bootstrap: users exist, nothing to do")
            return
    from . import seed
    sys.argv = ["seed"] + ([] if os.getenv("SEED_DEMO") == "1" else ["--minimal"])
    seed.main()


if __name__ == "__main__":
    main()
