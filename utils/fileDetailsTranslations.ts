import type { Language } from '../types';
import { formatPartialDate } from './partialDates';

// Loaded with the section of the photo editor and with the change history, not with the first page.
const en = {
  unavailable: 'The file details cannot be loaded now.', about: 'about {size}, calculated from the scan', byClaude: 'added by Claude',
  otherBack: 'Text on the back (another scan)', notOnPhoto: 'Names in the file that are not on the photo', add: 'Add to photo',
  kept: 'Texts that were not saved', notSaved: 'The picture was changed meanwhile, so this text was not saved.', there: 'There now', use: 'Use here', replace: 'Replace', discard: 'Discard',
  fields: {
    fileName: 'File', path: 'Path on disk', originalScan: 'Earlier scan number', printSize: 'Print size', title: 'Title', comment: 'Comment', subject: 'Subject', keywords: 'Keywords', author: 'Author', taken: 'Taken', camera: 'Camera', gps: 'GPS position', back: 'Text on the back',
    'camera.make': 'Camera', 'camera.model': 'Camera model', 'gps.latitude': 'GPS latitude', 'gps.longitude': 'GPS longitude', byClaude: 'Title and comment added by Claude',
  },
};
const sk: typeof en = {
  unavailable: 'Údaje zo súboru sa teraz nedajú načítať.', about: 'asi {size}, vypočítané zo skenu', byClaude: 'doplnil Claude',
  otherBack: 'Text na rube (iný sken)', notOnPhoto: 'Mená v súbore, ktoré nie sú pri fotke', add: 'Pridať k fotke',
  kept: 'Neuložené texty', notSaved: 'Obrázok sa medzitým zmenil, preto sa tento text neuložil.', there: 'Teraz je tam', use: 'Použiť tu', replace: 'Nahradiť', discard: 'Zahodiť',
  fields: {
    fileName: 'Súbor', path: 'Cesta na disku', originalScan: 'Číslo pôvodného skenu', printSize: 'Formát fotky', title: 'Názov', comment: 'Komentár', subject: 'Predmet', keywords: 'Kľúčové slová', author: 'Autor', taken: 'Odfotené', camera: 'Fotoaparát', gps: 'Poloha GPS', back: 'Text na rube',
    'camera.make': 'Fotoaparát', 'camera.model': 'Model fotoaparátu', 'gps.latitude': 'Zemepisná šírka GPS', 'gps.longitude': 'Zemepisná dĺžka GPS', byClaude: 'Názov a komentár doplnil Claude',
  },
};
export const fileDetailsTranslations = { en, sk };

/** "1975-07-12T14:05:00" as people write it. */
export const formatTaken = (taken: string, language: Language): string => {
  const [date, time = ''] = taken.split('T');
  return [formatPartialDate(date, language), time.slice(0, 5)].filter(Boolean).join(', ');
};
