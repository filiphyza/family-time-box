import type { Language } from '../types';

// Apart from documentTranslations.ts, which everybody loads at the start.
const en = {
  title: (number: number) => `Move page ${number} to another document`, submit: 'Move page', moving: 'Moving the page…',
  help: 'It goes to the end of the document you choose, with its restored version.',
  done: (name: string) => `The page is now the last page of “${name}”.`,
  /** `name`: the document the page was to go to. */
  moveErrors: {
    unchanged: () => 'The page could not be moved. Nothing was changed; try again.',
    twice: () => 'The page could not be moved completely: it is in both documents now. Try again: it will not be there twice.',
    unknown: () => 'The archive does not answer. The page may be in the other document only. Do not remove it anywhere before you have tried again or reloaded the app.',
    gone: () => 'This page is no longer in this document: somebody removed or moved it.',
    target: (name: string) => `“${name}” is no longer in the archive. The page stays here; choose another document.`,
    last: () => 'A document needs at least one page, and this is the only one left. Nothing was removed.',
    only: () => '', // when removing only
    differs: (name: string) => `The page is already in “${name}”, but its pictures there are different. Nothing was removed here. Compare the two and remove the one you do not want.`,
    unsaved: () => 'Some changes of these documents are not saved yet. Wait until they are, then try again.',
  },
  only: 'Nothing was removed: a page that was shown in two documents is in one document only. The documents are shown as they are stored now. If you still want to remove it, do it again.',
  unchecked: 'It could not be checked whether the page is still in the other document, too. Do not remove it anywhere before the archive answers. Try again, or reload the app.',
  maybeDeleted: 'The archive does not answer. The document may already be deleted. Check the connection and try again.',
};

const sk: typeof en = {
  title: number => `Presunúť stranu ${number} do iného dokumentu`, submit: 'Presunúť stranu', moving: 'Strana sa presúva…',
  help: 'Pôjde na koniec vybraného dokumentu aj s obnovenou verziou.',
  done: name => `Strana je teraz posledná v dokumente „${name}“.`,
  moveErrors: {
    unchanged: () => 'Stranu sa nepodarilo presunúť. Nič sa nezmenilo; skúste to znova.',
    twice: () => 'Stranu sa nepodarilo presunúť celkom: teraz je v oboch dokumentoch. Skúste to znova: dvakrát tam nebude.',
    unknown: () => 'Archív neodpovedá. Strana môže byť už iba v druhom dokumente. Nikde ju neodstraňujte, kým to neskúsite znova alebo znova nenačítate aplikáciu.',
    gone: () => 'Táto strana už v tomto dokumente nie je: niekto ju odstránil alebo presunul.',
    target: name => `Dokument „${name}“ už v archíve nie je. Strana zostáva tu; vyberte iný dokument.`,
    last: () => 'Dokument musí mať aspoň jednu stranu a táto je už jediná. Nič sa neodstránilo.',
    only: () => '',
    differs: name => `Strana už je v dokumente „${name}“, ale jej obrázky sú tam iné. Tu sa nič neodstránilo. Porovnajte ich a odstráňte tú, ktorú nechcete.`,
    unsaved: () => 'Niektoré zmeny týchto dokumentov ešte nie sú uložené. Počkajte, kým sa uložia, a skúste to znova.',
  },
  only: 'Nič sa neodstránilo: strana, ktorá sa zobrazovala v dvoch dokumentoch, je už iba v jednom. Dokumenty sa teraz zobrazujú tak, ako sú uložené. Ak ju aj tak chcete odstrániť, urobte to znova.',
  unchecked: 'Nepodarilo sa overiť, či je strana ešte aj v druhom dokumente. Kým archív neodpovie, nikde ju neodstraňujte. Skúste to znova alebo znova načítajte aplikáciu.',
  maybeDeleted: 'Archív neodpovedá. Dokument už môže byť odstránený. Skontrolujte pripojenie a skúste to znova.',
};

export const movePageTranslations: Record<Language, typeof en> = { en, sk };
