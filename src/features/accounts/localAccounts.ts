import { isTauri, invoke } from '@tauri-apps/api/core';
import { idbRequest as request, transactionDone } from '../../lib/indexedDb';
import { initialAccounts, type LocalAccounts } from './types';
let database: Promise<IDBDatabase> | undefined;
function db() {
  if (database) return database;
  const pending: Promise<IDBDatabase> = (async () => {
    const opening = indexedDB.open('piiin-accounts-v1', 1);
    opening.onupgradeneeded = () => opening.result.createObjectStore('state');
    const connection = await request(opening);
    connection.onversionchange = () => { connection.close(); forget(); };
    connection.onclose = forget;
    return connection;
  })().catch(error => {
    forget();
    throw error;
  });
  function forget() {
    if (database === pending) database = undefined;
  }
  database = pending;
  return pending;
}
export async function readAccounts(): Promise<LocalAccounts> {
  const value = isTauri() ? await invoke<LocalAccounts | null>('account_local_state', {}) : await request<LocalAccounts | undefined>((await db()).transaction('state').objectStore('state').get('accounts'));
  if (value) return value;
  const initial = initialAccounts();
  await compareAccounts(null, initial);
  return readAccounts();
}
async function compareAccounts(revision: number | null, value: LocalAccounts): Promise<boolean> {
  if (isTauri()) return invoke('account_local_state', { revision, value });
  const tx = (await db()).transaction('state', 'readwrite');
  const done = transactionDone(tx);
  const store = tx.objectStore('state'), current = await request<LocalAccounts | undefined>(store.get('accounts'));
  if ((current?.revision ?? null) !== revision) { await done; return false; }
  store.put(value, 'accounts'); await done; return true;
}
export async function updateAccounts(change: (state: LocalAccounts) => void): Promise<LocalAccounts> {
  for (let attempt = 0; attempt < 8; attempt++) {
    const current = await readAccounts(), next = structuredClone(current); change(next); next.revision++;
    if (await compareAccounts(current.revision, next)) {
      const channel = new BroadcastChannel('piiin-accounts'); channel.postMessage('changed'); channel.close(); return next;
    }
  }
  throw new Error('別の画面でアカウントが更新されました。再試行してください。');
}
