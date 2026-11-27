// Settings. Languages and display flags live in the URL hash, compatible
// with the original's links (e.g. #en,de,notitles,nowelcomes), so they can
// be shared. Sound preferences live in localStorage.

import { DEFAULT_LANG, languageByCode } from '../data/languages.js';
import { DEFAULT_MOOD, MOODS } from '../audio/moods.js';
import { defaultSignals } from '../data/signals.js';

const SOUND_KEY = 'l2w.sound.v1';

export function parseHash(hash) {
  return hash.replace(/^#/, '').split(',').map((s) => s.trim()).filter(Boolean);
}

export function readViewSettings(hash = window.location.hash) {
  const tokens = parseHash(hash);
  const langs = tokens.filter((t) => languageByCode(t));
  return {
    langs: new Set(langs.length ? langs : [DEFAULT_LANG]),
    titles: !tokens.includes('notitles'),
    welcomes: !tokens.includes('nowelcomes'),
  };
}

export function viewSettingsToHash({ langs, titles, welcomes }) {
  const tokens = [...langs];
  if (!titles) tokens.push('notitles');
  if (!welcomes) tokens.push('nowelcomes');
  return `#${tokens.join(',')}`;
}

export function writeViewSettings(view) {
  const hash = viewSettingsToHash(view);
  if (window.location.hash !== hash) {
    history.replaceState(null, '', hash);
  }
}

const SOUND_DEFAULTS = {
  mood: DEFAULT_MOOD, pad: true, volume: 0.8, muted: false, key: true,
};

export function readSoundSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(SOUND_KEY) || '{}');
    const merged = { ...SOUND_DEFAULTS, ...saved };
    merged.signals = { ...defaultSignals(), ...(saved.signals || {}) };
    if (!MOODS[merged.mood]) merged.mood = DEFAULT_MOOD;
    return merged;
  } catch {
    return { ...SOUND_DEFAULTS, signals: defaultSignals() };
  }
}

export function writeSoundSettings(sound) {
  try {
    localStorage.setItem(SOUND_KEY, JSON.stringify(sound));
  } catch {
    // Storage can be unavailable (private mode, embedded frames); ignore.
  }
}
