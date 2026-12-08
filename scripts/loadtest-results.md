# Load test results

8 Dec 2026, Windows laptop (RTX 5050 laptop, 16 GB RAM), `scripts/loadtest.ts`. Simulated pumps on their own OPC UA
simulator → backend → PostgreSQL (Docker) → scorer (one uvicorn process), all on the one laptop. Per step: 60 s
warm-up, then 180 s measured. Scoring every 5 s, each pump's last 5 minutes per request. CPU in % of one core; RAM
per process. "Scoring lag" = now minus the newest stored health score per pump ("Infinity" = never scored).

## Before the fix: every /score request sent at once

| Pumps | Readings stored /s (expected) | Health rows /s | Machines scored | Scoring lag median / p95 (s) | GET /fleet (ms) | DB growth (MB/h) | Backend CPU / RAM | Scorer CPU / RAM | Simulator CPU / RAM | Postgres CPU / RAM |
|---|---|---|---|---|---|---|---|---|---|---|
| 25 | 24.7 (25) | 18.4 | 25/25 | 51.7 / 101.7 | 21 | 49 | 5 % / 358 MB | 64 % / 384 MB | 3 % / 282 MB | 4 % / 35 MB |
| 50 | 49.2 (50) | 10.4 | 50/50 | 146.0 / 146.0 | 22 | 63 | 5 % / 428 MB | 57 % / 409 MB | 3 % / 314 MB | 0 % / 66 MB |
| 100 | 98.9 (100) | 60.0 | 100/100 | 76.2 / 76.2 | 36 | 287 | 8 % / 455 MB | 83 % / 436 MB | 3 % / 262 MB | 0 % / 83 MB |
| 200 | 198.9 (200) | 0.0 | 0/200 | 381.5 / – | 47 | 158 | 9 % / 458 MB | 100 % / 393 MB | 6 % / 261 MB | 0 % / 99 MB |

Readings are stored at the full rate at every step. Scoring is not: the backend sent all pumps' /score requests at
the same moment, they queued inside the scorer past the 4 s timeout, the backend dropped the answers and treated the
scorer as down (back-off up to 30 s) while the scorer still did all the work. At 200 pumps no pump got a health score.

## After the fix: at most 4 requests in flight (`SCORE_CONCURRENCY`, default 4)

| Pumps | Readings stored /s (expected) | Health rows /s | Machines scored | Scoring lag median / p95 (s) | GET /fleet (ms) | DB growth (MB/h) | Backend CPU / RAM | Scorer CPU / RAM | Simulator CPU / RAM | Postgres CPU / RAM |
|---|---|---|---|---|---|---|---|---|---|---|
| 200 | 197.8 (200) | 193.5 | 200/200 | 7.0 / 12.9 | 10 | 507 | 12 % / 433 MB | 78 % / 416 MB | 4 % / 271 MB | 4 % / 135 MB |

Same laptop, same 200 pumps: every pump scored, 193.5 of 200 health rows per second, median lag 7 s (one scoring
interval plus the request), no timeouts. The scorer at 78 % of one core is the next limit: beyond ~250 pumps at this
rate it needs a second uvicorn worker, or scoring only the new readings instead of the whole 5-minute window.
