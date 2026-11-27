import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  registerMessages, resolveLanguage, setLanguage, currentLanguage, currentLocale, t,
} from '../src/shared/i18n/index.js';
import { MESSAGE_FILES } from '../src/shared/i18n/messages/index.js';

registerMessages(MESSAGE_FILES.common);

const root = fileURLToPath(new URL('..', import.meta.url));
const placeholders = value => typeof value === 'string' ? [...value.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort() : 'function';

test('Korean and English define the same keys, placeholders, and value kinds in every message file', () => {
  for (const [name, file] of Object.entries(MESSAGE_FILES)) {
    assert.deepEqual(Object.keys(file.en).sort(), Object.keys(file.ko).sort(), `${name}: key sets differ`);
    for (const key of Object.keys(file.ko)) {
      assert.ok(key.startsWith(`${name}.`), `${name}: ${key} must start with "${name}."`);
      assert.deepEqual(placeholders(file.en[key]), placeholders(file.ko[key]), `${name}: placeholders differ for ${key}`);
    }
  }
});

test('no key is defined in two message files', () => {
  const seen = new Map();
  for (const [name, file] of Object.entries(MESSAGE_FILES)) {
    for (const key of Object.keys(file.ko)) {
      assert.ok(!seen.has(key), `${key} is defined in ${seen.get(key)} and ${name}`);
      seen.set(key, name);
    }
  }
});

test('auto follows the browser UI language and explicit choices win', () => {
  assert.equal(resolveLanguage('auto', 'ko'), 'ko');
  assert.equal(resolveLanguage('auto', 'ko-KR'), 'ko');
  assert.equal(resolveLanguage('auto', 'en-US'), 'en');
  assert.equal(resolveLanguage('auto', 'ja'), 'en');
  assert.equal(resolveLanguage(undefined, ''), 'en');
  assert.equal(resolveLanguage('ko', 'en-US'), 'ko');
  assert.equal(resolveLanguage('en', 'ko-KR'), 'en');
});

test('t fills placeholders and falls back to Korean, then to the key', () => {
  setLanguage('en');
  try {
    assert.equal(currentLanguage(), 'en');
    assert.equal(currentLocale(), 'en-US');
    assert.equal(t('common.language.title'), 'Language');
    assert.equal(t('missing.key'), 'missing.key');
  } finally {
    setLanguage('ko');
  }
  assert.equal(t('common.language.title'), '언어');
  setLanguage('xx');
  assert.equal(currentLanguage(), 'ko');
});

function sourceFiles(directory) {
  return readdirSync(directory).flatMap(name => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(js|html)$/.test(name) ? [path] : [];
  });
}

test('user-facing text lives only in the message files', () => {
  const messages = join(root, 'src', 'shared', 'i18n', 'messages');
  const offenders = [];
  for (const path of sourceFiles(join(root, 'src'))) {
    if (path.startsWith(messages)) continue;
    readFileSync(path, 'utf8').split('\n').forEach((line, index) => {
      const code = line.replace(/\/\*.*?\*\/|\/\/.*$/g, '');
      if (/[가-힣]/.test(code)) offenders.push(`${relative(root, path)}:${index + 1}: ${line.trim().slice(0, 80)}`);
    });
  }
  assert.deepEqual(offenders, [], `Move these strings into src/shared/i18n/messages:\n${offenders.join('\n')}`);
});
