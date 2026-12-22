/**
 * One list of everything a reload of the page would lose. Whatever starts a paid AI request, an upload
 * or a save runs it through trackWork(); text that is not saved yet is held by useUnsavedInput().
 */
const running = new Set<object>();
const held = new Set<object>();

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

export const hasUnsavedWork = (): boolean => running.size + held.size > 0;

/** Gives short saves up to two seconds to finish. */
export const settleWork = async (): Promise<void> => {
  // Idle twice in a row: a save that fails is held as an unsaved edit only after the next render.
  for (let wait = 0, idle = 0; wait < 20 && idle < 2 && !held.size; wait++) {
    idle = running.size ? 0 : idle + 1;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
};
