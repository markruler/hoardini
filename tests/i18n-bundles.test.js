import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Each bundle registers only the message files it shows. A key used in a bundle without its dictionary would render
// as the raw key, so check every literal key used in each generated bundle (and its HTML page) is defined there.
const NAMESPACES = 'background|capture|common|content|gallery|panel|popup|reel|shared';
const KEY = new RegExp(String.raw`["'\x60]((?:${NAMESPACES})\.[A-Za-z0-9_.]+)["'\x60](\s*:)?`, 'g');
const BUNDLES = {
  'background.js': null,
  'content.js': null,
  'reel.js': null,
  'popup.js': 'src/popup/popup.html',
  'panel.js': 'src/panel/panel.html',
  'mse-hook.js': null,
  'image-scan.js': null,
};
const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('every translation key used by a bundle is defined in that bundle', () => {
  for (const [bundle, page] of Object.entries(BUNDLES)) {
    const code = read(`generated/${bundle}`);
    const defined = new Set();
    const used = new Set();
    for (const [, key, colon] of code.matchAll(KEY)) (colon ? defined : used).add(key);
    if (page) {
      for (const [, key] of read(page).matchAll(/data-i18n(?:-[a-z-]+)?="([^"]+)"/g)) used.add(key);
    }
    const missing = [...used].filter(key => !defined.has(key));
    assert.deepEqual(missing, [], `${bundle} uses keys whose message file it does not register`);
  }
});

test('page scripts injected into every frame stay small', () => {
  // The MAIN-world hook must not carry dictionaries; it reports error codes that the side panel translates.
  assert.ok(!/"(content|capture|panel)\.[a-z]/i.test(read('generated/mse-hook.js')), 'mse-hook.js contains translation keys');
  for (const [bundle, namespaces] of Object.entries({ 'content.js': ['popup', 'panel', 'gallery', 'reel'], 'reel.js': ['popup', 'panel', 'gallery'] })) {
    const code = read(`generated/${bundle}`);
    for (const namespace of namespaces) {
      assert.ok(!code.includes(`"${namespace}.`) && !code.includes(`'${namespace}.`), `${bundle} bundles the ${namespace} dictionary`);
    }
  }
});
