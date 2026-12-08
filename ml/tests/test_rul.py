import numpy as np
import pandas as pd

from predict_twin_ml.rul import estimate_rul, estimate_rul_history, merge_history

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



def _slow_cycle(days_healthy=1.0, days_to_fail=3.0, at_days=2.5, noise=1.0, seed=0):
    """Real-speed cycle: 10-minute history (bucket means of 1 Hz noisy health) + the last 5 minutes at 1 Hz."""
    rng = np.random.default_rng(seed)
    hist_ts = pd.date_range(pd.Timestamp("2026-01-01", tz="UTC"), end=pd.Timestamp("2026-01-01", tz="UTC") + pd.Timedelta(days=at_days),
                            freq="10min", inclusive="left")
    def health(ts):
        d = (ts - pd.Timestamp("2026-01-01", tz="UTC")).total_seconds() / 86400
        return np.clip(100 - 100 * np.clip(d - days_healthy, 0, None) / days_to_fail, 0, 100)
    hist_h = health(hist_ts + pd.Timedelta(minutes=5)) + rng.normal(0, noise / np.sqrt(600), len(hist_ts))
    win_ts = pd.date_range(hist_ts[-1] + pd.Timedelta(minutes=10), periods=300, freq="1s", tz="UTC")
    win_h = health(win_ts) + rng.normal(0, noise, 300)
    true_s = (days_healthy + days_to_fail - (win_ts[-1] - pd.Timestamp("2026-01-01", tz="UTC")).total_seconds() / 86400) * 86400
    return hist_ts, hist_h, win_ts, win_h, true_s


def test_merge_history_drops_overlap_and_buckets_the_window():
    hist_ts = pd.date_range("2026-01-01 00:00", periods=6, freq="10min", tz="UTC")
    win_ts = pd.date_range("2026-01-01 00:50", periods=900, freq="1s", tz="UTC")  # 00:50-01:05 -> 2 buckets
    ts, h = merge_history(hist_ts, np.full(6, 90.0), win_ts, np.full(900, 80.0), 600)
    assert list(ts.dt.strftime("%H:%M")) == ["00:00", "00:10", "00:20", "00:30", "00:40", "00:50", "01:00"]
    assert list(h) == [90.0] * 5 + [80.0, 80.0]


def test_window_alone_has_no_trend_at_real_speed_but_history_does():
    hist_ts, hist_h, win_ts, win_h, true_s = _slow_cycle()
    assert estimate_rul(win_ts, win_h, 1.0) is None or abs(estimate_rul(win_ts, win_h, 1.0).p50_wall_s - true_s) / true_s > 0.3
    r = estimate_rul_history(hist_ts, hist_h, win_ts, win_h, 1.0)
    assert r is not None and r.model in ("linear", "quadratic")
    assert abs(r.p50_wall_s - true_s) / true_s < 0.1
    assert r.p10_wall_s <= true_s <= r.p90_wall_s


def test_history_needs_enough_points_after_onset():
    # degradation started 1 hour ago: only 6 buckets after the onset
    hist_ts, hist_h, win_ts, win_h, _ = _slow_cycle(days_healthy=1.0, at_days=1.0 + 1 / 24)
    assert estimate_rul_history(hist_ts, hist_h, win_ts, win_h, 1.0) is None
