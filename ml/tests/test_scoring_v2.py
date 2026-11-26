"""Scoring v2: graded health, contributions, risk, TTF, v1 compatibility."""
from __future__ import annotations

from pathlib import Path

import numpy as np
import pandas as pd
import pytest

from predict_twin_ml.dataset import split_cycles
from predict_twin_ml.scoring import (
    FEATURES,
    failure_risk_v2,
    fit_v2,
    load_bundle,
    load_model,
    save_bundle,
    score_frame,
    score_v2,
    time_to_failure,
)
from predict_twin_ml.synthetic import DEMO_SPEED_FACTOR, simulate

WARMUP = 29  # first rows of a window are not fully smoothed yet
V1_MODEL = Path(__file__).resolve().parents[1] / "models" / "model_v1.joblib"


def _machine(seed: int, rate: float, normal_s: int, cycles: int) -> pd.DataFrame:
    sched: list[tuple[str, int]] = [("normal", normal_s)]
    for _ in range(cycles):
        sched += [("normal", 300), ("degrading", int(300 / rate) + 30), ("failed", 30), ("reset", 0)]
    return simulate(sched, seed=seed, speed_factor=DEMO_SPEED_FACTOR * rate)


@pytest.fixture(scope="module")
def data():
    normals, cals = [], []
    cyc_id = 0
    for seed, rate in [(7, 1.0), (11, 1.4)]:
        n, c = split_cycles(_machine(seed, rate, normal_s=1800, cycles=2))
        n["machine"] = f"S{seed}"
        c["cycle"] += cyc_id
        cyc_id = c["cycle"].max()
        normals.append(n)
        cals.append(c)
    return pd.concat(normals, ignore_index=True), pd.concat(cals, ignore_index=True)


@pytest.fixture(scope="module")
def bundle(data):
    normal, calib = data
    return fit_v2(normal, calib, n_estimators=100)


def _test_cycle(seed: int) -> pd.DataFrame:
    return simulate([("normal", 300), ("degrading", 330), ("failed", 30)], seed=seed)


@pytest.mark.parametrize("seed", [100, 101, 102, 103, 104])
def test_health_monotone_through_degradation(bundle, seed):
    df = _test_cycle(seed)
    h = score_v2(bundle, df)["health_pct"]
    # Below ~15 % wear the signal is inside healthy noise; from there to failure
    # health must not rise more than 2 % above its running minimum.
    m = df["sim_wear"].to_numpy() >= 0.15
    hd = h[m]
    assert np.max(hd - np.minimum.accumulate(hd)) <= 2.0
    assert hd[-1] < 5  # failed machine reads ~0 %


def test_healthy_rows_score_high(bundle):
    df = simulate([("normal", 1800)], seed=999)
    h = score_v2(bundle, df)["health_pct"][WARMUP:]
    assert np.percentile(h, 5) >= 95


def test_v2_tracks_wear_better_than_if(bundle):
    from scipy.stats import spearmanr

    df = _test_cycle(105)
    r = score_v2(bundle, df)
    w = df["sim_wear"].to_numpy()[WARMUP:]
    rho_md = spearmanr(r["health_pct"][WARMUP:], 1 - w).statistic
    rho_if = spearmanr(r["if_health"][WARMUP:], 1 - w).statistic
    assert rho_md >= 0.95
    assert rho_md > rho_if


def test_contributions_sum_to_one(bundle):
    r = score_v2(bundle, _test_cycle(106))
    c = r["contributions"]
    assert c.shape[1] == len(FEATURES)
    assert np.all(c >= 0)
    np.testing.assert_allclose(c.sum(axis=1), 1.0, atol=1e-6)
    assert np.all(r["deviation_sigma"] >= 0)


def test_linear_mode(data):
    normal, calib = data
    b = fit_v2(normal, calib, md_mode="linear", n_estimators=50)
    h = score_v2(b, _test_cycle(107))["health_pct"]
    assert h[WARMUP:300].min() > 90 and h[-1] < 5


def test_risk_floor_while_early_warning():
    health = np.full(100, 100.0)
    ew = np.zeros(100, dtype=bool)
    ew[50:] = True
    r = failure_risk_v2(health, ew)
    assert r[:50].max() < 1e-9
    assert np.all(r[50:] >= 25)


def test_time_to_failure():
    ts = pd.date_range("2026-01-01", periods=200, freq="1s", tz="UTC")
    falling = np.linspace(100, 60, 200)  # -0.2 %/s
    wall, real = time_to_failure(ts, falling, speed_factor=1000)
    assert wall == pytest.approx(60 / (40 / 199), rel=0.05)
    assert real == pytest.approx(wall * 1000)
    assert time_to_failure(ts, np.full(200, 99.0), speed_factor=1000) == (None, None)


def test_bundle_roundtrip(bundle, tmp_path):
    p = tmp_path / "m.joblib"
    save_bundle(p, bundle)
    b2 = load_bundle(p)
    df = _test_cycle(108)
    np.testing.assert_allclose(score_v2(bundle, df)["health_pct"], score_v2(b2, df)["health_pct"])


@pytest.mark.skipif(not V1_MODEL.exists(), reason="v1 model not present")
def test_v1_bundle_still_loads_and_scores():
    b = load_bundle(V1_MODEL)
    assert b["md"] is None
    df = _test_cycle(109)
    r = score_v2(b, df)
    assert r["contributions"] is None and r["md_score"] is None
    pipe, cal, _ = load_model(V1_MODEL)
    np.testing.assert_allclose(r["health_pct"], score_frame(pipe, cal, df).health_pct)
