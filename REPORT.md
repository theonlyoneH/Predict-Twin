# Predict-Twin: final report

*Predictive-maintenance digital twin. Status: December 2026, release v1.0.*

## 1. Summary

Predict-Twin watches industrial machines over the protocols plants already use (OPC UA, Modbus TCP, ifm IoT Core),
learns each machine's normal behaviour from healthy data only, and turns live sensor readings into a **health %**, a
**failure risk**, an **early warning** and a **remaining useful life (RUL) with an 80 % range**. An interactive 3D
digital twin shows which part of the machine is affected.

On the motor-pump test bench the AI early warning fires **≈ 160 days before failure** (real-time equivalent), while
the plant's fixed alarm limits fire only **5-16 days** before failure. It raised **no false alarms** in 26 hours of
healthy data. The whole stack runs from one command (`npm run dev` or `npm run stack` in Docker). It has login
with roles and encrypted OPC UA, and is covered by 139 unit tests, an end-to-end test and CI.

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

- **Tests:** 109 TypeScript unit tests (simulator, backend, Pi agent) and 30 Python tests. They cover physics,
  merging, scoring worker, alert engine, auth, OPC UA security settings, notifications, twin pipeline, scoring v2 and
  RUL. There is also the end-to-end smoke test.
- **CI:** GitHub Actions runs type checks and tests per package, the frontend build, pytest, and the whole Docker
  stack with the smoke test.
- **Security:**
  - Login with three roles, checked on every API route and on the WebSocket. Sessions are signed HttpOnly SameSite
    cookies, or Bearer tokens for scripts. Repeated failed logins lock the address out.
  - CORS is closed by default.
  - OPC UA supports Sign/SignAndEncrypt (Basic256Sha256, Aes128/Aes256) with user login. The simulators can refuse
    unencrypted and anonymous sessions. Stored OPC UA passwords are never returned by the API.
- **Deployment:** Dockerfiles for every service, `npm run stack`, healthchecks, and nginx as a same-origin reverse
  proxy.

## 8. Limitations

1. **Graded health is calibrated with simulator wear.** A real plant needs run-to-failure histories for this
   calibration, or must use the `linear` mapping, which needs only healthy and failed data.
2. **The simulator is kind to every method.** All sensors drift in one direction with a single wear variable.
   Smoothed per-sensor 3σ rules are therefore about as early as the AI here; the AI's advantage in this setting is
   having no false alarms.
3. **RUL needs a trend and a long enough history.**
   - At real speed, the 5-minute scoring window holds no trend. A plant deployment must feed the RUL fit a longer,
     downsampled health history.
   - The 80 % range was calibrated on synthetic cycles only, and misses late in life on the pipeline cycles.
4. **Hardware is mostly emulated.** The Pi agent runs on a real Pi, but the pump, PCB, laser sensor and ifm masters are
   simulated. No real PLC was connected and no load test was run.
5. **Security gaps:**
   - There is no HTTPS inside the stack; put a TLS proxy in front.
   - Users are defined in environment variables, not a user database.
   - OPC UA servers trust new client certificates automatically unless `OPCUA_AUTO_ACCEPT_CERTS=false` is set.
6. **Scoring stays in Python:**
   - ONNX export was deliberately not done. Scoring is more than the forest (rolling medians, isotonic calibration,
     Mahalanobis, RUL), so porting it would duplicate the maths in two languages.
   - The FastAPI service is tested, and the backend handles it being down: it raises a system alert and resumes
     scoring when the service returns.
7. **Licences of the generators:**
   - Hunyuan3D-2 (Tencent Hunyuan 3D 2.0 Community License) is not valid in the EU, UK or South Korea.
   - SD-Turbo has Stability AI's licence terms.
   - Both are fine for this academic project; check them before any commercial use.

## 9. Possible next steps

- Store a downsampled health history and feed it to the RUL fit (real-speed RUL).
- Collect real run-to-failure data (e.g. a bearing test rig) to calibrate graded health and the RUL range.
- Connect a real PLC (OPC UA) and run load tests with hundreds of machines.
- HTTPS and a user database (or SSO).

## 10. How to reproduce

```bash
npm run db && npm run dev        # local stack: http://localhost:5173
npm run setup                    # demo machines PI1, PCB1, LASER1
npm test                         # all unit tests
npm run smoke                    # end-to-end test (~6 min)
cd ml && python evaluate.py      # regenerates ml/reports/eval_v2.md
npm run stack                    # whole stack in Docker: http://localhost:8080 (needs .env, see .env.example)
```
