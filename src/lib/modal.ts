// Load the fallback only for old WebKit. React can unmount the dialog or replay
// its effect while the local polyfill chunk is loading.
export function showModal(dialog: HTMLDialogElement) {
  let cancelled = false;
  if (typeof dialog.showModal === 'function') {
    dialog.showModal();
  } else {
    void Promise.all([import('dialog-polyfill'), import('./legacy-dialog.css')]).then(([{ default: polyfill }]) => {
      if (cancelled || !dialog.isConnected) return;
      polyfill.registerDialog(dialog);
      dialog.showModal();
    });
  }
  return () => {
    cancelled = true;
    if (dialog.open) dialog.close();
  };
}
