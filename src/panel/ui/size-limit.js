/* The 1 GB safety-limit checkbox, persisted under settings:sizeLimitEnabled. */
import { $, state } from '../state.js';
import { updateWorkLog } from './work-log.js';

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
    updateWorkLog('안전 설정', state.sizeLimitEnabled
      ? '1GB 다운로드 안전 제한을 사용합니다.'
      : '1GB 다운로드 안전 제한을 해제했습니다. 충분한 임시 디스크 공간이 필요합니다.', 'size-limit');
  }
}

export { loadSizeLimitSetting, changeSizeLimitSetting };
