"""Offline replica of simulator/src/degradation.ts.

Lets the notebook run without waiting 1-2 hours for the live simulator to
collect normal data. The equations must stay identical to the TS model.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

SECONDS_TO_FAILURE_AT_1X = 180 * 24 * 3600  # ~6 months
DEMO_SPEED_FACTOR = SECONDS_TO_FAILURE_AT_1X / 300  # full wear in ~5 min


def _sensors(w: np.ndarray, failed: np.ndarray, rng: np.random.Generator) -> dict[str, np.ndarray]:
    n = len(w)
    g = lambda sd: rng.normal(0.0, sd, n)  # noqa: E731
    e = failed.astype(float)
    return {
        "temperature": 55 + 25 * w**1.5 + g(0.8) + e * np.abs(g(1.5)),
        "vibration": np.maximum(0, 1.8 + 6.0 * w**2 + g(0.15) + e * np.abs(g(1.0))),
        "current": 12 + 3.5 * w + g(0.2) + e * g(0.5),
        "rpm": 1480 - 40 * w + g(3) - e * np.abs(g(10)),
    }


def simulate(
    modes: list[tuple[str, int]],
    *,
    start: str | pd.Timestamp = "2026-01-01T00:00:00Z",
    speed_factor: float = DEMO_SPEED_FACTOR,
    seed: int = 0,
) -> pd.DataFrame:
    """Run the machine through a schedule of (mode, seconds) at 1 Hz.

    mode is 'normal' | 'degrading' | 'failed' | 'reset' (reset takes 0 s and
    zeroes the wear, like the M1.Reset method). As in the simulator, wear that
    reaches 1 while degrading switches the mode to 'failed'.
    """
    rng = np.random.default_rng(seed)
    dw = speed_factor / SECONDS_TO_FAILURE_AT_1X
    w = 0.0
    wear, mode_col = [], []
    for mode, seconds in modes:
        if mode == "reset":
            w = 0.0
            continue
        if mode == "failed":
            w = 1.0
        for _ in range(seconds):
            m = mode
            if m == "degrading":
                w = min(1.0, w + dw)
                if w >= 1.0:
                    m = "failed"
            wear.append(w)
            mode_col.append(m)
            if m == "failed":
                mode = "failed"

    w_arr = np.array(wear)
    mode_arr = np.array(mode_col)
    df = pd.DataFrame(_sensors(w_arr, mode_arr == "failed", rng))
    df.insert(0, "ts", pd.date_range(pd.Timestamp(start), periods=len(df), freq="1s"))
    df["sim_mode"] = mode_arr
    df["sim_wear"] = w_arr
    df["quality"] = 0
    return df
