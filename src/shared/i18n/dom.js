/* Page helpers: translate data-i18n attributes and drive the shared language picker. */
import { LANGUAGE_SETTINGS, currentLanguage, registerMessages, t } from './index.js';
import commonMessages from './messages/common.js';
import { saveLanguage } from './settings.js';

registerMessages(commonMessages);

const ATTRIBUTES = [
  ['data-i18n', null],
  ['data-i18n-title', 'title'],
  ['data-i18n-aria-label', 'aria-label'],
  ['data-i18n-placeholder', 'placeholder'],
];

/** Fills every data-i18n* element below `root` and sets <html lang>. Elements must hold text only. */
function applyTranslations(root = document) {
  for (const [dataName, attribute] of ATTRIBUTES) {
    for (const element of root.querySelectorAll(`[${dataName}]`)) {
      const text = t(element.getAttribute(dataName));
      if (attribute) element.setAttribute(attribute, text);
      else element.textContent = text;
    }
  }
  document.documentElement.lang = currentLanguage();
}

/** Fills a <select> with auto / 한국어 / English, selects `setting`, and saves the user's choice. */
function bindLanguagePicker(select, setting) {
  const render = current => {
    const options = LANGUAGE_SETTINGS.map(value => {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = t(`common.language.${value}`);
      return option;
    });
    select.replaceChildren(...options);
    select.value = current;
    select.title = t('common.language.title');
    select.setAttribute('aria-label', t('common.language.title'));
  };
  render(setting);
  select.addEventListener('change', () => { saveLanguage(select.value).catch(() => {}); });
  return { render };
}

export { applyTranslations, bindLanguagePicker };
