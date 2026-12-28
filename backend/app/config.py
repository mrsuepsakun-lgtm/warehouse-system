import os

DATABASE_URL = os.getenv("DATABASE_URL", "sqlite:///./warehouse.db")
# free hosts (Neon, Render, Supabase) hand out "postgres://..." or "postgresql://..." links; use the psycopg 3 driver
if os.getenv("APP_ENV", "dev") == "production" and not os.getenv("DATABASE_URL"):
    raise RuntimeError("Set DATABASE_URL in production; without it data would live in a throwaway SQLite file")
for _old in ("postgres://", "postgresql://"):
    if DATABASE_URL.startswith(_old):
        DATABASE_URL = "postgresql+psycopg://" + DATABASE_URL[len(_old):]
JWT_SECRET = os.getenv("JWT_SECRET", "change-me-in-.env")
if os.getenv("APP_ENV", "dev") == "production" and (JWT_SECRET == "change-me-in-.env" or len(JWT_SECRET) < 32):
    raise RuntimeError("Set JWT_SECRET (32+ random characters) in .env before running in production")
ACCESS_MINUTES = int(os.getenv("ACCESS_MINUTES", "15"))
REFRESH_DAYS = int(os.getenv("REFRESH_DAYS", "7"))
ALLOW_NEGATIVE_STOCK = os.getenv("ALLOW_NEGATIVE_STOCK", "0") == "1"
EXPIRY_WARN_DAYS = int(os.getenv("EXPIRY_WARN_DAYS", "30"))
