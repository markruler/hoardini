/* Reel controller entry: starts the overlay in the top frame of supported short-form video sites. */
import { startController } from "./controller.js";

if (typeof chrome !== "undefined" && chrome.runtime?.id && /^https?:$/.test(location.protocol) && !globalThis.__hoardiniReelStarted) {
  globalThis.__hoardiniReelStarted = true;
  startController();
}
