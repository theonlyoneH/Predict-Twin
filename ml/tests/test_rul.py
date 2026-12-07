import numpy as np
import pandas as pd

from predict_twin_ml.rul import estimate_rul

TS = pd.date_range("2026-01-01", periods=400, freq="1s", tz="UTC")


def test_none_while_healthy_or_too_short():
    rng = np.random.default_rng(0)
    assert estimate_rul(TS, 100 - np.abs(rng.normal(0, 0.5, 400))) is None
    assert estimate_rul(TS[:10], np.linspace(100, 80, 10)) is None


def test_linear_decline_hits_zero_at_the_right_time():
    # healthy for 100 s, then health falls 0.25 %/s: reaches 0 at t = 500 s, i.e. 101 s after the last point (t = 399)
    t = np.arange(400)
    h = np.where(t < 100, 100.0, 100 - 0.25 * (t - 100))
    r = estimate_rul(TS, h, speed_factor=1000)
    assert r is not None and r.model == "linear"
    assert abs(r.p50_wall_s - 101) < 2
    p50, lo, hi = r.real()
    assert abs(p50 - 101_000) < 2_000
    assert lo < p50 < hi


def test_accelerating_wear_prefers_the_quadratic_model():
    t = np.arange(400.0)
    x = np.clip(t - 50, 0, None)
    h = 100 - 2.5e-4 * x**2 * 1.0  # wear grows quadratically
    r = estimate_rul(TS, h)
    assert r is not None and r.model == "quadratic"
    true = np.sqrt(100 / 2.5e-4) + 50 - 399  # t where h = 0, minus now
    assert abs(r.p50_wall_s - true) / true < 0.05


def test_band_covers_noisy_truth_and_failed_is_zero():
    rng = np.random.default_rng(3)
    t = np.arange(400)
    h = np.clip(np.where(t < 100, 100.0, 100 - 0.2 * (t - 100)) + rng.normal(0, 1.0, 400), 0, 100)
    r = estimate_rul(TS, h)
    true = 100 / 0.2 + 100 - 399
    assert r.p10_wall_s <= true <= r.p90_wall_s
    failed = estimate_rul(TS, np.where(t < 100, 100.0, np.maximum(0, 100 - 0.5 * (t - 100))))
    assert failed.model == "failed" and failed.p50_wall_s == 0
