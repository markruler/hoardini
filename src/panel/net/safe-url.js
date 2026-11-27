/* Accepts only HTTP(S) URLs before any request or header rule uses them. */
import { t } from '../../shared/i18n/index.js';
function safeUrl(value, base) {
  const url = new URL(value, base);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error(t('panel.errors.httpOnly'));
  return url.href;
}

export { safeUrl };
