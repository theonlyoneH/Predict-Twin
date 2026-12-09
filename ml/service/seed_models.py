"""Copy the models shipped in the Docker image into the models volume (run before the scorer starts).

Docker copies an image's files into a named volume only when the volume is first created, so models added to the
repo later (e.g. PCB1 / LASER1) never reached an older `models` volume and those machines stayed "untrained".
A shipped model is copied when the volume has no file of that name, or when the shipped file is newer than the
volume's copy. A model trained in the app after the image was built is newer, so it is kept.

    python -m service.seed_models [shipped_dir] [models_dir]
"""
from __future__ import annotations

import os
import shutil
import sys
from pathlib import Path

ML_DIR = Path(__file__).resolve().parents[1]


def seed(shipped: Path, models: Path) -> list[str]:
    if not shipped.is_dir():
        return []
    models.mkdir(parents=True, exist_ok=True)
    copied = []
    for src in sorted(shipped.glob("*.joblib")):
        dst = models / src.name
        if dst.exists() and dst.stat().st_mtime >= src.stat().st_mtime:
            continue
        tmp = dst.with_suffix(".joblib.tmp")
        shutil.copy2(src, tmp)
        os.replace(tmp, dst)  # atomic: a running scorer never loads half a file
        copied.append(src.name)
    return copied


if __name__ == "__main__":
    shipped = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(os.environ.get("SHIPPED_MODELS_DIR", ML_DIR / "shipped-models"))
    models = Path(sys.argv[2]) if len(sys.argv) > 2 else ML_DIR / "models"
    done = seed(shipped, models)
    print(f"[scorer] models copied into {models}: {', '.join(done)}" if done else f"[scorer] models in {models} are up to date")
