/* Per-key promise chains so storage read-modify-write sequences for one tab or window never interleave. */
const pending = new Map();

function enqueue(tabId, work) {
  const previous = pending.get(tabId) || Promise.resolve();
  const next = previous.catch(() => {}).then(work);
  pending.set(tabId, next);
  const cleanup = () => { if (pending.get(tabId) === next) pending.delete(tabId); };
  next.then(cleanup, cleanup);
  return next;
}

/** Resolves after the work already queued for `key` settles. */
function whenIdle(key) {
  return (pending.get(key) || Promise.resolve()).catch(() => {});
}

export { enqueue, whenIdle };
