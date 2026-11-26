"""Scoring microservice: the Node backend POSTs windows of readings here.

    cd ml && .venv/Scripts/python -m uvicorn service.app:app --port 8000

Contract v2 (POST /score):
    request  {"machine": "M1", "speed_factor": 51840, "readings": [{"ts", "temperature", "vibration", "current", "rpm"}, ...]}
    response {"model_version": "v2", "results": [{ts, anomaly_score, if_health, early_warning, md_score,
              health_pct, failure_risk, contributions, deviation_sigma, warmup}], "latest": {"ttf_wall_s", "ttf_real_s"}}

Smoothing and failure risk depend on recent history, so send a window of
consecutive readings (e.g. the last 5 minutes). Rows flagged `warmup` do not
have a full smoothing window behind them yet; callers should not store them.

Model lookup per request: models/{machine}_v2.joblib if it exists, else MODEL_PATH
(default models/model_v2.joblib), else models/model_v1.joblib. Loaded models are
cached and reloaded when the file changes on disk.
"""
from __future__ import annotations

import math
import os
import threading
from datetime import datetime
from pathlib import Path

import pandas as pd
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field, model_validator

from predict_twin_ml.scoring import FEATURES, load_bundle, score_v2

ML_DIR = Path(__file__).resolve().parents[1]


class ModelRegistry:
    def __init__(self, model_dir: Path, default_path: Path | None):
        self.model_dir = model_dir
        self.default_path = default_path
        self._cache: dict[Path, tuple[float, dict]] = {}
        self._lock = threading.Lock()

    def path_for(self, machine: str | None) -> Path:
        if machine:
            p = self.model_dir / f"{machine}_v2.joblib"
            if p.exists():
                return p
        for p in (self.default_path, self.model_dir / "model_v2.joblib", self.model_dir / "model_v1.joblib"):
            if p is not None and p.exists():
                return p
        raise FileNotFoundError(f"no model found in {self.model_dir}")

    def get(self, machine: str | None) -> tuple[Path, dict]:
        path = self.path_for(machine)
        mtime = path.stat().st_mtime
        with self._lock:
            hit = self._cache.get(path)
            if hit is None or hit[0] != mtime:
                self._cache[path] = (mtime, load_bundle(path))
            return path, self._cache[path][1]

    def loaded(self) -> list[dict]:
        with self._lock:
            return [
                {
                    "path": p.name,
                    "version": b.get("version"),
                    "trained_at": b.get("trained_at"),
                    "md_mode": (b.get("md_calib") or {}).get("mode"),
                }
                for p, (_, b) in self._cache.items()
            ]


class Reading(BaseModel):
    ts: datetime
    temperature: float
    vibration: float
    current: float
    rpm: float


class ScoreRequest(BaseModel):
    machine: str | None = None
    machine_id: int | None = None  # v1 field, accepted and echoed
    speed_factor: float | None = Field(None, gt=0)
    sample_period_s: float = Field(1.0, gt=0)
    readings: list[Reading] = Field(min_length=1, max_length=20_000)

    @model_validator(mode="after")
    def _check(self):
        for i, r in enumerate(self.readings):
            for f in FEATURES:
                if not math.isfinite(getattr(r, f)):
                    raise ValueError(f"readings[{i}].{f} is not a finite number")
        ts = [r.ts for r in self.readings]
        if any(b < a for a, b in zip(ts, ts[1:])):
            raise ValueError("readings must be sorted by ts (ascending)")
        return self


class ScoreResult(BaseModel):
    ts: datetime
    anomaly_score: float
    if_health: float
    early_warning: bool
    md_score: float | None
    health_pct: float
    failure_risk: float
    contributions: dict[str, float] | None
    deviation_sigma: dict[str, float] | None
    warmup: bool


class Latest(BaseModel):
    ttf_wall_s: float | None
    ttf_real_s: float | None


class ScoreResponse(BaseModel):
    machine: str | None
    machine_id: int | None
    model_version: str
    results: list[ScoreResult]
    latest: Latest


def _f(x) -> float | None:
    return None if x is None or not math.isfinite(float(x)) else float(x)


def create_app(model_dir: Path | None = None, default_path: Path | None = None) -> FastAPI:
    model_dir = model_dir or ML_DIR / "models"
    if default_path is None and os.environ.get("MODEL_PATH"):
        mp = Path(os.environ["MODEL_PATH"])
        default_path = mp if mp.is_absolute() else ML_DIR / mp
    registry = ModelRegistry(model_dir, default_path)
    app = FastAPI(title="Predict-Twin scoring", version="2")
    app.state.registry = registry

    # Load the default model at start so a missing model fails fast and /health shows it.
    try:
        registry.get(None)
    except FileNotFoundError as e:
        print(f"[scorer] warning: {e}")

    @app.get("/health")
    def health() -> dict:
        try:
            default = registry.path_for(None).name
        except FileNotFoundError:
            default = None
        return {"status": "ok", "default_model": default, "features": FEATURES, "models": registry.loaded()}

    @app.post("/score", response_model=ScoreResponse)
    def score(req: ScoreRequest) -> ScoreResponse:
        try:
            _, bundle = registry.get(req.machine)
        except FileNotFoundError as e:
            raise HTTPException(503, str(e)) from e
        df = pd.DataFrame([r.model_dump() for r in req.readings])
        out = score_v2(bundle, df, speed_factor=req.speed_factor, sample_period_s=req.sample_period_s)
        win = int(bundle.get("smoothing_s") or 30)
        feats = bundle["features"]
        contrib, dev, md = out["contributions"], out["deviation_sigma"], out["md_score"]
        results = [
            ScoreResult(
                ts=df["ts"].iloc[i],
                anomaly_score=float(out["anomaly_score"][i]),
                if_health=float(out["if_health"][i]),
                early_warning=bool(out["early_warning"][i]),
                md_score=None if md is None else _f(md[i]),
                health_pct=float(out["health_pct"][i]),
                failure_risk=float(out["failure_risk"][i]),
                contributions=None if contrib is None else {f: float(contrib[i, j]) for j, f in enumerate(feats)},
                deviation_sigma=None if dev is None else {f: float(dev[i, j]) for j, f in enumerate(feats)},
                warmup=i < win - 1,
            )
            for i in range(len(df))
        ]
        return ScoreResponse(
            machine=req.machine,
            machine_id=req.machine_id,
            model_version=str(bundle.get("version", "unknown")),
            results=results,
            latest=Latest(ttf_wall_s=_f(out["ttf_wall_s"]), ttf_real_s=_f(out["ttf_real_s"])),
        )

    return app


app = create_app()
