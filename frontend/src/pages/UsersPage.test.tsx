import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { AuthGate, UserChip } from '../auth';
import { ConfirmProvider } from '../components/ui';
import { mockFetch, reply, type FetchCall } from '../test/fetchMock';
import type { ManagedUser } from '../types';
import { AccountPage } from './AccountPage';
import { UsersPage } from './UsersPage';

vi.mock('../live', () => ({ subscribe: () => () => undefined, onOpenChange: () => () => undefined, lastStatus: () => null }));

const u = (id: number, name: string, role: ManagedUser['role'], source: ManagedUser['source'] = 'db'): ManagedUser => ({
  id,
  name,
  role,
  source,
  createdAt: '2026-12-08T09:00:00.000Z',
  updatedAt: '2026-12-08T09:00:00.000Z',
});
const ME = { name: 'boss', role: 'admin' as const, source: 'db' as const };

function renderPage(page: React.ReactNode, routes: Record<string, unknown>, me: unknown = ME, enabled = true) {
  const { calls } = mockFetch({ 'GET /api/auth/me': { enabled, user: me }, ...routes });
  render(
    <MemoryRouter>
      <AuthGate>
        <ConfirmProvider>
          {page}
          <UserChip />
        </ConfirmProvider>
      </AuthGate>
    </MemoryRouter>,
  );
  return calls;
}
const sent = (calls: FetchCall[], method: string, path: string) => calls.find((c) => c.method === method && c.path === path);
const row = (name: string) => screen.getByRole('row', { name: new RegExp(`^${name}\\b`) });

describe('Users page', () => {
  const list = { enabled: true, users: [u(1, 'admin', 'admin', 'env'), u(2, 'boss', 'admin'), u(3, 'olga', 'operator')] };

  it('lists the users; .env users are read-only and you cannot demote or remove yourself', async () => {
    renderPage(<UsersPage />, { 'GET /api/users': list });
    expect(await screen.findByText('3 accounts')).toBeInTheDocument();

    const env = row('admin');
    expect(env).toHaveTextContent('.env file (read-only)');
    expect(within(env).queryByRole('combobox')).not.toBeInTheDocument();
    expect(within(env).queryByRole('button')).not.toBeInTheDocument();

    const me = row('boss');
    expect(me).toHaveTextContent('(you)');
    expect(within(me).getByRole('combobox', { name: 'Role of boss' })).toBeDisabled();
    expect(within(me).getByRole('button', { name: 'Remove' })).toBeDisabled();

    const olga = row('olga');
    expect(within(olga).getByRole('combobox', { name: 'Role of olga' })).toHaveValue('operator');
    expect(within(olga).getByRole('button', { name: 'Remove' })).toBeEnabled();
  });

  it('keeps the last admin: role and remove are locked', async () => {
    renderPage(<UsersPage />, { 'GET /api/users': { enabled: true, users: [u(2, 'solo', 'admin'), u(3, 'olga', 'viewer')] } }, { name: 'olga2', role: 'admin', source: 'db' });
    const solo = await screen.findByRole('row', { name: /^solo\b/ });
    expect(within(solo).getByRole('combobox')).toBeDisabled();
    expect(within(solo).getByRole('button', { name: 'Remove' })).toBeDisabled();
  });

  it('changes a role and says the user has to sign in again', async () => {
    const calls = renderPage(<UsersPage />, { 'GET /api/users': list, 'PATCH /api/users/3': u(3, 'olga', 'viewer') });
    await screen.findByText('3 accounts');
    await userEvent.setup().selectOptions(screen.getByRole('combobox', { name: 'Role of olga' }), 'viewer');
    expect(await screen.findByRole('status')).toHaveTextContent('olga is now viewer. They have to sign in again.');
    expect(sent(calls, 'PATCH', '/api/users/3')?.body).toEqual({ role: 'viewer' });
  });

  it('sets a new password, checking the length first', async () => {
    const calls = renderPage(<UsersPage />, { 'GET /api/users': list, 'PATCH /api/users/3': u(3, 'olga', 'operator') });
    await screen.findByText('3 accounts');
    const user = userEvent.setup();
    await user.click(within(row('olga')).getByRole('button', { name: 'Set password' }));
    const form = screen.getByRole('form', { name: 'New password for olga' });
    await user.type(within(form).getByLabelText('New password for olga'), 'short');
    await user.click(within(form).getByRole('button', { name: 'Save password' }));
    expect(form).toHaveTextContent('At least 8 characters.');
    expect(sent(calls, 'PATCH', '/api/users/3')).toBeUndefined();

    await user.type(within(form).getByLabelText('New password for olga'), '-and-long');
    await user.click(within(form).getByRole('button', { name: 'Save password' }));
    expect(await screen.findByRole('status')).toHaveTextContent('New password set for olga');
    expect(sent(calls, 'PATCH', '/api/users/3')?.body).toEqual({ password: 'short-and-long' });
    expect(screen.queryByRole('form', { name: 'New password for olga' })).not.toBeInTheDocument();
  });

  it('removes a user after confirmation (204, no body)', async () => {
    const calls = renderPage(<UsersPage />, { 'GET /api/users': list, 'DELETE /api/users/3': reply(204) });
    await screen.findByText('3 accounts');
    const user = userEvent.setup();
    await user.click(within(row('olga')).getByRole('button', { name: 'Remove' }));
    const dialog = screen.getByRole('alertdialog', { name: 'Remove olga?' });
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }));
    expect(await screen.findByRole('status')).toHaveTextContent('olga was removed.');
    expect(sent(calls, 'DELETE', '/api/users/3')).toBeDefined();
    // the list is loaded again after the change
    await waitFor(() => expect(calls.filter((c) => c.path === '/api/users' && c.method === 'GET')).toHaveLength(2));
  });

  it('adds a user after checking the name and password, then clears the form', async () => {
    const calls = renderPage(<UsersPage />, { 'GET /api/users': list, 'POST /api/users': reply(201, u(4, 'vera.k', 'operator')) });
    await screen.findByText('3 accounts');
    const user = userEvent.setup();
    const form = screen.getByRole('form', { name: 'Add a user' });
    const add = () => user.click(within(form).getByRole('button', { name: 'Add user' }));

    await user.type(within(form).getByLabelText('User name'), 'v');
    await add();
    expect(within(form).getByRole('alert')).toHaveTextContent('Name: 2–40 letters');
    await user.clear(within(form).getByLabelText('User name'));
    await user.type(within(form).getByLabelText('User name'), '.vera');
    await add();
    expect(within(form).getByRole('alert')).toHaveTextContent('starting with a letter or digit');
    await user.clear(within(form).getByLabelText('User name'));
    await user.type(within(form).getByLabelText('User name'), 'vera.k');
    await user.type(within(form).getByLabelText('Password'), '1234567');
    await add();
    expect(within(form).getByRole('alert')).toHaveTextContent('Password: at least 8 characters.');
    await user.type(within(form).getByLabelText('Password'), '8');
    await user.selectOptions(within(form).getByLabelText('Role'), 'operator');
    await add();

    expect(await screen.findByRole('status')).toHaveTextContent('vera.k was added as operator.');
    expect(sent(calls, 'POST', '/api/users')?.body).toEqual({ name: 'vera.k', password: '12345678', role: 'operator' });
    expect(within(form).getByLabelText('User name')).toHaveValue('');
    expect(within(form).getByLabelText('Password')).toHaveValue('');
  });

  it('shows the server message as is', async () => {
    renderPage(<UsersPage />, { 'GET /api/users': list, 'POST /api/users': reply(409, { error: 'the name olga is taken' }) });
    await screen.findByText('3 accounts');
    const user = userEvent.setup();
    const form = screen.getByRole('form', { name: 'Add a user' });
    await user.type(within(form).getByLabelText('User name'), 'olga');
    await user.type(within(form).getByLabelText('Password'), 'long-enough');
    await user.click(within(form).getByRole('button', { name: 'Add user' }));
    expect(await screen.findByText('✕ the name olga is taken')).toBeInTheDocument();
    expect(within(form).getByLabelText('User name')).toHaveValue('olga'); // kept for a retry
  });

  it('warns that adding an admin turns login on while it is off', async () => {
    renderPage(<UsersPage />, { 'GET /api/users': { enabled: false, users: [] } }, { name: 'anonymous', role: 'admin' }, false);
    expect(await screen.findByRole('note')).toHaveTextContent('Adding an admin here turns it on');
    expect(screen.getByText('No users yet')).toBeInTheDocument();
  });

  it('tells a non-admin the page is for admins only and does not load the list', async () => {
    const calls = renderPage(<UsersPage />, {}, { name: 'olga', role: 'operator', source: 'db' });
    expect(await screen.findByText('Admins only')).toBeInTheDocument();
    expect(calls.some((c) => c.path === '/api/users')).toBe(false);
  });
});

describe('Account page', () => {
  it('changes your own password after checking both entries match', async () => {
    const calls = renderPage(<AccountPage />, { 'POST /api/auth/password': { ok: true, token: 't' } });
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Current password'), 'old-password');
    await user.type(screen.getByLabelText('New password'), 'new-password');
    await user.type(screen.getByLabelText('New password again'), 'new-passw0rd');
    await user.click(screen.getByRole('button', { name: 'Change password' }));
    expect(screen.getByRole('alert')).toHaveTextContent('The two new passwords are not the same.');

    await user.clear(screen.getByLabelText('New password again'));
    await user.type(screen.getByLabelText('New password again'), 'new-password');
    await user.click(screen.getByRole('button', { name: 'Change password' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Password changed.');
    expect(sent(calls, 'POST', '/api/auth/password')?.body).toEqual({ current: 'old-password', password: 'new-password' });
    expect(screen.getByLabelText('Current password')).toHaveValue('');
  });

  it('shows a wrong current password without logging out (403)', async () => {
    renderPage(<AccountPage />, { 'POST /api/auth/password': reply(403, { error: 'the current password is wrong' }) });
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Current password'), 'nope');
    await user.type(screen.getByLabelText('New password'), 'new-password');
    await user.type(screen.getByLabelText('New password again'), 'new-password');
    await user.click(screen.getByRole('button', { name: 'Change password' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('the current password is wrong');
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
  });

  it('points .env users to the .env file, and hides the Password link for them', async () => {
    renderPage(<AccountPage />, {}, { name: 'admin', role: 'admin', source: 'env' });
    expect(await screen.findByText('Password managed in .env')).toBeInTheDocument();
    expect(screen.queryByLabelText('Current password')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Password' })).not.toBeInTheDocument();
  });

  it('shows the Password link in the user chip for users created in the app', async () => {
    renderPage(<AccountPage />, {});
    expect(await screen.findByRole('link', { name: 'Password' })).toHaveAttribute('href', '/account');
  });
});
