"""Scoring microservice (phase 2): the Node backend POSTs batches of readings here.

    cd ml && .venv/Scripts/python -m uvicorn service.app:app --port 8000

Smoothing and failure risk depend on recent history, so send a window of
consecutive readings (e.g. the last 5 minutes) and use the last result(s).
ONNX + onnxruntime-node is a possible later step to drop this service.
"""
from __future__ import annotations

import os
from datetime import datetime
from pathlib import Path

import pandas as pd
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

from predict_twin_ml.scoring import FEATURES, load_model, score_frame

MODEL_PATH = Path(os.environ.get("MODEL_PATH", Path(__file__).resolve().parents[1] / "models" / "model_v1.joblib"))

pipeline, calibration, bundle = load_model(MODEL_PATH)
app = FastAPI(title="Predict-Twin scoring", version=bundle["version"])


class Reading(BaseModel):
    ts: datetime
    temperature: float
    vibration: float
    current: float
    rpm: float


class ScoreRequest(BaseModel):
    machine_id: int | None = None
    readings: list[Reading] = Field(min_length=1, max_length=20_000)
    sample_period_s: float = Field(1.0, gt=0)


class ScoreResult(BaseModel):
    ts: datetime
    anomaly_score: float
    anomaly_score_smoothed: float
    health_pct: float
    failure_risk: float


class ScoreResponse(BaseModel):
    machine_id: int | None
    model_version: str
    results: list[ScoreResult]


@app.get("/health")
def health() -> dict:
    return {
        "status": "ok",
        "model_version": bundle["version"],
        "trained_at": bundle.get("trained_at"),
        "features": FEATURES,
        "calibration": bundle["calibration"],
    }


@app.post("/score", response_model=ScoreResponse)
def score(req: ScoreRequest) -> ScoreResponse:
    df = pd.DataFrame([r.model_dump() for r in req.readings]).sort_values("ts").reset_index(drop=True)
    if df[FEATURES].isna().any().any():
        raise HTTPException(422, "readings contain missing sensor values")
    s = score_frame(pipeline, calibration, df, sample_period_s=req.sample_period_s)
    results = [
        ScoreResult(
            ts=ts,
            anomaly_score=float(a),
            anomaly_score_smoothed=float(sm),
            health_pct=float(h),
            failure_risk=float(r),
        )
        for ts, a, sm, h, r in zip(df["ts"], s.anomaly_score, s.anomaly_score_smoothed, s.health_pct, s.failure_risk)
    ]
    return ScoreResponse(machine_id=req.machine_id, model_version=bundle["version"], results=results)
