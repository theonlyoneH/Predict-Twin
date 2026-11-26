# Review demo script (~8 minutes)

## Before the panel arrives

1. `docker compose up -d`, start `simulator`, `backend`, `frontend` (see README), open http://localhost:5173.
2. Click **Reset** so the machine starts healthy, and check the speed is **Demo (~5 min to failure)**.
3. Have `ml/train.ipynb` and `ml/validate_ai4i.ipynb` open, already executed.
4. Optional: UaExpert connected to `opc.tcp://localhost:4840/UA/PredictTwin` to show the address space.

## Flow

| Time | Show | Say |
|---|---|---|
| 0:00 | Dashboard, *Live* + *Normal* badges | "A simulated pump/motor publishes 4 sensors over OPC UA, the industrial standard. Our Node backend subscribes, merges them into one row per second, stores them in PostgreSQL and pushes them here over WebSocket." |
| 0:45 | UaExpert or README node table | "These are real OPC UA nodes: four sensors, a writable mode, a speed factor and a Reset method." |
| 1:15 | `GET /api/machines/1/latest` in a browser tab | "Everything is also queryable over REST." |
| 1:30 | Click **Start degrading** | "One hidden wear variable drives all four sensors. Watch them drift *together*: that correlation is what the model learns." |
| 2:30 | Charts while wearing; stat cards still show *limit* | "Notice none of the plant alarm limits has fired yet." |
| 3:00 | Kill the simulator (Ctrl+C) and restart it | "Connection loss: the badge goes red, the backend retries forever and resumes on its own." *(optional)* |
| 3:30 | `train.ipynb`, section 5 chart | "Trained on healthy data only. Health crosses 80 % at about 15 % wear. The first fixed alarm limit fires at 78 %: that's ~114 days earlier at real speed, with zero false alarms on healthy data." |
| 4:30 | Section 4 table | "Here is the honest comparison against every single-sensor rule, including statistical 3σ limits." |
| 5:00 | Section 6 chart | "A limitation we found: the IF score saturates, so v1 health is an early-warning signal. A Mahalanobis index tracks wear linearly, and that's our phase-2 candidate." |
| 5:45 | `validate_ai4i.ipynb` ROC + table | "To answer *'only on your own data?'*: the same recipe on the public AI4I 2020 dataset gives ROC-AUC 0.85 without using a single failure label." |
| 6:30 | Dashboard: machine now *Failed*, click **Reset** | "Replace the part, and the machine is healthy again." |
| 7:00 | README roadmap | "Next 70 %: live scoring into `health_scores`, the risk trend chart, the digital-twin visual, alerts and multiple machines." |

## Likely questions

* **Why Isolation Forest?** It needs no failure labels (failures are rare and expensive to collect),
  it's fast, and it's multivariate.
* **Why not just thresholds?** Fixed limits fire late (ISO vibration at 92 % wear). Tuned 3σ limits
  per sensor do well here; IF needs no per-sensor tuning and catches combined shifts (see AI4I PWF/OSF).
* **How is health % defined?** Median healthy score → 100 %, 99th percentile failed score → 0 %,
  calibrated on earlier cycles and tested on a held-out cycle.
* **Why the FastAPI service and not ONNX?** It's simpler to iterate on now; ONNX + onnxruntime-node is a later option.
