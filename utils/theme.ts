// Rieky v2 theme choice: Light (Page), Dark (Plate) or System. Applied as data-theme on <html>;
// index.html reads the same key before first paint so there is no flash.
export type ThemeChoice = 'light' | 'dark' | 'system';
const THEME_KEY = 'ftb-theme';

export const getThemeChoice = (): ThemeChoice => {
  try {
    const value = localStorage.getItem(THEME_KEY);
    return value === 'light' || value === 'dark' ? value : 'system';
  } catch {
    return 'system';
  }
};

export const setThemeChoice = (choice: ThemeChoice) => {
  const root = document.documentElement;
  if (choice === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', choice);
  try {
    if (choice === 'system') localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, choice);
  } catch { /* storage blocked: the choice lasts for this visit */ }
};
