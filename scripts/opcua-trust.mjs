#!/usr/bin/env node
// Trust or distrust OPC UA client certificates on the servers in this repo (simulator, device emulator, Pi agent).
//
// With OPCUA_AUTO_ACCEPT_CERTS=false a server refuses a client certificate it does not know (secure connections:
// Sign / SignAndEncrypt) and files it under <pki>/<app>/rejected. An administrator then decides once:
//
//   node scripts/opcua-trust.mjs <pki folder> list                     what is trusted / rejected
//   node scripts/opcua-trust.mjs <pki folder> trust <name|thumbprint>  move a rejected certificate to trusted
//   node scripts/opcua-trust.mjs <pki folder> trust --all              trust every rejected certificate
//   node scripts/opcua-trust.mjs <pki folder> untrust <name|thumbprint>   move a trusted certificate back to rejected
//
// <pki folder> is a server's PKI root (e.g. simulator/pki, pi-agent/pki) or one app folder in it
// (simulator/pki/simulator). The match is a case-insensitive part of the file name, which is
// "<application name>[<thumbprint>].pem" (the backend's is "PredictTwinBackend_<host>[...]"); it must match exactly
// one certificate unless --all is given. The server picks up the change on the client's next connection attempt.
//
// Docker stack: the server PKI folders are volumes, mounted into the setup container under /pki:
//   docker compose -f docker-compose.yml -f docker-compose.app.yml run --rm setup node opcua-trust.mjs /pki list
//
// No dependencies: plain file moves in node-opcua's folder layout.
import { existsSync, mkdirSync, readdirSync, renameSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const CERT_RE = /\.(pem|der)$/i;

/** App folders under a PKI root (folders that have trusted/ or rejected/), or the folder itself if it is one. */
export function appFolders(root) {
  const isApp = (d) => existsSync(join(d, 'trusted')) || existsSync(join(d, 'rejected')) || existsSync(join(d, 'own'));
  if (!existsSync(root)) throw new Error(`no such folder: ${root}`);
  // up to 3 levels: <app>, <pki>/<app>, or /pki/<service>/<app> (Docker volumes mounted side by side)
  const found = [];
  const walk = (d, depth) => {
    if (isApp(d)) return found.push(d);
    if (depth === 0) return;
    for (const n of readdirSync(d)) {
      const c = join(d, n);
      if (statSync(c).isDirectory()) walk(c, depth - 1);
    }
  };
  walk(root, 2);
  return found;
}

const certsIn = (dir) => (existsSync(dir) ? readdirSync(dir).filter((f) => CERT_RE.test(f) && statSync(join(dir, f)).isFile()) : []);
const trustedDir = (app) => join(app, 'trusted', 'certs');
const rejectedDir = (app) => join(app, 'rejected');

export function list(root) {
  return appFolders(root).map((app) => ({
    app: basename(app),
    path: app,
    trusted: certsIn(trustedDir(app)),
    rejected: certsIn(rejectedDir(app)),
  }));
}

/** Move certificates matching `match` (or all with match === '--all') between rejected and trusted. */
export function move(root, match, direction) {
  const all = match === '--all';
  const needle = String(match ?? '').toLowerCase();
  if (!all && !needle) throw new Error('give a part of the certificate name or thumbprint, or --all');
  const hits = [];
  for (const app of appFolders(root)) {
    const [from, to] = direction === 'trust' ? [rejectedDir(app), trustedDir(app)] : [trustedDir(app), rejectedDir(app)];
    for (const f of certsIn(from)) if (all || f.toLowerCase().includes(needle)) hits.push({ app, from, to, file: f });
  }
  // the same client is usually rejected by several servers: one match per app folder is fine, two in one is not
  const perApp = new Map();
  for (const h of hits) perApp.set(h.app, (perApp.get(h.app) ?? 0) + 1);
  if (!all) {
    for (const [app, n] of perApp) {
      if (n > 1) throw new Error(`"${match}" matches ${n} certificates in ${basename(app)}: be more specific (use the thumbprint)`);
    }
  }
  for (const h of hits) {
    mkdirSync(h.to, { recursive: true });
    renameSync(join(h.from, h.file), join(h.to, h.file));
  }
  return hits.map((h) => ({ app: basename(h.app), file: h.file }));
}

function main(argv) {
  const [root, cmd = 'list', match] = argv;
  if (!root || !['list', 'trust', 'untrust'].includes(cmd)) {
    console.log('usage: node scripts/opcua-trust.mjs <pki folder> list | trust <name|thumbprint|--all> | untrust <name|thumbprint>');
    return 2;
  }
  const dir = resolve(root);
  if (cmd === 'list') {
    for (const a of list(dir)) {
      console.log(`${a.app}  (${a.path})`);
      console.log(`  trusted : ${a.trusted.length ? a.trusted.join('\n            ') : '-'}`);
      console.log(`  rejected: ${a.rejected.length ? a.rejected.join('\n            ') : '-'}`);
    }
    return 0;
  }
  const moved = move(dir, match, cmd);
  if (!moved.length) {
    console.log(`nothing to ${cmd}: no ${cmd === 'trust' ? 'rejected' : 'trusted'} certificate matches "${match}"`);
    return 1;
  }
  for (const m of moved) console.log(`${cmd === 'trust' ? 'trusted' : 'untrusted'} in ${m.app}: ${m.file}`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (err) {
    console.error(`error: ${err.message}`);
    process.exitCode = 1;
  }
}
