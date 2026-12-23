import { openTimelapseStore } from './platform';

const fileLock = (space: string) => `piiin-timelapse-files:${space}`;
const noLock = () => {};

// Recovery treats unfinished recordings and temporary exports as abandoned.
// Shared leases let playback, downloads and finalization overlap safely.
export function acquireMediaUse(space: string): Promise<() => void> {
  if (!navigator.locks) return Promise.resolve(noLock);
  return new Promise(resolve => {
    void navigator.locks.request(fileLock(space), { mode: 'shared' }, () =>
      new Promise<void>(release => resolve(release)),
    ).catch(() => resolve(noLock));
  });
}

export async function recoverTimelapses(space: string) {
  const recover = async () => (await openTimelapseStore(space)).recover();
  if (!navigator.locks) return recover();
  await navigator.locks.request(fileLock(space), { ifAvailable: true }, lock => {
    if (lock) return recover();
  });
}
