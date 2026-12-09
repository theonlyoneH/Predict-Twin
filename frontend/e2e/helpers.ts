import { expect, type Page } from '@playwright/test';

/** Signs in when the app shows the login form (Docker stack); local `npm run dev` runs without login. */
export async function signIn(page: Page, path = '/') {
  await page.goto(path);
  const form = page.getByRole('button', { name: 'Sign in' });
  const shell = page.locator('.shell');
  await expect(form.or(shell)).toBeVisible();
  if (await form.isVisible()) {
    const user = process.env.E2E_USER;
    const password = process.env.E2E_PASSWORD;
    if (!user || !password) throw new Error('Login is on: set E2E_USER and E2E_PASSWORD');
    await page.getByLabel('User name').fill(user);
    await page.getByLabel('Password').fill(password);
    await form.click();
    await expect(shell).toBeVisible();
  }
}

/** Machine id by name, from the fleet API (uses the page's session cookie). */
export async function machineId(page: Page, name: string): Promise<number> {
  const r = await page.request.get('/api/fleet');
  expect(r.ok()).toBeTruthy();
  const m = ((await r.json()) as { id: number; name: string }[]).find((x) => x.name === name);
  if (!m) throw new Error(`no machine named ${name}`);
  return m.id;
}

/** Answers the app's own confirm dialog. */
export async function confirmDialog(page: Page, label: string | RegExp) {
  const dlg = page.getByRole('alertdialog');
  await expect(dlg).toBeVisible();
  await dlg.getByRole('button', { name: label }).click();
  await expect(dlg).toBeHidden();
}

/**
 * A minimal valid .glb: two touching unit boxes as separate named nodes ("Motor" left, "Pump" right),
 * so the upload and "Place on model" steps have something to click and to link to.
 */
export function tinyGlb(): Buffer {
  const box = (cx: number) => {
    const p: number[] = [];
    for (const z of [-0.5, 0.5]) for (const y of [-0.5, 0.5]) for (const x of [-0.5, 0.5]) p.push(cx + x, y, z);
    return p;
  };
  // 12 triangles over the 8 corners (index = x + 2y + 4z)
  const idx = [0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5];
  const posA = new Float32Array(box(-0.5));
  const posB = new Float32Array(box(0.5));
  const ind = new Uint16Array(idx);
  const parts = [Buffer.from(posA.buffer), Buffer.from(posB.buffer), Buffer.from(ind.buffer)];
  const bin = Buffer.concat(parts);
  const minmax = (a: Float32Array) => {
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < a.length; i++) {
      min[i % 3] = Math.min(min[i % 3], a[i]);
      max[i % 3] = Math.max(max[i % 3], a[i]);
    }
    return { min, max };
  };
  const gltf = {
    asset: { version: '2.0', generator: 'predict-twin e2e' },
    scene: 0,
    scenes: [{ nodes: [0, 1] }],
    nodes: [
      { name: 'Motor', mesh: 0 },
      { name: 'Pump', mesh: 1 },
    ],
    materials: [{ name: 'grey', pbrMetallicRoughness: { baseColorFactor: [0.6, 0.6, 0.65, 1], metallicFactor: 0.2, roughnessFactor: 0.7 } }],
    meshes: [
      { name: 'Motor', primitives: [{ attributes: { POSITION: 0 }, indices: 2, material: 0 }] },
      { name: 'Pump', primitives: [{ attributes: { POSITION: 1 }, indices: 2, material: 0 }] },
    ],
    buffers: [{ byteLength: bin.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 96, target: 34962 },
      { buffer: 0, byteOffset: 96, byteLength: 96, target: 34962 },
      { buffer: 0, byteOffset: 192, byteLength: 72, target: 34963 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 8, type: 'VEC3', ...minmax(posA) },
      { bufferView: 1, componentType: 5126, count: 8, type: 'VEC3', ...minmax(posB) },
      { bufferView: 2, componentType: 5123, count: 36, type: 'SCALAR' },
    ],
  };
  const pad = (b: Buffer, fill: number) => (b.length % 4 ? Buffer.concat([b, Buffer.alloc(4 - (b.length % 4), fill)]) : b);
  const json = pad(Buffer.from(JSON.stringify(gltf)), 0x20);
  const binP = pad(bin, 0);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + json.length + 8 + binP.length, 8);
  const chunk = (data: Buffer, type: number) => {
    const h = Buffer.alloc(8);
    h.writeUInt32LE(data.length, 0);
    h.writeUInt32LE(type, 4);
    return Buffer.concat([h, data]);
  };
  return Buffer.concat([header, chunk(json, 0x4e4f534a), chunk(binP, 0x004e4942)]);
}
