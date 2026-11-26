# Predict-Twin — Phase 2B plan: better UI/UX, configurable machines, Raspberry Pi 4B

*26 Nov 2026. Builds on Phase 2. **Status: implemented** (see CHANGELOG v0.7-phase2b); the hardware fault experiments (C5) need the real Pi.*

Three goals:

1. **UI/UX that feels like a product:** navigation and a back button everywhere, less scrolling, clear states.
2. **Machines and sensors are configured, not hard-coded:** add a machine from the UI, give it any set of sensors, and the
   whole stack (ingest, storage, model, alerts, dashboard) follows.
3. **A real machine:** a Raspberry Pi 4B publishes its own health over OPC UA as machine `PI1`, scored by a load-aware model.

Goal 2 is the foundation for goal 3 (the Pi has different sensors from the pumps), so it comes before the Pi work.

---

## Decisions I've taken (change any of them before we start)

| Question | Decision | Why |
|---|---|---|
| How to store readings with any sensor set | **One row per machine per second with a `values JSONB` column** (`{"cpu_temp": 61.2, ...}`) in a new `readings` table. The old `sensor_readings` stays readable through a view. | Keeps the "1 row/s" merge model, the scoring windows and the bucket queries simple. A long/narrow table (one row per sensor value) would be ~10× more rows for no benefit at this scale. |
| How a machine's sensors are described | **Profiles** (templates) + per-machine sensor rows in the DB. Profiles ship as JSON: `pump` (today's 4 sensors) and `raspberry-pi-4b`. A custom machine starts from a profile or from scratch. | Adding "another pump" is one click; a new kind of machine is a sensor list you fill in once. |
| More than one OPC UA server | **One OPC client per endpoint** (simulator on the PC, agent on the Pi). | The Pi is its own server on the network. |
| Model for a new/custom machine | **Learn from its own healthy data, from the UI:** a new machine shows *"Learning baseline 12 / 30 min"*, then a **Train model** button. Uses the `linear` Mahalanobis mapping (no failure labels needed) + IF early warning. | A real plant has no wear labels for a new machine. This is the honest default. |
| Pi agent language | **Python** (`asyncua` + `psutil` + `vcgencmd`) running as a systemd service on the Pi. | Light on the Pi, easy to read hardware values, no Node toolchain needed there. |
| Pi model | **Load-aware thermal model:** learn *expected* CPU temperature from load (and clock), then score the **residual** (too hot *for this load*), plus IF/MD on the full feature set. Throttling and under-voltage are **rule alerts**, not ML. | A busy Pi runs hot; that is not a fault. Too hot for the load is (bad fan, dust, airflow). Throttle flags are already facts. |
| No Pi at hand (review laptop, CI) | `pi-agent --simulate` runs the same agent with a thermal model on the PC. | The demo and tests never depend on the hardware being there. |
| UI framework | Keep React + Vite + Recharts, **no component library**. Add a small set of in-house components (Button, Tabs, Dialog, Menu, Skeleton). | Current look is fine; it needs structure, not a new design system. Avoids a heavy dependency. |

---

## WS-A — UI/UX overhaul (≈ 3-4 days)

What's wrong today: no back button or breadcrumbs that feel like navigation; the machine page is one long scroll;
simulator controls are mixed with monitoring; no loading or empty states; destructive buttons have no confirmation;
nothing tells you the socket dropped; no way to jump between machines.

### A1. App shell
- **Left sidebar** (collapsible; bottom tab bar on phones): Fleet, Alerts (with count), Machines (settings), and a
  connection indicator (Live / Reconnecting… / Backend offline).
- **Top bar per page:** ← **Back** button (browser history, falls back to the parent page), breadcrumbs
  (`Fleet / M1 / Sensors`), page title, page actions on the right.
- **Machine switcher** in the machine page header: dropdown with every machine + its health dot, `[` / `]` keys for
  previous/next.
- **Theme toggle** (light / dark / system), remembered per browser.
- Global **offline banner** when the WebSocket is down, with auto-retry countdown.

### A2. Fleet page
- **Summary strip:** machines healthy / degraded / critical / offline, open alerts (critical count highlighted).
- Cards get a coloured status edge, profile icon (pump / Pi), "last seen" time, and a 1-line reason
  ("Current driving anomaly, 34 %").
- **Filter + sort + search** row: status chips, profile filter, sort by health / name / alerts.
- **Grid ↔ table view** toggle (table is better with many machines).
- Skeleton cards while loading; empty state with an **Add machine** button.

### A3. Machine page → tabs
`Overview` · `Sensors` · `Alerts` · `Events` · `Settings`
- **Overview:** KPI row, digital twin, health chart with alert markers (as today), "what's driving it", and a short
  **"What happened"** timeline (last 10 events: alert raised, reset, mode change).
- **Sensors:** one chart per sensor, generated from the machine's sensor config, with limits; table view toggle;
  CSV export of the visible range.
- **Alerts:** this machine's alerts with filters and bulk acknowledge.
- **Events:** full timeline (alerts, resets, mode/speed changes, model trained, connection lost/restored).
- **Settings:** name, location, sensors and limits, model status (see WS-B). Simulator controls move here into a
  clearly labelled **"Simulation controls"** panel, shown only for simulated machines.
- Destructive actions (**Reset**, **Force failure**, **Delete machine**, **Retrain**) open a **confirm dialog**.

### A4. Polish
- Consistent spacing/type scale tokens, 40 px minimum touch targets, visible focus rings, `aria-live` for live values.
- Charts: crosshair tooltips everywhere, a table view for every chart, units on every axis, colour never alone.
- Toasts: group bursts ("3 alerts on M2"), "View" action, pause auto-hide on hover.
- Alerts page: bulk select, time range filter, CSV export, deep links (`/alerts?machine=M2&status=open`).
- URL state: tab, range and filters live in the URL so a link reproduces the view.

---

## WS-B — Configurable machines & sensors (≈ 4-5 days)

### B1. Data model (migration 006)
```sql
CREATE TABLE opc_endpoints (id SERIAL PRIMARY KEY, name TEXT UNIQUE, url TEXT NOT NULL, enabled BOOLEAN DEFAULT true);

ALTER TABLE machines
  ADD COLUMN profile TEXT NOT NULL DEFAULT 'pump',          -- pump | raspberry-pi-4b | custom
  ADD COLUMN endpoint_id INT REFERENCES opc_endpoints(id),
  ADD COLUMN simulated BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN twin TEXT;                                      -- which twin visual: pump | pi | generic

CREATE TABLE machine_sensors (
  machine_id INT REFERENCES machines(id) ON DELETE CASCADE,
  key TEXT,                 -- 'temperature', 'cpu_temp', ...
  label TEXT, unit TEXT, digits SMALLINT DEFAULT 1,
  node_id TEXT NOT NULL,    -- full OPC UA NodeId, e.g. ns=1;s=PI1.CpuTemp
  kind TEXT DEFAULT 'analog',              -- analog | flag (bit fields, booleans)
  model_feature BOOLEAN DEFAULT true,      -- fed to the ML model
  limit_op TEXT, limit_value REAL, limit_clear REAL,   -- plant limit (optional)
  twin_part TEXT,                          -- which twin component it colours
  sort SMALLINT DEFAULT 0,
  PRIMARY KEY (machine_id, key)
);

CREATE TABLE readings (machine_id INT, ts TIMESTAMPTZ, values JSONB NOT NULL, quality SMALLINT, sim JSONB,
                       PRIMARY KEY (machine_id, ts));
CREATE TABLE machine_events (id BIGSERIAL PRIMARY KEY, machine_id INT, ts TIMESTAMPTZ DEFAULT now(),
                             kind TEXT, detail JSONB);
```
- Backfill `readings` from `sensor_readings`; replace `sensor_readings` with a **view** of the same shape for the pump
  profile, so `generate_dataset.py`, the notebooks and the Phase 2 API keep working.
- M1-M3 get `profile='pump'`, `simulated=true`, their 4 sensor rows and the simulator endpoint.

### B2. Profiles
`backend/src/profiles/pump.json`, `raspberry-pi-4b.json`: sensor list (key, label, unit, node name template,
limits, twin part), twin type, default alert rules, model recipe. Creating a machine copies the profile's sensors into
`machine_sensors`; after that the machine is independent (edit limits per machine).

### B3. Backend becomes sensor-agnostic
- **Merger**: completes a row when *that machine's* configured sensors have arrived (not a fixed four).
- **OPC**: endpoint registry → one client per endpoint; machines subscribe through their endpoint; **hot add/remove**
  without a restart; `GET /api/opc/endpoints/:id/browse?node=` to explore a server's address space (used by the wizard).
- **Threshold alert rules** are generated per machine from `machine_sensors` limits (`TH_<SENSOR>`); `limits.json`
  becomes the pump profile's defaults. **Flag sensors** (e.g. Pi under-voltage) get "raise when set" rules.
- **API:** `GET/POST/PATCH/DELETE /api/machines`, `GET/PUT /api/machines/:id/sensors`, `GET /api/profiles`,
  `GET/POST /api/opc/endpoints`, `POST /api/opc/endpoints/test`, `GET /api/machines/:id/events`,
  `GET /api/machines/:id/readings.csv`.
- WebSocket `reading.data.values` is a map; frontend renders whatever sensors the machine has.

### B4. Model per machine
- Bundle gains `features` from the machine's `model_feature` sensors (already a field in v2 bundles).
- Scorer: `models/<machine>.joblib` → profile model → *no model* (returns `status: "untrained"`, worker stores
  nothing, UI shows the learning state).
- **New scorer endpoint `POST /train`** `{machine, features, from, to}`: reads healthy rows from the DB, fits
  IF + Mahalanobis (`md_mode="linear"`; calibrates the failed end from the healthy distribution's tail when there is no
  failure data), saves `models/<machine>.joblib`, returns a short report (rows used, envelope, false-alarm rate on a
  held-out healthy slice).
- **Model status** per machine: `untrained` → `learning` (collecting baseline, needs ≥ 30 min healthy by default) →
  `ready (trained <date>, n rows)`; **Retrain** button with the date range to use.

### B5. Add-machine wizard (`Machines → + Add machine`)
1. **Basics:** name, location, profile (Pump / Raspberry Pi 4B / Custom).
2. **Connection:** pick or add an OPC UA endpoint, **Test connection**, node prefix (profiles fill node IDs from it).
3. **Sensors:** table pre-filled from the profile; for Custom, **Browse server** opens the address-space tree and you
   click variables to add them; set key, label, unit, limit, "use in model", twin part. Live preview of current values.
4. **Review & create:** summary, then the machine appears on the fleet page in *learning* state.

Edit = the same screens from the machine's Settings tab. Disable (keeps history) and Delete (confirm, cascades).

### B6. Generic twin
Machines without a dedicated visual get a **sensor tile twin**: one tile per sensor coloured by σ deviation, sized by
contribution. Pumps keep the pump SVG; the Pi gets its own (WS-C).

---

## WS-C — Raspberry Pi 4B as a real machine (≈ 3-4 days)

### C1. What the Pi 4B can report
| Key | Source | Notes |
|---|---|---|
| `cpu_temp` °C | `vcgencmd measure_temp` / `/sys/class/thermal/thermal_zone0/temp` | main signal |
| `cpu_load` % | `psutil.cpu_percent()` (1 s) | the *condition*, not a fault |
| `load_1m` | `os.getloadavg()` | thermal lag friendly |
| `cpu_freq` MHz | `vcgencmd measure_clock arm` | drops when it throttles |
| `core_volts` V | `vcgencmd measure_volts core` | |
| `throttled` flags | `vcgencmd get_throttled` | bit 0 under-voltage now, 1 freq capped, 2 throttled, 3 soft temp limit; bits 16-19 "has occurred" |
| `mem_used` %, `disk_used` % | `psutil` | slow drift, mostly for alerts |
| `uptime` s | `psutil.boot_time()` | detects reboots |
| `fan_rpm` (optional) | GPIO tach input | only if your fan has a tach wire; the official Pi 4 case fan does not |

Pi 4B has no input-voltage or fan-speed sensor built in (those are Pi 5 features), so they are left out by default.

### C2. Pi agent (`pi-agent/`)
- `agent.py`: OPC UA server on `opc.tcp://<pi>:4840/UA/PredictTwin`, object `PI1`, one variable per key above,
  1 s sampling, same timestamp for all values of a tick (so the backend merger works unchanged).
- Writable `PI1.Annotation` string (e.g. "fan unplugged") so fault experiments are logged as machine events.
- `--simulate`: same server on the PC with a thermal model (temp follows load with lag; a "fan_ok" knob changes the
  thermal resistance; random under-voltage events), for demos without the board.
- `install.sh`: venv, `pip install asyncua psutil`, systemd unit `predict-twin-agent.service`, opens port 4840.
- `baseline.sh`: runs `stress-ng --cpu 4 --cpu-load L` for L = 0, 25, 50, 75, 100 % (default 6 min each, 2 rounds,
  ≈ 1 h) so the model sees healthy behaviour across loads.

### C3. Pi model (load-aware)
- **Expected temperature model:** `cpu_temp ≈ f(load_1m, cpu_load EWMA 60 s, cpu_freq)`, a small gradient-boosted
  or piecewise-linear regressor fitted on the healthy baseline. Residual `r = cpu_temp − expected`, scaled by its
  healthy σ.
- **Health:** Mahalanobis on `[r, freq drop vs requested, core_volts]` (+ IF early warning), `linear` mapping. Health
  falls when the Pi is *too hot for its load* or the clock sags.
- **Rule alerts** (not ML): `PI_UNDERVOLTAGE` (bit 0), `PI_THROTTLED` (bit 2), `PI_SOFT_TEMP_LIMIT` (bit 3),
  `PI_REBOOTED` (uptime reset), disk > 90 %.
- Training: `train_profile.py --machine PI1 --from --to`, or the **Train model** button (WS-B4) once the baseline ran.

### C4. Pi twin visual
Board SVG: **SoC** (temperature residual), **heatsink/fan** (cooling efficiency = residual trend), **power input**
(under-voltage flags), **RAM**, **SD card** (disk). Shows load % and clock on the SoC, and a throttle badge.

### C5. Demo & evaluation on real hardware
1. Baseline done, model trained, Pi at 100 % load with fan: health ~100 %.
2. **Unplug the fan / cover the heatsink** (load stays at 100 %): residual climbs → AI early warning and health drop
   **before** the Pi sets its own soft-temp-limit/throttle bits (~80 °C). The chart shows AI marker first, throttle
   marker later.
3. **Weak phone charger:** `PI_UNDERVOLTAGE` fires within seconds.
4. Each run is logged with `PI1.Annotation` start/end, so `evaluate_pi.py` can report the lead time of the AI warning
   over the Pi's own throttle flag across several runs.
Both experiments are safe: the Pi protects itself by throttling.

---

## Order and effort

| Step | Work | Days |
|---|---|---|
| 0 | Finish Phase 2 WS7 (collection is running now → train v2, evaluate, smoke × 3, tag `v0.6-phase2`) | 0.5 |
| 1 | **A1** app shell, back button, breadcrumbs, machine switcher, tabs skeleton, confirm dialogs | 1.5 |
| 2 | **B1-B3** generic data model, profiles, sensor-agnostic backend, multi-endpoint OPC | 3 |
| 3 | **B4-B6** per-machine models + `/train`, add-machine wizard, generic twin | 2.5 |
| 4 | **C1-C4** Pi agent (+ `--simulate`), Pi profile, load-aware model, Pi twin | 3 |
| 5 | **A2-A4** fleet/alerts/sensors polish, events timeline, CSV export | 1.5 |
| 6 | **C5** hardware experiments, `evaluate_pi.py`, docs, demo script, tag `v0.7` | 1 |
| | **Total** | **≈ 13 days** |

Steps 1 and 2 can start right after step 0. The UI shell (step 1) is deliberately first so the rest lands in the new layout.

## What I need from you

1. **Pi setup:** Raspberry Pi OS 64-bit (Bookworm), on the same Wi-Fi/LAN as the laptop, SSH enabled. Tell me its
   IP/hostname when it's ready. Does your fan have a tach wire (3-pin/4-pin) or is it the 2-pin case fan?
2. OK with the **JSONB `readings` table + compatibility view** (B1)? It's the one change that touches stored data.
3. Anything in the UI you specifically dislike or want first (screens, colours, layout)? Otherwise I follow A1 → A4.

## Definition of done

- [ ] Back button + breadcrumbs on every page; machine switcher; machine page in tabs; confirm dialogs
- [ ] A new pump and a custom machine can be added from the UI without editing code or restarting anything
- [ ] A machine with different sensors flows end to end: ingest → storage → learning → train → live health → alerts → dashboard
- [ ] PI1 live on the fleet page from a real Pi 4B (and from `--simulate` without one)
- [ ] Fan-off experiment: AI warning before the Pi's own throttle flag, measured over ≥ 3 runs
- [ ] Phase 2 smoke test still passes; new tests for the merger with arbitrary sensors, profiles, `/train`, the Pi model
