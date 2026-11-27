const TYPES = {
  LOAD: 'LOAD', EXEC: 'EXEC', EXEC_OPFS: 'EXEC_OPFS', CREATE_DIR: 'CREATE_DIR', MOUNT: 'MOUNT', UNMOUNT: 'UNMOUNT',
  FILE_SIZE: 'FILE_SIZE', READ_FILE_CHUNK: 'READ_FILE_CHUNK', DELETE_FILE: 'DELETE_FILE',
  OUTPUT_PROGRESS: 'OUTPUT_PROGRESS', LOG: 'LOG', PROGRESS: 'PROGRESS', ERROR: 'ERROR'
};

let ffmpeg;
let outputDevice;
let outputState;
const OUTPUT_PATH = '/media-catcher-output';
const OUTPUT_CHUNK_SIZE = 4 * 1024 * 1024;

function writeOutput(buffer, offset, length, position) {
  const at = Number.isFinite(position) ? position : outputState.position;
  const written = outputState.access.write(buffer.subarray(offset, offset + length), { at });
  if (written !== length) throw new Error('OPFS output write was incomplete.');
  outputState.position = at + written;
  outputState.size = Math.max(outputState.size, outputState.position);
  if (outputState.size - outputState.reported >= OUTPUT_CHUNK_SIZE) {
    outputState.reported = outputState.size;
    self.postMessage({ id: outputState.id, type: TYPES.OUTPUT_PROGRESS, data: outputState.size });
  }
  return written;
}

function seekOutput(stream, offset, whence) {
  let position = offset;
  if (whence === 1) position += stream.position;
  else if (whence === 2) position += outputState.size;
  if (position < 0) throw new Error('OPFS output seek was invalid.');
  return position;
}

function ensureOutputDevice() {
  if (outputDevice) return;
  outputDevice = ffmpeg.FS.makedev(64, 0);
  ffmpeg.FS.registerDevice(outputDevice, {
    open(stream) { stream.seekable = true; },
    close() {},
    write(_stream, buffer, offset, length, position) { return writeOutput(buffer, offset, length, position); },
    llseek(stream, offset, whence) { return seekOutput(stream, offset, whence); }
  });
  ffmpeg.FS.mkdev(OUTPUT_PATH, 0o666, outputDevice);
}

async function load({ coreURL, wasmURL, workerURL }) {
  const first = !ffmpeg;
  self.createFFmpegCore = (await import(/* @vite-ignore */ coreURL)).default;
  if (!self.createFFmpegCore) throw new Error('FFmpeg core module could not be loaded.');
  const resolvedWorkerURL = workerURL || coreURL.replace(/\.js$/g, '.worker.js');
  ffmpeg = await self.createFFmpegCore({
    mainScriptUrlOrBlob: `${coreURL}#${btoa(JSON.stringify({ wasmURL, workerURL: resolvedWorkerURL }))}`
  });
  ffmpeg.setLogger(data => self.postMessage({ type: TYPES.LOG, data }));
  ffmpeg.setProgress(data => self.postMessage({ type: TYPES.PROGRESS, data }));
  return first;
}

function exec({ args, timeout = -1 }) {
  ffmpeg.setTimeout(timeout);
  ffmpeg.exec(...args);
  const result = ffmpeg.ret;
  ffmpeg.reset();
  return result;
}

async function execOpfs({ args, directory, name, timeout = -1 }, id) {
  if (!navigator.storage?.getDirectory) throw new Error('OPFS is not available in this browser.');
  const root = await navigator.storage.getDirectory();
  const folder = await root.getDirectoryHandle(directory, { create: true });
  const file = await folder.getFileHandle(name, { create: true });
  const access = await file.createSyncAccessHandle();
  access.truncate(0);
  ensureOutputDevice();
  outputState = { id, access, position: 0, size: 0, reported: 0 };
  try { return exec({ args, timeout }); }
  finally {
    const size = outputState.size;
    access.flush();
    access.close();
    self.postMessage({ id, type: TYPES.OUTPUT_PROGRESS, data: size });
    outputState = null;
  }
}

function readFileChunk({ path, offset, length }) {
  const size = ffmpeg.FS.stat(path).size;
  const count = Math.max(0, Math.min(length, size - offset));
  const bytes = new Uint8Array(count);
  if (!count) return bytes;
  const stream = ffmpeg.FS.open(path, 'r');
  try { ffmpeg.FS.read(stream, bytes, 0, count, offset); }
  finally { ffmpeg.FS.close(stream); }
  return bytes;
}

self.onmessage = async ({ data: { id, type, data: request } }) => {
  let data;
  try {
    if (type !== TYPES.LOAD && !ffmpeg) throw new Error('FFmpeg core is not loaded.');
    if (type === TYPES.LOAD) data = await load(request);
    else if (type === TYPES.EXEC) data = exec(request);
    else if (type === TYPES.EXEC_OPFS) data = await execOpfs(request, id);
    else if (type === TYPES.CREATE_DIR) { ffmpeg.FS.mkdir(request.path); data = true; }
    else if (type === TYPES.MOUNT) {
      const fs = ffmpeg.FS.filesystems[String(request.fsType)];
      if (!fs) throw new Error(`Unsupported filesystem: ${request.fsType}`);
      ffmpeg.FS.mount(fs, request.options, request.mountPoint);
      data = true;
    } else if (type === TYPES.UNMOUNT) { ffmpeg.FS.unmount(request.mountPoint); data = true; }
    else if (type === TYPES.FILE_SIZE) data = ffmpeg.FS.stat(request.path).size;
    else if (type === TYPES.READ_FILE_CHUNK) data = readFileChunk(request);
    else if (type === TYPES.DELETE_FILE) { ffmpeg.FS.unlink(request.path); data = true; }
    else throw new Error(`Unknown FFmpeg worker message: ${type}`);
  } catch (error) {
    self.postMessage({ id, type: TYPES.ERROR, data: error?.stack || error?.message || String(error) });
    return;
  }
  const transfer = data instanceof Uint8Array ? [data.buffer] : [];
  self.postMessage({ id, type, data }, transfer);
};
