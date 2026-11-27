/* Per-site toggle for the short-form video controller. */
import { SETTINGS_KEY, siteOf } from "../reel/model.js";
import { t } from "../shared/i18n/index.js";
import { state, $ } from "./state.js";

let renderToggle = () => {};

/** Shows the per-site short-form controller toggle on supported pages. */
async function setupReelToggle() {
  const site = siteOf(state.currentTabUrl);
  const toggle = $("reelToggle");
  toggle.classList.toggle("visible", Boolean(site));
  if (!site) return;
  const key = SETTINGS_KEY;
  const render = enabled => {
    toggle.textContent = t(enabled ? "popup.reel.on" : "popup.reel.off");
    toggle.setAttribute("aria-pressed", String(enabled));
  };
  renderToggle = () => render(toggle.getAttribute("aria-pressed") === "true");
  const saved = (await chrome.storage.local.get(key))[key] || {};
  render(saved[site] !== false);
  toggle.addEventListener("click", async () => {
    const current = (await chrome.storage.local.get(key))[key] || {};
    const enabled = current[site] === false;
    await chrome.storage.local.set({ [key]: { ...current, [site]: enabled } });
    render(enabled);
  });
}

/** Re-renders the toggle label after a language change. */
function refreshReelToggle() {
  renderToggle();
}

export { setupReelToggle, refreshReelToggle };
