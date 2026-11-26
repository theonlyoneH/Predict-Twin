"""Export training / calibration / test data for the health models.

    # from the live pipeline (simulator -> backend -> Postgres), one collection run
    python generate_dataset.py --source db --machines M1,M2,M3 --test-machine M3 \
        --manifest data/collect_<timestamp>.json

    # or, without waiting for the simulator, from an offline replica of it
    python generate_dataset.py --source synthetic --machines M1,M2,M3 --test-machine M3

Writes:
    data/normal.csv   healthy rows (wear = 0) of every machine -> training set
    data/cycles.csv   each degradation cycle with 5 min healthy lead-in, tagged with
                      `machine`, a global `cycle` id (1..N), `t_s` and `split`:
                      'test' for cycles of --test-machine, 'calibration' for the rest.
                      Fallback (fewer than 2 calibration cycles, or no --test-machine):
                      the last cycle is 'test', all earlier ones 'calibration'.
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path

import pandas as pd

from predict_twin_ml.dataset import split_cycles
from predict_twin_ml.synthetic import DEMO_SPEED_FACTOR, simulate

HERE = Path(__file__).parent
DEFAULT_DB = "postgresql+psycopg2://predict:predict@localhost:5432/predict_twin"
OUT_COLS = ["machine", "ts", "temperature", "vibration", "current", "rpm", "quality", "sim_mode", "sim_wear"]

# Same start states / wear rates / seeds as simulator/machines.json (seeds feed numpy here).
SYNTH_MACHINES = {"M1": (7, 1.0), "M2": (11, 1.4), "M3": (23, 0.7)}


def load_dotenv(path: Path = HERE / ".env") -> None:
    """Tiny .env reader (KEY=VALUE lines) so DATABASE_URL_PY can live in ml/.env."""
    if not path.exists():
        return
    for line in path.read_text().splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            k, v = line.split("=", 1)
            os.environ.setdefault(k.strip(), v.strip())


def manifest_windows(path: Path) -> dict[str, tuple[pd.Timestamp, pd.Timestamp]]:
    """Per machine: (start of first phase, end of last phase) from a collect.py manifest."""
    m = json.loads(path.read_text())
    out: dict[str, tuple[pd.Timestamp, pd.Timestamp]] = {}
    for ph in m["phases"]:
        s = pd.Timestamp(ph["start"])
        e = pd.Timestamp(ph.get("end") or ph["start"])
        lo, hi = out.get(ph["machine"], (s, e))
        out[ph["machine"]] = (min(lo, s), max(hi, e))
    return out


def from_db(url: str, machines: list[str], windows: dict | None, since: str | None) -> pd.DataFrame:
    from sqlalchemy import create_engine, text

    engine = create_engine(url)
    query = text(
        """
        SELECT m.name AS machine, r.ts, r.temperature, r.vibration, r."current", r.rpm,
               r.quality, r.sim_mode, r.sim_wear
        FROM sensor_readings r JOIN machines m ON m.id = r.machine_id
        WHERE m.name = ANY(:machines) AND (CAST(:since AS timestamptz) IS NULL OR r.ts >= CAST(:since AS timestamptz))
        ORDER BY m.name, r.ts
        """
    )
    with engine.connect() as conn:
        df = pd.read_sql(query, conn, params={"machines": machines, "since": since}, parse_dates=["ts"])
    if windows:
        keep = pd.Series(False, index=df.index)
        for name, (lo, hi) in windows.items():
            keep |= (df["machine"] == name) & (df["ts"] >= lo) & (df["ts"] <= hi)
        df = df[keep]
    # Drop rows with a forward-filled / bad sensor value: they are not real measurements.
    return df[(df["quality"] == 0) & df[["temperature", "vibration", "current", "rpm"]].notna().all(axis=1)]


def from_synthetic(machines: list[str], normal_hours: float, cycles: int, seed: int) -> pd.DataFrame:
    frames = []
    for i, name in enumerate(machines):
        mseed, rate = SYNTH_MACHINES.get(name, (seed + 101 * i, 1.0))
        degrade_s = int(300 / rate) + 30
        schedule: list[tuple[str, int]] = [("normal", int(normal_hours * 3600))]
        for _ in range(cycles):
            # 5 min healthy, degrade until failure, 30 s failed, replace part.
            schedule += [("normal", 300), ("degrading", degrade_s), ("failed", 30), ("reset", 0)]
        df = simulate(schedule, seed=mseed + seed, speed_factor=DEMO_SPEED_FACTOR * rate)
        df.insert(0, "machine", name)
        frames.append(df)
    return pd.concat(frames, ignore_index=True)


def split_all(raw: pd.DataFrame, test_machine: str | None) -> tuple[pd.DataFrame, pd.DataFrame]:
    normals, cycles = [], []
    next_id = 1
    for name, g in raw.groupby("machine", sort=True):
        n, c = split_cycles(g.drop(columns="machine"))
        n.insert(0, "machine", name)
        normals.append(n)
        if len(c):
            c.insert(0, "machine", name)
            ids = {old: next_id + i for i, old in enumerate(sorted(c["cycle"].unique()))}
            c["cycle"] = c["cycle"].map(ids)
            next_id += len(ids)
            cycles.append(c)
    normal = pd.concat(normals, ignore_index=True) if normals else raw.iloc[0:0]
    cyc = pd.concat(cycles, ignore_index=True) if cycles else raw.iloc[0:0].assign(cycle=[], t_s=[])

    cyc["split"] = "calibration"
    if len(cyc):
        ran_to_failure = cyc.groupby("cycle")["sim_mode"].apply(lambda m: (m == "failed").any())
        if test_machine and (cyc["machine"] == test_machine).any():
            cal_ids = set(cyc.loc[cyc["machine"] != test_machine, "cycle"]) & set(ran_to_failure[ran_to_failure].index)
            if len(cal_ids) >= 2:
                cyc.loc[cyc["machine"] == test_machine, "split"] = "test"
                return normal, cyc
            print(f"warning: holding out {test_machine} leaves {len(cal_ids)} calibration cycle(s) (< 2); "
                  "falling back to 'last cycle = test'")
        elif test_machine:
            print(f"warning: test machine {test_machine} has no cycles; falling back to 'last cycle = test'")
        cyc.loc[cyc["cycle"] == cyc["cycle"].max(), "split"] = "test"
    return normal, cyc


def main() -> None:
    load_dotenv()
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--source", choices=["db", "synthetic"], default="db")
    p.add_argument("--database-url", default=os.environ.get("DATABASE_URL_PY", DEFAULT_DB))
    p.add_argument("--machines", default="M1", help="comma-separated machine names")
    p.add_argument("--machine", help="deprecated alias of --machines")
    p.add_argument("--test-machine", default=None, help="hold out this machine's cycles as the test set")
    p.add_argument("--manifest", type=Path, help="db only: keep rows inside this collect.py run")
    p.add_argument("--since", help="db only: ISO timestamp; ignore older rows")
    p.add_argument("--normal-hours", type=float, default=1.5, help="synthetic only")
    p.add_argument("--cycles", type=int, default=3, help="synthetic only")
    p.add_argument("--seed", type=int, default=0, help="synthetic only: added to every machine seed")
    p.add_argument("--out", type=Path, default=HERE / "data")
    args = p.parse_args()

    machines = [m.strip() for m in (args.machine or args.machines).split(",") if m.strip()]
    if args.source == "db":
        windows = manifest_windows(args.manifest) if args.manifest else None
        raw = from_db(args.database_url, machines, windows, args.since)
    else:
        raw = from_synthetic(machines, args.normal_hours, args.cycles, args.seed)
    if raw.empty:
        raise SystemExit("no readings found - is the backend ingesting?")

    normal, cycles = split_all(raw[OUT_COLS], args.test_machine)
    args.out.mkdir(parents=True, exist_ok=True)
    normal.to_csv(args.out / "normal.csv", index=False)
    cycles.to_csv(args.out / "cycles.csv", index=False)

    print(f"source={args.source}: {len(raw)} rows -> normal.csv {len(normal)} rows, cycles.csv {len(cycles)} rows")
    if len(cycles):
        summary = cycles.groupby(["machine", "cycle"]).agg(
            rows=("ts", "size"), split=("split", "first"), failed=("sim_mode", lambda m: (m == "failed").any())
        )
        print(summary.to_string())
    for name, g in normal.groupby("machine"):
        print(f"  healthy rows {name}: {len(g)}")
    if len(normal) < 3000:
        print("warning: < 3000 healthy rows; run the simulator in normal mode longer before training")
    n_failed = int(cycles.groupby("cycle")["sim_mode"].apply(lambda m: (m == "failed").any()).sum()) if len(cycles) else 0
    if n_failed < 2:
        print("warning: need >= 2 cycles that ran to failure (calibration + test)")


if __name__ == "__main__":
    main()
