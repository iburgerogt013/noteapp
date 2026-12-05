// Voorkeuren van dit apparaat (weergave, toegankelijkheid, verbinding).
// Deze worden bewust NIET gesynchroniseerd: elk apparaat en elke gebruiker heeft eigen behoeften.

const KEY = 'notitiekluis-settings';

export const DEFAULTS = {
  theme: 'system', // system | light | dark | contrast
  fontScale: 100, // procent
  spacing: 'normal', // normal | wide
  readable: false, // extra leesbaar lettertype en spatiëring
  motion: 'system', // system | reduce
  bigTargets: false,
  stun: true,
  relayOn: false,
  relayUrl: '',
  onboarded: false,
  readerMode: false,
};

export function loadSettings() {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || '{}') };
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveSettings(patch) {
  const s = { ...loadSettings(), ...patch };
  localStorage.setItem(KEY, JSON.stringify(s));
  applySettings(s);
  return s;
}

export function applySettings(s = loadSettings()) {
  const root = document.documentElement;
  if (s.theme === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', s.theme);
  root.style.setProperty('--scale', String((Number(s.fontScale) || 100) / 100));
  root.toggleAttribute('data-wide', s.spacing === 'wide');
  root.toggleAttribute('data-readable', !!s.readable);
  root.toggleAttribute('data-reduce-motion', s.motion === 'reduce');
  root.toggleAttribute('data-big', !!s.bigTargets);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    const dark = s.theme === 'dark' || s.theme === 'contrast'
      || (s.theme === 'system' && window.matchMedia?.('(prefers-color-scheme: dark)').matches);
    meta.content = s.theme === 'contrast' ? '#000000' : dark ? '#16191c' : '#1f6f5c';
  }
}
