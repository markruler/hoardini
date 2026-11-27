/* Queue panel: the current job plus the waiting jobs' order, title, and format. */
import { $, state } from '../state.js';
import { t } from '../../shared/i18n/index.js';

function showQueueNotice(queueValue, currentJob = state.active ? state.job : null) {
  const queue = Array.isArray(queueValue) ? queueValue : [];
  const notice = $('queueNotice');
  const queued = queue.length;
  notice.textContent = queued ? t('panel.queue.notice', { count: queued }) : '';
  notice.classList.toggle('visible', queued > 0);
  $('queueCount').textContent = currentJob ? t('panel.queue.countActive', { queued }) : t('panel.queue.countIdle', { queued });
  const rows = [];
  if (currentJob) {
    const row = document.createElement('li');
    row.className = 'queue-item current';
    const order = document.createElement('span');
    order.className = 'queue-order';
    order.textContent = '▶';
    const title = document.createElement('span');
    title.className = 'queue-item-title';
    title.textContent = currentJob.title || t('panel.jobs.untitled');
    title.title = title.textContent;
    const state = document.createElement('span');
    state.className = 'queue-item-state';
    state.textContent = t('panel.queue.running');
    row.append(order, title, state);
    rows.push(row);
  }
  rows.push(...queue.map((queuedJob, index) => {
    const row = document.createElement('li');
    row.className = 'queue-item waiting';
    const order = document.createElement('span');
    order.className = 'queue-order';
    order.textContent = String(index + 1);
    const title = document.createElement('span');
    title.className = 'queue-item-title';
    title.textContent = queuedJob.title || t('panel.jobs.untitled');
    title.title = title.textContent;
    const format = document.createElement('span');
    format.className = 'queue-item-format';
    format.textContent = queuedJob.format || '';
    row.append(order, title, format);
    return row;
  }));
  $('queueList').replaceChildren(...rows);
  document.querySelector('.queue-panel').classList.toggle('has-items', rows.length > 0);
}

async function refreshQueueNotice() {
  if (state.panelWindowId == null) return;
  const key = `job:window:${state.panelWindowId}`;
  const saved = (await chrome.storage.session.get(key))[key];
  const queue = Array.isArray(saved) ? saved : saved ? [saved] : [];
  showQueueNotice(queue);
}

export { showQueueNotice, refreshQueueNotice };
