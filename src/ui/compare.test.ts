import { describe, expect, it } from 'vitest';
import { FakeAmp } from '../lib/fake-amp';
import { makePatch } from '../lib/library';
import { patchDifferences } from './compare';
import { AmpStore } from './store';

const FAST = { sendInterval: 0 };

describe('compare', () => {
  it('lists only settings that differ, ignoring legacy duplicates', () => {
    const saved = { 'ch_special.lead_bass': 50, 'lead_ch.ns_sw': 0, 'power_amp_6v6.bias': 7 };
    const current = { 'ch_special.lead_bass': 60, 'lead_ch.ns_sw': 0, 'power_amp_6v6.bias': 9 };
    expect(patchDifferences(current, saved)).toEqual(['ch_special.lead_bass']);
  });

  it('remembers the slot a sound was loaded from', async () => {
    const fake = new FakeAmp();
    fake.panel('custom2.ch_special.lead_bass', 22);
    const store = new AmpStore();
    await store.connect(async () => fake, FAST);
    await store.selectSlot(1);
    store.set('temporary.ch_special.lead_bass', 30);
    expect(store.baseline?.label).toMatch(/^TONE SETTING 1 /);
    expect(patchDifferences(store.temporarySnapshot(), store.baseline!.values)).toEqual(['ch_special.lead_bass']);
  });

  it('remembers the library patch a sound was loaded from, offline too', async () => {
    const store = new AmpStore();
    const patch = makePatch({ ...store.temporarySnapshot(), 'ch_special.lead_bass': 11 }, 'MINE');
    await store.loadLibraryPatch(patch);
    store.set('temporary.ch_special.lead_treble', 5);
    expect(store.baseline?.label).toBe('library patch “MINE”');
    expect(patchDifferences(store.temporarySnapshot(), store.baseline!.values)).toEqual(['ch_special.lead_treble']);
  });

  it('has no saved version when the sound on connect matches no slot', async () => {
    const fake = new FakeAmp();
    fake.panel('temporary.ch_special.lead_bass', 99);
    const store = new AmpStore();
    await store.connect(async () => fake, FAST);
    expect(store.baseline).toBeNull();
  });
});
