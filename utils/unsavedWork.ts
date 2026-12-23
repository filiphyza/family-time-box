/**
 * One list of everything a reload of the page would lose. Whatever starts a paid AI request, an upload
 * or a save runs it through trackWork(); text that is not saved yet is held by useUnsavedInput().
 */
const running = new Set<object>();
const held = new Set<object>();
const unsent = new Set<object>();

/** Counts `work` as unsaved until it has finished, also when nobody is looking at its result any more. */
export const trackWork = async <T>(work: () => Promise<T>): Promise<T> => {
  const entry = {};
  running.add(entry);
  try { return await work(); }
  finally { running.delete(entry); }
};

/** Something that stays unsaved until the user acts. Returns the function that ends it. */
export const holdInput = (): (() => void) => {
  const entry = {};
  held.add(entry);
  return () => { held.delete(entry); };
};

export const hasUnsavedWork = (): boolean => running.size + held.size + unsent.size > 0;

const askFirst = (event: Event) => event.preventDefault();
/**
 * An edit that is only on this page and can be saved only in the archive that is open, for the person who is signed
 * in. Closing the page asks as well. Returns the function that ends it.
 */
export const holdUnsent = (): (() => void) => {
  const entry = {};
  unsent.add(entry);
  window.addEventListener('beforeunload', askFirst); // only while needed; adding it twice changes nothing
  return () => { unsent.delete(entry); if (!unsent.size) window.removeEventListener('beforeunload', askFirst); };
};
export const hasUnsentWork = (): boolean => unsent.size > 0;

/** The user agreed to lose it, or it must not stay on the screen: does not ask. */
export const reloadPage = () => { window.removeEventListener('beforeunload', askFirst); window.location.reload(); };

/** Gives short saves up to two seconds to finish. */
export const settleWork = async (): Promise<void> => {
  // Idle twice in a row: a save that fails is held as an unsaved edit only after the next render.
  for (let wait = 0, idle = 0; wait < 20 && idle < 2 && !held.size; wait++) {
    idle = running.size + unsent.size ? 0 : idle + 1;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
};
