import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const dist = new URL('web/dist/', root);
const shell = [
  'app.webmanifest', 'apple-touch-icon.png', 'audio.js', 'controls.js', 'disk-storage.js', 'fullscreen.js',
  'icon-192.png', 'icon-512.png', 'index.html', 'main.js', 'nes_wasm.wasm',
  'rewind.js', 'save-storage.js', 'saves.js', 'storage.js', 'style.css', 'wake-lock.js', 'wasm.js',
];
const workerName = 'service-worker.js';
const expected = [...shell, workerName].sort();
const entries = await readdir(dist, { withFileTypes: true });
assert.deepEqual(entries.map(entry => entry.name).sort(), expected);
assert(entries.every(entry => entry.isFile()));

const hashes = Object.fromEntries(await Promise.all(shell.map(async name => {
  const bytes = await readFile(new URL(name, dist));
  return [name, `sha256-${createHash('sha256').update(bytes).digest('base64')}`];
})));
const worker = await readFile(new URL(`web/src/${workerName}`, root), 'utf8');
const manifest = JSON.stringify(hashes, null, 2);
const release = createHash('sha256').update(manifest).update(worker).digest('hex');
assert.equal(await readFile(new URL(workerName, dist), 'utf8'),
  `const RELEASE = "${release}";\nconst APP_SHELL = ${manifest};\n\n${worker}`);

const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0');
assert(!tracked.some(path => /(?:\.(nes|fds|unf|unif|chr|sav|srm|qd|rom|bios|bin|nesstate|fds-save)$)|^(tests\/generated|web\/dist)\//i.test(path)));
const wasm = await readFile(new URL('nes_wasm.wasm', dist));
assert(WebAssembly.validate(wasm));
const rustSources = tracked.filter(path => /^crates\/[^/]+\/src\/.*\.rs$/.test(path));
for (const path of rustSources) {
  const source = await readFile(new URL(path, root), 'utf8');
  assert(!/\binclude_bytes!\s*\(/.test(source), `Unexpected embedded binary in ${path}`);
}

const scripts = await Promise.all(expected.filter(name => name.endsWith('.js')).map(async name =>
  [name, await readFile(new URL(name, dist), 'utf8')]));
for (const [name, script] of scripts) {
  const network = script.match(/\b(?:fetch|addAll|importScripts)\s*\(|\b(?:XMLHttpRequest|sendBeacon|WebSocket|EventSource|RTCPeerConnection)\b/g) ?? [];
  if (name === 'wasm.js') {
    assert.deepEqual(network, ['fetch(']);
    assert(script.includes("fetch(new URL('./nes_wasm.wasm', import.meta.url))"));
  } else if (name === workerName) {
    assert.deepEqual(network, ['addAll(']);
    assert(script.includes('cache.addAll(requests)'));
    assert(script.includes('Array.from(assets, ([url, integrity]) => new Request(url,'));
    assert(script.includes('Object.entries(APP_SHELL).map(([name, integrity]) =>\n  [new URL(name, scope).href, integrity])'));
  } else {
    assert.deepEqual(network, []);
  }
}
console.log('Production asset allowlist, app shell integrity, Wasm validation, source network calls and tracked media exclusions passed.');
