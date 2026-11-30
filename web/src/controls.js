const keys = new Map([
  ['KeyX', 1], ['KeyZ', 2], ['ShiftLeft', 4], ['ShiftRight', 4], ['Enter', 8],
  ['ArrowUp', 16], ['ArrowDown', 32], ['ArrowLeft', 64], ['ArrowRight', 128],
]);

export function controls(panel, canvas, enabled, gesture, speedButton, speedSelect, onSpeedChange) {
  const keyboard = new Set();
  const pointers = new Map();
  const keyboardButtons = new Set();
  const buttons = [...panel.querySelectorAll('[data-pad]')];
  const dpad = panel.querySelector('#dpad');
  const blockedPads = new Set();
  const speedKeys = new Set();
  const speedPointers = new Set();
  let speedEnabled = false;
  let speedPad;
  let blockedShoulder;

  const standard = pad => pad?.mapping === 'standard';

  function connectedPads() {
    try { return navigator.getGamepads?.() ?? []; }
    catch { return []; }
  }

  function updateSpeed() {
    onSpeedChange(speedEnabled && (speedKeys.size > 0 || speedPointers.size > 0 || speedPad !== undefined));
  }

  function focusGameFromSpeedSelect() {
    if (document.activeElement === speedSelect) canvas.focus({ preventScroll: true });
  }

  function clearSpeed(firstPad) {
    speedKeys.clear();
    speedPointers.clear();
    speedPad = undefined;
    // Held shoulders must be released before they can activate speed again.
    blockedShoulder = firstPad?.buttons[5]?.pressed ? firstPad.index : undefined;
    updateSpeed();
  }

  function clear() {
    keyboard.clear();
    pointers.clear();
    keyboardButtons.clear();
    const pads = Array.from(connectedPads());
    for (const pad of pads) {
      if (pad) blockedPads.add(pad.index);
    }
    clearSpeed(pads.find(standard));
    for (const button of buttons) button.removeAttribute('data-active');
  }
  window.addEventListener('blur', clear);
  window.addEventListener('gamepaddisconnected', event => {
    const { index } = event.gamepad;
    blockedPads.delete(index);
    if (blockedShoulder === index) blockedShoulder = undefined;
    if (speedPad === index) {
      speedPad = undefined;
      updateSpeed();
    }
  });
  window.addEventListener('keydown', event => {
    const { code, target } = event;
    if (!enabled() || event.ctrlKey || event.altKey || event.metaKey ||
        target.closest?.('input, dialog, #help, #cartridge-picker')) return;
    const select = target.closest?.('select');
    if ((code === 'KeyF' && (!select || select === speedSelect)) ||
        (target === speedButton && (code === 'Space' || code === 'Enter'))) {
      event.preventDefault();
      if (!event.repeat) {
        focusGameFromSpeedSelect();
        speedKeys.add(code);
        updateSpeed();
        gesture();
      }
      return;
    }
    if (select || (code === 'Enter' && target.closest?.('button'))) return;
    if (keys.has(code)) {
      event.preventDefault();
      keyboard.add(code);
      if (!event.repeat) gesture();
    }
  });
  window.addEventListener('keyup', event => {
    keyboard.delete(event.code);
    if (speedKeys.delete(event.code)) updateSpeed();
  });
  speedButton.addEventListener('blur', () => {
    speedKeys.delete('Enter');
    speedKeys.delete('Space');
    updateSpeed();
  });

  function direction(event) {
    const rect = dpad.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width;
    const y = (event.clientY - rect.top) / rect.height;
    if (x < -.15 || x > 1.15 || y < -.15 || y > 1.15) return 0;
    return (x < 1 / 3 ? 64 : x > 2 / 3 ? 128 : 0) | (y < 1 / 3 ? 16 : y > 2 / 3 ? 32 : 0);
  }
  function capture(target, event) {
    if (!enabled() || event.button !== 0) return false;
    event.preventDefault();
    target.setPointerCapture(event.pointerId);
    return true;
  }
  function start(target, event, mask) {
    if (!capture(target, event)) return;
    pointers.set(event.pointerId, mask);
    gesture();
  }
  function release(event) { pointers.delete(event.pointerId); }
  function releaseSpeed(event) {
    if (speedPointers.delete(event.pointerId)) updateSpeed();
  }
  speedButton.addEventListener('contextmenu', event => event.preventDefault());
  speedButton.addEventListener('pointerdown', event => {
    if (!capture(speedButton, event)) return;
    focusGameFromSpeedSelect();
    speedPointers.add(event.pointerId);
    updateSpeed();
    gesture();
  });
  panel.addEventListener('contextmenu', event => event.preventDefault());
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    panel.addEventListener(type, release);
    speedButton.addEventListener(type, releaseSpeed);
  }
  dpad.addEventListener('pointerdown', event => start(dpad, event, direction(event)));
  dpad.addEventListener('pointermove', event => {
    if (pointers.has(event.pointerId)) pointers.set(event.pointerId, direction(event));
  });
  for (const button of buttons) {
    const mask = Number(button.dataset.pad);
    button.disabled = true;
    if (!dpad.contains(button)) {
      button.addEventListener('pointerdown', event => start(button, event, mask));
    }
    button.addEventListener('keydown', event => {
      if (enabled() && (event.code === 'Space' || event.code === 'Enter')) {
        event.preventDefault();
        keyboardButtons.add(mask);
        if (!event.repeat) gesture();
      }
    });
    function releaseKey() { keyboardButtons.delete(mask); }
    button.addEventListener('keyup', releaseKey);
    button.addEventListener('blur', releaseKey);
  }

  function gamepad(pad) {
    const pressed = index => pad.buttons[index]?.pressed;
    const [x, y] = pad.axes;
    const bits = [pressed(1), pressed(0), pressed(8), pressed(9),
      pressed(12) || y < -.45, pressed(13) || y > .45,
      pressed(14) || x < -.45, pressed(15) || x > .45];
    const mask = bits.reduce((value, on, i) => on ? value | (1 << i) : value, 0);
    if (!mask) blockedPads.delete(pad.index);
    return blockedPads.has(pad.index) ? 0 : mask;
  }

  function clean(mask) {
    if ((mask & 0x30) === 0x30) mask &= ~0x30;
    if ((mask & 0xc0) === 0xc0) mask &= ~0xc0;
    return mask;
  }

  return {
    clear,
    setEnabled(value) {
      if (speedEnabled !== value) {
        speedEnabled = value;
        clearSpeed(Array.from(connectedPads()).find(standard));
      }
      speedButton.disabled = !value;
      for (const button of buttons) button.disabled = !value;
    },
    sample() {
      let local = 0;
      for (const key of keyboard) local |= keys.get(key);
      for (const mask of pointers.values()) local |= mask;
      for (const mask of keyboardButtons) local |= mask;
      const [firstPad, secondPad] = Array.from(connectedPads()).filter(standard);
      const shoulder = firstPad?.buttons[5]?.pressed;
      if (!shoulder || blockedShoulder !== firstPad.index) blockedShoulder = undefined;
      const previousSpeedPad = speedPad;
      speedPad = shoulder && blockedShoulder === undefined ? firstPad.index : undefined;
      if (speedPad !== undefined && speedPad !== previousSpeedPad) focusGameFromSpeedSelect();
      updateSpeed();
      const first = clean(local | (firstPad ? gamepad(firstPad) : 0));
      for (const button of buttons) button.toggleAttribute('data-active', Boolean(first & Number(button.dataset.pad)));
      return [first, secondPad ? clean(gamepad(secondPad)) : 0];
    },
  };
}
