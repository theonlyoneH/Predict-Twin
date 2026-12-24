/** Motion helpers. CSS does the animating; these only keep an element mounted long enough to leave, and say when to stay still. */
import { useEffect, useRef, useState } from 'react';

const query = () => (typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null);

/** False with reduced motion, and without matchMedia (unit tests): things then leave at once. */
export const canAnimate = (): boolean => query()?.matches === false;

export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => query()?.matches ?? false);
  useEffect(() => {
    const mq = query();
    if (!mq) return;
    const on = () => setReduced(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return reduced;
}

/** Keeps the last non-null value for `ms` after it goes away, so its element can play an exit transition. */
export function usePresence<T>(value: T | null, ms: number): { shown: T | null; leaving: boolean } {
  const [shown, setShown] = useState<T | null>(value);
  if (value !== null && value !== shown) setShown(value);
  useEffect(() => {
    if (value !== null || shown === null) return;
    if (!canAnimate()) return setShown(null);
    const t = window.setTimeout(() => setShown(null), ms);
    return () => window.clearTimeout(t);
  }, [value, shown, ms]);
  return { shown: value ?? shown, leaving: value === null && shown !== null };
}

/** More removals than this at once is a new list (a filter change), not items leaving. */
const MAX_LEAVING = 3;

/**
 * List with its just-removed items still in place for `ms`, marked `leaving`.
 * `items` must keep its identity while nothing changes (useMemo), or this renders forever.
 */
export function useExitList<T>(items: T[], key: (x: T) => number, ms: number): { item: T; leaving: boolean }[] {
  const [prev, setPrev] = useState(items);
  const [gone, setGone] = useState<{ item: T; at: number }[]>([]);
  if (items !== prev) {
    setPrev(items);
    const ids = new Set(items.map(key));
    const removed = prev.map((item, at) => ({ item, at })).filter((x) => !ids.has(key(x.item)));
    if (removed.length && removed.length <= MAX_LEAVING && canAnimate()) setGone((g) => [...g, ...removed]);
  }
  useEffect(() => {
    if (!gone.length) return;
    const t = window.setTimeout(() => setGone([]), ms);
    return () => window.clearTimeout(t);
  }, [gone, ms]);

  const seen = new Set(items.map(key));
  const out = items.map((item) => ({ item, leaving: false }));
  for (const g of gone) {
    if (seen.has(key(g.item))) continue;
    seen.add(key(g.item));
    out.splice(Math.min(g.at, out.length), 0, { item: g.item, leaving: true });
  }
  return out;
}

const QUIET = new Set([null, 'unknown', 'learning']);

/** Class for one short cue when a machine turns warning or critical. Nothing on first load. */
export function useStateCue(state: string | null): string {
  const prev = useRef(state);
  const [cue, setCue] = useState('');
  useEffect(() => {
    const was = prev.current;
    prev.current = state;
    if (was === state || QUIET.has(was) || (state !== 'warning' && state !== 'critical')) return setCue('');
    setCue(`cue-${state}`);
    const t = window.setTimeout(() => setCue(''), 400);
    return () => window.clearTimeout(t);
  }, [state]);
  return cue;
}
