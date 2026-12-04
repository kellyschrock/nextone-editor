/**
 * In-memory stand-in for the amp, for tests and offline development. It
 * answers identity requests, the editor handshake, RQ1 and DT1 the way the
 * real amp does.
 */

import type { MidiTransport } from './device';
import { BOOST_TYPES_IGNORED } from './display';
import { fromRaw, getParam, iterLeafBlocks, toRaw, type Value } from './params';
import { buildDt1, CMD_DT1, CMD_RQ1, decodeRaw, encodeRaw, fromSevenBitBytes, KIND_BYTES, toLinear } from './protocol';

export class FakeAmp implements MidiTransport {
  readonly mem = new Map<number, number>();
  readonly sent: number[][] = [];
  /** Split replies into chunks of this many data bytes. */
  chunk = Infinity;
  private listeners = new Set<(d: number[]) => void>();
  private writeOnly: [number, number][] = [];
  /** Addresses of every boost_type: like the real amp, writes of types it doesn't have are dropped. */
  private boostTypeAddrs = new Set(
    [...iterLeafBlocks()].flatMap((leaf) => leaf.params.filter((p) => p.key === 'boost_type').map((p) => leaf.addr + toLinear(p.offset))),
  );

  static readonly LEVEL = toLinear(0x7f000000);
  static readonly MODE = toLinear(0x7f000001);
  static readonly REVISION = toLinear(0x7f000003);
  static readonly PATCH_WRITE = toLinear(0x7f000104);
  static readonly TONE_SETTING = toLinear(0x00010000);

  constructor(readonly deviceId = 0x10, commLevel = 2) {
    this.mem.set(FakeAmp.LEVEL, commLevel);
    this.mem.set(FakeAmp.MODE, 0);
    this.mem.set(FakeAmp.REVISION, 0);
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

  get editorMode() {
    return this.mem.get(FakeAmp.MODE) === 1;
  }

  /** Someone turns a knob: update memory, and report it if editor mode is on. */
  panel(path: string, value: number) {
    const ref = getParam(path);
    const bytes = encodeRaw(toRaw(ref.param, value), ref.param.kind);
    bytes.forEach((b, i) => this.mem.set(ref.addr + i, b));
    if (this.editorMode) this.emit(buildDt1(this.deviceId, ref.addr, bytes));
  }

  /**
   * Someone presses a TONE SETTING button: load the slot and, in editor mode,
   * report it the way the real amp does (the slot, then the whole patch).
   */
  pressSlot(slot: number) {
    this.copyPatch(`custom${slot + 1}`, 'temporary');
    this.mem.set(FakeAmp.TONE_SETTING, 0);
    this.mem.set(FakeAmp.TONE_SETTING + 1, slot);
    if (!this.editorMode) return;
    this.emit(buildDt1(this.deviceId, FakeAmp.TONE_SETTING, [0, slot]));
    const leaves = Array.from(iterLeafBlocks()).filter((l) => l.path.startsWith('temporary.'));
    const start = Math.min(...leaves.map((l) => l.addr));
    const end = Math.max(...leaves.map((l) => l.addr + l.size));
    for (let a = start; a < end; a += 241) {
      const n = Math.min(241, end - a);
      this.emit(buildDt1(this.deviceId, a, Array.from({ length: n }, (_, i) => this.mem.get(a + i) ?? 0)));
    }
  }

  /** Current display value of `path` in the fake amp's memory. */
  value(path: string): Value {
    const ref = getParam(path);
    const bytes = Array.from({ length: KIND_BYTES[ref.param.kind] }, (_, i) => this.mem.get(ref.addr + i) ?? 0);
    return fromRaw(ref.param, decodeRaw(bytes, ref.param.kind));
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
      if (addr === FakeAmp.REVISION && !this.editorMode) return; // only answers in editor mode
      for (let off = 0; off < size; off += this.chunk) {
        const n = Math.min(this.chunk, size - off);
        const bytes = Array.from({ length: n }, (_, i) => this.mem.get(addr + off + i) ?? 0);
        this.emit(buildDt1(this.deviceId, addr + off, bytes));
      }
    } else if (d[6] === CMD_DT1) {
      const data = d.slice(11, -1);
      if (addr === FakeAmp.PATCH_WRITE) {
        // Save the temporary patch into slot data[1], then acknowledge.
        this.copyPatch('temporary', `custom${data[1] + 1}`);
        this.emit(buildDt1(this.deviceId, addr, data));
        return;
      }
      data.forEach((b, i) => {
        if (this.boostTypeAddrs.has(addr + i) && BOOST_TYPES_IGNORED.has(b)) return;
        this.mem.set(addr + i, b);
      });
      if (addr === FakeAmp.TONE_SETTING && data.length === 2) {
        // Selecting a TONE SETTING loads that slot into the temporary patch.
        this.copyPatch(`custom${((data[0] << 7) | data[1]) + 1}`, 'temporary');
      }
    }
  }

  /** Copy every patch parameter byte from one patch block to another (e.g. temporary -> custom2). */
  copyPatch(from: string, to: string) {
    for (const leaf of iterLeafBlocks()) {
      if (!leaf.path.startsWith(from + '.')) continue;
      const dest = getParam(`${to}${leaf.path.slice(from.length)}.${leaf.params[0].key}`).addr - toLinear(leaf.params[0].offset);
      for (let i = 0; i < leaf.size; i++) {
        const b = this.mem.get(leaf.addr + i);
        if (b !== undefined) this.mem.set(dest + i, b);
      }
    }
  }
}
