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
comes from the Pi or the model. The publisher also accepts a Pi's own Python publisher with the same field names.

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
