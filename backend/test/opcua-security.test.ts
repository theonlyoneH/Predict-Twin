import { MessageSecurityMode, SecurityPolicy, UserTokenType } from 'node-opcua';
import { describe, expect, it } from 'vitest';
import { clientSecurity } from '../src/devices/opcua';
import { validateConnection, ValidationError } from '../src/devices/store';

const ep = 'opc.tcp://plc:4840/UA';

describe('OPC UA connection security validation', () => {
  it('keeps old connections (endpoint only) valid', () => {
    expect(validateConnection('opcua', { endpoint: ep }).config).toEqual({ endpoint: ep });
  });
  it('accepts mode, policy and a user', () => {
    const c = validateConnection('opcua', { endpoint: ep, securityMode: 'SignAndEncrypt', securityPolicy: 'Basic256Sha256', username: ' plc ', password: 'pw' });
    expect(c.config).toEqual({ endpoint: ep, securityMode: 'SignAndEncrypt', securityPolicy: 'Basic256Sha256', username: 'plc', password: 'pw' });
  });
  it.each([
    [{ securityMode: 'Encrypt' }],
    [{ securityPolicy: 'Basic128Rsa15' }],
    [{ securityMode: 'Sign', securityPolicy: 'None' }],
    [{ securityMode: 'None', securityPolicy: 'Basic256Sha256' }],
  ])('rejects %j', (extra) => {
    expect(() => validateConnection('opcua', { endpoint: ep, ...extra })).toThrow(ValidationError);
  });
  it('drops a password without a user name', () => {
    expect(validateConnection('opcua', { endpoint: ep, password: 'x' }).config).toEqual({ endpoint: ep });
  });
});

describe('client security', () => {
  it('defaults to None / anonymous', () => {
    const s = clientSecurity({});
    expect(s.securityMode).toBe(MessageSecurityMode.None);
    expect(s.securityPolicy).toBe(SecurityPolicy.None);
    expect(s.userIdentity.type).toBe(UserTokenType.Anonymous);
  });
  it('uses the connection settings', () => {
    const s = clientSecurity({ securityMode: 'SignAndEncrypt', securityPolicy: 'Aes256_Sha256_RsaPss', username: 'plc', password: 'pw' });
    expect(s.securityMode).toBe(MessageSecurityMode.SignAndEncrypt);
    expect(s.securityPolicy).toBe(SecurityPolicy.Aes256_Sha256_RsaPss);
    expect(s.userIdentity).toEqual({ type: UserTokenType.UserName, userName: 'plc', password: 'pw' });
    expect(s.label).toBe('SignAndEncrypt/Aes256_Sha256_RsaPss, user plc');
  });
  it('picks a strong default policy when only the mode is set', () => {
    expect(clientSecurity({ securityMode: 'Sign' }).securityPolicy).toBe(SecurityPolicy.Basic256Sha256);
  });
});
