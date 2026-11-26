/** Pure decoding helpers for Modbus registers and IO-Link process data (unit-tested). */
import type { IoTCoreAddress, ModbusAddress } from './types';

export function scaleValue(raw: number, a: { scale?: number; offset?: number }): number {
  return raw * (a.scale ?? 1) + (a.offset ?? 0);
}

/** Number of 16-bit registers a Modbus value occupies. */
export function registerCount(type: ModbusAddress['type']): number {
  return type === 'int32' || type === 'uint32' || type === 'float32' ? 2 : 1;
}

/** Extract `length` bits at `offset` (from the LSB) of an unsigned value; optionally two's complement. */
export function bitField(value: bigint, offset: number, length: number, signed = false): number {
  const mask = (1n << BigInt(length)) - 1n;
  let v = (value >> BigInt(offset)) & mask;
  if (signed && length > 0 && v & (1n << BigInt(length - 1))) v -= 1n << BigInt(length);
  return Number(v);
}

/**
 * Decode one Modbus value from a block of registers.
 * `regs` holds the block starting at register `base`.
 */
export function decodeModbus(regs: number[], base: number, a: ModbusAddress): number | null {
  const i = a.register - base;
  const n = registerCount(a.type);
  if (i < 0 || i + n > regs.length) return null;
  const buf = Buffer.alloc(4);
  let raw: number;
  if (n === 1) {
    buf.writeUInt16BE(regs[i] & 0xffff, 0);
    raw = a.type === 'uint16' ? buf.readUInt16BE(0) : buf.readInt16BE(0);
  } else {
    const [hi, lo] = a.wordOrder === 'LE' ? [regs[i + 1], regs[i]] : [regs[i], regs[i + 1]];
    buf.writeUInt16BE(hi & 0xffff, 0);
    buf.writeUInt16BE(lo & 0xffff, 2);
    raw = a.type === 'float32' ? buf.readFloatBE(0) : a.type === 'uint32' ? buf.readUInt32BE(0) : buf.readInt32BE(0);
  }
  if (a.bitLength != null) {
    const unsigned = n === 1 ? BigInt(buf.readUInt16BE(0)) : BigInt(buf.readUInt32BE(0));
    raw = bitField(unsigned, a.bitOffset ?? 0, a.bitLength, a.signed);
  }
  return Number.isFinite(raw) ? scaleValue(raw, a) : null;
}

/**
 * Decode one value from IO-Link process data given as a hex string (ifm IoT Core `pdin` getdata
 * returns e.g. "03E8FF00"). IODD convention: bitOffset counts from the LSB of the last byte.
 */
export function decodePdin(hex: string, a: IoTCoreAddress): number | null {
  const clean = hex.trim().replace(/^0x/i, '');
  if (!clean || /[^0-9a-f]/i.test(clean) || clean.length % 2) return null;
  if (a.bitOffset + a.bitLength > clean.length * 4) return null;
  return scaleValue(bitField(BigInt('0x' + clean), a.bitOffset, a.bitLength, a.signed), a);
}

/** Smallest contiguous register blocks (<= 125 registers) covering the given addresses, per table. */
export function planModbusReads(addrs: ModbusAddress[]): { table: 'holding' | 'input'; start: number; count: number }[] {
  const out: { table: 'holding' | 'input'; start: number; count: number }[] = [];
  for (const table of ['holding', 'input'] as const) {
    const spans = addrs
      .filter((a) => (a.table ?? 'holding') === table)
      .map((a) => [a.register, a.register + registerCount(a.type)] as const)
      .sort((x, y) => x[0] - y[0]);
    let cur: { start: number; end: number } | null = null;
    for (const [s, e] of spans) {
      if (cur && e - cur.start <= 125 && s <= cur.end + 8) cur.end = Math.max(cur.end, e);
      else {
        if (cur) out.push({ table, start: cur.start, count: cur.end - cur.start });
        cur = { start: s, end: e };
      }
    }
    if (cur) out.push({ table, start: cur.start, count: cur.end - cur.start });
  }
  return out;
}
