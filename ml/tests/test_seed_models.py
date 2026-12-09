"""service/seed_models.py: shipped models reach an older models volume without overwriting newer ones."""
import os

from service.seed_models import seed


def test_seed_copies_missing_and_newer_only(tmp_path):
    shipped, models = tmp_path / "shipped", tmp_path / "models"
    shipped.mkdir()
    models.mkdir()
    for name in ("PCB1", "LASER1", "PI1", "M2"):
        (shipped / f"{name}.joblib").write_text(f"shipped {name}")
    (models / "PI1.joblib").write_text("trained in the app")    # newer than the shipped copy: keep
    (models / "M2.joblib").write_text("old volume copy")         # older than the shipped copy: replace
    os.utime(shipped / "PI1.joblib", (1_000, 1_000))
    os.utime(models / "M2.joblib", (1_000, 1_000))

    assert seed(shipped, models) == ["LASER1.joblib", "M2.joblib", "PCB1.joblib"]
    assert (models / "PCB1.joblib").read_text() == "shipped PCB1"
    assert (models / "PI1.joblib").read_text() == "trained in the app"
    assert (models / "M2.joblib").read_text() == "shipped M2"
    assert seed(shipped, models) == []  # second start: nothing to do
    assert not list(models.glob("*.tmp"))


def test_seed_without_shipped_folder(tmp_path):
    assert seed(tmp_path / "missing", tmp_path / "models") == []
