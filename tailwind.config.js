// Rieky tokens are CSS variables (see index.html); the app's existing Tailwind colour names
// are remapped onto them so every view follows the system: slate = page/ink scale, sepia = oxblood
// accent, violet = machine suggestions (river-ink), emerald = poplar, red/amber = oxblood.
const c = (name) => `rgb(var(--rk-${name}) / <alpha-value>)`;
const scale = (map) => Object.fromEntries(Object.entries(map).map(([k, v]) => [k, c(v)]));
const all = (token, deep) => scale({ 50: token, 100: token, 200: token, 300: token, 400: token, 500: token, 600: token, 700: token, 800: deep || token, 900: deep || token, 950: deep || token });


/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './*.{ts,tsx}', './{components,hooks,utils,services}/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        white: c('ink'),
        black: c('plate'),
        slate: scale({ 50: 'ink', 100: 'ink', 200: 'ink', 300: 'ink-mid', 400: 'ink-soft', 500: 'sepia', 600: 'brace', 700: 'hairline', 750: 'vellum-2', 800: 'vellum', 900: 'paper', 950: 'paper' }),
        sepia: scale({ 50: 'paper', 100: 'oxblood', 200: 'oxblood', 300: 'oxblood', 400: 'oxblood', 500: 'oxblood-deep', 600: 'oxblood', 700: 'oxblood', 800: 'vellum', 900: 'vellum-2', 950: 'vellum' }),
        violet: all('river-ink', 'river-tint'),
        cyan: all('river-ink', 'river-tint'),
        blue: all('oxblood', 'vellum'),
        red: all('oxblood', 'vellum'),
        amber: all('oxblood', 'vellum'),
        emerald: all('poplar', 'vellum'),
        paper: c('paper'),
        vellum: c('vellum'),
        hairline: c('hairline'),
        edge: c('edge'),
        'vellum-deep': c('vellum-2'),
        brace: c('brace'),
        ink: c('ink'),
        'ink-soft': c('ink-soft'),
        oxblood: c('oxblood'),
        'on-oxblood': c('on-oxblood'),
        ground: c('ground'),
        action: c('action'),
        'action-hover': c('action-hover'),
        'on-action': c('on-action'),
        sky: c('sky'),
        ochre: c('ochre'),
        river: c('river'),
        'river-ink': c('river-ink'),
        poplar: c('poplar'),
        plate: c('plate'),
        'on-plate': c('on-plate'),
      },
      fontFamily: {
        sans: ['"Source Sans 3"', '"Segoe UI"', 'system-ui', 'sans-serif'],
        ui: ['"Source Sans 3"', '"Segoe UI"', 'system-ui', 'sans-serif'],
        serif: ['"Crimson Text"', '"Cardo"', 'Georgia', 'serif'],
        display: ['"Crimson Text"', '"Cardo"', 'Georgia', 'serif'],
        text: ['"Cardo"', '"Crimson Text"', 'Georgia', 'serif'],
      },
      // Square, flat, still: controls 3px, prints 2px, panels square.
      borderRadius: { none: '0', sm: '2px', DEFAULT: '3px', md: '3px', lg: '3px', xl: '0', '2xl': '0', '3xl': '0', print: '2px', control: '3px' },
      // Prints cast shadow-print; floating layers (dialogs, menus, toasts) cast shadow-float.
      boxShadow: { sm: 'none', DEFAULT: 'none', md: 'none', lg: 'none', xl: 'none', '2xl': 'none', inner: 'none', print: 'var(--shadow-print)', float: 'var(--shadow-float)' },
      transitionTimingFunction: { DEFAULT: 'cubic-bezier(0.2, 0, 0, 1)' },
      ringColor: { DEFAULT: c('oxblood') },
    },
  },
};
