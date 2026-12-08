# Review demo script (~12 minutes)

## Before the panel arrives (15 min before)

Pick **one** way to run it:

| | Local (default, fastest) | Docker (shows deployability) |
|---|---|---|
| Start | `npm run db`, then `npm run dev` (also starts `twin-gen` if installed) | `npm run stack` (needs `.env` with `AUTH_ADMIN_PASSWORD`) |
| Demo machines | `npm run setup` once (adds PI1, PCB1, LASER1) | done by the `setup` container |
| UI | http://localhost:5173 | https://localhost:8443 (self-signed certificate: accept it once; http://localhost:8080 redirects) |

1. Log in as **admin**. Docker reads the password from the root `.env`; `npm run dev` reads **only** `backend/.env`, and
   with no `AUTH_ADMIN_PASSWORD` there the local stack has **no login page** (it opens straight on the fleet). To show the
   login locally, add `AUTH_ADMIN_USER`, `AUTH_ADMIN_PASSWORD` and `AUTH_SECRET` to `backend/.env` and restart `npm run dev`.
2. Fleet page: four cards (M1, PI1, PCB1, LASER1), bell shows 0, every card **Live**. Old alerts? Open the machine → Settings → **Reset**.
   Right after `npm run dev` starts, health stays on the last stored value for ~20 s until the first scoring pass.
3. PI1, PCB1 and LASER1 must show **✓ Scoring** (Settings → Health model). After a fresh database: let them run 15-30 min, then **Train model**.
4. Open in other tabs: `ml/reports/eval_v2.md`, `ml/train_v2.ipynb`, `REPORT.md`.
5. For the twin part: a photo of a pump/motor on your desktop, and `npm run twin-gen` running (check the **Generate with AI** tab says *Running on RTX 5050*). Do one generation beforehand so the GPU model is loaded (~45 s per model after that).
6. Backup: `npm run smoke` passed today (≈ 6 min); CI runs the same test on every push.

## Flow

| Time | Show | Say |
|---|---|---|
| 0:00 | **Login page**, sign in as admin | "Three roles: viewer reads, operator controls machines and acknowledges alerts, admin configures. The session is a signed HttpOnly cookie; the API and the live WebSocket both check it." |
| 0:30 | **Fleet page**: four cards with small 3D twins | "Four different machines: a motor-pump on an OPC UA simulator, a Raspberry Pi 4B agent, a sensor PCB and a laser distance sensor. Each is scored live by its own model: health %, risk, open alerts." |
| 1:15 | Click **M1** → Overview | "Health gauge, failure risk, the AI early-warning flag, and remaining useful life with an 80 % range. The 3D twin colours each part by its own sensors." Rotate the model, click the motor. |
| 2:00 | Settings → **Simulation controls**: *Demo (~5 min)*, **Start degrading** | "One hidden wear variable drives all four sensors. None of them is near its plant limit yet." Go back to Overview. |
| 2:45 | **Toast: AI early warning**; motor windings turn amber | "The anomaly model saw the sensors drift *together* at ~15 % wear. The bar list says which sensors drive it, so the twin colours the windings." |
| 3:30 | **Remaining useful life** KPI with its range shrinking | "Remaining life comes from the trend of the graded health since degradation started, linear or accelerating, with an 80 % range calibrated on separate runs. At demo speed 5 minutes are 6 months." |
| 4:30 | **Dashed marker: first plant-limit alert** | "Only now does a plant alarm fire. The AI marker is minutes earlier, about 130 days at real speed." |
| 5:15 | Machine **Failed**; open **Alerts**, acknowledge one | "Every alert is stored; the acknowledgement records *who* (the logged-in user). Critical alerts can also go out by email and SMS, with a cooldown so a flapping alarm doesn't spam phones." |
| 6:00 | Back on M1 → **Reset (replace part)** | "Health is back near 100 % within ~30 s and every alert resolves with reason *reset*." |
| 6:30 | **LASER1** → Overview → fault switch **Get the lens dirty** | "The other devices have fault switches. A dirty lens makes the reading noisier and the signal weaker; within about a minute the model warns and the bars point at noise and signal, while the distance is still right." Then **Clean lens**: the AI alerts resolve by themselves within ~1-2 min. |
| 7:30 | **Manage machines → + Add machine**: Custom, OPC UA connection, show **Security: Sign & encrypt**, **Test connection** | "Any OPC UA, Modbus TCP or ifm IoT Core device. OPC UA can be signed and encrypted with a user login; the simulators can refuse unencrypted sessions." Pick sensors, Create. Leave **User name** empty: the simulators accept only anonymous logins unless `OPCUA_USER` / `OPCUA_PASSWORD` are set for them, and with a user the test fails with `BadUserAccessDenied`. |
| 8:15 | Wizard step 5 **Digital twin**: auto twin, then **Generate with AI → Your GPU**, add the photo (or type a description) | "Every machine gets a twin from its sensor list. Better: a photo becomes a 3D model on this laptop's GPU, free, in about a minute; with only a description, it first paints a picture, then builds the shape." |
| 9:30 | Generated model appears; **Place** two parts by clicking on it | "Parts are pinned to the model and light up with their sensors. The fleet card shows a saved preview instead of loading the full model." |
| 10:15 | `ml/reports/eval_v2.md`: lead-time chart, RUL table | "Over 23 run-to-failure cycles: AI warning ~160 days before failure vs 5-16 days for plant limits, zero false alarms in 24 h of healthy data. RUL error about 3 days in the second half of life on synthetic cycles, 5-10 days on the held-out pipeline machine." |
| 11:00 | `REPORT.md` limitations | "Honest limits: the graded mapping is calibrated with simulator wear; at real speed the RUL needs a longer health history; the hardware is emulated except the Pi." |

## Likely questions

* **Why Mahalanobis *and* Isolation Forest?** IF is the better *alarm*: early, with no false alarms in 24 h of healthy
  data. Its score saturates around 25 % wear, so it cannot say *how* worn a machine is. The Mahalanobis distance keeps
  growing with wear, so it gives the graded health % and the RUL trend. Risk combines them.
* **How is "contribution" computed?** For the scaled reading `z` and the inverse covariance `P` of healthy data,
  `d² = Σᵢ zᵢ (Pz)ᵢ`; each sensor's term (clipped at 0) over the sum is its share, smoothed over 30 s.
* **How good is the remaining-life estimate?** `ml/evaluate.py` scores it at 30-90 % of life on 23 cycles: mean error
  ~7 days overall, ~3 days in the second half (synthetic; 5-10 days on the held-out pipeline machine), biased
  slightly early (the safe side). The 80 % range covers the truth in ~74 % of points. It needs a trend, so it is blank while the machine is healthy.
* **Why not ONNX / scoring inside Node?** Scoring is more than the forest: rolling medians, isotonic calibration,
  Mahalanobis and the RUL fit. Porting all of it to ONNX/TypeScript would duplicate the maths in two languages; the
  FastAPI service is small, tested, and the backend survives it going down (scores resume, a system alert is raised).
* **Is it secure?** Login with roles on every route and the WebSocket, brute-force lockout, passwords for OPC UA never
  returned by the API, OPC UA Sign/SignAndEncrypt with certificates, CORS closed by default. Not done: HTTPS termination
  (put nginx/Caddy with a certificate in front) and per-user accounts in a database.
* **Why not just tune 3σ limits per sensor?** Smoothed 3σ rules fire about as early on this simulator, because every
  sensor drifts in one direction, but they gave 0.08-0.17 false alarms per hour on healthy data; the AI warning had none.
* **What does a real plant need?** Healthy data for training (no labels); run-to-failure histories (or the `linear`
  mapping) for graded health; an OPC UA / Modbus endpoint; and, for real-time RUL, a longer health history.
