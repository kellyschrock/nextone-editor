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
2. **Recipe library with search.** Started: 67 drafts (artist/song, incl. early Van Halen), search ignores case
   and punctuation and ranks name/tag matches first. To do: grow toward a few hundred, tune favourites by ear and
   drop their "draft" tag. Originally: a few hundred "in the style of" artist/song recipes, drafted with AI during
   development and the important ones tuned by ear on the amp. A search box ("knopfler sultans") finds the
   closest. Free, offline, no account. Our own content only: no BOSS presets; label them "in the style of"
   so nothing suggests an artist's endorsement.
3. **Optional "Ask AI" for anything the library lacks.** Send the text plus a compact description of the
   tone settings (names, ranges, labels from the parameter table); the model must answer in a fixed recipe
   format (structured output); validate every value before applying. Off by default. Ways to run it:
   - the user's own API key (pay per use, no subscription; a Claude Pro/ChatGPT plan doesn't include API
     access). Estimated 2-5 cents a request on a top model (not measured); try a smaller model for cost.
     In Electron, call it from the main process and keep the key in `safeStorage`.
   - a local model (Ollama etc.): free and private, but a large download and weaker knowledge of rigs.
   - a hosted proxy with our key: seamless for users, but we pay and must run and protect it. Avoid unless
     funded.

## ~~Front panel labels jump to their page~~ (done)

On the front panel (always on screen), clicking a section or control name should open the page where it's edited
in detail. E.g. clicking "Delay" under EFFECT opens the EFFECT page with the DELAY block in view (scrolled to and
briefly highlighted); "Reverb" likewise; "Boost" opens the BOOST block (also on the EFFECT page); the section titles
(PRE AMP, EQUALIZER, EFFECT, POWER AMP) open their pages. The knobs themselves keep working as knobs: only the
labels are links (pointer cursor, underline on hover). Front panel: `src/ui/app.ts` `section(...)`/`panelKnob`;
pages and their blocks are built further down in the same file.

