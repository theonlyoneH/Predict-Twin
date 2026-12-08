/**
 * User accounts (migration 011): password hashing and storage.
 *
 * Passwords are hashed with Node's built-in scrypt (no native packages):  scrypt$N$r$p$<salt>$<hash>  (base64url).
 * Two kinds of user:
 *   source 'env'  defined in .env (AUTH_ADMIN_PASSWORD, ...). Copied into the table at every start, so .env stays the
 *                 way back in if every other admin is lost. Change them in .env, not in the app.
 *   source 'db'   created by an admin in the app (Users page / /api/users).
 * session_version is bumped on every password or role change; sessions signed with an older version stop working.
 */
import { randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import { QueryTypes } from 'sequelize';
import type { Role } from './auth';

const scrypt = (pw: string, salt: Buffer, len: number, opts: ScryptOptions) =>
  new Promise<Buffer>((resolve, reject) => scryptCb(pw, salt, len, opts, (err, key) => (err ? reject(err) : resolve(key))));

const N = 16384;
const R = 8;
const P = 1;
const KEYLEN = 32;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, KEYLEN, { N, r: R, p: P });
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [n, r, p] = parts.slice(1, 4).map(Number);
  if (![n, r, p].every((x) => Number.isInteger(x) && x > 0) || n > 2 ** 20) return false;
  const expected = Buffer.from(parts[5], 'base64url');
  const key = await scrypt(password, Buffer.from(parts[4], 'base64url'), expected.length, { N: n, r, p, maxmem: 256 * n * r + 1024 * 1024 });
  return key.length === expected.length && timingSafeEqual(key, expected);
}

export type UserSource = 'env' | 'db';

export interface StoredUser {
  id: number;
  name: string;
  role: Role;
  passwordHash: string;
  source: UserSource;
  sessionVersion: number;
  createdAt: string;
  updatedAt: string;
}

export interface UserStore {
  list(): Promise<StoredUser[]>;
  create(u: { name: string; role: Role; passwordHash: string; source: UserSource }): Promise<StoredUser>;
  /** Changing passwordHash or role bumps sessionVersion. */
  update(id: number, patch: { role?: Role; passwordHash?: string; source?: UserSource }): Promise<StoredUser | null>;
  remove(id: number): Promise<boolean>;
}

/** In-memory store (tests, or a backend without a database). */
export class MemoryUserStore implements UserStore {
  private rows: StoredUser[] = [];
  private nextId = 1;

  async list(): Promise<StoredUser[]> {
    return this.rows.map((r) => ({ ...r }));
  }

  async create(u: { name: string; role: Role; passwordHash: string; source: UserSource }): Promise<StoredUser> {
    if (this.rows.some((r) => r.name === u.name)) throw new Error(`duplicate user ${u.name}`);
    const now = new Date().toISOString();
    const row: StoredUser = { id: this.nextId++, ...u, sessionVersion: 1, createdAt: now, updatedAt: now };
    this.rows.push(row);
    return { ...row };
  }

  async update(id: number, patch: { role?: Role; passwordHash?: string; source?: UserSource }): Promise<StoredUser | null> {
    const row = this.rows.find((r) => r.id === id);
    if (!row) return null;
    const bump = (patch.role !== undefined && patch.role !== row.role) || patch.passwordHash !== undefined;
    Object.assign(row, Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)));
    if (bump) row.sessionVersion++;
    row.updatedAt = new Date().toISOString();
    return { ...row };
  }

  async remove(id: number): Promise<boolean> {
    const n = this.rows.length;
    this.rows = this.rows.filter((r) => r.id !== id);
    return this.rows.length < n;
  }
}

interface UserRow {
  id: number;
  name: string;
  role: Role;
  password_hash: string;
  source: UserSource;
  session_version: number;
  created_at: Date;
  updated_at: Date;
}

const toUser = (r: UserRow): StoredUser => ({
  id: r.id,
  name: r.name,
  role: r.role,
  passwordHash: r.password_hash,
  source: r.source,
  sessionVersion: r.session_version,
  createdAt: new Date(r.created_at).toISOString(),
  updatedAt: new Date(r.updated_at).toISOString(),
});

/** The users table (migration 011). Takes the Sequelize instance so this module has no DB import of its own. */
export class PgUserStore implements UserStore {
  constructor(private readonly sequelize: import('sequelize').Sequelize) {}

  async list(): Promise<StoredUser[]> {
    const rows = await this.sequelize.query<UserRow>('SELECT * FROM users ORDER BY id', { type: QueryTypes.SELECT });
    return rows.map(toUser);
  }

  async create(u: { name: string; role: Role; passwordHash: string; source: UserSource }): Promise<StoredUser> {
    const rows = await this.sequelize.query<UserRow>(
      `INSERT INTO users (name, role, password_hash, source) VALUES (:name, :role, :hash, :source) RETURNING *`,
      { replacements: { name: u.name, role: u.role, hash: u.passwordHash, source: u.source }, type: QueryTypes.SELECT },
    );
    return toUser(rows[0]);
  }

  async update(id: number, patch: { role?: Role; passwordHash?: string; source?: UserSource }): Promise<StoredUser | null> {
    const rows = await this.sequelize.query<UserRow>(
      `UPDATE users SET
         session_version = session_version + CASE WHEN (CAST(:role AS text) IS NOT NULL AND :role <> role) OR CAST(:hash AS text) IS NOT NULL THEN 1 ELSE 0 END,
         role = COALESCE(:role, role),
         password_hash = COALESCE(:hash, password_hash),
         source = COALESCE(:source, source),
         updated_at = now()
       WHERE id = :id RETURNING *`,
      {
        replacements: { id, role: patch.role ?? null, hash: patch.passwordHash ?? null, source: patch.source ?? null },
        type: QueryTypes.SELECT,
      },
    );
    return rows[0] ? toUser(rows[0]) : null;
  }

  async remove(id: number): Promise<boolean> {
    const rows = await this.sequelize.query<{ id: number }>('DELETE FROM users WHERE id = :id RETURNING id', {
      replacements: { id },
      type: QueryTypes.SELECT,
    });
    return rows.length > 0;
  }
}
