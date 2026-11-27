/* Reel controller entry: starts the overlay in the top frame of supported short-form video sites. */
import "./i18n.js";
import { loadLanguage, watchLanguage } from "../shared/i18n/settings.js";
import { startController } from "./controller.js";

if (typeof chrome !== "undefined" && chrome.runtime?.id && /^https?:$/.test(location.protocol) && !globalThis.__hoardiniReelStarted) {
  globalThis.__hoardiniReelStarted = true;
  // Load the saved language first so the overlay is built in it; loadLanguage never rejects.
  loadLanguage().finally(() => {
    const controller = startController();
    watchLanguage(() => controller.refreshLanguage());
  });
}
