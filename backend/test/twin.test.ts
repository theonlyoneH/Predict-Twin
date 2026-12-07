import { describe, expect, it } from 'vitest';
import { ValidationError } from '../src/devices/store';
import { generateWithLocal, localHealth } from '../src/twin/local';
import { generateWithMeshy } from '../src/twin/meshy';
import { autoParts, autoSpec, classifySensor, isGlb, reconcileSpec, validateParts } from '../src/twin/spec';

const S = (key: string, label: string, unit = '', kind: 'analog' | 'flag' = 'analog', twinPart: string | null = null) => ({ key, label, unit, kind, twinPart });

describe('automatic twin parts', () => {
  it('classifies sensors by key, label and unit', () => {
    expect(classifySensor(S('t1', 'Winding temperature', '°C')).id).toBe('thermal');
    expect(classifySensor(S('v_rms', 'Velocity RMS', 'mm/s')).id).toBe('bearing');
    expect(classifySensor(S('speed', 'Speed', 'rpm')).id).toBe('drive');
    expect(classifySensor(S('p_out', 'Outlet pressure', 'bar')).id).toBe('fluid');
    expect(classifySensor(S('i', 'Motor current', 'A')).id).toBe('electrical');
    expect(classifySensor(S('rh', 'Humidity', '%RH')).id).toBe('environment');
    expect(classifySensor(S('fault', 'Fault', '', 'flag')).id).toBe('controller');
    expect(classifySensor(S('x', 'Mystery', 'zz')).id).toBe('other');
  });

  it('groups by twinPart first and keeps placements when regenerated', () => {
    const sensors = [S('a', 'Temp', '°C'), S('b', 'Vibration', 'mm/s'), S('c', 'Lens signal', '%', 'analog', 'optics')];
    const parts = autoParts(sensors);
    expect(parts.map((p) => p.id).sort()).toEqual(['bearing', 'optics', 'thermal']);
    expect(parts.find((p) => p.id === 'optics')!.name).toBe('Optics');
    const placed = parts.map((p) => (p.id === 'thermal' ? { ...p, anchor: [1, 2, 3] as [number, number, number], name: 'Windings' } : p));
    const again = autoParts([...sensors, S('d', 'Body temp', '°C')], placed);
    const th = again.find((p) => p.id === 'thermal')!;
    expect(th.sensors).toEqual(['a', 'd']);
    expect(th.anchor).toEqual([1, 2, 3]);
    expect(th.name).toBe('Windings');
  });

  it('custom specs keep their parts, drop removed sensors and file new ones', () => {
    const spec = { ...autoSpec([S('a', 'Temp', '°C')]), parts_mode: 'custom' as const };
    spec.parts[0] = { ...spec.parts[0], id: 'head', name: 'Print head' };
    const out = reconcileSpec(spec, [S('b', 'Supply', 'V')]);
    expect(out.parts.find((p) => p.id === 'head')!.sensors).toEqual([]);
    expect(out.parts.find((p) => p.id === 'electrical')!.sensors).toEqual(['b']);
  });

  it('validates edited parts', () => {
    const sensors = [S('a', 'Temp', '°C')];
    expect(validateParts([{ id: 'p1', name: 'Head', kind: 'thermal', sensors: ['a'], anchor: [0, 1, 0] }], sensors)[0]).toMatchObject({ id: 'p1', anchor: [0, 1, 0] });
    expect(() => validateParts([{ id: 'p1', name: 'Head', sensors: ['zz'] }], sensors)).toThrow(ValidationError);
    expect(() => validateParts([{ id: 'Bad id', name: 'x' }], sensors)).toThrow(ValidationError);
    expect(() => validateParts([{ id: 'a', name: 'x' }, { id: 'a', name: 'y' }], sensors)).toThrow(/twice/);
    expect(() => validateParts([{ id: 'a', name: 'x', anchor: [1, 2] }], sensors)).toThrow(/anchor/);
  });

  it('recognises GLB files', () => {
    const h = Buffer.alloc(20);
    h.write('glTF', 0, 'ascii');
    h.writeUInt32LE(2, 4);
    expect(isGlb(h)).toBe(true);
    expect(isGlb(Buffer.from('{"asset":{}}'.padEnd(20)))).toBe(false);
  });
});

describe('Meshy generator', () => {
  const glb = Buffer.from('glTF-fake-model');
  const fakeFetch = (statuses: string[]) => {
    const calls: { url: string; body?: unknown }[] = [];
    let i = 0;
    const f = (async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
      if (url.endsWith('/openapi/v2/text-to-3d') || url.endsWith('/openapi/v2/image-to-3d')) return json({ id: 'task-1', status: 'PENDING' }, 202);
      if (url.includes('/openapi/v2/tasks/task-1')) {
        const status = statuses[Math.min(i++, statuses.length - 1)];
        return json({ id: 'task-1', status, progress: 40, output: status === 'SUCCEEDED' ? { model_urls: { glb: 'https://cdn.example/m.glb' } } : null, task_error: status === 'FAILED' ? { message: 'image_too_complex' } : null });
      }
      if (url === 'https://cdn.example/m.glb') return new Response(glb);
      return json({ message: 'nope' }, 404);
    }) as unknown as typeof fetch;
    return { f, calls };
  };
  const opts = (f: typeof fetch) => ({ apiKey: 'k', fetchImpl: f, sleep: async () => {} });

  it('text -> polls the task -> downloads the GLB', async () => {
    const { f, calls } = fakeFetch(['PENDING', 'IN_PROGRESS', 'SUCCEEDED']);
    const progress: number[] = [];
    const out = await generateWithMeshy({ prompt: 'centrifugal water pump' }, opts(f), (p) => progress.push(p.progress));
    expect(out.equals(glb)).toBe(true);
    expect(calls[0].url).toBe('https://api.meshy.ai/openapi/v2/text-to-3d');
    expect(calls[0].body).toMatchObject({ should_texture: true, target_formats: ['glb'] });
    expect((calls[0].body as { prompt: string }).prompt).toMatch(/^centrifugal water pump\./);
    expect(progress.at(-1)).toBe(99);
  });

  it('photo -> image-to-3d with the data URI', async () => {
    const { f, calls } = fakeFetch(['SUCCEEDED']);
    await generateWithMeshy({ image: 'data:image/png;base64,AAAA' }, opts(f), () => {});
    expect(calls[0].url).toBe('https://api.meshy.ai/openapi/v2/image-to-3d');
    expect(calls[0].body).toMatchObject({ image_url: 'data:image/png;base64,AAAA' });
  });

  it('reports failures', async () => {
    const { f } = fakeFetch(['IN_PROGRESS', 'FAILED']);
    await expect(generateWithMeshy({ prompt: 'x' }, opts(f), () => {})).rejects.toThrow(/image_too_complex/);
    await expect(generateWithMeshy({ image: 'file:///etc/passwd' }, opts(f), () => {})).rejects.toThrow(/data URI/);
  });
});

describe('local GPU generator', () => {
  const glb = Buffer.from('glTF-local');
  const fake = (states: { state: string; progress?: number; message?: string }[]) => {
    const urls: string[] = [];
    let i = 0;
    const f = (async (url: string) => {
      urls.push(url);
      const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
      if (url.endsWith('/health')) return json({ ok: true, gpu: 'RTX', busy: false, inputs: ['image'] });
      if (url.endsWith('/jobs')) return json({ id: 'j1' }, 202);
      if (url.endsWith('/jobs/j1')) return json(states[Math.min(i++, states.length - 1)]);
      if (url.endsWith('/jobs/j1/model.glb')) return new Response(glb);
      return json({ detail: 'nope' }, 404);
    }) as unknown as typeof fetch;
    return { f, urls };
  };
  const opts = (f: typeof fetch) => ({ url: 'http://gpu:8100/', fetchImpl: f, sleep: async () => {} });

  it('photo -> job -> GLB', async () => {
    const { f, urls } = fake([{ state: 'queued' }, { state: 'running', progress: 40 }, { state: 'done' }]);
    const seen: number[] = [];
    const out = await generateWithLocal({ image: 'data:image/jpeg;base64,AAAA' }, opts(f), (p) => seen.push(p.progress));
    expect(out.equals(glb)).toBe(true);
    expect(urls[0]).toBe('http://gpu:8100/jobs');
    expect(seen).toContain(40);
  });

  it('text only -> job with the prompt', async () => {
    const { f, urls } = fake([{ state: 'done' }]);
    const out = await generateWithLocal({ prompt: 'centrifugal pump with motor' }, opts(f), () => {});
    expect(out.equals(glb)).toBe(true);
    expect(urls[0]).toBe('http://gpu:8100/jobs');
  });

  it('needs a photo or a description and reports failures', async () => {
    const { f } = fake([{ state: 'failed', message: 'Out of GPU memory' }]);
    await expect(generateWithLocal({ prompt: '  ' }, opts(f), () => {})).rejects.toThrow(/describe the machine or add a photo/);
    await expect(generateWithLocal({ image: 'data:image/png;base64,AA' }, opts(f), () => {})).rejects.toThrow(/GPU memory/);
  });

  it('health is null when the service is down', async () => {
    const down = (async () => {
      throw new Error('ECONNREFUSED');
    }) as unknown as typeof fetch;
    expect(await localHealth('http://gpu:8100', down)).toBeNull();
    expect((await localHealth('http://gpu:8100', fake([]).f))?.gpu).toBe('RTX');
  });
});
