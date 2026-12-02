import { describe, expect, it } from 'vitest';
import { blockValues, createBackup } from './backup';
import { Nextone } from './device';
import { FakeAmp } from './fake-amp';
import { LIBRARY_BLOCKS, LIBRARY_KEYS, LibraryError, loadIntoAmp, makePatch, parseTsl, renamePatch, toTsl, toTslEntry, writeToSlot } from './library';
import { LEAVES } from './params';

async function setup() {
  const fake = new FakeAmp();
  const amp = await Nextone.connect(fake, { sendInterval: 0 });
  const current = blockValues((await createBackup(amp)).values, 'temporary');
  return { fake, amp, current };
}

describe('library', () => {
  it('uses the same block sizes as BOSS Tone Studio .tsl files', () => {
    // Sizes observed in a .tsl file from the official editor.
    const expected: Record<string, number> = {
      Patch: 17, CleanCh: 29, LeadCh: 29, 'CleanChV2%PatchChPreEq': 24, 'CleanChV2%PatchChPostEq': 24, 'CleanChV2%PatchChEffect': 32,
      'LeadChV2%PatchChPreEq': 24, 'LeadChV2%PatchChPostEq': 24, 'LeadChV2%PatchChEffect': 32, ChSpecial: 32,
      Clean6V6: 12, Clean6L6: 12, CleanEL84: 12, CleanEL34: 12, Lead6V6: 12, Lead6L6: 12, LeadEL84: 12, LeadEL34: 12,
    };
    for (const [tsl, rel] of LIBRARY_BLOCKS) expect(LEAVES.get(`temporary.${rel}`)!.size, tsl).toBe(expected[tsl]);
  });

  it('round-trips patches through a .tsl file', async () => {
    const { current } = await setup();
    const a = makePatch({ ...current, 'ch_special.lead_bass': 77, 'lead_v2.effect.delay_time': 1234, 'lead_ch.eq_low_gain': -6 }, 'CRUNCH');
    const b = makePatch(current, 'CLEAN', 'my note');
    const imported = parseTsl(toTsl([a, b], 'set'));
    expect(imported.skipped).toEqual([]);
    expect(imported.patches.map((p) => p.name)).toEqual(['CRUNCH', 'CLEAN']);
    expect(imported.patches[0].values).toEqual(a.values);
    expect(imported.patches[1].memo).toBe('my note');
  });

  it('writes blocks as uppercase hex bytes, like the official editor', async () => {
    const { current } = await setup();
    const e = toTslEntry(makePatch(current, 'AB'));
    expect(e.paramSet['U_Temporary%Patch'].slice(0, 3)).toEqual(['41', '42', '20']);
    expect(Object.keys(e.paramSet)).toHaveLength(18);
  });

  it('rejects files for other devices and skips broken patches', async () => {
    const { current } = await setup();
    expect(() => parseTsl('nope')).toThrow(LibraryError);
    expect(() => parseTsl(JSON.stringify({ device: 'KATANA MkII', data: [[]] }))).toThrow(/KATANA MkII/);
    const good = toTslEntry(makePatch(current, 'GOOD'));
    const bad = { memo: '', paramSet: { ...good.paramSet, 'U_Temporary%ChSpecial': ['FF'] } };
    const r = parseTsl(JSON.stringify({ name: 'x', device: 'NEXTONE SPECIAL', data: [[good, bad], []] }));
    expect(r.patches.map((p) => p.name)).toEqual(['GOOD']);
    expect(r.skipped[0]).toMatch(/patch 2/);
  });

  it('renames a patch by changing the name stored in it', async () => {
    const { current } = await setup();
    const p = renamePatch(makePatch(current, 'OLD'), 'New name é');
    expect(p.name).toBe('New name');
    expect(p.values['common.name']).toBe('New name        ');
  });

  it('holds exactly the 18 editor blocks', () => {
    expect(LIBRARY_KEYS).toHaveLength(LIBRARY_BLOCKS.reduce((n, [, rel]) => n + LEAVES.get(`temporary.${rel}`)!.params.length, 0));
    expect(LIBRARY_KEYS.some((k) => k.startsWith('power_amp_'))).toBe(false);
  });

  it('loads a patch into the current sound', async () => {
    const { fake, amp, current } = await setup();
    const p = makePatch({ ...current, 'ch_special.lead_bass': 12, 'ch_special.lead_middle': 34, 'ch_special.lead_treble': 56 }, 'LOADED');
    await loadIntoAmp(amp, p);
    expect(fake.value('temporary.ch_special.lead_bass')).toBe(12);
    expect(fake.value('temporary.common.name')).toBe('LOADED          ');
  });

  it('writes a patch into a slot and verifies it', async () => {
    const { fake, amp, current } = await setup();
    const p = makePatch({ ...current, 'lead_v2.effect.reverb_time': 50 }, 'TO SLOT');
    await writeToSlot(amp, p, 2);
    expect(fake.value('custom3.common.name')).toBe('TO SLOT         ');
    expect(fake.value('custom3.lead_v2.effect.reverb_time')).toBe(50);
  });
});
