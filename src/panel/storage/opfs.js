/* Per-job OPFS directories for large staging data; stale directories with the same prefix are removed first. */
import { state } from '../state.js';

/** Creates a unique OPFS job directory after removing stale directories that share `prefix`. */
async function createTemporaryStorage(prefix = `media-catcher-${state.panelTabId}-`) {
  if (!navigator.storage?.getDirectory) throw new Error('이 Chrome에서는 대용량 임시 디스크 저장소를 사용할 수 없습니다.');
  const root = await navigator.storage.getDirectory();
  for await (const [name] of root.entries()) {
    if (name.startsWith(prefix)) await root.removeEntry(name, { recursive: true }).catch(() => {});
  }
  const name = `${prefix}${Date.now()}-${crypto.randomUUID()}`;
  const directory = await root.getDirectoryHandle(name, { create: true });
  return { root, name, directory };
}

async function removeTemporaryStorage(storage) {
  if (!storage) return;
  await storage.root.removeEntry(storage.name, { recursive: true }).catch(() => {});
}

function storageWriteError(error) {
  if (error?.name === 'QuotaExceededError') return new Error('브라우저의 임시 디스크 저장 공간이 부족합니다.', { cause: error });
  return error;
}

export { createTemporaryStorage, removeTemporaryStorage, storageWriteError };
