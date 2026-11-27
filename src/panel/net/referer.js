/* Temporary session DNR rules that restore the page Referer on extension-origin requests. */
import { safeUrl } from './safe-url.js';

/** Installs (or replaces) a session rule that restores the page Referer on extension-origin fetches to `domains`. */
async function setRefererRule(ruleId, referrer, domains) {
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [ruleId],
    addRules: [{
      id: ruleId,
      priority: 1,
      action: { type: 'modifyHeaders', requestHeaders: [{ header: 'Referer', operation: 'set', value: safeUrl(referrer) }] },
      condition: { requestDomains: [...domains], initiatorDomains: [chrome.runtime.id], resourceTypes: ['xmlhttprequest'] }
    }]
  });
}

async function clearRefererRule(ruleId) {
  await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [ruleId] });
}

export { setRefererRule, clearRefererRule };
