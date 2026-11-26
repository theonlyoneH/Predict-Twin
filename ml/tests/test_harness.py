from predict_twin_ml.scoring import FEATURES


def test_harness():
    assert FEATURES == ["temperature", "vibration", "current", "rpm"]
