import { expect, test } from '@playwright/test';
import { confirmDialog, machineId, signIn } from './helpers';

/**
 * DEMO.md part 1: fleet → M1 Settings → Demo speed → Start degrading → toast, amber part, RUL range, dashed
 * plant-limit marker → Alerts → acknowledge → Reset. At demo speed the first plant-limit alert comes after ~4.5 min.
 */
test('fleet, degrade M1, acknowledge, reset', async ({ page }) => {
  test.setTimeout(10 * 60_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`${e.message}: ${e.stack ?? ''}`));

  await signIn(page);
  await expect(page.getByRole('heading', { name: 'Fleet', level: 1 })).toBeVisible();
  await expect(page.locator('.fleet-card').first()).toBeVisible();
  for (const n of ['M1', 'PI1', 'PCB1', 'LASER1', 'LEVEL1']) await expect(page.locator('.fleet-name', { hasText: new RegExp(`^${n}$`) })).toBeVisible();

  // table view and back
  await page.getByRole('button', { name: 'Table view' }).click();
  await expect(page.locator('table.data-table')).toBeVisible();
  await page.getByRole('button', { name: 'Card view' }).click();

  const id = await machineId(page, 'M1');
  // start from a clean machine (a previous run may have left it degraded)
  await page.request.post(`/api/machines/${id}/reset`);

  await page.getByRole('button', { name: 'Open M1' }).click();
  await expect(page).toHaveURL(new RegExp(`/machines/${id}$`));
  await expect(page.getByText('● Live')).toBeVisible({ timeout: 30_000 });
  await page.getByRole('link', { name: 'Settings', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/machines/${id}/settings$`));

  const sim = page.locator('.sim-card');
  await sim.getByRole('combobox').selectOption({ label: 'Demo (~5 min to failure)' });
  await expect(sim.getByText('✓ Speed changed')).toBeVisible();
  await sim.getByRole('button', { name: 'Start degrading' }).click();
  await expect(sim.getByText('✓ Degradation started')).toBeVisible();
  await expect(page.locator('.page-header .badge', { hasText: 'Degrading' })).toBeVisible();

  await page.getByRole('link', { name: 'Overview', exact: true }).click();

  // AI early warning toast (~45 s at demo speed)
  const toast = page.locator('.toast').filter({ hasText: 'M1' }).first();
  await expect(toast).toBeVisible({ timeout: 120_000 });
  await expect(page.locator('.kpi-flag')).toHaveText('▲ Active', { timeout: 60_000 });
  // a twin part turns amber (or red)
  await expect(page.locator('.part-btn .dot-warning, .part-btn .dot-critical').first()).toBeVisible({ timeout: 90_000 });
  // RUL with its 80 % range
  await expect(page.locator('.kpi-ttf')).toHaveText(/≈/, { timeout: 120_000 });
  await expect(page.getByText(/80 % range .* – /)).toBeVisible();

  // first plant-limit alert of this run (~271 s after the start), then its dashed marker on the health chart
  await expect
    .poll(
      async () =>
        ((await (await page.request.get(`/api/alerts?machineId=${id}&status=active,acknowledged`)).json()) as { source: string }[]).filter((a) => a.source === 'threshold').length,
      { timeout: 6 * 60_000, intervals: [5000] },
    )
    .toBeGreaterThan(0);
  const dashed = page.locator('.health-chart .recharts-reference-line line[stroke-dasharray="5 4"]');
  await expect(dashed.first()).toBeAttached({ timeout: 6 * 60_000 });

  // Alerts page: acknowledge one
  await page.getByRole('link', { name: /^Alerts/ }).first().click();
  await expect(page).toHaveURL(/\/alerts/);
  const row = page.locator('tbody tr').filter({ hasText: 'M1' }).filter({ has: page.getByRole('button', { name: 'Acknowledge' }) }).first();
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'Acknowledge' }).click();
  await page.getByRole('button', { name: 'Acknowledged', exact: true }).click();
  await expect(page.locator('tbody tr').filter({ hasText: 'M1' }).first()).toBeVisible();

  // Reset (replace part) → every open alert of M1 resolved
  await page.goto(`/machines/${id}/settings`);
  await page.locator('.sim-card').getByRole('button', { name: 'Reset (replace part)' }).click();
  await confirmDialog(page, 'Replace part');
  await expect(page.locator('.sim-card').getByText('✓ Part replaced')).toBeVisible();
  await expect(page.locator('.page-header .badge', { hasText: 'Normal' })).toBeVisible();
  await expect
    .poll(async () => ((await (await page.request.get(`/api/alerts?machineId=${id}&status=active,acknowledged`)).json()) as unknown[]).length, { timeout: 30_000 })
    .toBe(0);

  expect(errors).toEqual([]);
});
