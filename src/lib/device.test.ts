import { describe, expect, it } from 'vitest';
import { DeviceError, Nextone } from './device';
import { FakeAmp } from './fake-amp';
import { getParam } from './params';
import { buildDt1, isDt1, parseDt1 } from './protocol';

describe('Nextone', () => {
  it('identifies the amp and uses its device id', async () => {
    const fake = new FakeAmp(0x10);
    const amp = await Nextone.connect(fake);
    expect(amp.deviceId).toBe(0x10);
    expect(await amp.get('system.main.input_level')).toBe(0);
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

  it('like the real amp, the fake ignores boost types the amp does not have', async () => {
    const amp = await Nextone.connect(new FakeAmp());
    await amp.set('temporary.lead_ch.boost_type', 6); // OVER DRIVE
    await amp.set('temporary.lead_ch.boost_type', 11); // the first DISTORTION: dropped
    expect(await amp.get('temporary.lead_ch.boost_type')).toBe(6);
    await amp.set('temporary.lead_ch.boost_type', 15); // the DISTORTION it has
    expect(await amp.get('temporary.lead_ch.boost_type')).toBe(15);
  });

  it('rejects out-of-range values without sending', async () => {
    const fake = new FakeAmp();
    const amp = await Nextone.connect(fake);
    const before = fake.sent.length;
    await expect(amp.set('system.main.input_level', 21)).rejects.toThrow(RangeError);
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
    expect([a, b, c]).toEqual([0, 3, 80]);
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
    expect(await amp.get('system.main.input_level')).toBe(0);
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

  it('enters editor mode on connect and leaves it on close', async () => {
    const fake = new FakeAmp();
    const amp = await Nextone.connect(fake);
    expect(amp.communication).toEqual({ level: 2, revision: 0 });
    expect(fake.editorMode).toBe(true);
    await amp.close();
    expect(fake.editorMode).toBe(false);
    await amp.close(); // second close is a no-op
  });

  it('can connect without editor mode', async () => {
    const fake = new FakeAmp();
    const amp = await Nextone.connect(fake, { editorMode: false });
    expect(amp.communication).toBeNull();
    expect(fake.editorMode).toBe(false);
  });

  it('refuses an unsupported communication level', async () => {
    const fake = new FakeAmp(0x10, 3);
    await expect(Nextone.connect(fake)).rejects.toThrow(/communication level 3/);
    expect(fake.editorMode).toBe(false);
  });

  it('decodes front-panel changes into parameter values', async () => {
    const fake = new FakeAmp();
    const amp = await Nextone.connect(fake);
    const seen: [string, unknown][] = [];
    amp.onParamChange((path, value) => seen.push([path, value]));
    fake.panel('temporary.ch_special.lead_bass', 73);
    fake.panel('temporary.lead_ch.eq_low_gain', -4); // stored with +20 offset
    fake.panel('temporary.lead_v2.effect.delay_time', 1500); // two bytes in one DT1
    fake.panel('temporary.common.ch_select', 1);
    expect(seen).toEqual([
      ['temporary.ch_special.lead_bass', 73],
      ['temporary.lead_ch.eq_low_gain', -4],
      ['temporary.lead_v2.effect.delay_time', 1500],
      ['temporary.common.ch_select', 1],
    ]);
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

  it('writes the current patch to a slot and waits for the acknowledgement', async () => {
    const fake = new FakeAmp();
    const amp = await Nextone.connect(fake);
    await amp.set('temporary.common.name', 'SAVED');
    await amp.writePatch(3);
    expect(fake.value('custom4.common.name')).toBe('SAVED           ');
    expect(() => amp.writePatch(4)).toThrow(RangeError);
  });

  it('times out if the amp never acknowledges a write', async () => {
    const fake = new FakeAmp();
    const amp = await Nextone.connect(fake, { timeout: 50 });
    fake.emit = () => {}; // amp goes silent
    await expect(amp.writePatch(1)).rejects.toThrow(/acknowledgement/);
  });
});
