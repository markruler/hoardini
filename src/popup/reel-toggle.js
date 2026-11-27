/* Per-site toggle for the short-form video controller. */
import { SETTINGS_KEY, siteOf } from "../reel/model.js";
import { state, $ } from "./state.js";

/** Shows the per-site short-form controller toggle on supported pages. */
async function setupReelToggle() {
  const site = siteOf(state.currentTabUrl);
  const toggle = $("reelToggle");
  toggle.classList.toggle("visible", Boolean(site));
  if (!site) return;
  const key = SETTINGS_KEY;
  const render = enabled => {
    toggle.textContent = enabled ? "컨트롤러 켜짐" : "컨트롤러 꺼짐";
    toggle.setAttribute("aria-pressed", String(enabled));
  };
  const saved = (await chrome.storage.local.get(key))[key] || {};
  render(saved[site] !== false);
  toggle.addEventListener("click", async () => {
    const current = (await chrome.storage.local.get(key))[key] || {};
    const enabled = current[site] === false;
    await chrome.storage.local.set({ [key]: { ...current, [site]: enabled } });
    render(enabled);
  });
}

export { setupReelToggle };
