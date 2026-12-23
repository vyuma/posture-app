const channelName = 'piiin-accounts';
const revisionKey = 'piiin.accounts.revision';

// Older WKWebViews have storage events but no BroadcastChannel. Only signal the
// revision here. Profiles and consent are always read from the account store.
function openChannel() {
  try { return new BroadcastChannel(channelName); } catch { return undefined; }
}

export function subscribeAccountChanges(refresh: () => void) {
  const channel = openChannel();
  if (channel) {
    channel.onmessage = refresh;
    return () => channel.close();
  }
  const receive = (event: StorageEvent) => {
    if (event.key === revisionKey) refresh();
  };
  window.addEventListener('storage', receive);
  return () => window.removeEventListener('storage', receive);
}

export function notifyAccountChange(revision: number) {
  const channel = openChannel();
  try {
    if (channel) channel.postMessage('changed');
    else localStorage.setItem(revisionKey, String(revision));
  } catch {
    // A denied storage write must not turn a committed account update into a failure.
  } finally {
    channel?.close();
  }
}
