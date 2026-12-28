import type { Language } from '../types';

// Loaded with the editor and the Jobs window, not with the first page. What the gallery itself says is in utils/translations.ts.
const en = {
  needsRescanHelp: 'For a scan that is damaged or breaks off. The mark is shown in edit mode, and the photos can be filtered by it.',
  jobTitle: 'Duplicate photos',
  jobReading: 'Reading the photos…',
  jobComparing: 'Looking for photos that are here twice…',
  jobPaused: 'Paused',
  jobQueued: 'Starts when the other jobs are done',
  jobReady: 'All photos are checked',
  jobIncomplete: 'Some photos are not checked',
  jobFailed: 'Some photos could not be read. Check that the archive is available and try again.',
  jobProgress: 'Progress of the search for duplicate photos',
  jobHelp: 'Looks for scans of the same print. It changes nothing by itself. After a break it goes on where it stopped.',
  jobPause: 'Pause',
  jobResume: 'Resume',
};
const sk: typeof en = {
  needsRescanHelp: 'Pre sken, ktorý je poškodený alebo neúplný. Značka sa zobrazuje v režime úprav a fotky sa podľa nej dajú filtrovať.',
  jobTitle: 'Duplicitné fotografie',
  jobReading: 'Načítavajú sa fotografie…',
  jobComparing: 'Hľadajú sa fotografie, ktoré sú tu dvakrát…',
  jobPaused: 'Pozastavené',
  jobQueued: 'Začne sa po dokončení ostatných úloh',
  jobReady: 'Všetky fotografie sú skontrolované',
  jobIncomplete: 'Niektoré fotografie nie sú skontrolované',
  jobFailed: 'Niektoré fotografie sa nepodarilo načítať. Skontrolujte, či je archív dostupný, a skúste to znova.',
  jobProgress: 'Priebeh hľadania duplicitných fotografií',
  jobHelp: 'Hľadá skeny tej istej fotografie. Sama nič nemení. Po prerušení pokračuje tam, kde skončila.',
  jobPause: 'Pozastaviť',
  jobResume: 'Pokračovať',
};
export const duplicateTranslations: Record<Language, typeof en> = { en, sk };
