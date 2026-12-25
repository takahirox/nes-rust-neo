import { test, expect } from '@playwright/test';
import { fileURLToPath } from 'node:url';

const fixture = name => fileURLToPath(new URL(`../../tests/generated/${name}`, import.meta.url));
const geometries = [
  { name: 'portrait', viewport: { width: 320, height: 640 } },
  { name: 'landscape', viewport: { width: 667, height: 375 } },
  { name: 'short portrait', viewport: { width: 320, height: 568 } },
  { name: 'short landscape', viewport: { width: 568, height: 320 } },
  { name: '480px short landscape', viewport: { width: 480, height: 240 }, media: ['NES'] },
  { name: '500px short landscape', viewport: { width: 500, height: 320 }, media: ['FDS'] },
  { name: '550px short landscape', viewport: { width: 550, height: 320 }, media: ['FDS'] },
];
const controls = [
  'canvas', '.picture', '#dpad', '.face-pair', '#choose-state', '#save-state', '#load-state', '#save-data',
  '#play', '#reset', '#fullscreen', '#exit-fullscreen', '#hold-rewind', '#hold-speed', '#speed-multiplier',
  '#more-controls', '#mute', '#volume', '#scale', '#display',
  '#change-cartridge', '#disk-side', '#disk-toggle',
  ...[1, 2, 4, 8, 16, 32, 64, 128].map(mask => `[data-pad="${mask}"]`),
];

function layout(page) {
  return page.evaluate(selectors => {
    const targets = {};
    for (const selector of selectors) {
      const element = document.querySelector(selector);
      if (element.closest('[inert]')) continue;
      // Game selection and display settings scroll below the mobile player.
      if (document.querySelector('[data-mobile]') && !element.closest('[data-mobile]')) continue;
      const { x, y, width, height } = element.getBoundingClientRect();
      if (!width || !height) continue;
      const hit = document.elementFromPoint(x + width / 2, y + height / 2);
      targets[selector] = {
        rect: [x, y, width, height],
        receivesTouch: element.contains(hit),
        fits: x >= -1 && y >= -1 && x + width <= innerWidth + 1 && y + height <= innerHeight + 1,
      };
    }
    const status = document.querySelector('#status');
    const text = document.createRange();
    text.selectNodeContents(status);
    const notice = status.textContent ? text.getBoundingClientRect().toJSON() : null;
    if (notice) {
      const style = getComputedStyle(status);
      notice.box = status.getBoundingClientRect().toJSON();
      notice.color = style.color;
      notice.background = style.backgroundColor;
      notice.opacity = style.opacity;
    }
    return {
      targets, scroll: [scrollX, scrollY], notice,
      statusFits: !notice || (notice.width > 0 && notice.height > 0 && status.scrollHeight <= status.clientHeight &&
        notice.left >= 0 && notice.right <= innerWidth && notice.top >= 0 && notice.bottom <= innerHeight),
    };
  }, controls);
}

function sameLayout(before, during) {
  expect(during.scroll).toEqual(before.scroll);
  expect(during.statusFits, `Notice text bounds: ${JSON.stringify(during.notice)}`).toBe(true);
  if (during.notice) {
    // The overlay ignores pointer events, so hit testing alone misses covered controls.
    const { box } = during.notice;
    for (const [selector, { rect: [x, y, w, h] }] of Object.entries(during.targets)) {
      if (selector === 'canvas' || selector === '.picture') continue;
      expect(box.right <= x || box.left >= x + w || box.bottom <= y || box.top >= y + h,
        `Notice covers ${selector}`).toBe(true);
    }
    expect(during.notice).toMatchObject({
      color: 'rgb(227, 232, 235)', background: 'rgba(16, 22, 27, 0.937)', opacity: '1',
    });
  }
  expect(Object.keys(during.targets)).toEqual(Object.keys(before.targets));
  for (const [selector, { rect, receivesTouch, fits }] of Object.entries(during.targets)) {
    const delta = rect.map((value, index) => Math.abs(value - before.targets[selector].rect[index]));
    expect(Math.max(...delta), `${selector} x/y/width/height changes: ${delta}`).toBeLessThanOrEqual(1);
    // The center of the D-pad is intentionally blank and is hit by the group itself.
    expect(receivesTouch, selector).toBe(true);
    expect(fits, selector).toBe(true);
  }
}

async function openGame(page, disk) {
  await page.addInitScript(() => {
    const instantiate = WebAssembly.instantiate;
    WebAssembly.instantiate = async (...args) => {
      const result = await instantiate(...args);
      window.machine = result.instance.exports;
      return result;
    };
  });
  await page.goto('./');
  await expect(page.locator('#change-cartridge')).toBeEnabled();
  // Exercise all four individual direction targets in the layout matrix.
  if (await page.locator('#directional-input').isVisible()) {
    await page.locator('#directional-input').selectOption('dpad');
    await page.evaluate(() => scrollTo(0, 0));
  }
  if (disk) await page.locator('#bios').setInputFiles(fixture('fds-bios.rom'));
  await page.locator('#rom').setInputFiles(fixture(disk ? 'fds-relay.fds' : 'diagnostic.nes'));
  await page.waitForFunction(([address, value]) => window.machine.debug_peek_ram(address) === value,
    disk ? [0x10, 1] : [0, 0xa5]);
}

async function checkGestures(page, selectors, blocked) {
  for (const selector of selectors) {
    const result = await page.locator(selector).evaluate(element => {
      const canceled = type => !element.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
      return {
        unselectable: getComputedStyle(element).userSelect === 'none',
        select: canceled('selectstart'), drag: canceled('dragstart'), menu: canceled('contextmenu'),
      };
    });
    expect(result, selector).toEqual({ unselectable: blocked, select: blocked, drag: blocked, menu: blocked });
  }
}

test('only gameplay suppresses native gestures on the page and in fullscreen', async ({ page }) => {
  await openGame(page, true);
  await checkGestures(page, ['.player', '.toolbar', '#play', '#hold-speed svg'], true);
  await checkGestures(page, ['#inserted', '#cartridge-heading', '.options label:first-child',
    '#help p:first-of-type', '#warnings', '#volume'], false);
  for (const fullscreen of [false, true]) {
    if (fullscreen) {
      await page.locator('#fullscreen').click();
      await expect(page.locator(':fullscreen #exit-fullscreen')).toBeVisible();
    }
    await checkGestures(page, ['.screen', '.picture', 'canvas', '#disk-side-label', '#disk-toggle',
      '#hold-rewind', '#state-target'], true);
    await checkGestures(page, ['#disk-side', '#speed-multiplier', '#status', '#fullscreen-save-message'], false);
    await page.locator('#disk-side-label').dblclick();
    expect(await page.evaluate(() => getSelection().toString())).toBe('');
    await page.locator('#choose-state').click();
    await checkGestures(page, ['#state-picker-title', '#state-message'], false);
    await page.locator('#state-picker-title').dblclick({ position: { x: 8, y: 8 } });
    expect(await page.evaluate(() => getSelection().toString().trim())).toBe('Save');
    await page.locator('#close-state-picker').click();
  }
});

for (const { name, viewport, media = ['NES', 'FDS'] } of geometries) {
  test.describe(name, () => {
    test.use({ viewport, hasTouch: true, isMobile: true });

    for (const game of media) {
      test(`${game} save feedback keeps the picture and every touch target stationary`, async ({ page, context }, testInfo) => {
        await page.addInitScript(() => {
          const put = IDBObjectStore.prototype.put;
          IDBObjectStore.prototype.put = function (...args) {
            if (window.failSnapshot && this.name === 'snapshots') {
              if (window.failSnapshot === 'quota') throw new DOMException('Full', 'QuotaExceededError');
              throw new Error('Injected storage failure.');
            }
            return put.apply(this, args);
          };
        });
        const disk = game === 'FDS';
        await openGame(page, disk);
        const status = page.locator('#status');
        const save = page.locator('#save-state');
        const load = page.locator('#load-state');
        const pad = page.locator(disk ? '[data-pad="2"]' : '[data-pad="1"]');
        const client = await context.newCDPSession(page);

        async function pressAndReleasePad(button) {
          const { x, y, width, height } = await button.boundingBox();
          await client.send('Input.dispatchTouchEvent', {
            type: 'touchStart', touchPoints: [{ x: x + width / 2, y: y + height / 2 }],
          });
          await expect(button).toHaveAttribute('data-active', '');
          await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
          await expect(button).not.toHaveAttribute('data-active', '');
        }

        async function writeDiskProgress() {
          const [position, destination, deliveries] = await page.evaluate(() =>
            [0x11, 0x18, 0x13].map(address => window.machine.debug_peek_ram(address)));
          await page.locator('canvas').focus();
          if (Math.abs(destination - position) > 2) {
            const key = position < destination ? 'ArrowRight' : 'ArrowLeft';
            await page.keyboard.down(key);
            await page.waitForFunction(([destination, movingRight]) => {
              const position = window.machine.debug_peek_ram(0x11);
              return movingRight ? position >= destination - 2 : position <= destination + 2;
            }, [destination, position < destination]);
            await page.keyboard.up(key);
          }
          await page.keyboard.down('x');
          await page.waitForFunction(deliveries => window.machine.debug_peek_ram(0x13) === deliveries + 1, deliveries);
          await page.keyboard.up('x');
        }

        for (const mode of ['normal', 'fullscreen']) {
          if (mode === 'fullscreen') {
            await page.locator('#fullscreen').tap();
            await expect(page.locator(':fullscreen #save-state')).toBeVisible();
          }
          const before = await layout(page);
          expect(before.scroll).toEqual([0, 0]);
          expect(before.targets['[data-pad="16"]']).toBeDefined();
          await save.tap();
          await expect(status).toHaveText('State saved.');
          sameLayout(before, await layout(page));
          await pressAndReleasePad(pad);
          await page.screenshot({ path: testInfo.outputPath(`${game.toLowerCase()}-${name.replaceAll(' ', '-')}-${mode}.png`) });

          if (disk) await writeDiskProgress();
          await expect(status).toBeEmpty();
          sameLayout(before, await layout(page));
          await load.tap();
          await expect(status).toHaveText('State loaded.');
          sameLayout(before, await layout(page));

          for (const [failure, detail] of [
            ['write', 'Check browser storage and try again. Injected storage failure.'],
            ['quota', 'Browser storage is full. Free up device storage and retry.'],
          ]) {
            await page.evaluate(value => { window.failSnapshot = value; }, failure);
            await save.tap();
            await expect(status).toHaveText(`Could not save the state. ${detail}`);
            sameLayout(before, await layout(page));
          }
          await page.evaluate(() => { window.failSnapshot = false; });
          await save.tap();
          await expect(status).toHaveText('State saved.');
          await expect(status).toBeEmpty();
          sameLayout(before, await layout(page));
        }

        if (name === '500px short landscape') {
          const saveData = page.locator('#save-data');
          const profiles = page.getByRole('dialog', { name: 'Save data' });
          await page.locator('#more-controls').tap();
          await saveData.tap();
          await profiles.getByRole('button', { name: 'Duplicate current' }).tap();
          await expect(profiles).toBeHidden();
          await page.locator('#close-menu').tap();
          await page.locator('#exit-fullscreen').tap();
          await expect(page.locator(':fullscreen')).toHaveCount(0);
          await expect(page.locator('#active-save-name')).toHaveText('Save 2');

          const start = page.getByRole('button', { name: 'Start', exact: true });
          await pressAndReleasePad(start);
          await page.locator('#more-controls').tap();
          await expect(page.locator('#player-menu #save-data')).toBeVisible();
          await saveData.tap();
          await expect(profiles.getByRole('button', { name: 'Save 2', exact: true })).toHaveAttribute('aria-current', 'true');
        }
      });
    }
  });
}

for (const height of [650, 800]) {
  test(`desktop scale presets keep their dimensions during save feedback at height ${height}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height });
    await openGame(page, false);
    const scale = page.locator('#scale');
    const save = page.locator('#save-state');
    const status = page.locator('#status');

    for (const [preset, width, pictureHeight] of [['1', 256, 240], ['2', 512, 480], ['3', 768, 720], ['fit', 640, 600]]) {
      await scale.selectOption(preset);
      await page.locator('.toolbar').scrollIntoViewIfNeeded();
      const before = await layout(page);
      expect(before.targets['.picture'].rect.slice(2), preset).toEqual([width, pictureHeight]);
      expect(before.targets['#scale'].fits, preset).toBe(true);

      await save.click();
      await expect(status).toHaveText('State saved.');
      const during = await layout(page);
      expect(during, preset).toEqual({ ...before, notice: expect.any(Object), statusFits: true });
      if (preset === '3') await page.screenshot({ path: testInfo.outputPath(`desktop-1280x${height}-3x.png`) });
      await expect(status).toBeEmpty();
      expect(await layout(page)).toEqual(before);
    }
  });
}

test.describe('short landscape drive status', () => {
  test.use({ viewport: { width: 568, height: 320 }, hasTouch: true, isMobile: true });

  test('loading an inserted FDS side keeps fullscreen video and controls stationary', async ({ page }) => {
    await openGame(page, true);
    const play = page.locator('#play');
    const diskStatus = page.locator('#disk-status');
    const side = page.locator('#disk-side');
    const status = page.locator('#status');
    await play.tap();
    await expect(play).toHaveText('Play');
    await page.locator('#fullscreen').tap();
    await expect(diskStatus).toHaveText('Inserted');
    await page.locator(':fullscreen #save-state').tap();
    await expect(status).toHaveText('State saved.');

    await page.locator('#more-controls').tap();
    await side.selectOption('1');
    await expect(diskStatus).toHaveText('Changing side…');
    await page.locator('#close-menu').tap();
    const changingSide = await layout(page);
    await page.locator(':fullscreen #load-state').tap();
    await expect(status).toHaveText('State loaded.');
    await expect(diskStatus).toHaveText('Inserted');
    await expect(side).toHaveValue('0');
    await expect(play).toHaveText('Play');
    sameLayout(changingSide, await layout(page));
  });
});

test.describe('short portrait touch play', () => {
  test.use({ viewport: { width: 320, height: 568 }, hasTouch: true, isMobile: true });

  test('rewind and speed support touch holds in normal and fullscreen play', async ({ page, context }) => {
    await openGame(page, true);
    const cdp = await context.newCDPSession(page);
    const speed = page.locator('#hold-speed');
    const multiplier = page.locator('#speed-multiplier');
    const a = page.locator('[data-pad="1"]');
    const point = async (target, id) => {
      const { x, y, width, height } = await target.boundingBox();
      return { x: x + width / 2, y: y + height / 2, id };
    };
    const touch = (type, touchPoints = []) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints });

    for (const fullscreen of [false, true]) {
      if (fullscreen) {
        await page.locator('#fullscreen').tap();
        await expect(page.locator(':fullscreen #speed-controls')).toBeVisible();
      }
      await multiplier.selectOption(fullscreen ? '0.5' : '4');
      await expect(speed).not.toHaveAttribute('data-active');
      await expect(speed.locator(fullscreen ? '.slow-speed' : '.fast-speed')).toBeVisible();
      const before = await layout(page);
      await touch('touchStart', [await point(speed, 1), await point(a, 2)]);
      await expect(speed).toHaveAttribute('data-active', '');
      await expect(a).toHaveAttribute('data-active', '');
      sameLayout(before, await layout(page));
      await touch(fullscreen ? 'touchCancel' : 'touchEnd');
      await expect(speed).not.toHaveAttribute('data-active');
      await expect(a).not.toHaveAttribute('data-active');

      const rewind = page.locator('#hold-rewind');
      await expect(rewind).toBeEnabled();
      await touch('touchStart', [await point(rewind, 1)]);
      await expect(rewind).toHaveAttribute('data-active', '');
      sameLayout(before, await layout(page));
      await touch(fullscreen ? 'touchCancel' : 'touchEnd');
      await expect(rewind).not.toHaveAttribute('data-active');
      await expect(page.locator('#save-state')).toBeEnabled();
    }

    await page.locator('#exit-fullscreen').tap();
    await expect(page.locator('#speed-multiplier')).toHaveValue('0.5');
  });
});

test.describe('short portrait storage quota', () => {
  test.use({ viewport: { width: 320, height: 568 }, hasTouch: true, isMobile: true });

  for (const mode of ['normal', 'fullscreen']) {
    test(`a browser storage quota error fits and keeps the current game in ${mode}`, async ({ page }) => {
      await page.addInitScript(() => {
        const write = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, data) {
          if (key === window.failedSramKey) throw new DOMException('Injected SRAM write failure', 'QuotaExceededError');
          return write.call(this, key, data);
        };
      });
      await openGame(page, false);
      const play = page.locator('#play');
      const status = page.locator('#status');
      const load = page.locator('#load-state');
      const canvasImage = () => page.locator('canvas').evaluate(canvas => canvas.toDataURL());
      const sram = () => page.evaluate(() => window.machine.debug_peek_ram(0x6000));
      const storedSram = () => page.evaluate(() => {
        const key = Object.keys(localStorage).find(key => key.startsWith('nes-rust-neo/battery-v1/'));
        return key ? atob(localStorage.getItem(key)).charCodeAt(0) : null;
      });
      await expect.poll(sram).toBe(0);
      await page.locator('#save-state').tap();
      await expect(status).toHaveText('State saved.');
      await page.locator('canvas').focus();
      await page.keyboard.down('x');
      await expect.poll(sram).toBe(1);
      await page.keyboard.up('x');
      await play.tap();
      await expect(play).toHaveText('Play');
      await expect.poll(storedSram).toBe(1);
      const currentFrame = await canvasImage();

      await page.evaluate(() => {
        window.failedSramKey = Object.keys(localStorage).find(key => key.startsWith('nes-rust-neo/battery-v1/'));
      });

      if (mode === 'fullscreen') {
        await page.locator('#fullscreen').tap();
        await expect(page.locator(':fullscreen #load-state')).toBeVisible();
      }
      const before = await layout(page);
      expect(before.scroll).toEqual([0, 0]);
      await load.tap();
      await expect(status).toHaveText(/Could not load the state/);
      sameLayout(before, await layout(page));
      await expect(status).toHaveText('Could not load the state. Browser storage is full. Free up device storage and retry.');
      expect(await sram()).toBe(1);
      expect(await storedSram()).toBe(1);
      expect(await canvasImage()).toBe(currentFrame);
      await expect(play).toHaveText('Play');

      await page.evaluate(() => { delete window.failedSramKey; });
      await load.tap();
      await expect(status).toHaveText('State loaded.');
      expect(await sram()).toBe(0);
      await expect(play).toHaveText('Play');
    });
  }
});

test.describe('mobile player', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

  // Resize the emulated screen without asking the window manager to resize
  // the fullscreen browser window. Exercise both notch positions.
  async function setScreen(client, width, height, right = 0) {
    await client.send('Emulation.setDeviceMetricsOverride', {
      width, height, deviceScaleFactor: 1, mobile: true,
      screenOrientation: width < height ? { type: 'portraitPrimary', angle: 0 }
        : right ? { type: 'landscapeSecondary', angle: 270 } : { type: 'landscapePrimary', angle: 90 },
    });
  }

  async function rotate(client, width, height, left = 0, right = 0, bottom = 0, top = 0) {
    await setScreen(client, width, height, right);
    await client.send('Emulation.setSafeAreaInsetsOverride', { insets: { top, left, right, bottom } });
  }

  async function gapBetween(left, right) {
    const a = await left.boundingBox();
    const b = await right.boundingBox();
    return { x: (a.x + a.width + b.x) / 2, y: a.y + a.height / 2 };
  }

  async function holdAndSlide(page, client, { x, y }, dx, dy = 0) {
    const touch = (type, ...touchPoints) => client.send('Input.dispatchTouchEvent', { type, touchPoints });
    await touch('touchStart', { x, y });
    await page.waitForTimeout(750); // Hold through the long-press threshold.
    await touch('touchMove', { x: x + dx, y: y + dy });
    await touch('touchEnd');
  }

  for (const fullscreen of [false, true]) {
    test(`compact More protects gameplay drags in ${fullscreen ? 'fullscreen' : 'normal'} play`, async ({ page, context }) => {
      await openGame(page, false);
      const client = await context.newCDPSession(page);
      if (fullscreen) {
        await page.locator('#fullscreen').tap();
        await expect(page.locator(':fullscreen #exit-fullscreen')).toBeVisible();
      }
      const inset = fullscreen ? 30 : 0;
      await rotate(client, 480, 240, 0, 0, inset, inset);
      await page.locator('#more-controls').tap();
      const actions = ['#play', '#reset'];
      if (fullscreen) actions.push('#save-state');
      for (const selector of actions) {
        await page.locator(`#menu-options ${selector}`).dragTo(page.locator('#menu-title'));
        expect(await page.evaluate(() => getSelection().isCollapsed), selector).toBe(true);
      }
      await checkGestures(page, ['#menu-options', ...actions, '#choose-state', '#state-target', '#save-data', '#mute'], true);
      if (fullscreen) await checkGestures(page, ['#menu-options #state-controls', '#load-state'], true);
      await checkGestures(page, ['#menu-title', '#status', '.direction-setting', '.wake-setting', '#menu-volume',
        '#volume', '#menu-speed', '#speed-multiplier', '#toggle-pads'], false);
      await page.locator('#menu-title').dblclick({ position: { x: 8, y: 8 } });
      expect(await page.evaluate(() => getSelection().toString().trim())).toBe('Player');
    });
  }

  test('short slides from the Save/Load gap preserve live and saved progress', async ({ page, context }) => {
    await openGame(page, false);
    const client = await context.newCDPSession(page);
    const save = page.locator('#save-state');
    const load = page.locator('#load-state');
    const progress = () => page.evaluate(() => window.machine.debug_peek_ram(0x6000));
    await save.tap();
    await expect(load).toBeEnabled();
    await page.locator('canvas').focus();
    await page.keyboard.down('x');
    await expect.poll(progress).toBe(1);
    await page.keyboard.up('x');
    await page.evaluate(() => {
      window.stateClicks = [];
      for (const button of document.querySelectorAll('#save-state, #load-state')) {
        button.addEventListener('click', () => window.stateClicks.push(button.id));
      }
    });

    for (const layout of ['portrait', 'fullscreen', 'more']) {
      if (layout === 'fullscreen') {
        await page.locator('#fullscreen').tap();
        await rotate(client, 844, 390);
        await expect(page.locator(':fullscreen[data-landscape] #save-state')).toBeVisible();
      } else if (layout === 'more') {
        await rotate(client, 480, 240, 0, 0, 30, 30);
        await expect(page.locator(':fullscreen #player-menu #state-controls')).toBeAttached();
        await page.locator('#more-controls').tap();
        await save.scrollIntoViewIfNeeded();
      }
      const gap = await gapBetween(save, load);
      expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y).id, gap)).toBe('state-controls');
      for (const [dx, dy] of [[-7, 0], [7, 0], [0, 5]]) {
        await holdAndSlide(page, client, gap, dx, dy);
        expect(await page.evaluate(() => window.stateClicks)).toEqual([]);
        expect(await progress()).toBe(1);
      }
    }
    // Keyboard activation still loads the original, unmodified snapshot.
    await load.press('Enter');
    await expect(page.locator('#status')).toHaveText('State loaded.');
    expect(await progress()).toBe(0);
  });

  test('slides from the Mute/Volume gap leave volume unchanged and direct drags work', async ({ page, context }) => {
    await openGame(page, false);
    const client = await context.newCDPSession(page);
    const volume = page.locator('#volume');
    const gap = await gapBetween(page.locator('#mute'), volume);
    // Catch even a transient change on touchstart, before the slide.
    await volume.evaluate(input => {
      window.volumeChanges = [];
      input.addEventListener('input', () => window.volumeChanges.push(input.value));
    });
    // At the midpoint Chromium targets the input. Just left of it the
    // touch can start on the button and generate a mousedown on the input.
    for (const x of [gap.x, gap.x - 1.5]) {
      await holdAndSlide(page, client, { x, y: gap.y }, 7);
      expect(await page.evaluate(() => window.volumeChanges)).toEqual([]);
      await expect(volume).toHaveValue('100');
    }
    const { x, y, width, height } = await volume.boundingBox();
    const drag = (type, offset) => client.send('Input.dispatchTouchEvent', {
      type, touchPoints: [{ x: x + offset, y: y + height / 2 }],
    });
    await drag('touchStart', width - 8);
    await drag('touchMove', width / 2);
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(volume).toHaveValue('50');
  });

  test('only a direct tap opens the speed selector after slides from the gap', async ({ page, context }) => {
    await openGame(page, false);
    const client = await context.newCDPSession(page);
    const multiplier = page.locator('#speed-multiplier');
    const gap = await gapBetween(page.locator('#hold-speed'), multiplier);
    const open = page.locator('#speed-multiplier:open');
    for (const x of [gap.x, gap.x - 1.5]) {
      await holdAndSlide(page, client, { x, y: gap.y }, 7);
      await expect(open).toHaveCount(0);
    }
    await multiplier.tap();
    await expect(open).toHaveCount(1);
    await page.keyboard.press('Escape');
  });

  test('touch drags across the player leave no selection or neighboring press', async ({ page, context }) => {
    await openGame(page, true);
    const client = await context.newCDPSession(page);
    const touch = (type, ...touchPoints) => client.send('Input.dispatchTouchEvent', { type, touchPoints });
    const center = async selector => {
      const { x, y, width, height } = await page.locator(selector).boundingBox();
      return { x: x + width / 2, y: y + height / 2 };
    };
    for (const fullscreen of [false, true]) {
      if (fullscreen) {
        await page.locator('#fullscreen').tap();
        await rotate(client, 844, 390);
        await expect(page.locator(':fullscreen[data-landscape]')).toBeVisible();
      }
      await checkGestures(page, ['.game-presentation', '.left-controls', '#dpad', '.action-buttons',
        '[data-pad="1"]', '#right-tools', '#more-controls', '#hold-speed'], true);
      // Exercise More independently of the canceled rewind drag.
      const menu = page.locator('#player-menu');
      await page.locator('#more-controls').tap();
      await expect(menu).toBeVisible();
      await checkGestures(page, ['#menu-title', '.direction-setting', '.wake-setting', '#slide-input', '#disk-side', '#status'], false);
      await checkGestures(page, ['#disk-side-label', '#disk-toggle'], true);
      // With combinations off Chromium must not redirect the gap to A or B.
      await page.locator('#adjacent-combinations').uncheck();
      await page.locator('#close-menu').tap();
      await expect(menu).toBeHidden();

      for (const [selector, held] of [
        ['canvas', false], ['.action-buttons', false],
        ['[data-pad="1"]', true], ['#hold-speed', true], ['#hold-rewind', true],
      ]) {
        if (held) await expect(page.locator(selector)).toBeEnabled();
        await touch('touchStart', await center(selector));
        if (held) {
          await expect(page.locator(selector)).toHaveAttribute('data-active', '');
        } else {
          // Give the emulator a frame to sample any misdirected input.
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          await expect(page.locator('.touch [data-active]')).toHaveCount(0);
        }
        await touch('touchMove', await center('#more-controls'));
        await touch(fullscreen ? 'touchCancel' : 'touchEnd');
        await expect(menu).toBeHidden();
        await expect(page.locator('.touch [data-active]')).toHaveCount(0);
        expect(await page.evaluate(() => getSelection().toString())).toBe('');
      }
      await expect(page.locator('#save-state')).toBeEnabled();
    }
  });

  test('fresh launch keeps Open game over the safe picture and the player in view', async ({ page, context }) => {
    const client = await context.newCDPSession(page);
    const opener = page.getByRole('button', { name: 'Open game', exact: true });
    for (const [width, height, left, bottom, top] of [[390, 844, 0, 34, 47], [844, 390, 44, 21, 0]]) {
      await rotate(client, width, height, left, 0, bottom, top);
      await page.goto('./');
      await expect(opener).toBeEnabled();
      const { x, y, width: w, height: h } = await opener.boundingBox();
      expect(x >= left && y >= top && x + w <= width && y + h <= height - bottom).toBe(true);
      expect(await page.locator('#game-presentation').boundingBox()).toEqual({ x: 0, y: 0, width, height });
      const picture = await page.locator('.picture').boundingBox();
      expect(x + w / 2).toBeCloseTo(picture.x + picture.width / 2, 1);
      expect(y + h / 2).toBeCloseTo(picture.y + picture.height / 2, 1);
      await opener.tap();
      await expect(page.locator('#cartridge-picker')).toBeVisible();
      await page.keyboard.press('Escape');
    }
  });

  function checkSystemGap(targets, system, neighbors, minimum) {
    const rect = mask => targets[`[data-pad="${mask}"]`].rect;
    const [x, y, w, h] = rect(system);
    const distances = neighbors.map(mask => {
      const [a, b, width, height] = rect(mask);
      return Math.hypot(Math.max(0, a - x - w, x - a - width), Math.max(0, b - y - h, y - b - height));
    });
    expect(Math.min(...distances), system === 4 ? 'Select gap' : 'Start gap').toBeGreaterThanOrEqual(minimum);
  }

  async function checkFit(page, width, height, left = 0, right = 0, bottom = 0, top = 0, pads = true) {
    const usable = width - left - right;
    const available = height - top - bottom;
    const sideways = width > height;
    const center = left + usable / 2;
    if (sideways) {
      const expected = Math.min(usable - (pads ? 264 : 88), available * 256 / 240);
      await expect.poll(async () => (await page.locator('canvas').boundingBox()).width).toBeCloseTo(expected, 1);
    }
    // Let the ResizeObserver redistribute controls even on a height-only resize.
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const { targets, scroll } = await layout(page);
    const [x, y, w, h] = targets.canvas.rect;
    expect(scroll).toEqual([0, 0]);
    expect(targets['.picture'].rect).toEqual(targets.canvas.rect);
    expect(h).toBeCloseTo(w * 240 / 256, 1);
    expect(x + w / 2).toBeCloseTo(center, 1);
    if (sideways) expect(y + h / 2).toBeCloseTo(top + available / 2, 1);
    else {
      expect(y).toBeGreaterThanOrEqual(top);
      expect(w).toBeGreaterThanOrEqual(Math.min(usable, (available - 304) * 256 / 240) - 1);
    }
    const boxes = [];
    for (const [name, { rect, receivesTouch }] of Object.entries(targets)) {
      if (['.picture', '#dpad', 'canvas'].includes(name)) continue;
      const [a, b, size, tall] = rect;
      expect(receivesTouch, name).toBe(true);
      if (name === '.face-pair') expect([size, tall]).toEqual([28, 40]);
      else expect(Math.min(size, tall), name).toBeGreaterThanOrEqual(44);
      expect(a >= left && b >= top && a + size <= width - right && b + tall <= height - bottom, name).toBe(true);
      if (sideways) expect(a + size <= x || a >= x + w, name).toBe(true);
      else expect(b, name).toBeGreaterThanOrEqual(y + h);
      for (const [other, [ox, oy, ow, oh]] of boxes) {
        expect(a >= ox + ow || a + size <= ox || b >= oy + oh || b + tall <= oy, name + ' / ' + other).toBe(true);
      }
      boxes.push([name, rect]);
    }
    const fullscreen = await page.evaluate(() => Boolean(document.fullscreenElement));
    for (const selector of ['#hold-speed', '#hold-rewind', '#more-controls', fullscreen ? '#exit-fullscreen' : '#fullscreen']) {
      expect(targets[selector].rect[0], selector).toBeGreaterThanOrEqual(center);
    }
    for (const id of ['#mute', '#volume', '#speed-multiplier']) {
      if (targets[id]) expect(targets[id].rect[0], id).toBeGreaterThanOrEqual(center);
    }
    for (const id of ['#save-data', '#choose-state', '#save-state', '#load-state']) {
      if (targets[id]) expect(targets[id].rect[0] + targets[id].rect[2], id).toBeLessThanOrEqual(center);
    }
    if (pads) {
      const [pairX, pairY] = targets['.face-pair'].rect;
      const [bx, by, bw] = targets['[data-pad="2"]'].rect;
      const [ax, ay] = targets['[data-pad="1"]'].rect;
      expect([bx + bw, ax]).toEqual([pairX, pairX + 28]);
      expect(by - ay).toBe(available < 240 ? 0 : 12);
      expect(pairY + 40).toBeLessThan(targets['[data-pad="8"]'].rect[1]);
      for (const mask of [16, 32, 64, 128, 4]) expect(targets[`[data-pad="${mask}"]`].rect[0]).toBeLessThan(center);
      for (const mask of [1, 2, 8]) expect(targets[`[data-pad="${mask}"]`].rect[0]).toBeGreaterThanOrEqual(center);
      const minimum = available >= 300 ? 20 : available >= 240 ? 12 : 1;
      checkSystemGap(targets, 4, [16, 32, 64, 128], minimum);
      checkSystemGap(targets, 8, [1, 2], minimum);
      if (available >= 240) {
        for (const id of ['#save-state', '#load-state']) expect(targets[id], id).toBeDefined();
        if (sideways && x - left >= 178) expect(targets['#choose-state']).toBeDefined();
      }
      if (available >= 304) {
        for (const id of ['#choose-state', '#mute', '#volume']) expect(targets[id], id).toBeDefined();
      }
    }
    return targets;
  }

  test('normal and fullscreen share safe touch geometry through rotation and browser chrome changes', async ({ page, context }) => {
    await openGame(page, false);
    const client = await context.newCDPSession(page);
    for (const size of [
      [390, 844], [375, 812], [360, 640], [320, 568], [390, 844, 0, 0, 34, 47],
      [844, 390], [812, 375], [640, 360], [844, 300], [640, 300], [480, 240],
      [844, 251], [844, 252], [844, 253], [844, 254], [844, 240], [596, 240], [532, 180],
      [844, 390, 44, 0, 21], [812, 375, 0, 44, 21], [480, 240, 0, 0, 30, 30],
    ]) {
      await rotate(client, ...size);
      const before = await checkFit(page, ...size);
      if (size[1] === 240) {
        // Two right rows. Wider navigation can absorb just mute or both audio controls.
        const [x, , w] = before.canvas.rect;
        const gutter = size[0] - x - w;
        expect(Boolean(before['#mute'])).toBe(gutter >= 144);
        expect(Boolean(before['#volume'])).toBe(gutter >= 194);
      }
      await page.locator('#fullscreen').tap();
      await expect(page.locator(':fullscreen #exit-fullscreen')).toBeVisible();
      const after = await checkFit(page, ...size);
      expect(after['#exit-fullscreen'].rect).toEqual(before['#fullscreen'].rect);
      expect(after.canvas.rect).toEqual(before.canvas.rect);
      await page.locator('#exit-fullscreen').tap();
      await expect(page.locator(':fullscreen')).toHaveCount(0);
    }
  });

  test('both joysticks preserve FDS picture, pad bounds and every neighboring target', async ({ page, context }) => {
    test.setTimeout(60_000);
    await openGame(page, true);
    const client = await context.newCDPSession(page);
    const select = page.locator('#directional-input');
    const pad = page.locator('#dpad');
    for (const size of [
      [390, 844], [375, 812], [360, 640], [390, 844, 0, 0, 34, 47],
      [844, 390], [812, 375], [640, 360], [844, 300], [480, 240],
      [844, 390, 44, 0, 21], [812, 375, 0, 44, 21], [480, 240, 0, 0, 30, 30],
    ]) {
      await rotate(client, ...size);
      for (const fullscreen of [false, true]) {
        if (fullscreen) {
          await page.locator('#fullscreen').tap();
          await expect(page.locator(':fullscreen #exit-fullscreen')).toBeVisible();
        }
        const expected = await checkFit(page, ...size);
        for (const mask of [16, 32, 64, 128]) delete expected[`[data-pad="${mask}"]`];
        expect(expected['#dpad'].rect.slice(2)).toEqual([132, 132]);
        for (const input of ['fixed', 'floating', 'dpad']) {
          await page.locator('#more-controls').tap();
          await select.scrollIntoViewIfNeeded();
          const rect = await checkUnobstructed(select);
          expect(rect.height).toBeGreaterThanOrEqual(44);
          await select.selectOption(input);
          await page.locator('#close-menu').tap();
          await expect(pad).toHaveAttribute('data-input', input);
          if (input !== 'dpad') expect((await layout(page)).targets).toEqual(expected);
        }
      }
      await page.locator('#exit-fullscreen').tap();
      await expect(page.locator(':fullscreen')).toHaveCount(0);
    }
  });

  test('touches at the cluster edges, A+B and purposeful system input stay independent', async ({ page, context }) => {
    await openGame(page, false);
    const client = await context.newCDPSession(page);
    const touch = (type, touchPoints = []) => client.send('Input.dispatchTouchEvent', { type, touchPoints });
    const pad = mask => page.locator(`[data-pad="${mask}"]`);
    const point = async (button, id, edge = false) => {
      const { x, y, width, height } = await button.boundingBox();
      return { x: x + width / 2, y: y + (edge ? height - 2 : height / 2), id };
    };
    for (const size of [[360, 640], [640, 360], [480, 240]]) {
      await rotate(client, ...size);
      await checkFit(page, ...size);
      await touch('touchStart', [await point(pad(32), 1, true), await point(pad(2), 2, true)]);
      for (const mask of [32, 2]) await expect(pad(mask)).toHaveAttribute('data-active', '');
      await expect(page.locator('.system[data-active]')).toHaveCount(0);
      await touch('touchEnd');
      for (const masks of [[1, 2], [4, 8]]) {
        await touch('touchStart', [await point(pad(masks[0]), 1), await point(pad(masks[1]), 2)]);
        for (const mask of masks) await expect(pad(mask)).toHaveAttribute('data-active', '');
        await touch('touchCancel');
        await expect(page.locator('[data-pad][data-active]')).toHaveCount(0);
      }
    }

    const speed = page.locator('#hold-speed');
    // A chrome resize can move settings into More during a held gesture.
    // Release through the original capture targets after the layout changes.
    await rotate(client, 640, 360);
    await checkFit(page, 640, 360);
    await touch('touchStart', [await point(pad(128), 1), await point(speed, 2)]);
    await expect(speed).toHaveAttribute('data-active', '');
    await rotate(client, 640, 250);
    await expect(page.locator('#player-menu #volume')).toBeAttached();
    await touch('touchEnd');
    await expect(speed).not.toHaveAttribute('data-active');
    await expect(pad(128)).not.toHaveAttribute('data-active');

    for (const transition of [
      () => rotate(client, 390, 844),
      () => page.evaluate(() => document.getElementById('game-presentation').requestFullscreen()),
      () => page.evaluate(() => document.exitFullscreen()),
    ]) {
      await touch('touchStart', [await point(pad(128), 1), await point(speed, 2)]);
      await expect(speed).toHaveAttribute('data-active', '');
      await expect(pad(128)).toHaveAttribute('data-active', '');
      await transition();
      await expect(speed).not.toHaveAttribute('data-active');
      await expect(pad(128)).not.toHaveAttribute('data-active');
      await touch('touchEnd');
    }
  });

  test('Help and GitHub keep full touch targets below the player', async ({ page, context }) => {
    const client = await context.newCDPSession(page);
    await openGame(page, false);
    const nav = page.getByRole('navigation', { name: 'Information' });
    for (const [width, height] of [
      [390, 844], [375, 812], [360, 640], [844, 390], [812, 375], [640, 360], [568, 320],
    ]) {
      await rotate(client, width, height);
      await nav.scrollIntoViewIfNeeded();
      for (const target of [nav.locator('summary'), nav.getByRole('link', { name: 'GitHub' })]) {
        await expect(target).toBeInViewport({ ratio: 1 });
        const box = await target.boundingBox();
        expect(Math.min(box.width, box.height), `${target} at ${width}×${height}`).toBeGreaterThanOrEqual(44);
      }
    }
  });

  test('offline mobile play keeps page settings and game selection within reach', async ({ page, context }) => {
    const client = await context.newCDPSession(page);
    await openGame(page, false);
    await page.evaluate(async () => { await navigator.serviceWorker.ready; });
    await page.locator('#save-state').tap();
    await expect(page.locator('#status')).toHaveText('State saved.');
    await context.setOffline(true);
    const response = await page.reload();
    expect(response.fromServiceWorker()).toBe(true);
    await expect(page.locator('#load-state')).toBeEnabled();
    await rotate(client, 844, 390, 44, 0, 21);
    await checkFit(page, 844, 390, 44, 0, 21);
    await page.locator('#display').selectOption('pixel');
    await expect(page.locator('canvas')).toHaveCSS('image-rendering', 'pixelated');
    await page.locator('#change-cartridge').tap();
    expect(await page.evaluate(() => scrollY)).toBeGreaterThan(0);
    await expect(page.locator('#cartridge-picker')).toBeVisible();
    await page.keyboard.press('Escape');
    await page.locator('#help summary').tap();
    await expect(page.locator('.controls-reference')).toBeInViewport();
  });

  test('fits the safe rectangle across rotations and collapses only controls that need room', async ({ page, context }, info) => {
    await openGame(page, false);
    const client = await context.newCDPSession(page);
    const portrait = await page.locator('canvas').boundingBox();
    await page.locator('#fullscreen').tap();
    await expect(page.locator(':fullscreen #save-state')).toBeVisible();
    for (const size of [
      [844, 390], [812, 375], [640, 360], [568, 320], [500, 320], [480, 240],
      [744, 360], [596, 240], [640, 360, 32, 0, 16], [844, 390, 44, 0, 21], [844, 390, 0, 44, 21],
    ]) {
      await rotate(client, ...size);
      const targets = await checkFit(page, ...size);
      const [width, height] = size;
      if (width >= 812) {
        expect(targets.canvas.rect[2]).toBeGreaterThan(portrait.width);
        for (const id of ['#volume', '#mute', '#choose-state', '#save-data', '#speed-multiplier']) {
          expect(targets[id], id).toBeDefined();
        }
      }
      if (height === 320) {
        expect(targets['#volume']).toBeDefined();
        expect(targets['#mute']).toBeDefined();
        expect(targets['#choose-state']).toBeDefined();
      }
      if (height === 240) {
        expect(targets['#choose-state']).toBeUndefined();
        expect(Boolean(targets['#speed-multiplier'])).toBe(width === 596);
      }
      const shot = await client.send('Page.captureScreenshot');
      await info.attach(size.join('-'), { body: Buffer.from(shot.data, 'base64'), contentType: 'image/png' });
    }
    await page.locator('#more-controls').tap();
    await rotate(client, 390, 844);
    await expect(page.locator('#close-menu')).toBeFocused();
    await page.locator('#close-menu').tap();
    await expect(page.locator(':fullscreen #left-tools #choose-state')).toBeVisible();
    await page.locator('#exit-fullscreen').tap();
    await expect(page.locator('#right-tools #mute')).toBeVisible();
    expect(await page.locator('canvas').boundingBox()).toEqual(portrait);
  });

  test('short safe heights keep each gameplay target clear of the holds', async ({ page, context }) => {
    await openGame(page, false);
    const client = await context.newCDPSession(page);
    await page.locator('#fullscreen').tap();
    await expect(page.locator(':fullscreen #save-state')).toBeVisible();
    for (const inset of [24, 30]) {
      const size = [480, 240, 0, 0, inset, inset];
      await rotate(client, ...size);
      await expect(page.locator('#player-menu #state-controls')).toBeAttached();
      const targets = await checkFit(page, ...size);
      for (const mask of [1, 2, 4, 8, 16, 32, 64, 128]) {
        expect(targets[`[data-pad="${mask}"]`]).toBeDefined();
      }
    }
  });

  async function openCompactDiskMenu(page, context, inset, timing = 'before') {
    await openGame(page, true);
    const client = await context.newCDPSession(page);
    await page.locator('#fullscreen').tap();
    await expect(page.locator(':fullscreen #save-state')).toBeVisible();
    const applyInsets = () => client.send('Emulation.setSafeAreaInsetsOverride', {
      insets: { top: inset, bottom: inset, left: 0, right: 0 },
    });
    if (timing === 'before') await applyInsets();
    await setScreen(client, 480, 240);
    if (timing === 'after') {
      // Let the quick actions occupy the gutter before the insets move them into More.
      await expect(page.locator('#left-tools #state-controls')).toBeVisible();
      await applyInsets();
    }
    await expect(page.locator('#player-menu #state-controls')).toBeAttached();
    await page.locator('#more-controls').tap();
    await expect(page.locator('#close-menu')).toBeFocused();
  }

  async function checkUnobstructed(locator) {
    await expect(locator).toBeVisible();
    const result = await locator.evaluate(element => {
      const menu = element.closest('dialog').getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(element);
      const rect = element.id === 'status' ? range.getBoundingClientRect() : element.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const clear = [rect.top + 1, rect.top + rect.height / 2, rect.bottom - 1]
        .every(y => element.contains(document.elementFromPoint(x, y)));
      return { id: element.id, rect: rect.toJSON(), clear: clear && rect.top >= menu.top &&
        rect.bottom <= menu.bottom && rect.left >= menu.left && rect.right <= menu.right };
    });
    expect(result.clear, JSON.stringify(result)).toBe(true);
    return result.rect;
  }

  test('FDS controls in More keep full touch targets on short screens in normal and fullscreen play', async ({ page, context }) => {
    await openGame(page, true);
    const client = await context.newCDPSession(page);
    await rotate(client, 480, 240, 0, 0, 30, 30);
    for (const fullscreen of [false, true]) {
      if (fullscreen) {
        await page.locator('#fullscreen').tap();
        await expect(page.locator(':fullscreen #exit-fullscreen')).toBeVisible();
      }
      await page.locator('#more-controls').tap();
      for (const id of ['disk-side', 'disk-toggle']) {
        const control = page.locator(`#player-menu #${id}`);
        await expect(control).toBeEnabled();
        await control.scrollIntoViewIfNeeded();
        const { width, height } = await checkUnobstructed(control);
        expect(Math.min(width, height), id).toBeGreaterThanOrEqual(44);
      }
      await page.locator('#close-menu').tap();
    }
  });

  test('Tab and Shift+Tab keep every compact More control clear of the header', async ({ page, context }) => {
    await openCompactDiskMenu(page, context, 30);
    const controls = await page.locator('#player-menu :is(button, input, select):enabled:visible').all();
    await expect(controls[0]).toHaveId('close-menu');
    await checkUnobstructed(controls[0]);
    for (const [key, targets] of [['Tab', controls.slice(1)], ['Shift+Tab', controls.slice(0, -1).reverse()]]) {
      for (const target of targets) {
        await page.keyboard.press(key);
        await expect(target).toBeFocused();
        await checkUnobstructed(target);
      }
    }
  });

  for (const [inset, timing] of [[24, 'before'], [24, 'after'], [30, 'before'], [30, 'after']]) {
    test(`scrolled More shows Save and Load feedback with ${inset}px safe insets ${timing} rotation`, async ({ page, context }) => {
      await openCompactDiskMenu(page, context, inset, timing);
      const picture = await page.locator('canvas').boundingBox();
      const status = page.locator('#player-menu #status');
      const scroller = page.locator('#menu-body');
      const scroll = await scroller.evaluate(element => {
        element.scrollTop = element.scrollHeight;
        return element.scrollTop;
      });
      expect(scroll).toBeGreaterThan(0);
      const picker = page.locator('#player-menu #choose-state');
      await checkUnobstructed(picker);
      const pickerBounds = await picker.boundingBox();
      for (const [id, message] of [['save-state', 'State saved.'], ['load-state', 'State loaded.']]) {
        const action = page.locator(`#player-menu #${id}`);
        await checkUnobstructed(action);
        await action.tap();
        await expect(status).toHaveText(message);
        await checkUnobstructed(status);
        await checkUnobstructed(page.locator('#save-state'));
        await checkUnobstructed(page.locator('#load-state'));
        expect(await picker.boundingBox()).toEqual(pickerBounds);
        expect(await scroller.evaluate(element => element.scrollTop)).toBe(scroll);
        expect(await page.locator('canvas').boundingBox()).toEqual(picture);
      }
    });
  }

  async function checkMenuKeyboard(page, focused) {
    const speed = page.locator('#hold-speed');
    const right = page.locator('[data-pad="128"]');
    await expect(focused).toBeFocused();
    await expect(speed).toBeEnabled();
    async function checkBlocked() {
      await page.keyboard.down('f');
      await page.keyboard.down('ArrowRight');
      // Direction is sampled on the next animation frame.
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await expect(speed).not.toHaveAttribute('data-active');
      await expect(right).not.toHaveAttribute('data-active');
      await page.keyboard.up('ArrowRight');
      await page.keyboard.up('f');
    }
    await checkBlocked();
    // Even if the browser drops focus to BODY, the modal still owns the keyboard.
    await focused.blur();
    await expect(page.locator('body')).toBeFocused();
    await checkBlocked();
    await page.locator('#close-menu').tap();
    await expect(page.locator('#more-controls')).toBeFocused();
    await page.keyboard.down('f');
    await page.keyboard.down('ArrowRight');
    await expect(speed).toHaveAttribute('data-active', '');
    await expect(right).toHaveAttribute('data-active', '');
    await page.keyboard.up('ArrowRight');
    await page.keyboard.up('f');
    await expect(speed).not.toHaveAttribute('data-active');
    await expect(right).not.toHaveAttribute('data-active');
  }

  test('More keeps keyboard input inside the menu after compact Save and Load', async ({ page, context }) => {
    await openGame(page, false);
    const client = await context.newCDPSession(page);
    await page.locator('#fullscreen').tap();
    await expect(page.locator(':fullscreen #save-state')).toBeVisible();
    await rotate(client, 480, 240, 0, 0, 30, 30);
    for (const [id, message] of [['save-state', 'State saved.'], ['load-state', 'State loaded.']]) {
      await page.locator('#more-controls').tap();
      const action = page.locator(`#player-menu #${id}`);
      await action.tap();
      await expect(page.locator('#player-menu #status')).toHaveText(message);
      await checkUnobstructed(page.locator('#player-menu #status'));
      await checkMenuKeyboard(page, action);
    }
  });

  for (const failure of ['checkpoint', 'session']) {
    test(`More keeps a failed ${failure} visible until retry succeeds without resizing the picture`, async ({ page }) => {
      await page.setViewportSize({ width: 640, height: 360 });
      await openGame(page, false);
      await page.locator('#fullscreen').tap();
      const more = page.locator('#more-controls');
      const indicator = more.locator('#attention');
      const warning = page.locator('#player-menu #fullscreen-save-message');
      const retry = page.locator('#fullscreen-retry-save');
      await expect(more).toBeVisible();
      await expect(indicator).toBeHidden();
      const picture = await page.locator('canvas').boundingBox();
      await page.evaluate(failure => {
        window.failedWrites = 0;
        const fail = () => {
          window.failedWrites++;
          throw new DOMException('Full', 'QuotaExceededError');
        };
        const put = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function (...args) {
          if (window.failure === 'checkpoint' && this.name === 'snapshots' && args[1] === 'resume') fail();
          return put.apply(this, args);
        };
        const setItem = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
          if (window.failure === 'session' && key === 'nes-rust-neo/session-v1') fail();
          return setItem.call(this, key, value);
        };
        window.failure = failure;
        window.dispatchEvent(new PageTransitionEvent('pagehide'));
      }, failure);
      await expect(indicator).toBeVisible();
      expect(await page.locator('canvas').boundingBox()).toEqual(picture);
      await more.tap();
      await expect(warning).toContainText('Browser storage is full');
      const attempts = await page.evaluate(() => window.failedWrites);
      await retry.tap();
      await page.waitForFunction(previous => window.failedWrites > previous, attempts);
      await expect(warning).toBeVisible();
      await checkMenuKeyboard(page, retry);
      await page.locator('#exit-fullscreen').tap();
      await expect(page.locator('#warnings')).toContainText('Browser storage is full');
      await page.locator('#fullscreen').tap();
      await expect(indicator).toBeVisible();
      await more.tap();
      // Keep periodic checkpoints failing until the successful retry starts.
      await retry.evaluate(button => button.addEventListener('click', () => {
        window.failure = null;
      }, { capture: true, once: true }));
      await retry.tap();
      await expect(warning).toBeHidden();
      await expect(retry).toBeHidden();
      await expect(page.locator('#warnings')).toBeHidden();
      expect(await page.locator('canvas').boundingBox()).toEqual(picture);
      await checkMenuKeyboard(page, page.locator('#close-menu'));
      await expect(indicator).toBeHidden();
      expect(await page.locator('canvas').boundingBox()).toEqual(picture);
    });
  }

  test('empty landscape player keeps the menu and exit usable', async ({ page }) => {
    await page.setViewportSize({ width: 640, height: 360 });
    await page.goto('./');
    await expect(page.locator('#change-cartridge')).toBeEnabled();
    await page.locator('#fullscreen').press('Enter');
    await expect(page.locator(':fullscreen #exit-fullscreen')).toBeFocused();
    await expect(page.locator('#empty')).toBeVisible();
    await expect(page.locator('#choose-state')).toBeHidden();
    await expect(page.locator('#hold-speed')).toBeDisabled();
    await page.locator('#more-controls').tap();
    await page.locator('#close-menu').tap();
    await page.locator('#exit-fullscreen').tap();
    await expect(page.locator('#fullscreen')).toBeFocused();
  });

  test('the selected profile stays readable between the side tools and More', async ({ page, context }) => {
    const client = await context.newCDPSession(page);
    await rotate(client, 844, 390);
    await openGame(page, false);
    await page.locator('#save-data').tap();
    await page.getByRole('button', { name: 'Duplicate current' }).tap();

    async function checkProfile(container) {
      const name = page.locator(`${container} #active-save-name`);
      await expect(name).toBeVisible();
      await expect(name).toHaveText('Save 2');
      const contrast = await name.evaluate(element => {
        function luminance(rgb) {
          const [r, g, b] = rgb.match(/\d+/g).map(channel => {
            const c = channel / 255;
            return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        }
        const text = luminance(getComputedStyle(element).color);
        const background = luminance(getComputedStyle(element.closest('button')).backgroundColor);
        return (Math.max(text, background) + 0.05) / (Math.min(text, background) + 0.05);
      });
      expect(contrast, container).toBeGreaterThanOrEqual(4.5);
    }

    await checkProfile('#left-tools');
    await rotate(client, 568, 320);
    await page.locator('#more-controls').tap();
    await checkProfile('#menu-options');
    const fontSize = await page.locator('#active-save-name').evaluate(name => parseFloat(getComputedStyle(name).fontSize));
    expect(fontSize).toBeGreaterThanOrEqual(12);
    await page.locator('#close-menu').tap();
    await rotate(client, 844, 390);
    await checkProfile('#left-tools');
  });

  test('one set of preferences and state pickers works directly and in More', async ({ page, context }) => {
    const client = await context.newCDPSession(page);
    await page.setViewportSize({ width: 844, height: 390 });
    await openGame(page, false);
    await page.locator('#display').selectOption('pixel');
    await page.evaluate(() => scrollTo(0, 0));
    await page.locator('#fullscreen').tap();
    const more = page.locator('#more-controls');
    const menu = page.locator('#player-menu');
    await expect(more).toBeVisible();
    await expect(page.locator('canvas')).toHaveCSS('image-rendering', 'pixelated');
    await page.locator('#volume').fill('37');
    await page.locator('#mute').tap();
    await page.locator('#save-state').tap();
    await expect(page.locator('#load-state')).toBeEnabled();
    await page.locator('#choose-state').tap();
    await page.locator('#new-state').tap();
    await expect(page.locator('#load-state')).toBeDisabled();
    await page.locator('#save-data').tap();
    await expect(page.locator('#save-profiles [aria-current=true]')).toBeVisible();
    await page.locator('#close-save-data').tap();

    await rotate(client, 480, 240);
    await expect(page.locator('#volume')).toBeHidden();
    const picture = await page.locator('canvas').boundingBox();
    await more.tap();
    await expect(page.locator('#close-menu')).toBeFocused();
    await menu.getByRole('button', { name: 'Unmute' }).tap();
    await expect(menu.locator('#volume')).toHaveValue('37');
    await menu.locator('#volume').fill('61');
    await menu.locator('#speed-multiplier').selectOption('0.75');
    await menu.locator('#choose-state').tap();
    await page.getByRole('button', { name: /^Select state saved/ }).tap();
    await expect(menu.locator('#choose-state')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(more).toBeFocused();
    await page.locator('#load-state').tap();
    await expect(page.locator('#status')).toHaveText('State loaded.');
    expect(await page.locator('canvas').boundingBox()).toEqual(picture);
    await page.locator('#exit-fullscreen').tap();
    await expect(page.locator('#speed-multiplier')).toHaveValue('0.75');
    await expect(page.locator('#volume')).toHaveValue('61');
  });

  test('hidden pads let save and audio controls stack in narrow gutters in normal and fullscreen play', async ({ page, context }) => {
    await openGame(page, false);
    const client = await context.newCDPSession(page);
    await rotate(client, 640, 360, 44, 44);
    await page.locator('#more-controls').tap();
    await page.getByRole('button', { name: 'Hide touch pads' }).tap();
    await expect(page.locator('#dpad')).toBeHidden();

    for (const fullscreen of [false, true]) {
      if (fullscreen) {
        await page.locator('#fullscreen').tap();
        await expect(page.locator(':fullscreen #exit-fullscreen')).toBeVisible();
      }
      const targets = await checkFit(page, 640, 360, 44, 44, 0, 0, false);
      expect(targets.canvas.rect).toEqual([128, 0, 384, 360]);
      for (const id of ['#save-state', '#load-state', '#choose-state', '#save-data', '#mute', '#volume', '#speed-multiplier']) {
        expect(targets[id], id).toBeDefined();
      }
    }

    // Six rows still fit the multiplier, but the slider needs a seventh.
    await rotate(client, 600, 320, 44, 44);
    const compact = await checkFit(page, 600, 320, 44, 44, 0, 0, false);
    expect(compact['#speed-multiplier']).toBeDefined();
    await expect(page.locator('#menu-volume #volume')).toBeAttached();
  });

  test('touch pads can be hidden and restored explicitly without changing gamepad input', async ({ page }) => {
    await page.setViewportSize({ width: 500, height: 320 });
    await page.addInitScript(() => {
      const buttons = Array.from({ length: 16 }, () => ({ pressed: false }));
      window.buttons = buttons;
      navigator.getGamepads = () => [{ mapping: 'standard', index: 0, buttons, axes: [0, 0] }];
    });
    await openGame(page, false);
    await page.locator('#fullscreen').tap();
    await expect(page.locator(':fullscreen #dpad')).toBeVisible();
    const more = page.locator('#more-controls');
    await more.tap();
    await page.getByRole('button', { name: 'Hide touch pads' }).tap();
    await expect(page.locator('#dpad')).toBeHidden();
    await checkFit(page, 500, 320, 0, 0, 0, 0, false);
    await page.evaluate(() => { window.buttons[15].pressed = window.buttons[5].pressed = true; });
    await expect(page.locator('#hold-speed')).toHaveAttribute('data-active', '');
    await page.waitForFunction(() => window.machine.debug_peek_ram(2) === 1);
    await page.evaluate(() => { window.buttons[15].pressed = window.buttons[5].pressed = false; });
    await expect(page.locator('#hold-speed')).not.toHaveAttribute('data-active');
    await more.tap();
    await page.getByRole('button', { name: 'Show touch pads' }).tap();
    await checkFit(page, 500, 320);
  });

  test('direction and speed have independent touch lifetimes during FDS play', async ({ page, context }) => {
    await page.setViewportSize({ width: 640, height: 360 });
    await page.addInitScript(() => {
      const start = AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start = function (...args) {
        window.rate = this.playbackRate.value;
        return start.apply(this, args);
      };
      window.captures = {};
      document.addEventListener('gotpointercapture', event => {
        window.captures[event.target.id] = event.pointerId;
      });
    });
    await openGame(page, true);
    const client = await context.newCDPSession(page);
    const speed = page.locator('#hold-speed');
    const direction = page.locator('[data-pad="128"]');
    const rewind = page.locator('#hold-rewind');
    const rate = () => page.evaluate(() => window.rate);
    const position = () => page.evaluate(() => window.machine.debug_peek_ram(0x11));
    const touch = (type, touchPoints = []) => client.send('Input.dispatchTouchEvent', { type, touchPoints });
    const point = async (button, id) => {
      const { x, y, width, height } = await button.boundingBox();
      return { x: x + width / 2, y: y + height / 2, id };
    };
    // CDP ends the entire touch sequence at once. Simulate the first
    // finger lifting on its capture target, then end the other through CDP.
    const lift = id => page.evaluate(id => {
      document.getElementById(id).dispatchEvent(new PointerEvent('pointerup', {
        pointerType: 'touch', pointerId: window.captures[id], bubbles: true,
      }));
    }, id);
    await page.locator('#fullscreen').tap();
    await page.locator(':fullscreen #speed-multiplier').selectOption('2');
    const both = [await point(direction, 1), await point(speed, 2)];
    async function holdBoth() {
      await touch('touchStart', both);
      await touch('touchMove', both.map(p => ({ ...p, x: p.x + 1 })));
      await expect(direction).toHaveAttribute('data-active', '');
      await expect(speed).toHaveAttribute('data-active', '');
      await expect.poll(rate).toBe(2);
    }
    await holdBoth();
    const start = await position();
    await expect.poll(position).toBeGreaterThan(start + 10);
    await lift('hold-speed');
    await expect.poll(rate).toBe(1);
    const normal = await position();
    await expect.poll(position).toBeGreaterThan(normal);
    await touch('touchEnd');
    await expect(direction).not.toHaveAttribute('data-active');
    await holdBoth();
    await lift('dpad');
    await expect(direction).not.toHaveAttribute('data-active');
    await expect(speed).toHaveAttribute('data-active', '');
    await touch('touchCancel');
    await expect.poll(rate).toBe(1);
    await holdBoth();
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await expect(direction).not.toHaveAttribute('data-active');
    await expect(speed).not.toHaveAttribute('data-active');
    await touch('touchEnd');
    await touch('touchStart', [await point(rewind, 1)]);
    await expect(rewind).toHaveAttribute('data-active', '');
    await touch('touchEnd');
    await expect(rewind).not.toHaveAttribute('data-active');
    await expect.poll(rate).toBe(1);
  });
});
