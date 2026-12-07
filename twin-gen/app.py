"""
Local, free 3D generator for Predict-Twin digital twins (photo -> 3D model on your own NVIDIA GPU).

Runs Tencent Hunyuan3D-2mini (shape only, ~6 GB VRAM) behind a small job API the backend polls:

    GET  /health                -> {ok, gpu, vram_gb, loaded, busy}
    POST /jobs  {image, prompt} -> {id}          image: data:image/...;base64,...
    GET  /jobs/{id}             -> {state: queued|running|done|failed, progress 0-100, message}
    GET  /jobs/{id}/model.glb   -> the model (binary glTF)

One GPU worker; jobs run one at a time. The model is downloaded from Hugging Face on first use
(~3.8 GB, cached) and stays loaded.

    npm run twin-gen            (from the repo root)   or   .venv/Scripts/python -m uvicorn app:app --port 8100
"""
from __future__ import annotations

import base64
import io
import os
import queue
import threading
import time
import traceback
import uuid
from dataclasses import dataclass, field

import torch
from fastapi import FastAPI, HTTPException
from fastapi.responses import Response
from PIL import Image
from pydantic import BaseModel

MODEL_REPO = os.environ.get("TWIN_GEN_MODEL", "tencent/Hunyuan3D-2mini")
MODEL_SUBFOLDER = os.environ.get("TWIN_GEN_SUBFOLDER", "hunyuan3d-dit-v2-mini")
STEPS = int(os.environ.get("TWIN_GEN_STEPS", "30"))
OCTREE = int(os.environ.get("TWIN_GEN_OCTREE", "256"))  # 256 is lighter; 380 = finer detail, more VRAM
MAX_FACES = int(os.environ.get("TWIN_GEN_MAX_FACES", "40000"))
KEEP_JOBS = 20

app = FastAPI(title="Predict-Twin local 3D generator")


@dataclass
class Job:
    id: str
    image: Image.Image
    state: str = "queued"
    progress: int = 0
    message: str = "Queued"
    glb: bytes | None = None
    created: float = field(default_factory=time.time)


jobs: dict[str, Job] = {}
work: "queue.Queue[Job]" = queue.Queue()
_pipeline = None
_rembg = None
_busy = False


U2NET_URL = "https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2net.onnx"
CACHE = os.environ.get("TWIN_GEN_CACHE", os.path.join(os.path.expanduser("~"), ".cache", "predict-twin"))


class BackgroundRemover:
    """U^2-Net salient-object mask through ONNX Runtime (the model rembg uses, without its numba dependency,
    which Windows Smart App Control blocks). Returns RGBA with the background transparent."""

    def __init__(self):
        import onnxruntime as ort

        path = os.path.join(CACHE, "u2net.onnx")
        if not os.path.exists(path):
            import urllib.request

            os.makedirs(CACHE, exist_ok=True)
            print(f"[twin-gen] downloading {U2NET_URL}")
            urllib.request.urlretrieve(U2NET_URL, path + ".part")
            os.replace(path + ".part", path)
        self.session = ort.InferenceSession(path, providers=["CPUExecutionProvider"])
        self.input = self.session.get_inputs()[0].name

    def __call__(self, image: Image.Image) -> Image.Image:
        import numpy as np

        rgb = image.convert("RGB")
        x = np.asarray(rgb.resize((320, 320), Image.LANCZOS), dtype=np.float32)
        x = x / max(float(x.max()), 1e-6)
        x = (x - np.array([0.485, 0.456, 0.406], np.float32)) / np.array([0.229, 0.224, 0.225], np.float32)
        pred = self.session.run(None, {self.input: x.transpose(2, 0, 1)[None].astype(np.float32)})[0][0, 0]
        pred = (pred - pred.min()) / max(float(pred.max() - pred.min()), 1e-6)
        mask = Image.fromarray((pred * 255).astype(np.uint8)).resize(rgb.size, Image.LANCZOS)
        out = rgb.convert("RGBA")
        out.putalpha(mask)
        return out


def _load():
    """Load the shape pipeline once (downloads the weights on first run)."""
    global _pipeline, _rembg
    if _pipeline is None:
        from huggingface_hub import snapshot_download
        from hy3dgen.shapegen import Hunyuan3DDiTFlowMatchingPipeline

        # Fetch only the fp16 safetensors + config (hy3dgen's own loader downloads the whole folder, which also
        # holds the same weights as a 3.8 GB .ckpt). An absolute path makes hy3dgen use this local copy.
        local = snapshot_download(
            MODEL_REPO, allow_patterns=[f"{MODEL_SUBFOLDER}/config.yaml", f"{MODEL_SUBFOLDER}/model.fp16.safetensors"]
        )
        _pipeline = Hunyuan3DDiTFlowMatchingPipeline.from_pretrained(
            os.path.abspath(local), subfolder=MODEL_SUBFOLDER, use_safetensors=True, device="cuda"
        )
        _rembg = BackgroundRemover()
    return _pipeline, _rembg


def _postprocess(mesh):
    from hy3dgen.shapegen.postprocessors import DegenerateFaceRemover, FaceReducer, FloaterRemover

    mesh = FloaterRemover()(mesh)
    mesh = DegenerateFaceRemover()(mesh)
    mesh = FaceReducer()(mesh, max_facenum=MAX_FACES)
    return mesh


def _to_glb(mesh) -> bytes:
    import trimesh

    # neutral painted-metal look; the twin tints parts by their state
    mat = trimesh.visual.material.PBRMaterial(
        baseColorFactor=[176, 183, 192, 255], metallicFactor=0.35, roughnessFactor=0.55, name="twin"
    )
    mesh.visual = trimesh.visual.TextureVisuals(material=mat)
    mesh.fix_normals()
    return mesh.export(file_type="glb", include_normals=True)


def _run(job: Job) -> None:
    global _busy
    _busy = True
    try:
        job.state, job.progress, job.message = "running", 3, "Loading the model on the GPU (first run downloads ~3.8 GB)…"
        pipeline, rembg = _load()

        job.progress, job.message = 12, "Removing the background…"
        img = job.image
        if img.mode != "RGBA" or img.getextrema()[3][0] == 255:  # no real transparency
            img = rembg(img.convert("RGB"))

        job.progress, job.message = 20, "Generating the shape on your GPU…"
        t0 = time.time()
        with torch.inference_mode():
            mesh = pipeline(
                image=img,
                num_inference_steps=STEPS,
                octree_resolution=OCTREE,
                num_chunks=20000,
                generator=torch.manual_seed(12345),
                output_type="trimesh",
            )[0]
        job.progress, job.message = 85, f"Cleaning up the mesh ({time.time() - t0:.0f} s)…"
        mesh = _postprocess(mesh)
        job.glb = _to_glb(mesh)
        job.state, job.progress, job.message = "done", 100, f"Model ready ({len(job.glb) // 1024} KB)"
    except torch.cuda.OutOfMemoryError:
        job.state, job.message = "failed", "Out of GPU memory: close other GPU apps or lower TWIN_GEN_OCTREE"
    except Exception as e:  # noqa: BLE001 - report any failure to the UI
        traceback.print_exc()
        job.state, job.message = "failed", f"{type(e).__name__}: {e}"
    finally:
        _busy = False
        if torch.cuda.is_available():
            torch.cuda.empty_cache()


def _worker() -> None:
    while True:
        job = work.get()
        _run(job)


threading.Thread(target=_worker, daemon=True).start()


class JobIn(BaseModel):
    image: str | None = None
    prompt: str | None = None


def _decode_image(uri: str) -> Image.Image:
    if not uri.startswith("data:image/") or ";base64," not in uri:
        raise HTTPException(400, "image must be a data:image/...;base64 URI")
    try:
        img = Image.open(io.BytesIO(base64.b64decode(uri.split(",", 1)[1])))
        img.load()
    except Exception as e:  # noqa: BLE001
        raise HTTPException(400, f"cannot read the image: {e}") from e
    if min(img.size) < 32:
        raise HTTPException(400, "image is too small")
    img.thumbnail((1024, 1024))
    return img.convert("RGBA") if img.mode in ("RGBA", "LA", "P") else img.convert("RGB")


@app.get("/health")
def health():
    ok = torch.cuda.is_available()
    return {
        "ok": ok,
        "gpu": torch.cuda.get_device_name(0) if ok else None,
        "vram_gb": round(torch.cuda.get_device_properties(0).total_memory / 2**30, 1) if ok else None,
        "loaded": _pipeline is not None,
        "busy": _busy,
        "queued": work.qsize(),
        "inputs": ["image"],
        "model": f"{MODEL_REPO}/{MODEL_SUBFOLDER}",
    }


@app.post("/jobs", status_code=202)
def create_job(body: JobIn):
    if not torch.cuda.is_available():
        raise HTTPException(503, "no CUDA GPU available to this service")
    if not body.image:
        raise HTTPException(400, "the local generator works from a photo: add a photo of the machine")
    job = Job(id=uuid.uuid4().hex, image=_decode_image(body.image))
    for old in sorted(jobs.values(), key=lambda j: j.created)[:-KEEP_JOBS]:
        jobs.pop(old.id, None)
    jobs[job.id] = job
    work.put(job)
    return {"id": job.id}


def _job(job_id: str) -> Job:
    job = jobs.get(job_id)
    if not job:
        raise HTTPException(404, "unknown job")
    return job


@app.get("/jobs/{job_id}")
def get_job(job_id: str):
    j = _job(job_id)
    ahead = sum(1 for x in list(work.queue) if x.created < j.created) if j.state == "queued" else 0
    return {"id": j.id, "state": j.state, "progress": j.progress, "message": j.message if j.state != "queued" else f"Queued ({ahead} ahead)"}


@app.get("/jobs/{job_id}/model.glb")
def get_model(job_id: str):
    j = _job(job_id)
    if j.state != "done" or not j.glb:
        raise HTTPException(409, "model not ready")
    return Response(j.glb, media_type="model/gltf-binary")
