# Review demo script (~10 minutes)

## Before the panel arrives

1. `npm run db` then `npm run dev` (simulator, backend, scorer, frontend). Open http://localhost:5173.
2. Check the header bell shows 0 and every fleet card says **Live**. If a machine shows old alerts, click **Reset** on it.
3. Leave **M3** alone (it starts degrading slowly on its own, which makes the fleet page look alive).
4. Have `ml/train_v2.ipynb` and `ml/reports/eval_v2.md` open, already executed.
5. Backup: `npm run smoke` passed today; the screen recording is in the release folder.

## Flow

| Time | Show | Say |
|---|---|---|
| 0:00 | **Fleet page**: 3 cards, worst health first | "Three pumps on one OPC UA server. Each card is scored live by the model: health %, failure risk, open alerts, and the last 10 minutes of health." |
| 0:45 | Click **M1** | "Machine page: health gauge, risk, the AI early-warning flag and a projected time to failure." |
| 1:15 | Open **Raw sensors**, set **Demo (~5 min to failure)**, click **Start degrading** | "One hidden wear variable drives all four sensors. Watch the raw values: none of them is near its plant limit yet." |
| 2:00 | **Toast: AI early warning** appears; the chart gets a solid marker | "The anomaly model noticed the sensors drifting *together* at about 15 % wear. No sensor has crossed a plant limit." |
| 2:30 | **Digital twin**: motor windings turn amber, then red; bar list | "Which part is it? Each sensor's share of the anomaly: current and temperature drive it, so the twin colours the motor windings." Hover the motor. |
| 3:15 | Health gauge falling steadily, TTF shrinking | "Health is the v2 graded index: it tracks wear almost linearly, so the time-to-failure estimate is meaningful. It's labelled as an estimate." |
| 4:30 | **Dashed marker: plant-limit alert** (temperature / current) | "Only now does the first plant alarm fire. Look at the chart: the AI marker is minutes earlier, which is months at real speed." |
| 5:30 | Machine **Failed**, `Health < 40` critical toast stays | "Critical alerts stay on screen until someone deals with them." |
| 6:00 | **Alerts page**: acknowledge one, show filters | "Every alert is stored, acknowledged by an operator, and resolved automatically when the condition clears." |
| 6:45 | Back on M1, click **Reset (replace part)** | "Replace the part: health is back near 100 % within about 30 s and every alert resolves with reason *reset*." |
| 7:30 | `reports/eval_v2.md` lead-time chart | "Across 20 synthetic cycles plus the held-out pipeline machine: AI warning ~160 days before failure vs 5-17 days for plant limits, with zero false alarms in 24 h of healthy data." |
| 8:30 | `train_v2.ipynb` section 3 chart | "Trained on data collected through the real pipeline, tested on a machine it never saw. v1 health saturated; v2 follows true wear (Spearman ρ ≈ 0.98)." |
| 9:15 | README limitations | "What's honest to say: the graded mapping is calibrated with ground-truth wear, which a real plant would have to collect; and there is no security yet. That's Phase 3." |

## Likely questions

* **Why Mahalanobis *and* Isolation Forest?** IF is the better *alarm*: it fires early with no false alarms in our
  24 h healthy run. But its score saturates around 25 % wear, so it cannot say *how* worn a machine is. The Mahalanobis
  distance keeps growing with wear, so it gives the graded health % and the time-to-failure trend. Each does the job it is
  good at, and risk combines them (floor of 25 % while the IF warning is active).
* **How is "contribution" computed?** For the scaled reading `z` and the inverse covariance `P` of healthy data, the
  squared distance is `d² = Σᵢ zᵢ (Pz)ᵢ`. Each sensor's term `zᵢ (Pz)ᵢ` (clipped at 0) divided by the sum is its share of
  the anomaly, smoothed over 30 s. The twin's colours use each sensor's deviation in σ (|z|): < 2 normal, 2-4 deviating, ≥ 4 abnormal.
* **Is the time to failure reliable?** It is a linear extrapolation of the last 2 minutes of health, converted to real time
  with the speed factor. Because v2 health is calibrated to wear and wear grows linearly in this simulator, it is reasonable
  *here*. On a real machine, degradation is rarely linear, so it is labelled "estimate" and shown only while health is falling.
* **Why not just tune 3σ limits per sensor?** Smoothed 3σ rules fire about as early on this simulator, because every
  sensor drifts in one direction. But they produce 0.08-0.17 false alarms per hour on healthy data; the AI warning had none.
  The evaluation report shows both openly.
* **What does the model need from a real plant?** Healthy data for training (no labels), plus run-to-failure histories for
  the isotonic health calibration, or the `linear` mapping, which needs only healthy and failed data.
