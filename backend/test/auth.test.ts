import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Auth, authOptionsFromEnv, COOKIE, requiredRole } from '../src/auth';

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
  ])('%s %s needs %s', (m, p, role) => expect(requiredRole(m, p)).toBe(role));
});

describe('tokens', () => {
  const auth = new Auth(authOptionsFromEnv(env));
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
  it('checks passwords', () => {
    expect(auth.login('admin', 'a-pass')?.role).toBe('admin');
    expect(auth.login('admin', 'wrong')).toBeNull();
    expect(auth.login('nobody', 'a-pass')).toBeNull();
  });
});

describe('HTTP guard', () => {
  const auth = new Auth(authOptionsFromEnv(env));
  let server: http.Server;
  let base = '';
  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/auth', auth.router());
    app.use('/api', auth.guard());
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

    const { token } = (await (await login('operator', 'o-pass')).json()) as { token: string };
    const bearer = { authorization: `Bearer ${token}` };
    expect((await fetch(`${base}/api/machines/1/reset`, { method: 'POST', headers: bearer })).status).toBe(200);
    expect((await fetch(`${base}/api/machines/1`, { method: 'DELETE', headers: bearer })).status).toBe(403);
  });

  it('locks an address out after repeated failures', async () => {
    for (let i = 0; i < 5; i++) expect((await login('admin', 'nope')).status).toBe(401);
    expect((await login('admin', 'a-pass')).status).toBe(429);
  });
});
