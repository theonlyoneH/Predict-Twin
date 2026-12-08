/**
 * Admin page for login accounts (/users): add, change role, set a new password, remove. Users from .env are shown
 * read-only. Every error is the server's own message (it already says why, e.g. "the last admin cannot be removed").
 */
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api } from '../api';
import { useAuth } from '../auth';
import { PageHeader } from '../components/Shell';
import { Button, EmptyState, Skeleton, useConfirm } from '../components/ui';
import type { ManagedUser, UserRole } from '../types';
import { fmtDateTime } from '../util';

export const ROLES: { value: UserRole; label: string; help: string }[] = [
  { value: 'viewer', label: 'Viewer', help: 'sees machines and alerts' },
  { value: 'operator', label: 'Operator', help: 'also controls machines and acknowledges alerts' },
  { value: 'admin', label: 'Admin', help: 'also configures machines, models, twins and users' },
];
/** Same rules as the backend; checked here first so the form can say what is wrong before sending. */
export const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._@-]{1,39}$/;
export const MIN_PASSWORD = 8;

export function UsersPage() {
  const { can, user: me, enabled: loginOn } = useAuth();
  const confirm = useConfirm();
  const [data, setData] = useState<{ enabled: boolean; users: ManagedUser[] } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [pwFor, setPwFor] = useState<number | null>(null);

  const isAdmin = can('admin');
  const reload = useCallback(() => {
    if (!isAdmin) return; // the API answers 403 anyway
    api
      .users()
      .then((d) => {
        setData(d);
        setLoadError(null);
      })
      .catch((e: Error) => setLoadError(e.message));
  }, [isAdmin]);
  useEffect(reload, [reload]);

  const run = async (ok: string, fn: () => Promise<unknown>) => {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
      setMsg({ ok: true, text: ok });
      reload();
      return true;
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (!isAdmin) {
    return (
      <>
        <PageHeader title="Users" />
        <EmptyState title="Admins only">Only an admin can see and change the login accounts.</EmptyState>
      </>
    );
  }

  const users = data?.users ?? [];
  const admins = users.filter((u) => u.role === 'admin').length;

  return (
    <>
      <PageHeader title="Users" subtitle={data ? `${users.length} account${users.length === 1 ? '' : 's'}` : 'Loading…'} />
      {data && !data.enabled && (
        <div className="banner banner-warning" role="note">
          ▲ Login is off. Adding an <strong>admin</strong> here turns it on: after that everyone has to sign in.
        </div>
      )}
      {msg && (
        <div className={`banner ${msg.ok ? 'banner-ok' : 'banner-error'}`} role={msg.ok ? 'status' : 'alert'}>
          {msg.ok ? '✓' : '✕'} {msg.text}
        </div>
      )}

      <section className="card">
        {loadError ? (
          <EmptyState title="Could not load the users">{loadError}</EmptyState>
        ) : !data ? (
          <Skeleton height={120} />
        ) : users.length === 0 ? (
          <EmptyState title="No users yet">Add the first admin below.</EmptyState>
        ) : (
          <div className="table-wrap">
            <table className="data-table users-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Role</th>
                  <th>Managed in</th>
                  <th>Added</th>
                  <th>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {users.map((u) => {
                  const self = loginOn && me?.name === u.name;
                  const env = u.source === 'env';
                  const lastAdmin = u.role === 'admin' && admins <= 1;
                  return (
                    <tr key={u.id}>
                      <td>
                        <span className="cell-title">{u.name}</span>
                        {self && <span className="muted small"> (you)</span>}
                      </td>
                      <td>
                        {env ? (
                          ROLES.find((r) => r.value === u.role)?.label
                        ) : (
                          <select
                            aria-label={`Role of ${u.name}`}
                            value={u.role}
                            disabled={busy || self || lastAdmin}
                            title={self ? 'You cannot change your own role' : lastAdmin ? 'The last admin keeps the admin role' : undefined}
                            onChange={(e) => {
                              const role = e.target.value as UserRole;
                              void run(`${u.name} is now ${role}. They have to sign in again.`, () => api.updateUser(u.id, { role }));
                            }}
                          >
                            {ROLES.map((r) => (
                              <option key={r.value} value={r.value}>
                                {r.label}
                              </option>
                            ))}
                          </select>
                        )}
                      </td>
                      <td>{env ? <span className="muted">.env file (read-only)</span> : 'This app'}</td>
                      <td className="nowrap">{fmtDateTime.format(new Date(u.createdAt))}</td>
                      <td>
                        {!env && (
                          <div className="row-actions">
                            <Button size="sm" disabled={busy} onClick={() => setPwFor(pwFor === u.id ? null : u.id)}>
                              Set password
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={busy || self || lastAdmin}
                              title={self ? 'You cannot remove yourself' : lastAdmin ? 'The last admin cannot be removed' : undefined}
                              onClick={async () => {
                                if (
                                  await confirm({
                                    title: `Remove ${u.name}?`,
                                    body: 'They are signed out at once and can no longer log in.',
                                    confirmLabel: 'Remove',
                                    danger: true,
                                  })
                                )
                                  void run(`${u.name} was removed.`, () => api.deleteUser(u.id));
                              }}
                            >
                              Remove
                            </Button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {pwFor != null && (
          <SetPassword
            user={users.find((u) => u.id === pwFor)!}
            busy={busy}
            onCancel={() => setPwFor(null)}
            onSave={async (password) => {
              const name = users.find((u) => u.id === pwFor)?.name;
              if (await run(`New password set for ${name}. They have to sign in again.`, () => api.updateUser(pwFor, { password }))) setPwFor(null);
            }}
          />
        )}
      </section>

      <AddUser busy={busy} onAdd={(u) => run(`${u.name} was added as ${u.role}.`, () => api.createUser(u))} />
    </>
  );
}

function SetPassword({ user, busy, onCancel, onSave }: { user: ManagedUser; busy: boolean; onCancel: () => void; onSave: (pw: string) => void }) {
  const [pw, setPw] = useState('');
  const [error, setError] = useState<string | null>(null);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (pw.length < MIN_PASSWORD) return setError(`At least ${MIN_PASSWORD} characters.`);
    setError(null);
    onSave(pw);
  };
  return (
    <form className="inline-form" onSubmit={submit} aria-label={`New password for ${user.name}`}>
      <label className="field">
        <span>New password for {user.name}</span>
        <input type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} autoFocus />
      </label>
      {error && <span className="error small">{error}</span>}
      <div className="form-actions">
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button variant="primary" type="submit" disabled={busy}>
          Save password
        </Button>
      </div>
    </form>
  );
}

function AddUser({ busy, onAdd }: { busy: boolean; onAdd: (u: { name: string; password: string; role: UserRole }) => Promise<boolean> }) {
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<UserRole>('viewer');
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const n = name.trim();
    if (!NAME_RE.test(n)) return setError('Name: 2–40 letters, digits or . _ @ -, starting with a letter or digit.');
    if (password.length < MIN_PASSWORD) return setError(`Password: at least ${MIN_PASSWORD} characters.`);
    setError(null);
    if (await onAdd({ name: n, password, role })) {
      setName('');
      setPassword('');
      setRole('viewer');
    }
  };

  return (
    <section className="card form-card">
      <h2 className="form-h">Add a user</h2>
      <form onSubmit={submit} aria-label="Add a user">
        <div className="form-grid">
          <label className="field">
            <span>User name</span>
            <input autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} placeholder="olga.k" />
          </label>
          <label className="field">
            <span>Password</span>
            <input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
          <label className="field">
            <span>Role</span>
            <select value={role} onChange={(e) => setRole(e.target.value as UserRole)}>
              {ROLES.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}: {r.help}
                </option>
              ))}
            </select>
          </label>
        </div>
        {error && (
          <p className="error small" role="alert">
            {error}
          </p>
        )}
        <div className="form-actions">
          <Button variant="primary" type="submit" disabled={busy}>
            Add user
          </Button>
        </div>
      </form>
    </section>
  );
}
