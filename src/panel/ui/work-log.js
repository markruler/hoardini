/* Bounded work log: one row per stable key, at most 50 rows, copyable as text. */
import { $ } from '../state.js';
import { currentLocale, t } from '../../shared/i18n/index.js';

function updateWorkLog(phase, detail, logKey = phase) {
  const log = $('workLog');
  let row = [...log.children].find(item => item.dataset.logKey === logKey);
  if (row) {
    row.querySelector('.work-log-detail').textContent = detail;
    row.querySelector('.work-log-time').textContent = new Date().toLocaleTimeString(currentLocale(), { hour12: false });
  } else {
    row = document.createElement('div');
    row.className = 'work-log-row';
    row.dataset.phase = phase;
    row.dataset.logKey = logKey;
    const time = document.createElement('span');
    time.className = 'work-log-time';
    time.textContent = new Date().toLocaleTimeString(currentLocale(), { hour12: false });
    const message = document.createElement('span');
    message.className = 'work-log-message';
    const name = document.createElement('strong');
    name.textContent = `${phase} · `;
    const description = document.createElement('span');
    description.className = 'work-log-detail';
    description.textContent = detail;
    message.append(name, description);
    row.append(time, message);
    log.append(row);
    while (log.children.length > 50) log.firstElementChild.remove();
  }
  log.scrollTop = log.scrollHeight;
}

function clearWorkLog() {
  $('workLog').replaceChildren();
}

async function copyWorkLog() {
  const lines = [...$('workLog').children].map(row => {
    const time = row.querySelector('.work-log-time')?.textContent || '';
    const phase = row.dataset.phase || '';
    const detail = row.querySelector('.work-log-detail')?.textContent || '';
    return `[${time}] ${phase}: ${detail}`;
  });
  if (!lines.length) return;
  const button = $('copyLog');
  try {
    await navigator.clipboard.writeText(lines.join('\n'));
    button.textContent = t('panel.copy.copied');
    setTimeout(() => { button.textContent = t('panel.workLog.copy'); }, 1200);
  } catch (error) {
    $('error').textContent = t('panel.workLog.copyFailed', { error: error.message || error });
  }
}

export { updateWorkLog, clearWorkLog, copyWorkLog };
