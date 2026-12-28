import type { Language } from '../types';

// Loaded with the editor, not with the first page. What the gallery itself says is in utils/translations.ts.
const en = {
  needsRescanHelp: 'For a scan that is damaged or breaks off. The mark is shown in edit mode, and the photos can be filtered by it.',
};
const sk: typeof en = {
  needsRescanHelp: 'Pre sken, ktorý je poškodený alebo neúplný. Značka sa zobrazuje v režime úprav a fotky sa podľa nej dajú filtrovať.',
};
export const duplicateTranslations: Record<Language, typeof en> = { en, sk };
