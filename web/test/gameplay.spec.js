import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { RewindHistory } from '../src/rewind.js';
import { frames, replays } from '../../tests/roms/replay.mjs';

const fixtures = new URL('../../tests/generated/', import.meta.url);
const pickup = name => new URL(name + '.nes', fixtures);

test('rewind evicts by byte size, limits preview work and skips oversized disks', () => {
  const history = new RewindHistory();
  const mib = 1024 * 1024;
  let captures = 0;
  const core = {
    snapshotLimit: () => 4 * mib,
    snapshot: () => ({ id: ++captures, byteLength: (captures % 2 ? 4 : 2) * mib }),
  };
  for (let i = 0; i < 24 * 8 + 1; i++) history.captureFrame(core);
  expect(captures).toBe(24);
  // The last 21 entries use 62 MiB. Keeping one more would take 66 MiB.
  for (let i = 0; i < 21; i++) {
    expect(history.step(i * 1000).id).toBe(24 - i);
    expect(history.step(i * 1000 + 1)).toBeUndefined();
  }
  expect(history.step(22000)).toBeUndefined();
  expect(history.active).toBe(true);
  history.finish(true);
  expect(history.available).toBe(false);

  const oversized = new RewindHistory();
  core.snapshotLimit = () => 10 * mib;
  for (let i = 0; i < 80; i++) oversized.captureFrame(core);
  expect(captures).toBe(24);
  expect(oversized.available).toBe(false);
});

test('momentary speed scales the production NES and FDS frame budget', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
  await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
  await page.addInitScript(() => {
    const instantiate = WebAssembly.instantiate;
    window.frameCalls = 0;
    WebAssembly.instantiate = async (...args) => {
      const result = await instantiate(...args);
      const api = result.instance.exports;
      const run_frame = (...input) => {
        window.frameCalls++;
        return api.run_frame(...input);
      };
      return { ...result, instance: { exports: { ...api, run_frame } } };
    };
  });
  await page.goto('./');
  await expect(page.locator('#change-cartridge')).toBeEnabled();
  const multiplier = page.locator('#speed-multiplier');
  await expect(multiplier).toHaveValue('2');
  expect(await multiplier.locator('option').allTextContents()).toEqual([
    '0.25×', '0.5×', '0.75×', '1.5×', '2×', '3×', '4×', '8×',
  ]);

  async function open(name) {
    await page.locator('#rom').setInputFiles(fileURLToPath(new URL(name, fixtures)));
    await expect(page.locator('#inserted')).toHaveText(name);
    await expect(page.locator('#play')).toBeEnabled();
  }

  async function advance(ms, skip = false) {
    const before = await page.evaluate(() => window.frameCalls);
    if (skip) await page.clock.fastForward(ms);
    else await page.clock.runFor(ms);
    return await page.evaluate(() => window.frameCalls) - before;
  }

  async function expectRate(framesPerSecond) {
    const actual = await advance(1000);
    // The transition resets the clock at the next animation callback.
    expect(actual).toBeGreaterThanOrEqual(framesPerSecond - 6);
    expect(actual).toBeLessThanOrEqual(framesPerSecond + 2);
  }

  await open('diagnostic.nes');
  for (const [value, rate] of [['0.5', 30], ['2', 120], ['4', 240]]) {
    await multiplier.selectOption(value);
    await expectRate(60);
    await page.keyboard.down('f');
    await expectRate(rate);
    await page.keyboard.up('f');
    await expectRate(60);
  }

  await multiplier.selectOption('8');
  await page.keyboard.down('f');
  expect(await advance(16)).toBe(0);
  expect(await advance(5000, true)).toBe(8);
  await page.keyboard.up('f');
  expect(await advance(16)).toBe(0);
  await expectRate(60);

  await page.locator('#bios').setInputFiles(fileURLToPath(new URL('fds-bios.rom', fixtures)));
  await expect(page.locator('#forget-bios')).not.toHaveAttribute('hidden');
  await open('fds-relay.fds');
  await expect(page.locator('#disk-controls')).toBeVisible();
  await multiplier.selectOption('0.5');
  await page.keyboard.down('f');
  await expectRate(30);
  await page.keyboard.up('f');
  await expectRate(60);

  await page.reload();
  await expect(multiplier).toHaveValue('0.5');
  await expect(page.locator('#hold-speed')).toBeEnabled();
  await expect(page.locator('#hold-speed')).not.toHaveAttribute('data-active');
});

for (const [name, replay] of Object.entries(replays)) {
  test(`${name} runs five minutes through the production Wasm core`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.goto('./');
    await expect(page.getByRole('button', { name: 'Open game', exact: true })).toBeEnabled();
    const rom = [...await readFile(pickup(name))];
    const result = await page.evaluate(async ({ rom, replay, frames }) => {
      const { loadCore } = await import(new URL('wasm.js', location.href));
      const core = await loadCore();
      core.inspect(Uint8Array.from(rom));
      core.prepare();
      core.activate();
      const canvas = document.createElement('canvas');
      canvas.width = 256;
      canvas.height = 240;
      const ctx = canvas.getContext('2d');
      const image = ctx.createImageData(256, 240);
      const snapshots = [];
      const checks = [];
      const samples = { count: 0, peak: 0 };
      let index = 0;
      for (let frame = 1; frame <= frames; frame++) {
        while (index < replay.ranges.length && replay.ranges[index][1] < frame) index++;
        const range = replay.ranges[index];
        const buttons = range && range[0] <= frame ? range[2] : 0;
        if (!core.runFrame(buttons, 0)) throw new Error(`CPU jam on frame ${frame}`);
        const audio = core.audio();
        samples.count += audio.length;
        for (const value of audio) samples.peak = Math.max(samples.peak, Math.abs(value));
        for (const [at, address] of replay.checks) {
          if (at === frame) checks.push(core.peekRam(address));
        }
        if ([replay.titleFrame, replay.playFrame + 1, replay.transitionFrame + 1, frames].includes(frame)) {
          core.draw(ctx, image);
          const pixels = ctx.getImageData(0, 0, 256, 240).data;
          let hash = 2166136261;
          const colors = new Set();
          for (let i = 0; i < pixels.length; i += 4) {
            const color = pixels[i] * 65536 + pixels[i + 1] * 256 + pixels[i + 2];
            colors.add(color);
            hash = Math.imul(hash ^ color, 16777619);
          }
          snapshots.push({ hash: hash >>> 0, colors: colors.size });
        }
      }
      return { snapshots, checks, samples, mode: core.peekRam(0x10), round: core.peekRam(0x11) };
    }, { rom, replay, frames });
    expect(result.checks).toEqual(replay.checks.map(([, , expected]) => expected));
    expect(result.mode).toBe(1);
    expect(result.round).toBeGreaterThan(20);
    expect(result.snapshots.every(({ colors }) => colors >= 2)).toBe(true);
    expect(new Set(result.snapshots.map(({ hash }) => hash)).size).toBe(4);
    expect(result.samples.count).toBeGreaterThan(48000 * 300);
    expect(result.samples.peak).toBeGreaterThan(.03);
    console.log(`${name} mapper ${replay.mapper}, ${frames} frames, round ${result.round}, sample peak ${result.samples.peak.toFixed(5)}, canvas hashes ${result.snapshots.map(s => s.hash.toString(16)).join(' ')}`);
  });
}

test('Orbit Salvage plays real game-generated audio through the app', async ({ page }) => {
  await page.addInitScript(() => {
    const RealAudioContext = AudioContext;
    window.AudioContext = class extends RealAudioContext {
      createGain() {
        const gain = super.createGain();
        const analyser = this.createAnalyser();
        gain.connect(analyser);
        window.gameAudioPeak = () => {
          const samples = new Float32Array(analyser.fftSize);
          analyser.getFloatTimeDomainData(samples);
          return samples.reduce((peak, sample) => Math.max(peak, Math.abs(sample)), 0);
        };
        return gain;
      }
    };
  });
  await page.goto('./');
  await page.getByRole('button', { name: 'Open game', exact: true }).click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Open local game' }).click();
  await (await chooser).setFiles(fileURLToPath(pickup('orbit')));
  await expect(page.getByRole('button', { name: 'Pause', exact: true })).toBeEnabled();
  // Allow the cartridge to finish its power-on/VBlank initialization.
  await expect.poll(() => page.locator('canvas').evaluate(canvas => {
    const pixels = canvas.getContext('2d').getImageData(32, 16, 120, 8).data;
    return new Set(Array.from(pixels.filter((_, index) => index % 4 === 2))).size;
  })).toBeGreaterThan(1);
  await page.keyboard.down('Enter');
  await expect.poll(() => page.evaluate(() => window.gameAudioPeak?.() || 0), {
    intervals: [15, 20, 30],
  }).toBeGreaterThan(.02);
  await page.keyboard.up('Enter');
});
