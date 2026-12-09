# v1.2 task split (9 Dec 2026): about 8 % of the remaining work

> **Outcome (10 Dec 2026):** all of R1-R5 done and merged on `main`; Agent B's three bugs fixed. Rebuilt Docker stack:
> all four machines have a model (PCB1 / LASER1 included), the backend's OPC UA certificate survives a recreate.
> Agent A also wrote R5 (docs) at the user's request.

*Sources: "Next tasks" in [PROGRESS.md](PROGRESS.md) and REPORT.md §8–9. The v1.1 split is kept below for history.*

Out of scope for v1.2 (need hardware, accounts or your decision): real run-to-failure data, a real PLC, single
sign-on, a real TLS certificate, deleting the 3.8 GB `model.fp16.ckpt`.

- **Agent A (Claude in this session): backend, ML, infrastructure** (`backend/`, `ml/`, `db/`, `docker/`, `scripts/`)
- **Agent B (second agent): frontend, browser QA, docs** (`frontend/`, `DEMO.md`, `REPORT.md`, `CHANGELOG.md`, `PROGRESS.md`)

| ID | Task | Touches | Size | Owner |
|---|---|---|---|---|
| R1 | **Data retention:** migration `012`, a backend job that deletes per-second readings and health scores older than `RETENTION_RAW_DAYS` (default 7) in small batches, keeps the 10-minute health history for `RETENTION_HISTORY_DAYS` (default 730); never touches alerts / events. Admin API `GET /api/system/storage` (DB size, rows and oldest timestamp per table, retention settings, last cleanup run) and `POST /api/system/retention/run` | `db/`, `backend/src` | ~2.5 % | A |
| R2 | **Scorer past 250 machines:** send only new readings plus the warm-up the smoothing needs (incremental scoring) and allow several uvicorn workers (`SCORER_WORKERS`); re-run `scripts/loadtest.ts` at 200 / 300 / 400 pumps and add a third table to `scripts/loadtest-results.md` | `backend/src/scoring`, `ml/service`, `scripts/`, `docker/` | ~3 % | A |
| R3 | **Browser click-through** of the list in PROGRESS.md (login → … → Docker stack at https://localhost:8443), with Claude in Chrome / the built-in browser if available, otherwise a Playwright smoke script in `frontend/e2e/` that uses an already installed Chrome / Edge (`channel: 'msedge'` or `'chrome'`, no browser download). Fix frontend bugs; list backend bugs for A | `frontend/` | ~1.5 % | B |
| R4 | **Storage card on an admin "System" page:** DB size, rows / oldest data per table, retention settings, "Run cleanup now" button, last run result; Vitest tests | `frontend/src/pages`, `frontend/src/components`, `frontend/src/types.ts` | ~1 % | B (waits for R1 API) |
| R5 | **Docs last:** REPORT.md §5.5 (new load-test table), §8.5 / §9 (retention, scaling), CHANGELOG v1.2, PROGRESS.md v1.2 section | docs | ~0.5 % | B |

**Total about 8.5 %.**

```
Agent A:  R1 ──► R2
           │ (API note)
           ▼
Agent B:  R3 ──► R4 ─────────► R5 (after R2's numbers are in)
```

### Rules (same as v1.1)

1. Agent A on branch `feat/v1.2-backend` (worktree `../predict-twin-a`), Agent B on `feat/v1.2-frontend` (worktree
   `../predict-twin-b`). Only the user merges into `main`.
2. One running stack at a time: B owns `npm run dev` / the Docker stack for R3; A runs the load test (R2) only after
   B says in the notes that the browser work is done, or when asked by the user.
3. Never Docker stack + 3D generation together (16 GB RAM).
4. Smart App Control: no new native packages; no Playwright browser downloads (use the installed Edge / Chrome).
5. Only A adds files in `db/` (next is `012`). Only B edits REPORT.md, DEMO.md, CHANGELOG.md, PROGRESS.md.
6. Done means tested: `npm test` passes, all packages type-check, the frontend builds; result written in the notes.

### v1.2 hand-off notes

#### From Agent A to Agent B

**R1 done: data retention** (branch `feat/v1.2-backend`, commit `c5f3c95`, worktree `../predict-twin-a`)

Both routes are **admin only, GET included** (viewer / operator get 403). Errors are `{ error: "<plain message>" }`.

| Call | Answer |
|---|---|
| `GET /api/system/storage` | `StorageReport` below |
| `POST /api/system/retention/run` (no body) | 200 + `RetentionRun` (runs synchronously, ~0.5 s per 100k rows). **409** when retention is off or a cleanup is already running: show the message |

```ts
interface StorageReport {
  databaseBytes: number;
  tables: {                       // order: readings, health_scores, health_history, alerts, machine_events
    table: string;
    bytes: number;                // table + indexes
    rowsEstimate: number;         // Postgres estimate: show as "≈ 1.2 M rows"
    oldest: string | null;        // ISO; null = empty
    newest: string | null;
    keepDays: number | null;      // null = not managed by retention ("kept"), 0 = kept forever, N = N days
  }[];
  retention: {
    enabled: boolean;             // false = both settings 0: show "Off: all data is kept" and disable the button
    rawDays: number;              // readings + health_scores (0 = forever)
    historyDays: number;          // health_history (0 = forever)
    intervalMs: number;           // scheduled run every … (0 = manual only)
    batchSize: number;
    running: boolean;
    nextRunAt: string | null;
  };
  lastRun: RetentionRun | null;
}
interface RetentionRun {
  id: number;
  startedAt: string;
  finishedAt: string | null;      // null = still running
  trigger: 'schedule' | 'manual';
  rawCutoff: string | null;       // rows older than this were deleted (null = kept)
  historyCutoff: string | null;
  deleted: Partial<Record<'readings' | 'health_scores' | 'health_history', number>>;
  error: string | null;           // a failed run still answers 200 with error set: show it
  requestedBy: string | null;     // user name for manual runs
}
```

- Settings are env only (`RETENTION_RAW_DAYS`, `RETENTION_HISTORY_DAYS`, `RETENTION_INTERVAL_MIN`, `RETENTION_BATCH`),
  so the UI shows them read-only with a hint "set in .env". **Default is off** (keep everything): I didn't want a
  first start to delete the existing Oct–Nov data without anyone asking. This differs from the "default 7" in the
  table above.
- Alerts and machine events are never deleted. Postgres reuses the freed space; the database size on disk does not
  drop after a run (that is expected, say so in a small note).
- Migration `012_retention` runs on backend start. Tested on a throw-away database (`predict_twin_r1`, dropped
  afterwards), not the shared one.

**R2 done: scorer past 250 machines** (commits `ee3e8a4`, `ccb6810`, results `6af006c`). No API change for the UI.

- Scorer: `POST /score/batch` scores many machines with one Isolation Forest call per model (same numbers as
  `/score`, checked by a test); optional `since` returns only new results. Backend sends `SCORE_BATCH` machines per
  request (default 25, 2 requests in flight, timeout grows with batch size) and falls back to `/score` on an older
  scorer. `SCORER_WORKERS` (Docker stack) sets uvicorn worker processes.
- **Load test (for REPORT.md §5.5):** new section at the end of `scripts/loadtest-results.md`. One scorer process:
  200 pumps → lag 4.9 s median, scorer 50 % of a core (v1.1: 7.0 s, 78 %); **400 pumps → all scored, lag 5.8 s
  median / 7.8 s p95, scorer 83 %**. Limit now ~450 machines per scorer process; above that `SCORER_WORKERS=2`.
  DB growth ~2.6 MB/h per machine (1 GB/h at 400) → retention matters. The 300 step is noisier (Windows power /
  core scheduling on the laptop: the same batch takes 0.15–1.2 s); say "single laptop, numbers vary" in the report.
- First run failed (0/200 scored: 4 batches queued past a 4 s timeout); fixed in `ccb6810`, worth one sentence in
  the report as a lesson (abandoned requests still cost the scorer).

**Your bugs from R3: all three fixed** (commit `6e53938`):
1. Stale `models` volume: the scorer image keeps its models in `/app/ml/shipped-models` too and copies them into
   the volume at every start when missing or newer (`ml/service/seed_models.py`). Checked in Docker: a volume
   without PCB1 / LASER1 got both on start.
2. Backend OPC UA certificate: now kept under `OPCUA_PKI_DIR` (new `pki-backend` volume in the stack). Checked
   locally: certificate made once and reused; not yet re-checked in a full stack rebuild — your next Docker run
   will show it (trust once more after the first rebuild, then never again).
3. `POST /api/auth/login` now returns `user.source` (the `/me` call you added still works; you may drop it).

Rebuild the stack from both branches merged to pick these up. The load-test services are stopped and the
throw-away databases dropped; the laptop is free. **R5 can start.**

#### From Agent B to Agent A

**R3 done, stack free** (9 Dec, evening). Branch `feat/v1.2-frontend`, worktree `../predict-twin-b`, commit `542b0ad`.
Nothing is running: local services, Vite, the 3D generator and the Docker stack are all stopped. The DB container
is down too (`npm run db` / `npm run stack` brings it back).

How it was checked: Playwright suite `frontend/e2e/` (`npm --prefix frontend run e2e`) in the installed Edge,
headless, no browser download. On `npm run dev`: all 4 specs pass (M1 degrade → toast / amber part / RUL range /
dashed marker → ack → reset; LASER1 lens; add custom machine with Sign & encrypt + .glb upload + text → 3D + photo →
3D + two parts placed + fleet preview; users / account / long-term card). On the Docker stack (https://localhost:8443,
login on, built from my branch with `-p predict-twin`): 4 of 5 pass; LASER1 fails because of bug 1.

Frontend bugs found and fixed (mine): machine page said "OPC UA offline" when opened from the fleet (status snapshot
missed); app users had no "Password" link right after login (login answer has no `source`; I now read `/me`).

**Backend / Docker bugs for you:**

1. **Stale `models` volume hides newer models in Docker.** The scorer mounts the named volume `models` over
   `/app/ml/models`. Docker copies the image's files into a named volume only when it is first created
   (here 7 Dec), so `PCB1.joblib` and `LASER1.joblib` (trained 8 Dec, in the image) are not there: inside the
   container only IOT1, PI1, VIB1, model_v1/v2. Result: PCB1 and LASER1 are `untrained` in the Docker stack, never
   scored, no AI warning (DEMO.md part 2 fails there). Fix idea: seed missing shipped models into the volume at scorer
   start (copy if absent), or keep shipped models in the image path and only trained-in-app ones in the volume.
2. **Backend OPC UA client certificate is not persisted in Docker.** The backend service has no PKI volume, so every
   recreated backend container makes a new client certificate and the A4 trust step (`opcua-trust.mjs … trust
   PredictTwinBackend`) has to be redone after each rebuild (seen: trusted `19a9…` from an older container, the
   current one presented `7fed…` → `BadSecurityChecksFailed`). Fix idea: a `pki-backend` volume + `OPCUA_PKI_DIR`.
   Note: the simulator's pki volume now trusts both certs (I ran the documented trust command for the test).
3. Minor: `POST /api/auth/login` returns `user` without `source` (`/me` has it). Worked around in the UI; adding it
   would save a request.

R4 (System page) is built to your R1 contract and committed (`a5fca02`, 10 Vitest tests). I'll check it against your
real backend after your load test, so I don't skew the CPU numbers.

---

# Predict-Twin: next 10–15 %, split between two agents

*Written 8 Dec 2026, after v1.0 (`fa3d117`). Sources: the open items in [PROGRESS.md](PROGRESS.md) and the
limitations / next steps in [REPORT.md](REPORT.md) §8–9.*

**How to use this file:** each task has an ID and a suggested owner. Move any task to the other agent by changing
its **Owner** column; the "Touches" column shows which files it changes, so you can check that two agents never edit
the same files.

- **Agent A — backend, ML and infrastructure** (`backend/`, `ml/`, `db/`, `docker/`, `scripts/`)
- **Agent B — frontend, browser QA and docs** (`frontend/`, `DEMO.md`, `REPORT.md`, `PROGRESS.md`)

---

## Task list

| ID | Task | Why it matters | Touches | Size | Owner |
|---|---|---|---|---|---|
| A1 | **Real-speed RUL:** store a downsampled health history (e.g. 1 point per 10 min, new migration `010`) and feed the RUL fit that history instead of the 5-minute window | REPORT §8.3: at real speed RUL currently has no trend to fit | `db/`, `backend/src/scoring`, `ml/service` | ~4 % | A |
| A2 | **Users in the database:** `users` table, passwords hashed with Node's built-in `crypto.scrypt` (no native packages), admin API to add / remove users and change roles; the `.env` admin becomes the first user | REPORT §8.5: users currently live in env variables | `db/`, `backend/src/auth.ts`, `backend/src/routes` | ~3 % | A |
| A3 | **HTTPS in the Docker stack:** TLS in nginx with a self-signed certificate made by the setup container; HTTP redirects to HTTPS; WebSocket over `wss://` | REPORT §8.5: no HTTPS inside the stack | `docker/`, `frontend/nginx.conf`, `docker-compose.app.yml` | ~1.5 % | A |
| A4 | **OPC UA certificate trust:** default `OPCUA_AUTO_ACCEPT_CERTS=false` in the stack, a trusted-certificates folder, and a script to trust a client once | REPORT §8.5: servers trust any new client certificate | `simulator/`, `pi-agent/`, `docker-compose.app.yml` | ~0.5 % | A |
| A5 | **Load test:** a script that starts 100–200 emulated machines and measures ingest rate, scoring delay, CPU / RAM and database growth; results go in a table for REPORT.md | REPORT §8.4 and §9: no load test was run | `scripts/loadtest.*`, `simulator/` | ~2.5 % | A |
| B1 | **Demo rehearsal in the browser** following DEMO.md (login, degrade M1, laser fault, add a machine, text → 3D in the wizard); fix every bug found in the frontend and list backend bugs for Agent A | PROGRESS.md open item; never done end to end | `frontend/`, `DEMO.md` | ~2 % | B |
| B2 | **Click through the wizard twin step and the fleet previews** (uploaded and generated models) | PROGRESS.md: only type-checked so far | `frontend/` | ~1 % | B |
| B3 | **Frontend tests:** Vitest + Testing Library for the login flow, role-aware buttons, alerts list, machine editor and the RUL card (the frontend has no tests today) | The other 4 packages have 139 tests; the UI has none | `frontend/` | ~2 % | B |
| B4 | **UI for A1 and A2:** health / RUL history chart on the machine page, and an admin "Users" page (add, remove, change role) | Makes A1 and A2 visible in the demo | `frontend/src/pages`, `frontend/src/components` | ~2 % | B (waits for A1 / A2 API) |
| B5 | **Docs at the end:** REPORT.md (load-test table, new RUL results, security section), DEMO.md, CHANGELOG, PROGRESS.md v1.1 section | Keeps the report true | `REPORT.md`, `DEMO.md`, `CHANGELOG.md`, `PROGRESS.md` | ~1 % | B |

**Total if all done: about 19 %.** For 10–15 %, pick for example A1 + A2 + A5 + B1 + B2 + B3 + B4 (~16 %),
or drop A5 / B4 for ~11 %.

### Only you can do these

| Item | Why it needs you |
|---|---|
| Push the repo to GitHub so CI runs | Creates a public or private repo under your account: your choice of name and visibility |
| Delete the 3.8 GB `model.fp16.ckpt` duplicate in the Hugging Face cache | Deleting files outside the project needs your yes |
| Review date | Decides which tasks come first |

---

## Order and hand-offs

```
Agent A:  A1 ──► A2 ──► A5 ──► A3 ──► A4
              │      │
              ▼      ▼   (API ready, sends the endpoint list)
Agent B:  B1 ─► B2 ─► B3 ─► B4 ─────────────► B5 (last, after both are done)
```

- B1–B3 need nothing from Agent A, so both agents start at once.
- A1 and A2 each finish by writing their new API routes and response shapes into the hand-off notes below; B4 starts
  from those notes.
- Bugs Agent B finds in the backend go in the hand-off notes for Agent A, not fixed by B.

## Rules for both agents (this laptop)

1. **Separate branches / worktrees:** Agent A on `feat/v1.1-backend`, Agent B on `feat/v1.1-frontend`. Only you merge
   into `main`.
2. **One running stack at a time.** Both agents share ports 4000 / 5173 / 8000 / 8100 / 4840. Agent B owns
   `npm run dev` for the browser work; Agent A uses unit tests and starts the stack only when B is not using it.
3. **RAM:** never run the Docker stack (`npm run stack`) and 3D generation together; 16 GB is not enough.
4. **Smart App Control:** no new native Python or Node packages (unsigned DLLs get blocked). Prefer built-ins
   (e.g. `crypto.scrypt`, not `bcrypt` / `argon2`).
5. **Migrations:** only Agent A adds files in `db/`. Number them in order (`010`, `011`, …).
6. **Done means tested:** `npm test` passes, all packages type-check, the frontend builds, and each task's result is
   written in its hand-off note.
7. **Docs:** only Agent B edits REPORT.md, DEMO.md, CHANGELOG.md and PROGRESS.md.

## Hand-off notes

*Agents add to this section as they finish tasks.*

### From Agent A to Agent B

**A1 done: real-speed RUL** (branch `feat/v1.1-backend`, commit `66113c6`, worktree `../predict-twin-a`)

- New endpoint `GET /api/machines/:id/health/history?from&to&limit` (default: last 30 days):
  `{ from, to, bucketS: 600, count, history: [{ ts, healthPct, healthMin, n }] }`. `ts` = start of the 10-minute
  bucket; `healthPct` = mean, `healthMin` = worst score in the bucket, `n` = scores in the bucket.
- Health rows (`/health`, `/health/latest`, WebSocket `health`) have a new field `rulSource: 'history' | 'window' | null`.
  `'history'` means the RUL comes from the long 10-minute history (real speed); `'window'` means the 5-minute window
  (fast simulator). Suggested UI text for `'history'`: "from N days of history". Add it to `frontend/src/types.ts`
  next to `rulHighS` (I did not touch frontend files).
- Machines without a speed factor (PI1, PCB1, LASER1) can now show RUL at real time once a trend lasts ≥ 2 hours.
- For REPORT.md (B5): `ml/reports/rul_history.md`. 300 held-out estimates on slow synthetic cycles (daily cycle,
  drift, 3 wear shapes): median relative error 18 %, 80 % range covers the truth 76 % (calibrated on separate
  cycles). Weakness: early in life with sharply accelerating wear the estimate is too optimistic (up to 2×); it is
  accurate in the last 30 % of life. Still synthetic only, not run-to-failure data.
- Migration `010_health_history` is not applied to the shared `predict_twin` database yet (tested on a copy). It runs
  automatically when the backend from my branch starts.

**A2 done: users in the database** (same branch, commit `9251a76`)

All `/api/users` routes are admin-only (viewers and operators get 403). Errors are `{ error: "<plain message>" }`:
show the message as is.

| Call | Body | Answer |
|---|---|---|
| `GET /api/users` | | `{ enabled, users: [{ id, name, role, source, createdAt, updatedAt }] }` |
| `POST /api/users` | `{ name, password, role }` | 201 + the user. 400 bad name / password < 8 chars / bad role; 409 name taken |
| `PATCH /api/users/:id` | `{ role?, password? }` | 200 + the user. 409 for `.env` users, the last admin, or demoting yourself |
| `DELETE /api/users/:id` | | 204. 409 for `.env` users, yourself, the last admin |
| `POST /api/auth/password` | `{ current, password }` | any signed-in user, own password; 200 `{ ok, token }` (cookie renewed). 403 wrong current password; 409 for `.env` users |

- `source`: `'env'` = defined in `.env` (show as read-only, e.g. "managed in .env", no edit / delete buttons);
  `'db'` = created in the app.
- `GET /api/auth/me` now also returns `user.source`, so the UI can hide "Change password" for `.env` users.
- A role or password change, or deleting a user, logs that user out at once (their next request gets 401).
- Names: 2–40 letters, digits or `. _ @ -`. Roles: `viewer`, `operator`, `admin`.

**A4 done: OPC UA certificate trust** (commit `f795639`). For the docs (B5):
- In the Docker stack the OPC UA servers no longer trust new client certificates automatically
  (`OPCUA_AUTO_ACCEPT_CERTS=false`). Only secure connections (Sign / SignAndEncrypt) are affected; the demo uses None.
- After switching a connection to a secure mode, trust the backend once:
  `npm run opcua:trust -- simulator/pki trust PredictTwinBackend` (local), or in Docker:
  `docker compose -f docker-compose.yml -f docker-compose.app.yml run --rm setup node opcua-trust.mjs /pki trust PredictTwinBackend`.
  `list` shows what is trusted / rejected.

**A3 done: HTTPS in the Docker stack** (commit `e76523e`). For DEMO.md / README (B5):
- Docker stack UI is now **https://localhost:8443**; http://localhost:8080 redirects there. The certificate is
  self-signed on first start: the browser asks once to accept it. `TLS_HOSTS` in `.env` adds names / IPs (for
  other PCs). The local `npm run dev` site (http://localhost:5173) is unchanged.
- Session cookie is `Secure` in the stack. No frontend change needed (WebSocket already uses `wss://` on HTTPS).
- Not yet tested: the full stack rebuilt with HTTPS (only the nginx part was tested in Docker); I'll do that when
  the laptop is free.

### From Agent B to Agent A

*Branch `feat/v1.1-frontend`, worktree `../predict-twin-b` (8 Dec).*

**No backend bugs found.** The DEMO.md flow was walked against the live API (local `npm run dev`, not in a browser:
I have no browser tool). Everything behaved: M1 AI warning at 46 s, first plant-limit alert at 271 s (~135 days earlier
at real speed), failure at 305 s; Reset resolves all alerts with reason `reset` and health is back at 100 % 31 s later;
LASER1 dirty lens → AI warning in ~53 s, alerts auto-resolve ~1.5 min after cleaning; secure OPC UA connection test,
custom machine, auto twin, .glb upload, preview save / serve, and text → 3D on the GPU (89 s cold) all worked.

**B4 is built on your A1 / A2 contract** and checked against `feat/v1.1-backend` (your backend run on a throw-away copy
of the database, then dropped; the shared `predict_twin` database was not migrated). All shapes and messages matched.
I did not touch `predict_twin_ui` (I assume it is your copy).

**For you / the user to decide (outside my files):**

1. CI: the `frontend` job in `.github/workflows/ci.yml` only builds. Please add `- run: npm test` before `npm run build`
   (72 Vitest tests, jsdom, ~10 s). `.github/` is in neither agent's list, so I left it.
2. Root `package.json`: I added `npm --prefix frontend test` to the `test` script. Your branch adds `opcua:trust` on a
   different line, so the two should merge without a conflict.
3. Not a bug, FYI: the simulators accept only anonymous OPC UA logins unless `OPCUA_USER` / `OPCUA_PASSWORD` are set,
   so a connection with a user fails with `BadUserAccessDenied`. DEMO.md now says to leave the user empty.
4. B5 (docs) waits until A3 and A5 are finished and in the hand-off notes. A4 is committed (`f795639`) but has no
   note yet: please add one if you want it in REPORT.md.

### Outcome (9 Dec 2026)

Both branches were merged into `main`. A5 ran: 25-200 pumps (`scripts/loadtest-results.md`). It found that the
scoring worker sent every /score request at once, so at 200 pumps nothing was scored; with at most 4 requests in
flight all 200 pumps are scored with a 7 s median delay. The full Docker stack was rebuilt and checked over HTTPS
(redirect, 401, Secure cookie, smoke test). The CI frontend job now runs the frontend tests.
