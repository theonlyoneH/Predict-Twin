/**
 * Authentication and roles.
 *
 * Users come from the environment (AUTH_ADMIN_PASSWORD, AUTH_OPERATOR_PASSWORD, AUTH_VIEWER_PASSWORD). Auth is on as
 * soon as an admin password is set; without one the API stays open (development) and a warning is logged.
 *
 * A session is a signed token  base64url(payload).base64url(HMAC-SHA256(payload))  with payload {u, r, exp}. The
 * browser gets it as an HttpOnly, SameSite=Strict cookie, so fetch, the WebSocket upgrade and 3D-model downloads
 * all carry it without extra code; scripts send it as  Authorization: Bearer <token>  (POST /api/auth/login returns it).
 *
 * Roles:  viewer   read everything
 *         operator viewer + control machines (mode, speed, reset, fault switches) + acknowledge / resolve alerts
 *         admin    everything (add / edit / delete machines and connections, train models, twins)
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import express, { type NextFunction, type Request, type Response, type Router } from 'express';

export type Role = 'viewer' | 'operator' | 'admin';
export interface User {
  name: string;
  role: Role;
}
export interface AuthOptions {
  users: { name: string; password: string; role: Role }[];
  secret: string;
  sessionHours: number;
  /** Set the Secure flag on the cookie (serve over HTTPS). */
  secureCookie: boolean;
}

export const COOKIE = 'pt_session';
const RANK: Record<Role, number> = { viewer: 0, operator: 1, admin: 2 };

const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url');

export function authOptionsFromEnv(env: NodeJS.ProcessEnv = process.env): AuthOptions {
  const users: AuthOptions['users'] = [];
  const add = (role: Role, nameVar: string, def: string, pwVar: string) => {
    const password = env[pwVar];
    if (password) users.push({ name: env[nameVar] || def, password, role });
  };
  add('admin', 'AUTH_ADMIN_USER', 'admin', 'AUTH_ADMIN_PASSWORD');
  add('operator', 'AUTH_OPERATOR_USER', 'operator', 'AUTH_OPERATOR_PASSWORD');
  add('viewer', 'AUTH_VIEWER_USER', 'viewer', 'AUTH_VIEWER_PASSWORD');
  return {
    // without an admin there is nobody to configure the plant, so auth stays off
    users: users.some((u) => u.role === 'admin') ? users : [],
    secret: env.AUTH_SECRET || randomBytes(32).toString('hex'),
    sessionHours: Number(env.AUTH_SESSION_HOURS) > 0 ? Number(env.AUTH_SESSION_HOURS) : 12,
    secureCookie: /^(1|true|yes|on)$/i.test(env.AUTH_SECURE_COOKIE ?? ''),
  };
}

/** Which role a request needs. Everything not listed below is admin-only when it changes something. */
export function requiredRole(method: string, path: string): Role {
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return 'viewer';
  if (/^\/alerts\/(\d+\/(ack|resolve)|bulk)/.test(path)) return 'operator';
  if (/^\/machines\/\d+\/(mode|speed|reset|knob)$/.test(path)) return 'operator';
  return 'admin';
}

function safeEqual(a: string, b: string): boolean {
  const ha = createHmac('sha256', 'cmp').update(a).digest();
  const hb = createHmac('sha256', 'cmp').update(b).digest();
  return timingSafeEqual(ha, hb);
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export class Auth {
  private failures = new Map<string, { count: number; until: number }>();

  constructor(readonly opts: AuthOptions) {}

  get enabled(): boolean {
    return this.opts.users.length > 0;
  }

  sign(user: User, now = Date.now()): string {
    const payload = b64(JSON.stringify({ u: user.name, r: user.role, exp: now + this.opts.sessionHours * 3600_000 }));
    return `${payload}.${b64(createHmac('sha256', this.opts.secret).update(payload).digest())}`;
  }

  verify(token: string | undefined | null, now = Date.now()): User | null {
    if (!token) return null;
    const [payload, sig] = token.split('.');
    if (!payload || !sig) return null;
    const expected = b64(createHmac('sha256', this.opts.secret).update(payload).digest());
    if (!safeEqual(sig, expected)) return null;
    try {
      const p = JSON.parse(Buffer.from(payload, 'base64url').toString()) as { u: string; r: Role; exp: number };
      if (typeof p.exp !== 'number' || p.exp < now || !(p.r in RANK)) return null;
      // a user removed from the environment loses access at the next restart
      if (!this.opts.users.some((u) => u.name === p.u && u.role === p.r)) return null;
      return { name: p.u, role: p.r };
    } catch {
      return null;
    }
  }

  login(name: string, password: string): User | null {
    const u = this.opts.users.find((x) => x.name === name);
    // compare even for unknown users so timing does not reveal valid names
    const ok = safeEqual(password, u?.password ?? randomBytes(16).toString('hex')) && !!u;
    return ok && u ? { name: u.name, role: u.role } : null;
  }

  /** User of an HTTP request or WebSocket upgrade: Bearer header first, then the session cookie. */
  userOf(req: IncomingMessage): User | null {
    if (!this.enabled) return { name: 'anonymous', role: 'admin' };
    const h = req.headers.authorization;
    if (h?.startsWith('Bearer ')) return this.verify(h.slice(7).trim());
    return this.verify(parseCookies(req.headers.cookie)[COOKIE]);
  }

  private cookie(value: string, maxAgeS: number): string {
    return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeS}${this.opts.secureCookie ? '; Secure' : ''}`;
  }

  /** Brute-force guard: after 5 failed logins an address waits 30 s, doubling up to 15 min. */
  private blocked(ip: string, now = Date.now()): number {
    const f = this.failures.get(ip);
    return f && f.until > now ? Math.ceil((f.until - now) / 1000) : 0;
  }
  private fail(ip: string, now = Date.now()): void {
    const f = this.failures.get(ip) ?? { count: 0, until: 0 };
    f.count++;
    if (f.count >= 5) f.until = now + Math.min(15 * 60_000, 30_000 * 2 ** (f.count - 5));
    this.failures.set(ip, f);
  }

  /** /api/auth/login, /logout, /me — mounted before the guard. */
  router(): Router {
    const r = express.Router();
    r.get('/me', (req, res) => {
      const user = this.userOf(req);
      res.json({ enabled: this.enabled, user });
    });
    r.post('/login', (req, res) => {
      if (!this.enabled) return res.json({ enabled: false, user: { name: 'anonymous', role: 'admin' } });
      const ip = req.ip ?? 'unknown';
      const wait = this.blocked(ip);
      if (wait) return res.status(429).json({ error: `too many failed logins, try again in ${wait} s` });
      const { username, password } = (req.body ?? {}) as { username?: unknown; password?: unknown };
      const user = typeof username === 'string' && typeof password === 'string' ? this.login(username, password) : null;
      if (!user) {
        this.fail(ip);
        return res.status(401).json({ error: 'wrong user name or password' });
      }
      this.failures.delete(ip);
      const token = this.sign(user);
      res.setHeader('Set-Cookie', this.cookie(token, this.opts.sessionHours * 3600));
      res.json({ enabled: true, user, token });
    });
    r.post('/logout', (_req, res) => {
      res.setHeader('Set-Cookie', this.cookie('', 0));
      res.json({ ok: true });
    });
    return r;
  }

  /** Guard for everything under /api except /api/auth. */
  guard() {
    return (req: Request, res: Response, next: NextFunction) => {
      const user = this.userOf(req);
      if (!user) return res.status(401).json({ error: 'log in first' });
      const need = requiredRole(req.method, req.path);
      if (RANK[user.role] < RANK[need]) return res.status(403).json({ error: `${user.role} may not do this (needs ${need})` });
      res.locals.user = user;
      next();
    };
  }
}
