import './ui/style.css';
import { mountApp } from './ui/app';
import { AmpStore } from './ui/store';

const store = new AmpStore();
mountApp(document.querySelector<HTMLElement>('#app')!, store);

// Leave editor mode cleanly when the window closes.
window.addEventListener('beforeunload', () => void store.disconnect());
