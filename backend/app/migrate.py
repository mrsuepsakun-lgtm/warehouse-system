"""Keep an existing database in step with the code without losing data.

create_all() makes new tables but never touches tables that already exist. When a new version adds a column
to an existing table, add_missing_columns() adds it with ALTER TABLE ... ADD COLUMN, so the data stays.
Only additive changes happen here (new tables, new columns, new permissions). Nothing is dropped or renamed.
"""
import logging

from sqlalchemy import inspect, select, text
from sqlalchemy.engine import Engine

from .db import Base

log = logging.getLogger("migrate")


def _default_sql(col, dialect) -> str:
    sd = col.server_default
    if sd is None:
        return ""
    arg = sd.arg
    if hasattr(arg, "compile"):
        return " DEFAULT " + str(arg.compile(dialect=dialect))
    return " DEFAULT '" + str(arg).replace("'", "''") + "'"


def add_missing_columns(engine: Engine) -> list[str]:
    """Add every column the models have but the database lacks. Returns 'table.column' for each one added."""
    added = []
    insp = inspect(engine)
    existing_tables = set(insp.get_table_names())
    with engine.begin() as conn:
        for table in Base.metadata.sorted_tables:
            if table.name not in existing_tables:
                continue  # create_all makes it whole
            have = {c["name"] for c in insp.get_columns(table.name)}
            for col in table.columns:
                if col.name in have:
                    continue
                ddl = f'ALTER TABLE "{table.name}" ADD COLUMN "{col.name}" {col.type.compile(dialect=engine.dialect)}'
                ddl += _default_sql(col, engine.dialect)
                if not col.nullable and col.server_default is not None:
                    ddl += " NOT NULL"
                conn.execute(text(ddl))
                added.append(f"{table.name}.{col.name}")
    for a in added:
        log.warning("migrate: added column %s", a)
    return added


def add_new_permissions(session) -> list[str]:
    """Insert permissions that a newer version introduced, and give them to the built-in roles that should have them
    (by role code). Roles that people made themselves are left alone."""
    from .models import Permission, Role
    from .seed import PERMS, ROLES
    added = []
    for code, name in PERMS.items():
        if session.scalar(select(Permission).where(Permission.code == code)) is None:
            p = Permission(code=code, name=name)
            session.add(p)
            session.flush()
            added.append(code)
            for rcode, (_, codes) in ROLES.items():
                if code in codes:
                    r = session.scalar(select(Role).where(Role.code == rcode))
                    if r is not None and p not in r.permissions:
                        r.permissions.append(p)
    session.flush()
    return added


def run(engine: Engine, session_factory) -> None:
    Base.metadata.create_all(engine)
    add_missing_columns(engine)
    with session_factory() as s:
        if add_new_permissions(s):
            s.commit()
