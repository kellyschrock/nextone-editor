/**
 * UI state for the editor: the current value of every parameter, kept in sync
 * with the amp in both directions.
 *
 * - set() updates the UI at once and writes to the amp in the background.
 *   While a knob is being dragged only the latest value per parameter is
 *   sent, so writes never pile up.
 * - Changes the amp reports (front-panel knobs, linked parameters) are applied
 *   unless the user changed that parameter in the last moment, so a remote
 *   echo can't make a control jump back while it is being dragged.
 * - Without an amp it works offline, starting from the default values.
 */

import { type MidiTransport, Nextone, type NextoneOptions } from '../lib/device';
import { applyValues, readBlock } from '../lib/backup';
import { LIBRARY_KEYS, type LibraryPatch, loadIntoAmp, writeToSlot as writeLibraryToSlot } from '../lib/library';
import { findLeaves, PARAMS, type Value } from '../lib/params';
import { type Recipe, settingsToApply, settingsWithTweaks } from '../lib/recipe';

export type Status =
  | { state: 'offline' }
  | { state: 'connecting' }
  | { state: 'connected'; firmware: string }
  | { state: 'error'; message: string };

type Listener = (value: Value) => void;

/** The saved version of the sound being edited, for Compare. Values are keyed relative to the patch block. */
export interface Baseline {
  label: string;
  values: Record<string, Value>;
}

/** Blocks loaded on connect: the patch being edited, the system settings and the slot names. */
const LOAD_PREFIXES = ['temporary', 'system', 'custom1.common', 'custom2.common', 'custom3.common', 'custom4.common'];
/** TONE SETTING slots: 0 = PANEL, 1-3. Slot n is stored in the custom<n+1> block. */
export const SLOTS = [0, 1, 2, 3] as const;
export const SLOT_LABELS = ['PANEL', '1', '2', '3'];
export const slotNamePath = (slot: number) => `custom${slot + 1}.common.name`;
const TONE_SETTING = 'system.setup.tone_setting';
/** Time for the amp to load a TONE SETTING before we read it back (ms). */
const SLOT_LOAD_MS = 300;
/**
 * After a TONE SETTING button on the amp, it reports the new slot and then the
 * whole patch (about 130 ms). Once its reports pause this long, the patch is in (ms).
 */
const PANEL_SLOT_SETTLE_MS = 250;
/** Ignore amp reports for a parameter this long after the user changed it (ms). */
const LOCAL_HOLD_MS = 400;

export class AmpStore {
  private readonly values = new Map<string, Value>();
  private readonly listeners = new Map<string, Set<Listener>>();
  private readonly statusListeners = new Set<(s: Status) => void>();
  private readonly pending = new Map<string, Value>();
  private readonly lastLocal = new Map<string, number>();
  private flushing: Promise<void> | null = null;
  /** True while an editor operation (load, write, restore) is changing the amp. */
  private busy = false;
  private amp: Nextone | null = null;
  private unsubscribeAmp: (() => void) | null = null;
  private _status: Status = { state: 'offline' };
  private _activeSlot: number | null = null;
  /** While the amp sends the patch of a TONE SETTING chosen on its panel. */
  private panelSlotTimer: ReturnType<typeof setTimeout> | null = null;
  private _dirty = false;
  private _baseline: Baseline | null = null;
  /** While A/B is on the saved version: the user's edits, to put back. */
  private abStash: Record<string, Value> | null = null;
  private readonly abListeners = new Set<(listening: boolean) => void>();
  private readonly noticeListeners = new Set<(message: string) => void>();
  private readonly dirtyListeners = new Set<(dirty: boolean) => void>();
  private readonly slotListeners = new Set<(slot: number | null) => void>();
  /** How to take back the last recipe: the settings it changed, as they were before. */
  private recipeUndo: { name: string; values: Record<string, Value>; dirty: boolean; baseline: Baseline | null } | null = null;
  private readonly recipeListeners = new Set<() => void>();
  /** The last applied recipe and the sound right after applying it: what came after are the player's tweaks. */
  private appliedRecipe: { recipe: Recipe; after: Record<string, Value>; baseline: Baseline | null } | null = null;
  private readonly soundListeners = new Set<() => void>();

  constructor() {
    for (const [path, ref] of PARAMS) this.values.set(path, ref.param.init);
  }

  // ---- reading

  get(path: string): Value {
    const v = this.values.get(path);
    if (v === undefined) throw new Error(`unknown parameter ${path}`);
    return v;
  }

  getNumber(path: string): number {
    return Number(this.get(path));
  }

  /** Call `cb` now and whenever `path` changes. Returns an unsubscribe function. */
  watch(path: string, cb: Listener): () => void {
    let set = this.listeners.get(path);
    if (!set) this.listeners.set(path, (set = new Set()));
    set.add(cb);
    cb(this.get(path));
    return () => set!.delete(cb);
  }

  get status(): Status {
    return this._status;
  }

  onStatus(cb: (s: Status) => void): () => void {
    this.statusListeners.add(cb);
    cb(this._status);
    return () => this.statusListeners.delete(cb);
  }

  // ---- writing

  /** Set a parameter from the UI. */
  set(path: string, value: Value): void {
    if (this.values.get(path) === value) return;
    if (this.abStash && path.startsWith('temporary.')) {
      // Touching a control while hearing the saved version: go back to the edits, then apply the change.
      void this.leaveAb().then(
        () => this.set(path, value),
        (e) => this.notice(`Couldn’t switch back to your edits: ${(e as Error).message}`),
      );
      return;
    }
    this.lastLocal.set(path, performance.now());
    this.apply(path, value);
    if (path.startsWith('temporary.')) this.setDirty(true);
    if (this.amp) {
      this.pending.set(path, value);
      this.flushing ??= this.flush();
    }
  }

  /** Resolves when every pending write has been sent. */
  async settled(): Promise<void> {
    while (this.flushing) await this.flushing;
  }

  private async flush(): Promise<void> {
    try {
      while (this.amp && this.pending.size) {
        const [path, value] = this.pending.entries().next().value!;
        this.pending.delete(path);
        try {
          await this.amp.set(path, value);
        } catch (e) {
          this.setStatus({ state: 'error', message: `Writing ${path} failed: ${(e as Error).message}` });
        }
      }
    } finally {
      this.flushing = null;
    }
  }

  private apply(path: string, value: Value) {
    this.values.set(path, value);
    for (const cb of this.listeners.get(path) ?? []) cb(value);
    if (path.startsWith('temporary.')) for (const cb of this.soundListeners) cb();
  }

  /** Call `cb` whenever any setting of the current sound changes. */
  onSoundChange(cb: () => void): () => void {
    this.soundListeners.add(cb);
    return () => this.soundListeners.delete(cb);
  }

  private setStatus(s: Status) {
    this._status = s;
    for (const cb of this.statusListeners) cb(s);
  }

  // ---- TONE SETTING slots

  /**
   * The slot the current sound came from, or null if unknown: selected here or
   * on the amp's panel, or recognized on connect. TONE SETTING can't be read,
   * but the amp reports it when its buttons are pressed.
   */
  get activeSlot(): number | null {
    return this._activeSlot;
  }

  onActiveSlot(cb: (slot: number | null) => void): () => void {
    this.slotListeners.add(cb);
    cb(this._activeSlot);
    return () => this.slotListeners.delete(cb);
  }

  private setActiveSlot(slot: number | null) {
    this._activeSlot = slot;
    for (const cb of this.slotListeners) cb(slot);
  }

  /**
   * A TONE SETTING button was pressed on the amp. The amp reports the slot,
   * then sends the slot's whole patch; that patch is the saved version, not an
   * edit. Edits the amp held (including any kept for A/B) are gone on the amp too.
   */
  private panelSelectedSlot(slot: number) {
    this.setAbStash(null);
    this.setActiveSlot(slot);
    this.setDirty(false);
    this._baseline = null;
    this.panelSlotLoading();
  }

  /** (Re)start the wait for the panel-selected patch; when it ends, that patch becomes the baseline. */
  private panelSlotLoading() {
    if (this.panelSlotTimer !== null) clearTimeout(this.panelSlotTimer);
    this.panelSlotTimer = setTimeout(() => {
      this.panelSlotTimer = null;
      const slot = this._activeSlot;
      if (slot === null || !this.amp) return;
      this._baseline = { label: this.slotLabel(slot), values: this.temporarySnapshot() };
      this.setDirty(false);
    }, PANEL_SLOT_SETTLE_MS);
  }

  private leavingAb: Promise<void> | null = null;

  /** If A/B is on the saved version, go back to the edits (once, even if asked several times). */
  private leaveAb(): Promise<void> {
    if (!this.abStash) return Promise.resolve();
    this.leavingAb ??= this.abToggle().finally(() => (this.leavingAb = null));
    return this.leavingAb;
  }

  private requireAmp(): Nextone {
    if (!this.amp) throw new Error('Connect to the amp first.');
    return this.amp;
  }

  /** Re-read `prefix` from the amp into the store. */
  private async reload(prefix: string) {
    const amp = this.requireAmp();
    for (const leaf of findLeaves(prefix, true)) {
      const vals = await amp.readLeaf(leaf);
      for (const [k, v] of Object.entries(vals)) this.apply(`${leaf.path}.${k}`, v);
    }
  }

  /**
   * Load TONE SETTING `slot` on the amp. This replaces the patch being
   * edited; unsaved changes to it are lost (ask the user first).
   */
  async selectSlot(slot: number): Promise<void> {
    await this.leaveAb();
    const amp = this.requireAmp();
    await this.settled();
    await amp.set(TONE_SETTING, slot);
    this.values.set(TONE_SETTING, slot);
    await new Promise((r) => setTimeout(r, SLOT_LOAD_MS));
    await this.reload('temporary');
    this.setActiveSlot(slot);
    this.setDirty(false);
    this._baseline = { label: this.slotLabel(slot), values: this.temporarySnapshot() };
  }

  /** Name the patch being edited and save it into TONE SETTING `slot`. */
  async writeToSlot(slot: number, name: string): Promise<void> {
    await this.leaveAb();
    const amp = this.requireAmp();
    this.set('temporary.common.name', name.slice(0, 16).padEnd(16, ' '));
    await this.settled();
    await amp.writePatch(slot);
    await this.reload(`custom${slot + 1}.common`);
    this.setActiveSlot(slot);
    this.setDirty(false);
    this._baseline = { label: this.slotLabel(slot), values: this.temporarySnapshot() };
  }

  /**
   * Run `fn` with the amp once pending edits are sent, then reload everything
   * the editor shows (the amp may have changed any of it).
   */
  async withAmp<T>(fn: (amp: Nextone) => Promise<T>): Promise<T> {
    const amp = this.requireAmp();
    await this.settled();
    this.busy = true;
    try {
      return await fn(amp);
    } finally {
      try {
        if (this.amp === amp) for (const prefix of LOAD_PREFIXES) await this.reload(prefix);
      } finally {
        this.busy = false;
      }
    }
  }

  /**
   * Work out whether the current sound has unsaved changes by comparing it
   * with the four stored slots. One exact match: that slot is active and
   * nothing is unsaved. No match: there are unsaved changes (e.g. knobs
   * turned on the amp before connecting). Several identical matches: clean,
   * but which slot is active stays unknown.
   */
  private async detectCurrentSlot(amp: Nextone) {
    const current = await readBlock(amp, 'temporary');
    const matches: number[] = [];
    for (const slot of SLOTS) {
      const stored = await readBlock(amp, `custom${slot + 1}`);
      if (Object.keys(current).every((k) => current[k] === stored[k])) matches.push(slot);
    }
    this.setActiveSlot(matches.length === 1 ? matches[0] : null);
    this.setDirty(matches.length === 0);
    this._baseline = matches.length ? { label: this.slotLabel(matches[0]), values: current } : null;
  }

  // ---- compare

  /** The saved version of the current sound (the slot or library patch it came from), if known. */
  get baseline(): Baseline | null {
    return this._baseline;
  }

  /** The current sound as the editor shows it, keyed relative to the patch block. */
  temporarySnapshot(): Record<string, Value> {
    const out: Record<string, Value> = {};
    for (const [path, v] of this.values) if (path.startsWith('temporary.')) out[path.slice('temporary.'.length)] = v;
    return out;
  }

  /** Read a stored slot's values from the amp (keyed relative to the patch block). */
  async readSlot(slot: number): Promise<Record<string, Value>> {
    const amp = this.requireAmp();
    await this.settled();
    return readBlock(amp, `custom${slot + 1}`);
  }

  /** The stored slot whose settings are closest to the current sound. */
  async closestSlot(): Promise<{ slot: number; values: Record<string, Value>; differing: number }> {
    const current = this.temporarySnapshot();
    let best: { slot: number; values: Record<string, Value>; differing: number } | null = null;
    for (const slot of SLOTS) {
      const values = await this.readSlot(slot);
      const differing = LIBRARY_KEYS.filter((k) => current[k] !== values[k]).length;
      if (!best || differing < best.differing) best = { slot, values, differing };
    }
    return best!;
  }

  /** Use `baseline` as the saved version for Compare and A/B. */
  setBaseline(baseline: Baseline): void {
    this._baseline = baseline;
  }

  slotLabel(slot: number): string {
    return `TONE SETTING ${SLOT_LABELS[slot]} “${String(this.get(slotNamePath(slot))).trimEnd()}”`;
  }

  // ---- notices

  /** Messages the UI should show briefly (e.g. a background switch that failed). */
  onNotice(cb: (message: string) => void): () => void {
    this.noticeListeners.add(cb);
    return () => this.noticeListeners.delete(cb);
  }

  private notice(message: string) {
    for (const cb of this.noticeListeners) cb(message);
  }

  // ---- A/B

  /** True while the amp plays the saved version (A) instead of the edits (B). */
  get abListening(): boolean {
    return this.abStash !== null;
  }

  onAb(cb: (listening: boolean) => void): () => void {
    this.abListeners.add(cb);
    cb(this.abListening);
    return () => this.abListeners.delete(cb);
  }

  private setAbStash(stash: Record<string, Value> | null) {
    this.abStash = stash;
    for (const cb of this.abListeners) cb(stash !== null);
  }

  /**
   * Switch the amp between the edits and the saved version. Going to the
   * saved version first reads the edits from the amp, so going back puts
   * them back exactly. Both directions are verified.
   */
  async abToggle(progress?: (m: string) => void): Promise<void> {
    if (this.abStash) {
      const stash = this.abStash;
      await this.withAmp((amp) => applyValues(amp, 'temporary', stash, 'Back to your edits', progress));
      this.setAbStash(null);
      return;
    }
    let base = this._baseline;
    if (!base) {
      // No remembered saved version (e.g. the slot was loaded before connecting): use the closest slot.
      if (!this.amp) throw new Error('There is no saved version to compare with.');
      const c = await this.closestSlot();
      base = { label: `${this.slotLabel(c.slot)} (closest match)`, values: c.values };
      this._baseline = base;
    }
    let stash: Record<string, Value> = {};
    await this.withAmp(async (amp) => {
      stash = await readBlock(amp, 'temporary');
      await applyValues(amp, 'temporary', base.values, 'Saved version', progress);
    });
    this.setAbStash(stash);
  }

  // ---- unsaved changes

  /** True when the current sound has changes not saved to a slot or loaded from the library. */
  get dirty(): boolean {
    return this._dirty;
  }

  onDirty(cb: (dirty: boolean) => void): () => void {
    this.dirtyListeners.add(cb);
    cb(this._dirty);
    return () => this.dirtyListeners.delete(cb);
  }

  /** The current sound was just saved somewhere (e.g. the library): it has no unsaved changes. */
  markSaved(baseline?: Baseline): void {
    this.setDirty(false);
    if (baseline) this._baseline = baseline;
  }

  private setDirty(d: boolean) {
    if (d === this._dirty) return;
    this._dirty = d;
    for (const cb of this.dirtyListeners) cb(d);
  }

  // ---- library

  /** The current sound's values (relative to the patch block), read from the amp if connected. */
  async currentPatchValues(): Promise<Record<string, Value>> {
    if (this.amp) return this.withAmp((amp) => readBlock(amp, 'temporary'));
    const out: Record<string, Value> = {};
    for (const [path, v] of this.values) if (path.startsWith('temporary.')) out[path.slice('temporary.'.length)] = v;
    return out;
  }

  /** Load a library patch into the current sound (on the amp if connected, otherwise just in the editor). */
  async loadLibraryPatch(patch: LibraryPatch, progress?: (m: string) => void): Promise<void> {
    await this.leaveAb();
    if (this.amp) {
      await this.withAmp((amp) => loadIntoAmp(amp, patch, progress));
    } else {
      for (const [k, v] of Object.entries(patch.values)) this.apply(`temporary.${k}`, v);
    }
    this.setActiveSlot(null);
    this.setDirty(false);
    this._baseline = { label: `library patch “${patch.name}”`, values: { ...patch.values } };
  }

  /** Load a library patch and save it into TONE SETTING `slot`. */
  async writeLibraryPatch(patch: LibraryPatch, slot: number, progress?: (m: string) => void): Promise<void> {
    await this.leaveAb();
    await this.withAmp((amp) => writeLibraryToSlot(amp, patch, slot, progress));
    this.setActiveSlot(slot);
    this.setDirty(false);
    this._baseline = { label: this.slotLabel(slot), values: { ...patch.values } };
  }

  // ---- recipes

  /**
   * Apply a recipe to the current sound: only its settings change, as unsaved
   * edits. The saved version stays as it was, so Compare and A/B show what the
   * recipe did, and undoRecipe() takes it back. Returns how many settings changed.
   */
  async applyRecipe(recipe: Recipe, progress?: (m: string) => void): Promise<number> {
    await this.leaveAb();
    await this.settled();
    const settings = settingsToApply(recipe.settings);
    const keys = Object.keys(settings);
    const before = this.temporarySnapshot();
    const undo = { name: recipe.name, values: Object.fromEntries(keys.map((k) => [k, before[k]])), dirty: this._dirty, baseline: this._baseline };
    const remember = () => {
      this.setDirty(true);
      this.recipeUndo = undo;
      for (const cb of this.recipeListeners) cb();
    };
    let changed: number;
    if (this.amp) {
      try {
        changed = await this.withAmp((amp) => applyValues(amp, 'temporary', settings, `Applying “${recipe.name}”`, progress));
      } catch (e) {
        // Partly applied (some settings didn't take): still an edit, and still undoable.
        const now = this.temporarySnapshot();
        if (keys.some((k) => now[k] !== before[k])) remember();
        throw e;
      }
    } else {
      changed = keys.filter((k) => before[k] !== settings[k]).length;
      for (const k of keys) this.apply(`temporary.${k}`, settings[k]);
    }
    if (changed) remember();
    this.appliedRecipe = { recipe, after: this.temporarySnapshot(), baseline: this._baseline };
    for (const cb of this.recipeListeners) cb();
    return changed;
  }

  /**
   * The last applied recipe with the changes made since (front panel or editor),
   * or null if nothing changed since or another sound was loaded.
   */
  /** The tweaks were saved as `recipe`: count from here, so only later changes are new tweaks. */
  recipeTweaked(recipe: Recipe) {
    if (!this.appliedRecipe) return;
    this.appliedRecipe = { ...this.appliedRecipe, recipe, after: this.temporarySnapshot() };
    for (const cb of this.recipeListeners) cb();
  }

  recipeTweaks(): { recipe: Recipe; settings: Record<string, Value> } | null {
    const a = this.appliedRecipe;
    if (!a || a.baseline !== this._baseline) return null;
    const settings = settingsWithTweaks(a.recipe, a.after, this.temporarySnapshot());
    return settings && { recipe: a.recipe, settings };
  }

  /** Name of the recipe undoRecipe() would take back, or null. Only while the saved version is unchanged. */
  get undoableRecipe(): string | null {
    return this.recipeUndo && this.recipeUndo.baseline === this._baseline ? this.recipeUndo.name : null;
  }

  onRecipe(cb: () => void): () => void {
    this.recipeListeners.add(cb);
    return () => this.recipeListeners.delete(cb);
  }

  /** Put back the settings the last recipe changed, as they were before it. */
  async undoRecipe(progress?: (m: string) => void): Promise<void> {
    const undo = this.recipeUndo;
    if (!undo || this.undoableRecipe === null) throw new Error('There is no recipe to undo.');
    await this.leaveAb();
    await this.settled();
    if (this.amp) {
      await this.withAmp((amp) => applyValues(amp, 'temporary', undo.values, `Undoing “${undo.name}”`, progress));
    } else {
      for (const [k, v] of Object.entries(undo.values)) this.apply(`temporary.${k}`, v);
    }
    this.recipeUndo = null;
    this.appliedRecipe = null; // taken back: there is nothing to tweak any more
    // Other edits may have followed the recipe: compare with the saved version when there is one.
    const base = this._baseline;
    const now = this.temporarySnapshot();
    this.setDirty(base ? LIBRARY_KEYS.some((k) => k in base.values && now[k] !== base.values[k]) : undo.dirty);
    for (const cb of this.recipeListeners) cb();
  }

  // ---- connection

  /** Connect to the amp and load its current settings. */
  async connect(openTransport: () => Promise<MidiTransport>, opts: NextoneOptions = {}): Promise<void> {
    await this.disconnect();
    this.setStatus({ state: 'connecting' });
    try {
      const amp = await Nextone.connect(await openTransport(), opts);
      // Apply amp reports, except for parameters the user is moving right now.
      this.unsubscribeAmp = amp.onParamChange((path, value) => {
        if (!this.values.has(path)) return;
        if (path === TONE_SETTING) {
          // A TONE SETTING button on the amp (our own selects and restores don't echo).
          this.values.set(path, value);
          if (!this.busy && typeof value === 'number') this.panelSelectedSlot(value);
          return;
        }
        if (this.panelSlotTimer !== null && path.startsWith('temporary.')) {
          // Part of the patch the amp sends after a TONE SETTING button: take it as is.
          this.apply(path, value);
          this.panelSlotLoading();
          return;
        }
        const t = this.lastLocal.get(path);
        if (t !== undefined && performance.now() - t < LOCAL_HOLD_MS) return;
        if (this.pending.has(path)) return;
        if (this.abStash && !this.busy && path.startsWith('temporary.')) {
          // A knob turned on the amp while hearing the saved version: that's editing,
          // so go back to the edits and keep the knob's new value.
          void this.leaveAb().then(
            () => this.set(path, value),
            (e) => this.notice(`Couldn’t switch back to your edits: ${(e as Error).message}`),
          );
          return;
        }
        this.apply(path, value);
        if (path.startsWith('temporary.') && !this.busy) this.setDirty(true);
      });
      for (const prefix of LOAD_PREFIXES) {
        for (const leaf of findLeaves(prefix, true)) {
          const vals = await amp.readLeaf(leaf);
          for (const [k, v] of Object.entries(vals)) this.apply(`${leaf.path}.${k}`, v);
        }
      }
      this.amp = amp;
      await this.detectCurrentSlot(amp);
      const rev = amp.identity?.revision ?? [];
      this.setStatus({ state: 'connected', firmware: rev.map((b) => b.toString(16).padStart(2, '0')).join(' ') });
    } catch (e) {
      this.unsubscribeAmp?.();
      this.unsubscribeAmp = null;
      this.setStatus({ state: 'error', message: (e as Error).message });
      throw e;
    }
  }

  async disconnect(): Promise<void> {
    const amp = this.amp;
    if (!amp) return;
    if (this.abStash) {
      try {
        await this.abToggle(); // don't leave the amp on the saved version
      } catch {
        /* disconnecting anyway */
      }
    }
    await this.settled();
    this.amp = null;
    if (this.panelSlotTimer !== null) clearTimeout(this.panelSlotTimer);
    this.panelSlotTimer = null;
    this.unsubscribeAmp?.();
    this.unsubscribeAmp = null;
    await amp.close();
    this.setStatus({ state: 'offline' });
  }
}
