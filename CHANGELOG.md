# Changelog

## Unreleased (11 Dec 2026)

### Added
- **Ultrasonic level sensor LEVEL1** (profile `ultrasonic-level`): served by the device emulator on `:4843` next to
  PCB1 and LASER1. A 2 m tank fills and drains in a ~6-minute cycle; the sensor publishes level, distance, echo
  strength, distance noise, ring-down time, transducer temperature and supply voltage. Fault switches
  `LEVEL1.Sim.FaceClean` (condensation / foam on the face: weak echo, noisy distance) and `LEVEL1.Sim.TransducerOk`
  (ageing piezo: longer ring-down, weaker echo); the model uses echo, noise and ring-down.
- **Built-in 3D twin `level`:** cut-away tank whose liquid follows the measured level, ultrasonic pulse and echo
  (fainter when the echo is weak), droplets on the transducer face when it fogs up; parts transducer face, piezo
  transducer, tank & liquid (high-level limit), housing & electronics.
- **Raspberry Pi 4B over MQTT** (Pi lab page `/pi-lab`): `pi-agent` publisher (`npm run mqtt`, service via
  `install-mqtt.sh`) sends the Pi's state every second; the page shows it live (3D twin with a no-fan option,
  charts, interfaces, USB, processes), scores it with the Pi model, records a healthy baseline and trains this Pi's
  own model (`PILAB-<hostname>`). API `/api/pi-lab/*`, broker settings in memory (`PI_LAB_MQTT_*` defaults).
- `npm run setup` adds LEVEL1; `PROJECT_OVERVIEW.md` describes the whole project in one file.

## v1.2 (10 Dec 2026)

### Added
- **Data retention** (migration 012): the backend deletes per-second readings and health scores older than
  `RETENTION_RAW_DAYS` and the 10-minute health history older than `RETENTION_HISTORY_DAYS`, in small batches per
  machine under a database lock; alerts and machine events are never deleted. **Off by default** (keeps everything).
  Admin API `GET /api/system/storage`, `POST /api/system/retention/run`; every run is logged (`retention_runs`).
- **System page** for admins (`/system`): database size, size / rows / oldest and newest data per table, retention
  settings, last cleanup, "Run cleanup now".
- **Batched scoring:** `POST /score/batch` scores many machines with one Isolation Forest call per model (same numbers
  as `/score`); optional `since` returns only new results. The backend sends `SCORE_BATCH` machines per request
  (default 25); `SCORER_WORKERS` sets the scorer's worker processes in the Docker stack.
- **Browser tests:** Playwright suite `frontend/e2e/` (`npm --prefix frontend run e2e`) in the installed Edge / Chrome:
  M1 degrade → alerts → reset, LASER1 dirty lens, add a machine with Sign & encrypt and every twin option (upload,
  text → 3D, photo → 3D, placed parts), Users / Account pages, long-term health. Runs against `npm run dev` or the
  Docker stack.

### Fixed
- **Docker: PCB1 and LASER1 were never scored:** an old `models` volume hid models added to the image later. The
  scorer now copies its shipped models into the volume at start when missing or newer (`ml/service/seed_models.py`).
- **Docker: the backend's OPC UA client certificate changed on every rebuild,** so the one-time trust for secure
  connections had to be repeated. It is now kept in the `pki-backend` volume (`OPCUA_PKI_DIR`).
- Machine page showed "OPC UA offline" when opened from the fleet (the last status per machine is now kept).
- App users had no "Password" link right after login; the login answer now includes `user.source`.
- A first batched load test scored nothing: 4 batches queued past a 4 s timeout inside the one scorer process. A
  batch's timeout now grows with its size and 2 batches are in flight by default.

### Changed
- **Load test, 200-400 pumps** (`scripts/loadtest-results.md`): one scorer process scores **400 pumps** with a 5.8 s
  median delay (v1.1: about 250 at 7 s); at 200 pumps the scorer needs 50 % of a core instead of 78 %.

## v1.1 (9 Dec 2026)

### Added
- **Remaining useful life at real speed:** health averaged per 10 minutes (`health_history`, migration 010) since the
  last reset, model training or speed change; the scorer fits RUL on it when the 5-minute window has no trend.
  `GET /api/machines/:id/health/history`; health rows carry `rulSource` (`history` | `window`). Evaluation:
  `ml/evaluate_rul_history.py`.
- **Users in the database** (migration 011): scrypt password hashes, admin API `/api/users`, `POST /api/auth/password`;
  `.env` users are copied in at start and stay managed in `.env`; role / password changes end that user's sessions.
- **HTTPS in the Docker stack:** https://localhost:8443 with a self-signed certificate made on first start
  (`TLS_HOSTS` for extra names); http://localhost:8080 redirects; Secure session cookie.
- **OPC UA certificate trust:** in the stack the servers trust a client only after `npm run opcua:trust`
  (`scripts/opcua-trust.mjs`); server PKI folders are Docker volumes.
- **Load test:** `scripts/loadtest.ts`, results in `scripts/loadtest-results.md`.
- **Frontend tests:** Vitest + Testing Library in jsdom, 72 tests for the login flow, role-aware controls (with the real
  role rule from `styles.css`), alerts list and toasts, add-machine wizard and machine editor, remaining-useful-life
  card, long-term health card, Users and Account pages and the API client. `npm test` in `frontend/`; the root
  `npm test` now runs them too.
- **Long-term health** card on the machine overview (mean and lowest health per 10 minutes, 7 / 30 days, table, CSV);
  the remaining-life card says "from N days of history" when the estimate comes from it. Needs the
  `/health/history` endpoint from `feat/v1.1-backend`; with an older backend the card says the history is not available.
- **Users** page for admins (`/users`): add, change role, set password, remove; `.env` users read-only; the last admin
  and your own account cannot be demoted or removed. **Account** page (`/account`) to change your own password.

### Fixed
- **Scoring under load:** the worker sent every machine's /score request at once; they timed out in the scorer queue
  and were thrown away (at 200 pumps nothing was scored). Now at most `SCORE_CONCURRENCY` (default 4) are in flight:
  200 pumps scored with a 7 s median delay.
- Add-machine wizard: a new **simulated pump** no longer keeps the pump profile's node prefix `M1` (it pointed at the
  existing M1 on the simulator); the machine name is used, as the placeholder said.
- An expired session during a 3D model upload now brings back the login form instead of only an error text.

### Changed
- **README redesigned:** animated banner, data-flow and lead-time graphics (`docs/*.svg`), badges, Mermaid
  diagrams (architecture, scoring sequence, machine and alert life cycles, model, wizard, twins, releases, tests),
  collapsible reference sections; security and limitations brought up to date for v1.1.
- `DEMO.md` corrected after an API-level rehearsal (local login needs `AUTH_*` in `backend/.env`; leave the OPC UA user
  empty for the simulators; dirty-lens wording and button names).

## v1.0 (Phase 3: security, deployment, RUL, notifications)

### Added
- **Login and roles** (`backend/src/auth.ts`): viewer / operator / admin from environment variables, signed HttpOnly
  session cookie (Bearer token for scripts), role check on every `/api` route and on the WebSocket upgrade, lockout after
  repeated failed logins, acknowledgements record the signed-in user. UI: login page, user chip, controls hidden per role.
  Scripts (`smoke`, `setup`, `collect.py`, Pi experiment) sign in with `PT_USER` / `PT_PASSWORD`.
- **OPC UA security:** per-connection Sign / SignAndEncrypt (Basic256Sha256, Aes128_Sha256_RsaOaep, Aes256_Sha256_RsaPss)
  and user login, backend defaults from `OPCUA_*`; passwords masked in the API. Simulator, device emulator and Pi agent:
  `OPCUA_ALLOW_INSECURE`, `OPCUA_USER` / `OPCUA_PASSWORD`, `OPCUA_AUTO_ACCEPT_CERTS`, own PKI folders.
- **Notifications:** email (SMTP, nodemailer) and SMS (Twilio REST) next to the webhook, minimum severity per channel,
  cooldown per machine + rule (`backend/src/alerts/notify.ts`).
- **Remaining useful life** (`ml/predict_twin_ml/rul.py`): linear/quadratic wear trend since onset (AIC), 80 % range from
  a block bootstrap and a split-conformal band; `/score` returns `rul_low_s` / `rul_high_s` / `rul_model`, migration 009
  stores them, the machine overview shows "≈ 45 days (38-52)". `evaluate.py` reports RUL error, bias and coverage.
- **Docker:** Dockerfiles for backend, scorer, simulator / device emulator, Pi agent and frontend (nginx, same-origin
  proxy for `/api` and `/ws`); `docker-compose.app.yml`, `npm run stack`, one-shot `setup` container.
- **CI:** GitHub Actions: typecheck + tests per package, frontend build, pytest, Docker stack + smoke test.
- **Twins:** free **text → 3D** on the local GPU (SD-Turbo picture → Hunyuan3D shape), optional "Digital twin" step at
  the end of the add-machine wizard, fleet cards show a stored preview of large `.glb` models, `npm run dev` starts
  `twin-gen` when it is installed.
- `REPORT.md` (final report), `DEMO.md` rewritten for v1.0.

### Changed
- CORS is closed by default (`CORS_ORIGINS` to allow other origins); the UI is same-origin.
- `npm run setup` takes `DEMO_*_ENDPOINT` and corrects existing demo connections (Docker host names).
- The overview KPI "Time to failure" is now "Remaining useful life" with its 80 % range.

### Not done (by decision)
- ONNX scoring in Node: the scoring is more than the forest (smoothing, isotonic calibration, Mahalanobis, RUL), so it
  stays in the tested FastAPI service; see REPORT.md §8.


## v0.8-twins (3D digital twins and twin generation)

### Added
- **Interactive 3D twins** (three.js / react-three-fiber): motor + pump, Raspberry Pi 4B, sensor PCB, laser distance
  sensor. Rotate, zoom, click a part for its sensors; parts are coloured by their state; small spinning twins on fleet cards.
- **Device emulator** (`simulator/src/devices.ts`, OPC UA `:4843`): PCB1 and LASER1 with fault switches (dirty lens,
  ageing diode, failing regulator …) driven from the UI (`SimSwitches`). Profiles `pcb-sensor` and `laser-distance`.
- **Auto twins:** any machine without a built-in model gets a twin built from its sensor list (sensors grouped into
  parts, one 3D module per part); it follows the sensor list when that is edited.
- **Bring your own model:** upload a `.glb` (up to 60 MB) in Settings → Digital twin, click to place each part; named
  meshes are linked and change colour.
- **AI generation:** `twin-gen/` turns a photo into a 3D model on the local GPU (Hunyuan3D-2mini, ~45 s on an
  RTX 5050, free; `npm run twin-gen:install`, `npm run twin-gen`). Optional Meshy API (`MESHY_API_KEY`) for text/photo → 3D.
- Migration 008 (`machines.twin_spec`), twin API `/api/machines/:id/twin…` (`backend/src/twin`), models stored in
  `backend/data/twins/`. Twin tests in `backend/test/twin.test.ts`.
- `npm run setup` (`scripts/setup-demo.mjs`, was `add-demo-machines.mjs`) adds PI1, PCB1 and LASER1.

### Removed
- The ifm IO-Link master emulator and its AL1342 / IoT Core templates (replaced by the device emulator). The Modbus TCP
  and ifm IoT Core drivers stay, so real ifm masters can still be added as Custom machines.

### Notes
- Hunyuan3D-2 is under the Tencent Hunyuan 3D 2.0 Community License (not valid in the EU, UK and South Korea).
- The Meshy path is tested only against a mock server (no API key).


## v0.7-phase2b (UI/UX, configurable machines, Raspberry Pi, ifm IO-Link masters)

### Added
- **UI/UX:** sidebar with live machine health, Back button + breadcrumbs, machine switcher (`[` / `]`), machine page
  tabs (Overview / Sensors / Alerts / Events / Settings), theme toggle, connection-lost banner, confirm dialogs,
  skeletons and empty states, fleet summary/search/filters/table view, CSV export, bulk alert actions, events timeline.
- **Configurable machines:** add / edit / disable / delete machines from the UI (4-step wizard), any sensor set,
  three connection types: **OPC UA** (with address-space browser), **Modbus TCP** (registers, 16/32-bit, float, bit
  fields, scale/offset) and **ifm IoT Core JSON** (IO-Link pdin bit fields). Live reconfiguration, no restart.
- **Templates** (`backend/profiles`): pump, Raspberry Pi 4B, ifm AL1342 (Modbus TCP), ifm IoT Core master, custom.
- **Per-machine models:** new machines learn from their own healthy data (`POST /train`), learning progress in the UI;
  plant-limit and flag alert rules generated per machine from its sensors.
- **Raspberry Pi 4B agent** (`pi-agent/`): OPC UA server on the Pi (systemd install script, stress-ng baseline script),
  `--simulate` thermal model with fan / load / power knobs; **load-aware** model (excess temperature over what the
  load explains); Pi board twin.
- **ifm IO-Link master emulator** (Modbus TCP + IoT Core) and `Simulator.AddMachine` for new simulated pumps.
- Migrations 006 (machine events) and 007 (connections, machine_sensors, JSONB `readings`; `sensor_readings` kept as a view).

### Changed / fixed
- Readings are stored as JSONB values per machine-second; LiveReading carries `values` (pump keys still at top level).
- OPC UA sensors are monitored with trigger StatusValueTimestamp: values that never change (flags, disk usage) still
  complete a row every second instead of being forward-filled as "uncertain".
- TypeScript configs use `moduleResolution: bundler` (VS Code's TypeScript 6 flagged `node` as deprecated).

### Deviations from PLAN_PHASE2B.md
- **Pi agent in Node/TypeScript instead of Python:** reuses the simulator's OPC UA stack; no new Python wheels on
  Windows (Smart App Control) and Node 20 runs fine on a Pi 4B.
- **Pi model:** instead of a separate gradient-boosted regressor, a degree-2 polynomial ridge fit of temperature on
  load/clock gives the residual; it is part of the same bundle and scored with IF + Mahalanobis.
- **ifm AL1342 speaks Modbus TCP, not OPC UA** (per its datasheet), so a Modbus driver and an IoT Core driver were
  added. The AL1342 template's register addresses match the emulator and must be adapted from the device manual.


## v0.6-phase2 (Phase 2: 30 % → 60 %)

### Added
- **Repo hygiene:** git repository (tag `v0.3-phase1` = Phase 1 baseline), root `npm run dev` (simulator, backend,
  scorer, frontend via `concurrently`), `npm test` (vitest + pytest), `npm run smoke`, `.env.example` for every service.
- **Multi-machine simulator:** `simulator/machines.json` (M1-M3: seeds, wear-rate multipliers, start states) on one OPC UA
  server; `MachineSim` with a seeded PRNG. M1's NodeIds are unchanged.
- **DB migrations:** `db/migrations/NNN_*.sql` + runner (`MIGRATE_ON_START`, `npm run migrate`) replacing `sequelize.sync()`.
  002 machine registry, 003 v2 health columns + `(machine_id, ts)` unique index, 004 alerts.
- **Backend:** one OPC session for all enabled machines, pure `Merger` keyed by (machine, second), per-machine status,
  `GET /api/fleet`; live scoring worker; health endpoints with `date_bin` downsampling (`?bucket=1s…15m`, also on
  readings); alert rule engine + alerts API; `GET /api/config/limits`.
- **ML:** `collect.py` (unattended collection through the real pipeline), multi-machine `generate_dataset.py`
  with machine-level hold-out, scoring v2 (IF early warning + Mahalanobis graded health, contributions, σ deviations,
  risk v2, TTF estimate), `/score` v2 contract, `train_v2.ipynb`, `evaluate.py` → `reports/eval_v2.md`.
- **Frontend:** fleet page, machine page with KPIs, digital-twin SVG, health/risk chart with alert markers and range
  selector, alerts page, toasts, header bell.
- **Tests:** simulator physics/modes, merger, ring buffer, scoring worker, alert engine, query validation (vitest);
  scoring v2, `/score` contract, v1 fallback (pytest); end-to-end `scripts/smoke.ts`.

### Changed
- WebSocket messages all carry `machineId`; `status` messages are per machine (a superset of the Phase 1 `OpcStatus`).
- `/api/status` keeps the Phase 1 `opc` object and adds `machines[]` and `scorer`.
- Plant alarm limits live in `backend/src/alerts/limits.json` only; the frontend and `ml/evaluate.py` read them from there.

### Deviations from the Phase 2 spec (and why)
- **`collect.py` uses `httpx`** instead of `requests`: httpx is already pinned in `ml/requirements.txt`, so no new package
  was needed. `pytest` is the only new Python dependency (`ml/requirements-dev.txt`).
- **Root scripts call Python through `scripts/py.mjs`**, which picks `ml/.venv` on Windows or Unix; a bare
  `python` in `npm run scorer` would miss the venv.
- **`generate_dataset.py --manifest`/`--since`** were added so a dataset contains exactly one collection run, not Phase 1
  rows or manual test runs that live in the same database.
- **Isotonic MD mapping is fitted on the excess over a healthy envelope and turned into a continuous ramp.** The raw
  isotonic staircase jumped from 100 % to ~90 % at the edge of the healthy cloud, so normal noise made health flicker.
  Distances inside the 99.9th percentile of healthy `d` now read ~100 %, and the ramp through the isotonic block centres
  stays monotone. The fitted `IsotonicRegression` is still stored in the bundle (`md_calib.iso`).
- **Monotonicity test scope:** health must be non-increasing within 2 % **from 15 % wear to failure**. Below ~10-15 %
  wear the drift is inside sensor noise (a healthy-noise excursion can read like 9 % wear), so no detector can be
  monotone there.
- **`/score` returns every row with a `warmup` flag** (first `smoothing_s − 1` rows of the window) instead of dropping them;
  the worker skips flagged rows. Without this, the first unsmoothed samples after a reset raised false early warnings.
- **The `health` WebSocket message carries only the newest row per scoring pass** (as specified). The live chart fetches
  the rows in between over REST after each message, so it still shows 1 Hz data.
- **Resets done outside the API** (e.g. `Mx.Reset()` called from UaExpert) are detected from the simulator's wear jumping
  back to 0, so scoring history and alerts are cleared in that case too.
- **Migration 005 `machines.last_reset_at`** (not in the spec): found while testing a backend restart. Seeding the
  scoring buffer from the DB pulled in readings from *before* a reset, so a freshly repaired machine scored as failed
  and raised false AI alerts. Resets are now recorded and seeding starts after the last one.
- The **TTF projection** is shown as "≈ N days at real speed · estimate" and only while health is falling.
- A few commits group two tasks where splitting them would have left a commit that does not build
  (noted in the commit messages).
