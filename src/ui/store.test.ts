import { describe, expect, it, vi } from 'vitest';
import { FakeAmp } from '../lib/fake-amp';
import { makePatch } from '../lib/library';
import { getParam } from '../lib/params';
import { parseRecipe, RECIPE_FORMAT } from '../lib/recipe';
import { AmpStore, slotNamePath } from './store';

/** The fake amp doesn't need the real amp's 20 ms message pacing. */
const FAST = { sendInterval: 0 };

const connected = async () => {
  const fake = new FakeAmp();
  const store = new AmpStore();
  await store.connect(async () => fake, FAST);
  return { fake, store };
};

describe('AmpStore', () => {
  it('works offline from default values', () => {
    const store = new AmpStore();
    expect(store.status.state).toBe('offline');
    expect(store.get('temporary.lead_v2.effect.delay_time')).toBe(400);
    store.set('temporary.lead_v2.effect.delay_time', 500);
    expect(store.get('temporary.lead_v2.effect.delay_time')).toBe(500);
  });

  it('loads the amp settings on connect', async () => {
    const fake = new FakeAmp();
    fake.panel('temporary.ch_special.lead_bass', 77);
    const store = new AmpStore();
    await store.connect(async () => fake, FAST);
    expect(store.status.state).toBe('connected');
    expect(store.get('temporary.ch_special.lead_bass')).toBe(77);
  });

  it('notifies watchers immediately and on change', async () => {
    const { store } = await connected();
    const seen: unknown[] = [];
    store.watch('temporary.lead_ch.eq_low_gain', (v) => seen.push(v));
    store.set('temporary.lead_ch.eq_low_gain', -3);
    expect(seen).toEqual([0, -3]);
  });

  it('writes changes to the amp', async () => {
    const { fake, store } = await connected();
    store.set('temporary.lead_ch.eq_low_gain', -3);
    await store.settled();
    expect(fake.value('temporary.lead_ch.eq_low_gain')).toBe(-3);
  });

  it('sends only the latest value during a fast drag', async () => {
    const { fake, store } = await connected();
    const before = fake.sent.length;
    for (let v = 1; v <= 50; v++) store.set('temporary.ch_special.lead_treble', v);
    await store.settled();
    expect(fake.value('temporary.ch_special.lead_treble')).toBe(50);
    expect(fake.sent.length - before).toBeLessThan(5);
  });

  it('applies front-panel changes from the amp', async () => {
    const { fake, store } = await connected();
    fake.panel('temporary.ch_special.lead_middle', 12);
    expect(store.get('temporary.ch_special.lead_middle')).toBe(12);
  });

  it('ignores amp reports for a parameter the user just moved', async () => {
    vi.useFakeTimers({ toFake: ['performance'] });
    try {
      const { fake, store } = await connected();
      store.set('temporary.ch_special.lead_middle', 80);
      fake.panel('temporary.ch_special.lead_middle', 10); // stale echo
      expect(store.get('temporary.ch_special.lead_middle')).toBe(80);
      vi.advanceTimersByTime(1000);
      await store.settled();
      fake.panel('temporary.ch_special.lead_middle', 10); // real change later on
      expect(store.get('temporary.ch_special.lead_middle')).toBe(10);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports connection errors and stays usable offline', async () => {
    const store = new AmpStore();
    await expect(store.connect(async () => new FakeAmp(0x10, 3), FAST)).rejects.toThrow();
    expect(store.status.state).toBe('error');
    store.set('temporary.lead_ch.ns_sw', 1);
    expect(store.get('temporary.lead_ch.ns_sw')).toBe(1);
  });

  it('leaves editor mode on disconnect', async () => {
    const { fake, store } = await connected();
    await store.disconnect();
    expect(fake.editorMode).toBe(false);
    expect(store.status.state).toBe('offline');
  });

  it('loads the TONE SETTING slot names on connect', async () => {
    const fake = new FakeAmp();
    fake.copyPatch('temporary', 'custom2');
    const store = new AmpStore();
    store.set(slotNamePath(1), 'stale');
    await store.connect(async () => fake, FAST);
    expect(store.get(slotNamePath(1))).toBe(fake.value('custom2.common.name'));
  });

  it('saves the current patch into a slot with a new name', async () => {
    const { fake, store } = await connected();
    store.set('temporary.ch_special.lead_bass', 91);
    await store.writeToSlot(2, 'MY CRUNCH');
    expect(fake.value('custom3.common.name')).toBe('MY CRUNCH       ');
    expect(fake.value('custom3.ch_special.lead_bass')).toBe(91);
    expect(store.get(slotNamePath(2))).toBe('MY CRUNCH       ');
    expect(store.activeSlot).toBe(2);
  });

  it('loads a slot into the patch being edited', async () => {
    const { fake, store } = await connected();
    store.set('temporary.ch_special.lead_bass', 12);
    await store.writeToSlot(1, 'SLOT ONE');
    store.set('temporary.ch_special.lead_bass', 99);
    store.set('temporary.common.name', 'SCRATCH');
    await store.settled();
    await store.selectSlot(1);
    expect(store.get('temporary.ch_special.lead_bass')).toBe(12);
    expect(store.get('temporary.common.name')).toBe('SLOT ONE        ');
    expect(fake.value('system.setup.tone_setting')).toBe(1);
  });

  it('needs a connection for slot operations', async () => {
    const store = new AmpStore();
    await expect(store.writeToSlot(1, 'X')).rejects.toThrow(/Connect/);
    await expect(store.selectSlot(1)).rejects.toThrow(/Connect/);
  });

  it('tracks unsaved changes to the current sound', async () => {
    const { store } = await connected();
    expect(store.dirty).toBe(false);
    store.set('system.main.input_level', 3); // system settings aren't part of the sound
    expect(store.dirty).toBe(false);
    store.set('temporary.ch_special.lead_bass', 70);
    expect(store.dirty).toBe(true);
    await store.writeToSlot(2, 'KEEP');
    expect(store.dirty).toBe(false);
  });

  it('counts front-panel changes as unsaved, but not its own loads', async () => {
    const { fake, store } = await connected();
    const patch = makePatch({ ...(await store.currentPatchValues()), 'ch_special.lead_bass': 11 }, 'LIB');
    await store.loadLibraryPatch(patch);
    expect(store.dirty).toBe(false);
    fake.panel('temporary.ch_special.lead_middle', 22);
    expect(store.dirty).toBe(true);
  });

  it('loads a library patch into the amp and the editor', async () => {
    const { fake, store } = await connected();
    const patch = makePatch({ ...(await store.currentPatchValues()), 'ch_special.lead_bass': 11 }, 'LIB');
    await store.loadLibraryPatch(patch);
    expect(fake.value('temporary.ch_special.lead_bass')).toBe(11);
    expect(store.get('temporary.ch_special.lead_bass')).toBe(11);
    expect(store.get('temporary.common.name')).toBe('LIB             ');
  });

  it('loads a library patch offline, into the editor only', async () => {
    const store = new AmpStore();
    const patch = makePatch({ ...(await store.currentPatchValues()), 'ch_special.lead_bass': 11 }, 'OFFLINE');
    await store.loadLibraryPatch(patch);
    expect(store.get('temporary.ch_special.lead_bass')).toBe(11);
  });

  it('writes a library patch into a slot', async () => {
    const { fake, store } = await connected();
    const patch = makePatch({ ...(await store.currentPatchValues()), 'ch_special.lead_bass': 11 }, 'SLOTTED');
    await store.writeLibraryPatch(patch, 3);
    expect(fake.value('custom4.common.name')).toBe('SLOTTED         ');
    expect(store.get(slotNamePath(3))).toBe('SLOTTED         ');
    expect(store.activeSlot).toBe(3);
  });

  it('follows a TONE SETTING chosen on the amp panel', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const fake = new FakeAmp();
      for (const slot of [1, 2, 3, 4]) fake.panel(`custom${slot}.ch_special.lead_bass`, slot * 10);
      fake.copyPatch('custom1', 'temporary');
      const store = new AmpStore();
      await store.connect(async () => fake, FAST);
      expect(store.activeSlot).toBe(0);
      store.set('temporary.ch_special.lead_middle', 33); // an edit, lost when the slot changes
      await store.settled();
      expect(store.dirty).toBe(true);

      fake.pressSlot(2);
      expect(store.activeSlot).toBe(2);
      expect(store.dirty).toBe(false);
      expect(store.get('temporary.ch_special.lead_bass')).toBe(30);
      await vi.advanceTimersByTimeAsync(500);
      expect(store.dirty).toBe(false);
      expect(store.baseline?.label).toMatch(/TONE SETTING 2/);
      expect(store.baseline?.values['ch_special.lead_bass']).toBe(30);

      fake.panel('temporary.ch_special.lead_treble', 5); // a knob afterwards is an edit again
      expect(store.dirty).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('on connect, recognises which slot the current sound came from', async () => {
    const fake = new FakeAmp();
    for (const slot of [1, 2, 3, 4]) fake.panel(`custom${slot}.ch_special.lead_bass`, slot * 10); // make slots distinct
    fake.copyPatch('custom3', 'temporary');
    const store = new AmpStore();
    await store.connect(async () => fake, FAST);
    expect(store.activeSlot).toBe(2);
    expect(store.dirty).toBe(false);
  });

  it('on connect, treats a sound matching no slot as unsaved', async () => {
    const fake = new FakeAmp();
    fake.panel('temporary.ch_special.lead_bass', 99); // knob turned before connecting
    const store = new AmpStore();
    await store.connect(async () => fake, FAST);
    expect(store.activeSlot).toBeNull();
    expect(store.dirty).toBe(true);
  });

  it('on connect, leaves the slot unknown when several identical slots match', async () => {
    const store = new AmpStore();
    await store.connect(async () => new FakeAmp(), FAST); // all slots identical by default
    expect(store.activeSlot).toBeNull();
    expect(store.dirty).toBe(false);
  });

  describe('recipes', () => {
    const recipe = (settings: Record<string, unknown>, name = 'Bright clean') =>
      parseRecipe(JSON.stringify({ format: RECIPE_FORMAT, version: 1, name, settings }));

    it('applies only the recipe settings, as edits on top of the saved version', async () => {
      const fake = new FakeAmp();
      fake.panel('custom2.ch_special.lead_bass', 20);
      fake.copyPatch('custom2', 'temporary');
      const store = new AmpStore();
      await store.connect(async () => fake, FAST);
      expect(store.activeSlot).toBe(1);
      const before = store.baseline;

      const changed = await store.applyRecipe(recipe({ 'common.ch_select': 'CLEAN', 'ch_special.clean_treble': 80, 'clean_v2.effect.reverb_type': 'SPRING' }));
      expect(changed).toBe(2); // ch_select was already CLEAN
      expect(fake.value('temporary.ch_special.clean_treble')).toBe(80);
      expect(fake.value('temporary.clean_v2.effect.reverb_type')).toBe(1);
      expect(fake.value('temporary.ch_special.lead_bass')).toBe(20); // untouched
      expect(store.get('temporary.ch_special.clean_treble')).toBe(80);
      expect(store.dirty).toBe(true);
      expect(store.activeSlot).toBe(1);
      expect(store.baseline).toBe(before); // Compare and A/B still go against the slot
      expect(store.undoableRecipe).toBe('Bright clean');
    });

    it('a partly applied recipe is still an edit, with Undo, and says what did not take', async () => {
      const fake = new FakeAmp();
      fake.copyPatch('custom2', 'temporary');
      const store = new AmpStore();
      await store.connect(async () => fake, FAST);
      // The amp ignores writes to the boost type.
      const stuck = getParam('temporary.lead_ch.boost_type').addr;
      const send = fake.sendSysex.bind(fake);
      fake.sendSysex = (d) => {
        const addr = (d[7] << 21) | (d[8] << 14) | (d[9] << 7) | d[10];
        if (d[6] === 0x12 && addr === stuck) return;
        send(d);
      };
      const r = recipe({ 'ch_special.lead_gain': 77, 'lead_ch.boost_type': 'METAL DRIVE' }, 'Partial');
      await expect(store.applyRecipe(r)).rejects.toThrow(/1 setting did not take \(lead_ch\.boost_type: wanted METAL DRIVE, the amp has /);
      expect(store.get('temporary.ch_special.lead_gain')).toBe(77);
      expect(store.dirty).toBe(true);
      expect(store.undoableRecipe).toBe('Partial');
      fake.sendSysex = send;
      await store.undoRecipe();
      expect(fake.value('temporary.ch_special.lead_gain')).not.toBe(77);
      expect(store.dirty).toBe(false);
    });

    it('knows the tweaks made after applying a recipe, until they are saved or another sound is loaded', async () => {
      const { store } = await connected();
      const r = recipe({ 'common.ch_select': 'LEAD', 'ch_special.lead_gain': 60 }, 'Lead');
      await store.applyRecipe(r);
      expect(store.recipeTweaks()).toBeNull();
      store.set('temporary.ch_special.lead_treble', 77); // a knob turned after applying
      await store.settled();
      expect(store.recipeTweaks()?.settings).toEqual({ 'common.ch_select': 1, 'ch_special.lead_gain': 60, 'ch_special.lead_treble': 77 });
      store.recipeTweaked({ ...r, settings: store.recipeTweaks()!.settings });
      expect(store.recipeTweaks()).toBeNull(); // saved: nothing new
      store.set('temporary.ch_special.lead_bass', 11);
      await store.settled();
      expect(store.recipeTweaks()?.settings['ch_special.lead_treble']).toBe(77); // earlier tweaks stay in
      await store.undoRecipe();
      expect(store.recipeTweaks()).toBeNull();
    });

    it('undo puts back what the recipe changed', async () => {
      const { fake, store } = await connected();
      store.set('temporary.ch_special.clean_treble', 30);
      await store.settled();
      await store.applyRecipe(recipe({ 'ch_special.clean_treble': 80, 'ch_special.clean_bass': 10 }));
      await store.undoRecipe();
      expect(fake.value('temporary.ch_special.clean_treble')).toBe(30);
      expect(fake.value('temporary.ch_special.clean_bass')).toBe(50);
      expect(store.dirty).toBe(true); // the earlier treble edit is still unsaved
      expect(store.undoableRecipe).toBeNull();
      await expect(store.undoRecipe()).rejects.toThrow(/no recipe/);
    });

    it('undo after applying to a saved sound leaves it clean again', async () => {
      const fake = new FakeAmp();
      fake.copyPatch('custom1', 'temporary');
      const store = new AmpStore();
      await store.connect(async () => fake, FAST);
      expect(store.dirty).toBe(false);
      await store.applyRecipe(recipe({ 'ch_special.clean_treble': 81 }));
      await store.undoRecipe();
      expect(store.dirty).toBe(false);
    });

    it('can no longer be undone once another sound is loaded', async () => {
      const { store } = await connected();
      await store.applyRecipe(recipe({ 'ch_special.clean_treble': 80 }));
      await store.loadLibraryPatch(makePatch(store.temporarySnapshot(), 'Other'));
      expect(store.undoableRecipe).toBeNull();
    });

    it('a recipe that changes nothing is not an edit', async () => {
      const { store } = await connected();
      expect(await store.applyRecipe(recipe({ 'ch_special.clean_treble': store.getNumber('temporary.ch_special.clean_treble') }))).toBe(0);
      expect(store.undoableRecipe).toBeNull();
    });

    it('works offline', async () => {
      const store = new AmpStore();
      await store.applyRecipe(recipe({ 'ch_special.lead_gain': 90 }));
      expect(store.get('temporary.ch_special.lead_gain')).toBe(90);
      expect(store.dirty).toBe(true);
      await store.undoRecipe();
      expect(store.get('temporary.ch_special.lead_gain')).not.toBe(90);
    });
  });
});
