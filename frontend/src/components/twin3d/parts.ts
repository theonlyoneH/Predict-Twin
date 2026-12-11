import type { HealthResult, TwinSpec } from '../../types';
import { healthBand } from '../../types';

export type Level = 'good' | 'warning' | 'critical' | 'none';
export type TwinKind = 'pi' | 'pump' | 'pcb' | 'laser' | 'level' | 'generated' | 'generic';

export const LEVEL_VAR: Record<Level, string> = {
  good: 'var(--good)',
  warning: 'var(--warning)',
  critical: 'var(--critical)',
  none: 'var(--muted)',
};
export const LEVEL_TEXT: Record<Level, string> = { good: 'normal', warning: 'deviating', critical: 'abnormal', none: 'no data' };

/** Twin type for a profile id (the fleet list knows the profile, not the twin). */
export const PROFILE_TWIN: Record<string, TwinKind> = {
  pump: 'pump',
  'raspberry-pi-4b': 'pi',
  'pcb-sensor': 'pcb',
  'laser-distance': 'laser',
  'ultrasonic-level': 'level',
};
export const HAS_3D = (t: string | null | undefined): t is Exclude<TwinKind, 'generic'> =>
  t === 'pi' || t === 'pump' || t === 'pcb' || t === 'laser' || t === 'level' || t === 'generated';

/** Twin to show for a machine: a generated twin needs its spec, otherwise fall back to sensor tiles. */
export function twinKind(twin: string | null | undefined, spec: TwinSpec | null | undefined): TwinKind {
  if (twin === 'generated') return spec?.parts.length ? 'generated' : 'generic';
  return HAS_3D(twin) ? twin : 'generic';
}

/** σ < 2 normal, 2-4 deviating, >= 4 abnormal. */
export function sigmaLevel(s: number | null | undefined): Level {
  if (s == null || !Number.isFinite(s)) return 'none';
  return s < 2 ? 'good' : s < 4 ? 'warning' : 'critical';
}

/** Is a sensor beyond its plant limit (flags: set)? */
export function limitLevel(s: { limitOp?: '>' | '<' | null; limitValue?: number | null } | undefined, v: number | null | undefined): Level {
  if (!s || v == null) return 'none';
  if (!s.limitOp || s.limitValue == null) return 'good';
  const over = s.limitOp === '>' ? v > s.limitValue : v < s.limitValue;
  return over ? 'critical' : 'good';
}

/** Raspberry Pi SoC temperature bands: amber from 70 °C, red from 78 °C (the firmware caps the clock at 80 °C). */
export const PI_TEMP_WARN = 70;
export const PI_TEMP_HOT = 78;
export function piTempLevel(t: number | null | undefined): Level {
  if (t == null) return 'none';
  return t >= PI_TEMP_HOT ? 'critical' : t >= PI_TEMP_WARN ? 'warning' : 'good';
}

export const worst = (...ls: Level[]): Level =>
  ls.includes('critical') ? 'critical' : ls.includes('warning') ? 'warning' : ls.includes('good') ? 'good' : 'none';

export type SensorLike = { key: string; label: string; unit: string; digits?: number; limitOp?: '>' | '<' | null; limitValue?: number | null };

/** Readable label for a model feature (sensor key, or the Pi's derived residual). */
export function featureLabel(key: string, sensors: SensorLike[]): string {
  if (key === 'temp_excess') return 'Temperature above expected';
  return sensors.find((s) => s.key === key)?.label ?? key;
}

export interface PartRow {
  key: string;
  label: string;
  value: string;
  sigma?: number | null;
  share?: number | null;
}
export interface Part {
  id: string;
  name: string;
  /** What this part is, in one line (inspector). */
  what: string;
  level: Level;
  rows: PartRow[];
}

interface Input {
  twin: string;
  sensors: SensorLike[];
  values: Record<string, number | null>;
  health: HealthResult | null;
  scored: boolean;
  spec?: TwinSpec | null;
}

/** The parts of a twin with their state (σ deviation from the model, plant limits, device flags). */
export function buildParts({ twin, sensors, values, health, scored, spec }: Input): Part[] {
  const dev = health?.deviationSigma ?? null;
  const contrib = health?.contributions ?? null;
  const S = (k: string) => sensors.find((s) => s.key === k);
  const v = (k: string) => values[k] ?? null;
  const row = (key: string): PartRow => {
    const s = S(key);
    const x = values[key];
    return {
      key,
      label: featureLabel(key, sensors),
      value: x == null ? '—' : `${x.toFixed(s?.digits ?? 1)}${s?.unit ? ` ${s.unit}` : ''}`,
      sigma: dev?.[key] ?? null,
      share: contrib?.[key] ?? null,
    };
  };
  const rows = (...keys: string[]) => keys.filter((k) => S(k) || k === 'temp_excess').map(row);
  const sig = (...keys: string[]) => (scored ? sigmaLevel(Math.max(...keys.map((k) => dev?.[k] ?? -Infinity))) : 'none');
  const lim = (...keys: string[]) => worst(...keys.map((k) => limitLevel(S(k), v(k))));

  switch (twin) {
    case 'pump':
      return [
        { id: 'motor', name: 'Stator windings', what: 'Copper windings inside the motor frame; heat and current rise with load and friction.', level: worst(sig('temperature', 'current'), lim('temperature', 'current')), rows: rows('temperature', 'current') },
        { id: 'bearing', name: 'Drive-end bearing', what: 'Ball bearing in the front end shield; wear shows first as vibration.', level: worst(sig('vibration'), lim('vibration')), rows: rows('vibration') },
        { id: 'shaft', name: 'Shaft & coupling', what: 'Output shaft and flexible coupling to the driven load.', level: worst(sig('rpm'), lim('rpm')), rows: rows('rpm') },
        {
          id: 'frame',
          name: 'Motor (overall)',
          what: 'Frame, cooling fan and terminal box. Colour shows the overall health score.',
          level: scored ? (healthBand(health!.healthPct) ?? 'none') : 'none',
          rows: [{ key: 'health', label: 'Health', value: health?.healthPct != null ? `${health.healthPct.toFixed(1)} %` : '—' }],
        },
      ];
    case 'pi': {
      const hasResidual = !!dev && 'temp_excess' in dev;
      const res = hasResidual ? ['temp_excess'] : [];
      const heat = piTempLevel(v('cpu_temp'));
      return [
        { id: 'soc', name: 'SoC (CPU)', what: `Broadcom BCM2711, 4× Cortex-A72. Turns amber at ${PI_TEMP_WARN} °C and red at ${PI_TEMP_HOT} °C; the clock drops when it throttles.`, level: worst(heat, sig('temp_excess', 'cpu_temp', 'cpu_freq'), lim('throttled', 'cpu_temp')), rows: rows('cpu_temp', 'cpu_load', 'cpu_freq', ...res, 'throttled') },
        { id: 'cooling', name: 'Heatsink & fan', what: 'Too hot for the current load means the cooling is failing (fan, dust, airflow).', level: worst(heat, sig('temp_excess', 'cpu_temp'), lim('soft_temp_limit')), rows: rows('cpu_temp', ...res, 'soft_temp_limit') },
        { id: 'power', name: 'Power input (USB-C)', what: '5 V USB-C input and PMIC. A weak supply sets the under-voltage flag.', level: lim('undervoltage'), rows: rows('undervoltage', 'core_volts') },
        { id: 'ram', name: 'LPDDR4 RAM', what: 'Memory in use by the OS and applications.', level: lim('mem_used'), rows: rows('mem_used') },
        { id: 'sd', name: 'microSD card', what: 'Boot and data storage.', level: lim('disk_used'), rows: rows('disk_used') },
      ];
    }
    case 'pcb':
      return [
        { id: 'regulator', name: '3.3 V regulator', what: 'LDO and its capacitors. A failing regulator heats up, sags and gets noisy.', level: worst(sig('board_temp', 'rail_v', 'ripple_mv'), lim('board_temp', 'rail_v', 'ripple_mv')), rows: rows('rail_v', 'ripple_mv', 'board_temp') },
        { id: 'mcu', name: 'Microcontroller', what: 'Reads the sensor and reports over the network; draws the board current.', level: worst(sig('current_ma'), lim('current_ma')), rows: rows('current_ma') },
        { id: 'sensor', name: 'Attached sensor (I2C)', what: 'Temperature/humidity breakout on a 4-wire cable. A loose connector causes bus errors and noisy readings.', level: worst(sig('i2c_errors'), lim('i2c_errors')), rows: rows('sensor_temp', 'humidity', 'i2c_errors') },
      ];
    case 'laser':
      return [
        { id: 'optics', name: 'Lens & receiver', what: 'Front window with the receiving lens. A dirty lens weakens the return and makes the distance noisy.', level: worst(sig('signal_pct', 'noise_mm'), lim('signal_pct', 'noise_mm')), rows: rows('distance_mm', 'signal_pct', 'noise_mm') },
        { id: 'laser', name: 'Laser diode', what: 'Pulsed laser emitter. An ageing diode puts out less light and runs hotter.', level: worst(sig('laser_temp', 'laser_power'), lim('laser_temp', 'laser_power')), rows: rows('laser_power', 'laser_temp') },
        { id: 'electronics', name: 'Housing & electronics', what: 'Signal processing, status LEDs and the M12 connector (24 V supply).', level: lim('supply_v'), rows: rows('supply_v') },
      ];
    case 'level':
      return [
        { id: 'face', name: 'Transducer face', what: 'Sends the ultrasonic pulse and hears its echo. Condensation or foam on the face weakens the echo and makes the distance noisy.', level: worst(sig('echo_pct', 'noise_mm'), lim('echo_pct', 'noise_mm')), rows: rows('echo_pct', 'noise_mm') },
        { id: 'transducer', name: 'Piezo transducer', what: 'Piezo element behind the face. An ageing element keeps ringing longer after each pulse and its echo gets weaker.', level: worst(sig('ringdown_ms'), lim('ringdown_ms')), rows: rows('ringdown_ms', 'transducer_temp') },
        { id: 'tank', name: 'Tank & liquid', what: 'The measured process: a 2 m tank that fills and drains. Turns red above the high-level limit (overflow risk).', level: lim('level_pct'), rows: rows('level_pct', 'distance_mm') },
        { id: 'electronics', name: 'Housing & electronics', what: 'Signal processing, display and the M12 connector (24 V supply).', level: lim('supply_v'), rows: rows('supply_v') },
      ];
    case 'generated':
      if (spec?.parts.length)
        return spec.parts.map((p) => ({
          id: p.id,
          name: p.name,
          what: p.what,
          level: p.sensors.length ? worst(sig(...p.sensors), lim(...p.sensors)) : 'none',
          rows: rows(...p.sensors),
        }));
      return sensors.map((s) => ({ id: s.key, name: s.label, what: '', level: worst(sig(s.key), lim(s.key)), rows: [row(s.key)] }));
    default:
      return sensors.map((s) => ({
        id: s.key,
        name: s.label,
        what: '',
        level: worst(sig(s.key), lim(s.key)),
        rows: [row(s.key)],
      }));
  }
}
