// One-off setup of the local 3D generator: venv, PyTorch (CUDA 12.8 build: RTX 20xx-50xx), deps, Hunyuan3D-2 code.
// Usage (repo root): npm run twin-gen:install
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const win = process.platform === 'win32';
const venvPy = join(here, '.venv', win ? 'Scripts/python.exe' : 'bin/python');
const HUNYUAN = 'git+https://github.com/Tencent-Hunyuan/Hunyuan3D-2@f8db63096c8282cb27354314d896feba5ba6ff8a';
const run = (cmd, args) => execFileSync(cmd, args, { stdio: 'inherit', cwd: here });

if (!existsSync(venvPy)) run(win ? 'py' : 'python3', [...(win ? ['-3.11'] : []), '-m', 'venv', '.venv']);
run(venvPy, ['-m', 'pip', 'install', '--upgrade', 'pip']);
run(venvPy, ['-m', 'pip', 'install', 'torch', 'torchvision', '--index-url', process.env.TORCH_INDEX ?? 'https://download.pytorch.org/whl/cu128']);
run(venvPy, ['-m', 'pip', 'install', '-r', 'requirements.txt']);
run(venvPy, ['-m', 'pip', 'install', '--no-deps', `hy3dgen @ ${HUNYUAN}`]);
run(venvPy, ['-c', 'import torch; print("CUDA:", torch.cuda.is_available(), torch.cuda.get_device_name(0) if torch.cuda.is_available() else "")']);
