"""Load test: many people using the system at once (phase 4 goal: 50 concurrent users).

Each virtual user signs in, then loops for the test length doing what shop staff do:
  60% look things up (search products, stock, dashboard, alerts)
  25% sell 1 item (POST /issues/quick)   - "not enough stock" (409) is a correct answer, not an error
  15% receive 1 item (POST /receipts/quick)
At the end it prints response times (p50/p95/p99), requests per second, any errors, and,
when --db is given, checks that the stock ledger still adds up to the cached balances.

Run (server must be up, seeded with `python -m app.seed`):
  python scripts/loadtest.py --base http://localhost:8000 --users 50 --seconds 60 --db postgresql+psycopg://...
"""
import argparse
import asyncio
import random
import statistics
import time
from collections import Counter, defaultdict

import httpx

ACCOUNTS = ["staff", "sales", "manager"]


async def user_loop(i, args, stats, stop_at, setup):
    rnd = random.Random(i)
    async with httpx.AsyncClient(base_url=args.base + "/api/v1", timeout=30) as c:
        t0 = time.perf_counter()
        r = await c.post("/auth/login", json={"username": ACCOUNTS[i % len(ACCOUNTS)], "password": args.password})
        stats["login"].append(time.perf_counter() - t0)
        if r.status_code != 200:
            stats["_errors"].append(f"login {r.status_code} {r.text[:80]}")
            return
        h = {"Authorization": f"Bearer {r.json()['access_token']}"}
        products, wh, loc = setup["products"], setup["warehouse"], setup["location"]
        n = 0
        while time.perf_counter() < stop_at:
            roll = rnd.random()
            p = rnd.choice(products)
            if roll < 0.60:
                path = rnd.choice([f"/products?q={p['sku']}", f"/stock?warehouse_id={wh}", "/dashboard/summary", "/alerts"])
                kind, req = "read", c.get(path, headers=h)
            elif roll < 0.85 or ACCOUNTS[i % len(ACCOUNTS)] == "sales":  # sales staff may not receive goods
                kind = "sell"
                req = c.post("/issues/quick", headers={**h, "Idempotency-Key": f"lt-{i}-{n}"},
                             json={"warehouse_id": wh, "type": "SALE", "lines": [{"product_id": p["id"], "qty": 1}]})
            else:
                kind = "receive"
                lot = {"lot_no": f"LT{i}", "exp_date": "2027-12-31"} if p["track_expiry"] else {}
                req = c.post("/receipts/quick", headers={**h, "Idempotency-Key": f"lt-{i}-{n}"},
                             json={"warehouse_id": wh, "lines": [{"product_id": p["id"], "location_id": loc, "qty": 1,
                                                                  "unit_cost": 10, **lot}]})
            t0 = time.perf_counter()
            try:
                r = await req
                dt = time.perf_counter() - t0
                stats[kind].append(dt)
                stats["_codes"].append(f"{kind} {r.status_code}")
                if r.status_code >= 500 or (r.status_code >= 400 and not (kind == "sell" and r.status_code == 409)):
                    stats["_errors"].append(f"{kind} {r.status_code} {r.text[:100]}")
            except httpx.HTTPError as e:
                stats["_errors"].append(f"{kind} network {e!r}"[:120])
            n += 1
            await asyncio.sleep(rnd.uniform(*args.think))  # time between taps


def pct(vals, q):
    if not vals:
        return 0.0
    s = sorted(vals)
    return s[min(len(s) - 1, int(round(q / 100 * (len(s) - 1))))]


def ledger_check(url):
    from sqlalchemy import create_engine, text
    eng = create_engine(url)
    with eng.connect() as con:
        bad = con.execute(text("""
            SELECT m.product_id, m.s AS ledger, COALESCE(b.s, 0) AS balance FROM
              (SELECT product_id, SUM(qty) s FROM stock_movements GROUP BY product_id) m
              LEFT JOIN (SELECT product_id, SUM(qty) s FROM stock_balances GROUP BY product_id) b USING (product_id)
            WHERE m.s <> COALESCE(b.s, 0)""")).all()
        neg = con.execute(text("SELECT COUNT(*) FROM stock_balances WHERE qty < 0")).scalar()
    return bad, neg


async def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="http://localhost:8000")
    ap.add_argument("--users", type=int, default=50)
    ap.add_argument("--seconds", type=int, default=60)
    ap.add_argument("--password", default="demo1234")
    ap.add_argument("--db", default=None, help="database URL for the ledger check (optional)")
    ap.add_argument("--think", type=float, nargs=2, default=[0.05, 0.3], metavar=("MIN", "MAX"),
                    help="seconds between actions of one user; 0.05 0.3 is a stress test, 1 3 is closer to real staff")
    args = ap.parse_args()
    async with httpx.AsyncClient(base_url=args.base + "/api/v1", timeout=30) as c:
        tok = (await c.post("/auth/login", json={"username": "manager", "password": args.password})).json()["access_token"]
        h = {"Authorization": f"Bearer {tok}"}
        wh = (await c.get("/warehouses", headers=h)).json()[0]["id"]
        loc = [l for l in (await c.get(f"/warehouses/{wh}/locations", headers=h)).json() if l["kind"] == "bin"][0]["id"]
        products = (await c.get("/products?size=200", headers=h)).json()
    setup = {"warehouse": wh, "location": loc, "products": products}
    stats = defaultdict(list)
    start = time.perf_counter()
    stop_at = start + args.seconds
    await asyncio.gather(*(user_loop(i, args, stats, stop_at, setup) for i in range(args.users)))
    took = time.perf_counter() - start
    total = sum(len(v) for k, v in stats.items() if not k.startswith("_") and k != "login")
    print(f"\nผู้ใช้พร้อมกัน {args.users} คน · {args.seconds} วินาที · พักระหว่างคำสั่ง {args.think[0]}-{args.think[1]} วินาที · "
          f"คำขอทั้งหมด {total} · {total / took:.1f} คำขอ/วินาที")
    print(f"{'ประเภท':<10}{'จำนวน':>8}{'p50 ms':>10}{'p95 ms':>10}{'p99 ms':>10}{'สูงสุด ms':>11}")
    for k in ("login", "read", "sell", "receive"):
        v = stats[k]
        if v:
            print(f"{k:<10}{len(v):>8}{pct(v, 50) * 1000:>10.0f}{pct(v, 95) * 1000:>10.0f}{pct(v, 99) * 1000:>10.0f}{max(v) * 1000:>11.0f}")
    print("รหัสตอบกลับ:", dict(Counter(stats["_codes"])))
    errs = stats["_errors"]
    print(f"ข้อผิดพลาด: {len(errs)}" + ("" if not errs else "\n  " + "\n  ".join(errs[:10])))
    if args.db:
        bad, neg = ledger_check(args.db)
        print(f"ตรวจบัญชีสต็อก: ledger ไม่ตรง {len(bad)} สินค้า · ยอดติดลบ {neg} แถว")
        return 1 if (errs or bad or neg) else 0
    return 1 if errs else 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
