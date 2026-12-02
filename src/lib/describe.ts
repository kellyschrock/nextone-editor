/** Human-readable names for patch settings, e.g. for listing differences. */

import { getParam } from './params';

const TUBE: Record<string, string> = { '6v6': '6V6', '6l6': '6L6', el84: 'EL84', el34: 'EL34' };

/** Section heading for a leaf block path relative to a patch (e.g. "lead_v2.pre_eq"). */
export function sectionName(block: string): string {
  const fixed: Record<string, string> = {
    common: 'Patch',
    clean_ch: 'Clean · Pre amp',
    lead_ch: 'Lead · Pre amp',
    ch_special: 'Front panel',
    'clean_v2.pre_eq': 'Clean · In EQ',
    'clean_v2.post_eq': 'Clean · Out EQ',
    'clean_v2.effect': 'Clean · Effects',
    'lead_v2.pre_eq': 'Lead · In EQ',
    'lead_v2.post_eq': 'Lead · Out EQ',
    'lead_v2.effect': 'Lead · Effects',
  };
  if (fixed[block]) return fixed[block];
  const tube = block.match(/^(clean|lead)_tube_(\w+)$/);
  if (tube) return `${tube[1] === 'clean' ? 'Clean' : 'Lead'} · ${TUBE[tube[2]] ?? tube[2]} power amp`;
  return block;
}

const sentence = (s: string) => {
  const t = s.toLowerCase().replace(/\b(eq|geq|peq|ns|sde|usb)\b/g, (m) => m.toUpperCase());
  return t.charAt(0).toUpperCase() + t.slice(1);
};

/** { section, label } for a setting keyed relative to a patch, e.g. "lead_v2.pre_eq.peq_low_gain". */
export function describeSetting(relKey: string): { section: string; label: string } {
  const i = relKey.lastIndexOf('.');
  const block = relKey.slice(0, i);
  const p = getParam(`temporary.${relKey}`).param;
  return { section: sectionName(block), label: sentence(p.label) };
}
