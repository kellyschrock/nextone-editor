import { describe, expect, it } from 'vitest';
import { displayFor, formatValue } from './display';
import { PARAMS } from './params';

const f = (path: string, v: number) => displayFor(path).format(v);
const p = (path: string, t: string) => displayFor(path).parse(t);

describe('display', () => {
  it('formats EQ gains', () => {
    expect(f('temporary.lead_ch.eq_low_gain', -4)).toBe('-4 dB');
    expect(f('temporary.lead_ch.eq_low_gain', 3)).toBe('+3 dB');
    expect(f('temporary.lead_v2.pre_eq.geq_1k', 5)).toBe('+2.5 dB');
    expect(f('temporary.lead_v2.pre_eq.geq_1k', -24)).toBe('-12.0 dB');
    expect(f('system.main.input_level', 0)).toBe('0 dB');
  });

  it('formats frequency, Q and cut lists', () => {
    expect(f('temporary.lead_ch.eq_lowmid_freq', 18)).toBe('1.25kHz');
    expect(f('temporary.lead_ch.eq_lowmid_q', 0)).toBe('0.5');
    expect(f('temporary.lead_ch.eq_low_cut', 0)).toBe('FLAT');
    expect(f('temporary.lead_ch.eq_high_cut', 14)).toBe('FLAT');
    expect(f('temporary.power_amp_el84.low_cut', 0)).toBe('FLAT');
    expect(f('temporary.power_amp_el84.low_cut', 40)).toBe('40');
  });

  it('formats effects', () => {
    expect(f('temporary.lead_v2.effect.reverb_time', 29)).toBe('3.0 s');
    expect(f('temporary.lead_v2.effect.delay_time', 528)).toBe('528 ms');
    expect(f('temporary.lead_v2.effect.delay_type', 2)).toBe('TAPE ECHO');
    expect(f('temporary.lead_v2.effect.reverb_type', 1)).toBe('SPRING');
  });

  it('picks labels that depend on the channel', () => {
    expect(f('temporary.clean_ch.tone_type', 0)).toBe('BRIGHT 1');
    expect(f('temporary.lead_ch.tone_type', 1)).toBe('FAT2');
    expect(f('system.main.eq_position', 0)).toBe('INPUT');
    expect(f('temporary.lead_ch.eq_position', 1)).toBe('AMP OUT');
  });

  it('parses typed values', () => {
    expect(p('temporary.lead_ch.eq_low_gain', '-4dB')).toBe(-4);
    expect(p('temporary.lead_ch.eq_low_gain', '99')).toBe(20); // clamped
    expect(p('temporary.lead_v2.pre_eq.geq_1k', '+2.5')).toBe(5);
    expect(p('temporary.lead_v2.effect.reverb_time', '3 s')).toBe(29);
    expect(p('temporary.lead_v2.effect.delay_type', 'tape')).toBe(2);
    expect(p('temporary.lead_v2.effect.delay_type', 'a')).toBe(1); // only ANALOG starts with A
    expect(p('temporary.lead_ch.boost_type', 'distortion')).toBe(15); // the DISTORTION the amp has (it ignores 11)
    expect(p('temporary.lead_ch.boost_type', 'fat ds')).toBeNull(); // a type the amp doesn't have
    expect(p('temporary.lead_ch.boost_type', 'metal')).toBe(17); // METAL ZONE isn't offered, so METAL DRIVE is the only match
    expect(p('temporary.power_amp_el84.high_cut', 'flat')).toBe(0);
    expect(p('temporary.lead_ch.eq_low_gain', 'abc')).toBeNull();
  });

  it('has a label for every value of every selector', () => {
    for (const [path, ref] of PARAMS) {
      if (ref.param.kind === 'ascii16') continue;
      const d = displayFor(path);
      if (!d.options) continue;
      expect(d.options.length, path).toBe(ref.param.max - ref.param.min + 1);
    }
  });

  it('formats every parameter without throwing', () => {
    for (const [path, ref] of PARAMS) {
      const v = ref.param.kind === 'ascii16' ? 'NAME' : ref.param.min;
      expect(typeof formatValue(path, v)).toBe('string');
    }
  });
});
