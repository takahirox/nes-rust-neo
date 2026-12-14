import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { RewindHistory, rewindSpeed } from '../src/rewind.js';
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
  const samples = new Float32Array(800);
  for (let i = 0; i < 24 * 8 + 1; i++) history.captureFrame(core, samples);
  expect(captures).toBe(24);
  // The last 21 snapshots use 62 MiB before audio. Another would take 66 MiB.
  for (let i = 0; i < 21; i++) {
    expect(history.step(i * 1000).bytes.id).toBe(24 - i);
    expect(history.step(i * 1000 + 1)).toBeUndefined();
  }
  expect(history.step(22000)).toBeUndefined();
  expect(history.active).toBe(true);
  history.finish(true);
  expect(history.available).toBe(false);

  const oversized = new RewindHistory();
  core.snapshotLimit = () => 10 * mib;
  for (let i = 0; i < 80; i++) oversized.captureFrame(core, samples);
  expect(captures).toBe(24);
  expect(oversized.available).toBe(false);
});

test('partial PCM shares the snapshot budget and branches only on successful rewind', () => {
  const history = new RewindHistory();
  let id = 0;
  // Sixteen states and fifteen complete audio intervals fit exactly.
  const core = {
    snapshotLimit: () => 4 * 1024 * 1024,
    snapshot: () => ({ id: ++id, byteLength: 4 * 1024 * 1024 - 30 }),
  };
  const pcm = new Float32Array(2);
  function capture(i) {
    pcm.set([i / 32767, -i / 32767]);
    history.captureFrame(core, pcm);
  }
  function preview(now, expectedId, frames) {
    const { bytes, samples } = history.step(now);
    expect(bytes.id).toBe(expectedId);
    expect(Array.from(samples, value => Math.round(value * 32767)))
      .toEqual(frames.flatMap(i => [-i, i]));
  }
  for (let i = 1; i <= 128; i++) capture(i);
  for (let i = 0; i < 15; i++) expect(history.step(i * 60).bytes.id).toBe(15 - i);
  expect(history.step(900)).toBeUndefined();
  history.finish(false);

  for (let i = 129; i <= 132; i++) capture(i);
  pcm.fill(0); // Simulate reuse of the Wasm buffer.
  preview(0, 16, [132, 131, 130, 129]);
  expect(history.step(29)).toBeUndefined();
  preview(30, 15, [128, 127, 126, 125, 124, 123, 122, 121]);
  expect(history.step(89)).toBeUndefined();
  preview(90, 14, [120, 119, 118, 117, 116, 115, 114, 113]);
  history.finish(false);
  preview(0, 16, [132, 131, 130, 129]);
  history.step(30);
  history.finish(true);
  capture(500);
  preview(0, 15, [500]);
  for (let i = 1; i <= 13; i++) expect(history.step(i * 60).bytes.id).toBe(15 - i);
  // Even the partial capture evicted state 1 and its sound.
  expect(history.step(1000)).toBeUndefined();
  history.finish(true);
  expect(history.available).toBe(false);
});

test('momentary speed scales production frames and schedules bounded game audio', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
  await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
  await page.addInitScript(() => {
    const instantiate = WebAssembly.instantiate;
    window.frameCalls = 0;
    // Run the audio clock in lockstep with Playwright's animation clock.
    window.scheduled = [];
    window.AudioContext = class {
      state = 'running';
      get currentTime() { return performance.now() / 1000; }
      resume() {}
      createGain() { return { gain: {}, connect() {} }; }
      createBuffer(channels, length, sampleRate) {
        return new AudioBuffer({ numberOfChannels: channels, length, sampleRate });
      }
      createBufferSource() {
        const context = this;
        return {
          playbackRate: {}, connect() {},
          stop() { this.block.stopped = true; },
          start(time) {
            const peak = this.buffer.getChannelData(0).reduce((max, v) => Math.max(max, Math.abs(v)), 0);
            this.block = { time, now: context.currentTime, rate: this.playbackRate.value,
              duration: this.buffer.duration, peak };
            window.scheduled.push(this.block);
          },
        };
      }
    };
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

  async function expectRate(speed, checkAudio = true) {
    await page.evaluate(() => { window.scheduled = []; });
    const actual = await advance(1000);
    // The transition resets the clock at the next animation callback.
    expect(actual).toBeGreaterThanOrEqual(Math.floor(60 * speed * .96));
    expect(actual).toBeLessThanOrEqual(60 * speed + 2);
    if (!checkAudio) return;
    const audio = await page.evaluate(() => window.scheduled);
    expect(audio.length).toBeLessThanOrEqual(63);
    expect(audio.some(block => block.peak > .02)).toBe(true);
    expect(audio.every(block => block.rate === speed && block.time - block.now <= .101)).toBe(true);
    const gaps = audio.slice(1).map(({ time }, i) => time - audio[i].time - audio[i].duration / speed);
    expect(gaps.filter(gap => Math.abs(gap) > .00001), `${speed}×, ${actual} frames`).toEqual([]);
    expect(audio.reduce((t, block) => t + block.duration / speed, 0)).toBeGreaterThan(.9);
  }

  await open('diagnostic.nes');
  await page.keyboard.press('x');
  await expectRate(1);
  for (const rate of [.25, .5, .75, 1.5, 2, 3, 4, 8]) {
    await multiplier.selectOption(String(rate));
    await page.keyboard.down('f');
    await expectRate(rate);
    await page.keyboard.up('f');
    await expectRate(1);
  }

  await page.keyboard.down('f');
  expect(await advance(16)).toBe(0);
  await advance(16);
  expect(await advance(32, true)).toBe(8);
  const [before, capped] = await page.evaluate(() => window.scheduled.slice(-2));
  expect(capped.duration / capped.rate).toBeCloseTo(capped.now - before.now, 4);
  expect(await advance(5000, true)).toBe(8);
  await page.locator('#mute').evaluate(button => button.click());
  expect(await page.evaluate(() => window.scheduled.at(-1).stopped)).toBe(true);
  await page.evaluate(() => { window.scheduled = []; });
  await advance(500);
  await page.keyboard.down('r');
  await advance(128);
  expect(await page.evaluate(() => window.scheduled)).toEqual([]);
  await page.locator('#mute').evaluate(button => button.click());
  await advance(128);
  const reverse = await page.evaluate(() => window.scheduled);
  expect(reverse.some(block => block.rate === rewindSpeed && block.peak > .02)).toBe(true);
  await page.keyboard.up('r');
  expect(await page.evaluate(() => window.scheduled.at(-1).stopped)).toBe(true);
  await expect(page.locator('#play')).toBeEnabled();
  await expectRate(8);
  await page.keyboard.up('f');
  expect(await advance(16)).toBe(0);
  await expectRate(1);

  await page.locator('#bios').setInputFiles(fileURLToPath(new URL('fds-bios.rom', fixtures)));
  await expect(page.locator('#forget-bios')).not.toHaveAttribute('hidden');
  await open('fds-relay.fds');
  await expect(page.locator('#disk-controls')).toBeVisible();
  await multiplier.selectOption('0.5');
  await page.keyboard.down('f');
  await expectRate(.5, false);
  await page.keyboard.up('f');
  await expectRate(1, false);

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
