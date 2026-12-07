"""Automated data collection through the real pipeline (simulator -> backend -> Postgres).

Drives the **backend REST API** (never OPC UA directly) for every machine in
parallel threads:

    reset; mode normal; wait --normal-min                  # healthy training data
    repeat --cycles:
        reset; mode normal; wait --lead-in-min             # healthy lead-in
        speed --speed; mode degrading
        poll status every 2 s until mode == failed (timeout 15 min)
        wait --failed-s in failed
    reset; mode normal

    python collect.py                       # ~75 min for M1-M3 with defaults
    python collect.py --normal-min 2 --cycles 1 --lead-in-min 0.5   # quick dry run

Writes a manifest data/collect_<UTC timestamp>.json with the start/end of every
phase per machine, so the run can be audited and exported with
`generate_dataset.py --manifest data/collect_<...>.json`.
"""
from __future__ import annotations

import argparse
import json
import os
import threading
import time
from datetime import datetime, timezone
from pathlib import Path

import httpx

DEFAULT_BACKEND = os.environ.get("BACKEND_URL", "http://localhost:4000")
DEMO_SPEED = 180 * 24 * 3600 / 300  # 51840: ~5 min to failure


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


class Api:
    """Thin REST client with retries, so a short backend hiccup doesn't kill a 75-min run."""

    def __init__(self, base: str):
        self.http = httpx.Client(base_url=base.rstrip("/"), timeout=10)
        # With auth on (AUTH_ADMIN_PASSWORD on the backend) sign in with PT_USER / PT_PASSWORD.
        password = os.environ.get("PT_PASSWORD")
        if password:
            r = self.http.post("/api/auth/login", json={"username": os.environ.get("PT_USER", "admin"), "password": password})
            r.raise_for_status()
            self.http.headers["Authorization"] = f"Bearer {r.json()['token']}"

    def _call(self, method: str, path: str, **kw):
        last: Exception | None = None
        for attempt in range(10):
            try:
                r = self.http.request(method, path, **kw)
                if r.status_code < 500:
                    r.raise_for_status()
                    return r.json()
                last = RuntimeError(f"{method} {path}: {r.status_code} {r.text}")
            except httpx.HTTPError as e:
                last = e
            time.sleep(min(30, 2 ** attempt))
        raise RuntimeError(f"giving up on {method} {path}: {last}")

    def machines(self) -> list[dict]:
        return self._call("GET", "/api/fleet")

    def status(self, machine_id: int) -> dict | None:
        st = self._call("GET", "/api/status")
        return next((m for m in st.get("machines", []) if m["machineId"] == machine_id), None)

    def reset(self, mid: int):
        self._call("POST", f"/api/machines/{mid}/reset")

    def mode(self, mid: int, mode: str):
        self._call("POST", f"/api/machines/{mid}/mode", json={"mode": mode})

    def speed(self, mid: int, speed: float):
        self._call("POST", f"/api/machines/{mid}/speed", json={"speedFactor": speed})


def run_machine(api: Api, m: dict, args, log: list, lock: threading.Lock) -> None:
    mid, name = m["id"], m["name"]

    def phase(label: str, **extra):
        rec = {"machine": name, "machine_id": mid, "phase": label, "start": now_iso(), **extra}
        with lock:
            log.append(rec)
        print(f"[{name}] {label} {extra or ''}", flush=True)
        return rec

    def end(rec):
        rec["end"] = now_iso()

    rec = phase("normal")
    api.reset(mid)
    api.mode(mid, "normal")
    time.sleep(args.normal_min * 60)
    end(rec)

    for c in range(1, args.cycles + 1):
        rec = phase("lead_in", cycle=c)
        api.reset(mid)
        api.mode(mid, "normal")
        time.sleep(args.lead_in_min * 60)
        end(rec)

        rec = phase("degrading", cycle=c, speed=args.speed)
        api.speed(mid, args.speed)
        api.mode(mid, "degrading")
        deadline = time.monotonic() + args.timeout_min * 60
        failed = False
        while time.monotonic() < deadline:
            st = api.status(mid)
            if st and st.get("mode") == "failed":
                failed = True
                break
            time.sleep(2)
        rec["reached_failed"] = failed
        end(rec)
        if not failed:
            print(f"[{name}] cycle {c}: timeout before failure", flush=True)

        rec = phase("failed", cycle=c)
        time.sleep(args.failed_s)
        end(rec)

    rec = phase("final_reset")
    api.reset(mid)
    api.mode(mid, "normal")
    end(rec)


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--backend", default=DEFAULT_BACKEND)
    p.add_argument("--machines", default="", help="comma-separated names (default: every available machine)")
    p.add_argument("--normal-min", type=float, default=40)
    p.add_argument("--cycles", type=int, default=3)
    p.add_argument("--lead-in-min", type=float, default=5)
    p.add_argument("--speed", type=float, default=DEMO_SPEED)
    p.add_argument("--failed-s", type=float, default=30)
    p.add_argument("--timeout-min", type=float, default=15)
    p.add_argument("--out", type=Path, default=Path(__file__).parent / "data")
    args = p.parse_args()

    api = Api(args.backend)
    fleet = api.machines()
    wanted = {n.strip() for n in args.machines.split(",") if n.strip()}
    machines = [m for m in fleet if m["available"] and (not wanted or m["name"] in wanted)]
    if not machines:
        raise SystemExit("no available machines - are the simulator and backend running?")

    started = datetime.now(timezone.utc)
    args.out.mkdir(parents=True, exist_ok=True)
    manifest_path = args.out / f"collect_{started.strftime('%Y%m%dT%H%M%SZ')}.json"
    log: list[dict] = []
    lock = threading.Lock()
    manifest = {
        "started": started.isoformat(),
        "backend": args.backend,
        "machines": [m["name"] for m in machines],
        "settings": {k: (str(v) if isinstance(v, Path) else v) for k, v in vars(args).items()},
        "phases": log,
    }

    def save():
        with lock:
            manifest_path.write_text(json.dumps(manifest, indent=2))

    print(f"collecting from {', '.join(manifest['machines'])} -> {manifest_path}", flush=True)
    errors: list[str] = []

    def worker(m):
        try:
            run_machine(api, m, args, log, lock)
        except Exception as e:  # noqa: BLE001 - record and keep other machines going
            errors.append(f"{m['name']}: {e}")
            print(f"[{m['name']}] ERROR {e}", flush=True)

    threads = [threading.Thread(target=worker, args=(m,), daemon=True) for m in machines]
    for t in threads:
        t.start()
    while any(t.is_alive() for t in threads):
        save()
        time.sleep(10)
    manifest["finished"] = now_iso()
    manifest["errors"] = errors
    save()
    print(f"done in {(datetime.now(timezone.utc) - started).total_seconds() / 60:.1f} min; manifest {manifest_path}")
    if errors:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
