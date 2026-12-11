/**
 * Twin pipeline: keeps every machine's generated twin in line with its sensors, stores 3D model files, runs
 * text/image-to-3D jobs, and exposes it all under /api/machines/:id/twin.
 *
 *   sensors ──auto──▶ parts (classified by key/label/unit or twinPart) ──▶ procedural 3D twin (works offline)
 *   .glb upload (any generator / CAD export) ─┐
 *   text or photo ──Meshy API──▶ .glb ────────┴──▶ model + parts placed on it (click to place, meshes tinted)
 */
import { existsSync } from 'node:fs';
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import express, { type Router } from 'express';
import { config } from '../config';
import { getMachineConfig, getProfile, listMachineConfigs, saveTwin, ValidationError } from '../devices/store';
import type { MachineConfig } from '../devices/types';
import type { Machine } from '../models';
import { HttpError, wrap } from '../routes/util';
import { generateWithLocal, localHealth, type LocalHealth } from './local';
import { generateWithMeshy, type GeneratorInput } from './meshy';
import { autoSpec, isGlb, reconcileSpec, validateParts, type TwinSpec } from './spec';

/** Built-in 3D twins; any other value gets a generated twin. */
export const BUILTIN_TWINS = ['pump', 'pi', 'pcb', 'laser', 'level'];

export interface TwinJob {
  state: 'running' | 'done' | 'failed';
  generator: string;
  label: string;
  progress: number;
  message: string;
  startedAt: string;
  finishedAt?: string;
}

export class TwinService {
  private jobs = new Map<number, TwinJob>();

  constructor(private readonly onChanged: (machineId: number) => void = () => {}) {}

  /** Which generators can be used right now (the local GPU service is checked live). */
  async generators(): Promise<{ meshy: boolean; local: LocalHealth | null }> {
    return { meshy: !!config.meshyApiKey, local: await localHealth(config.localGenUrl) };
  }

  /** Make the stored twin follow the sensor list (call after a machine is created or edited). */
  async sync(machineId: number): Promise<void> {
    const m = await getMachineConfig(machineId);
    if (!m) return;
    const builtin = BUILTIN_TWINS.includes(m.twin);
    if (builtin && !m.twinSpec) return;
    await saveTwin(m.id, builtin ? m.twin : 'generated', reconcileSpec(m.twinSpec, m.sensors));
  }

  /** On start: every machine without a built-in twin gets a generated one. */
  async ensureAll(): Promise<number> {
    let n = 0;
    for (const m of await listMachineConfigs()) {
      if (BUILTIN_TWINS.includes(m.twin) || (m.twin === 'generated' && m.twinSpec)) continue;
      await saveTwin(m.id, 'generated', reconcileSpec(m.twinSpec, m.sensors));
      n++;
    }
    return n;
  }

  private dir(machineId: number) {
    return join(config.twinDir, String(machineId));
  }

  modelPath(m: MachineConfig): string | null {
    const f = m.twinSpec?.model?.file;
    if (!f || !/^[\w.-]+\.glb$/.test(f)) return null;
    const p = join(this.dir(m.id), f);
    return existsSync(p) ? p : null;
  }

  /** Save a GLB as the machine's twin model (replacing the previous one) and switch the machine to it. */
  async attachModel(machineId: number, glb: Buffer, source: string, label: string): Promise<TwinSpec> {
    if (!isGlb(glb)) throw new ValidationError('not a binary glTF (.glb) file; export or convert the model to .glb');
    const m = await getMachineConfig(machineId);
    if (!m) throw new HttpError(404, 'machine not found');
    const dir = this.dir(machineId);
    await mkdir(dir, { recursive: true });
    const file = `${Date.now()}.glb`;
    await writeFile(join(dir, file), glb);
    for (const f of await readdir(dir)) if (f !== file) await rm(join(dir, f), { force: true });
    const base = reconcileSpec(m.twinSpec, m.sensors);
    const spec: TwinSpec = {
      ...base,
      // anchors and mesh links belonged to the old model
      parts: base.parts.map((p) => ({ ...p, anchor: null, nodes: [] })),
      model: { file, source, label: label.slice(0, 200), bytes: glb.length, createdAt: new Date().toISOString() },
      updatedAt: new Date().toISOString(),
    };
    await saveTwin(machineId, 'generated', spec);
    this.onChanged(machineId);
    return spec;
  }

  /** Store a rendered preview of the current model (PNG or WebP data URL, max 400 kB) for the fleet cards. */
  async saveThumbnail(machineId: number, dataUrl: unknown): Promise<TwinSpec> {
    const m = await getMachineConfig(machineId);
    if (!m?.twinSpec?.model) throw new HttpError(409, 'this twin has no 3D model');
    const match = typeof dataUrl === 'string' ? /^data:image\/(png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl) : null;
    if (!match) throw new ValidationError('send the preview as a PNG or WebP data URL');
    const buf = Buffer.from(match[2], 'base64');
    if (buf.length > 400_000) throw new ValidationError('preview too large (max 400 kB)');
    const isPng = buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const isWebp = buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP';
    if (!(match[1] === 'png' ? isPng : isWebp)) throw new ValidationError('the preview is not a valid image');
    const model = m.twinSpec.model;
    // named after the model file: a new model (whose attach deletes every other file) needs a new preview
    const thumb = `thumb-${model.file.replace(/\.glb$/, '')}.${match[1]}`;
    await mkdir(this.dir(machineId), { recursive: true });
    await writeFile(join(this.dir(machineId), thumb), buf);
    const spec: TwinSpec = { ...m.twinSpec, model: { ...model, thumb } };
    await saveTwin(machineId, m.twin, spec);
    this.onChanged(machineId);
    return spec;
  }

  thumbnailPath(m: MachineConfig): string | null {
    const f = m.twinSpec?.model?.thumb;
    if (!f || !/^thumb-[\w.-]+\.(png|webp)$/.test(f)) return null;
    const p = join(this.dir(m.id), f);
    return existsSync(p) ? p : null;
  }

  async removeModel(machineId: number): Promise<void> {
    const m = await getMachineConfig(machineId);
    if (!m?.twinSpec) return;
    await rm(this.dir(machineId), { recursive: true, force: true });
    await saveTwin(machineId, m.twin, { ...m.twinSpec, model: null, parts: m.twinSpec.parts.map((p) => ({ ...p, anchor: null, nodes: [] })), updatedAt: new Date().toISOString() });
    this.onChanged(machineId);
  }

  async deleteFiles(machineId: number): Promise<void> {
    await rm(this.dir(machineId), { recursive: true, force: true });
  }

  job(machineId: number): TwinJob | null {
    return this.jobs.get(machineId) ?? null;
  }

  /** Start a text/image-to-3D job; the model is attached when it finishes. */
  startGeneration(machineId: number, input: GeneratorInput, generator: 'local' | 'meshy'): TwinJob {
    if (generator === 'meshy' && !config.meshyApiKey) throw new HttpError(501, 'Meshy is not configured: set MESHY_API_KEY in backend/.env');
    if (this.jobs.get(machineId)?.state === 'running') throw new HttpError(409, 'a model is already being generated for this machine');
    const label = input.prompt?.trim() || 'photo';
    const job: TwinJob = { state: 'running', generator, label, progress: 0, message: 'Starting…', startedAt: new Date().toISOString() };
    this.jobs.set(machineId, job);
    const onProgress = (p: { progress: number; message: string }) => Object.assign(job, p);
    const run =
      generator === 'local'
        ? generateWithLocal(input, { url: config.localGenUrl }, onProgress)
        : generateWithMeshy(input, { apiKey: config.meshyApiKey!, baseUrl: config.meshyBaseUrl, aiModel: config.meshyAiModel, textureModel: config.meshyTextureModel }, onProgress);
    run
      .then((glb) => this.attachModel(machineId, glb, generator, input.image ? `photo${input.prompt ? `: ${input.prompt}` : ''}` : label))
      .then(() => Object.assign(job, { state: 'done', progress: 100, message: 'Model ready', finishedAt: new Date().toISOString() }))
      .catch((err: Error) => {
        console.error(`[twin] generation for machine ${machineId} failed:`, err.message);
        Object.assign(job, { state: 'failed', message: err.message, finishedAt: new Date().toISOString() });
      });
    return job;
  }

  /** Routes mounted on the machines router (res.locals.machine is set by its :id param). */
  extend(router: Router): void {
    const cfg = async (res: express.Response) => {
      const m = await getMachineConfig((res.locals.machine as Machine).id);
      if (!m) throw new HttpError(404, 'machine not found');
      return m;
    };
    const view = async (m: MachineConfig) => ({
      twin: m.twin,
      builtin: getProfile(m.profile)?.twin ?? null,
      spec: m.twinSpec,
      job: this.job(m.id),
      generators: await this.generators(),
    });

    router.get('/:id/twin', wrap(async (_req, res) => res.json(await view(await cfg(res)))));

    /** Save edited parts (names, sensors, anchors, mesh links). */
    router.put(
      '/:id/twin',
      wrap(async (req, res) => {
        const m = await cfg(res);
        const parts = validateParts(req.body?.parts, m.sensors);
        const base = m.twinSpec ?? autoSpec(m.sensors);
        await saveTwin(m.id, 'generated', { ...base, parts_mode: 'custom', parts, updatedAt: new Date().toISOString() });
        this.onChanged(m.id);
        res.json(await view((await getMachineConfig(m.id))!));
      }),
    );

    /** Regenerate the parts from the sensor list (keeps the 3D model and placements of parts that still exist). */
    router.post(
      '/:id/twin/auto',
      wrap(async (_req, res) => {
        const m = await cfg(res);
        await saveTwin(m.id, 'generated', autoSpec(m.sensors, m.twinSpec));
        this.onChanged(m.id);
        res.json(await view((await getMachineConfig(m.id))!));
      }),
    );

    /** Switch between the generated twin and the profile's built-in one. */
    router.post(
      '/:id/twin/use',
      wrap(async (req, res) => {
        const m = await cfg(res);
        const builtin = getProfile(m.profile)?.twin;
        if (req.body?.twin === 'builtin') {
          if (!builtin || !BUILTIN_TWINS.includes(builtin)) throw new ValidationError('this machine type has no built-in 3D twin');
          await saveTwin(m.id, builtin, m.twinSpec);
        } else await saveTwin(m.id, 'generated', reconcileSpec(m.twinSpec, m.sensors));
        this.onChanged(m.id);
        res.json(await view((await getMachineConfig(m.id))!));
      }),
    );

    router.post(
      '/:id/twin/model',
      express.raw({ type: () => true, limit: `${config.twinMaxMb}mb` }),
      wrap(async (req, res) => {
        const m = await cfg(res);
        if (!Buffer.isBuffer(req.body) || req.body.length === 0) throw new ValidationError('send the .glb file as the request body');
        const name = String(req.query.name ?? 'model.glb');
        await this.attachModel(m.id, req.body, 'upload', name);
        res.json(await view((await getMachineConfig(m.id))!));
      }),
    );

    router.get(
      '/:id/twin/model',
      wrap(async (_req, res) => {
        const p = this.modelPath(await cfg(res));
        if (!p) throw new HttpError(404, 'this twin has no 3D model');
        res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
        res.type('model/gltf-binary').sendFile(p);
      }),
    );

    router.post(
      '/:id/twin/thumbnail',
      wrap(async (req, res) => {
        const m = await cfg(res);
        await this.saveThumbnail(m.id, req.body?.image);
        res.json(await view((await getMachineConfig(m.id))!));
      }),
    );

    router.get(
      '/:id/twin/thumbnail',
      wrap(async (_req, res) => {
        const p = this.thumbnailPath(await cfg(res));
        if (!p) throw new HttpError(404, 'no preview yet');
        res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
        res.sendFile(p);
      }),
    );

    router.delete(
      '/:id/twin/model',
      wrap(async (_req, res) => {
        const m = await cfg(res);
        await this.removeModel(m.id);
        res.json(await view((await getMachineConfig(m.id))!));
      }),
    );

    /** Text or photo -> 3D model (background job; poll GET /twin for progress). */
    router.post(
      '/:id/twin/generate',
      wrap(async (req, res) => {
        const m = await cfg(res);
        const prompt = req.body?.prompt != null ? String(req.body.prompt).slice(0, 700) : undefined;
        const image = req.body?.image != null ? String(req.body.image) : undefined;
        if (!prompt?.trim() && !image) throw new ValidationError('describe the machine or add a photo');
        const generator = req.body?.generator === 'meshy' ? 'meshy' : 'local';
        this.startGeneration(m.id, { prompt, image }, generator);
        res.status(202).json(await view(m));
      }),
    );
  }
}
