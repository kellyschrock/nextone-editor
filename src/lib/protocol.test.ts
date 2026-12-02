import { describe, expect, it } from 'vitest';
import { getParam, inRange, iterLeafBlocks, LEAVES, PARAMS, fromRaw, toRaw } from './params';
import {
  buildDt1,
  buildRq1,
  decodeRaw,
  encodeRaw,
  KIND_BYTES,
  parseDt1,
  parseIdentityReply,
  ProtocolError,
  toLinear,
  toWire,
} from './protocol';

// Captured 2026-12-02 from a Nextone Special (device id 00)
const ascii = (s: string) => Array.from(s, (c) => c.charCodeAt(0));
const RQ1_TEMP_NAME = [0x41, 0, 0, 0, 0, 0x57, 0x11, 0x60, 0, 0, 0, 0, 0, 0, 0x10, 0x10];
const DT1_TEMP_NAME = [0x41, 0, 0, 0, 0, 0x57, 0x12, 0x60, 0, 0, 0, ...ascii('NEXTONE SPECIAL '), 0x3e];
const DT1_SYSTEM = [
  0x41, 0, 0, 0, 0, 0x57, 0x12, 0, 0, 0, 0, 0x01, 0x14, 0x01, 0x00, 0x32, 0x32, 0x00, 0x01, 0x00, 0x14, 0x0d, 0x01,
  0x14, 0x19, 0x02, 0x14, 0x0f, 0x0b, 0x06,
];
const DT1_INPUT_LEVEL_21 = [0x41, 0, 0, 0, 0, 0x57, 0x12, 0, 0, 0, 0x01, 0x15, 0x6a];
const IDENTITY_REPLY = [0x7e, 0x00, 0x06, 0x02, 0x41, 0x57, 0x03, 0x00, 0x00, 0x02, 0x00, 0x00, 0x00];

const wireOf = (path: string) => toWire(getParam(path).addr);

describe('addresses', () => {
  it('round-trips wire <-> linear', () => {
    for (const w of [0x00000000, 0x60000000, 0x10030000, 0x60000440, 0x7f7f7f7f]) {
      expect(toWire(toLinear(w))).toBe(w);
    }
  });

  it('carries into the next 7-bit byte', () => {
    expect(toWire(toLinear(0x0000007f) + 1)).toBe(0x00000100);
  });

  it('computes known absolute addresses', () => {
    expect(wireOf('system.main.input_level')).toBe(0x00000001);
    expect(wireOf('system.midi.pc_3')).toBe(0x0002000c);
    expect(wireOf('temporary.common.name')).toBe(0x60000000);
    expect(wireOf('temporary.lead_v2.effect.delay_time')).toBe(0x60000443);
    expect(wireOf('custom4.lead_tube_el34.eq_level')).toBe(0x1003067b);
  });
});

describe('messages', () => {
  it('builds RQ1 matching the capture', () => {
    expect(buildRq1(0, toLinear(0x60000000), 16)).toEqual(RQ1_TEMP_NAME);
  });

  it('builds DT1 matching the capture', () => {
    expect(buildDt1(0, 1, [21])).toEqual(DT1_INPUT_LEVEL_21);
  });

  it('parses a DT1 name reply', () => {
    const { addr, data } = parseDt1(DT1_TEMP_NAME, 0);
    expect(toWire(addr)).toBe(0x60000000);
    expect(decodeRaw(data, 'ascii16')).toBe('NEXTONE SPECIAL ');
  });

  it('rejects a bad checksum', () => {
    expect(() => parseDt1([...DT1_TEMP_NAME.slice(0, -1), 0])).toThrow(ProtocolError);
  });

  it('rejects 8-bit data', () => {
    expect(() => buildDt1(0, 0, [0x80])).toThrow(RangeError);
  });

  it('parses the identity reply', () => {
    expect(parseIdentityReply(IDENTITY_REPLY)).toEqual({
      deviceId: 0,
      family: [0x57, 0x03],
      member: [0, 0],
      revision: [2, 0, 0, 0],
    });
  });

  it('decodes the captured system block in range', () => {
    const { addr, data } = parseDt1(DT1_SYSTEM, 0);
    const leaf = LEAVES.get('system.main')!;
    expect(addr).toBe(leaf.addr);
    for (const p of leaf.params) {
      const start = toLinear(p.offset);
      if (start + KIND_BYTES[p.kind] > data.length) continue;
      expect(inRange(p, decodeRaw(data.slice(start, start + KIND_BYTES[p.kind]), p.kind)), p.key).toBe(true);
    }
    expect(fromRaw(getParam('system.main.eq_high_gain').param, 0x0f)).toBe(-5);
  });
});

describe('values', () => {
  it('encodes two-byte values', () => {
    expect(encodeRaw(400, 'int2')).toEqual([0x03, 0x10]);
    expect(decodeRaw([0x03, 0x10], 'int2')).toBe(400);
  });

  it('applies display offsets and ranges', () => {
    const p = getParam('system.main.eq_low_gain').param;
    expect(toRaw(p, 0)).toBe(20);
    expect(toRaw(p, -20)).toBe(0);
    expect(fromRaw(p, 40)).toBe(20);
    expect(() => toRaw(p, 21)).toThrow(RangeError);
  });

  it('pads and validates patch names', () => {
    const p = getParam('temporary.common.name').param;
    expect(toRaw(p, 'CRUNCH')).toBe('CRUNCH          ');
    expect(() => toRaw(p, 'x'.repeat(17))).toThrow(RangeError);
  });
});

describe('table', () => {
  it('has no overlaps, sane ranges and unique paths', () => {
    let count = 0;
    for (const leaf of iterLeafBlocks()) {
      const used = new Set<number>();
      for (const p of leaf.params) {
        count++;
        const start = toLinear(p.offset);
        for (let i = start; i < start + KIND_BYTES[p.kind]; i++) {
          expect(used.has(i), `overlap in ${leaf.path}.${p.key}`).toBe(false);
          used.add(i);
        }
        if (p.kind !== 'ascii16') {
          const init = Number(p.init);
          expect(init >= p.min && init <= p.max, `${leaf.path}.${p.key} init`).toBe(true);
          expect(p.min + p.ofs).toBeGreaterThanOrEqual(0);
          expect(p.max + p.ofs).toBeLessThan(p.kind === 'int1' ? 128 : 16384);
        }
      }
    }
    expect(PARAMS.size).toBe(count);
  });

  it('matches the Python table size', () => {
    // 2106 readable + 1 write-only, checked against the amp on 2026-12-02
    expect(PARAMS.size).toBe(2107);
  });
});
