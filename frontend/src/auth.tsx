/**
 * Login state. The session lives in an HttpOnly cookie set by the backend, so the UI never sees the token: it only
 * asks /api/auth/me who it is. Any 401 from the API (session expired) brings the login form back.
 */
import { BrandMark } from './components/icons';
import { createContext, useCallback, useContext, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';

export type Role = 'viewer' | 'operator' | 'admin';
export interface AuthUser {
  name: string;
  role: Role;
  /** 'env' = defined in .env (password changed there, not in the app); 'db' = created in the app. */
  source?: 'env' | 'db' | null;
}
interface AuthState {
  enabled: boolean;
  user: AuthUser | null;
  logout: () => Promise<void>;
  /** True if the user's role is at least `role`. */
  can: (role: Role) => boolean;
}

const RANK: Record<Role, number> = { viewer: 0, operator: 1, admin: 2 };
export const UNAUTHORIZED_EVENT = 'pt-unauthorized';

/** Role written to <body data-role>; CSS hides .operator-only / .admin-only controls for lower roles. No login = admin. */
export function bodyRole(enabled: boolean, user: AuthUser | null): Role {
  return enabled ? (user?.role ?? 'viewer') : 'admin';
}

const Ctx = createContext<AuthState>({ enabled: false, user: null, logout: async () => undefined, can: () => true });
export const useAuth = () => useContext(Ctx);

export function AuthGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<{ loading: boolean; enabled: boolean; user: AuthUser | null; error?: string }>({
    loading: true,
    enabled: false,
    user: null,
  });

  const refresh = useCallback(async () => {
    try {
      const r = await fetch('/api/auth/me');
      const b = (await r.json()) as { enabled: boolean; user: AuthUser | null };
      setState({ loading: false, enabled: b.enabled, user: b.user });
    } catch {
      setState({ loading: false, enabled: false, user: null, error: 'Backend offline' });
    }
  }, []);

  useEffect(() => {
    void refresh();
    const on = () => setState((s) => (s.enabled ? { ...s, user: null } : s));
    window.addEventListener(UNAUTHORIZED_EVENT, on);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, on);
  }, [refresh]);

  const logout = useCallback(async () => {
    await fetch('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
    // a full reload drops the open WebSocket and every cached response of this session
    window.location.reload();
  }, []);

  if (state.loading) return null;
  if (state.error && !state.user) {
    return (
      <div className="login-wrap">
        <div className="login-card">
          <div className="login-brand">
              <BrandMark />
              <h1>Predict-Twin</h1>
            </div>
          <p className="muted">Cannot reach the backend. Start it and reload this page.</p>
          <button className="btn btn-md btn-primary" onClick={() => void refresh()}>
            Retry
          </button>
        </div>
      </div>
    );
  }
  if (state.enabled && !state.user) return <LoginForm onDone={(user) => setState((s) => ({ ...s, user }))} />;

  const value: AuthState = {
    enabled: state.enabled,
    user: state.user,
    logout,
    can: (role) => !state.enabled || (state.user != null && RANK[state.user.role] >= RANK[role]),
  };
  // key: remount the app on a user switch so no data of the previous session stays in memory
  return (
    <Ctx.Provider value={value} key={state.user?.name ?? 'anon'}>
      {children}
    </Ctx.Provider>
  );
}

function LoginForm({ onDone }: { onDone: (u: AuthUser) => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: username.trim(), password }),
      });
      const b = (await r.json().catch(() => ({}))) as { user?: AuthUser; error?: string };
      if (!r.ok || !b.user) throw new Error(b.error ?? `login failed (${r.status})`);
      // The login answer has no `source`; /me has it (decides whether "Change password" is offered).
      const me = await fetch('/api/auth/me')
        .then((x) => x.json() as Promise<{ user: AuthUser | null }>)
        .catch(() => null);
      onDone(me?.user?.name === b.user.name ? me.user : b.user);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-wrap">
      <form className="login-card" onSubmit={submit}>
        <div className="login-brand">
              <BrandMark />
              <h1>Predict-Twin</h1>
            </div>
        <p className="muted">Sign in to see and control the machines.</p>
        <label className="field">
          <span>User name</span>
          <input autoFocus autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} required />
        </label>
        <label className="field">
          <span>Password</span>
          <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </label>
        {error && (
          <p className="login-error" role="alert">
            {error}
          </p>
        )}
        <button className="btn btn-md btn-primary" type="submit" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </div>
  );
}

/** Small user chip with a sign-out button for the sidebar. Hidden when auth is off. */
export function UserChip() {
  const { enabled, user, logout } = useAuth();
  if (!enabled || !user) return null;
  return (
    <div className="user-chip">
      <span className="user-name" title={`Signed in as ${user.name} (${user.role})`}>
        {user.name} <span className="muted">· {user.role}</span>
      </span>
      {user.source === 'db' && (
        <Link className="link-btn" to="/account">
          Password
        </Link>
      )}
      <button className="link-btn" onClick={() => void logout()}>
        Sign out
      </button>
    </div>
  );
}
