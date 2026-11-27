/* Page-origin fetch relay: streams media the side panel requests with this page's cookies and cache. */
import { lifecycle, onStop } from "./runtime.js";

const pagePorts = new Set();

onStop(() => {
  for (const port of pagePorts) {
    try { port.disconnect(); } catch { /* Extension was reloaded. */ }
  }
  pagePorts.clear();
});

function onPageFetchPort(port) {
  if (port.name !== "MEDIA_PAGE_FETCH") return;
  if (lifecycle.stopped) { port.disconnect(); return; }
  pagePorts.add(port);
  let current = null;
  const abortCurrent = () => {
    if (!current) return;
    current.controller.abort();
    current.ack?.reject(new Error("Transfer canceled."));
    current = null;
  };
  port.onDisconnect.addListener(() => {
    abortCurrent();
    pagePorts.delete(port);
  });
  port.onMessage.addListener(message => {
    if (message?.type === "ACK" && current?.id === message.id) {
      current.ack?.resolve();
      current.ack = null;
      return;
    }
    if (message?.type === "CANCEL" && current?.id === message.id) {
      abortCurrent();
      return;
    }
    if (message?.type !== "FETCH" || !Number.isInteger(message.id) || current) return;
    let url;
    try {
      url = new URL(message.url);
      if (!/^https?:$/.test(url.protocol)) throw new Error("Not an HTTP(S) URL.");
    } catch {
      port.postMessage({ type: "ERROR", id: message.id });
      return;
    }
    const task = { id: message.id, controller: new AbortController(), ack: null };
    current = task;
    (async () => {
      const response = await fetch(url.href, {
        credentials: "include",
        cache: message.cache === "no-cache" ? "no-cache" : "force-cache",
        redirect: "follow",
        signal: task.controller.signal
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const reader = response.body.getReader();
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        for (let offset = 0; offset < value.length; offset += 32768) {
          const part = value.subarray(offset, offset + 32768);
          const data = btoa(String.fromCharCode(...part));
          await new Promise((resolve, reject) => {
            task.ack = { resolve, reject };
            port.postMessage({ type: "CHUNK", id: task.id, data });
          });
        }
      }
      port.postMessage({ type: "DONE", id: task.id });
    })().catch(error => {
      if (!task.controller.signal.aborted) {
        try { port.postMessage({ type: "ERROR", id: task.id, blockOrigin: error instanceof TypeError }); }
        catch { /* The page or extension was closed. */ }
      }
    }).finally(() => {
      if (current === task) current = null;
    });
  });
}

export { onPageFetchPort };
