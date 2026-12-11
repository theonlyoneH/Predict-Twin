# Predict-Twin Raspberry Pi agent

Turns a Raspberry Pi 4B into a real machine for Predict-Twin: a small OPC UA server that publishes the Pi's own health
every second. The backend reads it like any other machine, and the model learns how hot this Pi should run **for its
load**: a Pi that is hot because it is busy is fine; a Pi that is too hot *for the load it has* has a cooling fault
(fan stopped, dust, blocked airflow).

| Node (`ns=1;s=PI1.…`) | Source on the Pi | Unit |
|---|---|---|
| `CpuTemp` | `/sys/class/thermal/thermal_zone0/temp` | °C |
| `CpuLoad` | `/proc/stat` deltas (all cores) | % |
| `LoadAvg1`, `LoadAvg5` | 1- and 5-minute load average | – |
| `CpuFreq` | `scaling_cur_freq` | MHz |
| `CoreVolts` | `vcgencmd measure_volts core` | V |
| `MemUsed`, `DiskUsed` | `/proc/meminfo`, `statfs /` | % |
| `Uptime` | `os.uptime()` | s |
| `UnderVoltage`, `FreqCapped`, `Throttled`, `SoftTempLimit` | `vcgencmd get_throttled` bits 0-3 | flag |
| `Annotation` (writable) | label an experiment, e.g. "fan unplugged" | text |

The Pi 4B has no built-in input-voltage or fan-speed sensor (those are Pi 5 features), so they are not published.

## Install on the Pi

Raspberry Pi OS 64-bit (Bookworm), same network as the laptop, SSH enabled.

```bash
scp -r pi-agent pi@raspberrypi.local:~/
ssh pi@raspberrypi.local
cd pi-agent && chmod +x *.sh && ./install.sh          # Node 20, stress-ng, systemd service on port 4840
```

Then in Predict-Twin: **Machines → Add machine → Raspberry Pi 4B**, endpoint `opc.tcp://<pi-ip>:4840/UA/PredictTwin`,
node prefix `PI1`. The Pi appears on the fleet page in the *learning* state.

## Teach it what normal looks like

```bash
./baseline.sh            # ~1 h: 0/25/50/75/100 % CPU, 6 min each, twice (fan on, case closed)
```
Then open the Pi's **Settings** tab and click **Train model**.

## Demo faults (both are safe: the Pi protects itself by throttling)

1. `stress-ng --cpu 4 --timeout 20m &`, then **unplug the fan or cover the heatsink**. Health falls and the AI warning
   fires while the Pi is still below its own 80 °C soft limit; the `TH_SOFT_TEMP_LIMIT` / `TH_THROTTLED` alerts come later.
2. Power the Pi from a **weak phone charger**: `TH_UNDERVOLTAGE` (critical) fires within seconds.

## No Pi at hand?

```bash
npm install && npm run simulate     # simulated Pi on opc.tcp://localhost:4842/UA/PredictTwin
```
The simulated Pi cycles through 0-100 % load every 12 minutes. Its `PI1.Sim.FanOk`, `PI1.Sim.TargetLoad` and
`PI1.Sim.UnderVoltage` nodes are writable, and the dashboard's Simulation panel for the Pi sets them.

## Alternative: send the Pi's state over MQTT (Pi lab page)

Instead of (or next to) the OPC UA agent, the Pi can publish its state to an MQTT broker on the laptop; the
dashboard's **Pi lab** page (`/pi-lab`) shows it live and can train a model for this exact Pi.

```bash
# once, on the Pi (installs Node 20 if needed and the predict-twin-mqtt systemd service)
BROKER=<laptop-ip> MQTT_USER=<user> MQTT_PASSWORD=<password> ./install-mqtt.sh
journalctl -u predict-twin-mqtt -f              # logs
sudo systemctl disable --now predict-twin-mqtt  # remove

# or just run it once in a terminal
npm run mqtt -- --url mqtt://<laptop-ip>:1883 --user <user> --password <password> [--id <name>] [--interval 1000]
```

Topics: `pi/<hostname>/state` (JSON: cpu_temp, cpu_load, cpu_freq, load_1m, load_5m, core_volts, mem_used,
disk_used, uptime, throttle flags, network interfaces, USB devices, top processes) and plain numbers on
`pi/<hostname>/cpu_temp`, `cpu_load`, `cpu_freq`, `mem_used`. On the page use the topic `pi/+/state`.
Use a broker with a user and password; the Pi's IP can change with DHCP, the laptop's broker address is what matters.
