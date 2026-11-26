# Changelog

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
