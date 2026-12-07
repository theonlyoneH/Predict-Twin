// npm run dev: every service of the local stack in one terminal (concurrently, -k: one exits -> all stop).
// The free photo/text -> 3D generator (twin-gen) joins automatically once it is installed (npm run twin-gen:install);
// set TWIN_GEN=0 to leave it out (it holds ~6 GB of GPU memory after the first job).
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const venvPy = join(root, 'twin-gen', '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');

const procs = [
  ['motor', 'cyan', 'npm --prefix simulator run dev'],
  ['pi', 'blue', 'npm --prefix pi-agent run simulate'],
  ['dev', 'gray', 'npm --prefix simulator run sim:devices'],
  ['api', 'green', 'npm --prefix backend run dev'],
  ['ml', 'magenta', 'npm run scorer'],
  ['web', 'yellow', 'npm --prefix frontend run dev'],
];
if (existsSync(venvPy) && process.env.TWIN_GEN !== '0') procs.push(['3d', 'white', 'node twin-gen/run.mjs']);
else if (!existsSync(venvPy)) console.log('[dev] twin-gen not installed: photo/text -> 3D is off (npm run twin-gen:install to add it)');

const bin = join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'concurrently.cmd' : 'concurrently');
// one shell command line (Windows needs the shell to run the .cmd shim); each service command is quoted
const q = (x) => `"${x}"`;
const line = [q(bin), '-k', '-n', procs.map((p) => p[0]).join(','), '-c', procs.map((p) => p[1]).join(','), ...procs.map((p) => q(p[2]))].join(' ');
const child = spawn(line, { cwd: root, stdio: 'inherit', shell: true });
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
