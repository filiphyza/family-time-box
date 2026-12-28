import type { Photo, PhotoSimilarityIndex } from '../types';
import { createSceneEmbedder, createSimilarityIndex, validSimilarityIndex } from '../services/sceneEmbedding';
import { usePhotoQueue, type PhotoQueueOptions } from './usePhotoQueue';

interface Options extends PhotoQueueOptions {
  onSaveIndex: (photo: Photo, index: PhotoSimilarityIndex | null) => Promise<void>;
}
const STEPS = [(photo: Photo) => !validSimilarityIndex(photo)];

/** Persistent fingerprints for every original; names and metadata are never assigned by this queue. */
export const useBackgroundPhotoSimilarity = ({ onSaveIndex, ...options }: Options) => usePhotoQueue({
  ...options, pauseKey: 'ancestry-lens-similarity-paused', steps: STEPS, createTool: createSceneEmbedder,
  failure: 'Could not index a photo for similarity.',
  work: async (photo, embedder, signal, isCurrent) => {
    const descriptor = await embedder.describe(photo, signal, photo.id === options.priorityPhotoId ? 5 : 0);
    if (isCurrent()) await onSaveIndex(photo, createSimilarityIndex(photo, descriptor));
  },
});
