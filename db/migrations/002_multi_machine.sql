-- 002: machine registry for multiple machines on one OPC UA server.
ALTER TABLE machines ADD COLUMN IF NOT EXISTS opc_prefix TEXT;
ALTER TABLE machines ADD COLUMN IF NOT EXISTS enabled BOOLEAN NOT NULL DEFAULT true;
UPDATE machines SET opc_prefix = name WHERE opc_prefix IS NULL;
INSERT INTO machines (name, location, opc_prefix) VALUES
  ('M2', 'Line A – Pump 2', 'M2'),
  ('M3', 'Line B – Pump 3', 'M3')
ON CONFLICT (name) DO NOTHING;
