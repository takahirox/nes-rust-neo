const keys = new Map([
  ['KeyX', 1], ['KeyZ', 2], ['ShiftLeft', 4], ['ShiftRight', 4], ['Enter', 8],
  ['ArrowUp', 16], ['ArrowDown', 32], ['ArrowLeft', 64], ['ArrowRight', 128],
]);

export function controls(panel, canvas, enabled, gesture, speedSelect, { speed, rewind }) {
  const keyboard = new Set();
  const pointers = new Map();
  const keyboardButtons = new Set();
  const buttons = [...panel.querySelectorAll('[data-pad]')];
  const dpad = panel.querySelector('#dpad');
  const blockedPads = new Set();
  const standard = pad => pad?.mapping === 'standard';

  function connectedPads() {
    try { return navigator.getGamepads?.() ?? []; }
    catch { return []; }
  }

  function focusGameFromSpeedSelect() {
    if (document.activeElement === speedSelect) canvas.focus({ preventScroll: true });
  }

  // Each modifier stays held until its last input source releases it.
  function hold({ button, code, shoulder, change }) {
    const heldKeys = new Set();
    const heldPointers = new Set();
    let padIndex;
    let blocked;
    let active = false;

    function update() {
      const held = heldKeys.size > 0 || heldPointers.size > 0 || padIndex !== undefined;
      if (active === held) return;
      active = held;
      if (held) focusGameFromSpeedSelect();
      change(held);
    }

    function clear(pad) {
      heldKeys.clear();
      heldPointers.clear();
      padIndex = undefined;
      blocked = pad?.buttons[shoulder]?.pressed ? pad.index : undefined;
      update();
    }

    button.addEventListener('contextmenu', event => event.preventDefault());
    button.addEventListener('pointerdown', event => {
      if (button.disabled || !capture(button, event)) return;
      heldPointers.add(event.pointerId);
      update();
      gesture();
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      button.addEventListener(type, event => {
        if (heldPointers.delete(event.pointerId)) update();
      });
    }
    button.addEventListener('blur', () => {
      heldKeys.delete('Enter');
      heldKeys.delete('Space');
      update();
    });

    return {
      clear,
      setEnabled(value) {
        if (button.disabled === !value) return;
        button.disabled = !value;
        clear(Array.from(connectedPads()).find(standard));
      },
      keydown(event, select) {
        if (button.disabled) return false;
        const shortcut = event.code === code && (!select || select === speedSelect);
        const focused = event.target === button && (event.code === 'Space' || event.code === 'Enter');
        if (!shortcut && !focused) return false;
        event.preventDefault();
        if (!event.repeat) {
          heldKeys.add(event.code);
          update();
          gesture();
        }
        return true;
      },
      keyup(key) {
        if (heldKeys.delete(key)) update();
      },
      disconnect(index) {
        if (blocked === index) blocked = undefined;
        if (padIndex === index) {
          padIndex = undefined;
          update();
        }
      },
      sample(pad) {
        if (button.disabled) return;
        const pressed = pad?.buttons[shoulder]?.pressed;
        if (!pressed || blocked !== pad.index) blocked = undefined;
        padIndex = pressed && blocked === undefined ? pad.index : undefined;
        update();
      },
    };
  }
  const speedHold = hold(speed);
  const rewindHold = hold(rewind);
  const modifiers = [speedHold, rewindHold];

  function clear() {
    keyboard.clear();
    pointers.clear();
    keyboardButtons.clear();
    const pads = Array.from(connectedPads());
    for (const pad of pads) {
      if (pad) blockedPads.add(pad.index);
    }
    for (const modifier of modifiers) modifier.clear(pads.find(standard));
    for (const button of buttons) button.removeAttribute('data-active');
  }
  window.addEventListener('blur', clear);
  window.addEventListener('gamepaddisconnected', event => {
    const { index } = event.gamepad;
    blockedPads.delete(index);
    for (const modifier of modifiers) modifier.disconnect(index);
  });
  window.addEventListener('keydown', event => {
    const { code, target } = event;
    if (event.ctrlKey || event.altKey || event.metaKey || document.querySelector('dialog[open]') ||
        target.closest?.('input, dialog, #help, #cartridge-picker')) return;
    const select = target.closest?.('select');
    if (modifiers.some(modifier => modifier.keydown(event, select))) return;
    if (!enabled() || select || (code === 'Enter' && target.closest?.('button'))) return;
    if (keys.has(code)) {
      event.preventDefault();
      keyboard.add(code);
      if (!event.repeat) gesture();
    }
  });
  window.addEventListener('keyup', event => {
    keyboard.delete(event.code);
    for (const modifier of modifiers) modifier.keyup(event.code);
  });

  function direction(event) {
    const rect = dpad.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width;
    const y = (event.clientY - rect.top) / rect.height;
    if (x < -.15 || x > 1.15 || y < -.15 || y > 1.15) return 0;
    return (x < 1 / 3 ? 64 : x > 2 / 3 ? 128 : 0) | (y < 1 / 3 ? 16 : y > 2 / 3 ? 32 : 0);
  }
  function capture(target, event) {
    if (event.button !== 0) return false;
    event.preventDefault();
    target.setPointerCapture(event.pointerId);
    return true;
  }
  function start(target, event, mask) {
    if (!enabled() || !capture(target, event)) return;
    pointers.set(event.pointerId, mask);
    gesture();
  }
  function release(event) { pointers.delete(event.pointerId); }
  panel.addEventListener('contextmenu', event => event.preventDefault());
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    panel.addEventListener(type, release);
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
    setEnabled(value, canRewind) {
      speedHold.setEnabled(value);
      rewindHold.setEnabled(canRewind);
      for (const button of buttons) button.disabled = !value;
    },
    sample() {
      let local = 0;
      for (const key of keyboard) local |= keys.get(key);
      for (const mask of pointers.values()) local |= mask;
      for (const mask of keyboardButtons) local |= mask;
      const [firstPad, secondPad] = Array.from(connectedPads()).filter(standard);
      for (const modifier of modifiers) modifier.sample(firstPad);
      if (!enabled()) return;
      const first = clean(local | (firstPad ? gamepad(firstPad) : 0));
      for (const button of buttons) button.toggleAttribute('data-active', Boolean(first & Number(button.dataset.pad)));
      return [first, secondPad ? clean(gamepad(secondPad)) : 0];
    },
  };
}
