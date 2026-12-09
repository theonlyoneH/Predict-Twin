import { expect, test, type Page } from '@playwright/test';
import { confirmDialog, signIn, tinyGlb } from './helpers';

const SKIP_GENERATE = !!process.env.E2E_SKIP_GENERATE;
/** The simulator as the backend sees it: localhost for `npm run dev`, opc.tcp://simulator:4840/… inside Docker. */
const OPC_ENDPOINT = process.env.E2E_OPC_ENDPOINT ?? 'opc.tcp://localhost:4840/UA/PredictTwin';

/** Wait until the twin builder's generation job is over and check it succeeded. */
async function waitForGeneration(page: Page) {
  const builder = page.locator('.twin-builder');
  await expect(builder.getByRole('button', { name: 'Generating…' })).toBeVisible();
  await expect(builder.getByRole('button', { name: 'Generate a new model' })).toBeVisible({ timeout: 6 * 60_000 });
  await expect(builder.locator('.banner')).toContainText('3D model generated');
}

/** Click a point on the 3D stage; retries a little to the side if the ray misses the model. */
async function placeOnModel(page: Page, part: number, xs: number[]) {
  const builder = page.locator('.twin-builder');
  const item = builder.locator('.twin-part').nth(part);
  const stage = builder.locator('.twin-builder-stage canvas');
  for (const fx of xs) {
    await item.getByRole('button', { name: /Place on model|Move marker/ }).click();
    await expect(builder.locator('.placing-badge')).toBeVisible();
    const box = (await stage.boundingBox())!;
    await page.mouse.click(box.x + box.width * fx, box.y + box.height * 0.5);
    if (await item.getByText(/✓ placed/).isVisible({ timeout: 2000 }).catch(() => false)) return;
    await page.keyboard.press('Escape');
  }
  throw new Error(`could not place part ${part} on the model`);
}

/**
 * Add machine → Custom → new connection with Sign & encrypt → Test connection → sensors → Create → twin step:
 * auto twin, upload .glb, generate with AI (text, then photo), place two parts → Finish → fleet card shows the
 * preview. Deletes the machine and its connection at the end.
 */
test('add a custom machine and build its twin', async ({ page }) => {
  test.setTimeout(15 * 60_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`${e.message}: ${e.stack ?? ''}`));
  const name = `E2E${Date.now() % 100000}`;
  const connName = `${name} connection`;

  await signIn(page);
  // leftovers of an earlier failed run
  for (const m of (await (await page.request.get('/api/fleet')).json()) as { id: number; name: string }[])
    if (/^E2E\d+$/.test(m.name)) await page.request.delete(`/api/machines/${m.id}`);
  for (const c of (await (await page.request.get('/api/connections')).json()) as { id: number; name: string }[])
    if (/^E2E\d+ connection$/.test(c.name)) await page.request.delete(`/api/connections/${c.id}`);

  await page.getByRole('link', { name: '+ Add machine' }).click();
  await expect(page).toHaveURL(/\/machines\/new$/);
  await page.locator('.profile-card').filter({ hasText: 'Custom machine' }).click();

  // step 2: name and a new secure connection
  await page.getByLabel('Machine name *').fill(name);
  await page.getByLabel('Location').fill('E2E bench');
  await page.getByRole('radio', { name: 'New connection…' }).check();
  await page.getByLabel('Connection name').fill(connName);
  await page.getByLabel('Endpoint URL').fill(OPC_ENDPOINT);
  await page.getByRole('combobox', { name: /^Security(?! policy)/ }).selectOption({ label: 'Sign & encrypt (recommended)' });
  await expect(page.getByLabel('Security policy')).toHaveValue('Basic256Sha256');
  await page.getByRole('button', { name: 'Test connection' }).click();
  await expect(page.getByText(/^✓ Connected\./)).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Next: sensors' }).click();

  // step 3: two sensors by hand (M1's values on the simulator)
  await expect(page.getByRole('heading', { name: /Sensors \(0\)/ })).toBeVisible();
  for (const [label, node] of [
    ['Temperature', 'ns=1;s=M1.Temperature'],
    ['Vibration', 'ns=1;s=M1.Vibration'],
  ]) {
    await page.getByRole('button', { name: '+ Add sensor' }).click();
    const row = page.locator('table.sensor-edit tbody tr').last();
    await row.getByLabel('Label').fill(label);
    await row.getByLabel('Key').fill(label.toLowerCase());
    await row.getByLabel('NodeId').fill(node);
  }
  await page.getByRole('button', { name: 'Next: review' }).click();
  await expect(page.locator('.details')).toContainText(name);
  await page.getByRole('button', { name: 'Create machine' }).click();

  // step 5: twin
  await expect(page.getByText(`✓ ${name} was created`)).toBeVisible({ timeout: 30_000 });
  const builder = page.locator('.twin-builder');
  await expect(builder).toBeVisible();
  if (await builder.getByRole('button', { name: 'Build my own twin' }).isVisible()) await builder.getByRole('button', { name: 'Build my own twin' }).click();
  await expect(builder.getByRole('button', { name: 'From sensors', exact: true })).toBeVisible();
  await builder.getByRole('button', { name: 'From sensors', exact: true }).click();
  await expect(builder.getByText('✓ In use')).toBeVisible();
  await expect(builder.locator('.twin-builder-stage canvas')).toBeVisible();

  await builder.getByRole('button', { name: 'Upload 3D model', exact: true }).click();
  await builder.locator('input[type=file][accept*=".glb"]').setInputFiles({ name: 'e2e-two-boxes.glb', mimeType: 'model/gltf-binary', buffer: tinyGlb() });
  await expect(builder.locator('.banner')).toContainText('e2e-two-boxes.glb attached');
  await expect(builder.getByRole('button', { name: 'Replace .glb…' })).toBeVisible();

  if (!SKIP_GENERATE) {
    await builder.getByRole('button', { name: 'Generate with AI', exact: true }).click();
    await builder.locator('textarea').fill('small industrial electric motor with a cooling fan on a steel base');
    await builder.getByRole('button', { name: 'Generate a new model' }).click();
    await waitForGeneration(page);

    // photo → 3D: a screenshot of the model just generated stands in for a photo of the machine
    await page.waitForTimeout(2000);
    const photo = await builder.locator('.twin-builder-stage').screenshot();
    await builder.locator('input[type=file][accept*="image/png"]').setInputFiles({ name: 'e2e-photo.png', mimeType: 'image/png', buffer: photo });
    await expect(builder.locator('.photo-chip')).toContainText('e2e-photo.png');
    await builder.getByRole('button', { name: 'Generate a new model' }).click();
    await waitForGeneration(page);
  }

  // place two parts and save
  await expect(builder.locator('.twin-part')).toHaveCount(2);
  await placeOnModel(page, 0, [0.42, 0.5, 0.35, 0.6]);
  await placeOnModel(page, 1, [0.58, 0.5, 0.65, 0.4]);
  await builder.getByRole('button', { name: 'Save twin' }).click();
  await expect(builder.locator('.banner')).toContainText('Twin saved');

  await page.getByRole('button', { name: 'Finish' }).click();
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();

  // fleet card shows the stored preview picture
  await page.locator('.sidebar').getByRole('link', { name: 'Fleet' }).click();
  const card = page.locator('.fleet-card').filter({ has: page.locator('.fleet-name', { hasText: name }) });
  const img = card.locator('.fleet-thumb-img img');
  await expect(img).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
  await expect(card.locator('.thumb-part')).toHaveCount(2);

  // clean up through the UI: delete the machine, then its connection
  await card.getByRole('button', { name: `Open ${name}` }).click();
  await page.getByRole('link', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Delete…' }).click();
  await confirmDialog(page, 'Delete machine');
  await expect(page).toHaveURL(/\/machines$/);
  const conn = page.locator('tr').filter({ hasText: connName });
  await conn.getByRole('button', { name: 'Delete' }).click();
  await confirmDialog(page, 'Delete');
  await expect(conn).toHaveCount(0);

  expect(errors).toEqual([]);
});
