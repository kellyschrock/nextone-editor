/**
 * Editor layout: top bar, amp front panel for the selected channel, and
 * tabbed pages (PRE AMP, EQUALIZER, EFFECT, POWER AMP, SYSTEM).
 *
 * Only the parameter blocks the amp's own editor uses are shown: the channel
 * blocks for boost/tone/NS/tube select, ch_special for the front panel, the
 * v2 pre/post EQ and effect blocks, and the per-channel tube blocks. The
 * legacy duplicates (power_amp_*, power_amp_eq_*, the old channel EQ, knob)
 * are kept in sync by the amp itself.
 */

import { TUBE_NAMES } from '../lib/display';
import { TUBES } from '../lib/params';
import { openWebMidi } from '../lib/webmidi';
import { fader, field, knob, nameField, select, selectorKnob, toggle, toneStack } from './controls';
import type { AmpStore } from './store';

type Channel = 'clean' | 'lead';
type Tab = 'preamp' | 'eq' | 'effect' | 'poweramp' | 'system';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** A titled box of controls, optionally headed by an on/off switch that dims the body when off. */
function group(store: AmpStore, title: string, body: HTMLElement[], opts: { sw?: string; fields?: boolean } = {}) {
  const g = el('section', 'group');
  const head = el('div', 'group-head');
  head.append(el('div', 'group-title', title));
  if (opts.sw) {
    head.append(toggle(store, opts.sw, { label: 'ON', color: 'red' }));
    store.watch(opts.sw, (v) => g.classList.toggle('off', Number(v) === 0));
  }
  const b = el('div', 'group-body' + (opts.fields ? ' fields' : ''));
  b.append(...body);
  g.append(head, b);
  return g;
}

/** Show one of several elements depending on a parameter's value. */
function switcher(store: AmpStore, path: string, views: Record<number, () => HTMLElement>): HTMLElement {
  const host = el('div', 'switcher');
  let current = -1;
  store.watch(path, (v) => {
    const n = Number(v);
    if (n === current) return;
    current = n;
    host.replaceChildren(views[n]?.() ?? el('div'));
  });
  return host;
}

const GEQ_BANDS: [string, string][] = [
  ['31', '31'], ['62', '62'], ['125', '125'], ['250', '250'], ['500', '500'],
  ['1k', '1k'], ['2k', '2k'], ['4k', '4k'], ['8k', '8k'], ['16k', '16k'],
];

// ------------------------------------------------------------- amp panel

function ampPanel(store: AmpStore, ch: Channel): HTMLElement {
  const s = 'temporary.ch_special';
  const amp = el('div', 'amp');
  const row = el('div', 'amp-row');

  const section = (title: string, knobs: HTMLElement[], extra?: HTMLElement, footer?: HTMLElement) => {
    const sec = el('div', 'amp-section');
    const head = el('div', 'amp-section-head');
    head.append(el('div', 'amp-section-title', title));
    if (extra) head.append(extra);
    const k = el('div', 'knobs');
    k.append(...knobs);
    sec.append(head, k);
    if (footer) sec.append(footer);
    return sec;
  };
  const K = 54;

  // Channel switch
  const chSwitch = el('div', 'channel-switch');
  for (const [i, name] of (['clean', 'lead'] as const).entries()) {
    const b = el('button', `channel-btn ${name}`);
    b.type = 'button';
    b.append(el('span', 'lamp'), el('span', undefined, name.toUpperCase()));
    b.addEventListener('click', () => store.set('temporary.common.ch_select', i));
    store.watch('temporary.common.ch_select', (v) => b.classList.toggle('active', Number(v) === i));
    chSwitch.append(b);
  }
  const chSec = el('div', 'amp-section');
  const chHead = el('div', 'amp-section-head');
  chHead.append(el('div', 'amp-section-title', 'CHANNEL'));
  chSec.append(chHead, chSwitch);

  const clean = section('CLEAN', [knob(store, `${s}.clean_vol`, { label: 'Volume', size: K })]);
  const lead = section('LEAD', [
    knob(store, `${s}.lead_gain`, { label: 'Gain', size: K }),
    knob(store, `${s}.lead_vol`, { label: 'Volume', size: K }),
  ]);
  clean.classList.toggle('dim', ch !== 'clean');
  lead.classList.toggle('dim', ch !== 'lead');

  const eq = section(
    `EQUALIZER · ${ch.toUpperCase()}`,
    [
      knob(store, `${s}.${ch}_bass`, { label: 'Bass', size: K }),
      knob(store, `${s}.${ch}_middle`, { label: 'Middle', size: K }),
      knob(store, `${s}.${ch}_treble`, { label: 'Treble', size: K }),
      knob(store, `${s}.${ch}_presence`, { label: 'Presence', size: K }),
    ],
    undefined,
    toneStack(store, ch),
  );
  const fx = section(`EFFECTS · ${ch.toUpperCase()}`, [
    knob(store, `${s}.${ch}_boost`, { label: 'Boost', size: K }),
    knob(store, `${s}.${ch}_delay`, { label: 'Delay', size: K }),
    knob(store, `${s}.${ch}_reverb`, { label: 'Reverb', size: K }),
  ]);
  const solo = section('SOLO', [knob(store, `${s}.${ch}_solo_level`, { label: 'Level', size: K })], toggle(store, `${s}.${ch}_solo_sw`, { label: 'SOLO', color: 'amber' }));

  row.append(chSec, clean, lead, eq, fx, solo);
  amp.append(row);
  return amp;
}

// ------------------------------------------------------------- pages

function preampPage(store: AmpStore, ch: Channel): HTMLElement[] {
  const c = `temporary.${ch}_ch`;
  return [
    group(store, 'BOOST', [
      select(store, `${c}.boost_type`, { label: 'Type' }),
      knob(store, `${c}.booster_gain`, { label: 'Gain', size: 48, showValue: true }),
      knob(store, `${c}.booster_level`, { label: 'Level', size: 48, showValue: true }),
      knob(store, `${c}.comp_sustain`, { label: 'Comp sustain', size: 48, showValue: true }),
      knob(store, `${c}.comp_level`, { label: 'Comp level', size: 48, showValue: true }),
    ], { sw: `${c}.boost_sw` }),
    group(store, 'TONE', [
      select(store, `${c}.tone_type`, { label: 'Type' }),
      knob(store, `${c}.tone_level`, { label: 'Level', size: 48, showValue: true }),
    ], { sw: `${c}.tone_sw` }),
    group(store, 'MID DEEP', [toggle(store, `${c}.amp_eq_mid_deep`, { label: 'MID DEEP', color: 'amber' })]),
    group(store, 'NOISE SUPPRESSOR', [
      knob(store, `${c}.ns_threshold`, { label: 'Threshold', size: 48, showValue: true }),
      knob(store, `${c}.ns_release`, { label: 'Release', size: 48, showValue: true }),
    ], { sw: `${c}.ns_sw` }),
    group(store, 'CUSTOM', [
      knob(store, `temporary.ch_special.${ch}_custom_bottom`, { label: 'Bottom', size: 48, showValue: true }),
      knob(store, `temporary.ch_special.${ch}_custom_top`, { label: 'Top', size: 48, showValue: true }),
      ...(ch === 'clean' ? [toggle(store, 'temporary.ch_special.extra_headroom', { label: 'EXTRA HEADROOM', color: 'amber' })] : []),
    ]),
  ];
}

function eqBlock(store: AmpStore, base: string, title: string): HTMLElement {
  const peq = () => {
    const f = (k: string, label: string) => field(store, `${base}.peq_${k}`, { label });
    const box = el('div', 'group-body fields');
    box.append(
      f('low_cut', 'Low cut'), f('low_gain', 'Low gain'),
      f('lowmid_freq', 'Low-mid freq'), f('lowmid_q', 'Low-mid Q'), f('lowmid_gain', 'Low-mid gain'),
      f('highmid_freq', 'High-mid freq'), f('highmid_q', 'High-mid Q'), f('highmid_gain', 'High-mid gain'),
      f('high_gain', 'High gain'), f('high_cut', 'High cut'), f('level', 'Level'),
    );
    return box;
  };
  const geq = () => {
    const box = el('div', 'group-body');
    box.append(
      ...GEQ_BANDS.map(([k, label]) => fader(store, `${base}.geq_${k}`, { label })),
      fader(store, `${base}.geq_level`, { label: 'Level' }),
    );
    return box;
  };
  return group(store, title, [select(store, `${base}.type`, { label: 'Type' }), switcher(store, `${base}.type`, { 0: peq, 1: geq })], { sw: `${base}.sw` });
}

function eqPage(store: AmpStore, ch: Channel): HTMLElement[] {
  return [eqBlock(store, `temporary.${ch}_v2.pre_eq`, 'PRE EQ'), eqBlock(store, `temporary.${ch}_v2.post_eq`, 'POST EQ')];
}

function effectPage(store: AmpStore, ch: Channel): HTMLElement[] {
  const e = `temporary.${ch}_v2.effect`;
  const f = (k: string, label: string) => field(store, `${e}.${k}`, { label });
  const delay = () => {
    const box = el('div', 'group-body fields');
    box.append(
      f('delay_type', 'Type'), f('delay_time', 'Time'), f('delay_feedback', 'Feedback'), f('delay_level', 'Effect level'),
      f('delay_high_cut', 'High cut'), f('delay_mod_sw', 'Mod'), f('delay_mod_rate', 'Mod rate'), f('delay_mod_depth', 'Mod depth'),
      f('delay_range', 'Range'), f('delay_filter', 'Filter'), f('delay_feedback_phase', 'Feedback phase'), f('delay_effect_phase', 'Delay phase'),
    );
    return box;
  };
  const tremolo = () => {
    const box = el('div', 'group-body fields');
    box.append(f('tremolo_rate', 'Rate'), f('tremolo_depth', 'Depth'), f('tremolo_wave_shape', 'Wave shape'), f('tremolo_level', 'Level'));
    return box;
  };
  return [
    group(store, 'DELAY / TREMOLO', [select(store, `${e}.effect_type`, { label: 'Effect' }), switcher(store, `${e}.effect_type`, { 0: delay, 1: tremolo })], { sw: `${e}.effect_sw` }),
    group(store, 'REVERB', [
      f('reverb_type', 'Type'), f('reverb_time', 'Time'), f('reverb_pre_delay', 'Pre delay'), f('reverb_level', 'Effect level'),
      f('reverb_low_cut', 'Low cut'), f('reverb_high_cut', 'High cut'), f('reverb_density', 'Density'),
      f('reverb_spring_sens', 'Spring sens'), f('reverb_spring_color', 'Spring color'),
    ], { sw: `${e}.reverb_sw`, fields: true }),
    group(store, 'EFFECTS LOOP', [toggle(store, `${e}.send_return_sw`, { label: 'SEND/RETURN', color: 'amber' })]),
  ];
}

function powerAmpPage(store: AmpStore, ch: Channel): HTMLElement[] {
  const sel = `temporary.${ch}_ch.tube_select`;
  const tubeView = (i: number) => () => {
    const t = `temporary.${ch}_tube_${TUBES[i]}`;
    const f = (k: string, label: string) => field(store, `${t}.${k}`, { label });
    const wrap = el('div', 'tube-view');
    wrap.append(
      group(store, `${TUBE_NAMES[i]} POWER AMP`, [
        knob(store, `${t}.bias`, { label: 'Bias', size: 56, showValue: true }),
        knob(store, `${t}.sag`, { label: 'Sag', size: 56, showValue: true }),
      ]),
      group(store, `${TUBE_NAMES[i]} EQ`, [
        f('eq_low_gain', 'Low gain'), f('eq_lowmid_freq', 'Low-mid freq'), f('eq_lowmid_q', 'Low-mid Q'), f('eq_lowmid_gain', 'Low-mid gain'),
        f('eq_highmid_freq', 'High-mid freq'), f('eq_highmid_q', 'High-mid Q'), f('eq_highmid_gain', 'High-mid gain'),
        f('eq_high_gain', 'High gain'), f('eq_level', 'Level'),
      ], { sw: `${t}.eq_sw`, fields: true }),
    );
    wrap.style.display = 'flex';
    wrap.style.gap = '14px';
    wrap.style.flexWrap = 'wrap';
    return wrap;
  };
  return [
    group(store, 'TUBE', [selectorKnob(store, sel, { label: 'Power tube' })]),
    switcher(store, sel, { 0: tubeView(0), 1: tubeView(1), 2: tubeView(2), 3: tubeView(3) }),
  ];
}

function systemPage(store: AmpStore): HTMLElement[] {
  const s = 'system.main';
  const f = (k: string, label: string) => field(store, `${s}.${k}`, { label });
  const sysEq = () => {
    const box = el('div', 'group-body fields');
    box.append(
      f('eq_low_cut', 'Low cut'), f('eq_low_gain', 'Low gain'), f('eq_lowmid_freq', 'Low-mid freq'), f('eq_lowmid_q', 'Low-mid Q'),
      f('eq_lowmid_gain', 'Low-mid gain'), f('eq_highmid_freq', 'High-mid freq'), f('eq_highmid_q', 'High-mid Q'), f('eq_highmid_gain', 'High-mid gain'),
      f('eq_high_gain', 'High gain'), f('eq_high_cut', 'High cut'), f('eq_level', 'Level'),
    );
    return box;
  };
  const sysGeq = () => {
    const box = el('div', 'group-body');
    box.append(...GEQ_BANDS.map(([k, label]) => fader(store, `${s}.geq_${k}`, { label })), fader(store, `${s}.geq_level`, { label: 'Level' }));
    return box;
  };
  return [
    group(store, 'INPUT SETTING', [knob(store, `${s}.input_level`, { label: 'Input level', size: 56, showValue: true })]),
    group(store, 'EFX LOOP', [
      select(store, `${s}.send_return_mode`, { label: 'Mode' }),
      select(store, `${s}.send_return_position`, { label: 'Position' }),
      knob(store, `${s}.send_level`, { label: 'Send', size: 48, showValue: true }),
      knob(store, `${s}.return_level`, { label: 'Return', size: 48, showValue: true }),
    ], { sw: `${s}.send_return_sw` }),
    group(store, 'SYSTEM EQ', [
      select(store, `${s}.eq_type`, { label: 'Type' }),
      select(store, `${s}.eq_position`, { label: 'Position' }),
      switcher(store, `${s}.eq_type`, { 0: sysEq, 1: sysGeq }),
    ], { sw: `${s}.eq_sw` }),
    group(store, 'LINE OUT', [select(store, `${s}.line_out_air_feel`, { label: 'Air feel' })]),
    group(store, 'USB SETTING', [
      knob(store, `${s}.usb1_in_level`, { label: 'Primary in', size: 48, showValue: true }),
      knob(store, `${s}.usb1_out_level`, { label: 'Primary out', size: 48, showValue: true }),
      knob(store, `${s}.usb2_in_level`, { label: 'Secondary in', size: 48, showValue: true }),
      knob(store, `${s}.usb2_out_level`, { label: 'Secondary out', size: 48, showValue: true }),
      toggle(store, `${s}.usb_loopback`, { label: 'LOOPBACK', color: 'amber' }),
    ]),
  ];
}

// ------------------------------------------------------------- app

export function mountApp(root: HTMLElement, store: AmpStore): void {
  // Shared SVG gradient for knob highlights.
  root.insertAdjacentHTML(
    'beforeend',
    `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>
       <radialGradient id="knob-shine" cx="35%" cy="30%" r="70%">
         <stop offset="0%" stop-color="#fff" stop-opacity="0.55"/>
         <stop offset="45%" stop-color="#fff" stop-opacity="0.08"/>
         <stop offset="100%" stop-color="#000" stop-opacity="0.18"/>
       </radialGradient></defs></svg>`,
  );

  // Top bar
  const top = el('header', 'topbar');
  const title = el('div', 'app-title', 'NEXTONE EDITOR');
  title.append(el('small', undefined, 'Special'));
  const status = el('div', 'status');
  const statusText = el('span');
  status.append(el('span', 'dot'), statusText);
  const connectBtn = el('button', 'btn primary', 'Connect');
  connectBtn.type = 'button';
  connectBtn.addEventListener('click', async () => {
    if (store.status.state === 'connected') await store.disconnect();
    else await store.connect(() => openWebMidi()).catch(() => undefined);
  });
  store.onStatus((s) => {
    status.className = `status ${s.state}`;
    statusText.textContent =
      s.state === 'connected' ? `Connected · firmware ${s.firmware}`
      : s.state === 'connecting' ? 'Connecting…'
      : s.state === 'error' ? s.message
      : 'Offline · editing defaults';
    connectBtn.textContent = s.state === 'connected' ? 'Disconnect' : 'Connect';
    connectBtn.disabled = s.state === 'connecting';
  });
  top.append(title, connectBtn, status, el('div', 'spacer'), nameField(store, 'temporary.common.name'));

  // Body: rebuilt when the channel or tab changes
  const body = el('main');
  let tab: Tab = 'preamp';
  let ch: Channel = 'clean';

  const render = () => {
    const tabs = el('nav', 'tabs');
    tabs.setAttribute('role', 'tablist');
    const tabDefs: [Tab, string][] = [
      ['preamp', 'PRE AMP'], ['eq', 'EQUALIZER'], ['effect', 'EFFECT'], ['poweramp', 'POWER AMP'], ['system', 'SYSTEM'],
    ];
    for (const [id, label] of tabDefs) {
      const t = el('button', 'tab' + (id === 'system' ? ' system' : ''), id === 'system' ? label : `${label} · ${ch.toUpperCase()}`);
      t.type = 'button';
      t.setAttribute('role', 'tab');
      t.setAttribute('aria-selected', String(id === tab));
      t.addEventListener('click', () => {
        tab = id;
        render();
      });
      tabs.append(t);
    }
    const page = el('div', 'page');
    page.setAttribute('role', 'tabpanel');
    page.append(
      ...(tab === 'preamp' ? preampPage(store, ch)
        : tab === 'eq' ? eqPage(store, ch)
        : tab === 'effect' ? effectPage(store, ch)
        : tab === 'poweramp' ? powerAmpPage(store, ch)
        : systemPage(store)),
    );
    body.replaceChildren(ampPanel(store, ch), tabs, page);
  };

  store.watch('temporary.common.ch_select', (v) => {
    const next: Channel = Number(v) === 1 ? 'lead' : 'clean';
    if (next !== ch || !body.hasChildNodes()) {
      ch = next;
      render();
    }
  });

  root.append(top, body);
}
