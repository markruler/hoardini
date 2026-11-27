/*
 * UI translations: Korean or English messages with {placeholders}. Each bundle keeps its own language and registers only
 * the message files it shows, so content scripts injected into every frame do not carry every page's dictionary.
 */
const LANGUAGE_KEY = 'settings:language';
const LANGUAGES = ['ko', 'en'];
const LANGUAGE_SETTINGS = ['auto', ...LANGUAGES];
const LOCALES = { ko: 'ko-KR', en: 'en-US' };
const DICTIONARIES = { ko: {}, en: {} };

// Korean until a bundle loads the saved setting, so the existing Korean behaviour is the default.
let language = 'ko';

/** Adds message files ({ ko, en }) to this bundle; registering the same file twice is harmless. */
function registerMessages(...files) {
  for (const file of files) {
    for (const code of LANGUAGES) Object.assign(DICTIONARIES[code], file[code]);
  }
}

/** Resolves a stored setting (auto, ko, en) to a language; auto follows the browser UI language. */
function resolveLanguage(setting, uiLanguage = '') {
  if (LANGUAGES.includes(setting)) return setting;
  return /^ko\b/i.test(String(uiLanguage)) ? 'ko' : 'en';
}

/** Switches this bundle's language; unknown codes fall back to Korean. */
function setLanguage(code) {
  language = LANGUAGES.includes(code) ? code : 'ko';
}

/** Returns this bundle's current language code. */
function currentLanguage() {
  return language;
}

/** Returns the BCP 47 locale for dates and numbers in the current language. */
function currentLocale() {
  return LOCALES[language];
}

/** Returns the message for `key`, filling {name} placeholders; falls back to Korean, then to the key itself. */
function t(key, params = {}) {
  const value = DICTIONARIES[language][key] ?? DICTIONARIES.ko[key];
  if (value === undefined) return key;
  if (typeof value === 'function') return value(params);
  return value.replace(/\{(\w+)\}/g, (match, name) => (name in params ? String(params[name]) : match));
}

export {
  LANGUAGE_KEY, LANGUAGES, LANGUAGE_SETTINGS,
  registerMessages, resolveLanguage, setLanguage, currentLanguage, currentLocale, t,
};
