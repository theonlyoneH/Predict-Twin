/**
 * Authentication and roles.
 *
 * Users live in the users table (migration 011, see users.ts). Users defined in the environment (AUTH_ADMIN_PASSWORD,
 * AUTH_OPERATOR_PASSWORD, AUTH_VIEWER_PASSWORD) are copied into it at every start and stay managed in .env; an admin
 * adds further users in the app (/api/users). Auth is on as soon as there is an admin (in .env or in the table);
 * without one the API stays open (development) and a warning is logged.
 *
 * A session is a signed token  base64url(payload).base64url(HMAC-SHA256(payload))  with payload {u, r, v, exp}
 * (v = the user's session version: a password or role change, or deleting the user, ends their sessions). The
 * browser gets it as an HttpOnly, SameSite=Strict cookie, so fetch, the WebSocket upgrade and 3D-model downloads
 * all carry it without extra code; scripts send it as  Authorization: Bearer <token>  (POST /api/auth/login returns it).
 *
 * Roles:  viewer   read everything
 *         operator viewer + control machines (mode, speed, reset, fault switches) + acknowledge / resolve alerts
 *         admin    everything (add / edit / delete machines and connections, train models, twins, users)
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import express, { type NextFunction, type Request, type Response, type Router } from 'express';
import { hashPassword, MemoryUserStore, verifyPassword, type StoredUser, type UserStore } from './users';

export type Role = 'viewer' | 'operator' | 'admin';
export interface User {
  name: string;
  role: Role;
}
export interface AuthOptions {
  /** Users from the environment (copied into the user store by init()). */
  users: { name: string; password: string; role: Role }[];
  secret: string;
  sessionHours: number;
  /** Set the Secure flag on the cookie (serve over HTTPS). */
  secureCookie: boolean;
}

export const COOKIE = 'pt_session';
export const ROLES: Role[] = ['viewer', 'operator', 'admin'];
const RANK: Record<Role, number> = { viewer: 0, operator: 1, admin: 2 };
export const MIN_PASSWORD = 8;
export const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._@-]{1,39}$/;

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
    // without an admin in .env there is nobody to configure the plant from .env, so .env users are ignored
    users: users.some((u) => u.role === 'admin') ? users : [],
    secret: env.AUTH_SECRET || randomBytes(32).toString('hex'),
    sessionHours: Number(env.AUTH_SESSION_HOURS) > 0 ? Number(env.AUTH_SESSION_HOURS) : 12,
    secureCookie: /^(1|true|yes|on)$/i.test(env.AUTH_SECURE_COOKIE ?? ''),
  };
}

/** Which role a request needs. Everything not listed below is admin-only when it changes something. */
export function requiredRole(method: string, path: string): Role {
  if (/^\/users(\/|$)/.test(path)) return 'admin'; // the user list too
  if (/^\/system(\/|$)/.test(path)) return 'admin'; // storage and retention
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

/** A user as the API shows it (never the hash). */
export interface PublicUser {
  id: number;
  name: string;
  role: Role;
  source: 'env' | 'db';
  createdAt: string;
  updatedAt: string;
}
const publicUser = (u: StoredUser): PublicUser => ({
  id: u.id,
  name: u.name,
  role: u.role,
  source: u.source,
  createdAt: u.createdAt,
  updatedAt: u.updatedAt,
});

export class UserError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export class Auth {
  private failures = new Map<string, { count: number; until: number }>();
  /** All users by name (refreshed from the store after every change). */
  private cache = new Map<string, StoredUser>();
  private dummyHash: Promise<string> | null = null;

  constructor(
    readonly opts: AuthOptions,
    readonly store: UserStore = new MemoryUserStore(),
  ) {}

  /** Copy the .env users into the store, drop .env users that are no longer in .env, load the cache. */
  async init(): Promise<void> {
    const existing = await this.store.list();
    for (const e of this.opts.users) {
      const row = existing.find((u) => u.name === e.name);
      if (!row) {
        await this.store.create({ name: e.name, role: e.role, passwordHash: await hashPassword(e.password), source: 'env' });
      } else {
        const samePw = await verifyPassword(e.password, row.passwordHash);
        if (!samePw || row.role !== e.role || row.source !== 'env') {
          await this.store.update(row.id, { role: e.role, passwordHash: samePw ? undefined : await hashPassword(e.password), source: 'env' });
        }
      }
    }
    for (const row of existing) {
      if (row.source === 'env' && !this.opts.users.some((e) => e.name === row.name)) await this.store.remove(row.id);
    }
    await this.reload();
  }

  private async reload(): Promise<void> {
    this.cache = new Map((await this.store.list()).map((u) => [u.name, u]));
  }

  get enabled(): boolean {
    if (this.opts.users.some((u) => u.role === 'admin')) return true; // also before init()
    for (const u of this.cache.values()) if (u.role === 'admin') return true;
    return false;
  }

  /** Names and roles, for the start-up log. */
  summary(): string {
    return [...this.cache.values()].map((u) => `${u.name}:${u.role}${u.source === 'env' ? ' (.env)' : ''}`).join(', ');
  }

  sign(user: User, now = Date.now()): string {
    const v = this.cache.get(user.name)?.sessionVersion ?? 0;
    const payload = b64(JSON.stringify({ u: user.name, r: user.role, v, exp: now + this.opts.sessionHours * 3600_000 }));
    return `${payload}.${b64(createHmac('sha256', this.opts.secret).update(payload).digest())}`;
  }

  verify(token: string | undefined | null, now = Date.now()): User | null {
    if (!token) return null;
    const [payload, sig] = token.split('.');
    if (!payload || !sig) return null;
    const expected = b64(createHmac('sha256', this.opts.secret).update(payload).digest());
    if (!safeEqual(sig, expected)) return null;
    try {
      const p = JSON.parse(Buffer.from(payload, 'base64url').toString()) as { u: string; r: Role; v?: number; exp: number };
      if (typeof p.exp !== 'number' || p.exp < now || !(p.r in RANK)) return null;
      // a deleted user, a changed role or a changed password ends the session
      const u = this.cache.get(p.u);
      if (!u || u.role !== p.r || (p.v ?? 0) !== u.sessionVersion) return null;
      return { name: p.u, role: p.r };
    } catch {
      return null;
    }
  }

  async login(name: string, password: string): Promise<User | null> {
    const u = this.cache.get(name);
    // hash even for unknown users so timing does not reveal valid names
    this.dummyHash ??= hashPassword(randomBytes(16).toString('hex'));
    const ok = await verifyPassword(password, u?.passwordHash ?? (await this.dummyHash));
    return ok && u ? { name: u.name, role: u.role } : null;
  }

  /** User of an HTTP request or WebSocket upgrade: Bearer header first, then the session cookie. */
  userOf(req: IncomingMessage): User | null {
    if (!this.enabled) return { name: 'anonymous', role: 'admin' };
    const h = req.headers.authorization;
    if (h?.startsWith('Bearer ')) return this.verify(h.slice(7).trim());
    return this.verify(parseCookies(req.headers.cookie)[COOKIE]);
  }

  // ---- user management (admin API) ------------------------------------------------------------

  listUsers(): PublicUser[] {
    return [...this.cache.values()].sort((a, b) => a.id - b.id).map(publicUser);
  }

  private byId(id: number): StoredUser {
    const u = [...this.cache.values()].find((x) => x.id === id);
    if (!u) throw new UserError(404, 'no such user');
    return u;
  }

  private static checkPassword(pw: unknown): string {
    if (typeof pw !== 'string' || pw.length < MIN_PASSWORD || pw.length > 200) {
      throw new UserError(400, `password must be ${MIN_PASSWORD}-200 characters`);
    }
    return pw;
  }

  private static checkRole(role: unknown): Role {
    if (typeof role !== 'string' || !(role in RANK)) throw new UserError(400, `role must be one of ${ROLES.join(', ')}`);
    return role as Role;
  }

  private admins(): StoredUser[] {
    return [...this.cache.values()].filter((u) => u.role === 'admin');
  }

  async createUser(body: { name?: unknown; password?: unknown; role?: unknown }): Promise<PublicUser> {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!NAME_RE.test(name)) throw new UserError(400, 'name must be 2-40 letters, digits or . _ @ - (starting with a letter or digit)');
    if (this.cache.has(name)) throw new UserError(409, `user ${name} already exists`);
    const role = Auth.checkRole(body.role);
    const password = Auth.checkPassword(body.password);
    const u = await this.store.create({ name, role, passwordHash: await hashPassword(password), source: 'db' });
    await this.reload();
    return publicUser(u);
  }

  async updateUser(id: number, body: { password?: unknown; role?: unknown }, by: User): Promise<PublicUser> {
    const u = this.byId(id);
    if (u.source === 'env') throw new UserError(409, `${u.name} is defined in .env: change it there`);
    const role = body.role === undefined ? undefined : Auth.checkRole(body.role);
    const password = body.password === undefined ? undefined : Auth.checkPassword(body.password);
    if (role === undefined && password === undefined) throw new UserError(400, 'nothing to change (role, password)');
    if (u.role === 'admin' && role && role !== 'admin') {
      if (this.admins().length <= 1) throw new UserError(409, 'this is the last admin');
      if (u.name === by.name) throw new UserError(409, 'you cannot remove your own admin role');
    }
    const out = await this.store.update(id, { role, passwordHash: password ? await hashPassword(password) : undefined });
    await this.reload();
    if (!out) throw new UserError(404, 'no such user');
    return publicUser(out);
  }

  async deleteUser(id: number, by: User): Promise<void> {
    const u = this.byId(id);
    if (u.source === 'env') throw new UserError(409, `${u.name} is defined in .env: remove it there`);
    if (u.name === by.name) throw new UserError(409, 'you cannot delete yourself');
    if (u.role === 'admin' && this.admins().length <= 1) throw new UserError(409, 'this is the last admin');
    await this.store.remove(id);
    await this.reload();
  }

  /** Any signed-in user changes their own password (not .env users). Returns a fresh session token. */
  async changeOwnPassword(by: User, current: unknown, next: unknown): Promise<string> {
    const u = this.cache.get(by.name);
    if (!u) throw new UserError(401, 'log in first');
    if (u.source === 'env') throw new UserError(409, `${u.name} is defined in .env: change the password there`);
    if (typeof current !== 'string' || !(await verifyPassword(current, u.passwordHash))) throw new UserError(403, 'current password is wrong');
    const pw = Auth.checkPassword(next);
    await this.store.update(u.id, { passwordHash: await hashPassword(pw) });
    await this.reload();
    return this.sign(by);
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

  /** /api/auth/login, /logout, /me, /password — mounted before the guard. */
  router(): Router {
    const r = express.Router();
    r.get('/me', (req, res) => {
      const user = this.userOf(req);
      const u = user && this.cache.get(user.name);
      res.json({ enabled: this.enabled, user: user ? { ...user, source: u?.source ?? null } : null });
    });
    r.post('/login', (req, res, next) => {
      (async () => {
        if (!this.enabled) return res.json({ enabled: false, user: { name: 'anonymous', role: 'admin' } });
        const ip = req.ip ?? 'unknown';
        const wait = this.blocked(ip);
        if (wait) return res.status(429).json({ error: `too many failed logins, try again in ${wait} s` });
        const { username, password } = (req.body ?? {}) as { username?: unknown; password?: unknown };
        const user = typeof username === 'string' && typeof password === 'string' ? await this.login(username, password) : null;
        if (!user) {
          this.fail(ip);
          return res.status(401).json({ error: 'wrong user name or password' });
        }
        this.failures.delete(ip);
        const token = this.sign(user);
        res.setHeader('Set-Cookie', this.cookie(token, this.opts.sessionHours * 3600));
        res.json({ enabled: true, user: { ...user, source: this.cache.get(user.name)?.source ?? null }, token });
      })().catch(next);
    });
    r.post('/logout', (_req, res) => {
      res.setHeader('Set-Cookie', this.cookie('', 0));
      res.json({ ok: true });
    });
    r.post('/password', (req, res, next) => {
      (async () => {
        const user = this.enabled ? this.userOf(req) : null;
        if (!user) return res.status(this.enabled ? 401 : 409).json({ error: this.enabled ? 'log in first' : 'login is off' });
        const { current, password } = (req.body ?? {}) as { current?: unknown; password?: unknown };
        const token = await this.changeOwnPassword(user, current, password);
        res.setHeader('Set-Cookie', this.cookie(token, this.opts.sessionHours * 3600));
        res.json({ ok: true, token });
      })().catch((err) => (err instanceof UserError ? res.status(err.status).json({ error: err.message }) : next(err)));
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

  /** /api/users — admin only (the guard enforces it). */
  usersRouter(): Router {
    const r = express.Router();
    const handle =
      (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) =>
        fn(req, res).catch((err) => (err instanceof UserError ? res.status(err.status).json({ error: err.message }) : next(err)));
    const idOf = (req: Request) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id < 1) throw new UserError(400, 'bad user id');
      return id;
    };
    const by = (res: Response): User => res.locals.user ?? { name: 'anonymous', role: 'admin' };
    r.get('/', handle(async (_req, res) => res.json({ enabled: this.enabled, users: this.listUsers() })));
    r.post('/', handle(async (req, res) => res.status(201).json(await this.createUser(req.body ?? {}))));
    r.patch('/:id', handle(async (req, res) => res.json(await this.updateUser(idOf(req), req.body ?? {}, by(res)))));
    r.delete('/:id', handle(async (req, res) => {
      await this.deleteUser(idOf(req), by(res));
      res.status(204).end();
    }));
    return r;
  }
}
