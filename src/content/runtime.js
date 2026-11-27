/* Content-script lifecycle: stops every feature once the extension context is invalidated by a reload. */
const stopHandlers = [];
const lifecycle = { stopped: false };
const listeners = new AbortController();

/** Registers cleanup that runs once when the content script stops. */
function onStop(handler) {
  stopHandlers.push(handler);
}

function stop() {
  if (lifecycle.stopped) return;
  lifecycle.stopped = true;
  listeners.abort();
  for (const handler of stopHandlers) handler();
}

function sendMessage(message) {
  if (lifecycle.stopped) return;
  try {
    return chrome.runtime.sendMessage(message).catch(error => {
      if (String(error).includes("Extension context invalidated")) stop();
    });
  } catch (error) {
    if (String(error).includes("Extension context invalidated")) stop();
  }
}

function absoluteUrl(value) {
  try { return new URL(value, location.href).href; }
  catch { return ""; }
}

export { lifecycle, listeners, onStop, stop, sendMessage, absoluteUrl };
