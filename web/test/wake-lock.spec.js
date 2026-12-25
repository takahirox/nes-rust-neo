import { expect, test } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { preferencesKey } from '../src/storage.js';

const game = fileURLToPath(new URL('../../tests/generated/diagnostic.nes', import.meta.url));
const setting = page => page.getByRole('checkbox', { name: 'Keep screen awake while playing' });

async function start(page, mode) {
  await page.addInitScript(mode => {
    const mock = window.locks = {
      requests: [], releases: 0, live: 0, peak: 0, errors: [],
      deny: mode === 'denied',
      hide(hidden) {
        Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
        document.dispatchEvent(new Event('visibilitychange'));
      },
      transition(type) {
        window.dispatchEvent(new PageTransitionEvent(type, { persisted: true }));
      },
      async request(type) {
        mock.requests.push(type);
        if (mock.deny) throw new DOMException('Denied', 'NotAllowedError');
        if (mock.waitRequest) await mock.waitRequest.promise;
        const lock = new EventTarget();
        mock.peak = Math.max(mock.peak, ++mock.live);
        lock.released = false;
        mock.revoke = () => {
          if (lock.released) return;
          lock.released = true;
          mock.live--;
          lock.dispatchEvent(new Event('release'));
        };
        const revoke = mock.revoke;
        lock.release = async () => {
          mock.releases++;
          if (mock.waitRelease) await mock.waitRelease.promise;
          if (mock.rejectOnce) {
            mock.rejectOnce = false;
            throw new Error('Still held');
          }
          revoke();
          if (mock.failRelease) throw new Error('Release rejected');
        };
        return lock;
      },
    };
    window.addEventListener('unhandledrejection', event => mock.errors.push(String(event.reason)));
    Object.defineProperty(navigator, 'wakeLock', { value: mode === 'unsupported' ? undefined : mock });
  }, mode);
  await page.goto('./');
  await expect(page.locator('#change-cartridge')).toBeEnabled();
}

async function playGame(page) {
  await page.locator('#rom').setInputFiles(game);
  await expect(page.locator('#play')).toHaveText('Pause');
  await expect(page.locator('#play')).toBeEnabled();
}

async function check(page, state, count, releases) {
  await expect(page.locator('#wake-lock-status')).toHaveText('Screen wake lock: ' + state);
  const { peak, ...actual } = await page.evaluate(() => {
    const { requests, releases, live, peak, errors } = window.locks;
    return { requests, releases, live, peak, errors };
  });
  expect(actual).toEqual({
    requests: Array(count).fill('screen'), releases, live: state === 'Active' ? 1 : 0,
    errors: [],
  });
  expect(peak).toBeLessThanOrEqual(1);
}

test('muted playback, speed changes, rewind from pause and a CPU jam follow actual playback', async ({ page }) => {
  await page.addInitScript(() => {
    const instantiate = WebAssembly.instantiate;
    WebAssembly.instantiate = async (...args) => {
      const result = await instantiate(...args);
      const api = result.instance.exports;
      const run_frame = (...input) => window.jammed ? 0 : api.run_frame(...input);
      return { ...result, instance: { exports: { ...api, run_frame } } };
    };
  });
  await start(page);
  await expect(setting(page)).toBeChecked();
  await check(page, 'Inactive', 0, 0);
  await page.locator('#mute').click();
  await playGame(page);
  await expect(page.locator('#hold-rewind')).toBeEnabled();
  await check(page, 'Active', 1, 0);
  for (const rate of ['2', '0.5']) {
    await page.locator('#speed-multiplier').selectOption(rate);
    await page.keyboard.down('f');
    await expect(page.locator('#hold-speed')).toHaveAttribute('data-active', '');
    await check(page, 'Active', 1, 0);
    await page.keyboard.up('f');
  }
  await page.locator('#play').click();
  await check(page, 'Inactive', 1, 1);
  await page.keyboard.down('r');
  await expect(page.locator('#hold-rewind')).toHaveAttribute('data-active', '');
  await check(page, 'Active', 2, 1);
  await page.keyboard.up('r');
  await expect(page.locator('#play')).toHaveText('Play');
  await check(page, 'Inactive', 2, 2);
  await page.locator('#play').click();
  await page.locator('#reset').click();
  await check(page, 'Active', 4, 3);
  await page.evaluate(() => { window.jammed = true; });
  await expect(page.locator('#status')).toContainText('CPU jam');
  await check(page, 'Inactive', 4, 4);
});

test('More keeps playing through rotation and fullscreen and remembers OFF offline', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  await start(page);
  await page.evaluate(key => localStorage.setItem(key, JSON.stringify({ keepAwake: 'false' })), preferencesKey);
  await page.reload();
  await expect(page.locator('#change-cartridge')).toBeEnabled();
  await expect(setting(page)).toBeChecked();
  await playGame(page);
  await page.setViewportSize({ width: 844, height: 390 });
  await page.locator('#fullscreen').tap();
  await page.locator(':fullscreen #more-controls').tap();
  await expect(setting(page)).toHaveAccessibleDescription('Screen wake lock: Active');
  await check(page, 'Active', 1, 0);
  await setting(page).uncheck();
  await check(page, 'Inactive', 1, 1);
  await page.locator('#close-menu').tap();
  await page.locator('#exit-fullscreen').tap();
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await context.setOffline(true);
  expect((await page.reload()).fromServiceWorker()).toBe(true);
  await expect(page.locator('#play')).toHaveText('Pause');
  await expect(page.locator('#play')).toBeEnabled();
  await expect(setting(page)).not.toBeChecked();
  await check(page, 'Inactive', 0, 0);
  await setting(page).check();
  await check(page, 'Active', 1, 0);
  await context.close();
});

test('page departure overrides visibility and restoration respects user pause', async ({ page }) => {
  await start(page);
  await playGame(page);
  await page.evaluate(() => window.locks.hide(true));
  await check(page, 'Inactive', 1, 1);
  await page.evaluate(() => window.locks.hide(false));
  await check(page, 'Active', 2, 1);
  await page.evaluate(() => {
    window.locks.transition('pagehide');
    window.locks.hide(true);
    window.locks.hide(false);
  });
  await check(page, 'Inactive', 2, 2);
  await page.evaluate(() => window.locks.transition('pageshow'));
  await check(page, 'Active', 3, 2);
  await page.locator('#play').click();
  await page.evaluate(() => {
    window.locks.hide(true);
    window.locks.transition('pagehide');
    window.locks.transition('pageshow');
    window.locks.hide(false);
  });
  await check(page, 'Inactive', 3, 3);
});

test('stale grants are released and rapid transitions wait for outstanding work', async ({ page }) => {
  await start(page);
  await page.evaluate(() => { window.locks.waitRequest = Promise.withResolvers(); });
  await playGame(page);
  await page.evaluate(() => {
    const play = document.querySelector('#play');
    play.click();
    play.click();
    const option = document.querySelector('#keep-awake');
    option.click();
    option.click();
    window.locks.waitRelease = Promise.withResolvers();
    window.locks.waitRequest.resolve();
  });
  await expect.poll(() => page.evaluate(() => window.locks.releases)).toBe(1);
  expect(await page.evaluate(() => window.locks.requests)).toEqual(['screen']);
  await page.evaluate(() => {
    window.locks.hide(true);
    window.locks.waitRelease.resolve();
  });
  await check(page, 'Inactive', 1, 1);
  await page.evaluate(() => {
    window.locks.waitRequest = Promise.withResolvers();
    window.locks.hide(false);
    window.locks.transition('pagehide');
    window.locks.waitRequest.resolve();
  });
  await check(page, 'Inactive', 2, 2);
  await page.evaluate(() => {
    window.locks.transition('pageshow');
    document.querySelector('#play').click();
    document.querySelector('#play').click();
  });
  await check(page, 'Active', 4, 3);
});

test('denial and external release wait for a new gameplay gesture or eligibility change', async ({ page }) => {
  await start(page, 'denied');
  await playGame(page);
  await expect(page.locator('#hold-rewind')).toBeEnabled();
  await check(page, 'Unavailable', 1, 0);
  await page.evaluate(() => { window.locks.deny = false; });
  await page.keyboard.press('x');
  await check(page, 'Active', 2, 0);
  await page.evaluate(() => window.locks.revoke());
  await page.locator('#mute').click();
  await check(page, 'Unavailable', 2, 0);
  await setting(page).uncheck();
  await setting(page).check();
  await check(page, 'Active', 3, 0);
  await page.evaluate(() => { window.locks.failRelease = true; });
  await page.locator('#play').click();
  await check(page, 'Inactive', 3, 1);
  await page.locator('#play').click();
  await check(page, 'Active', 4, 1);
});

test('a grant after OFF is cleaned up even when the first release fails', async ({ page }) => {
  await start(page);
  await page.evaluate(() => {
    window.locks.waitRequest = Promise.withResolvers();
    window.locks.rejectOnce = true;
  });
  await playGame(page);
  await setting(page).uncheck();
  await page.evaluate(() => window.locks.waitRequest.resolve());
  await check(page, 'Inactive', 1, 2);
  await setting(page).check();
  await check(page, 'Active', 2, 2);
});

test('unsupported API leaves the player usable', async ({ page }) => {
  await start(page, 'unsupported');
  await playGame(page);
  await expect(page.locator('#hold-rewind')).toBeEnabled();
  await check(page, 'Unavailable', 0, 0);
  await page.locator('#play').click();
  await expect(page.locator('#play')).toHaveText('Play');
  await check(page, 'Unavailable', 0, 0);
});
