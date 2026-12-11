import type { Photo } from '../types';

const capitalised = (text: string) => Number(text[0] !== text[0].toLocaleLowerCase());

export const locationKey = (location: string) => location.trim().replace(/\s+/g, ' ').toLocaleLowerCase();

/** Every place used in the archive, once each (most-used spelling wins), alphabetically. */
export function collectArchiveLocations(photos: Pick<Photo, 'location'>[]): string[] {
  const spellings = new Map<string, Map<string, number>>();
  for (const photo of photos) {
    const location = photo.location?.trim().replace(/\s+/g, ' ');
    if (!location) continue;
    const key = locationKey(location);
    const counts = spellings.get(key) ?? new Map<string, number>();
    counts.set(location, (counts.get(location) ?? 0) + 1);
    spellings.set(key, counts);
  }
  return [...spellings.values()]
    // Most-used spelling; on a tie prefer a capitalised one (a proper name), then alphabetical.
    .map(counts => [...counts.entries()].sort((a, b) => b[1] - a[1] || capitalised(b[0]) - capitalised(a[0]) || a[0].localeCompare(b[0]))[0][0])
    .sort((a, b) => a.localeCompare(b));
}
