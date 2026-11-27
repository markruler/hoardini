/* The 1 GB safety-limit checkbox, persisted under settings:sizeLimitEnabled. */
import { $, state } from '../state.js';
import { updateWorkLog } from './work-log.js';
import { t } from '../../shared/i18n/index.js';

const SIZE_LIMIT_KEY = 'settings:sizeLimitEnabled';

function updateSizeLimitUi() {
  $('sizeLimitEnabled').checked = state.sizeLimitEnabled;
  $('sizeLimitWarning').classList.toggle('visible', !state.sizeLimitEnabled);
}

async function loadSizeLimitSetting() {
  try {
    const saved = await chrome.storage.local.get(SIZE_LIMIT_KEY);
    state.sizeLimitEnabled = saved[SIZE_LIMIT_KEY] !== false;
  } catch { state.sizeLimitEnabled = true; }
  updateSizeLimitUi();
}

function changeSizeLimitSetting() {
  state.sizeLimitEnabled = $('sizeLimitEnabled').checked;
  updateSizeLimitUi();
  chrome.storage.local.set({ [SIZE_LIMIT_KEY]: state.sizeLimitEnabled }).catch(() => {});
  if (state.active) {
    updateWorkLog(t('panel.phase.safety'), state.sizeLimitEnabled
      ? t('panel.sizeLimit.logOn')
      : t('panel.sizeLimit.logOff'), 'size-limit');
  }
}

export { loadSizeLimitSetting, changeSizeLimitSetting };
