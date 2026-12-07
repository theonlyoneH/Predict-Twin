// Start the local 3D generator (twin-gen/.venv). Usage (repo root): npm run twin-gen
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const py = join(here, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
if (!existsSync(py)) {
  console.error('twin-gen is not installed: run  npm run twin-gen:install  (needs an NVIDIA GPU)');
  process.exit(1);
}
const port = process.env.TWIN_GEN_PORT ?? '8100';
const child = spawn(py, ['-m', 'uvicorn', 'app:app', '--host', '127.0.0.1', '--port', port], { cwd: here, stdio: 'inherit' });
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
