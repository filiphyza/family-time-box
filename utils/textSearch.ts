// One rule for every search box in the app: upper/lower case and diacritics never matter
// ("stefan" finds "Štefan"), and every typed word has to appear somewhere, in any order.

// Letters that Unicode does not split into a base letter and a mark.
const PLAIN: Record<string, string> = { đ: 'd', ð: 'd', ł: 'l', ø: 'o', ß: 'ss', æ: 'ae', œ: 'oe', ı: 'i', þ: 'th' };

export const foldText = (value: string): string => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  .replace(/[đðłøßæœıþ]/g, letter => PLAIN[letter]).replace(/\s+/g, ' ').trim();

/** A test for one search text; an empty search matches everything. */
export const searchMatcher = (query: string): ((...texts: (string | undefined | null)[]) => boolean) => {
  const words = foldText(query).split(' ').filter(Boolean);
  if (!words.length) return () => true;
  return (...texts) => {
    const haystack = foldText(texts.filter(Boolean).join(' '));
    return words.every(word => haystack.includes(word));
  };
};
