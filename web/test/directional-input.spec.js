import { test, expect } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { joystickMask } from '../src/controls.js';
import { preferencesKey } from '../src/storage.js';

test('eight digital sectors, hysteresis, reversals and return to neutral', () => {
  const at = (degrees, previous) => {
    const radians = degrees * Math.PI / 180;
    return joystickMask(30 * Math.cos(radians), 30 * Math.sin(radians), previous);
  };
  expect(joystickMask(0, 0)).toBe(0);
  expect(joystickMask(13.99, 0)).toBe(0);
  expect(joystickMask(14, 0)).toBe(128);
  expect(joystickMask(10, 0, 128)).toBe(128);
  expect(joystickMask(9.99, 0, 128)).toBe(0);
  const masks = [128, 160, 32, 96, 64, 80, 16, 144];
  for (const [index, mask] of masks.entries()) {
    const center = index * 45;
    const next = masks[(index + 1) % 8];
    expect(at(center)).toBe(mask);
    expect(at(center + 22.4)).toBe(mask);
    expect(at(center + 22.6)).toBe(next);
    expect(at(center + 27.4, mask)).toBe(mask);
    expect(at(center + 27.6, mask)).toBe(next);
    expect(at(center + 17.6, next)).toBe(next);
    expect(at(center + 17.4, next)).toBe(mask);
    expect(at(center + 180, mask)).toBe(masks[(index + 4) % 8]);
    expect(joystickMask(0, 0, mask)).toBe(0);
  }
  for (let previous of [0, ...masks]) {
    for (let angle = -180; angle < 180; angle++) {
      previous = at(angle, previous);
      expect(previous & 0x30).not.toBe(0x30);
      expect(previous & 0xc0).not.toBe(0xc0);
    }
  }
});

test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

async function selectInput(page, value) {
  await page.getByRole('combobox', { name: 'Directional input' }).selectOption(value);
  await page.evaluate(() => scrollTo(0, 0));
}

test('controls work on the page, in More and after offline reopening', async ({ page, context }) => {
  await page.goto('./');
  const pad = page.locator('#dpad');
  await expect(page.locator('.toolbar #directional-input')).toHaveValue('fixed');
  await expect(page.locator('#slide-input')).toBeChecked();
  await expect(page.locator('#adjacent-combinations')).toBeChecked();
  await page.getByLabel('Slide input').uncheck();
  await selectInput(page, 'dpad');
  await expect(pad.getByRole('button')).toHaveCount(4);
  await expect(pad).toHaveAttribute('aria-disabled', 'true');
  await page.reload();
  await expect(page.locator('#directional-input')).toHaveValue('dpad');
  await page.setViewportSize({ width: 844, height: 390 });
  await page.locator('#more-controls').tap();
  await expect(page.locator('#player-menu #directional-input')).toHaveValue('dpad');
  await expect(page.locator('#player-menu #slide-input')).not.toBeChecked();
  await page.getByLabel('Adjacent button combinations').uncheck();
  await selectInput(page, 'floating');
  await page.locator('#close-menu').tap();
  await page.locator('#fullscreen').tap();
  await page.locator(':fullscreen #more-controls').tap();
  await expect(page.locator('#player-menu #directional-input')).toHaveValue('floating');
  await expect(page.locator('#player-menu #adjacent-combinations')).not.toBeChecked();
  await page.locator('#slide-input').check();
  await selectInput(page, 'fixed');
  await page.locator('#toggle-pads').tap();
  await expect(pad).toBeHidden();
  await page.locator(':fullscreen #more-controls').tap();
  await page.locator('#toggle-pads').tap();
  await expect(page.locator(':fullscreen .stick-knob')).toBeVisible();
  await page.locator('#exit-fullscreen').tap();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('.toolbar #directional-input')).toHaveValue('fixed');
  await expect(page.locator('.toolbar #slide-input')).toBeChecked();
  await page.locator('#slide-input').uncheck();
  await selectInput(page, 'floating');
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await page.close();
  await context.setOffline(true);
  const reopened = await context.newPage();
  const response = await reopened.goto('./');
  expect(response.fromServiceWorker()).toBe(true);
  await expect(reopened.locator('#directional-input')).toHaveValue('floating');
  await expect(reopened.locator('#dpad')).toHaveAccessibleName('Floating joystick');
  await expect(reopened.locator('#slide-input')).not.toBeChecked();
  await expect(reopened.locator('#adjacent-combinations')).not.toBeChecked();
  await expect(reopened.locator('.face-pair')).toBeHidden();
});

test('upgrading old preferences fills only missing controls and keeps unrelated choices', async ({ page }) => {
  await page.goto('./');
  for (const directionalInput of [undefined, 'dpad', 'fixed', 'floating']) {
    const legacy = { directionalInput, volume: 37, speed: 4, display: 'pixel' };
    await page.evaluate(([key, value]) => localStorage.setItem(key, JSON.stringify(value)), [preferencesKey, legacy]);
    await page.reload();
    await expect(page.locator('#dpad')).toHaveAttribute('data-input', directionalInput ?? 'fixed');
    await expect(page.locator('#slide-input')).toBeChecked();
    await expect(page.locator('#adjacent-combinations')).toBeChecked();
    await page.locator('#slide-input').uncheck();
    expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key)), preferencesKey)).toMatchObject({
      ...legacy, directionalInput: directionalInput ?? 'fixed', slideInput: false, adjacentCombinations: true,
    });
  }
});

test('invalid or inaccessible preferences default safely and failed writes keep the live choice', async ({ page }) => {
  await page.addInitScript(key => {
    localStorage.setItem(key, JSON.stringify({
      directionalInput: 'unknown', display: 'pixel', slideInput: 'false', adjacentCombinations: 0,
    }));
  }, preferencesKey);
  await page.goto('./');
  await expect(page.locator('#directional-input')).toHaveValue('fixed');
  await expect(page.locator('#slide-input')).toBeChecked();
  await expect(page.locator('#adjacent-combinations')).toBeChecked();
  await expect(page.locator('#display')).toHaveValue('pixel');
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      get() { throw new DOMException('Blocked', 'SecurityError'); },
    });
  });
  await page.reload();
  await expect(page.locator('#directional-input')).toHaveValue('fixed');
  await expect(page.locator('.stick-knob')).toBeVisible();
  await selectInput(page, 'dpad');
  await page.locator('#adjacent-combinations').uncheck();
  await expect(page.locator('#warnings')).toContainText('Could not save preferences');
  await page.locator('#display').selectOption('pixel');
  await expect(page.locator('#directional-input')).toHaveValue('dpad');
  await expect(page.locator('.face-pair')).toBeHidden();
});

async function startGame(page) {
  await page.addInitScript(() => {
    const instantiate = WebAssembly.instantiate;
    WebAssembly.instantiate = async (...args) => {
      const result = await instantiate(...args);
      window.machine = result.instance.exports;
      return result;
    };
    window.captures = {};
    document.addEventListener('pointerdown', event => {
      const key = event.target.id || event.target.dataset.pad;
      if (key) window.captures[key] ??= event.pointerId;
    });
  });
  await page.goto('./');
  await expect(page.locator('#change-cartridge')).toBeEnabled();
  const rom = new URL('../../tests/generated/diagnostic.nes', import.meta.url);
  await page.locator('#rom').setInputFiles(fileURLToPath(rom));
  await page.waitForFunction(() => window.machine.debug_peek_ram(0) === 0xa5);
  const client = await page.context().newCDPSession(page);
  return (type, ...touchPoints) => client.send('Input.dispatchTouchEvent', { type, touchPoints });
}

async function center(locator, id = 1) {
  const { x, y, width, height } = await locator.boundingBox();
  return { x: x + width / 2, y: y + height / 2, id };
}

// The diagnostic cartridge shifts the serial NES bits into RAM in reverse order.
function expectPad(page, value) {
  return expect.poll(() => page.evaluate(() => window.machine.debug_peek_ram(2))).toBe(value);
}

// Wait for the cartridge to poll input again before checking an unchanged mask.
async function nextFrame(page) {
  const count = await page.evaluate(() => window.machine.debug_peek_ram(1));
  await page.waitForFunction(previous => window.machine.debug_peek_ram(1) !== previous, count);
}

for (const input of ['dpad', 'fixed', 'floating']) {
  test(`${input} keeps Right and A held through quick-save and accepts sliding left`, async ({ page }) => {
    const touch = await startGame(page);
    await selectInput(page, input);
    const origin = await center(page.locator('#dpad'));
    const action = await center(page.locator('[data-pad="1"]'), 2);
    await touch('touchStart', origin, action);
    await touch('touchMove', { ...origin, x: origin.x + 45 }, action);
    await expectPad(page, 0x81);
    await page.locator('#save-state').click();
    await expect(page.locator('#status')).toHaveText('State saved.');
    await nextFrame(page);
    await expectPad(page, 0x81);
    await touch('touchMove', { ...origin, x: origin.x - 45 }, action);
    await expectPad(page, 0x82);
    await touch('touchEnd');
    await expectPad(page, 0);
  });
}

for (const input of ['fixed', 'floating']) {
  test(`${input} owns wide touches just below Save and Load`, async ({ page }) => {
    const touch = await startGame(page);
    await selectInput(page, input);
    await page.setViewportSize({ width: 640, height: 360 });
    const pad = page.locator('#dpad');
    const save = page.locator('[data-landscape] #left-tools #save-state');
    const load = page.locator('#load-state');
    const radius = { radiusX: 16, radiusY: 16 };
    await expect(save).toBeVisible();
    await page.evaluate(() => {
      window.stateClicks = [];
      for (const button of document.querySelectorAll('#save-state, #load-state')) {
        button.addEventListener('click', () => window.stateClicks.push(button.id));
      }
    });
    // Enable Load so either neighbor could receive a misdirected tap.
    await touch('touchStart', { ...await center(save), ...radius });
    await touch('touchEnd');
    await expect(load).toBeEnabled();
    const { x, y, width } = await pad.boundingBox();
    for (const offset of [-16, 16]) {
      await touch('touchStart', { x: x + width / 2 + offset, y: y + 7, ...radius });
      await expect(pad).toHaveAttribute('data-held', '');
      await nextFrame(page);
      await expectPad(page, input === 'fixed' ? 0x08 : 0);
      await touch('touchEnd');
      await expect(pad).not.toHaveAttribute('data-held');
      await expectPad(page, 0);
      expect(await page.evaluate(() => window.stateClicks)).toEqual(['save-state']);
    }
    await touch('touchStart', { ...await center(load), ...radius });
    await touch('touchEnd');
    await expect(page.locator('#status')).toHaveText('State loaded.');
  });

  test(`${input} owns a wide touch and upward drag just above Select`, async ({ page, context }) => {
    const touch = await startGame(page);
    await selectInput(page, input);
    await page.setViewportSize({ width: 480, height: 240 });
    const client = await context.newCDPSession(page);
    await client.send('Emulation.setSafeAreaInsetsOverride', {
      insets: { top: 30, bottom: 30, left: 0, right: 0 },
    });
    const pad = page.locator('[data-landscape] #dpad');
    const select = page.locator('[data-pad="4"]');
    const radius = { radiusX: 10, radiusY: 10 };
    await nextFrame(page);
    const { x, y, width, height } = await pad.boundingBox();
    const edge = { x: x + width / 2, y: y + height - 6, ...radius };
    await touch('touchStart', edge);
    await expect(pad).toHaveAttribute('data-held', '');
    await nextFrame(page);
    await expectPad(page, input === 'fixed' ? 0x04 : 0);
    await touch('touchMove', { ...edge, y: edge.y - 100 });
    await expectPad(page, 0x08);
    await touch('touchEnd');
    await expectPad(page, 0);
    await touch('touchStart', { ...await center(select), ...radius });
    await expectPad(page, 0x20);
    await touch('touchEnd');
    await expectPad(page, 0);
  });

  test(`${input} and A+B ignore stale drags after safe insets move the pads`, async ({ page }) => {
    await page.setViewportSize({ width: 844, height: 390 });
    const touch = await startGame(page);
    await page.locator('#more-controls').tap();
    await selectInput(page, input);
    await page.locator('#close-menu').tap();
    const client = await page.context().newCDPSession(page);
    const pad = page.locator('#dpad');
    const origin = await center(pad);
    const pair = await center(page.locator('.face-pair'), 2);
    await touch('touchStart', origin, pair);
    await touch('touchMove', { ...origin, x: origin.x + 45 }, pair);
    await expectPad(page, 0xc1);

    await client.send('Emulation.setSafeAreaInsetsOverride', {
      insets: { top: 0, left: 44, right: 0, bottom: 21 },
    });
    await expect.poll(() => center(pad)).not.toEqual(origin);
    await expectPad(page, 0);
    await expect(pad).not.toHaveAttribute('data-held');
    const moved = await center(pad);
    const left = { ...moved, x: moved.x - 45 };
    await touch('touchMove', moved, await center(page.locator('[data-pad="1"]'), 2));
    await touch('touchMove', left, await center(page.locator('[data-pad="2"]'), 2));
    await nextFrame(page);
    await expectPad(page, 0);
    await touch('touchEnd');
    await touch('touchStart', moved);
    await touch('touchMove', left);
    await expectPad(page, 2);
    await touch('touchEnd');
    await expectPad(page, 0);
  });

  test(`${input} center, ownership, outside drag and independent action and speed holds`, async ({ page }) => {
    const touch = await startGame(page);
    await selectInput(page, input);
    const pad = page.locator('#dpad');
    const base = page.locator('.stick-base');
    const knob = page.locator('.stick-knob');
    const speed = page.locator('#hold-speed');
    const middle = await center(pad);
    const start = { ...middle, x: middle.x - 28 };
    const origin = input === 'fixed' ? middle : start;
    const action = await center(page.locator('[data-pad="1"]'), 2);
    const fast = await center(speed, 3);
    const extra = { ...middle, y: middle.y + 38, id: 4 };
    const diagonal = { ...origin, x: origin.x + 22, y: origin.y - 22 };
    await touch('touchStart', start, action, fast, extra);
    await expect(speed).toHaveAttribute('data-active', '');
    await expectPad(page, input === 'fixed' ? 0x82 : 0x80);
    expect(await center(base)).toEqual(origin);
    await touch('touchMove', diagonal, action, fast, extra);
    await expectPad(page, 0x89);
    expect(await center(knob)).toEqual(diagonal);
    // CDP ends all contacts together. Cancel A separately on its capture target.
    await page.evaluate(() => {
      document.querySelector('[data-pad="1"]').dispatchEvent(new PointerEvent('pointercancel', {
        bubbles: true, pointerId: window.captures[1],
      }));
    });
    await expectPad(page, 0x09);
    const select = await center(page.locator('[data-pad="4"]'));
    await touch('touchMove', select, action, fast, extra);
    await expectPad(page, 0x04);
    expect((await center(knob)).y).toBeLessThanOrEqual(origin.y + 40);
    await page.evaluate(() => document.getElementById('dpad').releasePointerCapture(window.captures.dpad));
    await touch('touchMove', { ...select, y: select.y - 2 }, action, fast, extra);
    await expectPad(page, 0);
    await expect(speed).toHaveAttribute('data-active', '');
    await touch('touchEnd');
    await expect(speed).not.toHaveAttribute('data-active');
    await expect(pad).not.toHaveAttribute('data-held');
    const fresh = { ...middle, x: middle.x + 50 };
    await touch('touchStart', fresh);
    await expectPad(page, input === 'fixed' ? 1 : 0);
    expect(await center(base)).toEqual(input === 'fixed' ? middle : fresh);
    const startButton = await center(page.locator('[data-pad="8"]'));
    await touch('touchMove', startButton);
    await expectPad(page, 5); // Down + Right without Start
    await touch('touchEnd');
    await expectPad(page, 0);
    await expect(pad).not.toHaveAttribute('data-held');
    await touch('touchStart', middle);
    await touch('touchMove', { ...middle, x: middle.x - 45 });
    await expectPad(page, 2);
    await touch('touchCancel');
    await expectPad(page, 0);
    if (input === 'fixed') expect(await center(knob)).toEqual(middle);
    else await expect(base).toBeHidden();
    expect(await page.evaluate(() => scrollY)).toBe(0);
  });
}

test('transitions clear held directions and ignore stale moves through resume', async ({ page }) => {
  const touch = await startGame(page);
  const pad = page.locator('#dpad');
  const select = page.locator('#directional-input');
  const speed = page.locator('#hold-speed');
  const play = page.locator('#play');
  const rewind = page.locator('#hold-rewind');
  const switchTo = value => select.evaluate((element, value) => {
    element.value = value;
    element.dispatchEvent(new Event('change'));
  }, value);

  for (const transition of [
    () => switchTo('dpad'),
    () => switchTo('fixed'),
    () => switchTo('floating'),
    () => page.evaluate(() => window.dispatchEvent(new Event('blur'))),
    () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))),
    () => page.setViewportSize({ width: 844, height: 390 }),
    () => page.evaluate(() => document.getElementById('game-presentation').requestFullscreen()),
    () => page.evaluate(() => document.exitFullscreen()),
    async () => {
      await page.locator('#more-controls').evaluate(button => button.click());
      await expect(pad).not.toHaveAttribute('data-held');
      await page.locator('#close-menu').evaluate(button => button.click());
    },
    async () => {
      await play.evaluate(button => button.click());
      await expect(pad).toHaveAttribute('aria-disabled', 'true');
      await play.evaluate(button => button.click());
    },
    async () => {
      await expect(rewind).toBeEnabled();
      await page.keyboard.down('r');
      await expect(rewind).toHaveAttribute('data-active', '');
      await expect(pad).not.toHaveAttribute('data-held');
      await page.keyboard.up('r');
      await expect(pad).toHaveAttribute('aria-disabled', 'false');
      // A held speed modifier resumes after rewind.
      await expect(speed).toHaveAttribute('data-active', '');
    },
    () => page.evaluate(() => window.dispatchEvent(new Event('pagehide'))),
    () => switchTo('dpad'),
  ]) {
    const origin = await center(pad);
    const fast = await center(speed, 2);
    const pair = await center(page.locator('.face-pair'), 3);
    await touch('touchStart', origin, fast, pair);
    await touch('touchMove', { ...origin, x: origin.x + 45 }, fast, pair);
    await expectPad(page, 0xc1);
    await expect(speed).toHaveAttribute('data-active', '');
    await transition();
    await expect(pad).not.toHaveAttribute('data-held');
    await touch('touchMove', { ...origin, x: origin.x - 45 }, fast, await center(page.locator('[data-pad="2"]'), 3));
    await expectPad(page, 0);
    await touch('touchEnd');
    await expect(speed).not.toHaveAttribute('data-active');
  }
  await expect(pad.getByRole('button')).toHaveCount(4);
});

test('neutral starts, rapid re-entry and single/pair transitions reach the cartridge', async ({ page }) => {
  const touch = await startGame(page);
  const a = await center(page.locator('[data-pad="1"]'));
  const b = await center(page.locator('[data-pad="2"]'));
  const pair = await center(page.locator('.face-pair'));
  const neutral = { ...pair, y: pair.y - 28 };
  const outside = await center(page.locator('[data-pad="8"]'));
  await page.evaluate(() => {
    window.changes = [];
    function record() {
      const mask = window.machine.debug_peek_ram(2);
      if (mask !== window.changes.at(-1)) window.changes.push(mask);
      requestAnimationFrame(record);
    }
    record();
  });
  await touch('touchStart', neutral);
  await nextFrame(page);
  await expectPad(page, 0);
  for (const [point, mask] of [
    [a, 0x80], [neutral, 0], [a, 0x80], [neutral, 0], [a, 0x80],
    [pair, 0xc0], [b, 0x40], [pair, 0xc0], [outside, 0], [b, 0x40],
  ]) {
    await touch('touchMove', point);
    await page.waitForFunction(value => window.changes.at(-1) === value, mask);
  }
  await nextFrame(page);
  await nextFrame(page);
  await expectPad(page, 0x40);
  await touch('touchEnd');
  await expectPad(page, 0);
  expect(await page.evaluate(() => window.changes)).toEqual([
    0, 0x80, 0, 0x80, 0, 0x80, 0xc0, 0x40, 0xc0, 0, 0x40, 0,
  ]);
});

test('a held circle tolerates 2px of jitter and re-engages without a delay', async ({ page }) => {
  await startGame(page);
  const { x, y } = await center(page.locator('[data-pad="1"]'));
  // Mouse capture avoids touch slop when testing individual CSS pixels.
  await page.mouse.move(x, y);
  await page.mouse.down();
  await expectPad(page, 0x80);
  for (const [offset, mask] of [[27, 0x80], [29, 0], [27, 0], [25, 0x80]]) {
    await page.mouse.move(x, y + offset);
    await nextFrame(page);
    await expectPad(page, mask);
  }
  await page.mouse.up();
  await expectPad(page, 0);
});

for (const slide of [true, false]) {
  for (const combinations of [true, false]) {
    test(`compact face strip owns wide touches with slide ${slide} and combinations ${combinations}`, async ({ page }) => {
      const touch = await startGame(page);
      await page.locator('#slide-input').setChecked(slide);
      await page.locator('#adjacent-combinations').setChecked(combinations);
      await page.evaluate(() => scrollTo(0, 0));
      await page.setViewportSize({ width: 480, height: 240 });
      const client = await page.context().newCDPSession(page);
      await client.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 30, bottom: 30 } });
      await page.evaluate(() => {
        window.neighborClicks = [];
        for (const button of document.querySelectorAll('#hold-speed, [data-pad="8"]')) {
          button.addEventListener('click', () => window.neighborClicks.push(button.textContent));
        }
      });
      const pairMask = combinations ? 0xc0 : 0;
      for (const fullscreen of [false, true]) {
        if (fullscreen) {
          await page.locator('#fullscreen').tap();
          await expect(page.locator(':fullscreen #exit-fullscreen')).toBeVisible();
        }
        await expect(page.locator('.action-buttons')).toHaveCSS('height', '44px');
        const a = await center(page.locator('[data-pad="1"]'));
        // The hidden strip keeps the same box when combinations are off.
        const gap = await page.locator('.face-pair').evaluate(element => element.getBoundingClientRect().toJSON());
        for (const y of [gap.top + 6, gap.bottom - 6]) {
          const point = { x: gap.left + gap.width / 2, y, id: 1, radiusX: 18, radiusY: 18 };
          // A stationary tap can synthesize a click that a drag would suppress.
          await touch('touchStart', point);
          await touch('touchEnd');
          await touch('touchStart', point);
          await nextFrame(page);
          await expectPad(page, pairMask);
          await expect(page.locator('#hold-speed')).not.toHaveAttribute('data-active');
          await touch('touchMove', a);
          await nextFrame(page);
          await expectPad(page, slide ? 0x80 : pairMask);
          await touch('touchEnd');
          await nextFrame(page);
          await expectPad(page, 0);
        }
        expect(await page.evaluate(() => window.neighborClicks)).toEqual([]);
      }
    });

    test(`live face settings with slide ${slide} and combinations ${combinations}`, async ({ page }) => {
      const touch = await startGame(page);
      const a = await center(page.locator('[data-pad="1"]'));
      const b = await center(page.locator('[data-pad="2"]'));
      const gap = await center(page.locator('.action-buttons'));
      await page.locator('#more-controls').tap();
      await page.locator('#slide-input').setChecked(slide);
      await page.locator('#adjacent-combinations').setChecked(combinations);
      await page.locator('#close-menu').tap();
      await expect(page.locator('.face-pair')).toBeVisible({ visible: combinations });
      expect(await center(page.locator('[data-pad="1"]'))).toEqual(a);
      const pairMask = combinations ? 0xc0 : 0;
      await touch('touchStart', b);
      await expectPad(page, 0x40);
      await touch('touchMove', gap);
      await nextFrame(page);
      await expectPad(page, slide ? pairMask : 0x40);
      await touch('touchMove', a);
      await nextFrame(page);
      await expectPad(page, slide ? 0x80 : 0x40);
      await touch('touchEnd');
      await expectPad(page, 0);
      await touch('touchStart', { ...gap, radiusX: 18, radiusY: 18 });
      await nextFrame(page);
      await expectPad(page, pairMask);
      await touch('touchMove', a);
      await nextFrame(page);
      await expectPad(page, slide ? 0x80 : pairMask);
      await touch('touchMove', await center(page.locator('#hold-speed')));
      await nextFrame(page);
      await expectPad(page, slide ? 0 : pairMask);
      await expect(page.locator('#hold-speed')).not.toHaveAttribute('data-active');
      await touch('touchEnd');
      await expectPad(page, 0);
    });
  }
}

test('face capture isolates neighboring controls and never follows stale contacts', async ({ page }) => {
  const touch = await startGame(page);
  const face = page.locator('.action-buttons');
  const pair = await center(page.locator('.face-pair'));
  const a = await center(page.locator('[data-pad="1"]'));
  await page.locator('#save-state').tap();
  await expect(page.locator('#load-state')).toBeEnabled();
  await page.evaluate(() => {
    window.actions = [];
    for (const type of ['click', 'input']) {
      document.addEventListener(type, event => {
        if (!event.target.closest('.action-buttons')) window.actions.push(event.target.id);
      }, true);
    }
    document.addEventListener('pointerdown', event => { window.lastPointer = event.pointerId; });
  });
  for (const selector of ['#hold-speed', '#hold-rewind', '#more-controls', '#volume',
    '#save-state', '#load-state', '#dpad', '[data-pad="4"]', '[data-pad="8"]']) {
    await touch('touchStart', pair);
    await expectPad(page, 0xc0);
    expect(await face.evaluate(group => group.hasPointerCapture(window.lastPointer))).toBe(true);
    await touch('touchMove', await center(page.locator(selector)));
    await expectPad(page, 0);
    await expect(page.locator('#speed-controls [data-active]')).toHaveCount(0);
    await touch('touchEnd');
  }
  expect(await page.evaluate(() => window.actions)).toEqual([]);
  await touch('touchStart', await center(page.locator('[data-pad="8"]')));
  await touch('touchMove', pair);
  await nextFrame(page);
  await expectPad(page, 0x10);
  await touch('touchEnd');
  await expectPad(page, 0);
  for (const interrupt of [
    () => face.evaluate(group => group.releasePointerCapture(window.lastPointer)),
    () => page.locator('#slide-input').evaluate(input => input.click()),
    () => page.locator('#adjacent-combinations').evaluate(input => input.click()),
  ]) {
    await touch('touchStart', a);
    await expectPad(page, 0x80);
    await touch('touchMove', { ...a, y: a.y + 12 });
    await interrupt();
    await touch('touchMove', pair);
    await expectPad(page, 0);
    await touch('touchEnd');
  }
});

test('pair, overlapping A, joystick, speed and keyboard release independently', async ({ page }) => {
  const touch = await startGame(page);
  const pair = await center(page.locator('.face-pair'));
  const a = await center(page.locator('[data-pad="1"]'), 2);
  const origin = await center(page.locator('#dpad'), 3);
  const right = { ...origin, x: origin.x + 40 };
  const speed = await center(page.locator('#hold-speed'), 4);
  await touch('touchStart', pair, a, right, speed);
  await expectPad(page, 0xc1);
  await page.keyboard.down('Shift');
  await expectPad(page, 0xe1);
  await touch('touchMove', { ...pair, y: pair.y - 60 }, a, right, speed);
  await expectPad(page, 0xa1);
  await page.keyboard.up('Shift');
  await expectPad(page, 0x81);
  await expect(page.locator('#hold-speed')).toHaveAttribute('data-active', '');
  await touch('touchCancel');
  await expectPad(page, 0);
  await expect(page.locator('#hold-speed')).not.toHaveAttribute('data-active');
});

test('outer face margin allows repeated slides and respects both switches', async ({ page }) => {
  const touch = await startGame(page);
  const face = page.locator('.action-buttons');
  const { x, y, height } = await face.boundingBox();
  const blank = { x: x - 20, y: y + height / 2, id: 1 };
  const a = await center(page.locator('[data-pad="1"]'));
  const b = await center(page.locator('[data-pad="2"]'));
  const pair = await center(page.locator('.face-pair'));
  const direction = await center(page.locator('#dpad'));
  const speed = await center(page.locator('#hold-speed'));
  for (const [slide, combinations] of [[true, true], [true, false], [false, true]]) {
    await page.locator('#slide-input').setChecked(slide);
    await page.locator('#adjacent-combinations').setChecked(combinations);
    await page.evaluate(() => scrollTo(0, 0));
    await touch('touchStart', blank);
    await nextFrame(page);
    await expectPad(page, 0);
    for (const [point, mask] of [
      [b, 0x40], [blank, 0], [b, 0x40], [pair, combinations ? 0xc0 : 0],
      [a, 0x80], [speed, 0], [direction, 0], [a, 0x80],
    ]) {
      await touch('touchMove', point);
      await nextFrame(page);
      await expectPad(page, slide ? mask : 0);
      await expect(page.locator('#dpad[data-held], #hold-speed[data-active]')).toHaveCount(0);
    }
    await touch('touchCancel');
    await expectPad(page, 0);
  }
});

for (const input of ['dpad', 'fixed', 'floating']) {
  test(`${input} accepts neutral starts outside the pad with Slide input off`, async ({ page }) => {
    const touch = await startGame(page);
    await page.locator('#slide-input').uncheck();
    await selectInput(page, input);
    const pad = page.locator('#dpad');
    const middle = await center(pad);
    const { x, width } = await pad.boundingBox();
    const blank = { ...middle, x: x + width + 20 };
    const offset = (dx, dy) => ({ x: middle.x + dx, y: middle.y + dy, id: 1 });
    const extra = { ...offset(-45, 0), id: 2 };
    const other = input === 'dpad' ? [] : [extra];
    await touch('touchStart', blank, ...other);
    await nextFrame(page);
    await expectPad(page, 0);
    if (input === 'floating') {
      const base = await center(page.locator('.stick-base'));
      expect(base.x).toBeLessThanOrEqual(x + width);
      // The clipped indicator is already 20px from the thumb. Measure
      // every sector and the dead zone relative to the actual contact.
      for (const [dx, dy, mask] of [
        [0, -32, 8], [32, -32, 9], [32, 0, 1], [32, 32, 5], [0, 32, 4],
        [-32, 32, 6], [-32, 0, 2], [-32, -32, 10], [0, 0, 0],
      ]) {
        await touch('touchMove', { ...blank, x: blank.x + dx, y: blank.y + dy }, ...other);
        await expectPad(page, mask);
      }
    } else {
      for (const [point, mask] of [
        [{ ...blank, y: blank.y - 40 }, 0], [offset(45, 0), 1], [offset(-45, -45), 10],
        [blank, input === 'fixed' ? 1 : 0], [middle, 0], [offset(0, 45), 4],
      ]) {
        await touch('touchMove', point, ...other);
        await nextFrame(page);
        await expectPad(page, mask);
      }
    }
    await touch('touchCancel');
    await expectPad(page, 0);
    await expect(pad).not.toHaveAttribute('data-held');
    await touch('touchStart', extra);
    await touch('touchMove', { ...offset(-45, -35), id: 2 });
    await expectPad(page, input === 'floating' ? 8 : 10);
    await touch('touchEnd');
    await expectPad(page, 0);
  });
}

test('wide neutral starts in both system gaps stay independent across phone layouts', async ({ page }) => {
  const touch = await startGame(page);
  await selectInput(page, 'dpad');
  await page.evaluate(() => {
    window.accidentalClicks = [];
    document.querySelectorAll('.system, .side-tools button').forEach(button => {
      button.addEventListener('click', () => window.accidentalClicks.push(button.id || button.textContent));
    });
  });
  for (const [width, height] of [[320, 568], [640, 360]]) {
    await page.setViewportSize({ width, height });
    const orientation = width > height ? '[data-landscape]' : ':not([data-landscape])';
    await expect(page.locator(`#game-presentation${orientation}`)).toBeVisible();
    for (const fullscreen of [false, true]) {
      if (fullscreen) {
        await page.locator('#fullscreen').tap();
        await expect(page.locator(':fullscreen #exit-fullscreen')).toBeVisible();
      }
      // Let ResizeObserver finish fitting the tools before measuring either control.
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await page.evaluate(() => { window.accidentalClicks = []; });
      const below = async (selector, id) => {
        const box = await page.locator(selector).boundingBox();
        return { x: box.x + box.width / 2, y: box.y + box.height + 18, radiusX: 18, radiusY: 18, id };
      };
      const left = await below('#dpad', 1);
      const right = await below('.action-buttons', 2);
      const up = await center(page.locator('[data-pad="16"]'));
      const a = await center(page.locator('[data-pad="1"]'), 2);
      for (const point of [left, right]) {
        await touch('touchStart', point);
        await nextFrame(page);
        await expectPad(page, 0);
        await touch('touchEnd');
      }
      await touch('touchStart', left, right);
      await nextFrame(page);
      await expectPad(page, 0);
      await touch('touchMove', up, a);
      await expectPad(page, 0x88);
      await touch('touchMove', left, a);
      await expectPad(page, 0x80);
      await touch('touchMove', up, right);
      await expectPad(page, 8);
      await touch('touchEnd');
      await expectPad(page, 0);
      expect(await page.evaluate(() => window.accidentalClicks)).toEqual([]);
      expect(await page.evaluate(() => scrollY)).toBe(0);
    }
    await page.locator('#exit-fullscreen').tap();
    await expect(page.locator(':fullscreen')).toHaveCount(0);
  }
});

for (const [width, height, redirected, owner, x, y, mask] of [
  [320, 568, '#speed-multiplier', '.action-buttons', 280, 422, 0x80],
  [844, 390, 'canvas', '#dpad', 210, 143, 1],
]) {
  test(`wide landing start redirected to ${redirected} stays captured until lift`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const touch = await startGame(page);
    const target = await center(page.locator(owner === '#dpad' ? '#dpad' : '[data-pad="1"]'));
    if (owner === '#dpad') target.x += 48;
    await page.evaluate(selector => {
      document.addEventListener('pointerdown', event => {
        if (event.target.matches(selector)) window.redirectedPointer = event.pointerId;
      }, { capture: true, once: true });
    }, redirected);
    const captured = () => page.locator(owner).evaluate(element =>
      element.hasPointerCapture(window.redirectedPointer));
    const radius = { radiusX: 20, radiusY: 20 };
    await touch('touchStart', { x, y, id: 1, ...radius });
    await nextFrame(page);
    await expectPad(page, 0);
    expect(await captured()).toBe(true);
    await touch('touchMove', { ...target, ...radius });
    await nextFrame(page);
    expect(await captured()).toBe(true);
    await expectPad(page, mask);
    await touch('touchEnd');
    await expectPad(page, 0);
    expect(await captured()).toBe(false);
  });
}

// Give each drag a fresh viewport. A fling from a scrollable origin can
// keep moving the controls after touchEnd, even across a scrollTo(0, 0).
for (const [selector, mask] of [
  ['[data-pad="4"]', 0x20], ['[data-pad="8"]', 0x10], ['#hold-speed', 0],
  ['#save-state', 0], ['#more-controls', 0], ['#volume', 0], ['canvas', 0], [null, 0],
]) {
  test(`contacts starting on ${selector ?? 'blank space beside Start'} cannot slide in`, async ({ page }) => {
    const touch = await startGame(page);
    const a = await center(page.locator('[data-pad="1"]'));
    const pad = await center(page.locator('#dpad'));
    const left = { ...pad, x: pad.x - 44 };
    const start = await center(page.locator('[data-pad="8"]'));
    // The blank space beside Start is beyond the bottom of the face landing area.
    const point = selector ? await center(page.locator(selector)) : { ...start, x: start.x + 72 };
    await touch('touchStart', point);
    await expectPad(page, mask);
    for (const target of [a, left]) {
      await touch('touchMove', target);
      await nextFrame(page);
      await expectPad(page, mask);
      await expect(page.locator('#dpad')).not.toHaveAttribute('data-held');
    }
    await touch('touchEnd');
    await expectPad(page, 0);
    await expect(page.locator('dialog[open]')).toHaveCount(0);
  });
}

test('contacts starting on Rewind cannot slide in', async ({ page }) => {
  const touch = await startGame(page);
  // Rewind suspends forward cartridge sampling while held.
  const rewind = page.locator('#hold-rewind');
  await expect(rewind).toBeEnabled();
  const a = await center(page.locator('[data-pad="1"]'));
  const pad = await center(page.locator('#dpad'));
  const left = { ...pad, x: pad.x - 44 };
  await touch('touchStart', await center(rewind));
  await expect(rewind).toHaveAttribute('data-active', '');
  await touch('touchMove', a);
  await touch('touchMove', left);
  await expect(page.locator('#dpad[data-held], [data-pad][data-active]')).toHaveCount(0);
  await touch('touchEnd');
  await expect(rewind).not.toHaveAttribute('data-active');
  await expectPad(page, 0);
});

test('offline full-window play accepts wide starts just below the utility rows', async ({ page, context }) => {
  const touch = await startGame(page);
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await context.setOffline(true);
  const response = await page.reload();
  expect(response.fromServiceWorker()).toBe(true);
  await page.waitForFunction(() => window.machine?.debug_peek_ram(0) === 0xa5);
  await page.evaluate(() => { document.getElementById('game-presentation').requestFullscreen = undefined; });
  await page.locator('#fullscreen').tap();
  await expect(page.locator('#status')).toContainText('Fullscreen is unavailable');
  await page.evaluate(() => {
    window.utilityClicks = [];
    for (const button of document.querySelectorAll('.side-tools button')) {
      button.addEventListener('click', () => window.utilityClicks.push(button.id));
    }
  });
  for (const [group, tool, destination, mask] of [
    ['#dpad', '#save-state', '#dpad', 1],
    ['.action-buttons', '#hold-speed', '[data-pad="1"]', 0x80],
  ]) {
    const { y } = await page.locator(group).boundingBox();
    const blank = { ...await center(page.locator(tool)), y: y - 5, radiusX: 20, radiusY: 20 };
    const target = await center(page.locator(destination));
    if (group === '#dpad') target.x += 42;
    for (const drag of [false, true]) {
      await touch('touchStart', blank);
      await nextFrame(page);
      await expectPad(page, 0);
      await expect(page.locator('#hold-speed')).not.toHaveAttribute('data-active', '');
      if (drag) {
        await touch('touchMove', target);
        await expectPad(page, mask);
      }
      await touch('touchEnd');
      await expectPad(page, 0);
    }
  }
  expect(await page.evaluate(() => window.utilityClicks)).toEqual([]);
});
