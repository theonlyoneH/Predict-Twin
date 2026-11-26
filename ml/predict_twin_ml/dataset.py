"""Split a raw reading log into a healthy training set and degradation cycles.

Uses the simulator ground truth (sim_wear / sim_mode), which a real machine
would not have; on real data the equivalent is maintenance-log labels.
"""
from __future__ import annotations

import pandas as pd

LEAD_IN_S = 300  # healthy seconds kept in front of each cycle (and kept out of training)
WEAR_EPS = 1e-9


def split_cycles(df: pd.DataFrame, lead_in_s: int = LEAD_IN_S) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Return (normal, cycles).

    normal: rows with zero wear in 'normal' mode, minus each cycle's lead-in.
    cycles: each run of worn rows (from wear > 0 until a reset brings it back to 0),
            preceded by `lead_in_s` seconds of healthy data, tagged with a
            1-based `cycle` id and `t_s` (seconds since cycle start).
    """
    df = df.sort_values("ts").reset_index(drop=True)
    worn = (df["sim_wear"].fillna(0) > WEAR_EPS) | df["sim_mode"].isin(["degrading", "failed"])
    run_id = (worn != worn.shift(fill_value=False)).cumsum()

    cycles, in_lead = [], pd.Series(False, index=df.index)
    cycle_no = 0
    for _, idx in df[worn].groupby(run_id[worn]).groups.items():
        start_ts = df.loc[idx[0], "ts"]
        lead = df.index[(df["ts"] >= start_ts - pd.Timedelta(seconds=lead_in_s)) & (df["ts"] < start_ts) & ~worn]
        in_lead.loc[lead] = True
        cycle_no += 1
        c = df.loc[lead.append(pd.Index(idx))].copy()
        c["cycle"] = cycle_no
        c["t_s"] = (c["ts"] - start_ts).dt.total_seconds()
        cycles.append(c)

    normal = df[~worn & ~in_lead & (df["sim_mode"].fillna("normal") == "normal")].copy()
    cycles_df = pd.concat(cycles, ignore_index=True) if cycles else df.iloc[0:0].assign(cycle=[], t_s=[])
    return normal.reset_index(drop=True), cycles_df
