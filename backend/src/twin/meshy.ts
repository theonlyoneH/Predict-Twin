/**
 * Text/image -> 3D model through the Meshy API (https://docs.meshy.ai/api/text-to-3d, v2).
 *
 *   POST {base}/openapi/v2/text-to-3d   { prompt, ... }      -> task object, id in `id`
 *   POST {base}/openapi/v2/image-to-3d  { image_url, ... }   -> task object (image_url may be a data: URI)
 *   GET  {base}/openapi/v2/tasks/{id}                        -> status PENDING | IN_PROGRESS | SUCCEEDED | FAILED | CANCELED,
 *                                                               progress 0-100, output.model_urls.glb, task_error.message
 *
 * Needs MESHY_API_KEY (paid plan). The GLB is downloaded as soon as the task succeeds (the URL is signed and expires).
 */

export interface GeneratorInput {
  prompt?: string;
  /** data:image/png;base64,... or an https URL */
  image?: string;
}

export interface GeneratorProgress {
  progress: number;
  message: string;
}

export interface MeshyOptions {
  apiKey: string;
  baseUrl?: string;
  aiModel?: string;
  textureModel?: string;
  pollMs?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

interface MeshyTask {
  id: string;
  status: 'PENDING' | 'IN_PROGRESS' | 'SUCCEEDED' | 'FAILED' | 'CANCELED';
  progress?: number;
  output?: { model_urls?: Record<string, string> } | null;
  task_error?: { message?: string } | null;
}

/** Turn a short machine description into a prompt that gives a clean, single-object product model. */
export function machinePrompt(prompt: string): string {
  const p = prompt.trim().replace(/\s+/g, ' ');
  return `${p}. Single industrial object, realistic proportions, product model, clean geometry, neutral studio lighting`.slice(0, 780);
}

export async function generateWithMeshy(input: GeneratorInput, opts: MeshyOptions, onProgress: (p: GeneratorProgress) => void): Promise<Buffer> {
  const base = (opts.baseUrl ?? 'https://api.meshy.ai').replace(/\/$/, '');
  const f = opts.fetchImpl ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const headers = { Authorization: `Bearer ${opts.apiKey}`, 'Content-Type': 'application/json' };
  const common = {
    ai_model: opts.aiModel ?? 'latest',
    should_texture: true,
    texture_model: opts.textureModel ?? 'meshy-6-lite',
    should_remesh: true,
    target_polycount: 30000,
    target_formats: ['glb'],
  };

  let path: string;
  let body: Record<string, unknown>;
  if (input.image) {
    if (!/^(data:image\/(png|jpe?g|webp);base64,|https:\/\/)/i.test(input.image)) throw new Error('image must be a PNG/JPEG/WebP data URI or an https URL');
    path = '/openapi/v2/image-to-3d';
    body = { ...common, image_url: input.image, ...(input.prompt ? { texture_prompt: input.prompt.slice(0, 780) } : {}) };
  } else if (input.prompt?.trim()) {
    path = '/openapi/v2/text-to-3d';
    body = { ...common, prompt: machinePrompt(input.prompt) };
  } else throw new Error('give a description or a photo');

  onProgress({ progress: 0, message: 'Sending to Meshy…' });
  const res = await f(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
  const created = (await res.json().catch(() => ({}))) as Partial<MeshyTask> & { result?: string; message?: string };
  if (!res.ok) throw new Error(`Meshy refused the request (${res.status}): ${created.message ?? res.statusText}`);
  const id = created.id ?? created.result;
  if (!id) throw new Error('Meshy did not return a task id');

  const deadline = Date.now() + (opts.timeoutMs ?? 20 * 60_000);
  for (;;) {
    await sleep(opts.pollMs ?? 5000);
    const r = await f(`${base}/openapi/v2/tasks/${encodeURIComponent(id)}`, { headers });
    const t = (await r.json().catch(() => ({}))) as MeshyTask & { message?: string };
    if (!r.ok) throw new Error(`Meshy task ${id}: ${r.status} ${t.message ?? r.statusText}`);
    if (t.status === 'SUCCEEDED') {
      const url = t.output?.model_urls?.glb;
      if (!url) throw new Error('Meshy finished but returned no GLB');
      onProgress({ progress: 99, message: 'Downloading the model…' });
      const g = await f(url);
      if (!g.ok) throw new Error(`downloading the model failed: ${g.status}`);
      return Buffer.from(await g.arrayBuffer());
    }
    if (t.status === 'FAILED' || t.status === 'CANCELED') throw new Error(`Meshy: ${t.task_error?.message || t.status.toLowerCase()}`);
    onProgress({ progress: Math.min(98, t.progress ?? 0), message: t.status === 'PENDING' ? 'Queued at Meshy…' : 'Generating the 3D model…' });
    if (Date.now() > deadline) throw new Error('Meshy took too long (task still running; try again later)');
  }
}
