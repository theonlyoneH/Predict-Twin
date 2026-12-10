#!/usr/bin/env bash
# Install the Pi lab MQTT publisher as a service on a Raspberry Pi 4B (Raspberry Pi OS 64-bit, Bookworm).
# It sends this Pi's state to the laptop's broker every second, starts at boot and restarts if it stops.
#   scp -r pi-agent pi@raspberrypi.local:~/   &&   ssh pi@raspberrypi.local 'cd pi-agent && BROKER=192.168.1.10 ./install-mqtt.sh'
# Options: BROKER=<laptop-ip> (required)  MQTT_PORT=1883  INTERVAL=1000  MQTT_USER= MQTT_PASSWORD=
# Logs: journalctl -u predict-twin-mqtt -f      Remove: sudo systemctl disable --now predict-twin-mqtt
set -euo pipefail
BROKER="${BROKER:?set BROKER=<laptop-ip>, e.g. BROKER=192.168.1.10 ./install-mqtt.sh}"
MQTT_PORT="${MQTT_PORT:-1883}"
INTERVAL="${INTERVAL:-1000}"
DIR="$(cd "$(dirname "$0")" && pwd)"

if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 20 ]; then
  echo "Installing Node.js 20 ..."
  curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi
command -v stress-ng >/dev/null || sudo apt-get install -y stress-ng   # for baseline.sh

cd "$DIR"
npm install --omit=dev --no-audit --no-fund

sudo tee /etc/systemd/system/predict-twin-mqtt.service >/dev/null <<UNIT
[Unit]
Description=Predict-Twin Pi lab MQTT publisher
After=network-online.target
Wants=network-online.target

[Service]
User=$(whoami)
WorkingDirectory=$DIR
Environment=PI_MQTT_URL=mqtt://$BROKER:$MQTT_PORT PI_MQTT_INTERVAL=$INTERVAL
Environment=PI_MQTT_USER=${MQTT_USER:-} PI_MQTT_PASSWORD=${MQTT_PASSWORD:-}
ExecStart=$(command -v npx) tsx src/mqttPublish.ts
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
UNIT

sudo systemctl daemon-reload
sudo systemctl enable --now predict-twin-mqtt
sleep 4
systemctl --no-pager --lines=6 status predict-twin-mqtt || true
echo
echo "Publishing pi/$(hostname)/state to mqtt://$BROKER:$MQTT_PORT every $INTERVAL ms."
echo "On the laptop: open /pi-lab, broker mqtt://pi-lab-mqtt:1883, topic pi/+/state (Pi state), Connect."
