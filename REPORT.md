# Predict-Twin: final report

*Predictive-maintenance digital twin. Status: December 2026, release v1.2.*

## 1. Summary

Predict-Twin watches industrial machines over the protocols plants already use (OPC UA, Modbus TCP, ifm IoT Core),
learns each machine's normal behaviour from healthy data only, and turns live sensor readings into a **health %**, a
**failure risk**, an **early warning** and a **remaining useful life (RUL) with an 80 % range**. An interactive 3D
digital twin shows which part of the machine is affected.

On the motor-pump test bench the AI early warning fires **≈ 160 days before failure** (real-time equivalent), while
the plant's fixed alarm limits fire only **5-16 days** before failure. It raised **no false alarms** in 26 hours of
healthy data. The whole stack runs from one command (`npm run dev` or `npm run stack` in Docker, served over HTTPS).
It has login with roles and a user database, encrypted OPC UA with explicit certificate trust, and is covered by
261 unit tests, browser tests, an end-to-end test and CI. Version 1.1 added remaining useful life at real speed
(from a 10-minute health history); version 1.2 adds data retention and batched scoring: one scorer process on one
laptop scores **400 machines** with a median delay of 6 s.

## 2. Problem and goal

Plants usually protect machines with fixed alarm limits per sensor (for example vibration > 7.1 mm/s, ISO 10816).
These limits fire only when a part is nearly broken, which leaves days to plan a repair. Failures, however, develop
over months, and several sensors drift *together* long before any single one crosses its limit. The goal was to detect
that joint drift much earlier, without needing failure examples, and to present it so an operator can act on it.

## 3. System

```
 Machines / simulators                  Backend (Node.js, TypeScript)                 Users
 ─────────────────────                  ─────────────────────────────                 ─────
 motor-pump simulator  ─OPC UA─┐        FleetManager: one driver per connection        React UI (fleet, machine,
 Raspberry Pi 4B agent ─OPC UA─┤        Merger: one row per machine-second             3D twin, alerts, wizard)
 PCB / laser emulator  ─OPC UA─┼──────▶ Ingestor ──▶ PostgreSQL (JSONB readings)  ◀── REST + WebSocket
 any Modbus TCP device ─Modbus─┤        ScoringWorker ──HTTP──▶ FastAPI scorer         login: viewer/operator/admin
 ifm IO-Link master   ─IoT Core┘        AlertEngine ──▶ alerts, webhook / email / SMS
                                        TwinService ──▶ 3D models (upload, photo/text → 3D on the local GPU)
```

| Part | Technology | Notes |
|---|---|---|
| Simulators | TypeScript, node-opcua | Motor-pump with one hidden wear variable; PCB and laser sensor with fault switches; Pi agent (real or simulated) |
| Backend | Node.js 22, Express, Sequelize, ws | Sensor-agnostic: machines, sensors and connections are configured in the UI and stored in the DB |
| Database | PostgreSQL 16 | Readings as JSONB per machine-second; 9 versioned migrations |
| Scoring | Python 3.11, scikit-learn, FastAPI | Isolation Forest + Mahalanobis + RUL; per-machine models trained via `POST /train` |
| UI | React 18, Vite, three.js (react-three-fiber) | Fleet page, machine page, interactive 3D twins, add-machine wizard |
| 3D generation | Hunyuan3D-2mini + SD-Turbo on the laptop GPU | Free photo → 3D and text → 3D; optional paid Meshy API |
| Deployment | Docker Compose, nginx | `npm run stack`; GitHub Actions CI |

## 4. Method

**Training needs healthy data only.** Each machine's model is fitted on a period of normal operation. No failure
labels are used for detection.

1. **Early warning: Isolation Forest** on the standardised sensors. Its anomaly score is smoothed over 30 s and
   mapped to an IF-health. The warning fires when IF-health stays below 80 % for 10 s. It is a sensitive alarm, but its
   score saturates at about 25 % wear.
2. **Graded health: Mahalanobis distance** to the healthy distribution (Ledoit-Wolf covariance), smoothed and mapped
   to 0-100 % through an isotonic curve. It keeps growing with wear: Spearman ρ with true wear is **0.987** on held-out
   pipeline cycles, against 0.914 for Isolation Forest.
3. **Explanation:** each sensor's share of the distance, `zᵢ(Pz)ᵢ / d²`, and its deviation in σ. These colour the
   parts of the 3D twin.
4. **Failure risk:** the smoothed health loss plus the rate at which health is falling, with a floor while the early
   warning is active.
5. **Remaining useful life** (`ml/predict_twin_ml/rul.py`):
   - Treats 1 − health/100 as a wear estimate and uses only the data since the last healthy point.
   - Fits a linear and a quadratic (accelerating) trend and keeps the one with the lower AIC.
   - Extrapolates the chosen trend to health 0.
   - The 80 % range is the wider of two bands: a moving-block bootstrap, and a split-conformal band calibrated on 15
     separate run-to-failure cycles.
6. **Load-aware models** (Raspberry Pi): a polynomial fit of temperature on load and clock gives the temperature the
   Pi *should* have. The model scores the excess, so a Pi that is hot because it is busy counts as normal, and a Pi
   that is hot *for its load* (broken fan) does not.
7. **Alerts:** AI rules (early warning, health < 50 % / 40 %, risk > 60 %), plant-limit rules generated from each
   sensor's limits, device flags (throttling, under-voltage) and system rules (machine offline, scorer down).
   - Each rule has hysteresis, so it does not flap on and off at its threshold.
   - Each alert can be acknowledged and is resolved automatically when its condition clears.
   - Notifications go out by webhook, email and SMS, each with its own minimum severity and a cooldown.

## 5. Results

All numbers come from `ml/evaluate.py` (`ml/reports/eval_v2.md`):
- 23 run-to-failure cycles: 20 synthetic, plus 3 held-out cycles collected through the real pipeline from a machine
  the model never saw.
- Real-time days = wall-clock lead time × the simulator's speed factor (6 months of wear in 5 minutes).

### 5.1 Lead time and false alarms

| Alarm rule | Fires at wear | Days before failure (mean ± std) | False alarms per hour (26 h healthy) |
|---|---|---|---|
| **AI early warning** (IF health < 80 %) | **0.15 ± 0.02** | **163 ± 26** | **0** |
| Graded health < 80 % (Mahalanobis) | 0.22 ± 0.01 | 149 ± 23 | 0 |
| Best smoothed per-sensor 3σ rule | 0.11 ± 0.03 | 170 ± 26 | 0.08-0.17 |
| Temperature > 75 °C (plant limit) | 0.92 ± 0.01 | 16 ± 4 | 0 |
| Current > 15 A (plant limit) | 0.95 ± 0.03 | 11 ± 5 | 0 |
| Vibration > 7.1 mm/s (ISO 10816) | 0.98 ± 0.01 | 5 ± 2 | 0 |

On the held-out pipeline cycles, the AI warning fired at 12 % wear, **≈ 228 days** before failure, against 24 days for
the first plant limit.

The end-to-end smoke test drives the real stack: simulator → OPC UA → backend → scorer → alerts. It was re-run on
7 Dec 2026 against both the local stack and the Docker stack (with login enabled):
- The AI warning came **129-136 days** (real time) before the first plant alarm.
- After a reset, health was back at 100 % within about 35 s, and every alert resolved itself.

### 5.2 Remaining useful life

| Life used | True RUL (days) | RUL error, all 23 cycles (days, MAE) | 80 % range covers the truth |
|---|---|---|---|
| 30 % | 133 | 17.9 | 52 % |
| 50 % | 95 | 5.9 | 87 % |
| 70 % | 57 | 3.2 | 96 % |
| 90 % | 19 | 2.8 | 48 % |

- **Overall:** mean error 6.9 days, biased 6.6 days early (the safe side). The 80 % range covers the true RUL at 74 %
  of points.
- **Point accuracy:** about the same as the earlier 2-minute slope estimate (6.7 days). The new model adds the
  calibrated range, handles accelerating wear, and only gives an estimate once degradation has started.
- **Held-out pipeline cycles:** the error is larger late in life (5-10 days), and the range misses there. The
  calibration was done on synthetic cycles only.

**At real speed (v1.1).** The table above uses the fast simulator, where a whole wear cycle fits in the 5-minute
scoring window. At real speed that window holds no trend, so the backend now keeps health averaged per 10 minutes
(`health_history`) since the last reset, model training or speed change, and the RUL fit runs on that history.
Evaluation (`ml/evaluate_rul_history.py`, `ml/reports/rul_history.md`): 300 held-out estimates on slow synthetic
cycles (2-14 days of wear) with a daily load cycle, slow drift and three wear shapes, two of which the fit does not
model.

- Median relative error **18 %**; the 80 % range covers the truth **76 %** of the time (band factor calibrated on
  separate cycles).
- The 5-minute window alone gives an estimate in only 12 % of cases, and those are off by about 90 %.
- **Weakness:** with sharply accelerating wear the estimate is too optimistic around mid-life (up to 2x too long);
  in the last 30 % of life it is accurate. Still synthetic data, not run-to-failure histories.

### 5.3 External check: AI4I 2020 (UCI, 10,000 rows, 339 failures)

| Detector (trained on healthy rows only) | ROC-AUC | PR-AUC |
|---|---|---|
| Mahalanobis, all 5 sensors | **0.878** | 0.521 |
| Isolation Forest, all 5 sensors | 0.851 | 0.407 |
| Best single sensor (torque) | 0.820 | **0.527** |
| Chance | 0.500 | 0.105 |

### 5.4 Other machine types

| Machine | Fault | Result |
|---|---|---|
| Raspberry Pi 4B (simulated thermal model; real-Pi agent included) | Broken fan | The load-aware model separates "hot because busy" from "hot for its load". `scripts/pi-fan-experiment.mjs` measures the AI warning against the Pi's own soft-limit and throttle flags |
| Vibration sensor over Modbus TCP (ifm AL1342 emulator, v0.7) | Bearing wear | AI alert at +42 s, ISO vibration limit at +366 s (demo speed) |
| Same sensor over ifm IoT Core JSON (v0.7) | Bearing wear | AI alert at +47 s, ISO limit at +366 s |

### 5.5 Load test (v1.1)

`scripts/loadtest.ts` registers 25-200 simulated pumps against a separate simulator, backend and scorer, all on one
Windows laptop (16 GB RAM), and measures 3 minutes per step. Full table: `scripts/loadtest-results.md`.

| Pumps | Readings stored / s | Health scores / s | Pumps scored | Scoring delay (median) | Scorer CPU |
|---|---|---|---|---|---|
| 50 (before fix) | 49.2 of 50 | 10.4 | 50 / 50 | 146 s | 57 % |
| 200 (before fix) | 198.9 of 200 | **0** | **0 / 200** | never | 100 % |
| **200 (after fix)** | 197.8 of 200 | **193.5** | **200 / 200** | **7 s** | 78 % |

- **Found and fixed:** the scoring worker sent every machine's request to the scorer at the same moment. They queued
  past the 4 s timeout, so the backend threw the answers away and backed off while the scorer still did the work. It
  now keeps at most 4 requests in flight (`SCORE_CONCURRENCY`).
- Ingest, the database and the API were never the limit (GET /fleet stayed at 10-47 ms).
- The scorer (one Python process) is the next limit: at 78 % of a core, about 250 pumps per process. More need a
  second uvicorn worker, or scoring only the new readings instead of the whole 5-minute window.
- The database grows about **500 MB per hour** at 200 pumps (1 reading and 1 health row per pump per second).

**v1.2: batched scoring.** Profiling showed the Isolation Forest call costs about 8.5 ms per request plus only
0.009 ms per row: most of the scorer's time was call overhead, so sending fewer rows alone would not help. The backend
now sends 25 machines per request (`POST /score/batch`) and the scorer runs one model call for all of them; a test
checks the numbers are identical to scoring one machine at a time. Same laptop, one scorer process:

| Pumps | Health scores / s | Pumps scored | Scoring delay median / p95 | Scorer CPU |
|---|---|---|---|---|
| 200 (v1.1) | 193.5 | 200 / 200 | 7.0 s / 12.9 s | 78 % |
| 200 | 195.3 | 200 / 200 | **4.9 s / 5.9 s** | **50 %** |
| 300 | 282.1 | 300 / 300 | 12.8 s / 21.8 s | 86 % |
| **400** | **387.8** | **400 / 400** | **5.8 s / 7.8 s** | 83 % |

- One scorer process now handles about **450 machines**; beyond that run a second worker (`SCORER_WORKERS=2`).
- The first batched run scored nothing: 4 batches of 25 queued inside the single scorer process past the 4 s
  timeout, and the abandoned requests still ran to the end. A timeout that grows with the batch size and 2 batches
  in flight fixed it. Lesson: a client timeout does not stop the work on the server side.
- The 300-pump step is noisier than the 400 step: on this laptop the same batch takes 0.15-1.2 s depending on
  Windows power and core scheduling, measured with the machine otherwise idle. A server would be steadier.
- Database growth at 400 pumps: about **1 GB per hour**, which is why v1.2 adds data retention (section 7).

## 6. Digital twin

Every machine gets a 3D twin. There are three ways it can be built:
- **Built-in models:** motor-pump, Raspberry Pi 4B, sensor PCB and laser sensor.
- **Generated from the sensor list:** sensors are grouped into parts, with one 3D module per part. The twin follows
  the sensor list when it is edited.
- **The user's own 3D model:** a `.glb` upload, or one generated on the laptop GPU:
  - **from a photo** (Hunyuan3D-2mini, about 45 s per model on an RTX 5050);
  - **from text alone** (SD-Turbo paints a product-style picture first, then Hunyuan3D builds the shape; a pump
    from a one-line description took 86 s).

With the user's own model, each part is placed by clicking on it, and named meshes are tinted with the part's state.
Fleet cards show a stored preview image of large models instead of downloading the full model for every card.

## 7. Engineering

- **Tests:** 220 TypeScript unit tests (simulator 10, backend 122, Pi agent 4, frontend 84) and 41 Python tests.
  They cover physics, merging, scoring worker and batching, alert engine, auth and users, data retention, OPC UA
  security and certificate trust, notifications, twin pipeline, scoring v2 and batch scoring, RUL, model seeding
  and the frontend (login, roles, alerts, wizard, RUL and history cards, Users and System pages). On top: a
  Playwright browser suite (`frontend/e2e/`, installed Edge) that clicks through the whole demo, the end-to-end
  smoke test and the load test.
- **CI:** GitHub Actions runs type checks and tests per package, the frontend tests and build, pytest, and the whole
  Docker stack over HTTPS with the smoke test.
- **Security:**
  - Login with three roles, checked on every API route and on the WebSocket. Sessions are signed HttpOnly SameSite
    cookies, or Bearer tokens for scripts. Repeated failed logins lock the address out.
  - Users live in the database with scrypt password hashes; admins manage them in the app. Changing a role or
    password, or deleting a user, ends their sessions at once. `.env` users stay the way back in.
  - The Docker stack is served over HTTPS (self-signed certificate made on first start, or your own); HTTP
    redirects, and the session cookie is Secure.
  - CORS is closed by default.
  - OPC UA supports Sign/SignAndEncrypt (Basic256Sha256, Aes128/Aes256) with user login. The simulators can refuse
    unencrypted and anonymous sessions. Stored OPC UA passwords are never returned by the API. In the Docker stack
    the servers trust a client certificate only after an administrator approves it once (`npm run opcua:trust`).
- **Deployment:** Dockerfiles for every service, `npm run stack`, healthchecks, and nginx as a same-origin reverse
  proxy. The scorer copies the models shipped in its image into the models volume at start, and the backend keeps
  its OPC UA client certificate in a volume, so a rebuild changes neither.
- **Data retention (v1.2):** old per-second readings and health scores are deleted in small batches per machine,
  the 10-minute health history is kept longer, alerts and events are never deleted. Off by default; admins see
  storage per table and can start a cleanup on the System page.

## 8. Limitations

1. **Graded health is calibrated with simulator wear.** A real plant needs run-to-failure histories for this
   calibration, or must use the `linear` mapping, which needs only healthy and failed data.
2. **The simulator is kind to every method.** All sensors drift in one direction with a single wear variable.
   Smoothed per-sensor 3σ rules are therefore about as early as the AI here; the AI's advantage in this setting is
   having no false alarms.
3. **RUL needs a trend and a long enough history.**
   - At real speed RUL comes from the 10-minute history and needs at least 2 hours of decline.
   - Both 80 % ranges were calibrated on synthetic cycles only. The fast-simulator range misses late in life on the
     pipeline cycles; the real-speed estimate is too optimistic mid-life when wear accelerates sharply.
4. **Hardware is mostly emulated.** The Pi agent runs on a real Pi, but the pump, PCB, laser sensor and ifm masters are
   simulated. No real PLC was connected. The load test ran every part on one laptop.
5. **Scale and storage:**
   - One scorer process handles about 450 machines (batched scoring, v1.2); more need more scorer workers.
     Load tests ran every part on one laptop, whose speed varies with Windows power management.
   - Data retention exists but is off by default (about 1 GB per hour at 400 machines): set
     `RETENTION_RAW_DAYS` on any long-running installation.
6. **Security gaps:**
   - The self-signed certificate makes browsers warn once; use a real certificate for a plant network.
   - No single sign-on; outside the Docker stack, local development (`npm run dev`) runs over plain HTTP.
   - Local development keeps auto-trusting OPC UA client certificates for convenience.
7. **Scoring stays in Python:**
   - ONNX export was deliberately not done. Scoring is more than the forest (rolling medians, isotonic calibration,
     Mahalanobis, RUL), so porting it would duplicate the maths in two languages.
   - The FastAPI service is tested, and the backend handles it being down: it raises a system alert and resumes
     scoring when the service returns.
8. **Licences of the generators:**
   - Hunyuan3D-2 (Tencent Hunyuan 3D 2.0 Community License) is not valid in the EU, UK or South Korea.
   - SD-Turbo has Stability AI's licence terms.
   - Both are fine for this academic project; check them before any commercial use.

## 9. Possible next steps

- Collect real run-to-failure data (e.g. a bearing test rig) to calibrate graded health and both RUL ranges.
- Connect a real PLC (OPC UA).
- Turn data retention on by default once a plant agrees how long raw data must be kept.
- Load-test several scorer workers and a separate database server, for more than ~450 machines.
- Single sign-on, and a real certificate in front of the stack.

## 10. How to reproduce

```bash
npm run db && npm run dev        # local stack: http://localhost:5173
npm run setup                    # demo machines PI1, PCB1, LASER1
npm test                         # all unit tests
npm run smoke                    # end-to-end test (~6 min)
cd ml && python evaluate.py      # regenerates ml/reports/eval_v2.md
npm run stack                    # whole stack in Docker: https://localhost:8443 (needs .env, see .env.example)
```
