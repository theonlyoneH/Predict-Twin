# Predict-Twin: Progress Report

## ▶ Current status: 10 Dec 2026 (v1.2, merged on `main`)

v1.2 was split between two agents again (task list and hand-off notes: [AGENT_TASKS.md](AGENT_TASKS.md)) and merged
on 10 Dec 2026. Results are in [REPORT.md](REPORT.md) §5.5, §7 and §8.

| Task | What was done | Tested |
|---|---|---|
| R1 Data retention | migration 012, batched per-machine deletes of old readings / health scores / 10-minute history under a DB lock, run log; admin API `/api/system/storage`, `/api/system/retention/run`; **off by default** | ✅ unit tests; throw-away DB with 20 days of data; live API (viewer 403, admin run) |
| R2 Scorer past 250 machines | `POST /score/batch` (one model call per batch, identical numbers), `since`, `SCORE_BATCH`, `SCORER_WORKERS`; batch timeout grows with size | ✅ unit + pytest; load test: **400 pumps scored, 5.8 s median delay** on one scorer process |
| R3 Browser click-through | Playwright suite `frontend/e2e/` in the installed Edge, the whole demo incl. every twin option; 2 UI bugs fixed | ✅ 4/4 specs on `npm run dev`; Docker stack 4/5 before the models fix |
| R4 System page | admin page: storage per table, retention settings, last run, "Run cleanup now" | ✅ 10 Vitest tests, built to the R1 contract |
| Docker / API fixes | shipped models seeded into an old `models` volume; backend OPC UA certificate in a volume; `source` in the login answer | ✅ pytest + auth tests; rebuilt Docker stack (10 Dec): PCB1 / LASER1 model ready, backend certificate unchanged after recreating the container |
| R5 Docs | CHANGELOG, REPORT, README, this file | ✅ |

Tests: **261 unit tests** (simulator 10, backend 122, Pi agent 4, frontend 84, Python 41) + the Playwright browser
suite, all type checks and the frontend build pass on `main`.

### Next tasks

- [ ] Run the browser suite once against the rebuilt Docker stack (`E2E_BASE_URL=https://localhost:8443`), now that
      PCB1 / LASER1 are scored there
- [ ] Decide on the unused 3.8 GB `model.fp16.ckpt` in the Hugging Face cache
- [ ] Choose retention for a long-running install (e.g. `RETENTION_RAW_DAYS=7`, `RETENTION_HISTORY_DAYS=730`)
- [ ] Needs hardware or accounts (REPORT.md §8-9): real run-to-failure data, a real PLC, single sign-on, a real TLS
      certificate

**Browser click-through** (automated: `npm --prefix frontend run e2e`, see `frontend/e2e/playwright.config.ts`):
login → fleet → M1 Settings → Demo speed → Start degrading (toast, amber windings, RUL
range, dashed plant-limit marker) → Alerts → acknowledge → Reset; LASER1 → Get the lens dirty → Clean lens; Add
machine → Custom → Sign & encrypt → Test connection → sensors → Create → twin step: auto twin, Upload `.glb`, Generate
with AI (text and photo), Place two parts → Finish; fleet card shows the saved preview; Users page; long-term health
card; Docker stack at https://localhost:8443.

---

## v1.1 status: 9 Dec 2026

Built by two agents in parallel, merged on 8-9 Dec 2026. Results are in [REPORT.md](REPORT.md) §5.2, §5.5, §7 and §8.

| Task | What was done | Tested |
|---|---|---|
| A1 Real-speed RUL | 10-minute health history (migration 010), RUL fitted on it at real speed; `GET /api/machines/:id/health/history`; `rulSource` on every health row | ✅ pytest + vitest; evaluation: median error 18 %, 80 % range covers truth 76 % (synthetic) |
| A2 Users in the database | users table (migration 011, scrypt hashes), admin API `/api/users`, own password change, sessions end on role / password change | ✅ 25 auth tests; live incl. restart |
| A3 HTTPS | nginx on 8443 with a self-signed certificate made on first start, HTTP redirects, Secure cookie | ✅ full Docker stack: redirect, HTTPS, 401, Secure cookie, smoke test |
| A4 OPC UA certificate trust | servers in the stack trust clients only after `npm run opcua:trust`; PKI folders are volumes | ✅ end-to-end test with a real server and client |
| A5 Load test | `scripts/loadtest.ts`, 25-200 pumps; found and fixed a scoring overload (all requests at once) | ✅ 200 pumps: 0 → 200 scored, median delay 7 s |
| B1 / B2 Demo rehearsal, wizard twin step | whole DEMO.md flow driven through the API; 1 frontend bug fixed; DEMO.md corrected | ⚠ API level only, not clicked through in a browser |
| B3 Frontend tests | Vitest + Testing Library, 72 tests, in `npm test` and CI | ✅ |
| B4 UI for A1 / A2 | long-term health card, "from N days of history", Users page, Account page | ✅ unit tests + checked against the real backend |
| B5 Docs | CHANGELOG, DEMO.md, REPORT.md, this file | ✅ |
| README redesign | animated SVGs in `docs/`, badges, 9 Mermaid diagrams, v1.1 security / limitations | ✅ all diagrams parsed with Mermaid 11 |

---

## v1.0 status: 8 Dec 2026

**Where we are:** all planned phases are built, tested and committed on `main`: Phase 1 (pipeline + model),
Phase 2 / 2B (live scoring, alerts, multi-machine, configurable machines, Raspberry Pi, new UI), v0.8 (3D twins and
twin generation) and **v1.0 / Phase 3** (security, Docker, CI, RUL, notifications). Method, results and limitations
are written up in [REPORT.md](REPORT.md); the review walkthrough is [DEMO.md](DEMO.md).

### How to run it

| | Command | Open |
|---|---|---|
| Local (development / demo) | `npm run db`, then `npm run dev` (7 services incl. the GPU 3D generator), once: `npm run setup` | http://localhost:5173 |
| Whole stack in Docker | `npm run stack` (needs `AUTH_ADMIN_PASSWORD` in `.env`) | https://localhost:8443 (http://localhost:8080 redirects) |

Switching from Docker back to local: run `npm run setup` once (points the demo connections back to localhost).
Don't generate 3D models while the Docker stack runs: the laptop runs out of RAM (`npm run stack:down` first).

### Done in v1.0 (7-8 Dec 2026)

| Area | What was built | Tested |
|---|---|---|
| Login and roles | viewer / operator / admin, signed HttpOnly cookie or Bearer token, every API route + WebSocket checked, lockout after failed logins; login page, role-aware buttons | ✅ 19 unit tests; through nginx: 401 without session, WebSocket 401 → 101 after login |
| OPC UA security | Sign / SignAndEncrypt + user login per connection; simulators can refuse unencrypted / anonymous sessions; passwords hidden in the API | ✅ live: None, anonymous and wrong password refused; encrypted + correct user accepted |
| Notifications | email (SMTP) and SMS (Twilio) next to the webhook, minimum severity per channel, cooldown | ✅ against local fake SMTP / HTTP servers (no real accounts) |
| Remaining useful life | trend fit since degradation started, 80 % range; stored in the DB (migration 009) and shown on the machine page | ✅ evaluation: MAE 6.9 days, range covers truth 74 %; stored live during the smoke test |
| Docker | Dockerfiles for every service, nginx, `npm run stack`, setup container | ✅ smoke test passed against the stack with login on (AI 129 days before the first plant alarm) |
| CI | GitHub Actions: typecheck + tests, frontend build, pytest, Docker stack + smoke test | ⚠ written, never run (repo has no GitHub remote yet) |
| Text → 3D | description → SD-Turbo picture → Hunyuan3D shape on the RTX 5050, free | ✅ pump from one sentence in 86 s |
| Twin extras | twin step at the end of the add-machine wizard, light fleet previews of big models, `npm run dev` starts the generator | ✅ typecheck + build; wizard and previews not yet clicked through in the browser |
| Docs | REPORT.md (final report), DEMO.md rewritten, README / CHANGELOG for v1.0 | ✅ |
| Fix | Smart App Control now blocks pymeshlab's `filter_meshing.dll`: mesh simplification falls back to NumPy | ✅ |
| Models | PCB1 and LASER1 trained (8 Dec), all four machines scored | ✅ held-out healthy data: no sample below 80 % |

Tests: 139 unit tests (109 TypeScript + 30 Python) pass, all packages type-check, the frontend builds.

Skipped on purpose: **ONNX scoring in Node** (the scoring is more than the forest; it stays in the tested FastAPI service; see REPORT.md §8).

### Next tasks (optional polish)

- [ ] Rehearse the demo once end to end in the browser following DEMO.md (login, degrade M1, laser fault, add a machine + text → 3D in the wizard)
- [ ] Click through the new wizard twin step and check a fleet card shows the saved preview of an uploaded / generated model
- [ ] Push the repo to GitHub so CI runs once (`gh repo create`, then check the Actions tab)
- [ ] Decide whether to delete the unused 3.8 GB `model.fp16.ckpt` duplicate in the Hugging Face cache (safe; the app does not use it)
- [ ] Optional: real-speed RUL (feed the RUL fit a longer, downsampled health history), HTTPS proxy in front of nginx, users in a database

### Decisions needed

- Review date, and which of the optional items above matter for it.
- Delete the 3.8 GB duplicate model file?

> Licences: Hunyuan3D-2 (Tencent Hunyuan 3D 2.0 Community License, not valid in the EU, UK and South Korea) and
> SD-Turbo (Stability AI licence terms) are fine for this project; check both before any commercial use.

---

*Everything below is the earlier snapshot from 26 Nov 2026 (Phase 1, about 30 %), kept for history.*

*Status as of 26 Nov 2026. The last code changes were made on 10 Oct 2026.*

This document covers everything built so far in detail: what each part does, how it works, what
results it produced, and what is still missing. Use it to plan the remaining work.

---

## 1. The project in one paragraph

Predict-Twin is a **predictive-maintenance digital twin**. A simulated industrial machine (a motor
plus pump, called **M1**) slowly wears out. It publishes four sensor readings over **OPC UA**, the
industrial communication standard. A **Node.js backend** subscribes to those readings, stores them
in **PostgreSQL**, and streams them live to a **React dashboard**. An **Isolation Forest** machine
learning model, trained only on healthy data, turns the readings into a **health %** and a
**failure risk %**. The goal is to warn about failure **much earlier** than the fixed alarm limits
plants normally use.

```
┌──────────────┐  OPC UA   ┌──────────────────┐  bulk insert  ┌────────────┐
│  Simulator   │──────────▶│     Backend      │──────────────▶│ PostgreSQL │
│ (OPC UA srv) │◀──────────│ (OPC UA client)  │               └─────┬──────┘
└──────────────┘  writes / │ REST + WebSocket │                     │ export
                  Reset()  └────────┬─────────┘                     ▼
                                    │ WS /ws              ┌───────────────────┐
                                    ▼                     │ ML (Python)       │
                           ┌──────────────────┐           │ train.ipynb       │
                           │ React dashboard  │           │ model_v1.joblib   │
                           └──────────────────┘           │ FastAPI /score ⚠  │
                                                          └───────────────────┘
                                         ⚠ = built and tested, not yet connected to the live pipeline
```

**Overall milestone: about 30 % complete.** The full data pipeline and the ML model work. The
parts that link them (live scoring, health on the dashboard, alerts) are not built yet.

---

## 2. Completed work, component by component

### 2.1 Machine simulator: `simulator/` ✅

**Tech:** TypeScript, `node-opcua`, run with `tsx`.
**Files:** [simulator/src/degradation.ts](simulator/src/degradation.ts), [simulator/src/server.ts](simulator/src/server.ts)

#### The degradation model (`degradation.ts`)

All four sensors come from **one hidden wear variable `w`**, where 0 means a new part and 1 means
failed. Because one cause drives every sensor, the sensors drift **together**. That shared drift
is the pattern a multivariate model like Isolation Forest can learn to detect.

| Sensor | Formula | Noise (σ) | Healthy value | At failure |
|---|---|---|---|---|
| Temperature (°C) | `55 + 25·w^1.5` | 0.8 | 55 | 80 |
| Vibration (mm/s RMS) | `1.8 + 6·w²` | 0.15 | 1.8 | 7.8 |
| Current (A) | `12 + 3.5·w` | 0.2 | 12 | 15.5 |
| Speed (rpm) | `1480 − 40·w` | 3 | 1480 | 1440 |

- The curves have different shapes. Current changes linearly, temperature as `w^1.5`, and
  vibration as `w²`. So each sensor crosses its alarm limit at a different point, just like
  real equipment.
- **Failed mode adds erratic noise** on top of the worn values. A failed machine is not just
  "very worn": its readings also become unstable.
- **Three modes:**
  - `normal`: wear stays frozen; only noise changes.
  - `degrading`: wear grows each tick. When it reaches 1, the mode switches to `failed` automatically.
  - `failed`: wear is fixed at 1.
- **Time compression:** at real speed (`speedFactor = 1`) the machine takes about **6 months**
  to fail. The default demo speed (`51840`) plays that 6 months out in **about 5 minutes**.
- Gaussian noise is generated with the Box-Muller method. A random generator can be passed in,
  so runs can be made reproducible.

#### The OPC UA server (`server.ts`)

- Endpoint: `opc.tcp://localhost:4840/UA/PredictTwin`
- Address space under object `M1`:

| Node | Type | Access | Purpose |
|---|---|---|---|
| `M1.Temperature`, `M1.Vibration`, `M1.Current`, `M1.RPM` | `AnalogDataItem` (Double) | Read | Sensors, with engineering units and ranges |
| `M1.Mode` | String | Read/Write | `normal` / `degrading` / `failed`; rejects invalid values with `BadOutOfRange` |
| `M1.SpeedFactor` | Double | Read/Write | Wear speed multiplier; rejects values ≤ 0 |
| `M1.Reset()` | Method | Call | "Replace the part": wear goes to 0 and mode to normal |
| `M1.Sim.Wear` | Double | Read | **Ground truth only**, kept in a separate `Sim` folder so it is clearly not a sensor |

- All four sensors are updated once per tick with the **same source timestamp**, so a client
  can merge them into one row per second.
- Logs a summary line every 10 ticks and shuts down cleanly on Ctrl+C.
- Configured with the environment variables `OPCUA_PORT`, `TICK_MS` and `SPEED_FACTOR`.
- It is a real OPC UA server, so standard tools such as **UaExpert** can browse it.

---

### 2.2 Database: `db/schema.sql` + `docker-compose.yml` ✅

**Tech:** PostgreSQL 16 (Alpine) running in Docker.

- `docker compose up -d` starts Postgres. The schema and machine `M1` are created automatically
  on the first start, and a healthcheck is included.
- The port can be changed with `PG_PORT` if 5432 is already in use.

| Table | Contents | Status |
|---|---|---|
| `machines` | id, name (unique), location, created_at | ✅ used; M1 seeded |
| `sensor_readings` | machine_id, ts, temperature, vibration, current, rpm, **quality**, **sim_mode**, **sim_wear** | ✅ filled live |
| `health_scores` | machine_id, ts, anomaly_score, health_pct, failure_risk, model_version | ⏳ **table exists but nothing writes to it yet** |

- Both time-series tables have an index on `(machine_id, ts DESC)` so "latest" and time-range
  queries are fast.
- `quality` records the OPC UA status: 0 = good, 1 = uncertain (includes forward-filled values),
  2 = bad.
- `sim_mode` and `sim_wear` are stored **only to label data for ML**. A real machine would not
  provide them, and the model never uses them as inputs.
- A comment in the compose file notes that the image can be swapped for TimescaleDB later.

---

### 2.3 Backend: `backend/` ✅

**Tech:** Node.js, TypeScript, Express, `node-opcua` (client), Sequelize + `pg`, `ws`.

#### OPC UA client ([backend/src/opcClient.ts](backend/src/opcClient.ts))

- Subscribes to the 4 sensors (1 s sampling), plus `Mode` and `SpeedFactor` (500 ms) and
  `Sim.Wear` (optional, so the client also works against a real machine).
- **Merging:** OPC UA sends each sensor as a separate update. The client groups updates by the
  **second of their source timestamp** and outputs one row once all four values have arrived.
- **Missing values:** if a row is still incomplete after **2.5 s**, the missing sensor is filled
  with its last known value and the row is marked `quality = 1` (uncertain).
- **Status severity:** OPC UA status codes are reduced to 0/1/2 using their top two bits.
- **Reconnects forever** (`maxRetry: -1`, backoff from 1 s up to 10 s). node-opcua restores the
  session and subscription on its own. Connection status changes are pushed to the UI.
- **Control writes:** `setMode()`, `setSpeedFactor()` and `reset()` (an OPC UA method call).
  If the simulator is offline they throw `OpcUnavailableError`, which the API returns as HTTP 503.

#### Ingestion ([backend/src/ingest.ts](backend/src/ingest.ts))

- Readings are buffered and written with **one bulk INSERT every 1.5 s**, not one INSERT per value.
- If the database is down, the batch goes back into the buffer and is retried. The buffer holds
  at most **20,000 rows (about 5.5 h)**; beyond that the oldest rows are dropped with a warning.
- The buffer is flushed on shutdown.

#### REST API ([backend/src/routes/machines.ts](backend/src/routes/machines.ts))

| Method | Path | What it does |
|---|---|---|
| GET | `/api/status` | OPC connection, mode, speed, number of WebSocket clients |
| GET | `/api/machines` | All machines plus live OPC status |
| GET | `/api/machines/:id/readings?from&to&limit` | Time range (default: last 10 min), oldest first, limit up to 50,000 |
| GET | `/api/machines/:id/latest` | Newest reading |
| POST | `/api/machines/:id/mode` | Set `normal` / `degrading` / `failed` |
| POST | `/api/machines/:id/speed` | Set wear speed |
| POST | `/api/machines/:id/reset` | Call `M1.Reset()` |

- Validates input: machine id, mode values, speed > 0, and `from` before `to`.
- Errors come back as clean JSON: 400 for bad input, 404 if the machine is missing, 409 if no OPC
  connection is configured, 503 if the simulator is offline.

#### WebSocket ([backend/src/ws.ts](backend/src/ws.ts))

- Endpoint `/ws`. Every merged reading is broadcast as `{type:"reading"}` and every status change
  as `{type:"status"}`.
- A new client receives the current status immediately.
- A ping every 30 s removes dead connections.

#### Startup ([backend/src/index.ts](backend/src/index.ts))

- The API starts **without waiting** for the simulator, and the OPC connection keeps retrying in
  the background.
- Sequelize `sync()` also creates the tables if `schema.sql` did not run.
- Shuts down cleanly: flushes the buffer, closes OPC, WebSocket, HTTP and the database.

---

### 2.4 Frontend dashboard: `frontend/` ✅

**Tech:** React 18, Vite, TypeScript, Recharts.

- **Header badges:** `● Live` / `OPC UA server offline` / `Backend offline`, plus a mode badge
  (Normal ✓ / Degrading ▲ / Failed ✕).
- **4 stat cards** with the latest value of each sensor, a colour swatch, and the alarm limit.
  A card shows "✕ beyond" when its limit is crossed.
- **4 live line charts** covering the last 300 s, each with a red **reference line at the plant
  alarm limit**:
  - Temperature > 75 °C · Vibration > 7.1 mm/s (ISO 10816) · Current > 15 A · Speed < 1445 rpm
- **Control panel:** Start degrading / Pause wear / Force failure / **Reset (replace part)**, plus
  a speed dropdown (Real time ≈ 6 months, Demo ≈ 5 min, Fast ≈ 1 min).
- **Hidden-wear meter** showing the simulator's ground truth, labelled "the model never sees it"
  so it is clear this is for demonstration only.
- **`useWebSocket` hook:** when the socket opens, it **backfills** the last 300 s over REST, then
  adds the live WebSocket readings. Readings are de-duplicated by timestamp, and reconnects use
  exponential backoff (up to 10 s).
- Colour variables support light and dark themes. The footer shows quality warnings and says
  "Health score & failure risk arrive in phase 2."

---

### 2.5 Machine learning: `ml/` ✅ (offline), ⚠ (live)

**Tech:** Python 3.11, scikit-learn, pandas, FastAPI, Jupyter. Versions in `requirements.txt` are
pinned because Windows Smart App Control blocked newer wheels.

#### Shared library: `ml/predict_twin_ml/`

| File | Purpose |
|---|---|
| [synthetic.py](ml/predict_twin_ml/synthetic.py) | **Python copy of the simulator** with identical formulas, so training does not have to wait hours for live data |
| [dataset.py](ml/predict_twin_ml/dataset.py) | Splits raw data into **healthy training rows** and **degradation cycles**. Each cycle keeps 5 min of healthy lead-in, which is excluded from training |
| [scoring.py](ml/predict_twin_ml/scoring.py) | The model pipeline, the score → health % mapping, failure risk, and save/load. **Used by both the notebook and the API**, so they always calculate health the same way |

**The model:** `StandardScaler` → `IsolationForest(200 trees, contamination="auto")`, trained on
the 4 raw sensors from **healthy data only** (no failure labels needed).

**How health is calculated:**
```
s       = −score_samples(x)              higher = more anomalous
s       = rolling median over 30 s       per-second scores are noisy
health  = 100 · clip((s_p99_anom − s) / (s_p99_anom − s_p50_normal), 0, 1)
            median healthy score → 100 %
            99th percentile score on failed data → 0 %
risk    = clip(EWMA(100 − health) + max(0, −slope of health in %/min over 2 min), 0, 100)
            the slope term raises risk while health is still falling, before it bottoms out
```

#### Dataset export: [ml/generate_dataset.py](ml/generate_dataset.py)

- `--source db` reads from Postgres, keeping only rows with good quality.
- `--source synthetic` produces the same files from the Python copy of the simulator
  (default: 1.5 h healthy data + 3 cycles, seed 7).
- Writes `data/normal.csv` (training) and `data/cycles.csv` (cycles 1..N-1 for calibration,
  cycle N for testing).
- Warns if there are fewer than 3,000 healthy rows or fewer than 2 cycles that reached failure.

#### Training notebook: [ml/train.ipynb](ml/train.ipynb) (executed, outputs saved)

Run on the **synthetic dataset**: 5,400 healthy rows, 3 cycles, 1,380 calibration rows, 690 test rows.

| Section | What it shows |
|---|---|
| 1 | All 4 sensors drifting together during the test run |
| 2 | Training on healthy data → calibration `s_p50_normal = 0.442`, `s_p99_anom = 0.734` |
| 3 | The score → health % mapping |
| 4 | Health and risk over the held-out run, **compared against 13 alarm rules** |
| 5 | **Main chart:** health % against the plant alarm limits → `models/health_vs_thresholds.png` |
| 6 | **Limitation found:** the IF score saturates (explained below) |
| 7 | False alarms on healthy data |
| 8 | Saves `models/model_v1.joblib` |

**Main results (synthetic data, seed 7):**

| Alarm rule | Fires at wear | Warning before failure (real time) | False alarms |
|---|---|---|---|
| **IF health < 80 %** | **0.15** | **≈ 154 days** | **0** |
| Best per-sensor 3σ (raw signal) | 0.28 | ≈ 129 days | 0 |
| Best fixed limit (current > 15 A) | 0.78 | ≈ 40 days | 0 |
| ISO vibration > 7.1 mm/s | 0.92 | ≈ 14 days | 0 |

- **False alarms:** across 5,400 training rows the lowest health was 84.4 % and none fell below
  80 %. On 300 unseen healthy rows the lowest was 95.6 %, again with none below 80 %.
- On the test run, health was **93.7 % at wear 0.11, 66.9 % at 0.16, and 43.4 % at 0.19**.

#### External validation: [ml/validate_ai4i.ipynb](ml/validate_ai4i.ipynb) (executed)

The same method applied to the **public AI4I 2020 dataset (UCI)**: 10,000 rows and 339 failures.
The model is trained on 6,762 healthy rows and tested on 3,238 rows.

| Detector | ROC-AUC | PR-AUC |
|---|---|---|
| **IF, all 5 sensors** | **0.851** | 0.407 |
| Single sensor: torque | 0.820 | **0.527** |
| IF, Predict-Twin-like sensors (temp, rpm, torque) | 0.785 | 0.380 |
| Chance | 0.5 | 0.105 |

- No failure labels were used in training.
- With the alarm threshold set for about 5 % false alarms, the model catches **power failures
  (PWF) at about 83 %** but **misses most heat-dissipation failures (HDF, about 11-13 %)**.

#### Scoring service: [ml/service/app.py](ml/service/app.py) ⚠ built and tested, **not connected**

- FastAPI app. `GET /health` returns the model version and calibration. `POST /score` accepts
  1 to 20,000 consecutive readings and returns anomaly score, smoothed score, health % and risk %
  for each one.
- Uses the same `scoring.py` as the notebook. The model path can be changed with `MODEL_PATH`.
- **Nothing calls it yet.** The backend does not send readings to it, and its results are not
  stored anywhere.

---

### 2.6 Documentation and demo prep ✅

- [README.md](README.md): architecture, quick start, node table, API reference, ML workflow,
  results, caveats, roadmap and troubleshooting.
- [DEMO.md](DEMO.md): an **8-minute timed review script** covering what to show and say at each
  step, with prepared answers to likely questions (Why Isolation Forest? Why not thresholds? How
  is health defined? Why FastAPI instead of ONNX?).

---

## 3. Known limitations and caveats

These are honest weaknesses to be aware of. Several are already documented in the notebook.

1. **The model was trained on synthetic data, not data collected from the live pipeline.**
   `normal.csv` and `cycles.csv` came from `--source synthetic`. The README says to re-run on
   real DB data before the review.
2. **The IF score saturates at about 25 % wear.** After that point, health is near 0 % even though
   the machine still has a long way to go. So v1 is an **early-warning signal, not a
   remaining-life gauge**. A Mahalanobis-distance index tracks wear much better (|corr| **0.97**
   vs 0.71 for IF) and is the candidate for phase 2.
3. **Smoothed per-sensor 3σ rules are roughly as early as IF on this simulator.** For example,
   current 3σ (smoothed) fires at t=34 s, while IF < 80 % fires at t=43 s. This happens because
   every simulated sensor drifts in one direction only. The notebook states this openly.
4. **On AI4I, torque alone has a better PR-AUC than IF**, and heat-dissipation failures are mostly missed.
5. **Only one machine.** M1 is hardcoded in the backend config and the frontend (`MACHINE_ID = 1`).
6. **No security.** The control endpoints have no authentication, OPC UA runs with
   `SecurityMode.None`, and CORS is open. This is fine for a demo but not for production.
7. **No automated tests** in any component, and **the project is not a git repository**.
8. `sim_mode` and `sim_wear` on each row come from the latest status at the moment the row is
   output, so they can lag the sensors by a fraction of a second. This only affects labelling,
   not the model.

---

## 4. Not yet done (the remaining ~70 %)

Taken from the README roadmap, plus gaps found while reviewing the code:

| # | Item | Notes / suggested approach |
|---|---|---|
| 1 | **Live scoring loop** | Every few seconds the backend sends the last ~5 min of readings to `/score` and writes the newest result to `health_scores`. Alternative: export the model to ONNX and score in Node with `onnxruntime-node`. |
| 2 | **Health/risk API + WebSocket** | Add `GET /machines/:id/health` and a `{type:"health"}` WebSocket message |
| 3 | **Health & risk on the dashboard** | Health % gauge, risk % card, trend chart with the 80 % alert line |
| 4 | **Digital-twin visual** | SVG machine (motor, bearing, pump) with parts coloured by health |
| 5 | **Alerts** | Thresholds (e.g. health < 80 %, risk > X), an alerts table, notifications (UI toast, email or webhook), acknowledge/clear |
| 6 | **Multi-machine support** | Several simulator instances or several machines on one server, configurable machine list, machine selector in the UI |
| 7 | **Retrain on real collected data** | Run 1-2 h in normal mode plus 2-3 degradation cycles, then `--source db` and re-run the notebook |
| 8 | **Model v2: graded health** | Mahalanobis index (or a combination with IF) so health tracks wear in a straight line, plus a remaining-life estimate |
| 9 | **Evaluation** | Warning time before failure across many cycles, false alarms over long healthy runs |
| 10 | **Engineering hygiene** | `git init`, tests (degradation formulas, merging logic, scoring), optional Dockerfiles for all services |
| 11 | **Final report** | Write-up of method, results and limitations |

---

## 5. Decisions for the next phase

These are the questions to answer before choosing what to build next:

- **Scoring path:** keep the Python FastAPI service (quickest, already built), or move to
  ONNX in Node (one runtime fewer)?
- **Priority order:** live scoring + health UI first (the visible demo win), or retraining on real
  data first (needed for credible numbers)?
- **Model v2:** switch health to Mahalanobis, or keep IF for early warning and add Mahalanobis
  as a separate "degradation level" signal?
- **Scope of multi-machine and alerts:** what level does the review actually require?
- **Deadline** for the next review, to size what fits.
