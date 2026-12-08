/**
 * Minimal fetch stub for component tests: routes are matched on "METHOD /path" (query string ignored) and answer
 * with JSON. Every call is recorded so a test can check what the UI sent.
 */
import { vi } from 'vitest';

export type Handler = (req: { url: string; method: string; body: unknown }) => { status?: number; body?: unknown } | unknown;

export interface FetchCall {
  method: string;
  path: string;
  url: string;
  body: unknown;
}

export function mockFetch(routes: Record<string, Handler | unknown>) {
  const calls: FetchCall[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? 'GET').toUpperCase();
    const path = url.replace(/^https?:\/\/[^/]+/, '').split('?')[0];
    let body: unknown = init?.body;
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body);
      } catch {
        /* keep the raw string */
      }
    }
    calls.push({ method, path, url, body });
    const key = `${method} ${path}`;
    if (!(key in routes)) return json({ error: `no mock for ${key}` }, 404);
    const route = routes[key];
    const out = typeof route === 'function' ? (route as Handler)({ url, method, body }) : route;
    if (out && typeof out === 'object' && 'status' in out && typeof (out as { status: unknown }).status === 'number') {
      const o = out as { status: number; body?: unknown };
      return json(o.body ?? {}, o.status);
    }
    return json(out, 200);
  });
  vi.stubGlobal('fetch', fn);
  return { fn, calls };
}

function json(body: unknown, status: number): Response {
  if (status === 204) return new Response(null, { status }); // "No Content" may not carry a body
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

/** Status wrapper for a route answer: `reply(401, { error: 'bad' })`. */
export const reply = (status: number, body: unknown = {}) => ({ status, body });
