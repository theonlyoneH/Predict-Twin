// Run a command with the ml/.venv Python (falls back to `python` on PATH), cwd = ml/.
// Usage: node scripts/py.mjs -m uvicorn service.app:app --port 8000
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ml = join(dirname(fileURLToPath(import.meta.url)), '..', 'ml');
const venv = process.platform === 'win32' ? join(ml, '.venv', 'Scripts', 'python.exe') : join(ml, '.venv', 'bin', 'python');
const py = existsSync(venv) ? venv : 'python';
const child = spawn(py, process.argv.slice(2), { cwd: ml, stdio: 'inherit' });
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
