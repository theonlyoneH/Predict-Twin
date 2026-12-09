import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Auth, authOptionsFromEnv, COOKIE, requiredRole } from '../src/auth';
import { hashPassword, MemoryUserStore, verifyPassword } from '../src/users';

const env = { AUTH_ADMIN_PASSWORD: 'a-pass', AUTH_OPERATOR_PASSWORD: 'o-pass', AUTH_VIEWER_PASSWORD: 'v-pass', AUTH_SECRET: 's3cret' };

describe('auth options', () => {
  it('is off without an admin password, even if other users are set', () => {
    expect(new Auth(authOptionsFromEnv({})).enabled).toBe(false);
    expect(new Auth(authOptionsFromEnv({ AUTH_VIEWER_PASSWORD: 'x' })).enabled).toBe(false);
  });
  it('reads users and roles from the environment', () => {
    const o = authOptionsFromEnv({ ...env, AUTH_ADMIN_USER: 'boss' });
    expect(o.users.map((u) => `${u.name}:${u.role}`)).toEqual(['boss:admin', 'operator:operator', 'viewer:viewer']);
  });
});

describe('roles per route', () => {
  it.each([
    ['GET', '/machines/1/config', 'viewer'],
    ['POST', '/machines/1/mode', 'operator'],
    ['POST', '/machines/1/reset', 'operator'],
    ['POST', '/machines/1/knob', 'operator'],
    ['POST', '/alerts/7/ack', 'operator'],
    ['POST', '/alerts/7/resolve', 'operator'],
    ['POST', '/machines', 'admin'],
    ['PATCH', '/machines/1', 'admin'],
    ['DELETE', '/machines/1', 'admin'],
    ['POST', '/machines/1/train', 'admin'],
    ['POST', '/machines/1/twin/model', 'admin'],
    ['POST', '/connections/test', 'admin'],
    ['GET', '/users', 'admin'],
    ['PATCH', '/users/3', 'admin'],
  ])('%s %s needs %s', (m, p, role) => expect(requiredRole(m, p)).toBe(role));
});

describe('tokens', () => {
  const auth = new Auth(authOptionsFromEnv(env));
  beforeAll(() => auth.init());
  it('round-trips and rejects tampering, expiry and other secrets', () => {
    const t = auth.sign({ name: 'operator', role: 'operator' });
    expect(auth.verify(t)).toEqual({ name: 'operator', role: 'operator' });
    const [p, s] = t.split('.');
    const forged = Buffer.from(JSON.stringify({ u: 'operator', r: 'admin', exp: Date.now() + 1e6 })).toString('base64url');
    expect(auth.verify(`${forged}.${s}`)).toBeNull();
    expect(auth.verify(`${p}.x${s.slice(1)}`)).toBeNull();
    expect(auth.verify(t, Date.now() + 13 * 3600_000)).toBeNull();
    expect(new Auth(authOptionsFromEnv({ ...env, AUTH_SECRET: 'other' })).verify(t)).toBeNull();
  });
  it('checks passwords', async () => {
    expect((await auth.login('admin', 'a-pass'))?.role).toBe('admin');
    expect(await auth.login('admin', 'wrong')).toBeNull();
    expect(await auth.login('nobody', 'a-pass')).toBeNull();
  });
});

describe('HTTP guard', () => {
  const auth = new Auth(authOptionsFromEnv(env));
  let server: http.Server;
  let base = '';
  beforeAll(async () => {
    await auth.init();
    const app = express();
    app.use(express.json());
    app.use('/api/auth', auth.router());
    app.use('/api', auth.guard());
    app.use('/api/users', auth.usersRouter());
    app.get('/api/fleet', (_q, r) => r.json({ ok: true }));
    app.post('/api/machines/:id/reset', (_q, r) => r.json({ ok: true }));
    app.delete('/api/machines/:id', (_q, r) => r.json({ ok: true }));
    server = app.listen(0);
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => server.close());

  const login = async (username: string, password: string) =>
    fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password }) });

  it('needs a session', async () => {
    expect((await fetch(`${base}/api/fleet`)).status).toBe(401);
    expect(((await (await fetch(`${base}/api/auth/me`)).json()) as { enabled: boolean }).enabled).toBe(true);
  });

  it('sets an HttpOnly cookie that works, and enforces roles', async () => {
    const res = await login('viewer', 'v-pass');
    expect(res.status).toBe(200);
    const cookie = res.headers.get('set-cookie') ?? '';
    expect(cookie).toContain(`${COOKIE}=`);
    expect(cookie).toContain('HttpOnly');
    const c = cookie.split(';')[0];
    expect((await fetch(`${base}/api/fleet`, { headers: { cookie: c } })).status).toBe(200);
    expect((await fetch(`${base}/api/machines/1/reset`, { method: 'POST', headers: { cookie: c } })).status).toBe(403);

    const opLogin = (await (await login('operator', 'o-pass')).json()) as { token: string; user: { source: string } };
    expect(opLogin.user.source).toBe('env');
    const { token } = opLogin;
    const bearer = { authorization: `Bearer ${token}` };
    expect((await fetch(`${base}/api/machines/1/reset`, { method: 'POST', headers: bearer })).status).toBe(200);
    expect((await fetch(`${base}/api/machines/1`, { method: 'DELETE', headers: bearer })).status).toBe(403);
  });


  it('lets an admin manage users; role and password changes end sessions', async () => {
    const admin = { authorization: `Bearer ${((await (await login('admin', 'a-pass')).json()) as { token: string }).token}`, 'Content-Type': 'application/json' };
    const list = (await (await fetch(`${base}/api/users`, { headers: admin })).json()) as { users: { name: string; source: string }[] };
    expect(list.users.map((u) => `${u.name}:${u.source}`)).toEqual(['admin:env', 'operator:env', 'viewer:env']);

    const post = (body: unknown) => fetch(`${base}/api/users`, { method: 'POST', headers: admin, body: JSON.stringify(body) });
    expect((await post({ name: 'x', password: 'long-enough', role: 'viewer' })).status).toBe(400); // name too short
    expect((await post({ name: 'kim', password: 'short', role: 'viewer' })).status).toBe(400);
    expect((await post({ name: 'kim', password: 'long-enough', role: 'boss' })).status).toBe(400);
    expect((await post({ name: 'operator', password: 'long-enough', role: 'viewer' })).status).toBe(409);
    const created = await post({ name: 'kim', password: 'long-enough', role: 'operator' });
    expect(created.status).toBe(201);
    const kim = (await created.json()) as { id: number; passwordHash?: string };
    expect(kim.passwordHash).toBeUndefined();

    const kimLogin = (await (await login('kim', 'long-enough')).json()) as { token: string; user: { source: string } };
    expect(kimLogin.user.source).toBe('db'); // the UI shows "Change password" without asking /me
    const { token } = kimLogin;
    const asKim = { authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    expect((await fetch(`${base}/api/machines/1/reset`, { method: 'POST', headers: asKim })).status).toBe(200);
    expect((await fetch(`${base}/api/users`, { headers: asKim })).status).toBe(403);

    // demote kim: the old session stops working at once
    const patch = await fetch(`${base}/api/users/${kim.id}`, { method: 'PATCH', headers: admin, body: JSON.stringify({ role: 'viewer' }) });
    expect(patch.status).toBe(200);
    expect((await fetch(`${base}/api/fleet`, { headers: asKim })).status).toBe(401);

    // kim changes her own password: needs the current one, returns a working session
    const t2 = ((await (await login('kim', 'long-enough')).json()) as { token: string }).token;
    const pw = (body: unknown) =>
      fetch(`${base}/api/auth/password`, { method: 'POST', headers: { authorization: `Bearer ${t2}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    expect((await pw({ current: 'wrong-one', password: 'new-password' })).status).toBe(403);
    const ok = await pw({ current: 'long-enough', password: 'new-password' });
    expect(ok.status).toBe(200);
    const t3 = ((await ok.json()) as { token: string }).token;
    expect((await fetch(`${base}/api/fleet`, { headers: { authorization: `Bearer ${t3}` } })).status).toBe(200);
    expect((await fetch(`${base}/api/fleet`, { headers: { authorization: `Bearer ${t2}` } })).status).toBe(401);

    // .env users are managed in .env; nobody deletes themselves
    const envAdmin = list.users.length ? ((await (await fetch(`${base}/api/users`, { headers: admin })).json()) as { users: { id: number; name: string }[] }).users[0] : null;
    expect((await fetch(`${base}/api/users/${envAdmin!.id}`, { method: 'PATCH', headers: admin, body: JSON.stringify({ password: 'whatever-123' }) })).status).toBe(409);
    expect((await fetch(`${base}/api/users/${envAdmin!.id}`, { method: 'DELETE', headers: admin })).status).toBe(409);

    expect((await fetch(`${base}/api/users/${kim.id}`, { method: 'DELETE', headers: admin })).status).toBe(204);
    expect((await fetch(`${base}/api/fleet`, { headers: { authorization: `Bearer ${t3}` } })).status).toBe(401);
    expect((await fetch(`${base}/api/users/999`, { method: 'DELETE', headers: admin })).status).toBe(404);
  });

  it('locks an address out after repeated failures', async () => {
    for (let i = 0; i < 5; i++) expect((await login('admin', 'nope')).status).toBe(401);
    expect((await login('admin', 'a-pass')).status).toBe(429);
  });
});

describe('user store and .env sync', () => {
  it('hashes with scrypt and verifies', async () => {
    const h = await hashPassword('correct horse');
    expect(h).toMatch(/^scrypt\$16384\$8\$1\$/);
    expect(await verifyPassword('correct horse', h)).toBe(true);
    expect(await verifyPassword('wrong horse', h)).toBe(false);
    expect(await verifyPassword('correct horse', 'plain-text')).toBe(false);
    expect(await hashPassword('correct horse')).not.toBe(h); // salted
  });

  it('copies .env users in, follows .env password changes and drops removed .env users', async () => {
    const store = new MemoryUserStore();
    await new Auth(authOptionsFromEnv(env), store).init();
    await store.create({ name: 'kim', role: 'operator', passwordHash: await hashPassword('kims-password'), source: 'db' });
    const env2 = { AUTH_ADMIN_PASSWORD: 'new-admin-pass', AUTH_SECRET: 's3cret' }; // operator and viewer removed
    const auth = new Auth(authOptionsFromEnv(env2), store);
    await auth.init();
    expect(auth.listUsers().map((u) => `${u.name}:${u.source}`)).toEqual(['admin:env', 'kim:db']);
    expect(await auth.login('admin', 'a-pass')).toBeNull();
    expect((await auth.login('admin', 'new-admin-pass'))?.role).toBe('admin');
    expect((await auth.login('kim', 'kims-password'))?.role).toBe('operator');
  });

  it('turns on with an admin from the database even without one in .env, and guards the last admin', async () => {
    const store = new MemoryUserStore();
    const auth = new Auth(authOptionsFromEnv({}), store);
    await auth.init();
    expect(auth.enabled).toBe(false);
    const boss = await auth.createUser({ name: 'boss', password: 'boss-password', role: 'admin' });
    expect(auth.enabled).toBe(true);
    const by = { name: 'someone', role: 'admin' as const };
    await expect(auth.updateUser(boss.id, { role: 'viewer' }, by)).rejects.toThrow('last admin');
    await expect(auth.deleteUser(boss.id, by)).rejects.toThrow('last admin');
    await expect(auth.deleteUser(boss.id, { name: 'boss', role: 'admin' })).rejects.toThrow('yourself');
  });
});
