/**
 * Free photo -> 3D generation on the user's own NVIDIA GPU (twin-gen/, Hunyuan3D-2mini).
 *
 *   GET  {url}/health                 -> {ok, gpu, busy, inputs}
 *   POST {url}/jobs {image, prompt}   -> {id}
 *   GET  {url}/jobs/{id}              -> {state queued|running|done|failed, progress, message}
 *   GET  {url}/jobs/{id}/model.glb
 */
import type { GeneratorInput, GeneratorProgress } from './meshy';

export interface LocalHealth {
  ok: boolean;
  gpu: string | null;
  busy: boolean;
  inputs: string[];
}

export interface LocalOptions {
  url: string;
  pollMs?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

/** Is the local generator running? (short timeout: called when the Settings tab opens) */
export async function localHealth(url: string, fetchImpl: typeof fetch = fetch): Promise<LocalHealth | null> {
  try {
    const r = await fetchImpl(`${url.replace(/\/$/, '')}/health`, { signal: AbortSignal.timeout(1500) });
    if (!r.ok) return null;
    const h = (await r.json()) as LocalHealth;
    return h.ok ? h : null;
  } catch {
    return null;
  }
}

export async function generateWithLocal(input: GeneratorInput, opts: LocalOptions, onProgress: (p: GeneratorProgress) => void): Promise<Buffer> {
  const base = opts.url.replace(/\/$/, '');
  const f = opts.fetchImpl ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  if (!input.image?.startsWith('data:image/')) throw new Error('the local generator works from a photo: add a photo of the machine');

  onProgress({ progress: 0, message: 'Sending the photo to your GPU…' });
  let res: Response;
  try {
    res = await f(`${base}/jobs`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ image: input.image, prompt: input.prompt }) });
  } catch {
    throw new Error(`the local generator is not running at ${base} (start it with npm run twin-gen)`);
  }
  const created = (await res.json().catch(() => ({}))) as { id?: string; detail?: string };
  if (!res.ok || !created.id) throw new Error(`local generator: ${created.detail ?? res.statusText}`);

  const deadline = Date.now() + (opts.timeoutMs ?? 30 * 60_000);
  for (;;) {
    await sleep(opts.pollMs ?? 2000);
    const r = await f(`${base}/jobs/${created.id}`).catch(() => null);
    if (!r) throw new Error('lost the connection to the local generator');
    const j = (await r.json().catch(() => ({}))) as { state?: string; progress?: number; message?: string; detail?: string };
    if (!r.ok) throw new Error(`local generator: ${j.detail ?? r.statusText}`);
    if (j.state === 'done') {
      onProgress({ progress: 99, message: 'Saving the model…' });
      const g = await f(`${base}/jobs/${created.id}/model.glb`);
      if (!g.ok) throw new Error(`downloading the model failed: ${g.status}`);
      return Buffer.from(await g.arrayBuffer());
    }
    if (j.state === 'failed') throw new Error(j.message || 'generation failed');
    onProgress({ progress: Math.min(98, j.progress ?? 0), message: j.message ?? 'Working…' });
    if (Date.now() > deadline) throw new Error('the local generator took too long');
  }
}
