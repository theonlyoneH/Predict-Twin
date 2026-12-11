# Predict-Twin: complete project overview

> **Purpose of this file.** One self-contained description of the whole Predict-Twin project: the problem, the
> architecture, every component, the AI method, the digital twins, the results, security, testing, how to run it and
> its limitations. It is written to be handed to an AI assistant or a reader who has never seen the code, so they can
> produce a report, presentation or documentation from it. All numbers come from the project's own measurements
> (REPORT.md, ml/reports/eval_v2.md, scripts/loadtest-results.md). Status: December 2026, release v1.2 plus the
> ultrasonic level sensor (LEVEL1) added on 11 Dec 2026.

---

## 1. Summary

**Predict-Twin is a predictive-maintenance system with live 3D digital twins.** It:

1. reads industrial machines and sensors over the protocols plants already use: **OPC UA**, **Modbus TCP** and the
   **ifm IoT Core** (HTTP/JSON) interface of IO-Link masters;
2. stores every reading in **PostgreSQL**;
3. scores every machine every 5 seconds with an AI model that **learns from healthy data only**: an
   **Isolation Forest** for early warning and a **Mahalanobis distance** model for a graded health %;
4. turns the scores into a **health %**, a **failure risk %**, an **AI early warning**, an explanation of **which
   sensors are responsible**, and a **remaining useful life (RUL) with an 80 % range**;
5. raises **alerts** (AI rules, plant-limit rules, device flags, system rules) and sends them to the dashboard, a
   webhook, email and SMS;
6. shows the whole fleet on a **React dashboard** where every machine has an **interactive 3D digital twin** whose
   parts change colour (green → amber → pulsing red) as the AI sees them deteriorate.

**Headline results** (motor-pump test bench, model v2):

| Result | Value |
|---|---|
| AI early warning before failure | **≈ 160 days** (163 ± 26) at real-time speed |
| Fixed plant alarm limits before failure | only **5-16 days** |
| False alarms in 26 h of healthy running | **0** |
| Correlation of health with true wear (machine never seen in training) | Spearman **ρ = 0.987** |
| Public dataset check (AI4I 2020, UCI) | ROC-AUC **0.878** |
| Remaining useful life at real speed | median error **18 %**, 80 % range covers the truth 76 % of the time |
| Machines scored live on one laptop | **400** (5.8 s median scoring delay) |
| Text → 3D twin on the laptop GPU | **86 s** (RTX 5050, free, local) |
| Automated tests | **267 unit tests** + browser tests + end-to-end smoke test + CI |

---

## 2. The problem and the goal

Plants usually protect a machine with **fixed alarm limits per sensor**: for example vibration > 7.1 mm/s (ISO 10816),
temperature > 75 °C, current > 15 A. These limits fire only when a part is almost broken, which leaves days to plan
a repair.

Real failures develop over **months**, and several sensors drift **together** long before any single one crosses
its own limit. A bearing that is starting to wear raises vibration a little, temperature a little and current a
little; each change on its own is inside normal noise, but the *combination* is abnormal.

**Goal:** detect that joint drift much earlier than plant limits, **without needing examples of failures** (which
plants rarely have), explain which part is affected, estimate how much life is left, and show it all in a way an
operator can act on: a live dashboard with a 3D twin of each machine.

---

## 3. What a "digital twin" means here

A **digital twin** is a live virtual copy of a physical machine. In Predict-Twin every machine has:

- a **3D model** of the machine, split into **parts** (for example: motor windings, bearing, shaft);
- a mapping from **sensors to parts** (vibration → bearing, temperature and current → windings);
- **live state per part**, computed every second from the readings and every 5 s from the AI model:
  - **green** = normal (sensor deviation < 2σ from the learned normal),
  - **amber** = deviating (2-4σ),
  - **pulsing red** = abnormal (≥ 4σ) or a plant limit / device flag is tripped;
- **animations driven by real values**: the motor shaft spins at the measured rpm and shakes with the measured
  vibration, the Pi's board glows around the CPU as it heats up, the laser beam dims with laser power, the tank's
  liquid rises and falls with the measured level;
- an **inspector**: click a part to see its sensors, their values, σ deviation and share of the anomaly.

---

## 4. System architecture

```
 Machines / simulators                     Backend (Node.js + TypeScript, :4000)              Users
 ─────────────────────                     ─────────────────────────────────────              ─────
 Motor-pump simulator   ─OPC UA :4840─┐    FleetManager  (one driver per connection)          React dashboard
 Raspberry Pi 4B agent  ─OPC UA :4842─┤    Merger        (1 row per machine per second)       (fleet, machine page,
 Device emulator        ─OPC UA :4843─┼──▶ Ingestor      (bulk insert) ──▶ PostgreSQL          3D twins, alerts,
   PCB1, LASER1, LEVEL1               │    Ring buffer   (last 5 min per machine)             add-machine wizard)
 Any Modbus TCP device  ─Modbus TCP───┤    ScoringWorker (every 5 s) ──HTTP──▶ Scorer (FastAPI :8000)
 ifm IO-Link master     ─IoT Core─────┘    AlertEngine   ──▶ alerts ──▶ webhook / email / SMS
                                           TwinService   ──▶ 3D models (upload, photo/text → 3D on GPU)
                                           REST API + WebSocket (/ws) with login and roles ◀──▶ browser
```

### 4.1 Technology stack

| Layer | Technology |
|---|---|
| Simulators and device emulator | TypeScript, node-opcua |
| Raspberry Pi agent | TypeScript, node-opcua, runs on the real Pi or simulated |
| Backend | Node.js 22, Express, Sequelize, `ws` WebSocket, node-opcua client, modbus-serial, nodemailer |
| Database | PostgreSQL 16 (readings as JSONB per machine-second), 12 versioned SQL migrations |
| AI scorer | Python 3.11, scikit-learn, NumPy, pandas, FastAPI, uvicorn |
| Frontend | React 18, Vite, TypeScript, three.js via react-three-fiber and drei, Recharts |
| 3D generation | Hunyuan3D-2mini (shape) + SD-Turbo (text → image) on the local NVIDIA GPU; optional Meshy API |
| Deployment | Docker Compose, nginx (HTTPS reverse proxy), GitHub Actions CI |
| Tests | Vitest, Testing Library, pytest, Playwright (browser), a smoke test and a load test |

### 4.2 Repository layout

| Folder | What is in it |
|---|---|
| `simulator/` | `server.ts`: motor-pump OPC UA simulator (M1, extra pumps); `degradation.ts`: wear physics; `devices.ts`: device emulator (PCB1, LASER1, LEVEL1) with fault switches |
| `pi-agent/` | OPC UA server for a real Raspberry Pi 4B (or simulated); install scripts; MQTT publisher |
| `backend/` | API, drivers, merger, ingestor, scoring worker, alert engine, twin service, auth; `profiles/*.json` machine templates |
| `ml/` | `predict_twin_ml/` (scoring, RUL, datasets), `service/app.py` (FastAPI scorer), notebooks, trained models, evaluation reports |
| `frontend/` | React app: pages, components, `components/twin3d/` (3D twins), Playwright tests in `e2e/` |
| `twin-gen/` | local GPU service for photo → 3D and text → 3D |
| `db/` | `schema.sql` and `migrations/001…012` |
| `scripts/` | dev runner, demo setup, smoke test, load test, OPC UA certificate trust, Pi fan experiment |
| `docs/` | animated SVG diagrams for the README |

### 4.3 Database tables

`machines`, `machine_sensors`, `connections` (configuration) · `readings` (one JSONB row per machine per second) ·
`health_scores` (one row per scoring result) · `health_history` (10-minute mean/min health for long-term RUL) ·
`alerts` · `machine_events` (timeline: resets, mode changes, connection changes, model trained, alerts) · `users` ·
`retention_runs` · `sensor_readings` (Phase 1 legacy).

### 4.4 Design principles

1. **Sensor-agnostic core.** Nothing in the backend is written for "a motor" or "a Pi". A machine is a row in
   `machines`, its sensors are rows in `machine_sensors` (key, unit, address, limits, model use, twin part), and the
   connection it is read from is a row in `connections`. A new machine type is a JSON template (profile), not code.
2. **One pipeline for every source.** OPC UA subscriptions, Modbus polling and IoT Core polling all produce the same
   "sample" events; from the merger onwards every machine is handled identically.
3. **Learn from healthy data only.** Plants rarely have failure examples; every model is fitted on normal running.
4. **Pure logic, thin I/O.** The merger, the alert state machine, the Modbus/IO-Link decoders, the ring buffer and
   the RUL maths are pure functions/classes without database or network access, so they are unit-tested directly;
   thin service layers wrap them with the database, the WebSocket and HTTP.
5. **Never block the data path.** Database writes are batched, scoring is asynchronous with its own buffer,
   notifications are fire-and-forget; a slow or dead component (DB, scorer, SMTP) degrades one feature, never the
   ingest of readings.
6. **Recover by itself.** Every external link (OPC UA session, Modbus socket, scorer, database, browser WebSocket)
   reconnects with back-off; open alerts and history are reloaded from the database after a restart.
7. **Separate services by runtime.** TypeScript where the industrial libraries are (node-opcua, Modbus), Python
   where the data-science libraries are (scikit-learn), a separate GPU process for 3D generation; they talk over HTTP.

### 4.5 Deployment topology and ports

**Local development** (`npm run dev`, one terminal, `scripts/dev.mjs` runs everything with `concurrently`):

| Process | Port | Started by |
|---|---|---|
| Motor-pump simulator (M1) | OPC UA 4840 | `npm --prefix simulator run dev` |
| Simulated Raspberry Pi agent (PI1) | OPC UA 4842 | `npm --prefix pi-agent run simulate` |
| Device emulator (PCB1, LASER1, LEVEL1) | OPC UA 4843 | `npm --prefix simulator run sim:devices` |
| Backend (REST + WebSocket) | HTTP 4000 | `npm --prefix backend run dev` |
| AI scorer (FastAPI) | HTTP 8000 | `npm run scorer` |
| Frontend (Vite dev server, proxies `/api` and `/ws` to :4000) | HTTP 5173 | `npm --prefix frontend run dev` |
| twin-gen (only if installed) | HTTP 8100 | `node twin-gen/run.mjs` |
| PostgreSQL (Docker container `predict-twin-db`) | 5432 (or 5433) | `npm run db` |

**Docker stack** (`npm run stack` = `docker-compose.yml` + `docker-compose.app.yml`):

```
 Browser ──HTTPS :8443──▶ frontend (nginx)  ── serves the built React app
 (HTTP :8080 redirects)        │  /api/*  and  /ws  are proxied (same origin, so the cookie just works)
                               ▼
                         backend :4000 ──────────▶ db (PostgreSQL 16, volume pgdata)
                          │   │   │  └──HTTP────▶ scorer :8000 (volume models)
                          │   │   └──OPC UA─────▶ simulator :4840 (M1)
                          │   └──────OPC UA─────▶ devices :4843 (PCB1, LASER1, LEVEL1)
                          └──────────OPC UA─────▶ pi :4842 (simulated PI1)
                         backend ──HTTP──▶ host.docker.internal:8100  (twin-gen runs on the host, needs the GPU)
 setup (one-shot container): runs scripts/setup-demo.mjs against the backend, then exits
```

Volumes keep state across rebuilds: `pgdata` (database), `models` (trained models), `twins` (uploaded and generated
3D models), `certs` (HTTPS certificate), `pki-simulator`, `pki-devices`, `pki-pi`, `pki-backend` (OPC UA
certificates and trust lists). Only nginx (8080/8443) and the API (4000, for scripts) are published, and by default
only on 127.0.0.1. nginx makes a self-signed certificate on first start (`frontend/docker/10-tls-cert.sh`).

### 4.6 The life of one sensor reading (end to end)

What happens between a sensor changing on the machine and the 3D part turning amber in the browser:

| Step | Where | What happens | Timing |
|---|---|---|---|
| 1 | Machine / simulator | The value changes on the device (e.g. `LEVEL1.Echo` drops because the face is wet) | every 1 s (`TICK_MS`) |
| 2 | Driver (`devices/opcua.ts`) | The OPC UA **subscription** gets a data-change notification for that monitored item (sampling ≈ tick, queue 10, oldest discarded). Modbus/IoT Core drivers instead **poll** all sensors of the connection at once and stamp them with one timestamp | push / poll interval |
| 3 | FleetManager | Maps the node / register to `(machineId, sensorKey)`, converts it (scale, offset, bit field), attaches an OPC UA quality (good / uncertain / bad) and emits a `sample` | immediate |
| 4 | Merger (`merge.ts`) | Collects samples into a bucket per (machine, second). When **all** sensors of that machine for that second have arrived, it emits one **row**; if some are still missing after **2.5 s**, it emits the row anyway, forward-fills the missing values from the last known ones and marks quality ≥ 1 (uncertain) | ≤ 2.5 s |
| 5a | Ingestor (`ingest.ts`) | Buffers rows and writes them with **one bulk INSERT** into `readings` every 1.5 s (`ON CONFLICT DO NOTHING`); if the DB is down the batch goes back on the buffer (capped) | every 1.5 s |
| 5b | WebSocket (`ws.ts`) | Broadcasts `{type: 'reading', machineId, data}` to every browser | immediate |
| 5c | Alert service | Feeds the row to the **plant-limit and flag rules** of that machine (state machine with hysteresis) | immediate |
| 5d | Ring buffer | Appends the row to the machine's in-memory buffer (last 300 s) | immediate |
| 6 | Scoring worker (`scoring/worker.ts`) | Every **5 s**, for each available machine with ≥ 30 buffered rows, sends its window to the scorer, 25 machines per batch request, 2 requests in flight | every 5 s |
| 7 | Scorer (`ml/service/app.py`) | Loads the machine's model, computes health, risk, early warning, contributions, σ per sensor and RUL for every row of the window | ~10-200 ms |
| 8 | Scoring worker | Keeps only results newer than the last stored one and past the 30 s smoothing warm-up; bulk-inserts them into `health_scores`, adds them to the 10-minute `health_history` bucket, broadcasts the newest as `{type: 'health', …}` | immediate |
| 9 | Alert service | Feeds the health result to the **AI rules** (early warning, health low/critical, risk high); a rule that holds long enough raises an alert: row in `alerts`, `{type: 'alert'}` over WebSocket, webhook / email / SMS | 5-10 s hold |
| 10 | Browser (`live.ts`, hooks) | One shared WebSocket; each hook keeps only messages for its machine(s), updates gauges and charts | immediate |
| 11 | 3D twin (`twin3d/parts.ts`) | `buildParts()` turns the σ deviations, plant limits and flags into a level per part (good / warning / critical); every mesh of that part re-tints and critical parts pulse red | next animation frame |

So a sensor change is on screen within ~1-3 s, and the AI's view of it within ~5-10 s.

### 4.7 Data acquisition layer in detail

- **FleetManager** (`devices/manager.ts`) reads the enabled machines and their connections from the database and
  creates **one driver per connection**, not per machine, so the 3 machines on the device emulator share one OPC UA
  session. `reload()` re-reads the database and reconfigures drivers live: adding, editing or deleting a machine in
  the UI takes effect without a restart. It tracks a status per machine (connected, available, last reading, mode,
  wear, simulation knobs) and emits `reading`, `status`, `reset` and `config` events.
- **OPC UA driver** (`devices/opcua.ts`): node-opcua client, session kept alive, reconnect with back-off 1-10 s
  forever. Security per connection: None / Sign / SignAndEncrypt with Basic256Sha256, Aes128_Sha256_RsaOaep or
  Aes256_Sha256_RsaPss, anonymous or user name + password. One subscription with a monitored item per sensor. For
  simulated machines it also reads and writes the `Sim.*` knobs (fault switches) and the pump's Mode / SpeedFactor /
  Reset(). A **Browse** function walks the server's address space for the add-machine wizard.
- **Modbus TCP driver** (`devices/polling.ts`, `modbus-serial`): polls holding / input registers in blocks; values
  can be int16 / uint16 / int32 / uint32 / float32 over 1-2 registers, plus bit fields (IO-Link process data packed
  into registers, e.g. an ifm AL1342 master). Decoding is in `devices/decode.ts`.
- **ifm IoT Core driver**: HTTP POST `getdatamulti` for `/iolinkmaster/port[n]/iolinkdevice/pdin` of all ports in
  one request (2.5 s timeout), then hex → bit offset / length / sign / scale per sensor (layout from the sensor's IODD).
- **Availability**: a machine is *available* when its connection is up and it has produced readings recently;
  `SYS_STALE` fires when a connected machine sends nothing for 10 s.

### 4.8 Storage layer in detail

| Table | Key | Main columns | Written by |
|---|---|---|---|
| `connections` | id | name, kind (`opcua` / `modbus` / `iotcore`), config JSONB (endpoint, security, host/port/unit, poll ms), enabled | UI (admin) |
| `machines` | id | name, location, description, profile, twin, twin_spec JSONB, connection_id, simulated, opc_prefix, enabled, last_reset_at | UI, setup script |
| `machine_sensors` | (machine_id, key) | label, unit, digits, kind (analog / flag), address JSONB, model_feature, limit_op, limit_value, limit_clear, twin_part, sort | UI |
| `readings` | (machine_id, ts) | values JSONB `{sensorKey: number}`, quality (0/1/2), sim_mode, sim_wear | Ingestor, 1 row per machine per second |
| `health_scores` | (machine_id, ts) | anomaly_score, if_health, early_warning, md_score, health_pct, failure_risk, contributions JSONB, deviation_sigma JSONB, ttf_real_s, rul_low_s, rul_high_s, rul_source, model_version | Scoring worker |
| `health_history` | (machine_id, ts) | health_sum, health_min, n per 10-minute bucket (mean = sum / n) | Scoring worker |
| `alerts` | id | rule_id, severity, status (active / acknowledged / resolved), source (ai / threshold / system), message, value, threshold, raised_at, acknowledged_at/by, resolved_at, resolved_reason (auto / manual / reset); a partial unique index allows only **one open alert per (machine, rule)** | Alert service |
| `machine_events` | id | kind (reset, mode, speed, connection_lost, connection_restored, model_trained …), detail, ts | Event log |
| `users` | id (name unique) | role (viewer / operator / admin), password_hash (scrypt), source (env / db), session_version | Auth |
| `retention_runs` | id | trigger, cut-offs, rows deleted per table, error | Retention job |

- **Why JSONB for readings:** every machine has a different sensor set; one JSONB column per row avoids a column per
  sensor or a row per value, and a reading row is one insert. Charts read single keys out of it.
- **Downsampling:** chart queries with `bucket=1m` etc. use PostgreSQL `date_bin` and aggregate in the database, so a
  week of 1 Hz data comes back as a few hundred points.
- **Migrations:** `db/migrations/001-012.sql` are applied in order at backend start (`MIGRATE_ON_START`), each once.
- **Retention (v1.2, off by default):** deletes `readings` / `health_scores` older than `RETENTION_RAW_DAYS` and
  `health_history` older than `RETENTION_HISTORY_DAYS`, per machine in small batches on the (machine_id, ts) index,
  under a PostgreSQL advisory lock so two backends never run it at once. Alerts, events, machines and users are never
  deleted.

### 4.9 Scoring pipeline in detail (backend side)

- **Ring buffer per machine** (`scoring/ringBuffer.ts`): fixed capacity, overwrites the oldest row. Scoring reads
  from memory, so it never waits for the 1.5 s database flush and never races it.
- **Schedule:** every `SCORE_INTERVAL_MS` (5 s). Machines need at least `SCORE_MIN_ROWS` (30) rows. The request
  carries the last `SCORE_WINDOW_S` (300 s) of rows, the machine name and profile, its model features, the speed
  factor (simulated pumps) and the 10-minute health history since the last reset (for real-speed RUL).
- **Batching (v1.2):** machines are grouped `SCORE_BATCH` (25) per `POST /score/batch`, with `SCORE_CONCURRENCY`
  (2) requests in flight; with `SCORE_BATCH=1` it sends single `/score` calls, 4 at a time. The timeout grows with
  the batch size. Optional `since` makes the scorer return only rows newer than the last stored one.
- **Storing results:** only rows newer than `lastScoredTs` and past the smoothing warm-up are stored (bulk insert
  into `health_scores`); the newest is broadcast. `untrained` answers store nothing (the machine is still learning).
- **Scorer down:** the worker marks the scorer `down`, backs off 5 s → 30 s, never throws, and recovers on its own;
  `SYS_SCORER_DOWN` fires after 30 s.
- **Reset:** a machine reset clears its buffer, `lastScoredTs` and health history, so readings from the failed period
  do not leak into the new healthy period.
- **Health history** (`scoring/history.ts`): every stored health row also updates a 10-minute bucket (mean, min,
  count) aligned to 2000-01-01 UTC, kept in memory (30 days per machine) and in `health_history`, and seeded from the
  database at start-up.

### 4.10 Inside the AI scorer

**Model registry.** For each request the scorer looks for `models/<machine>.joblib` (trained in the app) →
`models/<machine>_v2.joblib` → for the pump profile the shared `model_v2.joblib` (then v1). Anything else is
`untrained`. Loaded models are cached and reloaded automatically when the file changes on disk; in Docker, models
shipped in the image are copied into the `models` volume at start when missing or newer (`service/seed_models.py`).

**Scoring one window** (`predict_twin_ml/scoring.py`, `score_v2`):
1. Select the model's features; for load-aware models (Pi) compute the **residual** feature first (measured
   temperature − temperature predicted from load and clock).
2. **Standardise** with the scaler fitted on healthy data → z per sensor. `|z|` is the **σ deviation** per sensor.
3. **Isolation Forest** score (−score_samples), 30 s rolling median, mapped linearly so the healthy median = 100 %
   and the calibration "failed" level = 0 % → **IF-health**; **early warning** = IF-health < 80 %.
4. **Mahalanobis** d² = zᵀ P z (P = Ledoit-Wolf precision matrix), 30 s rolling median, mapped to **health %**:
   - pump model: an **isotonic** curve distance → wear fitted on run-to-failure cycles, smoothed into a monotone ramp;
   - machines trained in the app: an **envelope** mapping: health stays 100 % inside the healthy envelope (99.9th
     percentile of healthy distance) and falls to 0 % at 3 × that distance.
5. **Contributions**: each sensor's share of d², `clip(zᵢ·(Pz)ᵢ, 0) / Σ`, smoothed.
6. **Failure risk**: EWMA (span 60) of (100 − health) + max(0, −slope of health in %/min over 2 min), with a floor of
   25 % while the early warning is on.
7. **RUL** (`predict_twin_ml/rul.py`): see section 6.

**Training a machine in the app** (`POST /train`, `fit_unsupervised`): the backend sends the machine's healthy
readings since its last reset (at least 300 rows; the UI waits for the profile's baseline minutes, e.g. 15 min = 900
rows). The scorer keeps the last 20 % as a **hold-out**, optionally fits the residual model (polynomial degree 2 +
ridge), fits the scaler, a 200-tree Isolation Forest and a Ledoit-Wolf covariance, calibrates the IF mapping so the
healthy 99.9th percentile sits at ~90 % IF-health (safely above the 80 % warning line) and sets the Mahalanobis
envelope. It then scores the hold-out and reports the 5th percentile and minimum health, samples below 80 % and
early-warning samples; for a good baseline these are ~100 %, > 95 %, 0 and 0 (LEVEL1: 100 %, 97.7 %, 0, 0). The
model is written atomically to `models/<machine>.joblib` and picked up by the next scoring call.

### 4.11 Alert subsystem in detail

- **Rules are data** (`alerts/rules.ts`): each rule declares its input (a sensor value, a health field or a system
  sample), its raise condition and duration, and a separate clear condition and duration (hysteresis). Plant-limit
  rules are generated per machine from each sensor's `limit_op / limit_value / limit_clear`; the pump's defaults live
  in `alerts/limits.json`, which the UI and `ml/evaluate.py` read too, so all three use the same numbers.
- **Pure state machine** (`alerts/engine.ts`): per (machine, rule) it counts how long the raise condition has held
  (consecutive samples; a gap > 5 s restarts the count) and raises after `raiseForS`; when open it counts the clear
  condition and resolves after `clearForS`. Values between the two thresholds keep it open. Out-of-order or
  duplicate samples are ignored.
- **Service** (`alerts/service.ts`): turns engine events into rows (all DB writes go through one promise chain, so
  a raise and its resolve can never be written out of order), WebSocket messages and notifications; runs a 1 s timer
  for system rules; handles acknowledge (records the user), manual resolve and machine reset (resolves all of the
  machine's alerts with reason `reset`). Open alerts are reloaded at start-up.
- **Notifications** (`alerts/notify.ts`): webhook (JSON POST, every severity by default), email over SMTP
  (warning and up), SMS through the Twilio REST API (critical); 15-minute cooldown per (machine, rule); failures are
  logged and never block alert handling.

### 4.12 Real-time push

- **Server** (`ws.ts`): one WebSocket endpoint `/ws`, checked by the same session as the API on the upgrade request.
  Every message is broadcast to every client and carries `machineId`. Message types: `reading` (a merged row),
  `status` (connection / availability / mode / knobs of a machine; all sent once on connect, then only on change),
  `health` (a scoring result), `alert` (raised / acknowledged / resolved + the alert).
- **Client** (`frontend/src/live.ts`): one shared socket for the whole app; hooks subscribe and filter by machine.
  Reconnects with exponential back-off (max 10 s) and tells subscribers on every (re)open so they **backfill over
  REST** what they missed. The newest status per machine is cached, so a page opened later starts from the right state.

### 4.13 Frontend architecture

- **Stack:** React 18 + TypeScript, Vite, React Router, Recharts for charts, three.js through react-three-fiber and
  drei for 3D. The 3D code is loaded **lazily** (three.js is large), so the rest of the app starts fast.
- **Data:** `api.ts` (typed REST client, cookie session), `hooks/useData.ts` (fetch + refresh), `hooks/useWebSocket.ts`
  / `live.ts` (live messages), `auth.tsx` (current user and role; buttons the role may not use are hidden or disabled).
- **Pages:** Fleet, Machine (Overview / Sensors / Alerts / Events / Settings tabs), Alerts, Manage machines, Add /
  edit machine wizard, Users, Account, System, Pi lab, Login.
- **3D twin rendering** (`components/twin3d/`):
  - `parts.ts` decides *what colour*: `buildParts()` maps each part to its sensors and computes its level from the σ
    deviations (only once the model is trained), plant limits and flags; `Twin3D.tsx` sets up the scene (camera,
    lights, environment, shadows, grid, orbit controls, labels, notes, turntable for fleet cards).
  - `models.tsx` holds the hand-built models. Every clickable part is a `<Part id>` group; its meshes use `<SMat id>`,
    a material that mixes the base colour with amber/red by the part's level, adds a pulsing glow for critical and a
    highlight on hover/selection. Animations read live values each frame (`useFrame`).
  - `generated.tsx` renders generated twins: procedural modules per part, or the user's `.glb` with part markers,
    and captures a small preview image for fleet cards.
- **Tests:** Vitest + Testing Library for components and pages, Playwright (`frontend/e2e/`) in the installed Edge
  for full click-throughs.

### 4.14 Digital twin generation pipeline

```
 Sensor list ──spec.ts rules (key / label / unit)──▶ parts ──▶ procedural modules        (automatic, instant)
 .glb upload ──────────────────────────────────────▶ stored model + parts placed by click (backend/data/twins/<id>/)
 Photo  ──▶ backend job ──HTTP──▶ twin-gen :8100 ──▶ background removed (U²-Net, ONNX Runtime)
                                                 ──▶ Hunyuan3D-2mini (shape diffusion on CUDA) ──▶ mesh
                                                 ──▶ clean-up + simplify to ≤ 40,000 faces ──▶ .glb
 Text   ──▶ backend job ──HTTP──▶ twin-gen ──▶ SD-Turbo paints a product picture (4 steps, GPU)
                                           ──▶ moved back to CPU ──▶ same photo → 3D path as above
 (optional) Text / photo ──▶ Meshy cloud API (paid) ──▶ .glb
```

- **Automatic spec** (`backend/src/twin/spec.ts`): rules match sensor key, label and unit (e.g. `mm/s` or "vib" →
  bearing & vibration, °C → thermal, bar or "level" → pressure & flow, V / A → electrical, flags → controller &
  status) into part kinds; a profile's `twinPart` overrides it. In *auto* mode the parts follow the sensor list; once a
  user edits them the spec is *custom* and new sensors are appended.
- **Jobs**: generation is asynchronous. The backend creates a job on twin-gen (`POST /jobs`), polls
  `GET /jobs/{id}` for progress, then downloads `model.glb` and stores it with the machine. twin-gen runs one job at
  a time on the GPU and keeps the models loaded between jobs (~6 GB of GPU memory).
- **Built-in twins** (motor, Pi, PCB, laser, level) are code, not files; a machine can switch between its built-in
  twin and a generated or uploaded one at any time.

### 4.15 Security architecture

- **Order of middleware:** `/api/auth` (login, logout, me) is open; then a **guard** checks every other `/api` route
  and the `/ws` upgrade. The role needed is derived from the request: reads need viewer; machine control,
  fault switches and alert acknowledge/resolve need operator; everything else (configuration, training, twins,
  users) needs admin.
- **Session token:** `base64url(payload).base64url(HMAC-SHA256(payload))` with payload {user, role, session version,
  expiry}, signed with `AUTH_SECRET`. Sent as an HttpOnly, SameSite=Strict cookie (Secure over HTTPS), or as a
  Bearer token for scripts. Raising the user's session version (role or password change, deletion) invalidates all
  their tokens immediately.
- **Passwords:** Node's built-in scrypt, stored as `scrypt$N$r$p$salt$hash`, compared in constant time.
- **Brute force:** after 5 failed logins from one address it is locked out for 30 s, doubling up to 15 min.
- **OPC UA:** each OPC UA server and the backend have their own certificate (PKI folders as Docker volumes). In the
  stack, servers file unknown client certificates as *rejected* until an admin trusts them (`npm run opcua:trust`);
  servers can refuse unencrypted (`OPCUA_ALLOW_INSECURE=false`) or anonymous sessions.
- **Secrets:** OPC UA and MQTT passwords are stored server-side and never returned by the API (it only says whether
  one is set). nginx publishes the app on 127.0.0.1 unless `UI_BIND` says otherwise; CORS is closed.

### 4.16 How a new machine flows through the system

1. **Wizard** (admin): choose a profile → pick or create a connection, **Test connection** (the backend connects
   once and reports what the device answers; for OPC UA, **Browse** lists the nodes) → edit the preset sensors →
   review → `POST /api/machines`.
2. **Backend** validates and stores the machine and its sensors in one database transaction, then calls
   `FleetManager.reload()`: the driver for that connection adds the new monitored items / registers. Readings flow
   within seconds; plant-limit and flag alerts work immediately.
3. **Twin:** the built-in twin of the profile, or a generated spec from the sensor list (`TwinService.sync`); the
   wizard's last step can upload or generate a 3D model straight away.
4. **Learning:** the scorer answers `untrained`; the Settings tab shows baseline progress (rows of healthy data since
   the last reset vs the profile's baseline minutes × 60).
5. **Train model** (admin): the backend collects the healthy rows and calls the scorer's `/train`; the result
   (hold-out report) is shown and a `model_trained` event is logged. From the next 5 s cycle the machine has health,
   risk, early warning, σ colours on its twin and AI alerts.

### 4.17 Failure handling (what happens when something breaks)

| Failure | Behaviour |
|---|---|
| Machine / OPC UA server unreachable | Driver reconnects forever (back-off 1-10 s); machine shows *offline*; `SYS_STALE` alert; `connection_lost` / `connection_restored` events |
| One sensor missing in a second | Merger emits the row after 2.5 s with the last value forward-filled and quality "uncertain" |
| Database down | Ingestor keeps the batch (capped) and retries on the next flush; live view and scoring continue from memory |
| Scorer down | Worker backs off 5-30 s, `SYS_SCORER_DOWN` after 30 s, dashboard shows "Scoring unavailable"; recovers on its own |
| Backend restart | Migrations re-checked, open alerts and 10-minute history reloaded from the database, drivers reconnect, browsers reconnect and backfill |
| Browser loses the WebSocket | Reconnects with back-off (max 10 s) and backfills over REST |
| Email / SMS / webhook fails | Logged; alert handling unaffected |
| GPU out of memory in twin-gen | The job fails with a clear message; the GPU memory is freed for the next job |

### 4.18 Scalability

- One backend process handles hundreds of machines: one OPC UA session per connection, merged rows, bulk inserts.
- One scorer process scored **400 machines** with a 5.8 s median delay using batched requests; more machines:
  `SCORER_WORKERS` (several uvicorn workers).
- Storage grows about 1 GB per hour at 400 machines at 1 Hz; retention keeps it bounded.
- Measured with `scripts/loadtest.ts` (results in `scripts/loadtest-results.md`).

---

## 5. Components in detail

### 5.1 Motor-pump simulator (`simulator/src/server.ts`, OPC UA :4840)

A simulated electric motor driving a pump. One hidden **wear variable w ∈ [0, 1]** drives every sensor:

```
temperature = 55 + 25·w^1.5  °C      vibration = 1.8 + 6·w²  mm/s
current     = 12 + 3.5·w     A       rpm       = 1480 − 40·w        (+ noise; failed = erratic)
```

- Modes: `normal`, `degrading`, `failed`; writable `Mode` and `SpeedFactor` nodes and a `Reset()` method.
- `SPEED_FACTOR` 51840 compresses ≈ 6 months of wear into ≈ 5 minutes for demos.
- `Mx.Sim.Wear` exposes the true wear for **labelling and evaluation only**; it is never an AI input.
- More pumps can be added live (`Simulator.AddMachine`); the load test runs up to 400 of them.

### 5.2 Raspberry Pi 4B agent (`pi-agent/`, OPC UA :4840 on the Pi, :4842 simulated)

A real hardware machine. Publishes every second: CPU temperature, CPU load, 1- and 5-minute load average, CPU
clock, core voltage, memory used, SD card used, uptime, and the firmware flags **under-voltage**,
**frequency capped**, **throttled** and **soft temperature limit** (`vcgencmd get_throttled`). Runs as a systemd
service (`install.sh`). In simulated mode it has fault knobs: **break the fan**, **weak charger** and a CPU-load
selector.

**Over MQTT (Pi lab page `/pi-lab`).** The same Pi can instead publish its state every second to an MQTT broker
(`npm run mqtt`, or the `predict-twin-mqtt` service from `install-mqtt.sh`) on the topic `pi/<hostname>/state`.
The Pi lab page connects to the broker, locks onto one Pi, and shows its 3D twin (with a "no fan" option), live
charts, network interfaces, USB devices and top processes, scores it with the Pi model, and can record a healthy
baseline and train a model for exactly this Pi (`PILAB-<hostname>`). Nothing on the page is invented: every value
comes from the Pi or the model. The page also reads a Pi's own Python publisher that uses the same field names.

### 5.3 Device emulator (`simulator/src/devices.ts`, OPC UA :4843)

Emulates three smart sensors on one OPC UA server. Each has **fault switches** (`<name>.Sim.*` Boolean nodes).
A fault develops gradually over about 4 minutes (small at first, then accelerating, like real wear) so the AI can
warn before the plant limits trip; switching it back recovers in about 10 seconds.

| Device | Signals | Faults |
|---|---|---|
| **PCB1** sensor PCB (MCU + 3.3 V regulator + I2C temperature/humidity sensor) | board temperature, 3.3 V rail, supply current, rail ripple, ambient temperature, humidity, I2C errors/min | failing regulator (hotter, sagging, noisy rail); loose sensor connector (bus errors, noisy readings) |
| **LASER1** laser distance sensor aimed at a target 500 mm away | distance, signal strength, distance noise, laser temperature, laser output, 24 V supply | dirty lens (weak return, noisy distance); ageing laser diode (less light, hotter) |
| **LEVEL1** ultrasonic level sensor on a 2 m process tank (new) | tank level, distance to surface, echo strength, distance noise, ring-down time, transducer temperature, 24 V supply | condensation/foam on the transducer face (weak echo, noisy distance); ageing piezo transducer (longer ring-down, weaker echo) |

**LEVEL1 physics.** The tank fills and drains between 20 % and 85 % in a ~6-minute cycle. The sensor measures the
distance from its face to the liquid; level = (2000 mm − distance) / 1750 mm (250 mm blocking distance at the top).
Echo strength is slightly weaker from further away; a wet face lowers it by up to 48 points and raises noise from
0.6 mm to ~8 mm; an ageing piezo lowers echo by up to 26 points and stretches the ring-down time from 1.1 ms to
3 ms. The AI uses echo strength, noise and ring-down; level and distance are process values (they change all the
time by design), so they are shown but not used by the model.

### 5.4 Machine profiles (`backend/profiles/*.json`)

A profile is a **template for a machine type**: its preset sensor list (key, label, unit, OPC UA NodeId with a
`{prefix}` placeholder, plant limit with a hysteresis clear value, whether it is used by the model, which twin part it
belongs to), its built-in 3D twin, and its model recipe (features, minutes of healthy baseline needed).

| Profile | Twin | Model features |
|---|---|---|
| `pump` Electric motor | motor | temperature, vibration, current, rpm (pre-trained model v2) |
| `raspberry-pi-4b` | pi | load-aware: excess temperature for the load, load, clock |
| `pcb-sensor` Sensor PCB | pcb | board temp, rail V, current, ripple, I2C errors |
| `laser-distance` Laser distance sensor | laser | signal, noise, laser temp, laser power |
| `ultrasonic-level` Ultrasonic level sensor | level | echo strength, distance noise, ring-down time |
| `custom` | generated from the sensor list | chosen by the user |

### 5.5 Backend (`backend/src`)

| Module | Job |
|---|---|
| `devices/manager.ts` FleetManager | one driver per connection; reconnects; hot-adds machines without restart |
| `devices/opcua.ts`, `polling.ts`, `decode.ts` | OPC UA subscriptions (with Sign / Sign & Encrypt), Modbus TCP and IoT Core polling, bit-field decoding |
| `merge.ts` Merger | aligns values from all sensors into **one row per machine per second** |
| `ingest.ts` Ingestor | bulk inserts readings every 1.5 s |
| `scoring/ringBuffer.ts` | last 5 minutes of rows per machine in memory |
| `scoring/worker.ts` ScoringWorker | every 5 s sends each machine's window to the scorer (max 4 requests in flight, or batches of many machines in one request), stores `health_scores` and 10-minute `health_history` |
| `alerts/engine.ts`, `rules.ts`, `notify.ts` | rule evaluation with hysteresis, one open alert per (machine, rule), webhook / SMTP email / Twilio SMS with minimum severity and cooldown |
| `twin/spec.ts`, `service.ts`, `local.ts`, `meshy.ts` | twin specs, automatic twins from sensor lists, `.glb` upload, AI generation jobs |
| `auth.ts`, `users.ts` | login, roles, sessions, scrypt password hashes, lockout |
| `retention.ts` | optional deletion of old raw data in batches |
| `routes/*` | REST API; `ws.ts` WebSocket push of `reading`, `status`, `health`, `alert` |

### 5.6 AI scorer (`ml/service/app.py`, FastAPI :8000)

- `POST /score` (one machine) and `POST /score/batch` (many machines, one model call per batch).
- `POST /train`: fits a model for one machine from its own healthy readings and saves `models/<machine>.joblib`.
- Model lookup: `models/<machine>.joblib` → `models/<machine>_v2.joblib` → for pumps the shared `model_v2.joblib`.
  Other machines without a model answer `untrained` (they are in "learning" mode).
- Models are cached and reloaded when the file changes on disk.

### 5.7 Frontend (`frontend/src`)

| Page | What it shows |
|---|---|
| Login | user name / password; roles viewer, operator, admin |
| Fleet | one card per machine: small rotating 3D twin, health %, risk, open alerts, live/offline |
| Machine → Overview | health gauge, failure risk, AI early warning, RUL with range, 3D twin with part inspector, fault-injection panel, health chart with alert markers, long-term health card |
| Machine → Sensors | live charts per sensor, CSV export, flags |
| Machine → Alerts / Events | the machine's alerts; timeline of resets, mode changes, connection changes, training |
| Machine → Settings | sensor table, model card (learning progress, **Train model**), simulation controls, digital twin builder |
| Alerts | all alerts, acknowledge / resolve, bulk actions |
| Manage machines | list; **+ Add machine** wizard (type → connection → sensors → review → digital twin) |
| Users / Account / System | user admin, own password, storage per table and data retention |

---

## 6. How the AI works

**Training uses healthy data only.** Each machine's model is fitted on a period of normal operation. No failure
examples are needed for detection.

1. **Scaling:** each sensor is standardised against the healthy baseline (z-scores).
2. **Early warning: Isolation Forest** (200 trees). Its anomaly score is smoothed over 30 s and mapped to an
   "IF-health"; the **AI early warning** fires when IF-health stays below 80 % for 10 s. Very sensitive, but its score
   saturates at about 25 % wear, so it is an alarm, not a gauge.
3. **Graded health: Mahalanobis distance** d² from the healthy data cloud (Ledoit-Wolf shrinkage covariance),
   smoothed, then mapped to 0-100 % through an **isotonic curve** (distance → wear). It keeps growing with wear:
   Spearman ρ 0.987 with true wear vs 0.914 for the Isolation Forest.
4. **Explanation:** each sensor's share of d², `clip(zᵢ·(Pz)ᵢ, 0) / Σ`, and its deviation in σ. The σ values colour
   the twin's parts (< 2σ normal, 2-4σ deviating, ≥ 4σ abnormal).
5. **Failure risk:** EWMA of (100 − health) plus how fast health is falling (%/min over 2 min), at least 25 % while
   the early warning is active.
6. **Remaining useful life** (`ml/predict_twin_ml/rul.py`): treats 1 − health/100 as wear since the last healthy
   point, fits a linear and a quadratic trend, keeps the one with the lower AIC, extrapolates to health 0 and scales
   by the speed factor. The **80 % range** is the wider of a moving-block bootstrap band and a split-conformal band
   calibrated on 15 separate run-to-failure cycles. At real speed it uses the 10-minute health history.
7. **Machines trained in the app** (PI1, PCB1, LASER1, LEVEL1, custom machines): Isolation Forest + Mahalanobis on
   the machine's own healthy data with an **envelope mapping** (health falls once the machine leaves its normal
   envelope). They report "distance from normal", not graded remaining life, because no run-to-failure data exists
   for them.
8. **Load-aware model (Raspberry Pi):** a polynomial fit of temperature on load and clock gives the temperature the
   Pi *should* have; the model scores the **excess temperature**, so a busy, hot Pi is normal and a Pi that is hot
   *for its load* (broken fan, dust) is not.

**Why two signals:** the Isolation Forest gives the earliest, quietest alarm; the Mahalanobis index gives a smooth
gauge and the trend for RUL.

### 6.1 Data and training workflow (pump model v2)

```
npm run dev                                   # pipeline running
ml/collect.py                                 # ~75 min unattended: 40 min healthy + 3 run-to-failure cycles per machine
ml/generate_dataset.py --source db ...        # labelled dataset from the database (wear from Sim.Wear)
ml/train_v2.ipynb                             # → models/model_v2.joblib + plots
ml/evaluate.py                                # → reports/eval_v2.md (lead time, false alarms, ρ, RUL)
```

Machine-level hold-out: trained/calibrated on M1 and M2, **tested on M3, which the model never saw**.

---

## 7. Alerts

| Rule | Source | Severity | Raise | Clear (hysteresis) |
|---|---|---|---|---|
| `AI_EARLY_WARNING` | AI | warning | IF-health < 80 % for 10 s | not for 30 s |
| `AI_HEALTH_LOW` | AI | warning | health < 80 % for 10 s | > 85 % for 30 s |
| `AI_HEALTH_CRITICAL` | AI | critical | health < 40 % for 5 s | > 50 % for 30 s |
| `AI_RISK_HIGH` | AI | critical | risk > 60 % for 5 s | < 45 % for 30 s |
| `TH_*` plant limits | each sensor's limit | warning | beyond limit for 5 s | back past the clear value for 30 s |
| Device flags | Pi throttling, under-voltage | warning | flag set | flag clear |
| `SYS_STALE` | system | warning | no reading for 10 s | reading received |
| `SYS_SCORER_DOWN` | system | warning | scorer unreachable for 30 s | scorer up |

Life cycle: **Active → Acknowledged (by a named user) → Resolved** (automatically when the condition clears, or by
an operator; a machine reset resolves all its alerts). Notifications: dashboard toast, webhook, email (SMTP), SMS
(Twilio), each with a minimum severity and a 15-minute cooldown.

---

## 8. Digital twins in detail

### 8.1 Built-in hand-made 3D models (`frontend/src/components/twin3d/models.tsx`)

| Twin | Parts | Live animation |
|---|---|---|
| Electric motor (M1) | stator windings, drive-end bearing, shaft & coupling, motor overall | shaft spins at rpm, body shakes with vibration |
| Raspberry Pi 4B (PI1) | SoC, heatsink & fan, USB-C power, RAM, microSD; ports labelled from the official drawing | board glows amber ≥ 70 °C, red ≥ 78 °C around the SoC |
| Sensor PCB (PCB1) | 3.3 V regulator, microcontroller, attached I2C sensor | connector visibly pops loose when the fault is on |
| Laser distance sensor (LASER1) | lens & receiver, laser diode, housing & electronics | beam brightness = laser output, spot shakes with noise, smudge on the lens |
| Ultrasonic level sensor (LEVEL1, new) | transducer face, piezo transducer, tank & liquid, housing & electronics | cut-away tank whose liquid follows the measured level, ultrasonic pulse travelling down and the echo coming back (fainter when the echo is weak), droplets forming on the face when it fogs up |

Each part is a clickable group; its materials tint with the part's state, and critical parts pulse red.

### 8.2 Automatic twins for any machine

Any machine without a built-in model gets a twin **generated from its sensor list** (`backend/src/twin/spec.ts`):
sensors are classified by key, label and unit into parts (controller & status, bearing & vibration, drive & shaft,
thermal, pressure & flow, electrical supply, environment, measurement), and each part becomes a procedural 3D
module on a common base. It follows the sensor list when sensors are edited.

### 8.3 Your own 3D model

- **Upload** any `.glb` (up to 60 MB): manufacturer CAD (STEP → glb in FreeCAD/Blender), Sketchfab, any generator.
- **Generate with AI on your own GPU (free):** `twin-gen` runs Hunyuan3D-2mini: **photo → 3D** in ~45 s, or
  **text → 3D** (SD-Turbo paints a product picture first, then Hunyuan3D builds the shape) in ~86 s on an RTX 5050.
- **Generate with Meshy (paid API):** set `MESHY_API_KEY`.
- Then **place the parts** by clicking on the model; their markers and named meshes take the parts' colours.

---

## 9. Results

### 9.1 Lead time and false alarms (pump, 23 run-to-failure cycles)

| Alarm rule | Fires at wear | Days before failure | False alarms / hour (26 h healthy) |
|---|---|---|---|
| **AI early warning** (IF-health < 80 %) | 0.15 ± 0.02 | **163 ± 26** | **0** |
| Mahalanobis graded health < 80 % | 0.22 ± 0.01 | 149 ± 23 | 0 |
| Best smoothed 3σ per-sensor rule | 0.11 ± 0.03 | 170 ± 26 | 0.08-0.17 |
| Best raw 3σ per-sensor rule | 0.26 ± 0.03 | 141 ± 21 | 0 |
| Temperature > 75 °C (plant limit) | 0.92 ± 0.01 | 16 ± 4 | 0 |
| Current > 15 A (plant limit) | 0.95 ± 0.03 | 11 ± 5 | 0 |
| Vibration > 7.1 mm/s (ISO 10816) | 0.98 ± 0.01 | 5 ± 2 | 0 |

On the held-out machine M3 the AI warning fired at 12 % wear, ≈ 228 days before failure, against 24 days for the first
plant limit. Smoothed 3σ rules are as early on this simulator but raise false alarms; the AI raised none.

### 9.2 Other results

- **Graded health:** Spearman ρ 0.987 (v2) vs 0.914 (Isolation Forest) on held-out pipeline cycles.
- **AI4I 2020** public dataset (10,000 rows, 339 failures, healthy rows for training): Mahalanobis ROC-AUC 0.878,
  PR-AUC 0.52; Isolation Forest 0.851 / 0.41; best single sensor (torque) 0.820 / 0.53.
- **RUL at real speed:** median error 18 %; 80 % range covers the truth 76 % of the time (synthetic).
- **End-to-end smoke test** (Docker stack over HTTPS): AI warning 44 s after degradation starts, first plant-limit
  alert at 267 s, failure at 302 s: ≈ 134 extra days of warning at real speed.
- **New machine types** (emulated, Modbus and IoT Core): AI alert after 42-47 s, ISO vibration limit after 366 s.
- **Load test:** 400 simulated pumps scored by one scorer process on one laptop, 387.8 health rows/s stored,
  5.8 s median delay (batched scoring).

---

## 10. Security

- **Login and roles:** viewer (read), operator (+ control machines, acknowledge alerts), admin (+ configure machines,
  connections, training, twins, users). Checked on every API route and on the WebSocket.
- **Sessions:** signed HttpOnly SameSite cookies (Secure over HTTPS) or Bearer tokens for scripts; 5 failed logins
  lock the address out (30 s up to 15 min). Changing a role or password ends that user's sessions.
- **Users** in the database with scrypt password hashes; admin Users page; everyone can change their own password.
- **HTTPS** in the Docker stack (self-signed certificate created on first start; HTTP redirects).
- **OPC UA security:** Sign or Sign & Encrypt (Basic256Sha256, Aes128_Sha256_RsaOaep, Aes256_Sha256_RsaPss) with user
  name/password per connection; servers can refuse unencrypted or anonymous sessions; in the stack a client
  certificate is trusted only after an admin approves it (`npm run opcua:trust`). Stored passwords are never
  returned by the API.

---

## 11. Engineering quality

- **Tests:** 267 unit tests (simulator 10, backend 122, Pi agent 6, frontend 88, Python 41) covering physics,
  merging, scoring and batching, alerts, auth, retention, OPC UA security and certificate trust, notifications, the
  twin pipeline, RUL, and the UI (login, roles, wizard, alerts, twin parts).
- **Browser tests:** Playwright suite in the installed Edge clicks through the whole demo.
- **Smoke test** (`npm run smoke`): degrades M1 to failure and checks the AI warns before the plant alarm.
- **Load test** (`scripts/loadtest.ts`): 25-400 machines.
- **CI:** GitHub Actions on every push: type checks and tests per package, Python tests, production frontend build,
  and the whole Docker stack end to end over HTTPS with the smoke test.
- **Deployment:** a Dockerfile per service, `npm run stack`, health checks, nginx as same-origin HTTPS proxy, models
  and OPC UA certificates kept in volumes.
- **Data retention:** optional, deletes old per-second data in small batches, keeps the 10-minute history longer;
  System page shows storage per table.

---

## 12. How to run it

**Docker (whole stack):**
```bash
cp .env.example .env        # set AUTH_ADMIN_PASSWORD
npm run stack               # Postgres, simulators, Pi agent, scorer, backend, nginx + UI → https://localhost:8443
```

**Local development:**
```bash
npm install && npm --prefix simulator install && npm --prefix backend install && npm --prefix frontend install && npm --prefix pi-agent install
cd ml && python -m venv .venv && .venv/Scripts/pip install -r requirements-dev.txt && cd ..
npm run db      # Postgres in Docker
npm run dev     # motor simulator, simulated Pi, device emulator, backend, scorer, frontend → http://localhost:5173
npm run setup   # once: adds PI1, PCB1, LASER1, LEVEL1
```
New machines start in **learning** mode; after 15 minutes of normal data press **Train model** (Settings tab).
Optional: `npm run twin-gen:install` once, then `npm run twin-gen` for free photo/text → 3D on the GPU.

**Demo flow (≈ 12 min):** log in → fleet → M1: start degrading → AI early warning and amber windings long before the
plant-limit alert → acknowledge → reset → LASER1 or LEVEL1: inject a fault (dirty lens / fogged transducer face) → the
part turns amber/red and the AI warns while the measurement is still right → repair → add a new machine with the
wizard → generate its 3D twin from a photo or a sentence → place its parts.

---

## 13. Development history

| Release | Content |
|---|---|
| Phase 1 | one motor over OPC UA, Isolation Forest health, live dashboard |
| Phase 2 | fleet of 3 machines, model v2 (IF + Mahalanobis), alert engine, evaluation report |
| Phase 2B | UI overhaul, add machines from the UI, Modbus TCP + ifm IoT Core, Raspberry Pi agent |
| v0.8 | interactive 3D twins, device emulator with faults, auto-generated twins, photo → 3D on GPU |
| v1.0 | login and roles, OPC UA security, RUL with 80 % range, email + SMS, Docker + CI |
| v1.1 | RUL at real speed, users in the database, HTTPS, OPC UA certificate trust, 200-machine load test |
| v1.2 | data retention, batched scoring (400 machines), System page, browser tests |
| Dec 2026 | ultrasonic level sensor LEVEL1 with its own 3D twin, faults and model; Raspberry Pi over MQTT (Pi lab page) |

---

## 14. Limitations (honest list)

1. The isotonic health calibration of the pump model uses the **simulator's true wear**; a real plant needs labelled
   run-to-failure histories, or the label-free `linear` mapping.
2. The simulator drifts in **one direction only** (every sensor moves monotonically with one wear variable), which
   flatters per-sensor rules and makes the RUL trend look better than on real equipment.
3. Below ~10-15 % wear the drift is inside sensor noise; no detector sees it.
4. RUL needs a falling trend and history (at real speed at least 2 hours of decline); both 80 % ranges were
   calibrated on synthetic cycles.
5. Machines trained in the app (PI1, PCB1, LASER1, LEVEL1) show distance from normal, not graded remaining life.
6. Mostly **emulated hardware**: only the Raspberry Pi (OPC UA agent or MQTT) runs on real hardware; no real PLC yet.
7. Self-signed certificate, no single sign-on; `npm run dev` runs over plain HTTP.
8. One scorer process handles about 450 machines; retention is off by default (≈ 1 GB/hour at 400 machines).

## 15. Possible next steps

Real run-to-failure data from a plant, a real PLC and real IO-Link sensors (a real ultrasonic level sensor can
publish the same OPC UA nodes as LEVEL1), single sign-on, a real TLS certificate, ONNX models, and multi-site
deployment.

---

## 16. Glossary

| Term | Meaning |
|---|---|
| Digital twin | live virtual copy of a machine, here a 3D model whose parts show the machine's state |
| OPC UA | industrial standard protocol for reading machine data (with security and an address space of nodes) |
| Modbus TCP | older, simple industrial protocol with numbered registers |
| IO-Link / ifm IoT Core | point-to-point sensor link; IoT Core is ifm's HTTP/JSON interface to an IO-Link master |
| Isolation Forest | anomaly detector that isolates unusual points with random trees; few splits = anomalous |
| Mahalanobis distance | distance from the centre of the healthy data that accounts for correlations between sensors |
| σ (sigma) | standard deviation; "4σ" = four standard deviations away from normal |
| RUL | remaining useful life: estimated time until health reaches 0 |
| Conformal prediction | method to build ranges that cover the truth at a chosen rate (here 80 %) |
| Hysteresis | different raise and clear thresholds so an alarm does not flap at the boundary |
| Plant limit | fixed per-sensor alarm limit used in plants today |
| Ring-down | how long an ultrasonic transducer keeps vibrating after a pulse; grows as it ages |
