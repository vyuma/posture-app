import { beforeEach, expect, spyOn, test } from 'bun:test';
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb';
import { WorkRepository, openBrowserDriver } from '../src/features/work/repository';
import { captureCheckpoint, createSession, finishSession, advanceSession, EMPTY_COLLECTION, type Baseline } from '../src/features/work/model';
import { measurementUpload } from '../src/features/accounts/telemetry';
import type { AnalysisTicket } from '../src/features/accounts/types';
import { analysisProfile } from '../server/profiles';
import { expiresAfter24Months } from '../shared/telemetry';
import { scopedKey,setActiveSpace } from '../src/features/accounts/localScope';
import { readAccounts, updateAccounts } from '../src/features/accounts/localAccounts';

const ticket:AnalysisTicket={ownerId:'alice',installationId:'f3d371d2-7ce5-40ef-9d22-427e8b3966e8',platform:'web',channel:'web',appVersion:'test',timeZone:'Asia/Tokyo',mode:'automatic',status:'pending',consent:{version:'2026-11-08-v1',generation:1,active:true,grantedAt:new Date().toISOString()}};
const baseline={stats:{},headWidthRatio:1} as Baseline;
function measurement(){const s=createSession(crypto.randomUUID(),{focusMinutes:1,restMinutes:0,cycles:1},0,baseline);advanceSession(s,0,{valid:true,good:true,deviation:0});advanceSession(s,1000,{valid:true,good:true,deviation:0});advanceSession(s,2000,{valid:false,good:false,deviation:0});finishSession(s);return s;}
beforeEach(()=>{
  Object.defineProperty(globalThis,'indexedDB',{value:new IDBFactory(),configurable:true});
  Object.defineProperty(globalThis,'localStorage',{value:{getItem:()=>null},configurable:true});
  setActiveSpace('legacy');
});
async function releaseTestAccounts() {
  const cleanup = indexedDB.deleteDatabase('piiin-accounts-v1');
  await new Promise<void>((resolve, reject) => {
    cleanup.onsuccess = () => resolve();
    cleanup.onerror = () => reject(cleanup.error);
    cleanup.onblocked = () => reject(new Error('account reader blocked cleanup'));
  });
}
test('account state can be read and updated after a transient database open failure', async () => {
  const open = indexedDB.open.bind(indexedDB);
  const interrupted = spyOn(indexedDB, 'open').mockImplementationOnce((name, version) => {
    const opening = open(name, version);
    opening.addEventListener('upgradeneeded', () => queueMicrotask(() => opening.transaction!.abort()));
    return opening;
  });
  try {
    const first = await Promise.allSettled([readAccounts(), readAccounts()]);
    expect(first.map(result => result.status)).toEqual(['rejected', 'rejected']);
    expect(interrupted).toHaveBeenCalledTimes(1);
    const guest = await readAccounts();
    expect(guest.profiles.guest.space).toBe('legacy');
    await updateAccounts(state => { state.profiles.guest.name = 'ピン'; });
    const saved = await readAccounts();
    expect(saved.installationId).toBe(guest.installationId);
    expect(saved.profiles.guest.name).toBe('ピン');

    // A different tab attempts an upgrade, then abandons it. v1 data remains readable.
    const upgrade = indexedDB.open('piiin-accounts-v1', 2);
    await new Promise<void>((resolve, reject) => {
      upgrade.onblocked = () => reject(new Error('account reader blocked the upgrade'));
      upgrade.onupgradeneeded = () => upgrade.transaction!.abort();
      upgrade.onerror = () => upgrade.error?.name === 'AbortError' ? resolve() : reject(upgrade.error);
    });
    expect(await readAccounts()).toEqual(saved);
  } finally { interrupted.mockRestore(); await releaseTestAccounts(); }
});
test('an aborted account update reports the database error and preserves the saved profile', async () => {
  const guest = await readAccounts();
  // Inserting the existing key causes an asynchronous write error and an actual transaction abort.
  const put = spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(IDBObjectStore.prototype.add);
  try {
    await expect(updateAccounts(state => { state.profiles.guest.name = 'unsaved'; })).rejects.toMatchObject({ name: 'ConstraintError' });
    expect(await readAccounts()).toEqual(guest);
  } finally { put.mockRestore(); await releaseTestAccounts(); }
});
test('guest/A/B data and settings remain separate across reopen',async()=>{
  const guest=new WorkRepository(await openBrowserDriver('legacy'),true,'guest'),a=new WorkRepository(await openBrowserDriver('space-a'),false,'alice'),b=new WorkRepository(await openBrowserDriver('space-b'),false,'bob');
  for(const r of [guest,a,b])await r.initialize();
  const s=measurement();s.analysis=ticket;await a.checkpoint(s);
  expect(await guest.list()).toHaveLength(0);expect(await b.session(s.id)).toBeNull();
  expect(await new WorkRepository(await openBrowserDriver('space-a'),false,'alice').list()).toHaveLength(1);
  expect(scopedKey('settings')).toBe('settings');setActiveSpace('space-a');expect(scopedKey('settings')).toBe('piiin.profile.space-a.settings');
});
test('selected guest records become inaccessible to other accounts and retain queue after restart',async()=>{
  const driver=await openBrowserDriver('legacy'),guest=new WorkRepository(driver,true,'guest'),alice=new WorkRepository(driver,true,'alice'),bob=new WorkRepository(driver,true,'bob');await guest.initialize();
  const s=measurement();await guest.checkpoint(s);await alice.setAnalysis(s.id,ticket);
  expect(await guest.session(s.id)).toBeNull();expect(await bob.list()).toHaveLength(0);
  await expect(bob.setAnalysis(s.id,{...ticket,ownerId:'bob'})).rejects.toThrow();
  const reopened=new WorkRepository(await openBrowserDriver('legacy'),true,'alice');expect((await reopened.session(s.id))?.analysis?.status).toBe('pending');
});
test('wire data is allowlisted; unknown tracking stays null and summary keeps exact durations',()=>{
  const s=measurement();Object.assign(s,{video:'private',landmarks:[1,2]});const data=measurementUpload(s,ticket),wire=JSON.stringify(data);
  expect(wire).not.toContain('landmarks');expect(wire).not.toContain('baseline"');expect(wire).not.toContain('video');
  expect(data.summary.focusMs).toBe(s.focusMs);expect(data.summary.validMs).toBe(s.validMs);expect(data.summary.goodMs).toBe(s.goodMs);
  expect(data.chunks[0].samples.some(v=>v.state==='untracked'&&v.score===null&&v.deviation===null)).toBe(true);
});
async function openV1Store(name: string) {
  const opening = indexedDB.open(name, 1);
  opening.onupgradeneeded = () => {
    opening.result.createObjectStore('meta');
    opening.result.createObjectStore('sessions', { keyPath: 'id' }).createIndex('status', 'status');
  };
  return new Promise<IDBDatabase>((resolve, reject) => {
    opening.onsuccess = () => resolve(opening.result);
    opening.onerror = () => reject(opening.error);
  });
}
async function oldClientPut(db: IDBDatabase, session: ReturnType<typeof measurement>) {
  const tx = db.transaction('sessions', 'readwrite');
  tx.objectStore('sessions').put(session);
  await new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error); });
}
test('a live v1 tab keeps saving while the new tab checks only card measurements in one transaction', async () => {
  const db = await openV1Store('piiin-work-v1');
  let versionChanged = false;
  db.onversionchange = () => { versionChanged = true; db.close(); };
  const mine = measurement(), foreign = measurement(), unclaimed = measurement(), unrelated = measurement();
  mine.analysis = ticket;
  foreign.analysis = { ...ticket, ownerId: 'bob' };
  const cards = [mine.id, foreign.id, unclaimed.id, 'orphan'].map((id, index) =>
    ({ characterId: 'card-' + index, measurementId: id, acquiredAt: '2025-05-01T10:00:00Z', generation: 0 }));
  const seed = db.transaction(['sessions', 'meta'], 'readwrite');
  for (const session of [mine, foreign, unclaimed, unrelated]) seed.objectStore('sessions').put(session);
  seed.objectStore('meta').put({ ...EMPTY_COLLECTION, migrated: true, cards, selectedId: 'card-1' }, 'collection');
  await new Promise<void>((resolve, reject) => { seed.oncomplete = () => resolve(); seed.onerror = () => reject(seed.error); });
  const driver = await openBrowserDriver();
  expect(versionChanged).toBe(false);
  const active = { ...unrelated, status: 'running' as const, endedAt: null };
  await oldClientPut(db, active);
  expect((await driver.session(active.id))?.status).toBe('running');
  const oldReopened = await openV1Store('piiin-work-v1');
  expect(oldReopened.version).toBe(1);
  oldReopened.close();

  const alice = new WorkRepository(driver, true, 'alice');
  const bob = new WorkRepository(driver, true, 'bob');
  const reads: { store: string; key: unknown; tx: IDBTransaction }[] = [];
  const get = IDBObjectStore.prototype.get;
  const spy = spyOn(IDBObjectStore.prototype, 'get').mockImplementation(function (key) {
    reads.push({ store: this.name, key, tx: this.transaction as unknown as IDBTransaction });
    return get.call(this, key);
  });
  try {
    expect((await alice.initialize()).cards.map(card => card.characterId)).toEqual(['card-0', 'card-2', 'card-3']);
    expect(reads.filter(read => read.store === 'sessions').map(read => read.key)).toEqual(cards.map(card => card.measurementId));
    reads.length = 0;
    expect((await bob.collection()).selectedId).toBe('card-1');
    const sessionReads = reads.filter(read => read.store === 'sessions');
    expect(sessionReads.map(read => read.key)).toEqual(cards.map(card => card.measurementId));
    expect(new Set(sessionReads.map(read => read.tx)).size).toBe(1);
    expect(sessionReads[0].tx.mode).toBe('readonly');

    await alice.timer({ focusMinutes: 5, restMinutes: 0, cycles: 1 });
    expect((await driver.collection())?.cards).toEqual(cards);
    expect((await driver.collection())?.selectedId).toBe('card-1');
    await oldClientPut(db, { ...unclaimed, analysis: ticket });
    expect((await bob.collection()).cards.map(card => card.characterId)).toEqual(['card-1', 'card-3']);
    await expect(bob.finish(mine, ['normal-nago'])).rejects.toThrow('他のアカウント');
    await alice.reset();
    expect((await driver.collection())?.cards).toEqual([cards[1]]);
    expect((await bob.collection()).selectedId).toBe('card-1');
    expect((await driver.session(unrelated.id))?.id).toBe(unrelated.id);
  } finally {
    spy.mockRestore();
    db.close();
  }
});

test('an owner claim during a collection edit preserves the newly private card', async () => {
  const old = await openV1Store('piiin-work-v1-claim-during-reset');
  const driver = await openBrowserDriver('claim-during-reset');
  const alice = new WorkRepository(driver, false, 'alice');
  const bob = new WorkRepository(driver, false, 'bob');
  await alice.initialize();
  const first = await alice.finish(measurement(), ['normal-nago']);
  let claimPending = true;
  const concurrent = new WorkRepository({ ...driver, async compareAndSet(revision, next, record, view) {
    if (claimPending) {
      claimPending = false;
      await oldClientPut(old, { ...first.session, analysis: { ...ticket, ownerId: 'bob' } });
    }
    return driver.compareAndSet(revision, next, record, view);
  } }, false, 'alice');
  const after = await concurrent.reset();
  expect(after.cards).toHaveLength(0);
  expect((await bob.collection()).cards.map(card => card.measurementId)).toEqual([first.session.id]);
  old.close();
});

test('finish loads the collection once and checks developer access only for a selected reward', async () => {
  const driver = await openBrowserDriver('new');
  const repo = new WorkRepository(driver, false, 'alice');
  await repo.initialize();
  const loads = spyOn(driver, 'collection');
  let checks = 0;
  const verify = async () => { checks++; return true; };
  const ids = ['normal-nago', 'sakura-nago'];
  try {
    await repo.finish(measurement(), ids, verify);
    expect(loads).toHaveBeenCalledTimes(1);
    expect(checks).toBe(0);
    await repo.nextReward('sakura-nago', ids, true);
    loads.mockClear();
    const next = await repo.finish(measurement(), ids, verify);
    expect(next.session.acquiredCharacterId).toBe('sakura-nago');
    expect(loads).toHaveBeenCalledTimes(1);
    expect(checks).toBe(1);
  } finally {
    loads.mockRestore();
  }
});

test('analysis of an interrupted measurement uses its checkpoint end date', async () => {
  const repo = new WorkRepository(await openBrowserDriver('space-a'), false, 'alice');
  const start = Date.parse('2025-05-01T10:00:00Z');
  const session = createSession('interrupted-analytics', { focusMinutes: 1, restMinutes: 0, cycles: 1 }, 0, baseline, start);
  await repo.checkpoint(captureCheckpoint(session, start + 5000));
  await repo.recover();
  const recovered = (await repo.session(session.id))!;
  const { summary } = measurementUpload(recovered, ticket);
  expect(summary).toMatchObject({ status: 'interrupted', endedAt: '2025-05-01T10:00:05.000Z' });
  expect(summary).not.toHaveProperty('checkpointAt');
});
test('People information is optional, invalid or partial values remain null, DOB is never retained',()=>{
  const now=new Date('2026-11-08T00:00:00Z');expect(analysisProfile({},now).ageYears).toBeNull();
  expect(analysisProfile({birthdays:[{date:{month:3,day:5}}]},now).ageYears).toBeNull();
  expect(analysisProfile({birthdays:[{date:{year:2000,month:2,day:30}}]},now).ageYears).toBeNull();
  const result=analysisProfile({genders:[{value:'female'}],birthdays:[{date:{year:2000,month:11,day:9}}],addresses:[{type:'home',countryCode:'JP',streetAddress:'PRIVATE'}]},now);
  expect(result.ageYears).toBe(25);expect(result.residenceCountry).toBe('JP');expect(result.nationality).toBeNull();expect(JSON.stringify(result)).not.toContain('2000');expect(JSON.stringify(result)).not.toContain('PRIVATE');
  expect(analysisProfile({addresses:[{type:'home',countryCode:'JP'},{type:'home',countryCode:'KR'}]},now).residenceCountry).toBeNull();
  expect(analysisProfile({addresses:[{type:'home',countryCode:'JP'},{type:'home',countryCode:'unknown'}]},now).residenceCountry).toBeNull();
  expect(analysisProfile({birthdays:'invalid'},now).ageYears).toBeNull();
});
test('24 calendar month retention clamps leap day without extending first receipt',()=>{
  expect(new Date(expiresAfter24Months(Date.parse('2024-02-29T12:00:00Z'))).toISOString()).toBe('2026-02-28T12:00:00.000Z');
});

test('judgment settings survive owner-scoped reopen and export their calibration rule only',async()=>{
  const a=new WorkRepository(await openBrowserDriver('space-a'),false,'alice');await a.initialize();
  const settings={focusMinutes:35,restMinutes:5,cycles:4,posture:{difficulty:'hard' as const,dualMonitor:true}};
  await a.timer(settings);
  expect((await new WorkRepository(await openBrowserDriver('space-a'),false,'alice').collection()).timer).toEqual(settings);
  const b=new WorkRepository(await openBrowserDriver('space-b'),false,'bob');await b.initialize();
  expect((await b.collection()).timer).toBeNull();
  const s=createSession(crypto.randomUUID(),settings,0,baseline);finishSession(s);
  const data=measurementUpload(s,ticket);
  expect(data.summary.calibrations[0].scoreVersion).toContain('hard-dual60');
  expect(data.summary.settings).toEqual({focusMinutes:35,restMinutes:5,cycles:4});
});
