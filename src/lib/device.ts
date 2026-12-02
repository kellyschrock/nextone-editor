/** Talking to a connected Nextone over any MIDI transport. */

import {
  buildDt1,
  buildRq1,
  CMD_PATCH_WRITE,
  decodeRaw,
  EDITOR_COMM_LEVEL,
  EDITOR_COMM_MODE,
  EDITOR_COMM_REVISION,
  encodeRaw,
  IDENTITY_REQUEST,
  SUPPORTED_COMM_LEVEL,
  type Identity,
  isDt1,
  KIND_BYTES,
  parseDt1,
  parseIdentityReply,
  toLinear,
  toWire,
} from './protocol';
import { findLeaves, fromRaw, getParam, type LeafBlock, PARAMS_BY_ADDR, toRaw, type Value } from './params';

/** Minimal MIDI connection. SysEx data is passed without the F0/F7 framing. */
export interface MidiTransport {
  sendSysex(data: readonly number[]): void;
  /** Subscribe to incoming SysEx. Returns an unsubscribe function. */
  onSysex(cb: (data: number[]) => void): () => void;
  close(): void;
}

export class DeviceError extends Error {
  override name = 'DeviceError';
}

export interface NextoneOptions {
  /** Minimum gap between outgoing messages (ms). */
  sendInterval?: number;
  /** How long to wait for a reply (ms). */
  timeout?: number;
  /**
   * Turn on editor communication mode while connected (default true). With it
   * on, the amp reports every front-panel change as a DT1 (see onChange).
   */
  editorMode?: boolean;
}

export interface Communication {
  level: number;
  revision: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class Nextone {
  identity: Identity | null = null;
  deviceId = 0;
  /** Set when editor communication mode was turned on. */
  communication: Communication | null = null;

  private readonly sendInterval: number;
  private readonly timeout: number;
  private readonly editorMode: boolean;
  private closed = false;
  private lastSend = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly changeListeners = new Set<(addr: number, data: number[]) => void>();
  private readonly unsubscribe: () => void;
  /** Address range of the read in flight; DT1s inside it are replies, not changes. */
  private pendingRead: { addr: number; size: number } | null = null;

  private constructor(readonly transport: MidiTransport, opts: NextoneOptions) {
    this.sendInterval = opts.sendInterval ?? 20;
    this.timeout = opts.timeout ?? 2000;
    this.editorMode = opts.editorMode ?? true;
    // Forward DT1s we didn't ask for (e.g. someone turning a knob on the amp).
    // A change that lands inside the range of a read in flight is treated as
    // part of the reply; the read result then carries the new value.
    this.unsubscribe = transport.onSysex((msg) => {
      if (!isDt1(msg) || this.changeListeners.size === 0) return;
      try {
        const { addr, data } = parseDt1(msg, this.deviceId);
        const r = this.pendingRead;
        if (r && addr >= r.addr && addr + data.length <= r.addr + r.size) return;
        for (const cb of this.changeListeners) cb(addr, data);
      } catch {
        /* ignore malformed */
      }
    });
  }

  /** Connect over `transport`, identify the amp and (by default) enter editor mode. */
  static async connect(transport: MidiTransport, opts: NextoneOptions = {}): Promise<Nextone> {
    const amp = new Nextone(transport, opts);
    try {
      await amp.identify();
      if (amp.editorMode) await amp.enterEditorMode();
    } catch (e) {
      await amp.close();
      throw e;
    }
    return amp;
  }

  /** Leave editor mode (if on) and close the transport. Safe to call twice. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.communication) {
      try {
        await this.write(toLinear(EDITOR_COMM_MODE), [0]);
        await sleep(this.sendInterval); // let the message leave before closing the port
      } catch {
        /* closing anyway */
      }
      this.communication = null;
    }
    this.unsubscribe();
    this.transport.close();
  }

  /** Called with (linear addr, data) for DT1 messages the amp sends. Returns an unsubscribe function. */
  onChange(cb: (addr: number, data: number[]) => void): () => void {
    this.changeListeners.add(cb);
    return () => this.changeListeners.delete(cb);
  }

  /**
   * Called with (parameter path, display value) for each parameter covered by
   * a change the amp reports. One front-panel knob can move several
   * parameters (e.g. the delay knob also sets the delay effect level).
   */
  onParamChange(cb: (path: string, value: Value) => void): () => void {
    return this.onChange((addr, data) => {
      for (let i = 0; i < data.length; i++) {
        const ref = PARAMS_BY_ADDR.get(addr + i);
        if (!ref) continue;
        const n = KIND_BYTES[ref.param.kind];
        if (i + n > data.length) continue;
        cb(ref.path, fromRaw(ref.param, decodeRaw(data.slice(i, i + n), ref.param.kind)));
      }
    });
  }

  // ---- low level

  /** Run `fn` after every earlier request has finished. The amp handles one at a time. */
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async send(data: readonly number[]): Promise<void> {
    const wait = this.sendInterval - (performance.now() - this.lastSend);
    if (wait > 0) await sleep(wait);
    this.transport.sendSysex(data);
    this.lastSend = performance.now();
  }

  /** Send `request` and resolve when `accept` returns a non-undefined value for a reply. */
  private request<T>(request: readonly number[], accept: (msg: number[]) => T | undefined, what: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const unsub = this.transport.onSysex((msg) => {
        let result: T | undefined;
        try {
          result = accept(msg);
        } catch (e) {
          finish();
          reject(e);
          return;
        }
        if (result !== undefined) {
          finish();
          resolve(result);
        }
      });
      const finish = () => {
        unsub();
        if (timer !== undefined) clearTimeout(timer);
      };
      this.send(request).then(
        () => {
          timer = setTimeout(() => {
            finish();
            reject(new DeviceError(`timeout: ${what}`));
          }, this.timeout);
        },
        (e) => {
          finish();
          reject(e);
        },
      );
    });
  }

  private identify(): Promise<void> {
    return this.exclusive(async () => {
      const id = await this.request([...IDENTITY_REQUEST], (m) => parseIdentityReply(m) ?? undefined, 'identity reply');
      this.identity = id;
      this.deviceId = id.deviceId;
    });
  }

  /** The official editor's handshake. Order matters: the revision only answers once the mode is on. */
  private async enterEditorMode(): Promise<void> {
    const [level] = await this.read(toLinear(EDITOR_COMM_LEVEL), 1);
    if (level !== SUPPORTED_COMM_LEVEL) {
      throw new DeviceError(
        `amp communication level ${level} is not supported (expected ${SUPPORTED_COMM_LEVEL}); ` +
          (level > SUPPORTED_COMM_LEVEL ? 'this editor may be too old for the amp firmware' : 'the amp firmware may need an update'),
      );
    }
    await this.write(toLinear(EDITOR_COMM_MODE), [1]);
    this.communication = { level, revision: -1 };
    const [revision] = await this.read(toLinear(EDITOR_COMM_REVISION), 1);
    this.communication = { level, revision };
  }

  /** Read `size` bytes at linear `addr`. Handles replies split over several DT1s. */
  read(addr: number, size: number): Promise<number[]> {
    return this.exclusive(async () => {
      const buf = new Map<number, number>();
      this.pendingRead = { addr, size };
      try {
        return await this.readRequest(addr, size, buf);
      } finally {
        this.pendingRead = null;
      }
    });
  }

  private readRequest(addr: number, size: number, buf: Map<number, number>): Promise<number[]> {
    return this.request(
      buildRq1(this.deviceId, addr, size),
      (msg) => {
        if (!isDt1(msg)) return undefined;
        const r = parseDt1(msg, this.deviceId);
        r.data.forEach((b, i) => {
          const a = r.addr + i;
          if (a >= addr && a < addr + size) buf.set(a, b);
        });
        if (buf.size < size) return undefined;
        return Array.from({ length: size }, (_, i) => buf.get(addr + i)!);
      },
      `reading ${size} bytes at ${toWire(addr).toString(16).padStart(8, '0')}`,
    );
  }

  /**
   * Save the current patch into TONE SETTING slot `slot` (0 = PANEL, 1-3).
   * Resolves once the amp acknowledges the write.
   */
  writePatch(slot: number): Promise<void> {
    if (!Number.isInteger(slot) || slot < 0 || slot > 3) throw new RangeError(`slot ${slot} outside 0..3`);
    const addr = toLinear(CMD_PATCH_WRITE);
    return this.exclusive(() =>
      this.request(
        buildDt1(this.deviceId, addr, [0, slot]),
        (msg) => (isDt1(msg) && parseDt1(msg, this.deviceId).addr === addr ? true : undefined),
        `patch write acknowledgement for slot ${slot}`,
      ).then(() => undefined),
    );
  }

  /** Write raw bytes at linear `addr`. */
  write(addr: number, data: readonly number[]): Promise<void> {
    return this.exclusive(() => this.send(buildDt1(this.deviceId, addr, data)));
  }

  // ---- parameter level

  /** Read one leaf block. Returns raw values keyed by parameter key. */
  async readRawLeaf(leaf: LeafBlock): Promise<Record<string, Value>> {
    if (!leaf.readable) throw new DeviceError(`${leaf.path} is write-only`);
    const data = await this.read(leaf.addr, leaf.size);
    const out: Record<string, Value> = {};
    for (const p of leaf.params) {
      const start = toLinear(p.offset);
      out[p.key] = decodeRaw(data.slice(start, start + KIND_BYTES[p.kind]), p.kind);
    }
    return out;
  }

  /** Read one leaf block. Returns display values keyed by parameter key. */
  async readLeaf(leaf: LeafBlock): Promise<Record<string, Value>> {
    const raw = await this.readRawLeaf(leaf);
    const out: Record<string, Value> = {};
    for (const p of leaf.params) out[p.key] = fromRaw(p, raw[p.key]);
    return out;
  }

  /** Read every readable parameter under `prefix`. Returns display values keyed by full path. */
  async dump(prefix = ''): Promise<Record<string, Value>> {
    const out: Record<string, Value> = {};
    for (const leaf of findLeaves(prefix, true)) {
      for (const [k, v] of Object.entries(await this.readLeaf(leaf))) out[`${leaf.path}.${k}`] = v;
    }
    return out;
  }

  /**
   * Write a whole leaf block in one message. `values` must hold every
   * parameter of the block (keyed by parameter key, display values).
   */
  async writeLeaf(leaf: LeafBlock, values: Record<string, Value>): Promise<void> {
    const bytes = new Array<number>(leaf.size).fill(0);
    for (const p of leaf.params) {
      if (!(p.key in values)) throw new RangeError(`${leaf.path}.${p.key} missing for block write`);
      const raw = toRaw(p, values[p.key]);
      encodeRaw(raw, p.kind).forEach((b, i) => (bytes[toLinear(p.offset) + i] = b));
    }
    await this.write(leaf.addr, bytes);
  }

  async get(path: string): Promise<Value> {
    const ref = getParam(path);
    if (!ref.readable) throw new DeviceError(`${path} is write-only (the amp does not answer reads)`);
    const data = await this.read(ref.addr, KIND_BYTES[ref.param.kind]);
    return fromRaw(ref.param, decodeRaw(data, ref.param.kind));
  }

  async set(path: string, value: Value): Promise<void> {
    const ref = getParam(path);
    const raw = toRaw(ref.param, value); // validates range
    await this.write(ref.addr, encodeRaw(raw, ref.param.kind));
  }
}
