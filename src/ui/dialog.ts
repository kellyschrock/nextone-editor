/** Modal dialogs. */

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** Modal dialog helper. Resolves with the value passed to close(), or null if dismissed. */
export function modal<T>(build: (close: (value: T | null) => void) => HTMLElement[], opts: { title: string }): Promise<T | null> {
  return new Promise((resolve) => {
    const dlg = el('dialog', 'modal');
    dlg.setAttribute('aria-label', opts.title);
    const close = (value: T | null) => {
      dlg.close();
      dlg.remove();
      resolve(value);
    };
    dlg.append(el('h2', 'modal-title', opts.title), ...build(close));
    dlg.addEventListener('cancel', (e) => {
      e.preventDefault();
      close(null);
    });
    document.body.append(dlg);
    dlg.showModal();
  });
}

/** Yes/no confirmation. */
export function confirmDialog(title: string, message: string, okLabel: string): Promise<boolean> {
  return modal<boolean>(
    (close) => {
      const actions = el('div', 'modal-actions');
      const cancel = el('button', 'btn', 'Cancel');
      const ok = el('button', 'btn primary', okLabel);
      cancel.type = ok.type = 'button';
      cancel.addEventListener('click', () => close(false));
      ok.addEventListener('click', () => close(true));
      actions.append(cancel, ok);
      queueMicrotask(() => ok.focus());
      return [el('p', 'modal-text', message), actions];
    },
    { title },
  ).then((v) => v === true);
}
