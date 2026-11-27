/* The side panel's image gallery, wired to the shared OPFS, download, and Referer helpers. */
import { createGallery } from './gallery.js';
import { awaitDownload } from './jobs/save.js';
import { setRefererRule, clearRefererRule } from './net/referer.js';
import { $, SAFE_LIMIT_BYTES, state } from './state.js';
import { createTemporaryStorage, removeTemporaryStorage } from './storage/opfs.js';

const gallery = createGallery({
  $,
  getWindowId: () => state.panelWindowId,
  createTemporaryStorage,
  removeTemporaryStorage,
  awaitDownload,
  setRefererRule,
  clearRefererRule,
  isSizeLimitEnabled: () => state.sizeLimitEnabled,
  safeLimitBytes: SAFE_LIMIT_BYTES
});

export { gallery };
