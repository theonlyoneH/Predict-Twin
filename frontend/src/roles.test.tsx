import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bodyRole } from './auth';
import { AlertsTable } from './components/Alerts';
import { alert } from './test/fixtures';

vi.mock('./live', () => ({ subscribe: () => () => undefined, onOpenChange: () => () => undefined, lastStatus: () => null }));

/** Only the role rule of styles.css: jsdom applies it to getComputedStyle, so toBeVisible() reflects it. */
function roleCss(): string {
  const styles = readFileSync(join(__dirname, 'styles.css'), 'utf8');
  const m = styles.match(/body\[data-role='viewer'\] \.operator-only,[^}]+\}/);
  if (!m) throw new Error('role rule not found in styles.css');
  return m[0];
}

describe('bodyRole', () => {
  it('uses the signed-in role, viewer when signed out, admin when login is off', () => {
    expect(bodyRole(true, { name: 'a', role: 'operator' })).toBe('operator');
    expect(bodyRole(true, { name: 'a', role: 'admin' })).toBe('admin');
    expect(bodyRole(true, null)).toBe('viewer');
    expect(bodyRole(false, null)).toBe('admin');
  });
});

describe('role-aware buttons', () => {
  let style: HTMLStyleElement;
  beforeEach(() => {
    style = document.createElement('style');
    style.textContent = roleCss();
    document.head.appendChild(style);
  });
  afterEach(() => style.remove());

  const Controls = () => (
    <div>
      <button className="operator-only">Acknowledge</button>
      <button className="admin-only">Add machine</button>
      <button>Export CSV</button>
    </div>
  );

  it.each([
    ['viewer', { ack: false, add: false }],
    ['operator', { ack: true, add: false }],
    ['admin', { ack: true, add: true }],
  ] as const)('%s sees the right controls', (role, expected) => {
    document.body.dataset.role = role;
    render(<Controls />);
    const check = (name: string, visible: boolean) =>
      visible ? expect(screen.getByText(name)).toBeVisible() : expect(screen.getByText(name)).not.toBeVisible();
    check('Acknowledge', expected.ack);
    check('Add machine', expected.add);
    check('Export CSV', true);
  });

  it('hides the alert actions from a viewer but keeps the table readable', () => {
    document.body.dataset.role = 'viewer';
    render(
      <MemoryRouter>
        <AlertsTable alerts={[alert()]} names={{ 1: 'M1' }} />
      </MemoryRouter>,
    );
    const row = screen.getByRole('row', { name: /Temperature above limit/ });
    expect(within(row).getByText('Acknowledge')).not.toBeVisible();
    expect(within(row).getByText('Resolve')).not.toBeVisible();
    expect(within(row).getByRole('link', { name: 'M1' })).toBeVisible();
  });

  it('shows the alert actions to an operator', () => {
    document.body.dataset.role = 'operator';
    render(
      <MemoryRouter>
        <AlertsTable alerts={[alert()]} names={{ 1: 'M1' }} />
      </MemoryRouter>,
    );
    const row = screen.getByRole('row', { name: /Temperature above limit/ });
    expect(within(row).getByRole('button', { name: 'Acknowledge' })).toBeVisible();
    expect(within(row).getByRole('button', { name: 'Resolve' })).toBeVisible();
  });
});
