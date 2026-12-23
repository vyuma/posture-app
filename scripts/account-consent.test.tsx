import { beforeEach, afterEach, test, expect, mock } from 'bun:test';
import { Window } from 'happy-dom';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { initialAccounts, CONSENT_VERSION, type LocalAccounts, type AccountInfo } from '../src/features/accounts/types';
const browser=new Window({url:'https://example.test/app'});
Object.assign(globalThis,{window:browser,document:browser.document,navigator:browser.navigator,location:browser.location,history:browser.history,IS_REACT_ACT_ENVIRONMENT:true});
let local:LocalAccounts,remote:AccountInfo,failConsent=false,offline=false,locked=false,grants=0,failDelete=false,deletes=0;
let expectedRemoteOwner: string | undefined;
let languageUpdates=0,withdrawals=0;
const active={active:true,version:CONSENT_VERSION,generation:1,grantedAt:'2026-11-08T00:00:00Z'};
mock.module('../src/features/accounts/localAccounts',()=>({readAccounts:async()=>structuredClone(local),updateAccounts:async(fn:(s:LocalAccounts)=>void)=>{fn(local);local.revision++;return structuredClone(local);}}));
mock.module('../src/features/work/measurementLock',()=>({acquireMeasurementLock:async()=>locked?null:()=>{}}));
mock.module('../src/features/developer/DeveloperAccessContext',()=>({useDeveloperAccess:()=>({canLogout:false})}));
mock.module('../src/features/work/platform',()=>({openWorkRepository:async()=>({list:async()=>[]})}));
mock.module('../src/features/accounts/api',()=>({
  AccountError:class extends Error {},
  openAuthPage:async()=>{remote.user={id:'alice',name:'Alice'};},
  startLogin:async()=>{remote.user={id:'alice',name:'Alice'};},forgetNativeLogin:async()=>{},
  accountRequest:async(path:string,method='GET',body?:Record<string,unknown>,owner?:string)=>{
    if(offline)throw new Error('offline');
    if(path==='/api/profile/language'){languageUpdates++;return {};}
    if(path==='/api/consent'&&method==='DELETE')withdrawals++;
    if(path==='/api/profile/skip'){remote.profile={...remote.profile!,surveyStatus:'skipped',ageYears:null,sexAtBirth:null};return {profile:remote.profile};}
    if(path==='/api/profile'&&method==='POST'){remote.profile={...remote.profile!,surveyStatus:'completed',ageYears:body?.ageYears as number|null,sexAtBirth:body?.sexAtBirth as null};return {profile:remote.profile};}
    if(path==='/api/me'){expectedRemoteOwner=owner;return structuredClone(remote);}
    if(path==='/api/consent'){if(failConsent)throw new Error('consent failed');if(method==='POST'){grants++;remote.consent={...active};}else remote.consent={...active,active:false,generation:2};return {consent:remote.consent};}
    if(path==='/api/account'){if(failDelete)throw new Error('reauthentication required');deletes++;remote.user=null;remote.consent=null;return {};}
    if(path==='/api/auth/sign-out'){remote.user=null;return {};}
    throw new Error('unexpected '+path);
  }
}));
const {AccountBoundary,useAccounts}=await import('../src/features/accounts/AccountBoundary');
const {AccountSettings}=await import('../src/features/accounts/AccountSettings');
let api:ReturnType<typeof useAccounts>;
function Probe(){api=useAccounts();return <><p data-owner={api.state.ownerId}>home:{api.homeRevision}</p>{!api.choosingAccount&&<AccountSettings/>}</>;}
let root:Root,host:HTMLElement;
beforeEach(()=>{languageUpdates=withdrawals=0;});
beforeEach(()=>{browser.history.replaceState(null,'','/app');local=initialAccounts();remote={user:null,consent:null,providers:['google'],googleProfileEnabled:false,appleEnabled:false};failConsent=false;offline=false;locked=false;grants=0;failDelete=false;deletes=0;host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(async()=>{await act(()=>root.unmount());host.remove();});
const render=()=>act(async()=>{root.render(<AccountBoundary><Probe/></AccountBoundary>);});
const click=(text:string)=>act(async()=>{const button=Array.from(host.querySelectorAll('button')).find(b=>b.textContent===text);expect(button).toBeDefined();button!.click();});

test('first login asks for a decision, never grants silently or adopts guest records',async()=>{
  await render();await act(()=>api.login('google'));
  expect(local.ownerId).toBe('alice');expect(local.profiles.guest.space).toBe('legacy');expect(local.profiles.alice.space).not.toBe('legacy');
  expect(grants).toBe(0);expect(host.textContent).toContain('同意して続ける');
  expect(Array.from(host.querySelectorAll('button')).find(b=>b.textContent==='同意して続ける')!.disabled).toBe(true);
  const dialog=host.querySelector('dialog')!;const cancel=new browser.Event('cancel',{cancelable:true});
  await act(()=>dialog.dispatchEvent(cancel as unknown as Event));expect(cancel.defaultPrevented).toBe(true);expect(dialog.open).toBe(true);
  const escape=new browser.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true});
  await act(()=>dialog.dispatchEvent(escape as unknown as Event));expect(escape.defaultPrevented).toBe(true);
  expect(dialog.querySelector('.work-close')).toBeNull();
  await act(()=>host.querySelector<HTMLInputElement>('.account-adult input')!.click());
  await click('同意して続ける');expect(grants).toBe(1);expect(host.querySelector('dialog')).toBeNull();expect(api.homeRevision).toBeGreaterThan(0);
  await act(()=>api.logout());expect(local.ownerId).toBe('guest');expect(local.profiles.alice.consent?.active).toBe(true);
  await act(()=>api.login('google'));expect(host.querySelector('dialog')).toBeNull();expect(grants).toBe(1);expect(local.ownerId).toBe('alice');
});
test('a returning account on a new device loads existing server consent without another grant',async()=>{
  remote.user={id:'alice',name:'Alice'};remote.consent={...active};browser.history.replaceState(null,'','/app?account=return');
  await render();expect(local.ownerId).toBe('alice');expect(host.querySelector('dialog')).toBeNull();expect(grants).toBe(0);expect(browser.location.search).toBe('');
});
test('failed consent stays blocked and logout still works offline',async()=>{
  await render();await act(()=>api.login('google'));failConsent=true;await act(()=>host.querySelector<HTMLInputElement>('.account-adult input')!.click());await click('同意して続ける');
  expect(host.textContent).toContain('consent failed');expect(local.profiles.alice.consent).toBeUndefined();
  offline=true;await click('ログアウト');expect(local.ownerId).toBe('guest');expect(host.querySelector('dialog')).toBeNull();
});
test('withdrawn accounts resume locally, stale consent never permits automatic participation',async()=>{
  await render();remote.consent={...active,active:false};await act(()=>api.login('google'));
  expect(host.querySelector('dialog')).toBeNull();expect(host.textContent).toContain('分析に参加する');
  await act(()=>api.logout());remote.consent={...active,version:'old'};await act(()=>api.login('google'));
  expect(host.textContent).toContain('同意して続ける');expect(grants).toBe(0);
  await click('分析に参加せずに続ける');
  expect(local.ownerId).toBe('alice');expect(local.profiles.alice.consent?.active).toBe(false);
  expect(host.querySelector('dialog')).toBeNull();expect(withdrawals).toBe(1);
});
test('measurement ownership blocks account changes',async()=>{
  await render();locked=true;await act(async()=>{await expect(api.login('google')).rejects.toThrow('測定を終了');});expect(local.ownerId).toBe('guest');
});
test('authentication expiry preserves ownership and prior consent for offline measurements',async()=>{
  local.profiles.alice={space:'alice-local',consent:{...active}};local.ownerId='alice';
  await render();expect(local.ownerId).toBe('alice');expect(local.profiles.alice.consent?.active).toBe(true);expect(host.querySelector('dialog')).toBeNull();
});

test('the profile editor only receives the selected local owner’s remote profile', async () => {
  local.ownerId = 'alice';
  local.profiles.alice = { space: 'alice-local', consent: { ...active } };
  remote.user = { id: 'bob', name: 'Bob' };
  remote.profile = {
    analysisId: 'bob-test', revision: 1, surveyStatus: 'completed', language: 'ja',
    ageYears: 46, sexAtBirth: 'male', observedAt: null, sexSource: 'user', ageSource: 'user',
  };

  await render();
  expect(expectedRemoteOwner).toBe('alice');
  await act(() => api.openProfile());
  expect(host.querySelector<HTMLInputElement>('.profile-form input')!.value).toBe('');
  expect(host.querySelector<HTMLSelectElement>('.profile-form select')!.value).toBe('');
  expect(api.info).toBeNull();
  expect(api.state.ownerId).toBe('alice');
});
test('declining keeps the account and local collection available without language, survey or transfer prompts',async()=>{
  remote.profile={analysisId:'test-analysis-id',revision:0,surveyStatus:'pending',language:'ko',sexAtBirth:null,ageYears:null,observedAt:null,sexSource:null,ageSource:null};
  await render();await act(()=>api.login('google'));await click('プライバシー・データ管理');
  expect(host.textContent).toContain('アカウントを削除');expect(grants).toBe(0);
  expect(host.textContent).not.toContain('分析データを削除');
  const space=local.profiles.alice.space;
  await act(()=>host.querySelector<HTMLButtonElement>('.work-close')!.click());
  await click('分析に参加せずに続ける');
  await act(()=>api.refresh());
  expect(local.ownerId).toBe('alice');expect(local.profiles.alice.space).toBe(space);
  expect(host.querySelector('dialog')).toBeNull();expect(grants).toBe(0);expect(languageUpdates).toBe(0);
  expect(host.textContent).not.toContain('送信を再試行');expect(host.textContent).not.toContain('ローカル記録を選んで送信');
  await act(()=>root.unmount());root=createRoot(host);await render();
  expect(host.querySelector('dialog')).toBeNull();expect(languageUpdates).toBe(0);
  await click('分析に参加する');await act(()=>host.querySelector<HTMLInputElement>('.account-adult input')!.click());
  await click('同意して続ける');expect(grants).toBe(1);expect(host.textContent).toContain('出生時の性別');
});
test('withdrawing does not log out, reopening the same account does not prompt again', async()=>{
  await render();remote.consent={...active};await act(()=>api.login('google'));
  const space=local.profiles.alice.space;
  await click('分析への参加をやめる');await click('参加をやめる');
  expect(local.ownerId).toBe('alice');expect(local.profiles.alice.consent?.active).toBe(false);
  expect(host.querySelector('dialog')).toBeNull();expect(api.choosingAccount).toBe(false);
  await act(()=>api.logout());await act(()=>api.login('google'));
  expect(host.querySelector('dialog')).toBeNull();expect(local.profiles.alice.space).toBe(space);
  await click('分析に参加する');expect(host.querySelector<HTMLInputElement>('.account-adult input')!.checked).toBe(false);
  await click('キャンセル');expect(grants).toBe(0);expect(host.querySelector('dialog')).toBeNull();
});
test('offline withdrawal survives cancellation, restart and reconnect without restoring server consent',async()=>{
  await render();remote.consent={...active};await act(()=>api.login('google'));
  offline=true;await click('分析への参加をやめる');await click('参加をやめる');await click('キャンセル');
  expect(local.profiles.alice.pendingStop).toBe(true);expect(local.profiles.alice.consent?.active).toBe(false);
  await act(()=>root.unmount());root=createRoot(host);await render();
  expect(local.ownerId).toBe('alice');expect(host.querySelector('dialog')).toBeNull();
  expect(host.textContent).not.toContain('分析に参加する');expect(host.textContent).not.toContain('送信を再試行');
  offline=false;await act(()=>api.refresh());
  expect(local.profiles.alice.pendingStop).toBe(false);expect(local.profiles.alice.consent?.active).toBe(false);
  expect(withdrawals).toBe(1);expect(grants).toBe(0);expect(host.querySelector('dialog')).toBeNull();
});
test('signing back into a profile with a pending withdrawal reconciles it before offering rejoin',async()=>{
  local.profiles.alice={space:'local',pendingStop:true,consent:{...active,active:false}};
  await render();remote.consent={...active};await act(()=>api.login('google'));
  expect(withdrawals).toBe(1);expect(local.profiles.alice.pendingStop).toBe(false);expect(remote.consent?.active).toBe(false);
  expect(local.profiles.alice.space).toBe('local');expect(host.querySelector('dialog')).toBeNull();
});

test('account deletion requires confirmation and preserves ownership when reauthentication fails',async()=>{
  await render();remote.consent={...active};await act(()=>api.login('google'));
  await act(()=>api.openPrivacy('account'));expect(deletes).toBe(0);await click('キャンセル');expect(deletes).toBe(0);expect(local.ownerId).toBe('alice');
  await act(()=>api.openPrivacy('account'));failDelete=true;await click('削除を実行する');
  expect(host.textContent).toContain('reauthentication required');expect(local.ownerId).toBe('alice');expect(deletes).toBe(0);
  failDelete=false;await click('削除を実行する');expect(deletes).toBe(1);expect(local.ownerId).toBe('guest');expect(local.profiles.alice.space).toBeDefined();expect(host.querySelector('dialog')).toBeNull();
});
test('withdrawal confirmation stays available on network failure and closes only after success',async()=>{
  await render();remote.consent={...active};await act(()=>api.login('google'));
  await act(()=>api.openPrivacy('withdraw'));failConsent=true;await click('参加をやめる');
  expect(host.textContent).toContain('consent failed');expect(local.ownerId).toBe('alice');expect(local.profiles.alice.pendingStop).toBe(true);
  failConsent=false;await click('参加をやめる');expect(local.ownerId).toBe('alice');expect(local.profiles.alice.consent?.active).toBe(false);expect(host.querySelector('dialog')).toBeNull();
});

test('first survey resumes after interruption and skip is never asked again',async()=>{
  remote.profile={analysisId:'test-analysis-id',revision:0,surveyStatus:'pending',language:'ja',sexAtBirth:null,ageYears:null,observedAt:null,sexSource:null,ageSource:null};
  await render();await act(()=>api.openAuth('login'));
  expect(host.querySelector('.profile-form')).toBeNull();
  await act(()=>host.querySelector<HTMLInputElement>('.account-adult input')!.click());await click('同意して続ける');
  expect(host.textContent).toContain('出生時の性別');expect(api.choosingAccount).toBe(true);
  await act(()=>root.unmount());root=createRoot(host);await render();
  expect(host.textContent).toContain('出生時の性別');expect(grants).toBe(1);
  await click('スキップ');expect(host.querySelector('dialog')).toBeNull();
  await act(()=>api.logout());await act(()=>api.openAuth('login'));expect(host.querySelector('dialog')).toBeNull();expect(grants).toBe(1);
});
