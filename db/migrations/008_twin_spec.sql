-- 008: generated digital twins.
--   machines.twin = 'generated' means the twin is described by twin_spec (parts, the sensors behind each part,
--   an optional 3D model file and where each part sits on it) instead of a built-in model (pump, pi, pcb, laser).
--   The backend fills twin_spec automatically from the sensor list; users can replace the 3D model by uploading a
--   .glb or generating one with an online text/image-to-3D service (see backend/src/twin).
ALTER TABLE machines ADD COLUMN IF NOT EXISTS twin_spec JSONB;
