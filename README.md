<div align="center">

<img src="docs/banner.svg" alt="Predict-Twin: the AI warns months before the machine fails" width="100%"/>

[![CI](https://github.com/theonlyoneH/Predict-Twin/actions/workflows/ci.yml/badge.svg)](https://github.com/theonlyoneH/Predict-Twin/actions/workflows/ci.yml)
![version](https://img.shields.io/badge/version-v1.2-7c3aed?style=flat-square)
![tests](https://img.shields.io/badge/tests-230%20passing-22c55e?style=flat-square)
![smoke](https://img.shields.io/badge/end--to--end-passing-22c55e?style=flat-square)
![load](https://img.shields.io/badge/load%20test-200%20machines-0891b2?style=flat-square)

![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-339933?style=flat-square&logo=nodedotjs&logoColor=white)
![React](https://img.shields.io/badge/React-20232A?style=flat-square&logo=react&logoColor=61DAFB)
![three.js](https://img.shields.io/badge/three.js-000000?style=flat-square&logo=threedotjs&logoColor=white)
![Python](https://img.shields.io/badge/Python%203.11-3776AB?style=flat-square&logo=python&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-009688?style=flat-square&logo=fastapi&logoColor=white)
![scikit-learn](https://img.shields.io/badge/scikit--learn-F7931E?style=flat-square&logo=scikitlearn&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-4169E1?style=flat-square&logo=postgresql&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-2496ED?style=flat-square&logo=docker&logoColor=white)
![OPC UA](https://img.shields.io/badge/OPC%20UA-Modbus%20%C2%B7%20IO--Link-475569?style=flat-square)

**[Quick start](#-quick-start)** ·
**[How it works](#-how-it-works)** ·
**[Results](#-results)** ·
**[Add a machine](#-adding-a-machine-any-sensors)** ·
**[3D twins](#-digital-twins-generated-automatically-or-bring-your-own-model)** ·
**[API](#-backend-api)** ·
**[Report](REPORT.md)** ·
**[Demo script](DEMO.md)**

</div>

---

> **Predict-Twin** reads machines over **OPC UA**, **Modbus TCP** or the **ifm IoT Core** interface of IO-Link
> masters, scores every machine every 5 s with an **Isolation Forest + Mahalanobis** model, raises alerts, estimates
> **remaining useful life**, and shows the whole fleet live on a React dashboard with **interactive 3D digital twins**
> whose parts change colour as they deteriorate.

## ⚡ At a glance

<table>
<tr>
<td align="center" width="25%"><h2>~160 days</h2>AI warning before failure<br/><sub>plant limits: 5–16 days</sub></td>
<td align="center" width="25%"><h2>0</h2>false alarms in 26 h<br/><sub>of healthy running</sub></td>
<td align="center" width="25%"><h2>200</h2>machines scored live<br/><sub>on one laptop, 7 s median delay</sub></td>
<td align="center" width="25%"><h2>86 s</h2>text → 3D twin<br/><sub>on a local RTX 5050, free</sub></td>
</tr>
<tr>
<td align="center"><h2>ρ 0.987</h2>health vs. true wear<br/><sub>machine never seen in training</sub></td>
<td align="center"><h2>0.878</h2>ROC-AUC on AI4I 2020<br/><sub>public dataset, healthy rows only</sub></td>
<td align="center"><h2>18 %</h2>median RUL error<br/><sub>at real speed, 10-min history</sub></td>
<td align="center"><h2>230</h2>unit tests<br/><sub>+ Docker end-to-end run in CI</sub></td>
</tr>
</table>

<img src="docs/lead-time.svg" alt="Days of warning before failure for each alarm rule" width="100%"/>

## 🏭 The demo fleet

Out of the box there are five machines, each with its own rotatable 3D twin:

| Machine | What it is | Source |
|---|---|---|
| ⚙️ **M1** | Electric motor (windings, bearing, shaft) | motor simulator, OPC UA `:4840` |
| 🍓 **PI1** | Raspberry Pi 4B, laid out from the official drawing: USB 3.0/2.0, Gigabit Ethernet, USB-C power, 2× micro-HDMI, audio, GPIO, CSI/DSI, microSD; the board glows amber → red around the SoC as the CPU heats up (amber ≥ 70 °C, red ≥ 78 °C) | Pi agent, real board or simulated, OPC UA `:4842` |
| 🔌 **PCB1** | Sensor PCB (MCU + 3.3 V regulator) with an I2C temperature/humidity sensor attached | device emulator, OPC UA `:4843` |
| 🔦 **LASER1** | Fixed laser distance sensor (lens, laser diode, electronics) with a steady beam onto a target 500 mm away | device emulator, OPC UA `:4843` |
| 🛢️ **LEVEL1** | Ultrasonic level sensor on a 2 m process tank (transducer face, piezo transducer, tank, electronics): cut-away tank whose liquid follows the measured level, pulses and echoes animated | device emulator, OPC UA `:4843` |

On each machine's Overview: drag to rotate the twin, scroll to zoom, click a part to see its readings, and (simulated
machines) **inject a fault**: break the Pi's fan, fail the PCB's regulator, get the laser's lens dirty, fog the level sensor's face. Then watch the
part change colour as the AI picks it up.

## 🧭 How it works

<img src="docs/pipeline.svg" alt="Data flow: machines to backend to scorer, database and live dashboard" width="100%"/>

### Architecture

```mermaid
flowchart LR
    subgraph SRC["🏭 Machines"]
        SIM["⚙️ Motor simulator<br/>OPC UA :4840"]
        PI["🍓 Pi agent<br/>OPC UA :4842"]
        DEV["🔌 PCB + 🔦 laser + 🛢️ level<br/>OPC UA :4843"]
        ANY["Modbus TCP<br/>ifm IoT Core"]
    end

    subgraph BE["🟣 Backend · Node :4000"]
        FM["FleetManager<br/>one driver per connection"]
        MG["Merger<br/>1 row / s / machine"]
        ING["Ingestor<br/>bulk insert"]
        RB["Ring buffer<br/>5-min window"]
        SW["Scoring worker<br/>every 5 s · pool of 4"]
        AE["Alert engine<br/>AI · plant limits · system"]
        API["REST + WebSocket<br/>auth · roles"]
    end

    subgraph ML["🧠 Scorer · FastAPI :8000"]
        IF["Isolation Forest<br/>early warning"]
        MD["Mahalanobis<br/>graded health"]
        RUL["RUL + 80 % range"]
    end

    DB[("🗄️ PostgreSQL<br/>readings · health_scores<br/>health_history · alerts · users")]
    UI["🖥️ React dashboard<br/>fleet · 3D twins · alerts"]
    NOTE["📣 webhook · email · SMS"]
    TG["🎨 twin-gen :8100<br/>photo / text → 3D on GPU"]

    SIM & PI & DEV & ANY --> FM --> MG
    MG --> ING --> DB
    MG --> RB --> SW -- "POST /score" --> ML
    ML -- "health · risk · why · RUL" --> SW
    SW --> DB
    SW --> AE
    MG --> AE
    AE --> DB
    AE --> NOTE
    DB --> API
    API <-- "HTTPS · wss" --> UI
    TG -. ".glb" .-> API
```

### One scoring cycle

```mermaid
sequenceDiagram
    autonumber
    participant M as 🏭 Machine
    participant B as 🟣 Backend
    participant S as 🧠 Scorer
    participant D as 🗄️ Postgres
    participant U as 🖥️ Dashboard

    loop every second
        M->>B: sensor values (OPC UA / Modbus / IoT Core)
        B->>D: bulk insert readings
        B-->>U: WS "reading"
        B->>B: plant-limit rules (hysteresis)
    end
    loop every 5 s per machine (max 4 in flight)
        B->>S: POST /score (last 5 min + 10-min health history)
        S->>S: scale → IF + Mahalanobis → 30 s median
        S-->>B: health %, risk, contributions, σ per sensor, RUL
        B->>D: health_scores (+ 10-min health_history)
        B-->>U: WS "health" → twin parts recolour
        alt health < 80 % for 10 s
            B->>D: raise AI_EARLY_WARNING
            B-->>U: WS "alert" → toast
            B-)B: webhook · email · SMS
        end
    end
```

### Machine life cycle

```mermaid
stateDiagram-v2
    direction LR
    [*] --> Learning: machine added
    Learning --> Healthy: Train model<br/>(own healthy data)
    Healthy --> Warning: AI early warning<br/>health < 80 %
    Warning --> Critical: health < 40 %<br/>or risk > 60 %
    Critical --> Failed: plant limits trip
    Warning --> Healthy: recovers > 85 %
    Failed --> Healthy: Reset<br/>(alerts auto-resolve)
    Critical --> Healthy: maintenance / reset
```

### Alert life cycle

```mermaid
stateDiagram-v2
    direction LR
    [*] --> Active: rule holds 5-10 s
    Active --> Acknowledged: operator acks
    Active --> Resolved: condition clears for 30 s
    Acknowledged --> Resolved: condition clears / operator resolves
    Resolved --> [*]
```

### The model

```mermaid
flowchart LR
    X["sensor window<br/>(5 min)"] --> SC["standard scaling<br/>healthy baseline"]
    SC --> IF["🌲 Isolation Forest<br/>200 trees"]
    SC --> MH["📐 Mahalanobis d²<br/>Ledoit-Wolf covariance"]
    IF --> EW["early warning<br/>if_health < 80 %"]
    MH --> ISO["isotonic map<br/>distance → wear"]
    ISO --> H["health %"]
    MH --> C["contributions<br/>why is it unhealthy?"]
    SC --> SG["σ per sensor<br/>→ 3D twin colours"]
    H --> R["failure risk<br/>EWMA + slope"]
    H --> RL["RUL<br/>trend fit + conformal 80 % range"]
```

Why two signals: the IF score saturates once the machine is clearly abnormal (~25 % wear), so it makes a good alarm
but not a gauge. The Mahalanobis index keeps growing with wear and gives the graded health and the RUL trend.

<details>
<summary><b>📜 Classic ASCII diagram (for terminals)</b></summary>

```
                         ┌──────────────────────────── backend (Node, :4000) ─────────────────────────────┐
simulator (:4840)        │                                                                                 │
OPC UA server   ──OPC UA─▶ OPC client ─▶ Merger ─┬─▶ Ingestor ──bulk insert──▶ PostgreSQL (:5432)          │
M1, M2, M3               │  (1 session,  1 row/  ├─▶ ring buffer ─▶ scoring worker ──POST /score──▶ scorer   │
 4 sensors each          │   all machines) s/mach├─▶ alert engine (thresholds)  │   every 5 s       (FastAPI │
 Mode / SpeedFactor ◀────│  writes, Reset()      │                             ▼                   :8000)   │
 Reset() / Sim.Wear      │                       │          health_scores ◀─ results ──▶ alert engine (AI)  │
                         │  REST /api/...  ◀────────────────── alerts ◀────────────────────┘                │
                         │  WS   /ws  ──── reading · status · health · alert ──────▶ React dashboard (:5173) │
                         └─────────────────────────────────────────────────────────────────────────────────┘
ml/: collect.py → generate_dataset.py → train_v2.ipynb → models/model_v2.joblib → evaluate.py → reports/eval_v2.md

Other data sources (one driver per connection, any sensor set per machine):
  pi-agent (:4840 on the Pi, :4842 simulated) ──OPC UA──▶  ┐
  device emulator PCB1 + LASER1 (:4843)    ──OPC UA──▶   ├─ backend FleetManager ─▶ same pipeline as above
  any Modbus TCP / ifm IoT Core device     ──────────▶   ┘   (new machines: learn baseline → Train → scored)
```

</details>

## 🚀 Quick start

**Option A: the whole stack in Docker** (no Node or Python needed on the machine):

```bash
cp .env.example .env    # set AUTH_ADMIN_PASSWORD (and optionally operator/viewer passwords, SMTP, Twilio)
npm run stack           # builds and starts Postgres, simulators, Pi agent, scorer, backend, nginx + UI
                        # -> https://localhost:8443 (self-signed: accept once; :8080 redirects; log in as admin)
npm run stack:logs      # follow the logs;  npm run stack:down to stop
```

**Option B: local development** (Docker Desktop for Postgres, Node.js ≥ 20, Python 3.11):

```bash
# one-off setup
npm install                                   # root dev runner (concurrently)
npm --prefix simulator install && npm --prefix backend install && npm --prefix frontend install && npm --prefix pi-agent install
cd ml && python -m venv .venv && .venv/Scripts/pip install -r requirements-dev.txt && cd ..   # macOS/Linux: .venv/bin/pip

# every time
npm run db      # Postgres in Docker (schema + M1 created on first start; the backend applies migrations)
npm run dev     # motor simulator, simulated Pi, PCB/laser emulator, backend, scorer, frontend  ->  http://localhost:5173
npm run setup   # once, with the stack running: adds PI1, PCB1, LASER1, LEVEL1 (removes the old M2/M3/LIDAR1/ifm demo machines)
npm test        # vitest (simulator, backend, pi-agent, frontend) + pytest (ml)
npm run smoke   # end-to-end check against the running stack (~7 min); with login on: PT_PASSWORD=... npm run smoke
```

Free ports needed: 5432 (Postgres), 4840/4842/4843 (OPC UA), 4000 (API), 5173 (frontend), 8000 (scorer).
Port 5432 taken by a local Postgres? `echo PG_PORT=5433 > .env`, then set `DATABASE_URL` in `backend/.env` and
`DATABASE_URL_PY` in `ml/.env` to port 5433.

The photo/text → 3D generator needs the host GPU and stays outside Docker (`npm run twin-gen`).

## 📊 Results

Model v2, trained on data collected **through the real pipeline** (`ml/train_v2.ipynb`, `ml/reports/eval_v2.md`).
Test machine **M3 was never seen in training**.

**Lead time** (rule must hold for 10 s; real-time days = wall-clock lead × speed factor):

| Alarm rule | Fires at wear (23 cycles) | Days before failure (mean ± std) | False alarms / hour (26 h healthy) |
|---|---|---|---|
| 🟦 **AI early warning** (IF health < 80 %) | **0.15 ± 0.02** | **163 ± 26** | **0** |
| 🟪 MD graded health < 80 % (v2) | 0.22 ± 0.01 | 149 ± 23 | 0 |
| ⬜ best smoothed 3σ rule (rpm / current) | 0.11 ± 0.03 | 170 ± 26 | 0.08-0.17 |
| ⬜ best raw 3σ rule (current) | 0.26 ± 0.03 | 141 ± 21 | 0 |
| 🟧 temperature > 75 °C (plant limit) | 0.92 ± 0.01 | 16 ± 4 | 0 |
| 🟧 current > 15 A | 0.95 ± 0.03 | 11 ± 5 | 0 |
| 🟧 vibration > 7.1 mm/s (ISO 10816) | 0.98 ± 0.01 | 5 ± 2 | 0 |

* On the 3 held-out pipeline cycles (M3, 0.7× wear rate) the AI warning fires at 12 % wear, **≈ 228 days** before
  failure, vs 24 days for the first plant limit.
* **Graded health:** Spearman ρ between health and (1 − wear): **v2 0.987** vs IF 0.914 (pipeline test cycles);
  0.983 vs 0.909 on synthetic cycles.
* **AI4I 2020** (public data, healthy rows only for training): Mahalanobis (v2) on all 5 sensors **ROC-AUC 0.878**,
  PR-AUC 0.52; Isolation Forest 0.851 / 0.41; best single sensor (torque) 0.820 / 0.53.
* **Remaining useful life** at real speed (10-minute health history): median error **18 %**, the 80 % range covers the
  truth **76 %** of the time (REPORT §5.2).
* **End-to-end smoke test** (`npm run smoke`, Docker stack over HTTPS, 9 Dec 2026): AI early warning **44 s** after
  degradation starts, first plant-limit alert at 267 s, failure at 302 s: **≈ 134 days** of extra warning at real speed.
* **Load test** (`scripts/loadtest-results.md`): **400 machines** scored by one scorer process on one laptop,
  387.8 health rows/s stored, **5.8 s median** scoring delay (batched scoring, v1.2).

> **Honest reading:** smoothed per-sensor 3σ rules are as early as the AI warning on this simulator (every sensor
> drifts monotonically), but they raise 0.08-0.17 false alarms per hour on healthy data; the AI warning raised none.

### Results on the new machine types (emulated hardware)

| Machine (protocol) | Fault | AI alert | First plant limit / device flag |
|---|---|---|---|
| VIB1 (Modbus TCP, AL1342 emulator) | bearing wear, ~6 min to failure | health < 80 % at **+42 s** | ISO vibration 7.1 mm/s at +366 s |
| IOT1 (IoT Core JSON emulator) | same bearing | health < 80 % at **+47 s** | ISO vibration 7.1 mm/s at +366 s |

A machine trained only on its own healthy data reports *distance from normal*: health falls quickly once the
machine leaves its normal envelope and is not a graded remaining-life gauge. Graded health (as for the pumps) needs
run-to-failure history to calibrate.

## 🗺️ Roadmap so far

```mermaid
timeline
    title Predict-Twin releases
    Phase 1 : One motor over OPC UA : Isolation Forest health : Live dashboard
    Phase 2 : Fleet of 3 machines : Model v2 (IF + Mahalanobis) : Alert engine : Evaluation report
    Phase 2B : UI overhaul : Add machines from the UI : Modbus TCP + ifm IoT Core : Raspberry Pi agent
    v0.8 : Interactive 3D twins : Device emulator with faults : Auto-generated twins : Photo → 3D on GPU
    v1.0 : Login and roles : OPC UA security : RUL with 80 % range : Email + SMS : Docker + CI
    v1.1 : RUL at real speed : Users in the database : HTTPS : OPC UA cert trust : 200-machine load test
    v1.2 : Data retention : Batched scoring, 400 machines : System page : Browser tests
```

<details>
<summary><b>✅ Full feature checklist (v1.2)</b></summary>

| Item | Status |
|---|---|
| 3 machines on one OPC UA server, per-machine seeds / wear rates / start states | ✅ |
| Migration runner, machine registry, `/api/fleet` | ✅ |
| Data collected **through the real pipeline** (unattended `collect.py`), machine-level hold-out | ✅ |
| Model v2: IF early warning + Mahalanobis graded health, contributions, risk v2, TTF estimate | ✅ |
| Live scoring loop → `health_scores` (1 Hz per machine), survives scorer and backend restarts | ✅ |
| Alert engine (AI, plant limits, system), acknowledge / resolve / auto-resolve, webhook | ✅ |
| Fleet page, machine page, digital twin, health chart with alert markers, alerts page, toasts | ✅ |
| Evaluation report (lead time over 20+ cycles, false alarms per hour, Spearman ρ, AI4I) | ✅ |
| Tests: 261 unit tests (simulator 10, backend 122, pi-agent 4, frontend 84, Python 41) + Playwright browser suite (installed Edge) + end-to-end smoke test (passed, 9 Dec 2026, Docker stack over HTTPS) + load test (400 machines) | ✅ |
| **Phase 2B:** UI/UX overhaul (sidebar, back button, tabs, events timeline, CSV, bulk alert actions) | ✅ |
| **Phase 2B:** add/edit/delete machines from the UI, any sensors, OPC UA / Modbus TCP / ifm IoT Core | ✅ |
| **Phase 2B:** Raspberry Pi 4B agent + load-aware model | ✅ |
| **v0.8:** interactive 3D twins (motor, Pi 4B, sensor PCB, laser sensor), device emulator with fault switches (replaces the ifm emulator) | ✅ |
| **v0.8:** auto-generated twins from any sensor list, `.glb` upload, photo → 3D on your own GPU (`twin-gen`), optional Meshy API | ✅ |
| **v1.0:** login with viewer / operator / admin roles (API + WebSocket), OPC UA Sign/SignAndEncrypt + user login | ✅ |
| **v1.0:** remaining useful life with an 80 % range (`ml/predict_twin_ml/rul.py`), evaluated in `eval_v2.md` | ✅ |
| **v1.0:** email (SMTP) and SMS (Twilio) alerts next to the webhook | ✅ |
| **v1.0:** Dockerfiles for every service, `npm run stack`, GitHub Actions CI with an end-to-end run | ✅ |
| **v1.0:** text → 3D on your GPU, twin step in the add-machine wizard, light fleet previews | ✅ |
| **v1.1:** remaining useful life at real speed from a 10-minute health history, long-term health chart | ✅ |
| **v1.1:** users in the database (Users and Account pages), HTTPS for the Docker stack, explicit OPC UA certificate trust | ✅ |
| **v1.1:** load test: 200 machines scored on one laptop, 7 s median delay (`scripts/loadtest-results.md`) | ✅ |
| **v1.2:** data retention (off by default) and an admin System page with storage per table | ✅ |
| **v1.2:** batched scoring: 400 machines on one scorer process, 5.8 s median delay; `SCORER_WORKERS` | ✅ |
| **v1.2:** browser tests (`frontend/e2e/`, Playwright in the installed Edge) covering the whole demo | ✅ |
| ONNX scoring in Node | ✗ not planned: see [REPORT.md](REPORT.md) §8 |

</details>

### Tests

```mermaid
pie showData
    title 230 unit tests
    "backend (vitest)" : 109
    "frontend (vitest + Testing Library)" : 72
    "ml (pytest)" : 35
    "simulator (vitest)" : 10
    "pi-agent (vitest)" : 4
```

CI (GitHub Actions) runs 6 jobs on every push: type checks + tests per package, Python tests, a production frontend
build, and the **whole Docker stack end to end** (HTTPS, login, smoke test: AI warning before the plant alarm).

## 🔐 Security

* **Login** is on as soon as `AUTH_ADMIN_PASSWORD` is set (Docker requires it). Roles: **viewer** (read), **operator**
  (+ control machines, acknowledge/resolve alerts), **admin** (+ add/edit machines and connections, train, twins, users).
* **Users live in the database** with scrypt password hashes; admins manage them on the **Users** page, everyone can
  change their own password on **Account**. Changing a role or password ends that user's sessions. `.env` users are
  copied in at start and stay managed in `.env`.
* Sessions are signed HttpOnly SameSite cookies (Secure over HTTPS); scripts get a Bearer token from
  `POST /api/auth/login`. The API and the WebSocket refuse requests without a session; 5 failed logins lock the
  address out for 30 s and up to 15 min.
* **HTTPS:** the Docker stack serves https://localhost:8443 with a self-signed certificate made on first start
  (`TLS_HOSTS` adds names / IPs); http://localhost:8080 redirects. Use a real certificate on a plant network.
* **OPC UA:** each connection can use **Sign** or **Sign & encrypt** (Basic256Sha256, Aes128_Sha256_RsaOaep,
  Aes256_Sha256_RsaPss) and a user name/password (never returned by the API). In the stack the OPC UA servers trust a
  client certificate only after an admin approves it once (`npm run opcua:trust`). The simulators, device emulator and
  Pi agent accept `OPCUA_ALLOW_INSECURE=false` and `OPCUA_USER` / `OPCUA_PASSWORD`.

## ➕ Adding a machine (any sensors)

**Machines → + Add machine** walks through four steps:

```mermaid
flowchart LR
    A["1️⃣ Type<br/>motor · Pi · PCB · laser · level · custom"] --> B["2️⃣ Name & connection<br/>OPC UA · Modbus · IoT Core<br/>Test connection"]
    B --> C["3️⃣ Sensors<br/>preset list · Browse server<br/>limits · use in model"]
    C --> D["4️⃣ Review & create<br/>read at once, no restart"]
    D --> E(["📚 learning"])
    E -- "Train model" --> F(["🟢 scored"])
```

1. **Type**: Electric motor, Raspberry Pi 4B, Sensor PCB, Laser distance sensor, Ultrasonic level sensor, or Custom (any OPC UA / Modbus TCP / ifm IoT Core device).
   A type is a template (`backend/profiles/*.json`): a preset sensor list, the twin diagram and the model recipe.
2. **Name & connection**: pick an existing connection or create one: an OPC UA endpoint, a Modbus TCP host/port/unit,
   or an IoT Core URL. **Test connection** shows what the device answers. For pumps on the simulator you can tick
   *Create a new simulated pump* (the simulator adds it live through `Simulator.AddMachine`).
3. **Sensors**: edit the preset list or add your own. Each sensor has a key, label, unit, where to read it
   (OPC UA NodeId · Modbus table/register/type/bit field/scale · IO-Link port/bit offset/length/signed/scale),
   an optional alarm limit with a clear value (hysteresis), *value* or *flag (0/1)*, and *use in model*.
   For OPC UA, **Browse server** walks the address space; click a value to add it.
4. **Review & create**. The machine is read immediately, without a restart.

A new machine starts in **learning** mode: plant-limit and flag alerts work at once; health, risk and AI alerts start
after **Train model** (Settings tab), which learns its normal behaviour from its own healthy data (no failure
examples needed: Isolation Forest + Mahalanobis with an envelope mapping). Edit, disable or delete machines from
their Settings tab or the Machines page.

| Device | How it is read | Notes |
|---|---|---|
| Predict-Twin simulator | OPC UA `opc.tcp://localhost:4840/UA/PredictTwin` | pumps M1-M3 + any you add |
| Raspberry Pi 4B | OPC UA from `pi-agent` on the Pi (`:4840`) | see [pi-agent/README.md](pi-agent/README.md); `npm --prefix pi-agent run simulate` = simulated Pi on `:4842` |
| Sensor PCB, laser sensor | OPC UA from the device emulator (`:4843`) | or any board/sensor publishing the same NodeIds |
| ifm AL1342 (8-port IO-Link master) | **Modbus TCP** (Custom type) | register addresses from the AL1342 manual, bit layouts from each sensor's IODD |
| ifm AL1350 / AL1352 and other IoT Core masters | **HTTP/JSON** `getdatamulti` on `/iolinkmaster/port[n]/iolinkdevice/pdin` | bit offsets per IODD |
| ifm SolutionBlock (AL15xx), PLCs, other OPC UA servers | OPC UA | browse and click the values |

The **device emulator** (`npm --prefix simulator run sim:devices`, started by `npm run dev`) serves PCB1 and LASER1
over OPC UA on `:4843`. Faults are switched on from the machine's Overview or Settings tab (or by writing the
`<name>.Sim.*` Boolean nodes) and develop over ~4 minutes; switching back recovers in ~10 s. PCB1 and LASER1 start in
learning mode: after 15 min of normal data press **Train model** in Settings.

### 🍓 Raspberry Pi 4B

The Pi publishes CPU temperature, load, load average, clock, core voltage, memory, SD usage and the firmware's
under-voltage / frequency-capped / throttled / soft-temperature-limit flags. Its model is **load-aware**: it learns
the temperature the Pi should have for its load (polynomial fit of temperature on load and clock) and scores the
**excess temperature** together with load and clock, so a busy Pi is normal and a Pi that is hot *for its load*
(broken fan, dust, blocked airflow) is not. Throttling and under-voltage raise rule alerts straight from the flags.
On a simulated Pi the Settings tab has **Break the fan**, **Use a weak charger** and a load selector.

### 📡 Raspberry Pi over MQTT (Pi lab page)

A second way to watch a **real** Pi 4B, without OPC UA: the Pi publishes its state to an MQTT broker and the
**Pi lab** page (`/pi-lab`, open it by URL) shows it live: 3D twin (with a *no fan* option), charts, network
interfaces, USB devices, top processes and the Isolation Forest score of the Pi model.

1. Run an MQTT broker the laptop and the Pi can both reach, e.g. Mosquitto on port 1883 **with a user and
   password** (don't open an anonymous broker on a shared network).
2. On the Pi: `BROKER=<laptop-ip> MQTT_USER=… MQTT_PASSWORD=… ./install-mqtt.sh` installs the publisher as the
   `predict-twin-mqtt` service (or run it once: `npm run mqtt -- --url mqtt://<laptop-ip>:1883 --user … --password …`).
   It sends `pi/<hostname>/state` (JSON) every second, plus `cpu_temp`, `cpu_load`, `cpu_freq`, `mem_used` as plain numbers.
3. On `/pi-lab` enter the broker URL and the topic `pi/+/state` (role *state*) and connect. The page locks onto the
   first Pi that sends and ignores others. A Pi's own Python publisher with the same field names works too.
4. **Train on this Pi** (admin): record a healthy baseline (run `baseline.sh` on the Pi meanwhile, at least 5 min),
   then train; the model is saved as `PILAB-<hostname>` so "normal" means *this* Pi (case, fan or no fan).

Every value on the page comes from the Pi or from the model; nothing is made up. The broker settings live in memory
only (start-up default: `PI_LAB_MQTT_URL`, `PI_LAB_MQTT_USER`, `PI_LAB_MQTT_PASSWORD`, `PI_LAB_MQTT_TOPIC` in
`backend/.env`); the password is never returned by the API. Admins change the broker and train; viewers can watch.

Fault experiments: `node scripts/pi-fan-experiment.mjs PI1` (simulated Pi: uses the knobs; real Pi: tells you when to
unplug the fan) reports when the AI warned versus when the Pi's own soft-temperature-limit / throttle flags fired.
The baseline must cover every load level rising *and* falling (temperature lags load by minutes), which is why the
model also uses the 5-minute load average and `baseline.sh` runs two rounds.

## 🎨 Digital twins: generated automatically, or bring your own model

Every machine gets a 3D twin. The four demo types have hand-built models; **any other machine gets one generated
automatically** the moment it is created, and anyone can replace it from **Settings → Digital twin**:

```mermaid
flowchart LR
    S["📋 sensor list"] -- "classify key · label · unit" --> P["🧩 parts<br/>thermal · bearing · drive · pressure<br/>electrical · environment · controller"]
    P --> PROC["🏗️ procedural 3D machine<br/>one module per part"]
    U["📦 .glb upload<br/>CAD · Sketchfab · any generator"] --> OWN["🖼️ your 3D model<br/>+ a marker per part"]
    PH["📷 photo / ✍️ text"] -- "twin-gen on your GPU (free)<br/>or Meshy API" --> OWN
    PROC --> COL["🌈 colours from σ deviation,<br/>plant limits and flags"]
    OWN --> COL
```

* **From sensors** (default, offline): sensors are grouped into parts (thermal, bearing & vibration, drive & shaft,
  pressure & flow, electrical, environment, measurement, controller & status) and each part becomes a module
  (heatsink, motor, tank, cabinet, sensor head …) on a common base. It follows the sensor list when you edit it.
* **Upload 3D model**: any `.glb` up to 60 MB. Free/online sources: [Hunyuan3D-2](https://huggingface.co/spaces/tencent/Hunyuan3D-2)
  (photo → 3D), [TRELLIS](https://github.com/microsoft/TRELLIS), [Meshy](https://www.meshy.ai), [Tripo](https://www.tripo3d.ai),
  [Hyper3D Rodin](https://hyper3d.ai), the manufacturer's CAD (STEP → .glb in FreeCAD/Blender) or Sketchfab.
* **Generate with AI → Your GPU · free**: photo or text → 3D on your own NVIDIA GPU (6 GB+) with Hunyuan3D-2mini
  (+ SD-Turbo for text). Once: `npm run twin-gen:install`; then keep `npm run twin-gen` running next to `npm run dev`.
  See [twin-gen/README.md](twin-gen/README.md).
* **Generate with AI → Meshy · paid**: set `MESHY_API_KEY` in `backend/.env` and type a description or add a photo.
* **Parts**: rename, regroup sensors, add parts, then *Place on model* and click where each part is. Colours come
  from the same σ deviations, plant limits and flags as the built-in twins. *Use the built-in … model* switches back.

Twin colours: **< 2σ** normal · **2-4σ** deviating · **≥ 4σ** abnormal.

API: `GET/PUT /api/machines/:id/twin`, `POST …/twin/auto`, `POST …/twin/use`, `POST|GET|DELETE …/twin/model`,
`POST …/twin/generate`. Models are stored under `backend/data/twins/<machineId>/`.

## 🔌 Backend API

<details>
<summary><b>All endpoints</b></summary>

| Method | Path | Notes |
|---|---|---|
| POST | `/api/auth/login` `{username, password}` · `/api/auth/logout` · GET `/api/auth/me` | session cookie + Bearer token; every other route needs a session when auth is on (role per route: GET = viewer, control/ack = operator, rest = admin) |
| POST | `/api/auth/password` | change your own password |
| GET/POST/PATCH/DELETE | `/api/users` | admin: list, add, change role, set password, remove |
| GET | `/api/status` | OPC connection, per-machine status, scorer `up`/`down` |
| GET | `/api/fleet` | per machine: availability, mode, latest reading, latest health, open-alert count + highest severity |
| GET | `/api/machines` | machines + live status |
| GET | `/api/machines/:id/readings?from&to&limit&bucket` | raw, or downsampled with `bucket` ∈ 1s, 5s, 10s, 30s, 1m, 5m, 15m |
| GET | `/api/machines/:id/latest` | newest reading |
| GET | `/api/machines/:id/health/latest` | newest health row (incl. `ttfRealS` = RUL estimate, `rulLowS` / `rulHighS` = 80 % range, `rulSource`) |
| GET | `/api/machines/:id/health?from&to&limit&bucket` | raw health rows, or buckets (avg/min health, max risk, any early warning) |
| GET | `/api/machines/:id/health/history` | 10-minute mean / lowest health since the last reset (long-term chart, real-speed RUL) |
| GET | `/api/machines/:id/alerts?from&to` | alerts overlapping the range (chart markers) |
| POST | `/api/machines/:id/mode` · `/speed` · `/reset` | simulator control (reset also resolves the machine's alerts) |
| GET | `/api/alerts?status=active,acknowledged&machineId&limit` | alert list |
| POST | `/api/alerts/:id/ack` `{ "by": "operator" }` · `/api/alerts/:id/resolve` | 409 if already resolved |
| GET | `/api/config/limits` | plant limits + AI thresholds (pump defaults) |
| GET/POST | `/api/machines` · PATCH/DELETE `/api/machines/:id` · GET `/api/machines/:id/config` | configurable machines and their sensors |
| GET/POST | `/api/machines/:id/model` · `/api/machines/:id/train` | learning progress; train on the machine's healthy data |
| POST | `/api/machines/:id/knob` `{key, value}` | simulated machines' knobs (simulated Pi: fanOk, targetLoad, underVoltage) |
| GET | `/api/machines/:id/events` | timeline: resets, mode changes, connection changes, model trained, alerts |
| GET | `/api/profiles` | machine templates |
| GET/POST/PATCH/DELETE | `/api/connections` · POST `/api/connections/test` · GET `/api/connections/:id/browse?nodeId=` | data sources |
| GET/PUT · POST | `/api/pi-lab/mqtt` · `/api/pi-lab/score` · `/api/pi-lab/baseline` · `/api/pi-lab/train` | Pi lab: MQTT broker and topics, live Pi state, score, record a baseline, train this Pi's model |
| GET/PUT/POST/DELETE | `/api/machines/:id/twin` · `/twin/auto` · `/twin/use` · `/twin/model` · `/twin/generate` · `/twin/thumbnail` | digital twin: parts, 3D model upload/download, photo/text → 3D jobs, fleet preview |
| WS | `/ws` | `reading`, `status`, `health`, `alert` messages, each with `machineId` |

</details>

### 🚨 Alert rules

| Rule | Source | Severity | Raise | Clear (hysteresis) |
|---|---|---|---|---|
| `AI_EARLY_WARNING` | 🧠 AI | 🟡 warning | IF health < 80 % for 10 s | not for 30 s |
| `AI_HEALTH_LOW` | 🧠 AI | 🟡 warning | health < 80 % for 10 s | > 85 % for 30 s |
| `AI_HEALTH_CRITICAL` | 🧠 AI | 🔴 critical | health < 40 % for 5 s | > 50 % for 30 s |
| `AI_RISK_HIGH` | 🧠 AI | 🔴 critical | risk > 60 % for 5 s | < 45 % for 30 s |
| `TH_TEMP` / `TH_VIB` / `TH_CURRENT` / `TH_RPM` | 🏭 plant limit | 🟡 warning | > 75 °C / > 7.1 mm/s / > 15 A / < 1445 rpm for 5 s | < 73 / < 6.8 / < 14.7 / > 1448 for 30 s |
| `SYS_STALE` | ⚙️ system | 🟡 warning | no reading for 10 s while OPC is connected | reading received |
| `SYS_SCORER_DOWN` | ⚙️ system | 🟡 warning | scorer unreachable for 30 s | scorer up |

At most one open alert per (machine, rule); open alerts are reloaded on restart; a machine reset resolves all of its
alerts with reason `reset`. Raised alerts go to the dashboard, an optional webhook, email (SMTP) and SMS (Twilio).

## ⚙️ Configuration

<details>
<summary><b>Environment variables per service</b></summary>

| Service | Variable | Default | Meaning |
|---|---|---|---|
| simulator | `OPCUA_PORT` | 4840 | OPC UA port |
| | `TICK_MS` | 1000 | sensor update period |
| | `SPEED_FACTOR` | 51840 | wear-time multiplier for all machines (51840 ≈ 6 months of wear in 5 min) |
| | `MACHINES_FILE` | `machines.json` | machine list |
| backend | `PORT` | 4000 | REST + WebSocket |
| | `DATABASE_URL` | `postgres://predict:predict@localhost:5432/predict_twin` | |
| | `MIGRATE_ON_START` | true | apply `db/migrations` on start (`npm run migrate` does it by hand) |
| | `INGEST_FLUSH_MS` | 1500 | bulk-insert period |
| | `SCORER_URL` | `http://localhost:8000` | scoring service |
| | `SCORE_INTERVAL_MS` / `SCORE_WINDOW_S` / `SCORE_MIN_ROWS` / `SCORE_TIMEOUT_MS` | 5000 / 300 / 30 / 4000 | scoring loop |
| | `SCORE_CONCURRENCY` | 4 | most /score requests in flight at once |
| | `TWIN_GEN_URL` | `http://localhost:8100` | local photo/text → 3D generator (`npm run twin-gen`) |
| | `MESHY_API_KEY` | — | enables *Generate with AI* via Meshy (text/photo → 3D) |
| | `TWIN_DIR` / `TWIN_MAX_MB` | `backend/data/twins` / 60 | where twin models are stored, upload limit |
| | `AUTH_ADMIN_PASSWORD` / `AUTH_OPERATOR_PASSWORD` / `AUTH_VIEWER_PASSWORD` | — | login (off while no admin password is set) |
| | `AUTH_SECRET` / `AUTH_SESSION_HOURS` | random / 12 | session signing key (set it so sessions survive restarts) |
| | `OPCUA_SECURITY_MODE` / `OPCUA_SECURITY_POLICY` / `OPCUA_USER` / `OPCUA_PASSWORD` | None / Basic256Sha256 / – | OPC UA defaults; each connection can override them |
| | `ALERT_WEBHOOK_URL` | — | optional: receives a JSON POST per raised alert |
| | `SMTP_URL` / `ALERT_EMAIL_TO` / `ALERT_EMAIL_MIN_SEVERITY` | — / — / warning | email alerts |
| | `TWILIO_ACCOUNT_SID` / `TWILIO_AUTH_TOKEN` / `TWILIO_FROM` / `ALERT_SMS_TO` | — | SMS alerts (critical by default) |
| | `ALERT_NOTIFY_COOLDOWN_MIN` | 15 | no repeat of the same alert within this time |
| Docker stack (`.env`) | `UI_HTTPS_PORT` / `TLS_HOSTS` / `UI_BIND` | 8443 / – / 127.0.0.1 | HTTPS port, extra certificate names, bind address |
| pi-agent | `MACHINE` / `PORT` / `SIMULATE` | PI1 / 4840 (4842 simulated) / – | see pi-agent/README.md |
| simulators, Pi agent | `OPCUA_ALLOW_INSECURE` / `OPCUA_USER` / `OPCUA_PASSWORD` / `OPCUA_AUTO_ACCEPT_CERTS` | true / – / – / true | OPC UA server security |
| ml | `MODEL_PATH` | `models/model_v2.joblib` | fallback model (per machine: `models/<name>_v2.joblib`; else v1) |
| | `DATABASE_URL_PY` | `postgresql+psycopg2://…:5432/predict_twin` | for `generate_dataset.py --source db` |
| | `BACKEND_URL` | `http://localhost:4000` | for `collect.py` |
| frontend | `BACKEND_URL` | `http://localhost:4000` | Vite proxy target |

Plant alarm limits (and the AI alert thresholds) live in **one file**, `backend/src/alerts/limits.json`, served at
`GET /api/config/limits`. The dashboard and `ml/evaluate.py` read it from there.

</details>

## 🧪 Simulator

`simulator/machines.json`:

| Machine | Seed | Wear rate | Starts | Demo time to failure |
|---|---|---|---|---|
| M1 | 7 | 1.0× | normal | ~5 min |
| M2 | 11 | 1.4× | normal | ~3.6 min |
| M3 | 23 | 0.7× | degrading at 5 % wear | ~7 min |

Each machine `Mx` exposes the Phase 1 node set (M1's NodeIds unchanged): `Mx.Temperature`, `Mx.Vibration`,
`Mx.Current`, `Mx.RPM` (read), `Mx.Mode` and `Mx.SpeedFactor` (read/write), `Mx.Reset()`, and `Mx.Sim.Wear`
(ground truth for labelling only, never a model input). One hidden wear variable `w ∈ [0, 1]` drives every sensor:

```
temp = 55 + 25·w^1.5   vib = 1.8 + 6·w²   curr = 12 + 3.5·w   rpm = 1480 − 40·w      (+ noise; failed = erratic)
```

## 🧠 Model v2

Trained on healthy data only; calibrated on run-to-failure cycles of M1 + M2; **tested on M3**, which it never saw.

<details>
<summary><b>Model outputs in detail</b></summary>

| Output | How |
|---|---|
| `anomaly_score`, `if_health`, `early_warning` | Isolation Forest (200 trees) on scaled sensors; v1 mapping (median healthy → 100 %, p99 failed → 0 %), 30 s median; warning when < 80 % |
| `md_score`, `health_pct` | Mahalanobis distance from the healthy cloud (LedoitWolf covariance), 30 s median. Graded health = isotonic map from distance to wear, fitted on the excess over the healthy envelope (p99.9 of healthy distance) and smoothed into a monotone ramp. Fallback `md_mode="linear"` needs no wear labels |
| `contributions` | each sensor's share of d²: `clip(zᵢ·(Pz)ᵢ, 0) / Σ`, 30 s median |
| `deviation_sigma` | per-sensor `|z|` in σ (digital-twin colours: < 2 normal, 2-4 deviating, ≥ 4 abnormal) |
| `failure_risk` | `EWMA(100 − health, span 60) + max(0, −slope of health in %/min over 2 min)`, at least 25 % while the IF warning is active |
| `ttf_real_s`, `rul_low_s`, `rul_high_s` | remaining useful life: trend fit of health over the last 120 s (demo speed) or over the 10-minute health history (real speed), extrapolated to 0 and scaled by the speed factor, with a split-conformal 80 % range calibrated on held-out cycles |

</details>

### Data and training workflow

```bash
npm run db && npm run dev                                         # pipeline running
cd ml
.venv/Scripts/python collect.py                                   # ~75 min unattended: 40 min healthy + 3 cycles per machine
.venv/Scripts/python generate_dataset.py --source db --machines M1,M2,M3 --test-machine M3 \
    --manifest data/collect_<timestamp>.json                      # only rows from that run
.venv/Scripts/python -m nbconvert --to notebook --execute --inplace train_v2.ipynb   # -> models/model_v2.joblib + PNGs
.venv/Scripts/python evaluate.py                                  # -> reports/eval_v2.md + PNGs
```
Restart the scorer to pick up a new model (it also reloads a model file that changed on disk).

## ⚠️ Limitations (honest list)

* **The isotonic health calibration uses simulator ground-truth wear.** A real plant would need labelled
  run-to-failure histories to calibrate it, or must use the `linear` mapping (healthy + failed data only).
* **The simulator drifts in one direction only:** every sensor moves monotonically with one wear variable. That
  flatters per-sensor rules (smoothed 3σ rules are competitive here) and makes the RUL trend look better than it
  would on real equipment.
* **Below ~10-15 % wear the drift is inside sensor noise;** no detector sees it, and v2 health may dip a few % on noise.
* **Remaining useful life needs a trend and a long history:** it is blank while a machine is healthy; at real speed it
  needs at least 2 hours of decline in the 10-minute history. Both 80 % ranges were calibrated on synthetic cycles.
* **Scale and storage:** one scorer process handles about 450 machines (more: `SCORER_WORKERS`); data retention
  is off by default, and the database grows about 1 GB per hour at 400 machines: set `RETENTION_RAW_DAYS`.
* **Security gaps:** self-signed certificate (browsers warn once), no single sign-on, `npm run dev` runs over plain
  HTTP and auto-trusts OPC UA client certificates for convenience.
* **Mostly emulated hardware:** only the Pi agent runs on real hardware. No real PLC; the load test ran every part on
  one laptop.

## 🛠️ Troubleshooting

* **`DLL load failed … Application Control policy has blocked this file`** (Windows Smart App Control): very new
  pandas/scikit-learn wheels get blocked. `ml/requirements.txt` pins builds known to load; don't upgrade them.
* **`password authentication failed for user "predict"`**: another Postgres owns port 5432. Use `PG_PORT=5433` (see Quick start).
* **Dashboard says "Scoring unavailable"**: the scorer on :8000 is down; the backend retries every 5-30 s and recovers
  on its own (`SYS_SCORER_DOWN` alert after 30 s).
* **Browser warns about the certificate** on https://localhost:8443: expected with the self-signed certificate; accept
  it once.
* **OPC UA client rejected in the Docker stack** (Sign / Sign & encrypt): the server files new client certificates
  under `rejected` until an admin trusts them; `npm run opcua:trust -- <pki folder> list`, then `trust <name>`.
* node-opcua prints a few `BadNodeIdUnknown … read_operational_limits` lines after reconnecting. They are harmless.

## 📚 Documentation

| Document | What's in it |
|---|---|
| [REPORT.md](REPORT.md) | method, results, limitations and next steps in one document |
| [DEMO.md](DEMO.md) | step-by-step review / demo script |
| [CHANGELOG.md](CHANGELOG.md) | what changed in each version |
| [PROGRESS.md](PROGRESS.md) | development log and open tasks |
| [pi-agent/README.md](pi-agent/README.md) | running the agent on a real Raspberry Pi |
| [twin-gen/README.md](twin-gen/README.md) | photo / text → 3D on your own GPU |
| [scripts/loadtest-results.md](scripts/loadtest-results.md) | Load tests: 200 machines (v1.1), 400 machines with batched scoring (v1.2) |

<div align="center">
<sub>Built with OPC UA, a lot of simulated bearings, and one very warm Raspberry Pi. 🔧</sub>
</div>
