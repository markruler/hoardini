/* Loads and watches the stored language setting (settings:language) for one bundle. */
import { LANGUAGE_KEY, LANGUAGE_SETTINGS, resolveLanguage, setLanguage } from './index.js';

/** Returns the browser UI language, or an empty string where no API is available (tests, workers). */
function uiLanguage() {
  try {
    return globalThis.chrome?.i18n?.getUILanguage?.() || globalThis.navigator?.language || '';
  } catch {
    return '';
  }
}

/** Applies a stored setting to this bundle and returns the normalized setting. */
function applySetting(value) {
  const setting = LANGUAGE_SETTINGS.includes(value) ? value : 'auto';
  setLanguage(resolveLanguage(setting, uiLanguage()));
  return setting;
}

/** Reads the saved setting and applies it; storage failures keep `auto`. */
async function loadLanguage() {
  let value;
  try {
    value = (await chrome.storage.local.get(LANGUAGE_KEY))[LANGUAGE_KEY];
  } catch {
    value = undefined;
  }
  return applySetting(value);
}

/** Calls `onChange(setting)` after applying a language change made in any extension page. */
function watchLanguage(onChange) {
  globalThis.chrome?.storage?.onChanged?.addListener?.((changes, areaName) => {
    if (areaName !== 'local' || !changes[LANGUAGE_KEY]) return;
    onChange(applySetting(changes[LANGUAGE_KEY].newValue));
  });
}

/** Saves a setting chosen in a language picker. */
async function saveLanguage(setting) {
  await chrome.storage.local.set({ [LANGUAGE_KEY]: LANGUAGE_SETTINGS.includes(setting) ? setting : 'auto' });
}

export { loadLanguage, watchLanguage, saveLanguage };
