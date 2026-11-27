const TYPES = {
  LOAD: 'LOAD', EXEC: 'EXEC', EXEC_OPFS: 'EXEC_OPFS', CREATE_DIR: 'CREATE_DIR', MOUNT: 'MOUNT', UNMOUNT: 'UNMOUNT',
  FILE_SIZE: 'FILE_SIZE', READ_FILE_CHUNK: 'READ_FILE_CHUNK', DELETE_FILE: 'DELETE_FILE',
  OUTPUT_PROGRESS: 'OUTPUT_PROGRESS', LOG: 'LOG', PROGRESS: 'PROGRESS', ERROR: 'ERROR'
};

let nextMessageId = 0;

export class StreamingFFmpeg {
  constructor() {
    this.worker = null;
    this.pending = new Map();
    this.logCallbacks = [];
    this.progressCallbacks = [];
  }

  on(event, callback) {
    if (event === 'log') this.logCallbacks.push(callback);
    if (event === 'progress') this.progressCallbacks.push(callback);
  }

  send(type, data, signal, onChunk = null) {
    if (!this.worker) return Promise.reject(new Error('FFmpeg worker is not loaded.'));
    return new Promise((resolve, reject) => {
      const id = ++nextMessageId;
      const abort = () => {
        this.pending.delete(id);
        reject(new DOMException(`Message ${id} was aborted`, 'AbortError'));
      };
      this.pending.set(id, { resolve, reject, signal, abort, onChunk });
      signal?.addEventListener('abort', abort, { once: true });
      this.worker.postMessage({ id, type, data });
    });
  }

  load({ classWorkerURL, ...config } = {}, { signal } = {}) {
    if (!this.worker) {
      if (!classWorkerURL) throw new Error('FFmpeg worker URL is required.');
      this.worker = new Worker(new URL(classWorkerURL, import.meta.url), { type: 'module' });
      this.worker.onmessage = ({ data: { id, type, data } }) => {
        if (type === TYPES.LOG) { this.logCallbacks.forEach(callback => callback(data)); return; }
        if (type === TYPES.PROGRESS) { this.progressCallbacks.forEach(callback => callback(data)); return; }
        const pending = this.pending.get(id);
        if (!pending) return;
        if (type === TYPES.OUTPUT_PROGRESS) {
          try { pending.onChunk?.(data); }
          catch (error) {
            this.pending.delete(id);
            pending.signal?.removeEventListener('abort', pending.abort);
            pending.reject(error);
          }
          return;
        }
        this.pending.delete(id);
        pending.signal?.removeEventListener('abort', pending.abort);
        if (type === TYPES.ERROR) pending.reject(new Error(data));
        else pending.resolve(data);
      };
      this.worker.onerror = event => {
        const error = new Error(event.message || 'FFmpeg worker crashed.');
        for (const pending of this.pending.values()) pending.reject(error);
        this.pending.clear();
      };
    }
    return this.send(TYPES.LOAD, config, signal);
  }

  exec(args, timeout = -1, { signal } = {}) { return this.send(TYPES.EXEC, { args, timeout }, signal); }
  execToOpfs(args, directory, name, timeout = -1, { signal, onProgress } = {}) {
    return this.send(TYPES.EXEC_OPFS, { args, directory, name, timeout }, signal, onProgress);
  }
  createDir(path, { signal } = {}) { return this.send(TYPES.CREATE_DIR, { path }, signal); }
  mount(fsType, options, mountPoint, { signal } = {}) { return this.send(TYPES.MOUNT, { fsType, options, mountPoint }, signal); }
  unmount(mountPoint, { signal } = {}) { return this.send(TYPES.UNMOUNT, { mountPoint }, signal); }
  getFileSize(path, { signal } = {}) { return this.send(TYPES.FILE_SIZE, { path }, signal); }
  readFileChunk(path, offset, length, { signal } = {}) {
    return this.send(TYPES.READ_FILE_CHUNK, { path, offset, length }, signal);
  }
  deleteFile(path, { signal } = {}) { return this.send(TYPES.DELETE_FILE, { path }, signal); }

  terminate() {
    const error = new Error('FFmpeg worker was terminated.');
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
    this.worker?.terminate();
    this.worker = null;
  }
}
