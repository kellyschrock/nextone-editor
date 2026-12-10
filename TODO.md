# TODO

## Tone recipes and "describe the tone you want"

Planned for this app and the Katana editor (`../katana-tone-studio`); keep the recipe format and the AI part
shared in design so both apps work the same way.

**Recipe** = a partial patch: only the settings that make the tone (channel/amp type, gain, EQ, presence,
effects and their main settings), plus notes for the player (guitar, pickup position, picking). Applying one
changes only the current sound, as normal unsaved edits: visible in Compare, reversible with A/B, kept only
with WRITE. It never touches master volume, system settings or a slot.

Steps, in order:

1. ~~**Recipe format and apply.**~~ Done in the Nextone editor (`src/lib/recipe.ts`, RECIPES dialog): readable
   JSON keyed by setting path with the values the editor shows ("SPRING", "+3 dB"), apply through
   `applyValues` as edits, Undo, "Save current as recipe" (one channel, without channel volume), import/export.
   Applied on the amp by the user: tones sound close.
2. **Recipe library with search.** 157 built-ins across rock and roll, surf, blues, rock, metal, funk, country,
   jazz/fusion, indie/alternative; search ignores case and punctuation and ranks name/tag matches first. They
   sound right on the amp as drafted (user, 2026-12-04), so none are marked draft; the user updates ones they
   tune (Save my tweaks, export). Next: grow toward a few hundred. Our own content only: no BOSS presets; label
   them "in the style of" so nothing suggests an artist's endorsement.
3. **Optional "Ask AI" for anything the library lacks.** *Tabled (2026-12-04): a later feature if the app gains
   traction.* Off by default. Worked out so far:
   - **How users pay:** their own Claude API key (Claude Console, prepaid credit, pay per request; a claude.ai
     subscription doesn't include API access). Desktop app only at first: call the API from Electron's main
     process, keep the key encrypted with `safeStorage`, never in the page. Settings: key, model, test button.
   - **Prompt:** generated from the parameter table so it always matches the code: every recipe setting with its
     labels or range (the 11 real boost types only), plus the amp's quirks (no BOOST knob with a type, no fuzz,
     DELAY knob or exact delay time but not both, chorus from the SDE-3000 delay) and a few tuned recipes as
     examples. About 9,000 tokens; cache it (it's the same every request).
   - **Answer format:** structured output (`output_config.format`) as `{name, notes, tags, settings: [{key, value}]}`
     with `key` an enum of the recipe keys (a settings array, because strict schemas can't have open-ended object
     keys). Then the normal `parseRecipe` checks; on failure send the errors back once, then give up with a message.
   - **UI:** a "Describe a tone" box in RECIPES, after the library search; the result is a recipe marked AI with
     Apply, details, Undo and Save my tweaks like any other.
   - **Cost** (estimated from list prices, not measured): Sonnet 5.5 ~2-4 cents a request, Opus 5.5 ~5-8 cents,
     Haiku 5.5 well under a cent (may know less about rigs). Before building, run ~12 real prompts on Sonnet and
     Haiku (well under $1), import the answers and listen, then pick the default model.
   - Alternatives: a local model (Ollama: free and private, but a large download and weaker knowledge of rigs)
     could sit behind the same box later; a hosted proxy with our key (we pay, must run a server): avoid.

## ~~Front panel labels jump to their page~~ (done)

On the front panel (always on screen), clicking a section or control name should open the page where it's edited
in detail. E.g. clicking "Delay" under EFFECT opens the EFFECT page with the DELAY block in view (scrolled to and
briefly highlighted); "Reverb" likewise; "Boost" opens the BOOST block (also on the EFFECT page); the section titles
(PRE AMP, EQUALIZER, EFFECT, POWER AMP) open their pages. The knobs themselves keep working as knobs: only the
labels are links (pointer cursor, underline on hover). Front panel: `src/ui/app.ts` `section(...)`/`panelKnob`;
pages and their blocks are built further down in the same file.


## Amp recipes: "I want a '68 Fender Deluxe"

Requested 2026-12-09 for this app and the Katana editor (`../katana-tone-studio`, which has the same TODO). Keep the design shared.

Besides the artist/song recipes, a second kind: a specific amp, not a specific record. The player picks
"'68 Fender Deluxe Reverb", "Vox AC30 Top Boost", "Marshall JCM800 2203", "Mesa Dual Rectifier" and so on, and the
amp is set to approximate it: amp type and variation, gain, EQ, presence, tube type, power amp settings and the amp's own
built-in effects (spring reverb, tremolo) where it has them. No pedals beyond what the amp itself has, so the
result is a clean starting point to build on.

- Same recipe format and apply path (edits, Undo, Save my tweaks); tag them `amp` and show them as their own group
  or filter in RECIPES, so "deluxe" finds the amp before songs that used one.
- Notes say what the real amp's knobs would be at ("Volume 4, Treble 6, Bass 5, Reverb 3") and how it responds
  (breaks up early, darkens when turned down), so the player knows what to expect.
- Where the real amp's character depends on how hard it's driven, offer a few settings of the same amp ("clean",
  "on the edge", "dimed").
- Names are descriptive ("late-'60s American 1x12 reverb combo" or "in the style of a '68 Fender Deluxe"), no logos;
  the same rule as "in the style of" for artists.
- Start with about 20-30 well-known amps across clean, British crunch and high gain; tune the important ones by ear.

**Status (2026-12-10):** 24 amp recipes drafted in both apps (`src/recipes/amp-*.json`, the same amps and notes),
from tweed and blackface Fenders through Vox, Marshall, Hiwatt and Orange to Mesa, Soldano, 5150 and Diezel; the
Deluxe Reverb, AC30 and Plexi come in drive versions. RECIPES has ALL / SONGS / AMPS / MINE buttons; a built-in
recipe tagged `amp` is an amp recipe. Not yet heard on the amps: tune the important ones by ear.
