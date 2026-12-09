import { expect, test } from '@playwright/test';
import { confirmDialog, machineId, signIn } from './helpers';

test('long-term health card on the machine page', async ({ page }) => {
  await signIn(page);
  const id = await machineId(page, 'M1');
  await page.goto(`/machines/${id}`);
  const card = page.getByRole('region', { name: 'Long-term health' });
  await expect(card).toBeVisible();
  await expect(card.locator('.recharts-surface, .empty').first()).toBeVisible();
});

/**
 * Users page: add an operator, make it a viewer, set its password, sign in as it (when login is on: Docker stack),
 * change its own password on the Account page, then remove it. Never adds an admin: that would switch login on locally.
 */
test('users page and account page', async ({ page, browser, baseURL }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`${e.message}: ${e.stack ?? ''}`));
  const name = `e2e.${Date.now() % 100000}`;
  const pw1 = 'first-pass-123';
  const pw2 = 'second-pass-456';
  const pw3 = 'third-pass-789';

  await signIn(page);
  await page.locator('.sidebar').getByRole('link', { name: 'Users' }).click();
  await expect(page.getByRole('heading', { name: 'Users', level: 1 })).toBeVisible();
  const loginOn = !(await page.getByText('Login is off.').isVisible());

  const form = page.getByRole('form', { name: 'Add a user' });
  await form.getByLabel('User name').fill(name);
  await form.getByLabel('Password').fill('short');
  await form.getByRole('button', { name: 'Add user' }).click();
  await expect(form.getByRole('alert')).toBeVisible(); // too short
  await form.getByLabel('Password').fill(pw1);
  await form.getByLabel('Role').selectOption('operator');
  await form.getByRole('button', { name: 'Add user' }).click();
  const row = page.locator('tbody tr').filter({ hasText: name });
  await expect(row).toBeVisible();
  await expect(row.getByLabel(`Role of ${name}`)).toHaveValue('operator');

  await row.getByLabel(`Role of ${name}`).selectOption('viewer');
  await expect(page.locator('.banner[role=status]')).toContainText(`${name} is now viewer`);

  await row.getByRole('button', { name: 'Set password' }).click();
  const pwForm = page.getByRole('form', { name: `New password for ${name}` });
  await pwForm.getByLabel(`New password for ${name}`).fill(pw2);
  await pwForm.getByRole('button', { name: /Save|Set/ }).click();
  await expect(page.locator('.banner[role=status]')).toContainText('✓');

  if (loginOn) {
    const ctx = await browser.newContext({ baseURL, ignoreHTTPSErrors: true });
    const p2 = await ctx.newPage();
    await p2.goto('/');
    await p2.getByLabel('User name').fill(name);
    await p2.getByLabel('Password').fill(pw2);
    await p2.getByRole('button', { name: 'Sign in' }).click();
    await expect(p2.locator('.user-chip')).toContainText(`${name} · viewer`);
    // viewer: no admin / operator controls
    await expect(p2.getByRole('link', { name: '+ Add machine' })).toBeHidden();
    await expect(p2.locator('.sidebar').getByRole('link', { name: 'Users' })).toBeHidden();
    await p2.locator('.user-chip').getByRole('link', { name: 'Password' }).click();
    await expect(p2.getByRole('heading', { name: 'Your account', level: 1 })).toBeVisible();
    const acc = p2.getByRole('form', { name: 'Change your password' });
    await acc.getByLabel('Current password').fill(pw2);
    await acc.getByLabel('New password', { exact: true }).fill(pw3);
    await acc.getByLabel('New password again').fill(pw3);
    await acc.getByRole('button', { name: /Change password/ }).click();
    await expect(p2.locator('.banner[role=status]').filter({ hasText: 'Password changed.' })).toBeVisible();
    await p2.locator('.user-chip').getByRole('button', { name: 'Sign out' }).click();
    await expect(p2.getByRole('button', { name: 'Sign in' })).toBeVisible();
    await ctx.close();
  }

  await row.getByRole('button', { name: 'Remove' }).click();
  await confirmDialog(page, 'Remove');
  await expect(row).toHaveCount(0);
  expect(errors).toEqual([]);
});
