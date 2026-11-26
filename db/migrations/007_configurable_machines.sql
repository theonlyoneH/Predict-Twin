-- 007: configurable machines.
--   connections      one row per data source (OPC UA server, Modbus TCP device, ifm IoT Core master)
--   machines         + profile, connection, simulated flag, twin type, model status
--   machine_sensors  any set of sensors per machine, each with its address on the connection
--   readings         one row per machine per second, sensor values as JSONB
--   sensor_readings  becomes a view over readings with the pump columns (Phase 1/2 code keeps working)

CREATE TABLE IF NOT EXISTS connections (
  id          SERIAL PRIMARY KEY,
  name        TEXT NOT NULL UNIQUE,
  kind        TEXT NOT NULL CHECK (kind IN ('opcua', 'modbus', 'iotcore')),
  config      JSONB NOT NULL,          -- opcua: {endpoint} | modbus: {host, port, unitId, pollMs} | iotcore: {baseUrl, pollMs}
  enabled     BOOLEAN NOT NULL DEFAULT true,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE machines ADD COLUMN IF NOT EXISTS profile TEXT NOT NULL DEFAULT 'pump';
ALTER TABLE machines ADD COLUMN IF NOT EXISTS connection_id INT REFERENCES connections(id);
ALTER TABLE machines ADD COLUMN IF NOT EXISTS simulated BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE machines ADD COLUMN IF NOT EXISTS twin TEXT NOT NULL DEFAULT 'generic';
ALTER TABLE machines ADD COLUMN IF NOT EXISTS description TEXT;

CREATE TABLE IF NOT EXISTS machine_sensors (
  machine_id     INT NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
  key            TEXT NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{0,39}$'),
  label          TEXT NOT NULL,
  unit           TEXT NOT NULL DEFAULT '',
  digits         SMALLINT NOT NULL DEFAULT 1,
  kind           TEXT NOT NULL DEFAULT 'analog' CHECK (kind IN ('analog', 'flag')),
  address        JSONB NOT NULL,        -- where to read it on the machine's connection (see backend/src/devices)
  model_feature  BOOLEAN NOT NULL DEFAULT true,
  limit_op       TEXT CHECK (limit_op IN ('>', '<')),
  limit_value    REAL,
  limit_clear    REAL,
  twin_part      TEXT,
  sort           SMALLINT NOT NULL DEFAULT 0,
  PRIMARY KEY (machine_id, key)
);

CREATE TABLE IF NOT EXISTS readings (
  machine_id  INT NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
  ts          TIMESTAMPTZ NOT NULL,
  "values"    JSONB NOT NULL,
  quality     SMALLINT NOT NULL DEFAULT 0,
  sim_mode    TEXT,
  sim_wear    REAL,
  PRIMARY KEY (machine_id, ts)
);

-- Move existing pump readings over (duplicates of the same machine/second are dropped).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'sensor_readings' AND table_type = 'BASE TABLE') THEN
    INSERT INTO readings (machine_id, ts, "values", quality, sim_mode, sim_wear)
    SELECT machine_id, ts,
           jsonb_build_object('temperature', temperature, 'vibration', vibration, 'current', "current", 'rpm', rpm),
           quality, sim_mode, sim_wear
    FROM sensor_readings
    ON CONFLICT (machine_id, ts) DO NOTHING;
    DROP TABLE sensor_readings;
  END IF;
END $$;

CREATE OR REPLACE VIEW sensor_readings AS
SELECT machine_id, ts,
       ("values"->>'temperature')::real AS temperature,
       ("values"->>'vibration')::real   AS vibration,
       ("values"->>'current')::real     AS "current",
       ("values"->>'rpm')::real         AS rpm,
       quality, sim_mode, sim_wear
FROM readings;

-- Existing simulated pumps: one OPC UA connection to the simulator + the four pump sensors.
INSERT INTO connections (name, kind, config)
VALUES ('Simulator (OPC UA)', 'opcua', '{"endpoint": "opc.tcp://localhost:4840/UA/PredictTwin"}')
ON CONFLICT (name) DO NOTHING;

UPDATE machines SET
  connection_id = (SELECT id FROM connections WHERE name = 'Simulator (OPC UA)'),
  simulated = true, profile = 'pump', twin = 'pump'
WHERE connection_id IS NULL AND opc_prefix IS NOT NULL;

INSERT INTO machine_sensors (machine_id, key, label, unit, digits, address, limit_op, limit_value, limit_clear, twin_part, sort)
SELECT m.id, s.key, s.label, s.unit, s.digits,
       jsonb_build_object('nodeId', 'ns=1;s=' || m.opc_prefix || '.' || s.node),
       s.op, s.lim, s.clr, s.part, s.sort
FROM machines m
CROSS JOIN (VALUES
  ('temperature', 'Temperature', '°C',   1, 'Temperature', '>', 75::real,   73::real,   'motor',   1),
  ('vibration',   'Vibration',   'mm/s', 2, 'Vibration',   '>', 7.1::real,  6.8::real,  'bearing', 2),
  ('current',     'Current',     'A',    2, 'Current',     '>', 15::real,   14.7::real, 'motor',   3),
  ('rpm',         'Speed',       'rpm',  0, 'RPM',         '<', 1445::real, 1448::real, 'shaft',   4)
) AS s(key, label, unit, digits, node, op, lim, clr, part, sort)
WHERE m.profile = 'pump' AND m.opc_prefix IS NOT NULL
ON CONFLICT (machine_id, key) DO NOTHING;
