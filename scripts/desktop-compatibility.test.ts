import { expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import { installDesktopCompatibility } from '../src/lib/desktopCompatibility';
import { subscribeAccountChanges, notifyAccountChange } from '../src/features/accounts/accountChanges';

test('Monterey startup supplies clone and secure UUIDs only when missing', () => {
  const runtime = { crypto: {} } as Window & typeof globalThis;
  installDesktopCompatibility(runtime);
  const id = runtime.crypto.randomUUID();
  expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(runtime.crypto.randomUUID()).not.toBe(id);
  const state = { profiles: { guest: { space: 'legacy' } }, clips: new Uint8Array([2, 1]) };
  const copy = runtime.structuredClone(state);
  copy.profiles.guest.space = id;
  copy.clips[0] = 0;
  expect(state.profiles.guest.space).toBe('legacy');
  expect(state.clips[0]).toBe(2);
  const modern = { crypto, structuredClone };
  const original = crypto.randomUUID;
  installDesktopCompatibility(modern);
  expect(modern.crypto.randomUUID).toBe(original);
  expect(modern.structuredClone).toBe(structuredClone);
});

test('account updates signal only the revision without BroadcastChannel and unsubscribe cleanly', () => {
  const browser = new Window();
  const saved = Object.getOwnPropertyDescriptors(globalThis);
  try {
    Object.assign(globalThis, { window: browser, localStorage: browser.localStorage, BroadcastChannel: undefined });
    let updates = 0;
    const unsubscribe = subscribeAccountChanges(() => updates++);
    notifyAccountChange(42);
    const key = browser.localStorage.key(0)!;
    expect(browser.localStorage.getItem(key)).toBe('42');
    browser.dispatchEvent(new browser.StorageEvent('storage', { key: 'other' }));
    expect(updates).toBe(0);
    browser.dispatchEvent(new browser.StorageEvent('storage', { key }));
    expect(updates).toBe(1);
    unsubscribe();
    browser.dispatchEvent(new browser.StorageEvent('storage', { key }));
    expect(updates).toBe(1);
    Object.assign(globalThis, { localStorage: { setItem() { throw new Error('not available'); } } });
    expect(() => notifyAccountChange(43)).not.toThrow();
  } finally {
    for (const key of ['window', 'localStorage', 'BroadcastChannel']) {
      if (saved[key]) Object.defineProperty(globalThis, key, saved[key]);
      else Reflect.deleteProperty(globalThis, key);
    }
    void browser.close();
  }
});
