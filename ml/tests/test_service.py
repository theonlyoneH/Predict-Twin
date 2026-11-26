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
    assert set(body["latest"]) == {"ttf_wall_s", "ttf_real_s"}


def test_ttf_present_while_degrading(client):
    body = client.post("/score", json=_payload(200)).json()
    assert body["latest"]["ttf_real_s"] is not None and body["latest"]["ttf_real_s"] > 0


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
