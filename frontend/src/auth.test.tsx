import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { AuthGate, UNAUTHORIZED_EVENT, UserChip, useAuth, type Role } from './auth';
import { mockFetch, reply } from './test/fetchMock';

function Probe() {
  const { user, enabled, can } = useAuth();
  const roles: Role[] = ['viewer', 'operator', 'admin'];
  return (
    <div>
      <p>app content</p>
      <p data-testid="who">{enabled ? `${user?.name}:${user?.role}` : 'auth off'}</p>
      <p data-testid="can">{roles.filter((r) => can(r)).join(',')}</p>
      <UserChip />
    </div>
  );
}

const renderGate = () =>
  render(
    <AuthGate>
      <Probe />
    </AuthGate>,
  );

describe('login flow', () => {
  it('shows the app straight away when login is off, with every role allowed', async () => {
    mockFetch({ 'GET /api/auth/me': { enabled: false, user: null } });
    renderGate();
    expect(await screen.findByText('app content')).toBeInTheDocument();
    expect(screen.getByTestId('who')).toHaveTextContent('auth off');
    expect(screen.getByTestId('can')).toHaveTextContent('viewer,operator,admin');
    expect(screen.queryByRole('button', { name: 'Sign out' })).not.toBeInTheDocument();
  });

  it('shows the login form when login is on and nobody is signed in', async () => {
    mockFetch({ 'GET /api/auth/me': { enabled: true, user: null } });
    renderGate();
    expect(await screen.findByRole('button', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.queryByText('app content')).not.toBeInTheDocument();
  });

  it('signs in with the trimmed user name and the password, then shows the app', async () => {
    const { calls } = mockFetch({
      'GET /api/auth/me': { enabled: true, user: null },
      'POST /api/auth/login': { user: { name: 'olga', role: 'operator' } },
    });
    renderGate();
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('User name'), '  olga ');
    await user.type(screen.getByLabelText('Password'), 's3cret');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByText('app content')).toBeInTheDocument();
    expect(screen.getByTestId('who')).toHaveTextContent('olga:operator');
    expect(screen.getByTestId('can')).toHaveTextContent('viewer,operator');
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
    const login = calls.find((c) => c.path === '/api/auth/login');
    expect(login?.method).toBe('POST');
    expect(login?.body).toEqual({ username: 'olga', password: 's3cret' });
  });

  it('after signing in, takes the account source from /me so app users get the Password link', async () => {
    // Regression (R3 browser click-through): the login answer has no `source`, so a database user saw no
    // "Password" link until the page was reloaded.
    let signedIn = false;
    mockFetch({
      'GET /api/auth/me': () => ({ enabled: true, user: signedIn ? { name: 'olga', role: 'operator', source: 'db' } : null }),
      'POST /api/auth/login': () => {
        signedIn = true;
        return { user: { name: 'olga', role: 'operator' } };
      },
    });
    render(
      <MemoryRouter>
        <AuthGate>
          <Probe />
        </AuthGate>
      </MemoryRouter>,
    );
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('User name'), 'olga');
    await user.type(screen.getByLabelText('Password'), 's3cret-pass');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('link', { name: 'Password' })).toBeInTheDocument();
    expect(screen.getByTestId('who')).toHaveTextContent('olga:operator');
  });

  it('shows the server error for a wrong password and stays on the form', async () => {
    mockFetch({
      'GET /api/auth/me': { enabled: true, user: null },
      'POST /api/auth/login': reply(401, { error: 'wrong user name or password' }),
    });
    renderGate();
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('User name'), 'admin');
    await user.type(screen.getByLabelText('Password'), 'nope');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('wrong user name or password');
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeEnabled();
    expect(screen.queryByText('app content')).not.toBeInTheDocument();
  });

  it('shows a generic message when the login answer has no error text', async () => {
    mockFetch({
      'GET /api/auth/me': { enabled: true, user: null },
      'POST /api/auth/login': reply(429),
    });
    renderGate();
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('User name'), 'admin');
    await user.type(screen.getByLabelText('Password'), 'x');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('login failed (429)');
  });

  it('goes back to the login form when the API reports an expired session', async () => {
    mockFetch({ 'GET /api/auth/me': { enabled: true, user: { name: 'vera', role: 'viewer' } } });
    renderGate();
    expect(await screen.findByText('app content')).toBeInTheDocument();
    expect(screen.getByTestId('can')).toHaveTextContent(/^viewer$/);

    act(() => {
      window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    });
    expect(await screen.findByRole('button', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.queryByText('app content')).not.toBeInTheDocument();
  });

  it('offers a retry when the backend cannot be reached', async () => {
    let up = false;
    mockFetch({
      'GET /api/auth/me': () => {
        if (!up) throw new TypeError('Failed to fetch');
        return { enabled: false, user: null };
      },
    });
    renderGate();
    expect(await screen.findByText(/Cannot reach the backend/)).toBeInTheDocument();
    up = true;
    await userEvent.setup().click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getByText('app content')).toBeInTheDocument());
  });
});
