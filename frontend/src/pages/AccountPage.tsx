/** /account: the signed-in user changes their own password (users created in the app; .env users change it in .env). */
import { useState, type FormEvent } from 'react';
import { api } from '../api';
import { useAuth } from '../auth';
import { PageHeader } from '../components/Shell';
import { Button, EmptyState } from '../components/ui';
import { MIN_PASSWORD } from './UsersPage';

export function AccountPage() {
  const { enabled, user } = useAuth();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  if (!enabled || !user) {
    return (
      <>
        <PageHeader title="Your account" />
        <EmptyState title="Login is off">There are no accounts while login is off.</EmptyState>
      </>
    );
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (next.length < MIN_PASSWORD) return setMsg({ ok: false, text: `The new password needs at least ${MIN_PASSWORD} characters.` });
    if (next !== again) return setMsg({ ok: false, text: 'The two new passwords are not the same.' });
    setBusy(true);
    setMsg(null);
    try {
      await api.changePassword(current, next);
      setMsg({ ok: true, text: 'Password changed.' });
      setCurrent('');
      setNext('');
      setAgain('');
    } catch (err) {
      setMsg({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader title="Your account" subtitle={`${user.name} · ${user.role}`} />
      {user.source === 'env' ? (
        <section className="card">
          <EmptyState title="Password managed in .env">
            This account is defined in the server's .env file, so its password is changed there, not in the app.
          </EmptyState>
        </section>
      ) : (
        <section className="card form-card">
          <h2 className="form-h">Change your password</h2>
          {msg && (
            <div className={`banner ${msg.ok ? 'banner-ok' : 'banner-error'}`} role={msg.ok ? 'status' : 'alert'}>
              {msg.ok ? '✓' : '✕'} {msg.text}
            </div>
          )}
          <form onSubmit={submit} aria-label="Change your password">
            <div className="form-grid">
              <label className="field">
                <span>Current password</span>
                <input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required />
              </label>
              <label className="field">
                <span>New password</span>
                <input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} required />
              </label>
              <label className="field">
                <span>New password again</span>
                <input type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} required />
              </label>
            </div>
            <div className="form-actions">
              <Button variant="primary" type="submit" disabled={busy}>
                {busy ? 'Saving…' : 'Change password'}
              </Button>
            </div>
          </form>
        </section>
      )}
    </>
  );
}
