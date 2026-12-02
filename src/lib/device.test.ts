import { describe, expect, it } from 'vitest';
import { DeviceError, type MidiTransport, Nextone } from './device';
import { getParam, iterLeafBlocks, toRaw } from './params';
import { buildDt1, CMD_DT1, CMD_RQ1, encodeRaw, fromSevenBitBytes, isDt1, parseDt1, toLinear } from './protocol';

/** In-memory amp that answers identity requests and RQ1/DT1 like the real one. */
class FakeAmp implements MidiTransport {
  readonly mem = new Map<number, number>();
  readonly sent: number[][] = [];
  /** Split replies into chunks of this many data bytes. */
  chunk = Infinity;
  private listeners = new Set<(d: number[]) => void>();
  private writeOnly: [number, number][] = [];

  constructor(readonly deviceId = 0x10) {
    for (const leaf of iterLeafBlocks()) {
      if (!leaf.readable) {
        this.writeOnly.push([leaf.addr, leaf.addr + leaf.size]);
        continue;
      }
      for (const p of leaf.params) {
        const bytes = encodeRaw(toRaw(p, p.init), p.kind);
        bytes.forEach((b, i) => this.mem.set(leaf.addr + toLinear(p.offset) + i, b));
      }
    }
  }

  sendSysex(data: readonly number[]) {
    const d = [...data];
    this.sent.push(d);
    queueMicrotask(() => this.handle(d));
  }

  onSysex(cb: (d: number[]) => void) {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  close() {}

  emit(d: number[]) {
    for (const cb of [...this.listeners]) cb(d);
  }

  private handle(d: number[]) {
    if (d[0] === 0x7e && d[2] === 0x06 && d[3] === 0x01) {
      this.emit([0x7e, this.deviceId, 0x06, 0x02, 0x41, 0x57, 0x03, 0, 0, 2, 0, 0, 0]);
      return;
    }
    if (d[0] !== 0x41 || d[1] !== this.deviceId) return;
    const addr = fromSevenBitBytes(d.slice(7, 11));
    if (d[6] === CMD_RQ1) {
      const size = fromSevenBitBytes(d.slice(11, 15));
      if (this.writeOnly.some(([a, b]) => addr >= a && addr < b)) return; // silence, like the real amp
      for (let off = 0; off < size; off += this.chunk) {
        const n = Math.min(this.chunk, size - off);
        const bytes = Array.from({ length: n }, (_, i) => this.mem.get(addr + off + i) ?? 0);
        this.emit(buildDt1(this.deviceId, addr + off, bytes));
      }
    } else if (d[6] === CMD_DT1) {
      d.slice(11, -1).forEach((b, i) => this.mem.set(addr + i, b));
    }
  }
}

describe('Nextone', () => {
  it('identifies the amp and uses its device id', async () => {
    const fake = new FakeAmp(0x10);
    const amp = await Nextone.connect(fake);
    expect(amp.deviceId).toBe(0x10);
    expect(await amp.get('system.main.input_level')).toBe(20);
    expect(fake.sent[1][1]).toBe(0x10);
  });

  it('reads display values with offsets applied', async () => {
    const amp = await Nextone.connect(new FakeAmp());
    expect(await amp.get('temporary.common.name')).toBe('NEXTONE         ');
    expect(await amp.get('temporary.power_amp_6v6.bias')).toBe(7);
    expect(await amp.get('temporary.lead_v2.effect.delay_time')).toBe(400);
  });

  it('writes and reads back, including two-byte values', async () => {
    const fake = new FakeAmp();
    const amp = await Nextone.connect(fake);
    await amp.set('temporary.lead_v2.effect.delay_time', 1234);
    await amp.set('system.main.eq_low_gain', -7);
    expect(await amp.get('temporary.lead_v2.effect.delay_time')).toBe(1234);
    expect(await amp.get('system.main.eq_low_gain')).toBe(-7);
    expect(fake.mem.get(getParam('system.main.eq_low_gain').addr)).toBe(13);
  });

  it('rejects out-of-range values without sending', async () => {
    const fake = new FakeAmp();
    const amp = await Nextone.connect(fake);
    const before = fake.sent.length;
    await expect(amp.set('system.main.input_level', 41)).rejects.toThrow(RangeError);
    expect(fake.sent.length).toBe(before);
  });

  it('assembles replies split over several DT1s', async () => {
    const fake = new FakeAmp();
    fake.chunk = 5;
    const amp = await Nextone.connect(fake);
    const all = await amp.dump('temporary.lead_v2.effect');
    expect(all['temporary.lead_v2.effect.reverb_spring_color']).toBe(100);
    expect(Object.keys(all)).toHaveLength(29); // 32 bytes, three of them two-byte values
  });

  it('runs concurrent requests one at a time', async () => {
    const fake = new FakeAmp();
    const amp = await Nextone.connect(fake);
    const [a, b, c] = await Promise.all([
      amp.get('system.main.input_level'),
      amp.get('system.midi.pc_3'),
      amp.get('temporary.clean_ch.ns_release'),
    ]);
    expect([a, b, c]).toEqual([20, 3, 80]);
  });

  it('refuses to read write-only blocks and skips them in dumps', async () => {
    const amp = await Nextone.connect(new FakeAmp());
    await expect(amp.get('system.setup.tone_setting')).rejects.toThrow(DeviceError);
    const sys = await amp.dump('system');
    expect(Object.keys(sys).some((k) => k.startsWith('system.setup'))).toBe(false);
  });

  it('times out when the amp does not answer, then keeps working', async () => {
    const fake = new FakeAmp();
    const amp = await Nextone.connect(fake, { timeout: 50 });
    await expect(amp.read(getParam('system.setup.tone_setting').addr, 2)).rejects.toThrow(/timeout/);
    expect(await amp.get('system.main.input_level')).toBe(20);
  });

  it('reports unsolicited changes from the amp', async () => {
    const fake = new FakeAmp();
    const amp = await Nextone.connect(fake);
    const seen: [number, number[]][] = [];
    amp.onChange((addr, data) => seen.push([addr, data]));
    const addr = getParam('temporary.knob.bass').addr;
    fake.emit(buildDt1(fake.deviceId, addr, [99]));
    expect(seen).toEqual([[addr, [99]]]);
    expect(isDt1(buildDt1(0, 0, [0])) && parseDt1(buildDt1(0, 0, [0])).data).toEqual([0]);
  });

  it('does not report replies to its own reads as changes', async () => {
    const fake = new FakeAmp();
    fake.chunk = 3;
    const amp = await Nextone.connect(fake);
    const seen: number[] = [];
    amp.onChange((addr) => seen.push(addr));
    await amp.dump('temporary.common');
    await amp.get('system.main.input_level');
    expect(seen).toEqual([]);
  });
});
