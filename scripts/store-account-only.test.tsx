import { expect, mock, test } from 'bun:test';
import { Window } from 'happy-dom';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { CONSENT_VERSION, initialAccounts, type LocalAccounts } from '../src/features/accounts/types';
import { analysisEnabled } from '../src/features/accounts/analysisAvailability';

const browser = new Window({ url: 'https://example.test/app' });
Object.assign(globalThis, { window: browser, document: browser.document, navigator: browser.navigator,
  history: browser.history, location: browser.location, IS_REACT_ACT_ENVIRONMENT: true });
const local = initialAccounts();
const calls: string[] = [];
const consent = { version: CONSENT_VERSION, active: true, generation: 1, grantedAt: '2026-11-09T00:00:00Z' };
local.ownerId = 'tester';
local.profiles.tester = { space: 'saved-collection', consent };
mock.module('../src/features/accounts/localAccounts', () => ({
  readAccounts: async () => structuredClone(local),
  updateAccounts: async (fn: (s: LocalAccounts) => void) => { fn(local); return structuredClone(local); },
}));
mock.module('../src/features/developer/DeveloperAccessContext', () => ({ useDeveloperAccess: () => ({ canLogout: false }) }));
mock.module('../src/features/accounts/api', () => ({
  AccountError: class extends Error {}, startLogin() {}, openAuthPage() {}, forgetNativeLogin() {},
  accountRequest: async (path: string, method: string) => {
    calls.push(method + ' ' + path);
    return { user: { id: 'tester', name: 'Tester' }, consent, profile: { surveyStatus: 'pending', language: 'en' } };
  },
}));
const { AccountBoundary } = await import('../src/features/accounts/AccountBoundary');
const { AccountSettings } = await import('../src/features/accounts/AccountSettings');
const { makeTicket, flushOutbox } = await import('../src/features/accounts/outbox');

test('public Store release ignores previous tester approval and uploads while retaining local access and privacy controls', async () => {
  expect(analysisEnabled).toBe(false);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => { root.render(<AccountBoundary><AccountSettings/></AccountBoundary>); });
    expect(host.querySelector('dialog')).toBeNull();
    expect(host.textContent).toContain('アカウントを削除');
    expect(host.textContent).toContain('分析への参加をやめる');
    expect(host.textContent).not.toMatch(/分析に参加する|プロフィールを編集|送信を再試行|ローカル記録を選んで送信/);
    expect(makeTicket(local, 'manual')).toBeUndefined();
    expect(makeTicket(local, 'automatic')).toBeUndefined();
    const list = mock(async () => []);
    await flushOutbox({ list } as unknown as Parameters<typeof flushOutbox>[0], 'tester');
    expect(list).not.toHaveBeenCalled();
    expect(local.profiles.tester.space).toBe('saved-collection');
    expect(calls).toEqual(['GET /api/me']);
  } finally {
    await act(() => root.unmount());
    host.remove();
    await browser.close();
  }
});
