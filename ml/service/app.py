"""Scoring microservice: the Node backend POSTs windows of readings here.

    cd ml && .venv/Scripts/python -m uvicorn service.app:app --port 8000

POST /score (contract v2, any sensor set)
    request  {"machine": "M1", "profile": "pump", "features": [...], "speed_factor": 51840,
              "readings": [{"ts": ..., "<feature>": <number>, ...}, ...]}
    response {"status": "ready", "model_version": "v2", "results": [{ts, anomaly_score, if_health, early_warning,
              md_score, health_pct, failure_risk, contributions, deviation_sigma, warmup}], "latest": {"ttf_wall_s", "ttf_real_s", "rul_low_s", "rul_high_s", "rul_model", "rul_source"}}
    or       {"status": "untrained", "model_version": null, "results": [], ...} when the machine has no model yet.

POST /train {"machine": "PI1", "features": [...], "residual": {...} | null, "readings": [...healthy rows...]}
    fits IF + Mahalanobis on the machine's own healthy data (no failure labels), saves models/<machine>.joblib.

Model lookup: models/<machine>.joblib (trained via /train) -> models/<machine>_v2.joblib ->
for the pump profile (or requests without a profile) MODEL_PATH / models/model_v2.joblib / model_v1.joblib.
Other profiles without their own model are "untrained". Models are cached and reloaded when the file changes.
"""
from __future__ import annotations

import math
import os
import re
import threading
from datetime import datetime
from pathlib import Path
from typing import Any

import pandas as pd
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, ConfigDict, Field, model_validator

from predict_twin_ml.scoring import FEATURES, fit_unsupervised, load_bundle, save_bundle, score_v2

ML_DIR = Path(__file__).resolve().parents[1]
SAFE_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9 _-]{0,39}$")


def _file_name(machine: str) -> str:
    return re.sub(r"[^A-Za-z0-9_-]", "_", machine)


class ModelRegistry:
    def __init__(self, model_dir: Path, default_path: Path | None):
        self.model_dir = model_dir
        self.default_path = default_path
        self._cache: dict[Path, tuple[float, dict]] = {}
        self._lock = threading.Lock()

    def path_for(self, machine: str | None, profile: str | None = None) -> Path | None:
        """Model file for a machine, or None if it has none (non-pump profile, not trained yet)."""
        if machine:
            for name in (f"{_file_name(machine)}.joblib", f"{_file_name(machine)}_v2.joblib"):
                p = self.model_dir / name
                if p.exists():
                    return p
        if profile not in (None, "", "pump"):
            return None
        for p in (self.default_path, self.model_dir / "model_v2.joblib", self.model_dir / "model_v1.joblib"):
            if p is not None and p.exists():
                return p
        return None

    def get(self, machine: str | None, profile: str | None = None) -> tuple[Path, dict] | None:
        path = self.path_for(machine, profile)
        if path is None:
            return None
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
                    "features": b.get("features"),
                    "md_mode": (b.get("md_calib") or {}).get("mode"),
                }
                for p, (_, b) in self._cache.items()
            ]


def _check_rows(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    out = []
    prev = None
    for i, r in enumerate(rows):
        if "ts" not in r:
            raise ValueError(f"readings[{i}] has no ts")
        ts = pd.Timestamp(r["ts"])
        if prev is not None and ts < prev:
            raise ValueError("readings must be sorted by ts (ascending)")
        prev = ts
        clean = {"ts": ts}
        for k, v in r.items():
            if k == "ts":
                continue
            try:
                f = float(v)
            except (TypeError, ValueError):
                raise ValueError(f"readings[{i}].{k} is not a finite number") from None
            if not math.isfinite(f):
                raise ValueError(f"readings[{i}].{k} is not a finite number")
            clean[k] = f
        out.append(clean)
    return out


class HistoryPoint(BaseModel):
    ts: datetime
    health_pct: float = Field(ge=0, le=100)


class ScoreRequest(BaseModel):
    model_config = ConfigDict(extra="ignore")
    machine: str | None = None
    machine_id: int | None = None
    profile: str | None = None
    features: list[str] | None = None
    speed_factor: float | None = Field(None, gt=0)
    sample_period_s: float = Field(1.0, gt=0)
    readings: list[dict[str, Any]] = Field(min_length=1, max_length=20_000)
    # long downsampled health history since the last reset (real-speed RUL): [{"ts", "health_pct"}], oldest first
    health_history: list[HistoryPoint] | None = Field(None, max_length=20_000)
    history_bucket_s: float = Field(600.0, gt=0)

    @model_validator(mode="after")
    def _check(self):
        self.readings = _check_rows(self.readings)
        return self


class TrainRequest(BaseModel):
    machine: str
    features: list[str] = Field(min_length=1, max_length=64)
    residual: dict[str, Any] | None = None
    readings: list[dict[str, Any]] = Field(min_length=300, max_length=200_000)

    @model_validator(mode="after")
    def _check(self):
        if not SAFE_NAME.match(self.machine):
            raise ValueError("machine name must be letters/digits/space/-/_")
        self.readings = _check_rows(self.readings)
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
    # remaining useful life band (P10 / P90, real time) and the trend model behind it (linear | quadratic | failed)
    rul_low_s: float | None = None
    rul_high_s: float | None = None
    rul_model: str | None = None
    # "history" (long downsampled history, real-speed) | "window" (scoring window, fast simulator) | None
    rul_source: str | None = None


class ScoreResponse(BaseModel):
    status: str = "ready"
    machine: str | None
    machine_id: int | None
    model_version: str | None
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

    if registry.get(None) is None:
        print(f"[scorer] warning: no default pump model in {model_dir}")

    @app.get("/health")
    def health() -> dict:
        p = registry.path_for(None)
        return {"status": "ok", "default_model": p.name if p else None, "features": FEATURES, "models": registry.loaded()}

    @app.post("/score", response_model=ScoreResponse)
    def score(req: ScoreRequest) -> ScoreResponse:
        hit = registry.get(req.machine, req.profile)
        if hit is None:
            return ScoreResponse(status="untrained", machine=req.machine, machine_id=req.machine_id, model_version=None, results=[],
                                 latest=Latest(ttf_wall_s=None, ttf_real_s=None))
        _, bundle = hit
        df = pd.DataFrame(req.readings)
        missing = [f for f in bundle["features"] if f not in df]
        if missing:
            raise HTTPException(422, f"readings are missing model features {missing}")
        history = None
        if req.health_history:
            history = {"ts": [p.ts for p in req.health_history], "health_pct": [p.health_pct for p in req.health_history],
                       "bucket_s": req.history_bucket_s}
        out = score_v2(bundle, df, speed_factor=req.speed_factor, sample_period_s=req.sample_period_s, history=history)
        win = int(bundle.get("smoothing_s") or 30)
        feats = bundle.get("model_features") or bundle["features"]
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
            latest=Latest(
                ttf_wall_s=_f(out["ttf_wall_s"]),
                ttf_real_s=_f(out["ttf_real_s"]),
                rul_low_s=_f(out.get("rul_low_s")),
                rul_high_s=_f(out.get("rul_high_s")),
                rul_model=out.get("rul_model"),
                rul_source=out.get("rul_source"),
            ),
        )

    @app.post("/train")
    def train(req: TrainRequest) -> dict:
        df = pd.DataFrame(req.readings)
        missing = [f for f in req.features if f not in df]
        if missing:
            raise HTTPException(422, f"readings are missing features {missing}")
        version = f"local-{datetime.now().strftime('%Y%m%d-%H%M')}"
        try:
            bundle, report = fit_unsupervised(df, req.features, residual=req.residual, version=version)
        except ValueError as e:
            raise HTTPException(422, str(e)) from e
        path = registry.model_dir / f"{_file_name(req.machine)}.joblib"
        save_bundle(path, bundle)
        return {"ok": True, "machine": req.machine, "model_version": version, "path": path.name, "report": report}

    return app


app = create_app()
