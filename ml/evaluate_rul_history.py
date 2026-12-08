"""Real-speed RUL evaluation: the 10-minute history fit (rul.estimate_rul_history) on slow synthetic wear cycles.

At real speed a machine degrades over days, so the 5-minute scoring window has no trend. This script simulates
cycles of 2-14 days of degradation after 1 day of healthy running, builds what the backend would send (10-minute
bucket means of 1 Hz health + the last 5 minutes at 1 Hz), and checks the estimate at 30 ... 90 % of the life.

Health = clip(100 - 100 * wear(t), 0, 100) plus three disturbances a real plant has and the fit does not model:
- a daily load / temperature cycle (+-DAILY_AMP % health, 24 h period, random phase),
- slow operating-condition drift (AR(1) on the 10-minute buckets, sd DRIFT_SD %, ~2 h correlation),
- 1 Hz sensor noise (sd NOISE %).
Wear shapes: linear, power 1.5 and exponential-like (exp(3x)-1)/(e^3-1): only the first is one of the fit's models.

    cd ml && .venv/Scripts/python evaluate_rul_history.py          # writes reports/rul_history.md
"""
from __future__ import annotations

from pathlib import Path

import numpy as np
import pandas as pd

from predict_twin_ml.rul import REL_Q80_HISTORY, estimate_rul, estimate_rul_history

T0 = pd.Timestamp("2026-01-01", tz="UTC")
FRACTIONS = (0.3, 0.5, 0.7, 0.9)
NOISE = 2.0
DAILY_AMP = 3.0
DRIFT_SD = 1.5
SHAPES = ("linear", "power 1.5", "exponential")


def wear(d: np.ndarray, healthy_d: float, life_d: float, shape: str) -> np.ndarray:
    x = np.clip((d - healthy_d) / life_d, 0, None)
    if shape == "linear":
        return x
    if shape == "power 1.5":
        return x**1.5
    return (np.exp(3 * x) - 1) / (np.exp(3) - 1)


def disturbance(d: np.ndarray, rng: np.random.Generator, phase: float, drift: np.ndarray) -> np.ndarray:
    """Daily cycle + slow drift (drift is per 10-minute bucket, indexed by bucket number)."""
    b = np.minimum((d * 144).astype(int), len(drift) - 1)
    return DAILY_AMP * np.sin(2 * np.pi * d + phase) + drift[b]


def cycle_point(life_d: float, shape: str, frac: float, rng: np.random.Generator, healthy_d: float = 1.0):
    now_d = healthy_d + frac * life_d
    hist_ts = pd.date_range(T0, T0 + pd.Timedelta(days=now_d), freq="10min", inclusive="left")[:-1]
    mid_d = ((hist_ts - T0).total_seconds().to_numpy() + 300) / 86400
    n_b = len(hist_ts) + 2
    phi = np.exp(-1 / 12)  # ~2 h correlation of 10-minute buckets
    drift = np.zeros(n_b)
    for i in range(1, n_b):
        drift[i] = phi * drift[i - 1] + rng.normal(0, DRIFT_SD * np.sqrt(1 - phi**2))
    phase = rng.uniform(0, 2 * np.pi)
    # a 10-minute mean of 600 noisy 1 Hz values: the sensor noise shrinks by sqrt(600), the disturbances do not
    hist_h = np.clip(100 - 100 * wear(mid_d, healthy_d, life_d, shape) + disturbance(mid_d, rng, phase, drift)
                     + rng.normal(0, NOISE / np.sqrt(600), len(mid_d)), 0, 100)
    win_ts = pd.date_range(hist_ts[-1] + pd.Timedelta(minutes=10), periods=300, freq="1s")
    win_d = (win_ts - T0).total_seconds().to_numpy() / 86400
    win_h = np.clip(100 - 100 * wear(win_d, healthy_d, life_d, shape) + disturbance(win_d, rng, phase, drift)
                    + rng.normal(0, NOISE, 300), 0, 100)
    true_s = (healthy_d + life_d - win_d[-1]) * 86400
    return hist_ts, hist_h, win_ts, win_h, true_s


def md_table(df: pd.DataFrame) -> str:
    fmt = lambda v: f"{v:.2f}" if isinstance(v, float) else str(v)
    lines = ["| " + " | ".join(df.columns) + " |", "|" + "---|" * len(df.columns)]
    lines += ["| " + " | ".join(fmt(v) for v in row) + " |" for row in df.itertuples(index=False)]
    return "\n".join(lines)


CALIB_SEED, TEST_SEED = 7, 42


def run(rng_seed: int) -> pd.DataFrame:
    rng = np.random.default_rng(rng_seed)
    rows = []
    for shape in SHAPES:
        for life_d in (2, 4, 7, 10, 14):
            for seed in range(5):
                for frac in FRACTIONS:
                    hist_ts, hist_h, win_ts, win_h, true_s = cycle_point(life_d, shape, frac, rng)
                    r = estimate_rul_history(hist_ts, hist_h, win_ts, win_h, 1.0, seed=seed)
                    w = estimate_rul(win_ts, win_h, 1.0)
                    rows.append({
                        "shape": shape, "life_d": life_d, "frac": frac, "true_d": true_s / 86400,
                        "est_d": r.p50_wall_s / 86400 if r else np.nan,
                        "lo_d": r.p10_wall_s / 86400 if r else np.nan, "hi_d": r.p90_wall_s / 86400 if r else np.nan,
                        "win_d": w.p50_wall_s / 86400 if w else np.nan,
                    })
    return pd.DataFrame(rows)


def main() -> None:
    # split conformal: the band factor comes from calibration cycles (CALIB_SEED); coverage is measured on different
    # cycles (TEST_SEED). REL_Q80_HISTORY in rul.py holds the calibrated value.
    cal = run(CALIB_SEED)
    q_cal = float(((cal["est_d"] - cal["true_d"]).abs() / cal["est_d"]).dropna().quantile(0.8))
    df = run(TEST_SEED)
    df["err_d"] = (df["est_d"] - df["true_d"]).abs()
    df["rel_err"] = df["err_d"] / df["true_d"]
    df["covered"] = (df["lo_d"] <= df["true_d"]) & (df["true_d"] <= df["hi_d"])
    df["win_rel_err"] = (df["win_d"] - df["true_d"]).abs() / df["true_d"]

    g = df.groupby(["shape", "frac"])
    table = pd.DataFrame({
        "true RUL (days, mean)": g["true_d"].mean(),
        "history fit MAE (days)": g["err_d"].mean(),
        "median relative error": g["rel_err"].median(),
        "80 % range covers truth": g["covered"].mean(),
        "estimate available": g["est_d"].count().astype(str) + "/" + g.size().astype(str),
        "window-only fit available": g["win_d"].count().astype(str) + "/" + g.size().astype(str),
    }).reset_index()
    calib = (f"Band factor: 80th percentile of |true - estimate| / estimate on {cal['est_d'].notna().sum()} calibration "
             f"estimates (seed {CALIB_SEED}) = {q_cal:.2f}; rul.REL_Q80_HISTORY = {REL_Q80_HISTORY:.2f}. "
             f"Table: separate test cycles (seed {TEST_SEED}).")
    overall = (f"Overall: MAE {df['err_d'].mean():.2f} days, median relative error {df['rel_err'].median():.1%}, "
               f"80 % range covers the truth {df['covered'].mean():.0%} of the time, "
               f"estimate available {df['est_d'].notna().mean():.0%}; "
               f"window-only fit available {df['win_d'].notna().mean():.0%}"
               + (f" (median relative error {df['win_rel_err'].median():.0%})" if df['win_d'].notna().any() else "") + ".")
    md = ["# Real-speed RUL from the 10-minute history", "",
          f"{len(df)} estimates: {len(SHAPES)} wear shapes ({', '.join(SHAPES)}) x 5 lifetimes (2-14 days) x 5 seeds x "
          f"{len(FRACTIONS)} points in life. Disturbances: daily cycle +-{DAILY_AMP} %, drift sd {DRIFT_SD} %, "
          f"1 Hz noise sd {NOISE} %. Synthetic data: not a substitute for run-to-failure histories.", "", calib, "", overall, "",
          md_table(table), ""]
    out = Path(__file__).resolve().parent / "reports" / "rul_history.md"
    out.parent.mkdir(exist_ok=True)
    out.write_text("\n".join(md), encoding="utf-8")
    print("\n".join(md))


if __name__ == "__main__":
    main()
