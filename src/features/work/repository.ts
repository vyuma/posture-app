import { scopedDatabase } from '../accounts/localScope';
import type { AnalysisTicket } from '../accounts/types';
import { normalizeCharacterId } from '../characters/characterIds';
import { captureCheckpoint, chooseReward, DEFAULT_TIMER, EMPTY_COLLECTION, normalizeTimer, type Card, type Collection, type Session, type TimerSettings } from './model';

type ExpectedCardView = { owner: string; visibleIds: string[] };

export interface WorkDriver {
  collection(): Promise<Collection | null>;
  session(id: string): Promise<Session | null>;
  hiddenCardMeasurements(ids: string[], owner: string): Promise<string[]>;
  checkpoint(session: Session): Promise<void>;
  compareAndSet(revision: number | null, collection: Collection, session?: Session, view?: ExpectedCardView): Promise<boolean>;
  interrupted(): Promise<Session[]>;
  list?(): Promise<Session[]>;
  setAnalysis?(id: string, analysis: AnalysisTicket): Promise<void>;
}
const request = <T>(value: IDBRequest<T>) => new Promise<T>((resolve, reject) => { value.onsuccess = () => resolve(value.result); value.onerror = () => reject(value.error); });
function transactionDone(tx: IDBTransaction) {
  return new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error ?? new Error('保存が中断されました')); });
}
// null includes orphan cards and unclaimed sessions. A malformed ownership ticket stays private.
function cardOwner(session?: Session): string | null | false {
  if (!session?.analysis) return null;
  return typeof session.analysis.ownerId === 'string' ? session.analysis.ownerId : false;
}

async function hiddenCardIds(store: IDBObjectStore, ids: string[], owner: string) {
  const hidden = await Promise.all(ids.map(async id => {
    const saved = cardOwner(await request<Session | undefined>(store.get(id)));
    return saved !== null && saved !== owner;
  }));
  return ids.filter((_, index) => hidden[index]);
}
async function cardVisibilityChanged(meta: IDBObjectStore, id: string) {
  const current = await request<Collection | undefined>(meta.get('collection'));
  if (current?.cards.some(card => card.measurementId === id)) {
    meta.put({ ...current, revision: current.revision + 1 }, 'collection');
  }
}

export async function openBrowserDriver(space = 'legacy'): Promise<WorkDriver> {
  // Reuse the existing version. A new database defaults to v1, just like older tabs.
  const opening = indexedDB.open(scopedDatabase('piiin-work-v1', space));
  opening.onupgradeneeded = () => {
    const db = opening.result;
    db.createObjectStore('meta');
    db.createObjectStore('sessions', { keyPath: 'id' }).createIndex('status', 'status');
  };
  const db = await request(opening);
  db.onversionchange = () => db.close();
  return {
    hiddenCardMeasurements(ids, owner) {
      return hiddenCardIds(db.transaction('sessions').objectStore('sessions'), ids, owner);
    },
    async list() { return request<Session[]>(db.transaction('sessions').objectStore('sessions').getAll()); },
    async setAnalysis(id, analysis) {
      const tx = db.transaction(['sessions', 'meta'], 'readwrite');
      const done = transactionDone(tx);
      const store = tx.objectStore('sessions');
      const value = await request<Session | undefined>(store.get(id));
      if (!value) { tx.abort(); await done; return; }
      const previousOwner = cardOwner(value);
      if (previousOwner !== null && previousOwner !== analysis.ownerId) {
        await done;
        throw new Error('他のアカウントの記録は変更できません。');
      }
      if (previousOwner !== analysis.ownerId) {
        await cardVisibilityChanged(tx.objectStore('meta'), id);
      }
      store.put({ ...value, analysis });
      await done;
    },
    async collection() { return await request(db.transaction('meta').objectStore('meta').get('collection')) ?? null; },
    async session(id) { return await request(db.transaction('sessions').objectStore('sessions').get(id)) ?? null; },
    async checkpoint(session) {
      const tx = db.transaction(['sessions', 'meta'], 'readwrite'); const done = transactionDone(tx); const store = tx.objectStore('sessions');
      const existing = await request<Session | undefined>(store.get(session.id));
      if (!existing || !['completed', 'interrupted'].includes(existing.status)) {
        store.put(session);
        if (cardOwner(existing) !== cardOwner(session)) {
          await cardVisibilityChanged(tx.objectStore('meta'), session.id);
        }
      }
      await done;
    },
    async compareAndSet(revision, collection, session, view) {
      const tx = db.transaction(['meta', 'sessions'], 'readwrite'); const done = transactionDone(tx);
      const meta = tx.objectStore('meta'); const current = await request<Collection | undefined>(meta.get('collection'));
      if ((current?.revision ?? null) !== revision) { await done; return false; }
      if (view && current?.cards.length) {
        // A v1 tab can claim a card without incrementing the collection revision.
        const ids = current.cards.map(card => card.measurementId);
        const hidden = new Set(await hiddenCardIds(tx.objectStore('sessions'), ids, view.owner));
        const expected = new Set(view.visibleIds);
        const visibilityChanged = ids.some(id => {
          const currentlyVisible = !hidden.has(id);
          return expected.has(id) !== currentlyVisible;
        });
        if (visibilityChanged) { await done; return false; }
      }
      if (session) {
        const previous = await request<Session | undefined>(tx.objectStore('sessions').get(session.id));
        if (previous && ['completed', 'interrupted'].includes(previous.status)) { await done; return false; }
        tx.objectStore('sessions').put(session);
      }
      meta.put(collection, 'collection'); await done; return true;
    },
    async interrupted() {
      const index = db.transaction('sessions').objectStore('sessions').index('status');
      return (await Promise.all(['running', 'paused', 'recalibrating'].map(status => request<Session[]>(index.getAll(status))))).flat();
    },
  };
}
function readLegacy(key: string): unknown {
  const value = localStorage.getItem(key);
  if (!value) return null;
  try { return JSON.parse(value); } catch { throw new Error('以前の保存データを読み込めません。データを消さずに再試行してください。'); }
}
function record(value: unknown): value is Record<string, unknown> { return !!value && typeof value === 'object'; }
function legacySession(value: Record<string, unknown>, id: string): Session {
  const focusMs = typeof value.activeMeasurementMs === 'number' ? value.activeMeasurementMs : 0;
  const goodMs = typeof value.goodMs === 'number' ? value.goodMs : 0;
  const endedAt = typeof value.endedAt === 'string' ? value.endedAt : typeof value.acquiredAt === 'string' ? value.acquiredAt : null;
  return { id, startedAt: typeof value.startedAt === 'string' ? value.startedAt : endedAt ?? '', endedAt,
    status: 'completed', settings: DEFAULT_TIMER, phase: 'focus', cycle: 1, remainingMs: 0,
    focusMs, validMs: focusMs, goodMs, elapsedMs: focusMs, generation: 0, calibrations: [], samples: [], events: [], segment: 0,
    acquiredCharacterId: typeof value.characterId === 'string' ? normalizeCharacterId(value.characterId) : typeof value.acquiredCharacterId === 'string' ? normalizeCharacterId(value.acquiredCharacterId) : null,
    rewardQualified: value.rewardQualified === true || typeof value.characterId === 'string', legacy: true,
    legacyGoodRatio: typeof value.goodRatio === 'number' ? value.goodRatio : undefined,
    lastTickMs: null, wasPaused: false, lastSampleFocusMs: -1000, tracking: null };
}
function interruptedEnd(session: Session): string | null {
  const start = Date.parse(session.startedAt);
  if (session.checkpointAt) {
    const checkpoint = Date.parse(session.checkpointAt);
    if (Number.isFinite(checkpoint) && (!Number.isFinite(start) || checkpoint >= start)) {
      return new Date(checkpoint).toISOString();
    }
  }
  // Earlier records only have elapsed time since start, including pauses and rest.
  if (!Number.isFinite(session.elapsedMs) || session.elapsedMs < 0) return null;
  const estimate = new Date(start + session.elapsedMs);
  return Number.isFinite(estimate.getTime()) ? estimate.toISOString() : null;
}

export class WorkRepository {
  constructor(private driver: WorkDriver, private migrateLegacy = true, private owner?: string) {}
  private visible(session: Session) { return !this.owner || !session.analysis || session.analysis.ownerId === this.owner; }
  private async visibleCollection(value: Collection) {
    const ids = value.cards.map(card => card.measurementId);
    const hidden = this.owner && ids.length
      ? new Set(await this.driver.hiddenCardMeasurements(ids, this.owner))
      : new Set<string>();
    const cards = hidden.size ? value.cards.filter(card => !hidden.has(card.measurementId)) : value.cards;
    return { ...value, cards, selectedId: cards.some(card => card.characterId === value.selectedId) ? value.selectedId : null };
  }
  private async storedCollection() {
    const value = await this.driver.collection();
    if (!value) throw new Error('コレクションを読み込めません');
    return value;
  }
  async initialize() {
    let collection = await this.driver.collection();
    if (!collection && !this.migrateLegacy) {
      await this.driver.compareAndSet(null, { ...EMPTY_COLLECTION, migrated: true });
      collection = await this.driver.collection();
    }
    if (!collection) {
      const rawCards = readLegacy('posture.characters.acquired.v1');
      const journal = readLegacy('posture.mobile.measurement-journal.v1');
      const reset = readLegacy('posture.mobile.collection-reset.v1');
      const erased = new Set(record(reset) && Array.isArray(reset.measurementIds) ? reset.measurementIds : []);
      const cards: Card[] = []; const seen = new Set<string>();
      const sessions = new Map<string, Session>();
      if (Array.isArray(journal)) for (const item of journal) {
        if (record(item) && typeof item.id === 'string') sessions.set(item.id, legacySession(item, item.id));
      }
      if (Array.isArray(rawCards)) for (const item of rawCards) {
        if (!record(item) || typeof item.characterId !== 'string' || typeof item.measurementId !== 'string' || typeof item.acquiredAt !== 'string') continue;
        const id = normalizeCharacterId(item.characterId);
        if (!sessions.has(item.measurementId)) sessions.set(item.measurementId, legacySession(item, item.measurementId));
        if (erased.has(item.measurementId) || seen.has(id)) continue;
        seen.add(id); cards.push({ characterId: id, measurementId: item.measurementId, acquiredAt: item.acquiredAt, generation: 0 });
      }
      for (const session of sessions.values()) await this.driver.checkpoint(session);
      const selected = normalizeCharacterId(localStorage.getItem('posture.characters.profile.v1') ?? '');
      const migrated = { ...EMPTY_COLLECTION, cards, selectedId: seen.has(selected) ? selected : null, migrated: true };
      await this.driver.compareAndSet(null, migrated);
      collection = await this.driver.collection();
    }
    if (!collection) throw new Error('保存先を準備できませんでした');
    return this.visibleCollection(collection);
  }
  async recover() {
    const interrupted = await this.driver.interrupted();
    for (const session of interrupted) {
      await this.driver.checkpoint({
        ...session, status: 'interrupted', endedAt: interruptedEnd(session),
        rewardQualified: false, lastTickMs: null,
      });
    }
    return interrupted.length;
  }
  async collection() { return this.visibleCollection(await this.storedCollection()); }
  async list() { if (!this.driver.list) throw new Error('測定一覧を読み込めません'); return (await this.driver.list()).filter(s=>this.visible(s)); }
  async setAnalysis(id: string, analysis: AnalysisTicket) {
    if (!this.driver.setAnalysis) throw new Error('送信状態を保存できません');
    const record=await this.session(id);if(!record || (this.owner && analysis.ownerId!==this.owner))throw new Error('他のアカウントの記録は変更できません。');
    return this.driver.setAnalysis(id, analysis);
  }
  async session(id: string) { const value=await this.driver.session(id);return value&&this.visible(value)?value:null; }
  checkpoint(session: Session) { return this.driver.checkpoint(structuredClone(session)); }
  prepareCheckpoint(session: Session, now = Date.now()) {
    // The queue owns this snapshot. The live session may change before the write begins.
    const snapshot = captureCheckpoint(session, now);
    return () => this.driver.checkpoint(snapshot);
  }
  private async commitView(stored: Collection, visible: Collection, next: Collection, session?: Session) {
    const view = this.owner && stored.cards.length
      ? { owner: this.owner, visibleIds: visible.cards.map(card => card.measurementId) }
      : undefined;
    if (stored.cards === visible.cards && stored.selectedId === visible.selectedId) {
      return this.driver.compareAndSet(stored.revision, next, session, view);
    }
    // In a mixed-owner legacy database, keep hidden cards in their original positions.
    const before = new Set(visible.cards.map(card => card.measurementId));
    const after = new Map(next.cards.map(card => [card.measurementId, card]));
    const cards = stored.cards.flatMap(card => {
      if (!before.has(card.measurementId)) return [card];
      const updated = after.get(card.measurementId);
      return updated ? [updated] : [];
    });
    cards.push(...next.cards.filter(card => !before.has(card.measurementId)));
    const selectedId = next.selectedId === visible.selectedId ? stored.selectedId : next.selectedId;
    return this.driver.compareAndSet(stored.revision, { ...next, cards, selectedId }, session, view);
  }
  private async update(change: (value: Collection) => Collection) {
    for (let attempt = 0; attempt < 8; attempt++) {
      const stored = await this.storedCollection();
      const current = await this.visibleCollection(stored);
      const next = change(current);
      next.revision = current.revision + 1;
      if (await this.commitView(stored, current, next)) return next;
    }
    throw new Error('別の画面で更新されています。もう一度お試しください。');
  }
  select(id: string) { return this.update(value => ({ ...value, selectedId: value.cards.some(card => card.characterId === id) ? id : value.selectedId })); }
  timer(timer: TimerSettings | null) { return this.update(value => ({ ...value, timer: timer && normalizeTimer(timer) })); }
  nextReward(id: string | null, catalogIds: string[], developerAuthenticated=false) {
    if(!developerAuthenticated)return Promise.reject(new Error('開発者ログインが必要です。'));
    return this.update(value => {
      if (id !== null && (!catalogIds.includes(id) || value.cards.some(card => card.characterId === id))) {
        throw new Error('未獲得のピンアナゴを選んでください。');
      }
      return { ...value, nextRewardId: id };
    });
  }
  reset() { return this.update(value => ({ ...value, generation: value.generation + 1, timelapseResetGeneration: value.generation + 1, cards: [], selectedId: null, nextRewardId: null })); }
  async finish(input: Session, catalogIds: string[], developerAccess: boolean | (() => Promise<boolean>) = false) {
    let authorized: boolean | undefined;
    if (!this.visible(input)) throw new Error('他のアカウントの記録は変更できません。');
    const snapshot = structuredClone(input);
    for (let attempt = 0; attempt < 8; attempt++) {
      const stored = await this.storedCollection();
      const current = await this.visibleCollection(stored);
      const existing = await this.driver.session(snapshot.id);
      if (existing && !this.visible(existing)) throw new Error('他のアカウントの記録は変更できません。');
      if (existing && ['completed', 'interrupted'].includes(existing.status) && !existing.legacy) return { session: existing, collection: current };
      // Only the reward depends on the collection revision. Reuse the captured samples on retry.
      const session = { ...snapshot };
      const next = structuredClone(current);
      next.revision += 1;
      if (session.rewardQualified && session.generation === current.generation) {
        if (current.nextRewardId && authorized === undefined) {
          authorized = typeof developerAccess === 'function' ? await developerAccess() : developerAccess;
        }
        const requested = authorized ? current.nextRewardId : null;
        const available = requested && catalogIds.includes(requested) && !current.cards.some(card => card.characterId === requested);
        session.acquiredCharacterId = available ? requested : chooseReward(current.cards, catalogIds);
        // Consume the choice in the same commit as the reward, never on a failed save.
        next.nextRewardId = null;
        if (session.acquiredCharacterId) next.cards.push({ characterId: session.acquiredCharacterId, measurementId: session.id, acquiredAt: session.endedAt!, generation: current.generation });
      }
      if (await this.commitView(stored, current, next, session)) return { session, collection: next };
    }
    throw new Error('結果の保存に失敗しました。再試行してください。');
  }
}
