# twin-gen: free photo → 3D and text → 3D on your own GPU

Turns a photo of a machine (or just a description of it) into a 3D model (`.glb`) for its digital twin, using
[Hunyuan3D-2mini](https://huggingface.co/tencent/Hunyuan3D-2mini) (shape model, 0.6 B) on a local NVIDIA GPU.
No account, no API key and no per-model cost. The backend uses it for **Settings → Digital twin → Generate with AI → Your GPU · free**
(also the last step of the add-machine wizard). `npm run dev` starts it automatically once it is installed.

**Text → 3D:** without a photo, [SD-Turbo](https://huggingface.co/stabilityai/sd-turbo) first paints a product-style
picture of the described machine on a plain background (4 steps, ~2.5 GB extra download on the first text job), then the
same photo → 3D path runs on that picture. The image model is moved back to the CPU before the shape model starts, so
both fit in 8 GB of VRAM. Tested: "centrifugal water pump driven by a blue electric motor on a steel base plate" →
39 k-face pump on a base plate in **86 s** on an RTX 5050 Laptop GPU.

| | |
|---|---|
| GPU | NVIDIA, 6 GB VRAM or more (tested: RTX 5050 Laptop, 8 GB) |
| Disk | ~5 GB for Python packages + ~3.8 GB shape model + ~2.5 GB text-to-image model (each downloaded on first use to the Hugging Face cache) |
| Time | ~1-3 min per model on a laptop GPU |
| Output | clean grey mesh (no texture); the twin colours parts by their state |

## Setup

```bash
npm run twin-gen:install   # once: venv, PyTorch (CUDA 12.8 build, RTX 20xx-50xx), deps, Hunyuan3D-2 code (pinned commit)
npm run twin-gen           # start on http://127.0.0.1:8100 (keep it running next to npm run dev)
```

Other GPUs/CUDA versions: `TORCH_INDEX=https://download.pytorch.org/whl/cu126 npm run twin-gen:install`.
The backend finds the service at `TWIN_GEN_URL` (default `http://localhost:8100`).

## Tips for good results

* One machine per photo, filling most of the frame, seen from a three-quarter angle.
* A plain background helps (the background is removed automatically with U²-Net).
* Product photos from the manufacturer's website work well.

## Settings (environment variables)

| Variable | Default | |
|---|---|---|
| `TWIN_GEN_PORT` | 8100 | |
| `TWIN_GEN_STEPS` | 30 | diffusion steps (more = slower, slightly better) |
| `TWIN_GEN_OCTREE` | 256 | mesh resolution; 380 gives finer detail but needs more VRAM and time |
| `TWIN_GEN_MAX_FACES` | 40000 | the mesh is simplified to this many faces |
| `TWIN_GEN_CACHE` | `~/.cache/predict-twin` | where the background-removal model is stored |
| `TWIN_GEN_T2I_MODEL` | `stabilityai/sd-turbo` | text-to-image model for text → 3D (any diffusers model id; check its licence) |
| `TWIN_GEN_T2I_STEPS` | 4 | text-to-image steps (turbo models: 1-4; others: ~25) |

## Notes

* **Windows Smart App Control** blocks some unsigned DLLs (`numba`, used by `rembg`, and `kernels`, required by
  `transformers` 5). The service therefore runs U²-Net through ONNX Runtime itself and pins `transformers<5` and
  `diffusers<0.36`. Smart App Control can also block pymeshlab's `filter_meshing.dll` (seen on 8 Dec 2026): mesh
  simplification then falls back to a NumPy vertex-clustering decimation (log line `PyMeshLab decimation unavailable`).
* **RAM:** the shape model needs several GB of system RAM while it loads. With the Docker stack running as well on a
  16 GB laptop the load swapped for minutes; stop the containers (`npm run stack:down`) while generating.
* **License:** Hunyuan3D-2 is under the *Tencent Hunyuan 3D 2.0 Community License*, which does not apply in the
  EU, UK and South Korea and has an acceptable-use policy. SD-Turbo comes under Stability AI's licence terms. Read
  both before using the models commercially.
