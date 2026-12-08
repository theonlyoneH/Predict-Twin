# Real-speed RUL from the 10-minute history

300 estimates: 3 wear shapes (linear, power 1.5, exponential) x 5 lifetimes (2-14 days) x 5 seeds x 4 points in life. Disturbances: daily cycle +-3.0 %, drift sd 1.5 %, 1 Hz noise sd 2.0 %. Synthetic data: not a substitute for run-to-failure histories.

Band factor: 80th percentile of |true - estimate| / estimate on 290 calibration estimates (seed 7) = 0.50; rul.REL_Q80_HISTORY = 0.50. Table: separate test cycles (seed 42).

Overall: MAE 1.39 days, median relative error 17.9%, 80 % range covers the truth 76% of the time, estimate available 96%; window-only fit available 12% (median relative error 91%).

| shape | frac | true RUL (days, mean) | history fit MAE (days) | median relative error | 80 % range covers truth | estimate available | window-only fit available |
|---|---|---|---|---|---|---|---|
| exponential | 0.30 | 5.18 | 3.86 | 0.47 | 0.28 | 13/25 | 0/25 |
| exponential | 0.50 | 3.70 | 6.21 | 2.00 | 0.40 | 25/25 | 1/25 |
| exponential | 0.70 | 2.22 | 1.02 | 0.44 | 0.88 | 25/25 | 1/25 |
| exponential | 0.90 | 0.74 | 0.31 | 0.43 | 1.00 | 25/25 | 7/25 |
| linear | 0.30 | 5.18 | 1.23 | 0.26 | 0.60 | 25/25 | 1/25 |
| linear | 0.50 | 3.70 | 0.42 | 0.09 | 0.92 | 25/25 | 1/25 |
| linear | 0.70 | 2.22 | 0.15 | 0.06 | 0.92 | 25/25 | 2/25 |
| linear | 0.90 | 0.74 | 0.06 | 0.08 | 1.00 | 25/25 | 10/25 |
| power 1.5 | 0.30 | 5.18 | 3.52 | 0.54 | 0.32 | 25/25 | 1/25 |
| power 1.5 | 0.50 | 3.70 | 0.69 | 0.14 | 0.92 | 25/25 | 2/25 |
| power 1.5 | 0.70 | 2.22 | 0.28 | 0.15 | 0.96 | 25/25 | 3/25 |
| power 1.5 | 0.90 | 0.74 | 0.06 | 0.07 | 0.96 | 25/25 | 8/25 |
