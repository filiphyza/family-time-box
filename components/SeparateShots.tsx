import React, { useMemo, useState } from 'react';
import { Image as ImageIcon } from 'lucide-react';
import type { Language, Photo } from '../types';
import { separateShots } from '../utils/duplicatePairs';
import { duplicateTranslations } from '../utils/duplicateTranslations';

interface SeparateShotsProps { photo: Photo; photos: Photo[]; language: Language; /** Takes the decision back. */ onCompareAgain: (otherId: string) => Promise<void> }

/** The photos that look like this one, but that the family called different ones. */
export const SeparateShots: React.FC<SeparateShotsProps> = ({ photo, photos, language, onCompareAgain }) => {
  const d = duplicateTranslations[language];
  const [result, setResult] = useState<'saving' | 'done' | 'failed' | null>(null);
  const others = useMemo(() => { const separate = separateShots(photos); return photos.filter(other => other.id !== photo.id && separate(photo, other)); }, [photo, photos]);
  if (!others.length && !result) return null;
  const compareAgain = async (id: string) => {
    setResult('saving');
    try { await onCompareAgain(id); setResult('done'); }
    catch (error) { console.error('Could not take back that two photos are separate shots.', error); setResult('failed'); }
  };
  return <section aria-label={d.separate} className="space-y-2">
    <h4 className="text-sm font-medium text-ink">{d.separate}</h4>
    {others.length > 0 && <ul className="space-y-2">{others.map(other => {
      const name = other.description || other.fileName;
      return <li key={other.id} className="flex items-center gap-3 text-sm text-ink">
        {other.thumbnailUrl ? <img src={other.thumbnailUrl} alt="" className="h-12 w-12 shrink-0 rounded-print object-cover" />
          : <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-print bg-vellum text-ink-soft"><ImageIcon size={20} strokeWidth={1.5} aria-hidden="true" /></span>}
        <span className="line-clamp-2 min-w-0 flex-1 break-words">{name}</span>
        <button type="button" disabled={result === 'saving'} aria-label={`${d.compareAgain}: ${name}`} onClick={() => void compareAgain(other.id)}
          className="min-h-[40px] shrink-0 rounded border border-edge bg-paper px-3 font-semibold hover:border-ink-soft disabled:opacity-45 sm:min-h-[36px]">{d.compareAgain}</button>
      </li>;
    })}</ul>}
    {result === 'done' && <p role="status" className="text-xs text-ink-soft">{d.comparedAgain}</p>}
    {result === 'failed' && <p role="alert" className="text-xs text-oxblood">{d.saveFailed}</p>}
  </section>;
};
