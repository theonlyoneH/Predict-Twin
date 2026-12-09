import { expect, test } from '@playwright/test';
import { machineId, signIn } from './helpers';

/** DEMO.md part 2: LASER1 → Get the lens dirty → AI warning → Clean lens → alerts resolve by themselves. */
test('LASER1 dirty lens, then clean', async ({ page }) => {
  test.setTimeout(8 * 60_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`${e.message}: ${e.stack ?? ''}`));

  await signIn(page);
  const id = await machineId(page, 'LASER1');
  // from the sidebar, so the machine page mounts after the socket's status snapshot (the R3 "offline" bug)
  await page.locator('.sidebar').getByRole('link', { name: /LASER1/ }).click();
  await expect(page).toHaveURL(new RegExp(`/machines/${id}$`));
  await expect(page.locator('.page-header').getByText('● Live')).toBeVisible();

  const panel = page.locator('.sim-switches').first();
  const lens = panel.locator('.sim-switch').filter({ hasText: 'Lens' });
  await expect(lens.getByText('OK', { exact: true })).toBeVisible();
  await lens.getByRole('button', { name: 'Get the lens dirty' }).click();
  await expect(lens.getByText('Faulty', { exact: true })).toBeVisible();

  await expect(page.locator('.kpi-flag')).toHaveText('▲ Active', { timeout: 150_000 });
  await expect(page.locator('.toast').filter({ hasText: 'LASER1' }).first()).toBeVisible();

  await lens.getByRole('button', { name: 'Clean lens' }).click();
  await expect(lens.getByText('OK', { exact: true })).toBeVisible();
  await expect(page.locator('.kpi-flag')).toHaveText('✓ None', { timeout: 150_000 });
  await expect
    .poll(async () => ((await (await page.request.get(`/api/alerts?machineId=${id}&status=active,acknowledged`)).json()) as unknown[]).length, {
      timeout: 4 * 60_000,
      intervals: [10_000],
    })
    .toBe(0);

  expect(errors).toEqual([]);
});
