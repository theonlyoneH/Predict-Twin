/**
 * OPC UA server security (same file as simulator/src/security.ts; the two packages are deployed separately).
 *
 *   OPCUA_ALLOW_INSECURE   true (default) also offers SecurityMode None; false = only Sign / SignAndEncrypt
 *   OPCUA_USER / OPCUA_PASSWORD   require this user name login (anonymous sessions are refused)
 *   OPCUA_AUTO_ACCEPT_CERTS       true (default; false in the Docker stack) trusts new client certificates on first
 *                                 contact; false = an administrator trusts each one once with scripts/opcua-trust.mjs
 *                                 (moves it from <pki>/<app>/rejected to <pki>/<app>/trusted/certs)
 *   OPCUA_PKI_DIR          where the server keeps its own certificate and the trusted / rejected client certificates
 */
import { join } from 'node:path';
import { MessageSecurityMode, OPCUACertificateManager, SecurityPolicy, type OPCUAServerOptions } from 'node-opcua';

const on = (v: string | undefined, d: boolean) => (v == null || v === '' ? d : !/^(0|false|no|off)$/i.test(v));

export function serverSecurity(app: string, env: NodeJS.ProcessEnv = process.env): { options: Partial<OPCUAServerOptions>; summary: string } {
  const insecure = on(env.OPCUA_ALLOW_INSECURE, true);
  const autoAccept = on(env.OPCUA_AUTO_ACCEPT_CERTS, true);
  const user = env.OPCUA_USER || null;
  const password = env.OPCUA_PASSWORD ?? '';
  const modes = [MessageSecurityMode.Sign, MessageSecurityMode.SignAndEncrypt];
  const policies = [SecurityPolicy.Basic256Sha256, SecurityPolicy.Aes128_Sha256_RsaOaep, SecurityPolicy.Aes256_Sha256_RsaPss];
  if (insecure) {
    modes.unshift(MessageSecurityMode.None);
    policies.unshift(SecurityPolicy.None);
  }
  const options: Partial<OPCUAServerOptions> = {
    securityModes: modes,
    securityPolicies: policies,
    allowAnonymous: !user,
    serverCertificateManager: new OPCUACertificateManager({
      automaticallyAcceptUnknownCertificate: autoAccept,
      rootFolder: join(env.OPCUA_PKI_DIR || join(process.cwd(), 'pki'), app),
    }),
  };
  if (user) options.userManager = { isValidUser: (u: string, p: string) => u === user && p === password };
  const summary = [
    insecure ? 'None + Sign + SignAndEncrypt' : 'Sign + SignAndEncrypt only',
    user ? `user "${user}" required` : 'anonymous allowed',
    autoAccept ? 'new client certificates auto-trusted' : 'client certificates must be trusted manually',
  ].join(', ');
  return { options, summary };
}
