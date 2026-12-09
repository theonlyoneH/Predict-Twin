"""/score v2 contract and v1 fallback (FastAPI TestClient)."""
from __future__ import annotations

import shutil
from pathlib import Path

import pandas as pd
import pytest
from fastapi.testclient import TestClient

from predict_twin_ml.dataset import split_cycles
from predict_twin_ml.scoring import fit_v2, save_bundle
from predict_twin_ml.synthetic import simulate
from service.app import create_app

V1_MODEL = Path(__file__).resolve().parents[1] / "models" / "model_v1.joblib"


@pytest.fixture(scope="module")
def model_dir(tmp_path_factory) -> Path:
    d = tmp_path_factory.mktemp("models")
    raw = simulate([("normal", 1200)] + [("normal", 300), ("degrading", 330), ("failed", 30), ("reset", 0)] * 2, seed=3)
    normal, calib = split_cycles(raw)
    save_bundle(d / "model_v2.joblib", fit_v2(normal, calib, n_estimators=50))
    return d


@pytest.fixture(scope="module")
def client(model_dir) -> TestClient:
    return TestClient(create_app(model_dir=model_dir))


def _payload(n=60, mode="degrading", seed=5, **extra) -> dict:
    df = simulate([("normal", 30), (mode, n - 30)], seed=seed)
    readings = [
        {"ts": t.isoformat(), "temperature": a, "vibration": b, "current": c, "rpm": d}
        for t, a, b, c, d in zip(df.ts, df.temperature, df.vibration, df.current, df.rpm)
    ]
    return {"machine": "M1", "speed_factor": 51840, "readings": readings, **extra}


def test_health_endpoint(client):
    body = client.get("/health").json()
    assert body["status"] == "ok"
    assert body["default_model"] == "model_v2.joblib"
    assert any(m["version"] == "v2" for m in body["models"])


def test_score_contract_v2(client):
    r = client.post("/score", json=_payload(120))
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["model_version"] == "v2"
    assert body["machine"] == "M1"
    assert len(body["results"]) == 120
    last = body["results"][-1]
    for k in ("ts", "anomaly_score", "if_health", "early_warning", "md_score", "health_pct", "failure_risk"):
        assert k in last
    assert set(last["contributions"]) == {"temperature", "vibration", "current", "rpm"}
    assert abs(sum(last["contributions"].values()) - 1) < 1e-6
    assert set(last["deviation_sigma"]) == {"temperature", "vibration", "current", "rpm"}
    assert body["results"][0]["warmup"] is True and last["warmup"] is False
    assert set(body["latest"]) == {"ttf_wall_s", "ttf_real_s", "rul_low_s", "rul_high_s", "rul_model", "rul_source"}


def test_ttf_present_while_degrading(client):
    body = client.post("/score", json=_payload(200)).json()
    lt = body["latest"]
    assert lt["ttf_real_s"] is not None and lt["ttf_real_s"] > 0
    assert lt["rul_low_s"] <= lt["ttf_real_s"] <= lt["rul_high_s"]
    assert lt["rul_model"] in ("linear", "quadratic")
    assert lt["rul_source"] == "window"


def test_history_gives_real_speed_rul(client):
    # A machine at real speed (no speed factor). The 2-minute window alone gives no real-time RUL; the 10-minute
    # history since the reset (1 day healthy, then a steady decline into the window's health) does.
    body = _payload(120)
    body.pop("speed_factor")
    hist_ts = pd.date_range("2026-01-01", periods=48 * 6, freq="10min", tz="UTC")
    start = hist_ts[-1] + pd.Timedelta(minutes=10)
    for i, r in enumerate(body["readings"]):
        r["ts"] = (start + pd.Timedelta(seconds=i)).isoformat()
    first = client.post("/score", json=body).json()
    assert first["latest"]["ttf_real_s"] is None
    now_h = sum(r["health_pct"] for r in first["results"] if not r["warmup"]) / sum(not r["warmup"] for r in first["results"])
    hours = (hist_ts - hist_ts[0]).total_seconds() / 3600
    slope = (100 - now_h) / 24  # % per hour over the second day
    hist = [{"ts": t.isoformat(), "health_pct": float(min(100, 100 - slope * max(0, h - 24)))} for t, h in zip(hist_ts, hours)]
    lt = client.post("/score", json={**body, "health_history": hist, "history_bucket_s": 600}).json()["latest"]
    assert lt["rul_source"] == "history", lt
    true_s = now_h / slope * 3600
    assert abs(lt["ttf_real_s"] - true_s) / true_s < 0.25, (lt, true_s)
    assert lt["rul_low_s"] <= lt["ttf_real_s"] <= lt["rul_high_s"]


def test_history_validation_422(client):
    body = _payload(60, health_history=[{"ts": "2026-01-01T00:00:00Z", "health_pct": 140}])
    assert client.post("/score", json=body).status_code == 422


def test_per_machine_model_preferred(model_dir):
    shutil.copy(model_dir / "model_v2.joblib", model_dir / "M7_v2.joblib")
    try:
        app = create_app(model_dir=model_dir)
        assert app.state.registry.path_for("M7").name == "M7_v2.joblib"
        assert app.state.registry.path_for("M1").name == "model_v2.joblib"
    finally:
        (model_dir / "M7_v2.joblib").unlink()


@pytest.mark.parametrize(
    "mutate,fragment",
    [
        (lambda p: p.update(readings=[]), "readings"),
        (lambda p: p["readings"].reverse(), "sorted"),
        (lambda p: p["readings"][3].update(rpm="NaN"), "finite"),
    ],
)
def test_validation_422(client, mutate, fragment):
    p = _payload(40)
    mutate(p)
    r = client.post("/score", json=p)
    assert r.status_code == 422
    assert fragment in r.text


def test_too_many_readings_422(client):
    p = _payload(40)
    p["readings"] = p["readings"] * 501  # 20,040 rows
    assert client.post("/score", json=p).status_code == 422


@pytest.mark.skipif(not V1_MODEL.exists(), reason="v1 model not present")
def test_v1_fallback(tmp_path):
    shutil.copy(V1_MODEL, tmp_path / "model_v1.joblib")
    c = TestClient(create_app(model_dir=tmp_path))
    body = c.post("/score", json=_payload(60)).json()
    assert body["model_version"] == "v1"
    last = body["results"][-1]
    assert last["contributions"] is None and last["md_score"] is None
    assert 0 <= last["health_pct"] <= 100


def test_unknown_profile_is_untrained(client):
    p = _payload(40)
    p.update(machine="PI9", profile="raspberry-pi-4b")
    body = client.post("/score", json=p).json()
    assert body["status"] == "untrained" and body["results"] == []


def _pi_rows(n=1200, seed=1, fan_ok=True):
    import numpy as np

    rng = np.random.default_rng(seed)
    load = np.clip(np.repeat(rng.choice([5, 25, 50, 75, 100], n // 60 + 1), 60)[:n] + rng.normal(0, 3, n), 0, 100)
    load1 = pd.Series(load).ewm(span=60).mean().to_numpy() / 25
    freq = np.where(load > 20, 1800, 600) + rng.normal(0, 5, n)
    temp = 40 + (0.25 if fan_ok else 0.45) * load1 * 25 + rng.normal(0, 0.4, n)
    ts = pd.date_range("2026-01-01", periods=n, freq="1s", tz="UTC")
    return [{"ts": t.isoformat(), "cpu_temp": a, "load_1m": b, "cpu_load": c, "cpu_freq": d} for t, a, b, c, d in zip(ts, temp, load1, load, freq)]


def test_train_then_score_new_machine(model_dir):
    c = TestClient(create_app(model_dir=model_dir))
    feats = ["cpu_temp", "load_1m", "cpu_load", "cpu_freq"]
    res = {"target": "cpu_temp", "inputs": ["load_1m", "cpu_load", "cpu_freq"], "name": "temp_excess"}
    r = c.post("/train", json={"machine": "PI9", "features": feats, "residual": res, "readings": _pi_rows()})
    assert r.status_code == 200, r.text
    rep = r.json()["report"]
    assert rep["holdout_samples_below_80"] == 0
    assert rep["holdout_early_warning_samples"] == 0
    assert (model_dir / "PI9.joblib").exists()

    healthy = c.post("/score", json={"machine": "PI9", "profile": "raspberry-pi-4b", "readings": _pi_rows(300, seed=5)}).json()
    assert healthy["status"] == "ready"
    assert healthy["results"][-1]["health_pct"] > 90
    assert "temp_excess" in healthy["results"][-1]["contributions"]
    hot = c.post("/score", json={"machine": "PI9", "profile": "raspberry-pi-4b", "readings": _pi_rows(300, seed=5, fan_ok=False)}).json()
    assert hot["results"][-1]["health_pct"] < healthy["results"][-1]["health_pct"] - 20


def test_train_validation(client):
    assert client.post("/train", json={"machine": "X", "features": ["a"], "readings": [{"ts": "2026-01-01T00:00:00Z", "a": 1}]}).status_code == 422


# ---- v1.2: /score/batch and "since" ---------------------------------------------------------------------------


def test_batch_matches_single_calls(client):
    reqs = [_payload(90, seed=s) for s in (1, 2, 3)] + [_payload(40, mode="normal", seed=4)]
    single = [client.post("/score", json=r).json() for r in reqs]
    r = client.post("/score/batch", json={"items": reqs})
    assert r.status_code == 200, r.text
    items = r.json()["results"]
    assert [i["ok"] for i in items] == [True] * 4
    for one, item in zip(single, items):
        got = item["result"]
        assert len(got["results"]) == len(one["results"])
        for a, b in zip(one["results"], got["results"]):
            for k in ("anomaly_score", "health_pct", "failure_risk", "if_health", "md_score"):
                assert a[k] == pytest.approx(b[k], rel=1e-9, abs=1e-12), k
        assert got["latest"] == one["latest"]


def test_batch_reports_errors_per_item(client):
    bad = _payload(60)
    for row in bad["readings"]:
        del row["rpm"]
    items = [_payload(60), bad, {**_payload(60), "profile": "laser"}]
    body = client.post("/score/batch", json={"items": items}).json()["results"]
    assert body[0]["ok"] and len(body[0]["result"]["results"]) == 60
    assert not body[1]["ok"] and body[1]["status_code"] == 422 and "rpm" in body[1]["error"]
    assert body[2]["ok"] and body[2]["result"]["status"] == "untrained"


def test_batch_limits(client):
    assert client.post("/score/batch", json={"items": []}).status_code == 422
    big = _payload(20_000, mode="normal")
    assert client.post("/score/batch", json={"items": [big] * 11}).status_code == 422  # > 200k rows


def test_since_returns_only_newer_results(client):
    p = _payload(120)
    full = client.post("/score", json=p).json()["results"]
    since = p["readings"][-6]["ts"]
    part = client.post("/score", json={**p, "since": since}).json()["results"]
    assert [r["ts"] for r in part] == [r["ts"] for r in full[-5:]]
    assert part[-1]["health_pct"] == full[-1]["health_pct"]
    assert part[-1]["warmup"] is False
