# Predict-Twin model v2: evaluation

*Generated 2026-11-26 14:36 UTC by `ml/evaluate.py` from `model_v2.joblib` (version v2, trained 2026-11-26T14:35:54, MD mapping: isotonic).*

A rule fires when its condition holds for 10 consecutive seconds. "Days before failure" converts wall-clock lead time with the run's speed factor (51840, i.e. 6 months of wear in ~5 min) back to real time.

## 1. Lead time (23 cycles: 20 synthetic, seeds 100-119, + 3 held-out pipeline cycles)

![lead time](eval_lead_time.png)

| rule | kind | fired | wear mean | wear std | days before failure mean | days std | fired at wear 0 |
|---|---|---|---|---|---|---|---|
| rpm 3σ (30 s smoothed) | 3σ smoothed | 23/23 | 0.11 | 0.03 | 170.35 | 25.83 | 1 |
| current 3σ (30 s smoothed) | 3σ smoothed | 23/23 | 0.11 | 0.02 | 169.30 | 25.85 | 0 |
| IF early warning (IF health < 80 %) | ai | 23/23 | 0.15 | 0.02 | 163.49 | 25.80 | 0 |
| temperature 3σ (30 s smoothed) | 3σ smoothed | 23/23 | 0.15 | 0.04 | 166.88 | 33.96 | 1 |
| vibration 3σ (30 s smoothed) | 3σ smoothed | 23/23 | 0.20 | 0.02 | 152.35 | 24.33 | 0 |
| MD graded health < 80 % (v2) | ai | 23/23 | 0.22 | 0.01 | 148.57 | 22.76 | 0 |
| current 3σ (raw) | 3σ raw | 23/23 | 0.26 | 0.03 | 140.97 | 20.94 | 0 |
| temperature 3σ (raw) | 3σ raw | 23/23 | 0.29 | 0.02 | 136.59 | 22.37 | 0 |
| rpm 3σ (raw) | 3σ raw | 23/23 | 0.34 | 0.02 | 126.73 | 19.31 | 0 |
| vibration 3σ (raw) | 3σ raw | 23/23 | 0.35 | 0.02 | 124.75 | 19.00 | 0 |
| temperature > 75 °C | plant limit | 23/23 | 0.92 | 0.01 | 16.28 | 4.05 | 0 |
| current > 15 A | plant limit | 22/23 | 0.95 | 0.03 | 10.94 | 5.08 | 0 |
| rpm < 1445 rpm | plant limit | 19/23 | 0.97 | 0.03 | 6.88 | 5.12 | 0 |
| vibration > 7.1 mm/s | plant limit | 22/23 | 0.98 | 0.01 | 4.64 | 1.85 | 0 |

`fired at wear 0` counts cycles where the rule fired during the healthy lead-in (a false alarm).

### Held-out pipeline cycles only

| rule | kind | fired | wear mean | wear std | days before failure mean | days std | fired at wear 0 |
|---|---|---|---|---|---|---|---|
| current 3σ (30 s smoothed) | 3σ smoothed | 3/3 | 0.10 | 0.02 | 234.20 | 3.99 | 0 |
| rpm 3σ (30 s smoothed) | 3σ smoothed | 3/3 | 0.10 | 0.00 | 233.20 | 0.35 | 0 |
| temperature 3σ (30 s smoothed) | 3σ smoothed | 3/3 | 0.11 | 0.01 | 230.80 | 2.96 | 0 |
| IF early warning (IF health < 80 %) | ai | 3/3 | 0.12 | 0.01 | 228.40 | 2.50 | 0 |
| vibration 3σ (30 s smoothed) | 3σ smoothed | 3/3 | 0.18 | 0.02 | 213.20 | 6.24 | 0 |
| MD graded health < 80 % (v2) | ai | 3/3 | 0.21 | 0.01 | 205.80 | 3.75 | 0 |
| current 3σ (raw) | 3σ raw | 3/3 | 0.26 | 0.01 | 192.40 | 3.08 | 0 |
| temperature 3σ (raw) | 3σ raw | 3/3 | 0.26 | 0.03 | 192.00 | 6.81 | 0 |
| rpm 3σ (raw) | 3σ raw | 3/3 | 0.33 | 0.01 | 174.20 | 3.86 | 0 |
| vibration 3σ (raw) | 3σ raw | 3/3 | 0.34 | 0.01 | 172.00 | 2.84 | 0 |
| temperature > 75 °C | plant limit | 3/3 | 0.91 | 0.01 | 24.00 | 3.17 | 0 |
| current > 15 A | plant limit | 3/3 | 0.95 | 0.00 | 14.20 | 0.35 | 0 |
| rpm < 1445 rpm | plant limit | 3/3 | 0.96 | 0.03 | 10.60 | 6.95 | 0 |
| vibration > 7.1 mm/s | plant limit | 3/3 | 0.97 | 0.00 | 7.60 | 0.69 | 0 |

## 2. False alarms on healthy data

| rule | per hour (synthetic 24 h) | per hour (DB healthy 2.0 h) | events (synthetic + DB) |
|---|---|---|---|
| IF early warning (IF health < 80 %) | 0.000 | 0.000 | 0 |
| MD graded health < 80 % (v2) | 0.000 | 0.000 | 0 |
| temperature 3σ (raw) | 0.000 | 0.000 | 0 |
| temperature 3σ (30 s smoothed) | 0.125 | 0.000 | 3 |
| vibration 3σ (raw) | 0.000 | 0.000 | 0 |
| vibration 3σ (30 s smoothed) | 0.083 | 0.000 | 2 |
| current 3σ (raw) | 0.000 | 0.000 | 0 |
| current 3σ (30 s smoothed) | 0.083 | 0.000 | 2 |
| rpm 3σ (raw) | 0.000 | 0.000 | 0 |
| rpm 3σ (30 s smoothed) | 0.167 | 0.000 | 4 |
| temperature > 75 °C | 0.000 | 0.000 | 0 |
| vibration > 7.1 mm/s | 0.000 | 0.000 | 0 |
| current > 15 A | 0.000 | 0.000 | 0 |
| rpm < 1445 rpm | 0.000 | 0.000 | 0 |

## 3. Does health track wear? (Spearman ρ against 1 − wear, mean over cycles)

| set | rho IF health | rho MD health (v2) |
|---|---|---|
| synthetic | 0.909 | 0.983 |
| pipeline (DB) test cycles | 0.914 | 0.987 |

Isolation Forest health saturates once the machine is clearly abnormal (around 20-25 % wear), so its rank correlation with wear is lower. The Mahalanobis index keeps growing with wear.

## 4. AI4I 2020 (public data, same split as `validate_ai4i.ipynb`)

| detector | ROC-AUC | PR-AUC |
|---|---|---|
| MD (v2): all 5 sensors | 0.878 | 0.521 |
| IF: all 5 sensors | 0.851 | 0.407 |
| single sensor |z|: torque | 0.820 | 0.527 |
| IF: Predict-Twin analogue (temp, rpm, torque) | 0.785 | 0.380 |
| single sensor |z|: rpm | 0.784 | 0.302 |
| MD (v2): Predict-Twin analogue (temp, rpm, torque) | 0.772 | 0.425 |
| single sensor |z|: tool_wear | 0.653 | 0.263 |
| single sensor |z|: air_temp | 0.597 | 0.133 |
| chance | 0.500 | 0.105 |
| single sensor |z|: process_temp | 0.469 | 0.099 |

No failure labels are used to fit IF or MD; both are trained on healthy rows only.

## Caveats

* The isotonic MD mapping is calibrated with simulator ground-truth wear. A real plant would need labelled run-to-failure histories (or must use the `linear` mapping, which needs only healthy and failed data).
* Every simulated sensor drifts monotonically with one wear variable, which flatters per-sensor rules; smoothed 3σ rules are competitive here for that reason.
* Below roughly 10-15 % wear the drift is inside normal sensor noise; no rule can see it reliably.
