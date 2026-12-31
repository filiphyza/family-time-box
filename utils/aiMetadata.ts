import type { Photo } from '../types';

export const AI_FIELDS = ['dateOfPhoto', 'location', 'description'] as const;
/** Whether the value is only suggested. Also what the photo's own file says: both wait for a yes. */
export const isAiMetadata = (photo: Photo, field: typeof AI_FIELDS[number]) =>
  Boolean(photo.aiMetadata?.[field]?.value && photo.aiMetadata[field]?.value === photo[field]);
