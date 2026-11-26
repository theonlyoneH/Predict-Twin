# Predict-Twin

Predictive-maintenance digital twin: a simulated machine streams sensor data over **OPC UA**, a
Node.js backend ingests it into **PostgreSQL** and pushes it live to a **React** dashboard, and an
**Isolation Forest** trained on healthy data turns readings into a health % and failure risk.

```
simulator (OPC UA server) ──OPC UA──▶ backend (OPC UA client) ──bulk insert──▶ PostgreSQL
  M1.Temperature / Vibration            merge 4 values → 1 row/s                   │
  M1.Current / RPM                      REST  /api/machines/...                    │ generate_dataset.py
  M1.Mode / SpeedFactor / Reset()       WS    /ws ──────▶ frontend (React)         ▼
                                                                          ml/ train.ipynb → model_v1.joblib
                                                                          ml/service (FastAPI /score, phase 2)
```

## Status: 30 % milestone

| Item | Status |
|---|---|
| OPC UA simulator: 4 sensors driven by one hidden wear variable, writable Mode / SpeedFactor, Reset method | ✅ |
| OPC UA client subscribed (1 s sampling), merged rows bulk-inserted every 1.5 s, reconnects forever, status → `quality` | ✅ |
| DB schema + Sequelize models + REST (`/machines`, `/readings`, `/latest`) + WebSocket | ✅ |
| Isolation Forest trained on healthy data, score → health % mapping, plots, saved `model_v1.joblib` | ✅ |
| React page: live values over WebSocket, 4 sensor charts, buttons to drive the simulator | ✅ |
| External validation on AI4I 2020 (UCI) | ✅ |
| FastAPI `/score` service | ✅ written & tested, **not yet wired into the live pipeline** |
| Live scoring → `health_scores`, risk chart, digital-twin visual, alerts, multi-machine | ⏳ phase 2 |

## Prerequisites

* Docker Desktop (for Postgres), Node.js ≥ 20, Python 3.11
* Free ports: 5432 (Postgres), 4840 (OPC UA), 4000 (API), 5173 (frontend), 8000 (scoring service)

## Quick start

```bash
# 1. database (schema + machine M1 are created automatically on first start)
docker compose up -d

# 2. simulator  (terminal 1)
cd simulator && npm install && npm start

# 3. backend    (terminal 2)
cd backend && npm install && npm start        # copy .env.example to .env to change settings

# 4. frontend   (terminal 3)
cd frontend && npm install && npm run dev     # open http://localhost:5173
```

Python / ML (one-off setup):

```bash
cd ml
python -m venv .venv
.venv\Scripts\pip install -r requirements.txt      # Windows  (macOS/Linux: .venv/bin/pip)
```

## Simulator

| Node | Type | Access | Meaning |
|---|---|---|---|
| `ns=1;s=M1.Temperature` | Double | R | °C |
| `ns=1;s=M1.Vibration` | Double | R | mm/s RMS (ISO 10816: > 7.1 unacceptable) |
| `ns=1;s=M1.Current` | Double | R | A |
| `ns=1;s=M1.RPM` | Double | R | rev/min |
| `ns=1;s=M1.Mode` | String | R/W | `normal` (wear frozen) · `degrading` (wear grows, auto-fails at 1) · `failed` |
| `ns=1;s=M1.SpeedFactor` | Double | R/W | wear-time multiplier; default 51840 = 6 months of wear in ~5 min |
| `ns=1;s=M1.Reset()` | Method | call | replace the worn part: wear → 0, mode → normal |
| `ns=1;s=M1.Sim.Wear` | Double | R | **ground truth** for ML labelling/evaluation only, never a model input |

All four sensors come from one wear variable `w ∈ [0, 1]` plus Gaussian noise, so they drift together:

```
temp = 55 + 25·w^1.5   vib = 1.8 + 6·w²   curr = 12 + 3.5·w   rpm = 1480 − 40·w
```

Env vars: `OPCUA_PORT` (4840), `TICK_MS` (1000), `SPEED_FACTOR`.
The endpoint is `opc.tcp://localhost:4840/UA/PredictTwin`. You can browse it with UaExpert to show the address space.

## Backend API

| Method | Path | Notes |
|---|---|---|
| GET | `/api/status` | OPC connection, mode, speed factor, WS client count |
| GET | `/api/machines` | machines + live OPC status |
| GET | `/api/machines/:id/readings?from&to&limit` | ISO timestamps; default last 10 min, ascending, limit ≤ 50 000 |
| GET | `/api/machines/:id/latest` | newest reading |
| POST | `/api/machines/:id/mode` | `{"mode": "normal" \| "degrading" \| "failed"}` |
| POST | `/api/machines/:id/speed` | `{"speedFactor": 51840}` |
| POST | `/api/machines/:id/reset` | calls `M1.Reset()` |
| WS | `/ws` | messages `{"type":"reading","data":{…}}` and `{"type":"status","data":{…}}` |

`quality` column: OPC UA status severity of the merged row. 0 = good, 1 = uncertain (includes a
value forward-filled because it did not arrive within 2.5 s), 2 = bad.

## ML workflow

1. **Collect data** with the live pipeline running:
   * leave the simulator in `normal` mode for **1-2 hours** (~3.6-7k healthy rows)
   * then run **2-3 degradation cycles**: *Start degrading* → wait until it fails (~5 min) → let it
     sit failed ~1 min → *Reset*. Use **Reset**, not "Pause wear", between cycles: pausing only freezes wear.
2. **Export:** `cd ml && .venv\Scripts\python generate_dataset.py --source db`
   writes `data/normal.csv` (training) and `data/cycles.csv` (cycles 1..N-1 calibrate, cycle N is the test run).
   No time to collect? `--source synthetic` produces the same files from an exact offline replica of the simulator.
3. **Train:** open `ml/train.ipynb` (VS Code or Jupyter, kernel = `ml/.venv`) and run all, or headless:
   `.venv\Scripts\python -m nbconvert --to notebook --execute --inplace train.ipynb`.
   Saves `models/model_v1.joblib` and `models/health_vs_thresholds.png`.
4. **External validation:** `ml/validate_ai4i.ipynb` downloads AI4I 2020 from UCI and applies the same recipe.
5. **Scoring service (phase 2):** `cd ml && .venv\Scripts\python -m uvicorn service.app:app --port 8000`
   → `GET /health`, `POST /score` with `{"readings":[{"ts":…,"temperature":…,"vibration":…,"current":…,"rpm":…}, …]}`.
   Send a window of consecutive readings (e.g. the last 5 min), because smoothing and risk use history.

Health mapping (`ml/predict_twin_ml/scoring.py`, shared by the notebook and the service):

```
s        = −score_samples(x), rolling median over 30 s
health   = 100 · clip((s_p99_anom − s) / (s_p99_anom − s_p50_normal), 0, 1)
risk     = clip(EWMA(100 − health) + max(0, −slope of health in %/min over 2 min), 0, 100)
```

### Results so far (synthetic dataset, seed 7; re-run on your DB data before the review)

| Alarm rule | Fires at wear | Warning before failure (real time) | False alarms on healthy data |
|---|---|---|---|
| **IF health < 80 %** | **0.15** | **≈ 154 days** | 0 |
| best per-sensor 3σ on raw signal | 0.28 | ≈ 129 days | 0 |
| best fixed engineering limit (current > 15 A) | 0.78 | ≈ 40 days | 0 |
| ISO vibration limit (> 7.1 mm/s) | 0.92 | ≈ 14 days | 0 |

AI4I 2020 (public data, no failure labels used in training): IF on all 5 sensors ROC-AUC ≈ 0.85;
best single sensor (torque) ≈ 0.82.

**Caveats to be ready for:**
* 30 s-smoothed per-sensor 3σ rules are about as early as IF on this simulator (current: wear 0.12),
  because every sensor drifts monotonically. The notebook shows this openly.
* The Isolation Forest score **saturates** once the machine is clearly abnormal (wear ≈ 0.25), so
  v1 health is an early-warning signal, not a linear remaining-life gauge. A Mahalanobis-distance
  index tracks wear much better (|corr| 0.97 vs 0.71) and is the phase-2 candidate for graded health.
* On AI4I, torque alone has a better PR-AUC than IF, and heat-dissipation failures are mostly missed.

## Remaining 70 % (roadmap)

Live scoring loop (backend → `/score` → `health_scores`) → health/risk trend chart → digital-twin
machine visual (SVG, colour-coded components) → alert thresholds + notifications → multi-machine
support → evaluation (lead time before failure, false-alarm rate on long healthy runs) → report.
Possible later step: export the model to ONNX and score in Node with `onnxruntime-node`.

## Troubleshooting

* **`DLL load failed … Application Control policy has blocked this file`** (Windows Smart App Control):
  very new pandas/scikit-learn wheels get blocked. `ml/requirements.txt` pins builds known to load here.
* **Port 5432 in use:** `PG_PORT=5433 docker compose up -d` and set `DATABASE_URL` / `DATABASE_URL_PY` to match.
* **Existing database from before `sim_wear` was added:** `docker exec predict-twin-db psql -U predict -d predict_twin -c "ALTER TABLE sensor_readings ADD COLUMN IF NOT EXISTS sim_wear REAL"`.
* node-opcua prints a few `BadNodeIdUnknown … read_operational_limits` lines after reconnecting. They are harmless.
