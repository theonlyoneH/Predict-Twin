"""Remaining useful life (RUL) from the graded health signal.

The v2 health (Mahalanobis distance mapped through the isotonic wear curve) tracks wear almost linearly
(Spearman rho ~ 0.97), so  wear_hat = 1 - health / 100  is a usable degradation index.

Method (per call, on the readings the scorer receives):

1. Onset: the last time health was still >= `healthy_pct` (default 97 %). Only points after it are used, so a long
   healthy run does not flatten the trend.
2. Fit wear_hat(t) with a linear and a quadratic (accelerating wear) least-squares model, and keep the one with the
   lower AIC. The quadratic is only accepted if it curves upwards (wear does not slow down by itself).
3. Extrapolate to the wear at which health reaches `fail_health_pct` (default 0 %, i.e. wear_hat = 1) -> time to failure.
4. Uncertainty: the wider of (a) a moving-block residual bootstrap (blocks of `block_s` samples, because the 30 s smoothing makes
   neighbouring residuals correlated), refit `n_boot` times -> P10 / P90,
   and (b) a split-conformal band +- REL_Q80 x estimate calibrated on held-out cycles (~80 % coverage).

Wall-clock seconds are converted to real time with the speed factor (simulator) or 1 (real machines).
Returns None while there is no degradation trend (healthy machine, too few points, flat or improving health).
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import pandas as pd


# 80th percentile of |true RUL - estimate| / estimate on calibration cycles (synthetic seeds 200-214, disjoint from
# the evaluation seeds); ml/evaluate.py recomputes it and reports the resulting coverage on the test cycles.
REL_Q80 = 0.11

# The same for the 10-minute history fit at real speed, calibrated by ml/evaluate_rul_history.py on slow synthetic
# cycles with a daily cycle, slow drift and wear shapes the fit does not model (calibration seed 7, test seed 42).
REL_Q80_HISTORY = 0.50


@dataclass
class RulEstimate:
    p50_wall_s: float
    p10_wall_s: float
    p90_wall_s: float
    model: str  # "linear" | "quadratic"
    speed_factor: float

    def real(self) -> tuple[float, float, float]:
        k = self.speed_factor
        return self.p50_wall_s * k, self.p10_wall_s * k, self.p90_wall_s * k


def _crossing(coef: np.ndarray, target: float, t_now: float, horizon: float) -> float | None:
    """First t > t_now where polyval(coef, t) reaches target; None if not within the horizon."""
    c = np.array(coef, dtype=float)
    c[-1] -= target
    roots = np.roots(c) if len(c) > 1 else np.array([])
    real = [float(r.real) for r in np.atleast_1d(roots) if abs(r.imag) < 1e-9 and r.real >= t_now - 1e-9]
    if not real:
        return None
    t = min(real)
    return t if t - t_now <= horizon else None


def _aic(y: np.ndarray, yhat: np.ndarray, k: int) -> float:
    n = len(y)
    rss = float(np.sum((y - yhat) ** 2))
    return n * np.log(max(rss / n, 1e-12)) + 2 * k


def estimate_rul(
    ts,
    health: np.ndarray,
    speed_factor: float | None = None,
    *,
    healthy_pct: float = 97.0,
    fail_health_pct: float = 0.0,
    block_s: int = 30,
    min_points: int = 30,
    min_drop_pct: float = 4.0,
    n_boot: int = 200,
    max_horizon_factor: float = 50.0,
    seed: int = 0,
    rel_q: float = REL_Q80,
) -> RulEstimate | None:
    h = np.asarray(health, dtype=float)
    t = pd.to_datetime(pd.Series(ts), utc=True).reset_index(drop=True)
    ok = np.isfinite(h)
    if ok.sum() < min_points:
        return None
    secs = (t - t.iloc[0]).dt.total_seconds().to_numpy()[ok]
    h = h[ok]

    healthy = np.flatnonzero(h >= healthy_pct)
    start = int(healthy[-1]) + 1 if len(healthy) else 0
    x, y = secs[start:], 1 - h[start:] / 100.0
    if len(x) < min_points or 100 - h[-1] < min_drop_pct:
        return None
    if h[-1] <= fail_health_pct + 0.5:
        return RulEstimate(0.0, 0.0, 0.0, "failed", float(speed_factor or 1.0))

    target = 1 - fail_health_pct / 100.0
    t_now = float(x[-1])
    span = max(float(x[-1] - x[0]), 1.0)
    horizon = span * max_horizon_factor

    lin = np.polyfit(x, y, 1)
    if lin[0] <= 0:  # not degrading
        return None
    fits = [("linear", lin, _aic(y, np.polyval(lin, x), 2))]
    if len(x) >= 2 * min_points:
        quad = np.polyfit(x, y, 2)
        if quad[0] > 0:
            fits.append(("quadratic", quad, _aic(y, np.polyval(quad, x), 3)))
    name, coef, _ = min(fits, key=lambda f: f[2])
    deg = len(coef) - 1

    p50 = _crossing(coef, target, t_now, horizon)
    if p50 is None:
        return None

    yhat = np.polyval(coef, x)
    resid = y - yhat
    rng = np.random.default_rng(seed)
    boots = []
    n = len(resid)
    b = max(1, min(block_s, n // 3))
    for _ in range(n_boot):
        # moving-block bootstrap: neighbouring residuals are correlated (30 s smoothing), so resample blocks
        starts = rng.integers(0, n - b + 1, size=int(np.ceil(n / b)))
        yb = yhat + np.concatenate([resid[s : s + b] for s in starts])[:n]
        cb = np.polyfit(x, yb, deg)
        if cb[0] <= 0 and deg == 1:
            continue
        tb = _crossing(cb, target, t_now, horizon)
        if tb is not None:
            boots.append(tb - t_now)
    rul = p50 - t_now
    if len(boots) >= n_boot // 4:
        lo, hi = np.percentile(boots, [10, 90])
    else:
        lo, hi = rul * 0.5, rul * 2.0
    # split-conformal band: |true - estimate| / estimate at the 80th percentile on calibration cycles
    lo, hi = min(lo, rul * (1 - rel_q)), max(hi, rul * (1 + rel_q))
    return RulEstimate(float(rul), float(max(lo, 0.0)), float(hi), name, float(speed_factor or 1.0))


def merge_history(hist_ts, hist_health, win_ts, win_health, bucket_s: float) -> tuple[pd.Series, np.ndarray]:
    """Downsampled long history + the current scoring window, on one grid of `bucket_s` buckets.

    The window is averaged into the same buckets (aligned to 2000-01-01, like Postgres date_bin in the backend), and
    history buckets at or after the window's first bucket are dropped, so nothing is counted twice.
    """
    origin = pd.Timestamp("2000-01-01", tz="UTC")
    step = pd.Timedelta(seconds=float(bucket_s))
    w = pd.DataFrame({"ts": pd.to_datetime(pd.Series(win_ts), utc=True).reset_index(drop=True),
                      "h": np.asarray(win_health, dtype=float)}).dropna()
    if w.empty:
        return pd.Series([], dtype="datetime64[ns, UTC]"), np.array([])
    w["b"] = origin + ((w["ts"] - origin) // step) * step
    wb = w.groupby("b")["h"].mean()
    h = pd.DataFrame({"ts": pd.to_datetime(pd.Series(hist_ts), utc=True).reset_index(drop=True),
                      "h": np.asarray(hist_health, dtype=float)}).dropna()
    h = h[h["ts"] < wb.index[0]].drop_duplicates("ts").sort_values("ts")
    ts = pd.concat([h["ts"], pd.Series(wb.index)], ignore_index=True)
    return ts, np.concatenate([h["h"].to_numpy(), wb.to_numpy()])


def estimate_rul_history(
    hist_ts,
    hist_health,
    win_ts,
    win_health,
    speed_factor: float | None = None,
    *,
    bucket_s: float = 600.0,
    min_points: int = 12,
    rel_q: float = REL_Q80_HISTORY,
    **kw,
) -> RulEstimate | None:
    """RUL from a long, downsampled health history (real-speed machines).

    At real speed the few-minute scoring window holds no wear trend, so the backend sends the machine's health
    averaged per `bucket_s` (default 10 min) since its last reset. The fit is the same as `estimate_rul`, on the
    bucketed series: onset, linear / quadratic by AIC, bootstrap + conformal band. Bootstrap blocks are 3 buckets.
    Returns None while the history has fewer than `min_points` buckets after the degradation onset.
    """
    ts, h = merge_history(hist_ts, hist_health, win_ts, win_health, bucket_s)
    if len(h) < min_points:
        return None
    kw.setdefault("block_s", 3)
    return estimate_rul(ts, h, speed_factor, min_points=min_points, rel_q=rel_q, **kw)
