/**
 * Editor layout, following the structure of the amp's own editor:
 *
 *   top bar     patch name · CLEAN/LEAD · PRE AMP/EQUALIZER/EFFECT/POWER AMP · MENU
 *   front panel PRE AMP · EQUALIZER · EFFECT · POWER AMP · SOLO for the selected channel
 *   page        blocks with a colored header bar and round dials
 *
 * Only the parameter blocks the amp's own editor uses are shown: the channel
 * blocks (boost, tone, NS, tube select), ch_special for the front panel, the
 * v2 pre/post EQ and effect blocks, and the per-channel tube blocks. The
 * legacy duplicates (power_amp_*, power_amp_eq_*, the old channel EQ, knob)
 * are kept in sync by the amp itself.
 */

import { TUBE_NAMES } from '../lib/display';
import { TUBES } from '../lib/params';
import { openWebMidi } from '../lib/webmidi';
import { choiceButtons, dial, enableWhen, fader, knob, ledButton, nameField, powerButton, select, selectorKnob, toggle, toneStack } from './controls';
import { autoSnapshot, openBackupDialog, openRestoreDialog } from './backup';
import { openCompareDialog } from './compare';
import { librarySection, PatchLibrary } from './library';
import { openWriteDialog, slotSidebar } from './slots';
import type { AmpStore } from './store';

type Channel = 'clean' | 'lead';
type Page = 'preamp' | 'eq' | 'effect' | 'poweramp' | 'menu';
type Tint = 'brown' | 'green' | 'grey' | 'teal' | 'slate';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function row(...children: HTMLElement[]): HTMLElement {
  const r = el('div', 'row');
  r.append(...children);
  return r;
}

/** Page block: colored header bar (optional power switch), then a body. */
function block(store: AmpStore, title: string, tint: Tint, body: HTMLElement[], opts: { sw?: string; grow?: number } = {}): HTMLElement {
  const b = el('section', `block tint-${tint}`);
  if (opts.grow) b.style.flexGrow = String(opts.grow);
  const head = el('header', 'block-head');
  if (opts.sw) head.append(powerButton(store, opts.sw, { label: title }));
  head.append(el('h2', 'block-title', title));
  const content = el('div', 'block-body');
  content.append(...body);
  b.append(head, content);
  if (opts.sw) store.watch(opts.sw, (v) => b.classList.toggle('off', Number(v) === 0));
  return b;
}

/** Fixed-width block for a narrow column of settings. */
function narrow(b: HTMLElement): HTMLElement {
  b.classList.add('narrow');
  return b;
}

/** A "TYPE [dropdown]" line under a block header. */
function typeLine(...controls: HTMLElement[]): HTMLElement {
  const l = el('div', 'type-line');
  l.append(...controls);
  return l;
}

/** Show one of several views depending on a parameter's value. */
function switcher(store: AmpStore, path: string, view: (v: number) => HTMLElement): HTMLElement {
  const host = el('div', 'switcher');
  let current = NaN;
  store.watch(path, (v) => {
    const n = Number(v);
    if (n === current) return;
    current = n;
    host.replaceChildren(view(n));
  });
  return host;
}

const GEQ_BANDS = ['31', '62', '125', '250', '500', '1k', '2k', '4k', '8k', '16k'];

// ------------------------------------------------------------- front panel

function frontPanel(store: AmpStore, ch: Channel): HTMLElement {
  const s = `temporary.ch_special.${ch}`;
  const K = 50;
  const panel = el('div', 'amp');
  const sections = el('div', 'amp-row');

  const section = (title: string, ...content: HTMLElement[]) => {
    const sec = el('div', 'amp-section');
    sec.append(el('div', 'amp-section-title', title), ...content);
    return sec;
  };
  const knobs = (...k: HTMLElement[]) => {
    const r = el('div', 'knobs');
    r.append(...k);
    return r;
  };
  /** Knob with a small LED button beside its label. */
  const withLed = (k: HTMLElement, led: HTMLElement) => {
    k.querySelector('.control-label')?.prepend(led);
    return k;
  };
  const panelKnob = (path: string, label: string) => knob(store, path, { label, size: K, showValue: true });

  // PRE AMP: channel lamps, then the channel's gain/volume and the TONE switch
  const lamps = el('div', 'channel-lamps');
  for (const [i, name] of (['clean', 'lead'] as const).entries()) {
    const b = el('button', `channel-lamp ${name}`);
    b.type = 'button';
    b.append(el('span', 'lamp'), el('span', undefined, name.toUpperCase()));
    b.addEventListener('click', () => store.set('temporary.common.ch_select', i));
    store.watch('temporary.common.ch_select', (v) => b.classList.toggle('active', Number(v) === i));
    lamps.append(b);
  }
  const pre =
    ch === 'lead'
      ? [panelKnob('temporary.ch_special.lead_gain', 'Gain'), panelKnob(`${s}_vol`, 'Volume')]
      : [panelKnob(`${s}_vol`, 'Volume')];
  const tone = el('div', 'panel-switch');
  tone.append(ledButton(store, `temporary.${ch}_ch.tone_sw`, { label: 'Tone' }), el('span', 'control-label', 'Tone'));

  sections.append(
    section('PRE AMP', row(lamps, knobs(...pre), tone)),
    section('EQUALIZER', knobs(panelKnob(`${s}_bass`, 'Bass'), panelKnob(`${s}_middle`, 'Middle'), panelKnob(`${s}_treble`, 'Treble')), toneStack(store, ch)),
    section(
      'EFFECT',
      knobs(
        withLed(panelKnob(`${s}_boost`, 'Boost'), ledButton(store, `temporary.${ch}_ch.boost_sw`, { label: 'Boost on/off' })),
        withLed(panelKnob(`${s}_delay`, 'Delay'), ledButton(store, `temporary.${ch}_v2.effect.effect_sw`, { label: 'Delay on/off' })),
        withLed(panelKnob(`${s}_reverb`, 'Reverb'), ledButton(store, `temporary.${ch}_v2.effect.reverb_sw`, { label: 'Reverb on/off' })),
      ),
    ),
    section(
      'POWER AMP',
      knobs(
        panelKnob(`${s}_custom_bottom`, 'Bottom'),
        panelKnob(`${s}_custom_top`, 'Top'),
        panelKnob(`${s}_presence`, 'Presence'),
        tubeSelect(store, ch),
      ),
      el('div', 'custom-tune-label', 'CUSTOM TUNE'),
    ),
    section('SOLO', knobs(withLed(panelKnob(`${s}_solo_level`, 'Level'), ledButton(store, `${s}_solo_sw`, { label: 'Solo on/off', color: 'amber' })))),
  );
  panel.append(sections);
  return panel;
}

/** Tube SELECT pointer knob with AMERICAN (6V6, 6L6) / BRITISH (EL84, EL34) groups, as on the amp. */
function tubeSelect(store: AmpStore, ch: Channel): HTMLElement {
  const wrap = el('div', 'tube-select');
  const groups = el('div', 'tube-groups');
  groups.append(el('span', undefined, 'AMERICAN'), el('span', undefined, 'BRITISH'));
  wrap.append(el('div', 'control-label', 'Select'), groups, selectorKnob(store, `temporary.${ch}_ch.tube_select`, { label: 'Power tube', size: 46 }));
  return wrap;
}

// ------------------------------------------------------------- pages

function preampPage(store: AmpStore, ch: Channel): HTMLElement[] {
  const c = `temporary.${ch}_ch`;
  const d = (path: string, label: string) => dial(store, path, { label });
  const blocks = [
    block(store, 'TONE', 'brown', [typeLine(select(store, `${c}.tone_type`, { label: 'Type' })), row(d(`${c}.tone_level`, 'Level'))], { sw: `${c}.tone_sw` }),
    block(store, 'NS', 'green', [row(d(`${c}.ns_threshold`, 'Threshold'), d(`${c}.ns_release`, 'Release'))], { sw: `${c}.ns_sw`, grow: 2 }),
  ];
  if (ch === 'clean') {
    blocks.push(block(store, 'HEADROOM', 'slate', [row(toggle(store, 'temporary.ch_special.extra_headroom', { label: 'EXTRA HEADROOM', color: 'amber' }))]));
  }
  return blocks;
}

function chEq(store: AmpStore, base: string, title: string): HTMLElement {
  const d = (k: string, label: string) => dial(store, `${base}.${k}`, { label, size: 56 });
  const parametric = () => {
    const v = el('div', 'stack');
    v.append(
      row(d('peq_low_gain', 'Low gain'), d('peq_lowmid_gain', 'Low-mid gain'), d('peq_highmid_gain', 'High-mid gain'), d('peq_high_gain', 'High gain'), d('peq_level', 'Level')),
      row(d('peq_low_cut', 'Low cut'), d('peq_lowmid_freq', 'Low-mid freq'), d('peq_highmid_freq', 'High-mid freq'), d('peq_high_cut', 'High cut')),
      row(el('div', 'dial-spacer'), d('peq_lowmid_q', 'Low-mid Q'), d('peq_highmid_q', 'High-mid Q')),
    );
    return v;
  };
  const graphic = () => {
    const r = el('div', 'row faders');
    r.append(...GEQ_BANDS.map((b) => fader(store, `${base}.geq_${b}`, { label: b })), fader(store, `${base}.geq_level`, { label: 'Level' }));
    return r;
  };
  return block(
    store,
    title,
    'green',
    [typeLine(select(store, `${base}.type`, { label: 'Type' })), switcher(store, `${base}.type`, (v) => (v === 1 ? graphic() : parametric()))],
    { sw: `${base}.sw`, grow: 3 },
  );
}

function eqPage(store: AmpStore, ch: Channel): HTMLElement[] {
  return [
    narrow(block(store, 'EQUALIZER TYPE', 'slate', [
      typeLine(toneStack(store, ch)),
      row(choiceButtons(store, [
        { label: 'MID DEEP OFF', values: { [`temporary.${ch}_ch.amp_eq_mid_deep`]: 0 } },
        { label: 'MID DEEP ON', values: { [`temporary.${ch}_ch.amp_eq_mid_deep`]: 1 } },
      ], { label: 'Mid deep' })),
    ])),
    chEq(store, `temporary.${ch}_v2.pre_eq`, 'PRE AMP IN CH EQ'),
    chEq(store, `temporary.${ch}_v2.post_eq`, 'PRE AMP OUT CH EQ'),
  ];
}

const BOOST_COMP = 3; // boost type COMP uses sustain/level instead of gain/level
const DELAY_SDE3000 = 0;
const REVERB_SPRING = 1;

function effectPage(store: AmpStore, ch: Channel): HTMLElement[] {
  const c = `temporary.${ch}_ch`;
  const e = `temporary.${ch}_v2.effect`;
  const d = (path: string, label: string) => dial(store, path, { label });
  const de = (k: string, label: string) => d(`${e}.${k}`, label);
  const sde = (node: HTMLElement) => enableWhen(store, node, `${e}.delay_type`, (v) => v === DELAY_SDE3000);
  const spring = (node: HTMLElement) => enableWhen(store, node, `${e}.reverb_type`, (v) => v === REVERB_SPRING);

  const boost = narrow(block(store, 'BOOST', 'brown', [
    typeLine(select(store, `${c}.boost_type`, { label: 'Type' })),
    switcher(store, `${c}.boost_type`, (v) =>
      v === BOOST_COMP
        ? row(d(`${c}.comp_sustain`, 'Sustain'), d(`${c}.comp_level`, 'Level'))
        : row(d(`${c}.booster_gain`, 'Booster gain'), d(`${c}.booster_level`, 'Booster level')),
    ),
  ], { sw: `${c}.boost_sw` }));

  const delayView = () => {
    const v = el('div', 'stack');
    v.append(
      typeLine(select(store, `${e}.delay_type`, { label: 'Type' })),
      row(de('delay_time', 'Delay time'), de('delay_feedback', 'Feedback'), de('delay_level', 'Effect level'), de('delay_high_cut', 'High cut')),
      row(de('delay_mod_rate', 'Mod rate'), de('delay_mod_depth', 'Mod depth'), sde(de('delay_range', 'Range')), sde(de('delay_filter', 'Filter'))),
      row(sde(de('delay_feedback_phase', 'Feedback phase')), sde(de('delay_effect_phase', 'Delay phase')), sde(de('delay_mod_sw', 'Mod sw'))),
    );
    return v;
  };
  const tremoloView = () => row(de('tremolo_rate', 'Rate'), de('tremolo_depth', 'Depth'), de('tremolo_wave_shape', 'Wave shape'), de('tremolo_level', 'Level'));
  const delay = block(store, 'DELAY', 'grey', [
    typeLine(select(store, `${e}.effect_type`, { label: 'Mode' })),
    switcher(store, `${e}.effect_type`, (v) => (v === 1 ? tremoloView() : delayView())),
  ], { sw: `${e}.effect_sw`, grow: 3 });

  const reverb = block(store, 'REVERB', 'teal', [
    typeLine(select(store, `${e}.reverb_type`, { label: 'Type' })),
    row(de('reverb_time', 'Time'), de('reverb_pre_delay', 'Pre-delay'), de('reverb_level', 'Effect level')),
    row(de('reverb_low_cut', 'Low cut'), de('reverb_high_cut', 'High cut'), de('reverb_density', 'Density')),
    row(spring(de('reverb_spring_sens', 'Spring sens')), spring(de('reverb_spring_color', 'Spring color'))),
  ], { sw: `${e}.reverb_sw`, grow: 2 });

  const loop = narrow(block(store, 'EFX LOOP', 'green', [row(el('p', 'note', 'Send/return for this channel.'))], { sw: `${e}.send_return_sw` }));
  return [boost, delay, reverb, loop];
}

function powerAmpPage(store: AmpStore, ch: Channel): HTMLElement[] {
  const sel = `temporary.${ch}_ch.tube_select`;
  const tube = (i: number) => {
    const t = `temporary.${ch}_tube_${TUBES[i]}`;
    const d = (k: string, label: string) => dial(store, `${t}.${k}`, { label });
    const group = (title: string, ...dials: HTMLElement[]) => {
      const g = el('div', 'dial-group');
      g.append(el('div', 'dial-group-title', title), row(...dials));
      return g;
    };
    const shape = el('div', 'subsection');
    const head = el('div', 'subsection-head');
    head.append(powerButton(store, `${t}.eq_sw`, { label: 'Character shape' }), el('h3', 'subsection-title', 'CHARACTER SHAPE'));
    const groups = row(
      group('LOW', d('eq_low_gain', 'Gain')),
      group('LOW-MID', d('eq_lowmid_freq', 'Freq'), d('eq_lowmid_q', 'Q'), d('eq_lowmid_gain', 'Gain')),
      group('HIGH-MID', d('eq_highmid_freq', 'Freq'), d('eq_highmid_q', 'Q'), d('eq_highmid_gain', 'Gain')),
      group('HIGH', d('eq_high_gain', 'Gain')),
      group('', d('eq_level', 'Level')),
    );
    store.watch(`${t}.eq_sw`, (v) => groups.classList.toggle('dimmed', Number(v) === 0));
    shape.append(head, groups);
    const v = el('div', 'stack');
    v.append(row(d('bias', `${TUBE_NAMES[i]} bias`), d('sag', 'Sag')), shape);
    return v;
  };
  return [
    block(store, 'POWER AMP SELECT', 'brown', [typeLine(select(store, sel, { label: 'Type' })), switcher(store, sel, tube)], { grow: 1 }),
  ];
}

function menuPage(store: AmpStore): HTMLElement[] {
  const s = 'system.main';
  const d = (k: string, label: string) => dial(store, `${s}.${k}`, { label });
  const sysPeq = () => {
    const v = el('div', 'stack');
    v.append(
      row(d('eq_low_gain', 'Low gain'), d('eq_lowmid_gain', 'Low-mid gain'), d('eq_highmid_gain', 'High-mid gain'), d('eq_high_gain', 'High gain'), d('eq_level', 'Level')),
      row(d('eq_low_cut', 'Low cut'), d('eq_lowmid_freq', 'Low-mid freq'), d('eq_highmid_freq', 'High-mid freq'), d('eq_high_cut', 'High cut')),
      row(el('div', 'dial-spacer'), d('eq_lowmid_q', 'Low-mid Q'), d('eq_highmid_q', 'High-mid Q')),
    );
    return v;
  };
  const sysGeq = () => {
    const r = el('div', 'row faders');
    r.append(...GEQ_BANDS.map((b) => fader(store, `${s}.geq_${b}`, { label: b })), fader(store, `${s}.geq_level`, { label: 'Level' }));
    return r;
  };
  return [
    block(store, 'INPUT SETTING', 'slate', [row(d('input_level', 'Input level'))]),
    block(store, 'EFX LOOP', 'green', [
      typeLine(select(store, `${s}.send_return_mode`, { label: 'Mode' }), select(store, `${s}.send_return_position`, { label: 'Position' })),
      row(d('send_level', 'Send level'), d('return_level', 'Return level')),
    ], { sw: `${s}.send_return_sw` }),
    block(store, 'SYSTEM EQ', 'green', [
      typeLine(select(store, `${s}.eq_type`, { label: 'Type' }), select(store, `${s}.eq_position`, { label: 'Position' })),
      switcher(store, `${s}.eq_type`, (v) => (v === 1 ? sysGeq() : sysPeq())),
    ], { sw: `${s}.eq_sw`, grow: 3 }),
    block(store, 'LINE OUT', 'slate', [typeLine(select(store, `${s}.line_out_air_feel`, { label: 'Air feel' }))]),
    block(store, 'USB SETTING', 'slate', [
      row(d('usb1_in_level', 'Primary in'), d('usb1_out_level', 'Primary out'), d('usb2_in_level', 'Secondary in'), d('usb2_out_level', 'Secondary out')),
      row(toggle(store, `${s}.usb_loopback`, { label: 'LOOP BACK', color: 'amber' })),
    ], { grow: 2 }),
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

  let page: Page = 'preamp';
  let ch: Channel = 'clean';

  // ---- app bar: title, connection, menu
  const appbar = el('header', 'appbar');
  const title = el('div', 'app-title', 'NEXTONE EDITOR');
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
  const menuBtn = el('button', 'btn menu-btn', 'MENU');
  menuBtn.type = 'button';
  menuBtn.addEventListener('click', () => {
    page = page === 'menu' ? 'preamp' : 'menu';
    render();
  });
  const backupBtn = el('button', 'btn', 'Backup');
  const restoreBtn = el('button', 'btn', 'Restore');
  backupBtn.type = restoreBtn.type = 'button';
  backupBtn.title = 'Save every setting on the amp to a file';
  restoreBtn.title = 'Put settings back from a backup file or a recent snapshot';
  backupBtn.addEventListener('click', () => void openBackupDialog(store));
  restoreBtn.addEventListener('click', () => void openRestoreDialog(store));
  store.onStatus((st) => (backupBtn.disabled = restoreBtn.disabled = st.state !== 'connected'));
  const snapNote = el('span', 'snap-note');
  autoSnapshot(store, (msg) => (snapNote.textContent = msg));
  appbar.append(title, connectBtn, status, snapNote, el('div', 'spacer'), backupBtn, restoreBtn, menuBtn);

  // ---- patch bar: name · channel · pages
  const patchbar = el('div', 'patchbar');
  const chSeg = el('div', 'segmented');
  chSeg.setAttribute('role', 'radiogroup');
  chSeg.setAttribute('aria-label', 'Channel');
  const chButtons = (['clean', 'lead'] as const).map((name, i) => {
    const b = el('button', 'seg', name.toUpperCase());
    b.type = 'button';
    b.setAttribute('role', 'radio');
    b.addEventListener('click', () => store.set('temporary.common.ch_select', i));
    chSeg.append(b);
    return b;
  });
  const pageSeg = el('nav', 'segmented');
  pageSeg.setAttribute('role', 'tablist');
  const pageDefs: [Page, string][] = [['preamp', 'PRE AMP'], ['eq', 'EQUALIZER'], ['effect', 'EFFECT'], ['poweramp', 'POWER AMP']];
  const pageButtons = pageDefs.map(([id, label]) => {
    const b = el('button', 'seg', label);
    b.type = 'button';
    b.setAttribute('role', 'tab');
    b.addEventListener('click', () => {
      page = id;
      render();
    });
    pageSeg.append(b);
    return [id, b] as const;
  });
  const writeBtn = el('button', 'btn write-btn', 'WRITE');
  writeBtn.type = 'button';
  writeBtn.title = 'Name the current sound and save it into a TONE SETTING slot';
  writeBtn.addEventListener('click', () => void openWriteDialog(store));
  store.onStatus((st) => (writeBtn.disabled = st.state !== 'connected'));
  const library = new PatchLibrary();
  const compareBtn = el('button', 'btn compare-btn', 'COMPARE');
  compareBtn.type = 'button';
  compareBtn.title = 'See how the current sound differs from its saved version';
  compareBtn.addEventListener('click', () => void openCompareDialog(store, library));
  const abBtn = el('button', 'btn ab-btn', 'A/B');
  abBtn.type = 'button';
  abBtn.title = 'Hear the saved version, then switch back to your edits';
  const edited = el('span', 'edited-badge', 'EDITED');
  edited.title = 'The current sound has changes not saved to a TONE SETTING or the library';
  store.onDirty((d) => (edited.hidden = !d));
  const nameInput = nameField(store, 'temporary.common.name');
  patchbar.append(nameInput, edited, writeBtn, compareBtn, abBtn, chSeg, el('div', 'spacer'), pageSeg);

  const body = el('main', 'body');

  const render = () => {
    chButtons.forEach((b, i) => {
      const on = (i === 1) === (ch === 'lead');
      b.classList.toggle('active', on);
      b.setAttribute('aria-checked', String(on));
    });
    for (const [id, b] of pageButtons) {
      b.setAttribute('aria-selected', String(id === page));
      b.classList.toggle('active', id === page);
    }
    menuBtn.classList.toggle('active', page === 'menu');
    const pageEl = el('div', 'page');
    pageEl.setAttribute('role', 'tabpanel');
    pageEl.append(
      ...(page === 'preamp' ? preampPage(store, ch)
        : page === 'eq' ? eqPage(store, ch)
        : page === 'effect' ? effectPage(store, ch)
        : page === 'poweramp' ? powerAmpPage(store, ch)
        : menuPage(store)),
    );
    if (page === 'menu') body.replaceChildren(el('h1', 'menu-title', 'SYSTEM SETTINGS'), pageEl);
    else body.replaceChildren(frontPanel(store, ch), pageEl);
  };

  store.watch('temporary.common.ch_select', (v) => {
    const next: Channel = Number(v) === 1 ? 'lead' : 'clean';
    if (next !== ch || !body.hasChildNodes()) {
      ch = next;
      render();
    }
  });

  // A/B banner: shown while the amp plays the saved version; controls are locked.
  const abBanner = el('div', 'ab-banner');
  abBanner.hidden = true;
  const abText = el('span');
  const abBack = el('button', 'btn primary', 'Back to my edits');
  abBack.type = 'button';
  abBanner.append(el('span', 'ab-dot'), abText, abBack);

  const workspace = el('div', 'workspace');
  const main = el('div', 'main');
  main.append(patchbar, abBanner, body);
  const sidebar = slotSidebar(store);
  sidebar.append(librarySection(store, library));
  workspace.append(sidebar, main);
  let abBusy = false;
  const abSwitch = async () => {
    if (abBusy) return;
    abBusy = true;
    abBtn.disabled = abBack.disabled = true;
    const label = abBtn.textContent;
    abBtn.textContent = 'Switching…';
    try {
      await store.abToggle((m) => (abText.textContent = `${m}…`));
    } catch (e) {
      abBanner.hidden = false;
      abBanner.classList.add('error');
      abText.textContent = (e as Error).message;
      setTimeout(() => {
        abBanner.classList.remove('error');
        if (!store.abListening) abBanner.hidden = true;
      }, 5000);
    } finally {
      abBusy = false;
      abBtn.textContent = label;
      refreshAb();
    }
  };
  abBtn.addEventListener('click', () => void abSwitch());
  abBack.addEventListener('click', () => void abSwitch());

  // While listening to the saved version, lock everything that edits or changes the amp.
  const lockWhileListening: HTMLElement[] = [sidebar, body, chSeg, nameInput, writeBtn, compareBtn, backupBtn, restoreBtn];
  const refreshAb = () => {
    const listening = store.abListening;
    const connected = store.status.state === 'connected';
    abBtn.disabled = abBusy || !connected;
    abBack.disabled = abBusy;
    abBtn.classList.toggle('active', listening);
    abBtn.textContent = abBusy ? 'Switching…' : listening ? 'A · SAVED' : 'A/B';
    for (const n of lockWhileListening) n.inert = listening;
    document.body.classList.toggle('ab-listening', listening);
    if (listening) {
      abBanner.hidden = false;
      abBanner.classList.remove('error');
      abText.textContent = `Listening to the saved version: ${store.baseline?.label ?? ''}. Controls are locked; your edits are safe.`;
    } else if (!abBanner.classList.contains('error')) {
      abBanner.hidden = true;
    }
  };
  store.onAb(refreshAb);
  store.onStatus(refreshAb);

  root.append(appbar, workspace);
}
