import { Nextone } from './lib/device';
import { hex } from './lib/protocol';
import { openWebMidi } from './lib/webmidi';

const button = document.querySelector<HTMLButtonElement>('#connect')!;
const status = document.querySelector<HTMLDivElement>('#status')!;
const table = document.querySelector<HTMLTableElement>('#values')!;

function show(text: string, error = false) {
  status.textContent = text;
  status.className = error ? 'error' : '';
}

button.addEventListener('click', async () => {
  button.disabled = true;
  table.replaceChildren();
  let amp: Nextone | undefined;
  try {
    show('Connecting…');
    amp = await Nextone.connect(await openWebMidi());
    const id = amp.identity!;
    show(`Connected: device ${hex([id.deviceId])}, firmware ${hex(id.revision)}. Reading current patch…`);
    const values = await amp.dump('temporary');
    for (const [path, v] of Object.entries(values)) {
      const row = table.insertRow();
      row.insertCell().textContent = path.replace(/^temporary\./, '');
      row.insertCell().textContent = String(v);
    }
    show(`Connected: device ${hex([id.deviceId])}, firmware ${hex(id.revision)}. ${Object.keys(values).length} values read.`);
  } catch (e) {
    show(e instanceof Error ? e.message : String(e), true);
  } finally {
    await amp?.close();
    button.disabled = false;
  }
});
