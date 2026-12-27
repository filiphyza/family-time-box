import { holdUnsent } from './unsavedWork';

/**
 * Text is saved when its field is left, not letter by letter: every save is an entry in the change history. A crash
 * must not cost a long text, so it is also saved every minute, and when the page is hidden.
 */
const LONGEST_MS = 60_000;
const FIELDS = 'input, textarea, select';
/** Marks fields that are one value, such as the year, month and day of a date. */
const TOGETHER = '[data-saved-together]';

const waiting = new Map<string, { save: () => void; release: () => void }>();
let timer: number | undefined;

/** Saves everything typed so far. Whatever takes a field off the page, or changes the same record, calls it first. */
export const saveTyped = () => {
  window.clearTimeout(timer);
  timer = undefined;
  const due = [...waiting.values()];
  waiting.clear();
  for (const { save, release } of due) { save(); release(); }
};

export const isTyping = (key: string): boolean => waiting.has(key);

/** Calls `save` once, when the field that has the focus is left. `key`: the record; a later call replaces an earlier one. */
export const saveWhenLeft = (key: string, save: () => void) => {
  if (!document.activeElement?.matches(FIELDS)) { save(); return; }
  waiting.set(key, { save, release: waiting.get(key)?.release ?? holdUnsent() });
  timer ??= window.setTimeout(saveTyped, LONGEST_MS);
};

if (typeof document !== 'undefined') {
  document.addEventListener('focusout', event => {
    const together = (event.target as Element).closest?.(TOGETHER);
    if (!together || !together.contains(event.relatedTarget as Node | null)) saveTyped();
  });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveTyped(); });
  window.addEventListener('pagehide', saveTyped);
}
