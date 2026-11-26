import { describe, expect, it } from 'vitest';
import { bitField, decodeModbus, decodePdin, planModbusReads } from '../src/devices/decode';
import { validateAddress, validateConnection, validateSensors, ValidationError } from '../src/devices/store';

describe('Modbus decoding', () => {
  it('decodes 16- and 32-bit types with scale/offset and word order', () => {
    expect(decodeModbus([123], 0, { register: 0, type: 'uint16', scale: 0.1 })).toBeCloseTo(12.3);
    expect(decodeModbus([0xffff], 0, { register: 0, type: 'int16' })).toBe(-1);
    expect(decodeModbus([0x0001, 0x0000], 10, { register: 10, type: 'uint32' })).toBe(65536);
    expect(decodeModbus([0x0000, 0x0001], 10, { register: 10, type: 'uint32', wordOrder: 'LE' })).toBe(65536);
    const f = Buffer.alloc(4);
    f.writeFloatBE(21.5);
    expect(decodeModbus([f.readUInt16BE(0), f.readUInt16BE(2)], 0, { register: 0, type: 'float32' })).toBeCloseTo(21.5);
    expect(decodeModbus([100], 0, { register: 0, offset: -40, scale: 0.5 })).toBe(10);
  });

  it('extracts bit fields and returns null outside the block', () => {
    expect(decodeModbus([0b1010_0000], 0, { register: 0, type: 'uint16', bitOffset: 5, bitLength: 3 })).toBe(5);
    expect(decodeModbus([1], 0, { register: 5 })).toBeNull();
  });

  it('plans few contiguous reads per table', () => {
    expect(planModbusReads([{ register: 0 }, { register: 3 }, { register: 32 }, { register: 1, table: 'input', type: 'float32' }])).toEqual([
      { table: 'holding', start: 0, count: 4 },
      { table: 'holding', start: 32, count: 1 },
      { table: 'input', start: 1, count: 2 },
    ]);
  });
});

describe('IO-Link process data (IoT Core pdin)', () => {
  it('reads IODD-style bit offsets from the LSB, signed and scaled', () => {
    // 8 bytes: v_rms 0x0010, a_peak 0x0050, temp 0xFF9C (-100), a_rms 0x0014
    const hex = '00100050FF9C0014';
    expect(decodePdin(hex, { port: 1, bitOffset: 48, bitLength: 16, scale: 0.1 })).toBeCloseTo(1.6);
    expect(decodePdin(hex, { port: 1, bitOffset: 16, bitLength: 16, signed: true, scale: 0.1 })).toBeCloseTo(-10);
    expect(decodePdin(hex, { port: 1, bitOffset: 0, bitLength: 16 })).toBe(20);
    expect(decodePdin('zz', { port: 1, bitOffset: 0, bitLength: 8 })).toBeNull();
    expect(decodePdin('00', { port: 1, bitOffset: 4, bitLength: 8 })).toBeNull();
    expect(bitField(0b1111n, 1, 2)).toBe(3);
    expect(bitField(0b10n, 0, 2, true)).toBe(-2);
  });
});

describe('configuration validation', () => {
  it('validates connections', () => {
    expect(validateConnection('opcua', { endpoint: 'opc.tcp://pi:4840/UA/PredictTwin' }).config).toEqual({ endpoint: 'opc.tcp://pi:4840/UA/PredictTwin' });
    expect(validateConnection('modbus', { host: '10.0.0.5' }).config).toEqual({ host: '10.0.0.5', port: 502, unitId: 1, pollMs: 1000 });
    expect(() => validateConnection('modbus', { host: 'x', port: 70000 })).toThrow(ValidationError);
    expect(() => validateConnection('iotcore', { baseUrl: 'ftp://x' })).toThrow(ValidationError);
    expect(() => validateConnection('mqtt', {})).toThrow(ValidationError);
  });

  it('validates addresses per connection kind', () => {
    expect(() => validateAddress('opcua', { nodeId: 'nope' }, 's')).toThrow(/NodeId/);
    expect(validateAddress('modbus', { register: 3, type: 'int16', scale: 0.1 }, 's')).toEqual({ table: 'holding', register: 3, type: 'int16', scale: 0.1 });
    expect(() => validateAddress('modbus', { register: 3, bitOffset: 30, bitLength: 8 }, 's')).toThrow(/bit/);
    expect(() => validateAddress('iotcore', { port: 0, bitOffset: 0, bitLength: 8 }, 's')).toThrow(/port/);
  });

  it('validates sensor lists: keys, duplicates, limits', () => {
    const ok = validateSensors('opcua', [{ key: 'cpu_temp', label: 'CPU', address: { nodeId: 'ns=1;s=PI1.CpuTemp' }, limitOp: '>', limitValue: 80, limitClear: 75 }]);
    expect(ok[0]).toMatchObject({ key: 'cpu_temp', limitClear: 75, modelFeature: true, kind: 'analog' });
    expect(() => validateSensors('opcua', [])).toThrow(/at least one/);
    expect(() => validateSensors('opcua', [{ key: 'Bad Key', address: { nodeId: 'ns=1;s=a' } }])).toThrow(/key/);
    const dup = { key: 'a', address: { nodeId: 'ns=1;s=a' } };
    expect(() => validateSensors('opcua', [dup, dup])).toThrow(/twice/);
    expect(() => validateSensors('opcua', [{ key: 'a', address: { nodeId: 'ns=1;s=a' }, limitOp: '>', limitValue: 10, limitClear: 12 }])).toThrow(/clear/);
    expect(validateSensors('opcua', [{ key: 'f', kind: 'flag', address: { nodeId: 'ns=1;s=f' } }])[0].modelFeature).toBe(false);
  });
});
