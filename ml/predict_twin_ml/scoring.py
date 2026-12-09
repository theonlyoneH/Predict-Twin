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

from .rul import REL_Q80, estimate_rul, estimate_rul_history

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


# =================================================================================
# v2: Isolation Forest early warning + Mahalanobis graded health
# =================================================================================
#
# Two signals from one bundle:
#   * IF (unchanged role): anomaly score -> if_health via the v1 mapping;
#     early_warning = if_health < early_warning_health.
#   * Mahalanobis distance of the scaled reading from the healthy cloud
#     (LedoitWolf covariance) -> graded health_pct. Unlike the IF score it keeps
#     growing with wear instead of saturating at ~25 % wear.
#       md_mode="isotonic": d -> wear via IsotonicRegression fitted on calibration
#                           cycles with ground-truth wear. Needs labelled
#                           run-to-failure data, which a real plant would have to collect.
#       md_mode="linear":   health = 100 * clip((d_p99_failed - d) / (d_p99_failed - d_p50_normal), 0, 1);
#                           needs only healthy data and failed data (no wear labels).
#   * Per-sensor contributions to d^2 and per-sensor deviation in sigma (digital twin).
#   * failure_risk from graded health, floored at 25 while the IF warning is active.

V2_DEFAULTS = {"smoothing_s": 30, "ewma_span": 60, "early_warning_health": 80.0, "risk_floor_early_warning": 25.0}


def _rolling_median(a: np.ndarray, window: int, groups: np.ndarray | None = None) -> np.ndarray:
    """Rolling median over `window` samples; restarts at each group boundary (e.g. per cycle / machine)."""
    s = pd.Series(np.asarray(a, dtype=float))
    if groups is None:
        return s.rolling(window, min_periods=1).median().to_numpy()
    return s.groupby(np.asarray(groups)).transform(lambda x: x.rolling(window, min_periods=1).median()).to_numpy()


def _rolling_median_2d(a: np.ndarray, window: int) -> np.ndarray:
    return pd.DataFrame(a).rolling(window, min_periods=1).median().to_numpy()


def _md_parts(bundle: dict, X: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Return (z, Pz, d) for raw feature rows X; d = Mahalanobis distance (unsmoothed)."""
    z = bundle["scaler"].transform(X) - bundle["md"]["mean"]
    Pz = z @ bundle["md"]["precision"]
    d2 = np.einsum("ij,ij->i", z, Pz)
    return z, Pz, np.sqrt(np.clip(d2, 0, None))


def _features(df: pd.DataFrame, features: list[str]) -> np.ndarray:
    return df[features].to_numpy(dtype=float)


def fit_v2(
    normal: pd.DataFrame,
    calib: pd.DataFrame,
    *,
    md_mode: str = "isotonic",
    n_estimators: int = 200,
    random_state: int = 42,
    version: str = "v2",
    **overrides,
) -> dict:
    """Train a v2 bundle.

    normal: healthy rows (FEATURES; optional `machine` column so smoothing restarts per machine).
    calib:  calibration degradation cycles with FEATURES, `sim_wear`, `sim_mode` and `cycle`
            (each cycle is smoothed on its own, in time order).
    """
    from sklearn.covariance import LedoitWolf
    from sklearn.isotonic import IsotonicRegression

    if md_mode not in ("isotonic", "linear"):
        raise ValueError("md_mode must be 'isotonic' or 'linear'")
    params = {**V2_DEFAULTS, **overrides}
    win = int(params["smoothing_s"])

    Xn = _features(normal, FEATURES)
    scaler = StandardScaler().fit(Xn)
    Zn = scaler.transform(Xn)
    iforest = IsolationForest(n_estimators=n_estimators, contamination="auto", random_state=random_state).fit(Zn)
    lw = LedoitWolf().fit(Zn)
    bundle: dict = {
        "version": version,
        "features": list(FEATURES),
        "scaler": scaler,
        "iforest": iforest,
        "md": {"mean": lw.location_, "precision": lw.precision_},
        **params,
    }

    g_norm = normal["machine"].to_numpy() if "machine" in normal else None
    g_cal = calib["cycle"].to_numpy() if "cycle" in calib else None
    Xc = _features(calib, FEATURES)

    # IF mapping (v1 recipe): median healthy -> 100 %, p99 of failed -> 0 %.
    s_norm = _rolling_median(-iforest.score_samples(Zn), win, g_norm)
    s_cal = _rolling_median(-iforest.score_samples(scaler.transform(Xc)), win, g_cal)
    failed = (calib["sim_mode"] == "failed").to_numpy()
    if not failed.any():
        raise ValueError("calibration data contains no failed rows")
    bundle["if_calib"] = {
        "s_p50_normal": float(np.percentile(s_norm, 50)),
        "s_p99_anom": float(np.percentile(s_cal[failed], 99)),
    }

    # Mahalanobis mapping.
    d_norm = _rolling_median(_md_parts(bundle, Xn)[2], win, g_norm)
    d_cal = _rolling_median(_md_parts(bundle, Xc)[2], win, g_cal)
    md_calib = {
        "mode": md_mode,
        "d_p50_normal": float(np.percentile(d_norm, 50)),
        # Healthy envelope: distances up to here are normal noise and map to 100 % health.
        "d_env": float(np.percentile(d_norm, 99.9)),
        "d_p99_failed": float(np.percentile(d_cal[failed], 99)),
        "iso": None,
    }
    if md_mode == "isotonic":
        wear = calib["sim_wear"].fillna(0).to_numpy(dtype=float)
        # Fit on the excess over the healthy envelope; healthy rows anchor it at wear 0.
        d_fit = np.clip(np.concatenate([d_norm, d_cal]) - md_calib["d_env"], 0, None)
        w_fit = np.concatenate([np.zeros_like(d_norm), wear])
        iso = IsotonicRegression(increasing=True, y_min=0.0, y_max=1.0, out_of_bounds="clip").fit(d_fit, w_fit)
        md_calib["iso"] = iso
        md_calib["curve_x"], md_calib["curve_y"] = _ramp_from_isotonic(iso)
    bundle["md_calib"] = md_calib
    bundle["trained_at"] = datetime.now(timezone.utc).isoformat()
    return bundle


def _if_health(s_smoothed: np.ndarray, if_calib: dict) -> np.ndarray:
    lo, hi = if_calib["s_p50_normal"], if_calib["s_p99_anom"]
    return 100 * np.clip((hi - s_smoothed) / (hi - lo), 0, 1)


def _ramp_from_isotonic(iso) -> tuple[np.ndarray, np.ndarray]:
    """Continuous monotone ramp through the centres of the isotonic (PAVA) blocks.

    The raw isotonic fit is a staircase whose first step jumps from ~0 to ~0.1 wear right at
    the healthy envelope, so noise flickering across the edge makes health jump 100 -> 90 -> 100.
    Interpolating between block centres, anchored at (excess 0 -> wear 0), keeps the mapping
    monotone and calibrated on average without the cliff.
    """
    xs, ys = np.asarray(iso.X_thresholds_, float), np.asarray(iso.y_thresholds_, float)
    cx, cy = [0.0], [0.0]
    for y in np.unique(ys):
        x = xs[ys == y]
        mid = float((x.min() + x.max()) / 2)
        if mid > cx[-1] and y >= cy[-1]:
            cx.append(mid)
            cy.append(float(y))
    return np.array(cx), np.array(cy)


def md_health(d_smoothed: np.ndarray, md_calib: dict) -> np.ndarray:
    if md_calib["mode"] == "isotonic" and md_calib.get("curve_x") is not None:
        excess = np.clip(np.asarray(d_smoothed, dtype=float) - md_calib.get("d_env", 0.0), 0, None)
        wear = np.interp(excess, md_calib["curve_x"], md_calib["curve_y"])
        return 100 * (1 - np.clip(wear, 0, 1))
    if md_calib["mode"] == "envelope":
        env, hi = md_calib["d_env"], md_calib["d_p99_failed"]
        d = np.maximum(np.asarray(d_smoothed, dtype=float), env)
        return 100 * np.clip((hi - d) / (hi - env), 0, 1)
    lo, hi = md_calib["d_p50_normal"], md_calib["d_p99_failed"]
    return 100 * np.clip((hi - d_smoothed) / (hi - lo), 0, 1)


def failure_risk_v2(
    health: np.ndarray,
    early_warning: np.ndarray | None = None,
    *,
    sample_period_s: float = 1.0,
    ewma_span: float = 60,
    slope_window_s: float = 120.0,
    floor_when_warning: float = 25.0,
) -> np.ndarray:
    """risk = clip(EWMA(100 - health, span) + max(0, -slope of health in %/min over 2 min), 0, 100),
    and at least `floor_when_warning` while the IF early warning is active."""
    h = pd.Series(np.asarray(health, dtype=float))
    level = (100 - h).ewm(span=ewma_span, adjust=False).mean().to_numpy()
    n = max(2, int(round(slope_window_s / sample_period_s)))
    t = pd.Series(np.arange(len(h)) * sample_period_s / 60.0)
    cov = (h * t).rolling(n, min_periods=2).mean() - h.rolling(n, min_periods=2).mean() * t.rolling(n, min_periods=2).mean()
    var = t.rolling(n, min_periods=2).var(ddof=0)
    slope = (cov / var).fillna(0).to_numpy()
    risk = np.clip(level + np.maximum(0, -slope), 0, 100)
    if early_warning is not None:
        risk = np.where(np.asarray(early_warning, dtype=bool), np.maximum(risk, floor_when_warning), risk)
    return risk


def time_to_failure(
    ts,
    health: np.ndarray,
    speed_factor: float | None,
    window_s: float = 120.0,
    min_slope: float = -0.01,
) -> tuple[float | None, float | None]:
    """Estimate: linear fit of health over the last `window_s` seconds.

    If health falls faster than |min_slope| %/s: ttf_wall_s = health_now / -slope and
    ttf_real_s = ttf_wall_s * speed_factor. Otherwise (None, None).
    """
    t = pd.to_datetime(pd.Series(ts), utc=True).reset_index(drop=True)
    if len(t) < 10:
        return None, None
    secs = (t - t.iloc[-1]).dt.total_seconds().to_numpy()
    m = secs >= -window_s
    if m.sum() < 10:
        return None, None
    x, y = secs[m], np.asarray(health, dtype=float)[m]
    slope = float(np.polyfit(x, y, 1)[0])  # %/s
    if not np.isfinite(slope) or slope >= min_slope:
        return None, None
    h_now = float(y[-1])
    if h_now <= 0:
        return 0.0, 0.0
    wall = h_now / -slope
    return wall, (wall * speed_factor if speed_factor and speed_factor > 0 else None)


def load_bundle(path: str | Path) -> dict:
    """Load a v1 or v2 bundle into one normalised dict.

    v1 bundles ({"pipeline", "calibration"}) become {"version": "v1", "scaler", "iforest",
    "if_calib", "md": None, "md_calib": None, ...}; health then comes from IF exactly as in v1.
    """
    b = joblib.load(path)
    if "pipeline" in b:  # v1
        pipe: Pipeline = b["pipeline"]
        cal = b["calibration"]
        return {
            "version": b.get("version", "v1"),
            "features": b.get("features", list(FEATURES)),
            "scaler": pipe.named_steps["scaler"],
            "iforest": pipe.named_steps["iforest"],
            "if_calib": {"s_p50_normal": cal["s_p50_normal"], "s_p99_anom": cal["s_p99_anom"]},
            "md": None,
            "md_calib": None,
            "smoothing_s": cal.get("smooth_window", SMOOTH_WINDOW),
            "ewma_span": None,
            "early_warning_health": V2_DEFAULTS["early_warning_health"],
            "trained_at": b.get("trained_at"),
        }
    return b


def save_bundle(path: str | Path, bundle: dict) -> None:
    joblib.dump(bundle, path)


def model_scores(bundle: dict, dfs: list[pd.DataFrame]) -> list[dict]:
    """The per-row model outputs for several windows that share one bundle, with ONE Isolation Forest call.

    score_samples costs about 8.5 ms per call plus 0.009 ms per row (200 trees, one Python call per tree), so
    scoring 200 machines one by one spends most of its time on call overhead. Every row is scored independently,
    so stacking the windows gives exactly the same numbers. Returns per window {"df", "s", "md"} for score_v2(_pre=).
    """
    feats = bundle.get("model_features") or bundle["features"]
    frames = [_residual_frame(df, bundle["residual"]) if bundle.get("residual") else df for df in dfs]
    Xs = [_features(f, feats) for f in frames]
    X = np.vstack(Xs) if len(Xs) > 1 else Xs[0]
    # v1 scalers were fitted on a DataFrame; give them one so sklearn doesn't warn.
    Z = bundle["scaler"].transform(pd.DataFrame(X, columns=feats) if hasattr(bundle["scaler"], "feature_names_in_") else X)
    s = -bundle["iforest"].score_samples(Z)
    md = _md_parts(bundle, X) if bundle.get("md") is not None else None
    out, i = [], 0
    for f, x in zip(frames, Xs):
        j = i + len(x)
        out.append({"df": f, "s": s[i:j], "md": None if md is None else tuple(a[i:j] for a in md)})
        i = j
    return out


def score_v2(
    bundle: dict,
    df: pd.DataFrame,
    *,
    speed_factor: float | None = None,
    sample_period_s: float = 1.0,
    history: dict | None = None,
    _pre: dict | None = None,
) -> dict:
    """Score consecutive readings of one machine (time-ordered). Works for v1 and v2 bundles.

    `_pre` is this window's entry from model_scores() when several windows were scored together (same result).

    Returns per-row arrays: anomaly_score, anomaly_score_smoothed, if_health, early_warning,
    md_score, health_pct, failure_risk, contributions (n x 4) and deviation_sigma (n x 4)
    (md_score/contributions/deviation_sigma are None for v1), plus scalars ttf_wall_s, ttf_real_s (RUL point estimate,
    see rul.py), rul_low_s / rul_high_s (P10 / P90, real time) and rul_model.
    """
    if _pre is None:
        _pre = model_scores(bundle, [df])[0]
    df, s = _pre["df"], _pre["s"]
    win = int(bundle.get("smoothing_s") or SMOOTH_WINDOW)
    s_sm = _rolling_median(s, win)
    if_h = _if_health(s_sm, bundle["if_calib"])
    early = if_h < float(bundle.get("early_warning_health") or 80.0)

    if bundle.get("md") is None:  # v1: IF health, v1 risk
        return {
            "anomaly_score": s,
            "anomaly_score_smoothed": s_sm,
            "if_health": if_h,
            "early_warning": early,
            "md_score": None,
            "health_pct": if_h,
            "failure_risk": failure_risk(if_h, sample_period_s=sample_period_s),
            "contributions": None,
            "deviation_sigma": None,
            "ttf_wall_s": None,
            "ttf_real_s": None,
            "rul_low_s": None,
            "rul_high_s": None,
            "rul_model": None,
            "rul_source": None,
        }

    z, Pz, d = _pre["md"]
    d_sm = _rolling_median(d, win)
    health = md_health(d_sm, bundle["md_calib"])
    contrib = _rolling_median_2d(np.clip(z * Pz, 0, None), win)
    contrib = contrib / contrib.sum(axis=1, keepdims=True).clip(min=1e-9)
    dev = _rolling_median_2d(np.abs(z), win)
    risk = failure_risk_v2(
        health,
        early,
        sample_period_s=sample_period_s,
        ewma_span=float(bundle.get("ewma_span") or 60),
        floor_when_warning=float(bundle.get("risk_floor_early_warning", 25.0)),
    )
    rel_q = float(bundle.get("rul_rel_q80") or REL_Q80)
    rul, rul_source = None, None
    if "ts" in df and history is not None and len(history.get("ts", [])):
        # real-speed path: fit the long downsampled history (+ this window). A machine without a speed factor runs
        # in real time, so its wall seconds are real seconds.
        rul = estimate_rul_history(history["ts"], history["health_pct"], df["ts"], health, speed_factor or 1.0,
                                   bucket_s=float(history.get("bucket_s") or 600.0))
        rul_source = "history" if rul is not None else None
    if rul is None and "ts" in df:
        rul = estimate_rul(df["ts"], health, speed_factor, rel_q=rel_q)
        rul_source = "window" if rul is not None else None
    if rul is not None:
        ttf_wall = rul.p50_wall_s
        real_ok = rul_source == "history" or bool(speed_factor and speed_factor > 0)
        ttf_real, rul_lo, rul_hi = rul.real() if real_ok else (None, None, None)
    else:
        ttf_wall = ttf_real = rul_lo = rul_hi = None
    return {
        "anomaly_score": s,
        "anomaly_score_smoothed": s_sm,
        "if_health": if_h,
        "early_warning": early,
        "md_score": d_sm,
        "health_pct": health,
        "failure_risk": risk,
        "contributions": contrib,
        "deviation_sigma": dev,
        "ttf_wall_s": ttf_wall,
        "ttf_real_s": ttf_real,
        "rul_low_s": rul_lo,
        "rul_high_s": rul_hi,
        "rul_model": rul.model if rul is not None else None,
        "rul_source": rul_source,
    }


# =================================================================================
# Unsupervised training for any machine (no failure labels): POST /train
# =================================================================================
#
# A new machine only has healthy data. We fit the same two signals as v2 on its own
# sensors and calibrate the "failed" end heuristically from the healthy spread:
#   * IF: s_anom = s_p99.9 + 9 * (s_p99.9 - s_p50): healthy p99.9 reads 90 %, 0 % far beyond it
#   * MD "envelope" mapping: 100 % inside the healthy envelope (p99.9 of healthy d),
#     falling linearly to 0 % at d_fail = 3 * d_env.
# Optional load-aware residual (Raspberry Pi): learn target ~ poly2(inputs) on healthy data
# and feed (target - expected) to the models instead of the raw target, so "hot because busy"
# is normal and "hot for this load" is not.

def _residual_frame(df: pd.DataFrame, residual: dict | None) -> pd.DataFrame:
    if not residual:
        return df
    out = df.copy()
    x = out[residual["inputs"]].to_numpy(dtype=float)
    out[residual["name"]] = out[residual["target"]].to_numpy(dtype=float) - residual["model"].predict(x)
    return out


def model_features(bundle: dict) -> list[str]:
    """Columns the scaler/IF/MD were fitted on (residual replaces its target)."""
    return bundle.get("model_features") or bundle["features"]


def fit_unsupervised(
    healthy: pd.DataFrame,
    features: list[str],
    *,
    residual: dict | None = None,
    holdout_frac: float = 0.2,
    n_estimators: int = 200,
    random_state: int = 42,
    version: str = "v2-local",
    smoothing_s: int = 30,
) -> tuple[dict, dict]:
    """Train on healthy rows only. Returns (bundle, report). Rows must be time-ordered."""
    from sklearn.covariance import LedoitWolf
    from sklearn.linear_model import Ridge
    from sklearn.pipeline import make_pipeline
    from sklearn.preprocessing import PolynomialFeatures

    df = healthy.dropna(subset=features).reset_index(drop=True)
    if len(df) < 300:
        raise ValueError(f"need at least 300 healthy rows, got {len(df)}")
    n_hold = int(len(df) * holdout_frac)
    train, hold = df.iloc[: len(df) - n_hold], df.iloc[len(df) - n_hold :]

    res_cfg = None
    feats = list(features)
    if residual and residual.get("target") in features and all(i in df for i in residual.get("inputs", [])):
        reg = make_pipeline(PolynomialFeatures(2), StandardScaler(), Ridge(alpha=1.0))
        reg.fit(train[residual["inputs"]].to_numpy(dtype=float), train[residual["target"]].to_numpy(dtype=float))
        res_cfg = {"target": residual["target"], "inputs": list(residual["inputs"]), "name": residual.get("name", "residual"), "model": reg}
        feats = [res_cfg["name"]] + [f for f in features if f != residual["target"]]
    train = _residual_frame(train, res_cfg)
    hold = _residual_frame(hold, res_cfg)

    X = train[feats].to_numpy(dtype=float)
    scaler = StandardScaler().fit(X)
    Z = scaler.transform(X)
    iforest = IsolationForest(n_estimators=n_estimators, contamination="auto", random_state=random_state).fit(Z)
    lw = LedoitWolf().fit(Z)
    bundle: dict = {
        "version": version,
        "features": list(features),
        "model_features": feats,
        "residual": res_cfg,
        "scaler": scaler,
        "iforest": iforest,
        "md": {"mean": lw.location_, "precision": lw.precision_},
        **V2_DEFAULTS,
        "smoothing_s": smoothing_s,
        "trained_at": datetime.now(timezone.utc).isoformat(),
        "trained_rows": int(len(train)),
        "unsupervised": True,
    }
    s = _rolling_median(-iforest.score_samples(Z), smoothing_s)
    p50, p999 = float(np.percentile(s, 50)), float(np.percentile(s, 99.9))
    # Healthy p99.9 maps to 90 % IF health, safely above the 80 % early-warning line.
    bundle["if_calib"] = {"s_p50_normal": p50, "s_p99_anom": p999 + 9 * max(p999 - p50, 1e-6)}
    d = _rolling_median(_md_parts(bundle, X)[2], smoothing_s)
    d_env = float(np.percentile(d, 99.9))
    bundle["md_calib"] = {
        "mode": "envelope",
        "d_p50_normal": float(np.percentile(d, 50)),
        "d_env": d_env,
        "d_p99_failed": 3 * d_env,
        "iso": None,
    }

    report = {"rows_train": int(len(train)), "rows_holdout": int(len(hold)), "features": feats}
    if len(hold) >= smoothing_s * 2:
        sc = score_v2(bundle, hold)
        h = sc["health_pct"][smoothing_s:]
        report.update(
            {
                "holdout_health_p5": float(np.percentile(h, 5)),
                "holdout_health_min": float(h.min()),
                "holdout_samples_below_80": int((h < 80).sum()),
                "holdout_early_warning_samples": int(sc["early_warning"][smoothing_s:].sum()),
            }
        )
    if res_cfg:
        r = train[res_cfg["name"]].to_numpy()
        report["residual_std"] = float(np.std(r))
    return bundle, report
