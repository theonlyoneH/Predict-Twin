#!/usr/bin/env bash
# Healthy baseline for the load-aware model: run the CPU at 0/25/50/75/100 % load
# so the model learns how hot this Pi normally runs at each load.
# Run the Pi exactly as it will be used (with or without a fan, same case): that becomes "normal". ~1 h with the defaults.
#   ./baseline.sh            # 6 min per level, 2 rounds
#   MINUTES=3 ROUNDS=1 ./baseline.sh
set -euo pipefail
MINUTES="${MINUTES:-6}"
ROUNDS="${ROUNDS:-2}"
command -v stress-ng >/dev/null || { echo "install stress-ng first: sudo apt-get install -y stress-ng"; exit 1; }

for r in $(seq 1 "$ROUNDS"); do
  for load in 0 25 50 75 100; do
    echo "$(date +%T) round $r: ${load}% CPU for ${MINUTES} min"
    if [ "$load" -eq 0 ]; then
      sleep $((MINUTES * 60))
    else
      stress-ng --cpu 4 --cpu-load "$load" --timeout "${MINUTES}m" --quiet
    fi
  done
done
echo "$(date +%T) baseline done. In Predict-Twin open the Pi's Settings tab and click 'Train model'."
