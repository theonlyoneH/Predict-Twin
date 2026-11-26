"""Model, score -> health % mapping, and failure-risk logic.

Shared by the training notebook and the FastAPI /score service so the two
can never disagree about what "68 % health" means.
"""
from __future__ import annotations

from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from pathlib import Path

import joblib
import numpy as np
import pandas as pd
from sklearn.ensemble import IsolationForest
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler

FEATURES = ["temperature", "vibration", "current", "rpm"]

# Per-second scores are noisy; health is computed on a rolling median of the
# anomaly score over this many samples (30 s at 1 Hz).
SMOOTH_WINDOW = 30


def build_pipeline(n_estimators: int = 200, random_state: int = 42) -> Pipeline:
    return Pipeline(
        [
            ("scaler", StandardScaler()),
            (
                "iforest",
                IsolationForest(n_estimators=n_estimators, contamination="auto", random_state=random_state),
            ),
        ]
    )


def anomaly_score(pipeline: Pipeline, df: pd.DataFrame) -> np.ndarray:
    """s = -score_samples(x): higher means more anomalous."""
    return -pipeline.score_samples(df[FEATURES])


def smooth(s: np.ndarray, window: int = SMOOTH_WINDOW) -> np.ndarray:
    return pd.Series(s).rolling(window, min_periods=1).median().to_numpy()


@dataclass(frozen=True)
class Calibration:
    s_p50_normal: float  # median smoothed score on healthy data   -> 100 % health
    s_p99_anom: float  # 99th pct smoothed score on failed data    ->   0 % health
    smooth_window: int = SMOOTH_WINDOW


def calibrate(s_normal: np.ndarray, s_failed: np.ndarray, smooth_window: int = SMOOTH_WINDOW) -> Calibration:
    return Calibration(
        s_p50_normal=float(np.percentile(s_normal, 50)),
        s_p99_anom=float(np.percentile(s_failed, 99)),
        smooth_window=smooth_window,
    )


def health_pct(s: np.ndarray, cal: Calibration) -> np.ndarray:
    """health = 100 * clip((s_p99_anom - s) / (s_p99_anom - s_p50_normal), 0, 1)"""
    return 100 * np.clip((cal.s_p99_anom - s) / (cal.s_p99_anom - cal.s_p50_normal), 0, 1)


def failure_risk(
    health: np.ndarray,
    *,
    sample_period_s: float = 1.0,
    ewma_alpha: float = 0.05,
    slope_window_s: float = 120.0,
    slope_gain: float = 1.0,
) -> np.ndarray:
    """Risk % = EWMA(100 - health) + gain * (rate of health loss in %/min over the last window).

    The slope term makes a steadily falling health raise risk before health
    itself has crashed. Clipped to [0, 100].
    """
    unhealth = pd.Series(100 - np.asarray(health, dtype=float))
    level = unhealth.ewm(alpha=ewma_alpha, adjust=False).mean().to_numpy()

    n = max(2, int(round(slope_window_s / sample_period_s)))
    h = pd.Series(np.asarray(health, dtype=float))
    t = pd.Series(np.arange(len(h)) * sample_period_s / 60.0)  # minutes
    # Rolling least-squares slope of health vs time (%/min).
    cov = (h * t).rolling(n, min_periods=2).mean() - h.rolling(n, min_periods=2).mean() * t.rolling(n, min_periods=2).mean()
    var = t.rolling(n, min_periods=2).var(ddof=0)
    slope = (cov / var).fillna(0).to_numpy()

    return np.clip(level + slope_gain * np.maximum(0, -slope), 0, 100)


@dataclass
class ScoredFrame:
    anomaly_score: np.ndarray
    anomaly_score_smoothed: np.ndarray
    health_pct: np.ndarray
    failure_risk: np.ndarray


def score_frame(pipeline: Pipeline, cal: Calibration, df: pd.DataFrame, sample_period_s: float = 1.0) -> ScoredFrame:
    s = anomaly_score(pipeline, df)
    s_sm = smooth(s, cal.smooth_window)
    h = health_pct(s_sm, cal)
    return ScoredFrame(s, s_sm, h, failure_risk(h, sample_period_s=sample_period_s))


# ---- persistence ---------------------------------------------------------------


def save_model(path: str | Path, pipeline: Pipeline, cal: Calibration, version: str, extra: dict | None = None) -> None:
    joblib.dump(
        {
            "pipeline": pipeline,
            "calibration": asdict(cal),
            "features": FEATURES,
            "version": version,
            "trained_at": datetime.now(timezone.utc).isoformat(),
            **(extra or {}),
        },
        path,
    )


def load_model(path: str | Path) -> tuple[Pipeline, Calibration, dict]:
    bundle = joblib.load(path)
    return bundle["pipeline"], Calibration(**bundle["calibration"]), bundle
