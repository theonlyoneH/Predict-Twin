import type { NextFunction, Request, Response } from 'express';

const DEFAULT_WINDOW_MS = 10 * 60 * 1000;
export const MAX_LIMIT = 50_000;

export function parseDate(v: unknown): Date | null {
  if (typeof v !== 'string' || v === '') return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Parse ?from&to (ISO) with a default window ending now. Throws HttpError(400) on bad input. */
export function parseRange(q: Record<string, unknown>, defaultWindowMs = DEFAULT_WINDOW_MS): { from: Date; to: Date } {
  if (q.from != null && q.from !== '' && !parseDate(q.from)) throw new HttpError(400, '`from` is not a valid ISO timestamp');
  if (q.to != null && q.to !== '' && !parseDate(q.to)) throw new HttpError(400, '`to` is not a valid ISO timestamp');
  const to = parseDate(q.to) ?? new Date();
  const from = parseDate(q.from) ?? new Date(to.getTime() - defaultWindowMs);
  if (from > to) throw new HttpError(400, '`from` must be before `to`');
  return { from, to };
}

export function parseLimit(v: unknown, d = 5000): number {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? Math.min(n, MAX_LIMIT) : d;
}

type Handler = (req: Request, res: Response) => Promise<unknown>;
export const wrap = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => fn(req, res).catch(next);
