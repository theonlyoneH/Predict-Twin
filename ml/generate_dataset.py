"""Export training / test data for the Isolation Forest.

    # from the live pipeline (simulator -> backend -> Postgres)
    python generate_dataset.py --source db

    # or, without waiting for the simulator, from an offline replica of it
    python generate_dataset.py --source synthetic

Writes:
    data/normal.csv   healthy rows (wear = 0) -> training set
    data/cycles.csv   each degradation cycle with 5 min healthy lead-in,
                      tagged `cycle` = 1..N -> calibration (1..N-1) / test (N)
"""
from __future__ import annotations

import argparse
import os
from pathlib import Path

import pandas as pd

from predict_twin_ml.dataset import split_cycles
from predict_twin_ml.synthetic import simulate

DEFAULT_DB = "postgresql+psycopg2://predict:predict@localhost:5432/predict_twin"
OUT_COLS = ["ts", "temperature", "vibration", "current", "rpm", "quality", "sim_mode", "sim_wear"]


def from_db(url: str, machine: str) -> pd.DataFrame:
    from sqlalchemy import create_engine, text

    engine = create_engine(url)
    query = text(
        """
        SELECT r.ts, r.temperature, r.vibration, r."current", r.rpm, r.quality, r.sim_mode, r.sim_wear
        FROM sensor_readings r JOIN machines m ON m.id = r.machine_id
        WHERE m.name = :machine
        ORDER BY r.ts
        """
    )
    with engine.connect() as conn:
        df = pd.read_sql(query, conn, params={"machine": machine}, parse_dates=["ts"])
    # Drop rows with a forward-filled / bad sensor value: they are not real measurements.
    return df[(df["quality"] == 0) & df[["temperature", "vibration", "current", "rpm"]].notna().all(axis=1)]


def from_synthetic(normal_hours: float, cycles: int, seed: int) -> pd.DataFrame:
    schedule: list[tuple[str, int]] = [("normal", int(normal_hours * 3600))]
    for _ in range(cycles):
        # 5 min healthy, degrade until failure (~5 min at demo speed), 1 min failed, replace part.
        schedule += [("normal", 300), ("degrading", 330), ("failed", 60), ("reset", 0)]
    return simulate(schedule, seed=seed)


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--source", choices=["db", "synthetic"], default="db")
    p.add_argument("--database-url", default=os.environ.get("DATABASE_URL_PY", DEFAULT_DB))
    p.add_argument("--machine", default="M1")
    p.add_argument("--normal-hours", type=float, default=1.5, help="synthetic only")
    p.add_argument("--cycles", type=int, default=3, help="synthetic only")
    p.add_argument("--seed", type=int, default=7, help="synthetic only")
    p.add_argument("--out", type=Path, default=Path(__file__).parent / "data")
    args = p.parse_args()

    raw = from_db(args.database_url, args.machine) if args.source == "db" else from_synthetic(
        args.normal_hours, args.cycles, args.seed
    )
    if raw.empty:
        raise SystemExit("no readings found - is the backend ingesting?")

    normal, cycles = split_cycles(raw[OUT_COLS])
    args.out.mkdir(parents=True, exist_ok=True)
    normal.to_csv(args.out / "normal.csv", index=False)
    cycles.to_csv(args.out / "cycles.csv", index=False)

    n_cycles = cycles["cycle"].nunique() if len(cycles) else 0
    n_failed = int(cycles.groupby("cycle")["sim_mode"].apply(lambda m: (m == "failed").any()).sum()) if n_cycles else 0
    print(
        f"source={args.source}: {len(raw)} rows -> normal.csv {len(normal)} rows, "
        f"cycles.csv {len(cycles)} rows ({n_cycles} cycles, {n_failed} ran to failure)"
    )
    if len(normal) < 3000:
        print("warning: < 3000 healthy rows; run the simulator in normal mode longer (~1-2 h) before training")
    if n_failed < 2:
        print("warning: need >= 2 cycles that ran to failure (1 to calibrate, 1 to test); "
              "set Mode=degrading, let it fail, wait ~1 min, then Reset")


if __name__ == "__main__":
    main()
