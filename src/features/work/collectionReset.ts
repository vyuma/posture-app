import type { TimelapseStore } from '../timelapse/storage';
import type { Collection } from './model';
import type { WorkRepository } from './repository';

type OpenMedia = () => Promise<Pick<TimelapseStore, 'clearBefore'>>;

export async function cleanResetTimelapses(collection: Collection, openMedia: OpenMedia) {
  if (collection.timelapseResetGeneration !== undefined) {
    const media = await openMedia();
    await media.clearBefore(collection.timelapseResetGeneration);
  }
}

export async function resetCollectionAndTimelapses(
  repository: WorkRepository, openMedia: OpenMedia, onCommitted: (collection: Collection) => void,
) {
  const collection = await repository.reset();
  onCommitted(collection);
  await cleanResetTimelapses(collection, openMedia);
}
