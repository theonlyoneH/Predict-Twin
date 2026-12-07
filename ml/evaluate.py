"""Evaluate the v2 model and write ml/reports/eval_v2.md (+ PNGs).

    python evaluate.py                                   # models/model_v2.joblib, data/*.csv
    python evaluate.py --model models/model_v2.joblib --data data --synthetic-cycles 20

* Lead time: across --synthetic-cycles synthetic cycles (seeds 100..) plus every DB test
  cycle (split == 'test' in data/cycles.csv): the wear and the real-time days before
  failure at which each alarm rule fires. Mean +- std over cycles.
* False alarms: a 24 h synthetic healthy run plus every healthy DB row (data/normal.csv):
  alarm events per hour for each rule.
* Tracking: Spearman rho of IF health (v1 role) and MD health (v2) against (1 - wear).
* AI4I 2020: the v2 Mahalanobis detector next to the existing Isolation Forest table.

A rule "fires" when its condition holds for --sustain consecutive samples (10 s), the
same as the alert engine and the v1 notebook. Rows in the 30 s smoothing warm-up never fire.
"""
from __future__ import annotations

import argparse
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402
from scipy.stats import spearmanr  # noqa: E402

from predict_twin_ml.rul import REL_Q80, estimate_rul  # noqa: E402
from predict_twin_ml.scoring import FEATURES, load_bundle, score_v2, time_to_failure  # noqa: E402
from predict_twin_ml.synthetic import DEMO_SPEED_FACTOR, SECONDS_TO_FAILURE_AT_1X, simulate  # noqa: E402

HERE = Path(__file__).parent
WARMUP = 29
LIMITS_FILE = HERE.parent / "backend" / "src" / "alerts" / "limits.json"  # shared with the backend alert engine


def load_plant_limits() -> dict[str, tuple[str, str, float]]:
    import json

    sensors = json.loads(LIMITS_FILE.read_text(encoding="utf-8"))["sensors"]
    return {f"{f} {l['op']} {l['value']:g} {l['unit']}": (f, l["op"], float(l["value"])) for f, l in sensors.items()}


PLANT_LIMITS = load_plant_limits()
# Direction in which each sensor moves with wear (physics of the simulator).
DIRECTION = {"temperature": ">", "vibration": ">", "current": ">", "rpm": "<"}

INK, INK2, MUTED, GRID = "#0b0b0b", "#52514e", "#898781", "#e1e0d9"
BLUE, ORANGE, AQUA, YELLOW = "#2a78d6", "#eb6834", "#1baf7a", "#eda100"
plt.rcParams.update({
    "figure.facecolor": "#fcfcfb", "axes.facecolor": "#fcfcfb", "savefig.facecolor": "#fcfcfb",
    "axes.edgecolor": "#c3c2b7", "axes.labelcolor": INK2, "axes.titlecolor": INK,
    "axes.titlesize": 12, "axes.titleweight": "bold", "axes.titlelocation": "left",
    "axes.spines.top": False, "axes.spines.right": False,
    "axes.grid": True, "axes.axisbelow": True, "grid.color": GRID, "grid.linewidth": 0.8,
    "xtick.color": MUTED, "ytick.color": MUTED, "lines.linewidth": 2, "figure.dpi": 110,
})


@dataclass
class Rule:
    name: str
    kind: str  # 'ai' | '3σ raw' | '3σ smoothed' | 'plant limit'
    cond: Callable[[pd.DataFrame, dict], np.ndarray]


def sustained(mask: np.ndarray, n: int) -> np.ndarray:
    """True from the n-th consecutive True onwards (and while it stays True)."""
    run = np.zeros(len(mask), dtype=int)
    c = 0
    for i, m in enumerate(mask):
        c = c + 1 if m else 0
        run[i] = c
    return run >= n


def make_rules(normal: pd.DataFrame) -> list[Rule]:
    rules = [
        Rule("IF early warning (IF health < 80 %)", "ai", lambda df, s: s["early_warning"]),
        Rule("MD graded health < 80 % (v2)", "ai", lambda df, s: s["health_pct"] < 80),
    ]
    for f in FEATURES:
        mu, sd = float(normal[f].mean()), float(normal[f].std())
        sign = 1 if DIRECTION[f] == ">" else -1
        lim = mu + sign * 3 * sd
        sm_sd = float(normal.groupby("machine")[f].transform(lambda x: x.rolling(30, min_periods=1).median()).std()) \
            if "machine" in normal else float(normal[f].rolling(30, min_periods=1).median().std())
        lim_sm = mu + sign * 3 * sm_sd
        if sign > 0:
            rules.append(Rule(f"{f} 3σ (raw)", "3σ raw", lambda df, s, f=f, lim=lim: df[f].to_numpy() > lim))
            rules.append(Rule(f"{f} 3σ (30 s smoothed)", "3σ smoothed",
                              lambda df, s, f=f, lim=lim_sm: df[f].rolling(30, min_periods=1).median().to_numpy() > lim))
        else:
            rules.append(Rule(f"{f} 3σ (raw)", "3σ raw", lambda df, s, f=f, lim=lim: df[f].to_numpy() < lim))
            rules.append(Rule(f"{f} 3σ (30 s smoothed)", "3σ smoothed",
                              lambda df, s, f=f, lim=lim_sm: df[f].rolling(30, min_periods=1).median().to_numpy() < lim))
    for name, (f, op, v) in PLANT_LIMITS.items():
        rules.append(Rule(name, "plant limit",
                          lambda df, s, f=f, op=op, v=v: (df[f].to_numpy() > v) if op == ">" else (df[f].to_numpy() < v)))
    return rules


def fire_index(rule: Rule, df: pd.DataFrame, sc: dict, sustain: int) -> int | None:
    mask = np.asarray(rule.cond(df, sc), dtype=bool).copy()
    mask[:WARMUP] = False
    fired = sustained(mask, sustain)
    return int(np.argmax(fired)) if fired.any() else None


def evaluate_cycles(bundle, cycles: list[tuple[str, pd.DataFrame, float]], rules, sustain) -> tuple[pd.DataFrame, pd.DataFrame]:
    """cycles: (label, df with ts/features/sim_mode/sim_wear, speed_factor). Returns (per-fire rows, rho rows)."""
    rows, rhos = [], []
    for label, df, speed in cycles:
        df = df.reset_index(drop=True)
        sc = score_v2(bundle, df, speed_factor=speed)
        failed = np.flatnonzero(df["sim_mode"].to_numpy() == "failed")
        if not len(failed):
            continue
        i_fail = int(failed[0])
        t = pd.to_datetime(df["ts"], utc=True)
        w = df["sim_wear"].to_numpy()
        valid = np.arange(len(df)) >= WARMUP
        rhos.append({
            "cycle": label,
            "rho_IF": spearmanr(sc["if_health"][valid], 1 - w[valid]).statistic,
            "rho_MD": spearmanr(sc["health_pct"][valid], 1 - w[valid]).statistic,
        })
        for r in rules:
            i = fire_index(r, df, sc, sustain)
            before = i is not None and i < i_fail
            lead_s = (t[i_fail] - t[i]).total_seconds() if before else np.nan
            rows.append({
                "cycle": label, "rule": r.name, "kind": r.kind, "fired_before_failure": before,
                "wear_at_fire": float(w[i]) if before else np.nan,
                "lead_days_real": lead_s * speed / 86400 if before else np.nan,
                "false_before_degrading": bool(i is not None and w[i] == 0 and df["sim_mode"].iloc[i] == "normal"),
            })
    return pd.DataFrame(rows), pd.DataFrame(rhos)


def false_alarms(bundle, segments: list[pd.DataFrame], rules, sustain) -> pd.DataFrame:
    hours = 0.0
    events = {r.name: 0 for r in rules}
    for df in segments:
        df = df.reset_index(drop=True)
        if len(df) <= WARMUP + sustain:
            continue
        sc = score_v2(bundle, df)
        hours += (len(df) - WARMUP) / 3600
        for r in rules:
            mask = np.asarray(r.cond(df, sc), dtype=bool).copy()
            mask[:WARMUP] = False
            f = sustained(mask, sustain)
            events[r.name] += int(np.sum(f[1:] & ~f[:-1]) + f[0])
    return pd.DataFrame(
        [{"rule": k, "events": v, "hours": hours, "per_hour": v / hours if hours else np.nan} for k, v in events.items()]
    )


def contiguous_segments(df: pd.DataFrame, max_gap_s: float = 5) -> list[pd.DataFrame]:
    out = []
    keys = df["machine"] if "machine" in df else pd.Series("all", index=df.index)
    for _, g in df.groupby(keys):
        g = g.sort_values("ts")
        gap = pd.to_datetime(g["ts"], utc=True).diff().dt.total_seconds().fillna(0) > max_gap_s
        for _, seg in g.groupby(gap.cumsum()):
            out.append(seg)
    return out


def ai4i_table(csv: Path) -> pd.DataFrame | None:
    if not csv.exists():
        return None
    from sklearn.covariance import LedoitWolf
    from sklearn.ensemble import IsolationForest
    from sklearn.metrics import average_precision_score, roc_auc_score
    from sklearn.model_selection import train_test_split
    from sklearn.preprocessing import StandardScaler

    sensors = {"Process temperature [K]": "process_temp", "Air temperature [K]": "air_temp",
               "Rotational speed [rpm]": "rpm", "Torque [Nm]": "torque", "Tool wear [min]": "tool_wear"}
    data = pd.read_csv(csv).rename(columns=sensors)
    y = data["Machine failure"].to_numpy()
    healthy = np.flatnonzero(y == 0)
    train_idx, test_healthy = train_test_split(healthy, test_size=0.3, random_state=42)  # same split as validate_ai4i.ipynb
    test_idx = np.concatenate([test_healthy, np.flatnonzero(y == 1)])
    yt = y[test_idx]
    sets = {"Predict-Twin analogue (temp, rpm, torque)": ["process_temp", "rpm", "torque"],
            "all 5 sensors": ["process_temp", "air_temp", "rpm", "torque", "tool_wear"]}
    rows = []
    for label, cols in sets.items():
        sc = StandardScaler().fit(data.loc[train_idx, cols])
        ztr, zte = sc.transform(data.loc[train_idx, cols]), sc.transform(data.loc[test_idx, cols])
        iforest = IsolationForest(n_estimators=200, contamination="auto", random_state=42).fit(ztr)
        s_if = -iforest.score_samples(zte)
        lw = LedoitWolf().fit(ztr)
        s_md = np.sqrt(lw.mahalanobis(zte))
        rows.append({"detector": f"IF: {label}", "ROC-AUC": roc_auc_score(yt, s_if), "PR-AUC": average_precision_score(yt, s_if)})
        rows.append({"detector": f"MD (v2): {label}", "ROC-AUC": roc_auc_score(yt, s_md), "PR-AUC": average_precision_score(yt, s_md)})
    train = data.loc[train_idx]
    for col in sensors.values():
        z = np.abs((data.loc[test_idx, col] - train[col].mean()) / train[col].std()).to_numpy()
        rows.append({"detector": f"single sensor |z|: {col}", "ROC-AUC": roc_auc_score(yt, z), "PR-AUC": average_precision_score(yt, z)})
    rows.append({"detector": "chance", "ROC-AUC": 0.5, "PR-AUC": float(yt.mean())})
    return pd.DataFrame(rows).sort_values("ROC-AUC", ascending=False).reset_index(drop=True)


def md_table(df: pd.DataFrame, floatfmt: str = ".2f") -> str:
    cols = list(df.columns)
    out = ["| " + " | ".join(cols) + " |", "|" + "|".join("---" for _ in cols) + "|"]
    for _, r in df.iterrows():
        cells = []
        for c in cols:
            v = r[c]
            cells.append(format(v, floatfmt) if isinstance(v, (float, np.floating)) and np.isfinite(v) else ("—" if isinstance(v, float) else str(v)))
        out.append("| " + " | ".join(cells) + " |")
    return "\n".join(out)



RUL_FRACTIONS = (0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9)
SCORER_WINDOW = 300  # readings the live scorer sees (backend SCORE_WINDOW_S)


def rul_points(bundle, cycles: list[tuple[str, pd.DataFrame, float]], rel_q: float) -> pd.DataFrame:
    """At several fractions of each degradation, score the last SCORER_WINDOW readings (as the live scorer does) and
    compare the RUL model and the old 2-minute slope estimate with the true time to failure (real days)."""
    rows = []
    for label, df, speed in cycles:
        df = df.reset_index(drop=True)
        mode = df["sim_mode"].to_numpy()
        failed = np.flatnonzero(mode == "failed")
        degrading = np.flatnonzero(mode == "degrading")
        if not len(failed) or not len(degrading):
            continue
        i0, i_fail = int(degrading[0]), int(failed[0])
        for frac in RUL_FRACTIONS:
            i = int(i0 + frac * (i_fail - i0))
            w = df.iloc[max(0, i - SCORER_WINDOW + 1) : i + 1].reset_index(drop=True)
            sc = score_v2(bundle, w, speed_factor=speed)
            r = estimate_rul(w["ts"], sc["health_pct"], speed, rel_q=rel_q)
            _, old = time_to_failure(w["ts"], sc["health_pct"], speed)
            p50, lo, hi = (np.array(r.real()) / 86400) if r else (np.nan, np.nan, np.nan)
            rows.append({
                "cycle": label, "life used": frac, "true days": (i_fail - i) * speed / 86400,
                "rul": p50, "lo": lo, "hi": hi, "model": r.model if r else None,
                "old": old / 86400 if old is not None else np.nan,
            })
    return pd.DataFrame(rows)


def rul_summary(pts: pd.DataFrame) -> pd.DataFrame:
    pts = pts.assign(err=(pts["rul"] - pts["true days"]).abs(), err_old=(pts["old"] - pts["true days"]).abs(),
                     cov=(pts["lo"] <= pts["true days"]) & (pts["true days"] <= pts["hi"]))
    g = pts.groupby("life used")
    return pd.DataFrame({
        "true RUL (days)": g["true days"].mean(),
        "RUL model MAE (days)": g["err"].mean(),
        "old 2-min slope MAE (days)": g["err_old"].mean(),
        "80 % band covers truth": g["cov"].mean(),
        "estimate available": g["rul"].count().astype(str) + "/" + g.size().astype(str),
    }).reset_index()

def main() -> None:
    import sys

    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--model", type=Path, default=HERE / "models" / "model_v2.joblib")
    p.add_argument("--data", type=Path, default=HERE / "data")
    p.add_argument("--synthetic-cycles", type=int, default=20)
    p.add_argument("--healthy-hours", type=float, default=24)
    p.add_argument("--sustain", type=int, default=10)
    p.add_argument("--out", type=Path, default=HERE / "reports")
    args = p.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)

    bundle = load_bundle(args.model)
    normal = pd.read_csv(args.data / "normal.csv", parse_dates=["ts"])
    cycles_db = pd.read_csv(args.data / "cycles.csv", parse_dates=["ts"])
    rules = make_rules(normal)

    # ---- lead time -------------------------------------------------------------
    cyc: list[tuple[str, pd.DataFrame, float]] = []
    for seed in range(100, 100 + args.synthetic_cycles):
        df = simulate([("normal", 300), ("degrading", 330), ("failed", 30)], seed=seed)
        cyc.append((f"synthetic seed {seed}", df, DEMO_SPEED_FACTOR))
    n_synth = len(cyc)
    test = cycles_db[cycles_db["split"] == "test"]
    for (machine, cid), g in test.groupby(["machine", "cycle"]):
        cyc.append((f"DB {machine} cycle {cid}", g.sort_values("ts"), DEMO_SPEED_FACTOR))
    n_db = len(cyc) - n_synth
    fires, rhos = evaluate_cycles(bundle, cyc, rules, args.sustain)

    def summarise(f: pd.DataFrame) -> pd.DataFrame:
        g = f.groupby(["rule", "kind"], sort=False)
        s = pd.DataFrame({
            "fired": g["fired_before_failure"].sum().astype(int).astype(str) + "/" + g.size().astype(str),
            "wear mean": g["wear_at_fire"].mean(),
            "wear std": g["wear_at_fire"].std(),
            "days before failure mean": g["lead_days_real"].mean(),
            "days std": g["lead_days_real"].std(),
            "fired at wear 0": g["false_before_degrading"].sum().astype(int),
        }).reset_index()
        return s.sort_values("wear mean", na_position="last").reset_index(drop=True)

    lead_all = summarise(fires)
    lead_db = summarise(fires[fires["cycle"].str.startswith("DB")]) if n_db else None

    # ---- false alarms ---------------------------------------------------------
    healthy_synth = simulate([("normal", int(args.healthy_hours * 3600))], seed=4242)
    healthy_synth["machine"] = "synthetic"
    fa_synth = false_alarms(bundle, [healthy_synth], rules, args.sustain)
    fa_db = false_alarms(bundle, contiguous_segments(normal), rules, args.sustain)
    fa = fa_synth[["rule", "per_hour"]].rename(columns={"per_hour": f"per hour (synthetic {args.healthy_hours:g} h)"})
    fa[f"per hour (DB healthy {fa_db['hours'].iloc[0]:.1f} h)"] = fa_db["per_hour"].to_numpy()
    fa["events (synthetic + DB)"] = fa_synth["events"].to_numpy() + fa_db["events"].to_numpy()

    # ---- charts -----------------------------------------------------------------
    best3 = lead_all[lead_all["kind"].str.startswith("3σ")].head(1)
    focus = pd.concat([
        lead_all[lead_all["kind"] == "ai"], best3, lead_all[lead_all["kind"] == "plant limit"]
    ]).reset_index(drop=True)
    colors = {"ai": BLUE, "3σ raw": YELLOW, "3σ smoothed": YELLOW, "plant limit": ORANGE}
    fig, ax = plt.subplots(figsize=(8.4, 3.8))
    y = np.arange(len(focus))[::-1]
    ax.barh(y, focus["days before failure mean"], xerr=focus["days std"].fillna(0), color=[colors[k] for k in focus["kind"]],
            error_kw={"ecolor": INK2, "elinewidth": 1, "capsize": 3}, height=0.6)
    for yi, v, sd in zip(y, focus["days before failure mean"], focus["days std"].fillna(0)):
        if np.isfinite(v):
            ax.annotate(f"{v:.0f} d", (v + sd, yi), xytext=(8, 0), textcoords="offset points", va="center", fontsize=8, color=INK2)
    from matplotlib.patches import Patch

    ax.legend(handles=[Patch(color=BLUE, label="AI model"), Patch(color=YELLOW, label="best statistical 3σ rule"),
                       Patch(color=ORANGE, label="plant alarm limit")],
              frameon=False, fontsize=8, labelcolor=INK2, loc="lower right")
    ax.set_xlim(0, float(np.nanmax(focus["days before failure mean"] + focus["days std"].fillna(0))) * 1.15)
    ax.set_yticks(y, focus["rule"], fontsize=8)
    ax.set_xlabel("warning before failure at real speed (days, mean ± std)")
    ax.set_title(f"Lead time over {len(cyc)} cycles ({n_synth} synthetic + {n_db} pipeline)")
    fig.tight_layout()
    fig.savefig(args.out / "eval_lead_time.png")
    plt.close(fig)

    # ---- tracking ---------------------------------------------------------------
    rho_summary = pd.DataFrame([
        {"set": "synthetic", "rho IF health": rhos[rhos.cycle.str.startswith("synthetic")]["rho_IF"].mean(),
         "rho MD health (v2)": rhos[rhos.cycle.str.startswith("synthetic")]["rho_MD"].mean()},
        {"set": "pipeline (DB) test cycles", "rho IF health": rhos[rhos.cycle.str.startswith("DB")]["rho_IF"].mean(),
         "rho MD health (v2)": rhos[rhos.cycle.str.startswith("DB")]["rho_MD"].mean()},
    ])

    # ---- remaining useful life -----------------------------------------------------
    # Calibrate the conformal band on separate synthetic cycles (seeds 200+), then test on the evaluation cycles.
    calib = [(f"calib {s}", simulate([("normal", 300), ("degrading", 330), ("failed", 30)], seed=s), DEMO_SPEED_FACTOR)
             for s in range(200, 215)]
    cal_pts = rul_points(bundle, calib, rel_q=0.0)
    rel = ((cal_pts["true days"] - cal_pts["rul"]) / cal_pts["rul"]).abs().dropna()
    rel_q80 = float(np.percentile(rel, 80)) if len(rel) else REL_Q80
    rul_pts = rul_points(bundle, cyc, rel_q=rel_q80)
    rul_all = rul_summary(rul_pts)
    rul_db = rul_summary(rul_pts[rul_pts["cycle"].str.startswith("DB")]) if n_db else None
    rp = rul_pts.dropna(subset=["rul"])
    rul_overall = {
        "mae": float((rp["rul"] - rp["true days"]).abs().mean()),
        "mae_old": float((rul_pts["old"] - rul_pts["true days"]).abs().mean()),
        "bias": float((rp["rul"] - rp["true days"]).mean()),
        "cov": float(((rp["lo"] <= rp["true days"]) & (rp["true days"] <= rp["hi"])).mean()),
        "quad": float((rp["model"] == "quadratic").mean()),
    }

    ai4i = ai4i_table(args.data / "ai4i2020.csv")

    # ---- report -----------------------------------------------------------------
    mc = bundle.get("md_calib") or {}
    md = [
        "# Predict-Twin model v2: evaluation",
        "",
        f"*Generated {datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M UTC')} by `ml/evaluate.py` "
        f"from `{args.model.name}` (version {bundle.get('version')}, trained {bundle.get('trained_at', '?')[:19]}, "
        f"MD mapping: {mc.get('mode')}).*",
        "",
        f"A rule fires when its condition holds for {args.sustain} consecutive seconds. "
        "\"Days before failure\" converts wall-clock lead time with the run's speed factor "
        f"({DEMO_SPEED_FACTOR:.0f}, i.e. 6 months of wear in ~5 min) back to real time.",
        "",
        f"## 1. Lead time ({len(cyc)} cycles: {n_synth} synthetic, seeds 100-{99 + n_synth}, + {n_db} held-out pipeline cycles)",
        "",
        "![lead time](eval_lead_time.png)",
        "",
        md_table(lead_all),
        "",
        "`fired at wear 0` counts cycles where the rule fired during the healthy lead-in (a false alarm).",
    ]
    if lead_db is not None:
        md += ["", "### Held-out pipeline cycles only", "", md_table(lead_db)]
    md += [
        "",
        "## 2. False alarms on healthy data",
        "",
        md_table(fa, ".3f"),
        "",
        "## 3. Does health track wear? (Spearman ρ against 1 − wear, mean over cycles)",
        "",
        md_table(rho_summary, ".3f"),
        "",
        "Isolation Forest health saturates once the machine is clearly abnormal (around 20-25 % wear), "
        "so its rank correlation with wear is lower. The Mahalanobis index keeps growing with wear.",
    ]
    md += [
        "",
        "## 4. Remaining useful life (RUL)",
        "",
        "`predict_twin_ml/rul.py`: wear estimate 1 − health/100 since the last healthy point, linear or quadratic trend "
        "(lower AIC), extrapolated to health 0; 80 % band = wider of a block bootstrap and a split-conformal band "
        f"(±{rel_q80:.3f} × estimate, the 80th percentile of relative error on 15 separate calibration cycles; "
        f"code default {REL_Q80}). Each estimate uses only the last {SCORER_WINDOW} readings, like the live scorer.",
        "",
        md_table(rul_all, ".2f"),
        "",
        f"Over all points: RUL model MAE **{rul_overall['mae']:.1f} days** (old 2-minute slope estimate "
        f"{rul_overall['mae_old']:.1f} days), bias {rul_overall['bias']:+.1f} days (negative = predicts failure early, the safe "
        f"side), 80 % band covers the true RUL in **{rul_overall['cov']:.0%}** of points, quadratic trend chosen in "
        f"{rul_overall['quad']:.0%}.",
    ]
    if rul_db is not None:
        md += ["", "### Held-out pipeline cycles only", "", md_table(rul_db, ".2f")]
    if ai4i is not None:
        md += ["", "## 5. AI4I 2020 (public data, same split as `validate_ai4i.ipynb`)", "", md_table(ai4i, ".3f"),
               "", "No failure labels are used to fit IF or MD; both are trained on healthy rows only."]
    md += [
        "",
        "## Caveats",
        "",
        "* The isotonic MD mapping is calibrated with simulator ground-truth wear. A real plant would need "
        "labelled run-to-failure histories (or must use the `linear` mapping, which needs only healthy and failed data).",
        "* Every simulated sensor drifts monotonically with one wear variable, which flatters per-sensor rules; "
        "smoothed 3σ rules are competitive here for that reason.",
        "* Below roughly 10-15 % wear the drift is inside normal sensor noise; no rule can see it reliably.",
        "* RUL needs a trend: before ~30 % of life it is often unavailable or far off. At real speed the 5-minute scorer "
        "window holds no trend at all; a plant deployment must feed the RUL fit a longer, downsampled health history.",
        "",
    ]
    (args.out / "eval_v2.md").write_text("\n".join(md), encoding="utf-8")
    fires.to_csv(args.out / "eval_v2_fires.csv", index=False)
    print("\n".join(md[:3]))
    print(lead_all.to_string())
    print(fa.to_string())
    print(rho_summary.to_string())
    print(rul_all.to_string())
    print(rul_overall)
    print(f"wrote {args.out / 'eval_v2.md'}")


if __name__ == "__main__":
    main()
