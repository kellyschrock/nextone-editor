import { describe, expect, it } from 'vitest';
import { describeSetting, sectionName } from './describe';
import { LIBRARY_KEYS } from './library';

describe('describeSetting', () => {
  it('names settings readably', () => {
    expect(describeSetting('lead_v2.pre_eq.peq_low_gain')).toEqual({ section: 'Lead · In EQ', label: 'Low gain' });
    expect(describeSetting('ch_special.lead_bass')).toEqual({ section: 'Front panel', label: 'Lead bass' });
    expect(describeSetting('clean_tube_el84.bias')).toEqual({ section: 'Clean · EL84 power amp', label: 'Bias' });
    expect(describeSetting('lead_ch.ns_threshold').label).toBe('NS threshold');
  });

  it('has a section name for every library setting', () => {
    for (const k of LIBRARY_KEYS) expect(sectionName(k.slice(0, k.lastIndexOf('.'))), k).not.toMatch(/_/);
  });
});
