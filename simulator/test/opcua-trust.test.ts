import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MessageSecurityMode, OPCUACertificateManager, OPCUAClient, OPCUAServer, SecurityPolicy } from 'node-opcua';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { serverSecurity } from '../src/security';
// @ts-expect-error plain .mjs script without type declarations
import { list, move } from '../../scripts/opcua-trust.mjs';

const tmp = mkdtempSync(join(tmpdir(), 'pt-trust-'));
const PORT = 48_000 + Math.floor(Math.random() * 1000);
const endpoint = `opc.tcp://localhost:${PORT}/UA/TrustTest`;

let server: OPCUAServer;
let serverCerts: OPCUACertificateManager;
const clientCerts = new OPCUACertificateManager({ rootFolder: join(tmp, 'client'), automaticallyAcceptUnknownCertificate: true });

/** The server notices moved files through a folder watcher: retry like the backend does, for up to `ms`. */
async function connectsWithin(ms: number, want: boolean): Promise<boolean> {
  const end = Date.now() + ms;
  for (;;) {
    const ok = await tryConnect();
    if (ok === want || Date.now() > end) return ok;
    await new Promise((r) => setTimeout(r, 500));
  }
}

async function tryConnect(): Promise<boolean> {
  const client = OPCUAClient.create({
    applicationName: 'TrustTestClient',
    securityMode: MessageSecurityMode.SignAndEncrypt,
    securityPolicy: SecurityPolicy.Basic256Sha256,
    endpointMustExist: false,
    connectionStrategy: { maxRetry: 0, initialDelay: 100, maxDelay: 200 },
    clientCertificateManager: clientCerts,
  });
  try {
    await client.connect(endpoint);
    const session = await client.createSession();
    await session.close();
    return true;
  } catch {
    return false;
  } finally {
    await client.disconnect().catch(() => undefined);
  }
}

describe('OPC UA client certificate trust (OPCUA_AUTO_ACCEPT_CERTS=false)', () => {
  beforeAll(async () => {
    const sec = serverSecurity('trust-test', { OPCUA_AUTO_ACCEPT_CERTS: 'false', OPCUA_ALLOW_INSECURE: 'false', OPCUA_PKI_DIR: join(tmp, 'server') });
    expect(sec.summary).toContain('must be trusted manually');
    serverCerts = sec.options.serverCertificateManager as OPCUACertificateManager;
    server = new OPCUAServer({ port: PORT, resourcePath: '/UA/TrustTest', ...sec.options });
    await server.initialize();
    await server.start();
  }, 60_000);

  afterAll(async () => {
    await server?.shutdown(0);
    await serverCerts?.dispose();
    await clientCerts.dispose();
    // node-opcua's folder watchers report EPERM on Windows if the folder goes away while they run: delete at exit
    process.once('exit', () => rmSync(tmp, { recursive: true, force: true }));
  });

  it('refuses an unknown client, files its certificate as rejected, and accepts it once trusted', async () => {
    expect(await tryConnect()).toBe(false);
    const before = list(join(tmp, 'server'));
    expect(before).toHaveLength(1);
    expect(before[0].app).toBe('trust-test');
    expect(before[0].rejected).toHaveLength(1);
    expect(before[0].rejected[0]).toMatch(/^TrustTestClient.*\[[0-9a-f]{40}\]\.pem$/i);

    expect(() => move(join(tmp, 'server'), '', 'trust')).toThrow('give a part');
    expect(move(join(tmp, 'server'), 'nobody-like-this', 'trust')).toEqual([]);
    const moved = move(join(tmp, 'server'), 'trusttestclient', 'trust');
    expect(moved).toEqual([{ app: 'trust-test', file: before[0].rejected[0] }]);
    expect(list(join(tmp, 'server'))[0].trusted).toEqual(before[0].rejected);

    expect(await connectsWithin(15_000, true)).toBe(true);

    move(join(tmp, 'server', 'trust-test'), before[0].rejected[0].slice(-46, -5), 'untrust'); // by thumbprint
    expect(await connectsWithin(15_000, false)).toBe(false);
  }, 120_000);
});
