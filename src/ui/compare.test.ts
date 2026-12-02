import { describe, expect, it, vi } from 'vitest';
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

  it('A/B switches the amp to the saved version and back to the edits', async () => {
    const fake = new FakeAmp();
    fake.panel('custom2.ch_special.lead_bass', 22);
    const store = new AmpStore();
    await store.connect(async () => fake, FAST);
    await store.selectSlot(1);
    store.set('temporary.ch_special.lead_bass', 80); // the edit
    store.set('temporary.lead_v2.effect.delay_time', 900);
    await store.settled();

    await store.abToggle();
    expect(store.abListening).toBe(true);
    expect(fake.value('temporary.ch_special.lead_bass')).toBe(22); // hearing the saved version
    expect(fake.value('temporary.lead_v2.effect.delay_time')).toBe(400);
    expect(store.get('temporary.ch_special.lead_bass')).toBe(22); // editor shows it too
    expect(store.dirty).toBe(true); // the edits still exist

    await store.abToggle();
    expect(store.abListening).toBe(false);
    expect(fake.value('temporary.ch_special.lead_bass')).toBe(80); // edits back exactly
    expect(fake.value('temporary.lead_v2.effect.delay_time')).toBe(900);
    expect(store.dirty).toBe(true);
  });

  it('touching a control while on the saved version brings the edits back, then applies it', async () => {
    const fake = new FakeAmp();
    const store = new AmpStore();
    await store.connect(async () => fake, FAST);
    await store.selectSlot(1);
    store.set('temporary.ch_special.lead_bass', 80);
    store.set('temporary.ch_special.lead_treble', 70);
    await store.abToggle();
    store.set('temporary.ch_special.lead_bass', 81); // nudge while hearing the saved version
    await vi.waitFor(() => expect(store.abListening).toBe(false));
    await store.settled();
    expect(fake.value('temporary.ch_special.lead_bass')).toBe(81); // the change applied to the edits
    expect(fake.value('temporary.ch_special.lead_treble')).toBe(70); // other edits back
  });

  it('loading a slot while on the saved version goes back to the edits first', async () => {
    const fake = new FakeAmp();
    fake.panel('custom3.ch_special.lead_bass', 33);
    const store = new AmpStore();
    await store.connect(async () => fake, FAST);
    await store.selectSlot(1);
    store.set('temporary.ch_special.lead_bass', 80);
    await store.abToggle();
    await store.selectSlot(2);
    expect(store.abListening).toBe(false);
    expect(fake.value('temporary.ch_special.lead_bass')).toBe(33);
  });

  it('puts the edits back when disconnecting during A/B', async () => {
    const fake = new FakeAmp();
    const store = new AmpStore();
    await store.connect(async () => fake, FAST);
    await store.selectSlot(1);
    store.set('temporary.ch_special.lead_bass', 80);
    await store.abToggle();
    await store.disconnect();
    expect(fake.value('temporary.ch_special.lead_bass')).toBe(80);
    expect(store.abListening).toBe(false);
  });

  it('A/B uses the closest slot when there is no remembered saved version', async () => {
    const fake = new FakeAmp();
    for (const slot of [1, 2, 3, 4]) fake.panel(`custom${slot}.ch_special.lead_bass`, slot * 10);
    fake.copyPatch('custom3', 'temporary');
    fake.panel('temporary.lead_ch.boost_sw', 1); // edited before connecting: matches no slot
    const store = new AmpStore();
    await store.connect(async () => fake, FAST);
    expect(store.baseline).toBeNull();
    await store.abToggle();
    expect(store.baseline?.label).toMatch(/^TONE SETTING 2 .*\(closest match\)$/);
    expect(fake.value('temporary.lead_ch.boost_sw')).toBe(0); // hearing slot 2 as saved
    await store.abToggle();
    expect(fake.value('temporary.lead_ch.boost_sw')).toBe(1);
  });

  it('needs a connection for A/B without a saved version', async () => {
    const store = new AmpStore();
    await expect(store.abToggle()).rejects.toThrow(/no saved version/);
  });

  it('a knob turned on the amp while on the saved version brings the edits back and keeps the knob', async () => {
    const fake = new FakeAmp();
    const store = new AmpStore();
    await store.connect(async () => fake, FAST);
    await store.selectSlot(1);
    store.set('temporary.ch_special.lead_bass', 80);
    store.set('temporary.ch_special.lead_treble', 70);
    await store.abToggle();
    fake.panel('temporary.ch_special.lead_middle', 12); // someone turns Middle on the amp
    await vi.waitFor(() => expect(store.abListening).toBe(false));
    await store.settled();
    expect(fake.value('temporary.ch_special.lead_bass')).toBe(80); // edits back
    expect(fake.value('temporary.ch_special.lead_treble')).toBe(70);
    expect(fake.value('temporary.ch_special.lead_middle')).toBe(12); // knob change kept
  });
});
