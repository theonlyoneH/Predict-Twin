#!/usr/bin/env bash
# Install the Predict-Twin agent on a Raspberry Pi 4B (Raspberry Pi OS 64-bit, Bookworm).
#   scp -r pi-agent pi@raspberrypi.local:~/   &&   ssh pi@raspberrypi.local 'cd pi-agent && ./install.sh'
# Options: MACHINE=PI1 PORT=4840 ./install.sh
set -euo pipefail
MACHINE="${MACHINE:-PI1}"
PORT="${PORT:-4840}"
DIR="$(cd "$(dirname "$0")" && pwd)"

if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 20 ]; then
  echo "Installing Node.js 20 ..."
  curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi
command -v stress-ng >/dev/null || sudo apt-get install -y stress-ng

cd "$DIR"
npm install --omit=dev --no-audit --no-fund

sudo tee /etc/systemd/system/predict-twin-agent.service >/dev/null <<UNIT
[Unit]
Description=Predict-Twin Raspberry Pi agent (OPC UA)
After=network-online.target
Wants=network-online.target

[Service]
User=$(whoami)
WorkingDirectory=$DIR
Environment=MACHINE=$MACHINE PORT=$PORT
ExecStart=$(command -v npx) tsx src/agent.ts
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
UNIT

sudo systemctl daemon-reload
sudo systemctl enable --now predict-twin-agent
sleep 3
systemctl --no-pager --lines=5 status predict-twin-agent || true

IP="$(hostname -I | awk '{print $1}')"
echo
echo "Agent running. In Predict-Twin: Machines -> Add machine -> Raspberry Pi 4B,"
echo "endpoint opc.tcp://$IP:$PORT/UA/PredictTwin, node prefix $MACHINE."
command -v ufw >/dev/null && sudo ufw status | grep -q active && echo "ufw is active: run 'sudo ufw allow $PORT/tcp'"
