import { describe, expect, it } from 'vitest';
import { parsePs, parseWireless } from '../src/mqttPublish';

describe('mqttPublish parsers', () => {
  it('reads signal levels from /proc/net/wireless', () => {
    const text = `Inter-| sta-|   Quality        |   Discarded packets
 face | tus | link level noise |  nwid  crypt   frag  retry   misc | beacon | 22
 wlan0: 0000   54.  -56.  -256        0      0      0      0     12        0
 wlan1: 0000   40.  -70.  -256        0      0      0      0      0        0`;
    expect(parseWireless(text)).toEqual({ wlan0: -56, wlan1: -70 });
  });
  it('parses ps output, top first', () => {
    const out = parsePs('  812 pi        23.5  2.1 python3 logger.py --fast\n    1 root       0.0  0.3 /sbin/init splash\n');
    expect(out).toEqual([
      { pid: 812, user: 'pi', cpu: 23.5, mem: 2.1, cmd: 'python3 logger.py --fast' },
      { pid: 1, user: 'root', cpu: 0, mem: 0.3, cmd: '/sbin/init splash' },
    ]);
  });
});
