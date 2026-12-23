/**
 * API keys and provider choices for the AI services.
 *
 * In the cloud archive they are shared: stored with the archive (Firestore `archive/settings`,
 * readable only by the signed-in accounts on the allowlist) and loaded on every device. Without a
 * cloud archive they stay in this browser. The hosted site itself has no built-in key, because
 * anything in its files is public; a local build may have one from .env.local.
 */
export type AiKeyName = 'gemini' | 'claude' | 'fal';
export type CaptionProvider = 'gemini' | 'claude';
export type RestorationProvider = 'gemini' | 'flux';
export interface SharedAiSettings {
  keys: Partial<Record<AiKeyName, string>>;
  captionProvider?: CaptionProvider;
  restorationProvider?: RestorationProvider;
}
/** `browser` and `build` keys work on this device only. */
export type AiKeySource = 'shared' | 'browser' | 'build' | 'none';

const NAMES: AiKeyName[] = ['gemini', 'claude', 'fal'];
const BROWSER_KEYS: Record<AiKeyName, string> = {
  gemini: 'ancestry-lens-gemini-key', claude: 'ancestry-lens-claude-key', fal: 'ancestry-lens-fal-key',
};
const buildKey = (name: AiKeyName): string => (({
  gemini: import.meta.env.VITE_GEMINI_API_KEY, claude: import.meta.env.VITE_ANTHROPIC_API_KEY, fal: import.meta.env.VITE_FAL_KEY,
})[name] || '').trim();
const browserKey = (name: AiKeyName): string => {
  try { return (localStorage.getItem(BROWSER_KEYS[name]) || '').trim(); } catch { return ''; }
};
export const setBrowserAiKey = (name: AiKeyName, key: string): void => {
  const value = key.trim();
  if (value) localStorage.setItem(BROWSER_KEYS[name], value);
  else localStorage.removeItem(BROWSER_KEYS[name]);
};

let loaded: { value: SharedAiSettings; isOpen: () => boolean } | null = null;
/** What the archive's devices share; null while there is no signed-in cloud archive. */
export const getSharedAiSettings = (): SharedAiSettings | null => loaded?.isOpen() ? loaded.value : null;
/** `isOpen`: whether the archive they came from is still the open one. They count only that long. */
export const setSharedAiSettings = (value: SharedAiSettings, isOpen: () => boolean): void => { if (isOpen()) loaded = { value, isOpen }; };
const sharedKey = (name: AiKeyName) => getSharedAiSettings()?.keys[name];

/** Reads a stored settings record, ignoring anything unexpected. */
export const parseSharedAiSettings = (value: unknown): SharedAiSettings => {
  const stored = (value && typeof value === 'object' ? value : {}) as Record<string, any>;
  const keys: SharedAiSettings['keys'] = {};
  for (const name of NAMES) if (typeof stored.keys?.[name] === 'string' && stored.keys[name].trim()) keys[name] = stored.keys[name].trim();
  return {
    keys,
    ...(stored.captionProvider === 'claude' || stored.captionProvider === 'gemini' ? { captionProvider: stored.captionProvider } : {}),
    ...(stored.restorationProvider === 'flux' || stored.restorationProvider === 'gemini' ? { restorationProvider: stored.restorationProvider } : {}),
  };
};

export const aiKeySource = (name: AiKeyName): AiKeySource =>
  sharedKey(name) ? 'shared' : browserKey(name) ? 'browser' : buildKey(name) ? 'build' : 'none';
export const getAiKey = (name: AiKeyName): string => sharedKey(name) || browserKey(name) || buildKey(name);
/** What the Settings field shows: a key that was entered there, not one from the build. */
export const getEnteredAiKey = (name: AiKeyName): string => sharedKey(name) || browserKey(name);
