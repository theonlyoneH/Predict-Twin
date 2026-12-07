/**
 * Generated digital twins: the spec stored in machines.twin_spec, its validation, and the automatic generator
 * that turns a sensor list into twin parts.
 *
 * A twin is a list of parts. Each part names the sensors behind it (its colour comes from their deviation and
 * limits), has a kind (which procedural shape it gets when there is no 3D model) and, when a 3D model is attached,
 * an anchor point on that model and optionally the model's mesh names that belong to it (tinted with its state).
 */
import type { SensorConfig } from '../devices/types';
import { ValidationError } from '../devices/store';

export const PART_KINDS = ['thermal', 'rotating', 'electrical', 'fluid', 'controller', 'measurement', 'environment', 'generic'] as const;
export type PartKind = (typeof PART_KINDS)[number];

export interface TwinPartSpec {
  id: string;
  name: string;
  kind: PartKind;
  /** One line shown in the inspector. */
  what: string;
  sensors: string[];
  /** Position of the part's marker in model space (after the model is normalised to the stage). */
  anchor?: [number, number, number] | null;
  /** Mesh/node names in the 3D model that belong to this part (tinted with the part's state). */
  nodes?: string[];
}

export interface TwinModelRef {
  /** File name under the machine's twin directory. */
  file: string;
  /** How it was made: 'upload' or the generator id ('meshy'). */
  source: string;
  /** Original file name (uploads) or the prompt (generated). */
  label: string;
  bytes: number;
  createdAt: string;
  /** Small rendered preview (fleet cards), captured by the UI the first time the model is shown. */
  thumb?: string | null;
}

export interface TwinSpec {
  version: 1;
  /** 'auto': parts follow the sensor list automatically; 'custom': edited by a user (kept as is, new sensors appended). */
  parts_mode: 'auto' | 'custom';
  parts: TwinPartSpec[];
  model: TwinModelRef | null;
  updatedAt: string;
}

type SensorLike = Pick<SensorConfig, 'key' | 'label' | 'unit' | 'kind'> & { twinPart?: string | null };

// ---- automatic generator ----------------------------------------------------------------------

interface Rule {
  kind: PartKind;
  id: string;
  name: string;
  what: string;
  test: (s: SensorLike, text: string, unit: string) => boolean;
}

const RULES: Rule[] = [
  { kind: 'controller', id: 'controller', name: 'Controller & status', what: 'Device electronics and the status / fault flags it reports.', test: (s) => s.kind === 'flag' },
  { kind: 'rotating', id: 'bearing', name: 'Bearing & vibration', what: 'Rotating parts; bearing wear and imbalance show first as vibration.', test: (_s, t, u) => /vib|accel|imbalance|bearing/.test(t) || /^(mm\/s|g|m\/s²|m\/s2|µm|um)$/.test(u) },
  { kind: 'rotating', id: 'drive', name: 'Drive & shaft', what: 'Shaft speed and the drive that turns it.', test: (_s, t, u) => /speed|rpm|rotation|shaft|frequency/.test(t) || /^(rpm|1\/min|hz)$/.test(u) },
  { kind: 'thermal', id: 'thermal', name: 'Thermal', what: 'Temperatures of the machine; heat rises with load, friction and failing cooling.', test: (_s, t, u) => /temp|therm|heat|cool/.test(t) || /^(°c|°f|k|degc|c)$/.test(u) },
  { kind: 'fluid', id: 'fluid', name: 'Pressure & flow', what: 'Hydraulics or pneumatics: pressure and flow through the machine.', test: (_s, t, u) => /press|flow|level|tank/.test(t) || /^(bar|mbar|psi|pa|kpa|mpa|l\/min|m³\/h|m3\/h|l\/h|gpm)$/.test(u) },
  { kind: 'electrical', id: 'electrical', name: 'Electrical supply', what: 'Supply voltage, current and power drawn.', test: (_s, t, u) => /volt|current|amp|power|energy|supply|rail|ripple/.test(t) || /^(v|mv|kv|a|ma|w|kw|kwh|va|ω|ohm)$/.test(u) },
  { kind: 'environment', id: 'environment', name: 'Environment', what: 'Ambient conditions around the machine.', test: (_s, t, u) => /humid|ambient|dew|air/.test(t) || /^(%rh|rh)$/.test(u) },
  { kind: 'measurement', id: 'measurement', name: 'Measurement', what: 'Process measurements taken by the machine (distance, position, signal, counts).', test: (_s, t, u) => /dist|position|signal|count|weight|force|torque|noise/.test(t) || /^(mm|cm|m|µm|kg|n|nm|%)$/.test(u) },
];
const OTHER: Omit<Rule, 'test'> = { kind: 'generic', id: 'other', name: 'Other sensors', what: 'Sensors that do not belong to a recognised part.' };

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32) || 'part';
const title = (s: string) => s.replace(/[_-]+/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

/** Which automatic part a sensor goes to. */
export function classifySensor(s: SensorLike): Omit<Rule, 'test'> {
  const text = `${s.key} ${s.label}`.toLowerCase();
  const unit = (s.unit ?? '').trim().toLowerCase();
  const r = RULES.find((x) => x.test(s, text, unit));
  return r ?? OTHER;
}

/**
 * Parts for a sensor list. Sensors with a twinPart are grouped by it; the rest are classified by key, label and
 * unit. `previous` keeps names, anchors and mesh links of parts that still exist (regenerating does not undo
 * placements).
 */
export function autoParts(sensors: SensorLike[], previous: TwinPartSpec[] = []): TwinPartSpec[] {
  const parts = new Map<string, TwinPartSpec>();
  for (const s of sensors) {
    let p: Omit<Rule, 'test'>;
    if (s.twinPart) {
      const guess = classifySensor(s);
      p = { id: slug(s.twinPart), name: title(s.twinPart), kind: guess.kind, what: '' };
    } else p = classifySensor(s);
    const cur = parts.get(p.id);
    if (cur) cur.sensors.push(s.key);
    else parts.set(p.id, { id: p.id, name: p.name, kind: p.kind, what: p.what, sensors: [s.key] });
  }
  const order = [...RULES.map((r) => r.id), OTHER.id];
  const out = [...parts.values()].sort((a, b) => {
    const ia = order.indexOf(a.id);
    const ib = order.indexOf(b.id);
    return (ia < 0 ? -1 : ia) - (ib < 0 ? -1 : ib);
  });
  return out.map((p) => {
    const prev = previous.find((x) => x.id === p.id);
    return prev ? { ...p, name: prev.name || p.name, what: prev.what || p.what, anchor: prev.anchor ?? null, nodes: prev.nodes ?? [] } : { ...p, anchor: null, nodes: [] };
  });
}

/** A fresh spec for a machine with no twin yet. */
export function autoSpec(sensors: SensorLike[], previous: TwinSpec | null = null): TwinSpec {
  return {
    version: 1,
    parts_mode: 'auto',
    parts: autoParts(sensors, previous?.parts ?? []),
    model: previous?.model ?? null,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Bring a spec in line with the current sensor list: 'auto' specs are regenerated; 'custom' specs drop sensors
 * that no longer exist and get new sensors added to their automatic part (or a new one).
 */
export function reconcileSpec(spec: TwinSpec | null, sensors: SensorLike[]): TwinSpec {
  if (!spec || spec.parts_mode === 'auto') return autoSpec(sensors, spec);
  const keys = new Set(sensors.map((s) => s.key));
  const parts = spec.parts.map((p) => ({ ...p, sensors: p.sensors.filter((k) => keys.has(k)) }));
  const used = new Set(parts.flatMap((p) => p.sensors));
  for (const s of sensors) {
    if (used.has(s.key)) continue;
    const c = classifySensor(s);
    const p = parts.find((x) => x.id === c.id);
    if (p) p.sensors.push(s.key);
    else parts.push({ id: c.id, name: c.name, kind: c.kind, what: c.what, sensors: [s.key], anchor: null, nodes: [] });
  }
  return { ...spec, parts, updatedAt: new Date().toISOString() };
}

// ---- validation ----------------------------------------------------------------------------------

const ID_RE = /^[a-z][a-z0-9_]{0,31}$/;
const vec = (v: unknown): [number, number, number] | null => {
  if (v == null) return null;
  if (!Array.isArray(v) || v.length !== 3 || !v.every((x) => typeof x === 'number' && Number.isFinite(x) && Math.abs(x) < 1000))
    throw new ValidationError('anchor must be [x, y, z]');
  return [v[0], v[1], v[2]];
};

/** Validate parts sent by the editor; the model reference is never taken from the client. */
export function validateParts(raw: unknown, sensors: SensorLike[]): TwinPartSpec[] {
  if (!Array.isArray(raw)) throw new ValidationError('parts must be a list');
  if (raw.length === 0) throw new ValidationError('a twin needs at least one part');
  if (raw.length > 40) throw new ValidationError('at most 40 parts');
  const keys = new Set(sensors.map((s) => s.key));
  const ids = new Set<string>();
  return raw.map((x, i) => {
    const p = (x ?? {}) as Record<string, unknown>;
    const id = String(p.id ?? '');
    if (!ID_RE.test(id)) throw new ValidationError(`part ${i + 1}: id must be lower-case letters, digits or _`);
    if (ids.has(id)) throw new ValidationError(`part id ${id} is used twice`);
    ids.add(id);
    const name = String(p.name ?? '').trim();
    if (!name || name.length > 60) throw new ValidationError(`part ${id}: name is required (max 60 characters)`);
    const kind = PART_KINDS.includes(p.kind as PartKind) ? (p.kind as PartKind) : 'generic';
    const ss = Array.isArray(p.sensors) ? p.sensors.map(String) : [];
    const bad = ss.find((k) => !keys.has(k));
    if (bad) throw new ValidationError(`part ${id}: unknown sensor ${bad}`);
    const nodes = Array.isArray(p.nodes) ? p.nodes.map((n) => String(n).slice(0, 120)).slice(0, 50) : [];
    return { id, name, kind, what: String(p.what ?? '').slice(0, 300), sensors: [...new Set(ss)], anchor: vec(p.anchor), nodes };
  });
}

/** Is this buffer a binary glTF (GLB) file? */
export function isGlb(buf: Buffer): boolean {
  return buf.length >= 20 && buf.toString('ascii', 0, 4) === 'glTF' && buf.readUInt32LE(4) === 2;
}
