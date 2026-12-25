import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const web = fileURLToPath(new URL('..', import.meta.url));
const root = resolve(web, '..');
const args = ['--locked', '-p', 'nes-wasm', '--target', 'wasm32-unknown-unknown'];
execFileSync('cargo', ['build', ...args, '--release'], { cwd: root, stdio: 'inherit' });
const metadata = JSON.parse(execFileSync('cargo', ['metadata', '--locked', '--no-deps', '--format-version', '1'], { cwd: root }));
const dist = resolve(web, 'dist');
await rm(dist, { recursive: true, force: true });
await mkdir(dist);
for (const name of [
  'index.html', 'style.css', 'main.js', 'audio.js', 'controls.js', 'fullscreen.js', 'storage.js',
  'disk-storage.js', 'save-storage.js', 'saves.js', 'rewind.js', 'wake-lock.js', 'wasm.js',
  'app.webmanifest', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png',
]) {
  await copyFile(resolve(web, 'src', name), resolve(dist, name));
}
await copyFile(resolve(metadata.target_directory, 'wasm32-unknown-unknown/release/nes_wasm.wasm'), resolve(dist, 'nes_wasm.wasm'));

const assets = (await readdir(dist)).sort();
const appShell = Object.fromEntries(await Promise.all(assets.map(async name => {
  const bytes = await readFile(resolve(dist, name));
  return [name, `sha256-${createHash('sha256').update(bytes).digest('base64')}`];
})));
const worker = await readFile(resolve(web, 'src', 'service-worker.js'), 'utf8');
const shell = JSON.stringify(appShell, null, 2);
const release = createHash('sha256').update(shell).update(worker).digest('hex');
await writeFile(resolve(dist, 'service-worker.js'),
  `const RELEASE = ${JSON.stringify(release)};\nconst APP_SHELL = ${shell};\n\n${worker}`);
console.log([...assets, 'service-worker.js'].sort().join('\n'));
