import { describe, expect, it } from 'vitest';
import { blockValues, createBackup, differences, parseBackup, restoreBackup, RestoreError } from './backup';
import { Nextone } from './device';
import { FakeAmp } from './fake-amp';
import { getParam } from './params';
import { toLinear } from './protocol';

const PATCH_WRITE = toLinear(0x7f000104);

async function setup() {
  const fake = new FakeAmp();
  const amp = await Nextone.connect(fake, { sendInterval: 0 }); // the fake doesn't need the 20 ms pacing
  return { fake, amp };
}

/** Count WRITE commands the editor sent. */
const writes = (fake: FakeAmp) =>
  fake.sent.filter((d) => d[6] === 0x12 && ((d[7] << 21) | (d[8] << 14) | (d[9] << 7) | d[10]) === PATCH_WRITE).length;

describe('backup', () => {
  it('round-trips through JSON', async () => {
    const { amp } = await setup();
    const b = await createBackup(amp);
    expect(Object.keys(b.values)).toHaveLength(2106);
    expect(parseBackup(JSON.stringify(b)).values).toEqual(b.values);
  });

  it('rejects files that are not valid backups', () => {
    expect(() => parseBackup('not json')).toThrow(RestoreError);
    expect(() => parseBackup('{"format":"other"}')).toThrow(/not a Nextone Editor backup/);
    const base = { format: 'nextone-editor-backup', version: 1, created: '', values: {} };
    expect(() => parseBackup(JSON.stringify({ ...base, values: { 'nope.x': 1 } }))).toThrow(/Unknown setting/);
    expect(() => parseBackup(JSON.stringify({ ...base, values: { 'system.main.input_level': 99 } }))).toThrow(/out of range/);
  });

  it('restores a changed slot and keeps the current sound', async () => {
    const { fake, amp } = await setup();
    fake.panel('custom3.ch_special.lead_bass', 33);
    const backup = await createBackup(amp);
    // Later the slot gets overwritten, and the user is editing something else.
    fake.panel('custom3.ch_special.lead_bass', 99);
    fake.panel('custom3.lead_v2.effect.delay_time', 1500);
    fake.panel('temporary.ch_special.lead_treble', 7);
    const summary = await restoreBackup(amp, backup, { slots: [2] });
    expect(summary).toEqual(['TONE SETTING slot 2: restored “NEXTONE”']);
    expect(fake.value('custom3.ch_special.lead_bass')).toBe(33);
    expect(fake.value('custom3.lead_v2.effect.delay_time')).toBe(400);
    expect(fake.value('temporary.ch_special.lead_treble')).toBe(7); // current sound kept
  });

  it('skips slots that already match without writing', async () => {
    const { fake, amp } = await setup();
    const backup = await createBackup(amp);
    const summary = await restoreBackup(amp, backup, { slots: [0, 1, 2, 3] });
    expect(summary.every((l) => l.endsWith('already matched the backup'))).toBe(true);
    expect(writes(fake)).toBe(0);
  });

  it('restores system settings and the current sound when asked', async () => {
    const { fake, amp } = await setup();
    const backup = await createBackup(amp);
    fake.panel('system.main.input_level', 5);
    fake.panel('temporary.ch_special.lead_treble', 7);
    await restoreBackup(amp, backup, { system: true, current: true });
    expect(fake.value('system.main.input_level')).toBe(0);
    expect(fake.value('temporary.ch_special.lead_treble')).toBe(50);
  });

  it('stops when the amp does not take a setting, and still puts the current sound back', async () => {
    const { fake, amp } = await setup();
    fake.panel('custom2.ch_special.lead_bass', 20);
    const backup = await createBackup(amp);
    fake.panel('custom2.ch_special.lead_bass', 80);
    fake.panel('temporary.ch_special.lead_treble', 7);
    // The amp ignores writes to temporary lead_bass.
    const stuck = getParam('temporary.ch_special.lead_bass').addr;
    const send = fake.sendSysex.bind(fake);
    fake.sendSysex = (d) => {
      const addr = (d[7] << 21) | (d[8] << 14) | (d[9] << 7) | d[10];
      if (d[6] === 0x12 && addr === stuck) return;
      send(d);
    };
    await expect(restoreBackup(amp, backup, { slots: [1] })).rejects.toThrow(/did not take/);
    expect(writes(fake)).toBe(0); // never wrote the slot
    expect(fake.value('custom2.ch_special.lead_bass')).toBe(80); // slot untouched
    expect(fake.value('temporary.ch_special.lead_treble')).toBe(7); // current sound back
  });

  it('refuses backups without a complete slot', async () => {
    const { amp } = await setup();
    const backup = await createBackup(amp);
    const partial = { ...backup, values: Object.fromEntries(Object.entries(backup.values).filter(([k]) => !k.startsWith('custom4.'))) };
    await expect(restoreBackup(amp, partial, { slots: [3] })).rejects.toThrow(/complete copy of slot 3/);
  });

  it('compares blocks', () => {
    expect(differences({ a: 1, b: 2 }, { a: 1, b: 3 })).toEqual(['b']);
    expect(blockValues({ 'x.a': 1, 'y.b': 2 }, 'x')).toEqual({ a: 1 });
  });
});
