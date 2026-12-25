/** One look for every chart: same axes, grid, limit lines and tooltip. */
const tick = { fill: 'var(--muted)', fontSize: 11 };

export const GRID = { stroke: 'var(--grid)', vertical: false } as const;
export const X_AXIS = { stroke: 'var(--axis)', tick, tickLine: false } as const;
export const Y_AXIS = { stroke: 'var(--axis)', tick, tickLine: false, axisLine: false } as const;
export const TOOLTIP = {
  isAnimationActive: false,
  cursor: { stroke: 'var(--offline)', strokeWidth: 1 },
  contentStyle: {
    background: 'var(--surface)',
    border: '1px solid var(--border-strong)',
    borderRadius: 6,
    padding: '6px 10px',
    color: 'var(--text)',
    fontSize: 12,
    fontVariantNumeric: 'tabular-nums',
  },
  labelStyle: { color: 'var(--muted)' },
  itemStyle: { color: 'var(--text)', padding: 0 },
} as const;
export const ACTIVE_DOT = { r: 4, stroke: 'var(--surface)', strokeWidth: 2 } as const;
/** The 80 % and 40 % health limits. */
export const BAND_LINE = { stroke: 'var(--axis)', strokeDasharray: '4 4' } as const;
