import type { Language } from '../types';

// Loaded with the editor, not with the first page.
const photosEn = (count: number) => `${count} ${count === 1 ? 'photo' : 'photos'}`;
const photosSk = (count: number) => `${count} ${count === 1 ? 'fotka' : count < 5 ? 'fotky' : 'fotiek'}`;
const en = {
  series: 'Series', photos: photosEn,
  join: 'Add to series', another: 'Another series', declineJoin: "Doesn't belong",
  placeFrom: 'Place from the series', dateFrom: 'Date from the series',
  known: (known: number, total: number) => `on ${known} of ${photosEn(total)} of the series`,
  take: (count: number) => `Use for ${photosEn(count)}`, declineValue: 'Not for these',
  together: 'These photos may be one series', make: 'Make a series', declineTogether: 'Not a series',
  thisPhoto: 'this photo', enlarge: 'Enlarge', include: 'Include', noDate: 'no date', saving: 'Saving…',
  failed: (count: number) => `Not saved: ${photosEn(count)}. Check the connection to the archive and try again.`,
  elsewhere: (count: number) => `Somebody else changed ${photosEn(count)} meanwhile, so nothing was changed there.`,
  joined: (name: string) => `Added to “${name}”.`, added: (name: string, count: number) => `Added to “${name}”: ${photosEn(count)}.`, notJoined: (name: string) => `Not in “${name}”.`,
  taken: (value: string, count: number) => `${value}: saved for ${photosEn(count)}.`, notTaken: (value: string) => `${value}: not used.`, notTogether: 'Not a series.',
};
const sk: typeof en = {
  series: 'Séria', photos: photosSk,
  join: 'Pridať do série', another: 'Iná séria', declineJoin: 'Nepatrí sem',
  placeFrom: 'Miesto zo série', dateFrom: 'Dátum zo série',
  known: (known, total) => `v sérii ho má ${known} z ${total} ${total < 2 ? 'fotky' : 'fotiek'}`,
  take: count => `Použiť (${photosSk(count)})`, declineValue: 'Nie pre tieto',
  together: 'Tieto fotky môžu byť jedna séria', make: 'Vytvoriť sériu', declineTogether: 'Nie je to séria',
  thisPhoto: 'táto fotka', enlarge: 'Zväčšiť', include: 'Zahrnúť', noDate: 'bez dátumu', saving: 'Ukladá sa…',
  failed: count => `Neuložené: ${photosSk(count)}. Skontrolujte prístup k archívu a skúste to znova.`,
  elsewhere: count => `Niekto iný medzitým upravil údaje (${photosSk(count)}), preto sa tam nič nezmenilo.`,
  joined: name => `Pridané do série „${name}“.`, added: (name, count) => `Pridané do série „${name}“: ${photosSk(count)}.`, notJoined: name => `Nepatrí do série „${name}“.`,
  taken: (value, count) => `${value}: uložené (${photosSk(count)}).`, notTaken: value => `${value}: nepoužité.`, notTogether: 'Nie je to séria.',
};
export const seriesSuggestionTranslations: Record<Language, typeof en> = { en, sk };
