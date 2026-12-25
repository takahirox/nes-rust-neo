const keys = new Map([
  ['KeyX', 1], ['KeyZ', 2], ['ShiftLeft', 4], ['ShiftRight', 4], ['Enter', 8],
  ['ArrowUp', 16], ['ArrowDown', 32], ['ArrowLeft', 64], ['ArrowRight', 128],
]);

// Clockwise in screen coordinates, starting at Right. Each sector spans 45°.
const sectors = [128, 128 | 32, 32, 32 | 64, 64, 64 | 16, 16, 16 | 128];

export function joystickMask(x, y, previous = 0) {
  // Engage at 14 CSS pixels, release below 10. Keep a held direction
  // for another 5° across either boundary, including the wrap at Left.
  if (Math.hypot(x, y) < (previous ? 10 : 14)) return 0;
  const angle = Math.atan2(y, x) * 180 / Math.PI;
  if (previous) {
    const delta = Math.abs(angle - sectors.indexOf(previous) * 45) % 360;
    if (Math.min(delta, 360 - delta) <= 27.5) return previous;
  }
  return sectors[(Math.round(angle / 45) + 8) % 8];
}

function contains(rect, x, y) {
  return x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom;
}

function moved(element, rect) {
  const current = element.getBoundingClientRect();
  return current.left !== rect.left || current.top !== rect.top ||
    current.width !== rect.width || current.height !== rect.height;
}

export function controls(panel, canvas, enabled, gesture, speedSelect, { speed, rewind }) {
  // Follow the nearest region as controls move between the player and More.
  const player = panel.closest('.player');
  const gameplay = '.player, #disk-controls, #menu-options';
  function isGameplay(target) {
    const region = target.closest(
      `${gameplay}, dialog, .game-entry, .options, #control-settings, #status, #fullscreen-save-warning, ` +
      '#menu-volume, #menu-speed, #toggle-pads, input, textarea, select, [contenteditable]'
    );
    return region.matches(gameplay);
  }
  function preventNativeGesture(event) {
    const target = event.target instanceof Element ? event.target : event.target.parentElement;
    if (isGameplay(target)) event.preventDefault();
  }
  for (const type of ['selectstart', 'dragstart', 'contextmenu']) {
    player.addEventListener(type, preventNativeGesture);
  }

  // Chromium can redirect pointerdown and the resulting mouse events to
  // different controls. Hit-test before layout or focus can change.
  let touchStart;
  player.addEventListener('pointerdown', event => {
    let hit = event.target;
    if (event.pointerType === 'touch') {
      hit = document.elementFromPoint(event.clientX, event.clientY);
      if (event.isPrimary) {
        touchStart = { id: event.pointerId, control: hit?.closest('button, input, select') };
      }
    }
    // A wide contact can be delivered to a neighboring control. Route
    // only starts on the exposed part of the landing surface, before
    // Speed, Start, etc. can handle a redirected pointerdown.
    const landing = hit?.closest('.pad-landing');
    if (landing !== faceLanding && landing !== directionLanding) return;
    if (!landing.contains(event.target)) event.stopPropagation();
    if (landing === faceLanding) startFace(event);
    else startDirection(event);
  }, true);
  player.addEventListener('click', event => {
    if (event.pointerType !== 'touch' || event.pointerId !== touchStart?.id) return;
    const button = event.target.closest('button');
    // Guard settings buttons in More against redirected taps too.
    if (button && button !== touchStart.control && (isGameplay(button) || button.closest('#menu-options'))) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, true);

  // Pointer capture doesn't change which element supplies touch-action.
  // Block scrolling on redirected landing starts before it cancels the drag.
  // A redirected touch can also change the volume range on touchstart itself.
  const volume = player.querySelector('#volume');
  player.addEventListener('touchstart', event => {
    for (const { clientX, clientY, target } of event.changedTouches) {
      const hit = document.elementFromPoint(clientX, clientY);
      const landing = hit?.closest('.pad-landing');
      if ((landing && !landing.contains(target)) || (target === volume && hit !== volume)) {
        event.preventDefault();
      }
    }
  }, { passive: false });
  // Native controls can also activate on the synthesized mousedown, before click.
  player.addEventListener('mousedown', event => {
    if (!event.sourceCapabilities?.firesTouchEvents || !touchStart) return;
    const input = event.target.closest('#volume, #speed-multiplier, #disk-side');
    if (input && input !== touchStart.control) event.preventDefault();
  }, true);

  const keyboard = new Set();
  const systemPointers = new Map();
  const keyboardButtons = new Set();
  const buttons = [...panel.querySelectorAll('[data-pad]')];
  const face = panel.querySelector('.action-buttons');
  const faceLanding = face.closest('.pad-landing');
  const singles = [...face.querySelectorAll('[data-pad]')];
  const pair = face.querySelector('.face-pair');
  const facePointers = new Map();
  let faceBounds;
  let slideInput;
  let combinations;
  const dpad = panel.querySelector('#dpad');
  const directionLanding = dpad.closest('.pad-landing');
  const directionPointers = new Map();
  let directionBounds;
  const base = dpad.querySelector('.stick-base');
  const knob = base.querySelector('.stick-knob');
  let touchEnabled = false;
  let stick;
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

  function resetStick() {
    stick = undefined;
    dpad.removeAttribute('data-held');
    dpad.removeAttribute('data-active');
    base.style.left = '';
    base.style.top = '';
    knob.style.transform = '';
  }

  function clearTouches() {
    // Leave native capture in place until lift so an old contact cannot
    // land on another control. Ignore further moves from that contact.
    systemPointers.clear();
    directionPointers.clear();
    facePointers.clear();
    pair.removeAttribute('data-active');
    resetStick();
  }

  function clear() {
    keyboard.clear();
    clearTouches();
    keyboardButtons.clear();
    const pads = Array.from(connectedPads());
    for (const pad of pads) {
      if (pad) blockedPads.add(pad.index);
    }
    for (const modifier of modifiers) modifier.clear(pads.find(standard));
    for (const button of buttons) button.removeAttribute('data-active');
  }
  window.addEventListener('blur', clear);
  window.screen.orientation?.addEventListener('change', clear);
  window.addEventListener('resize', clearTouches);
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
    const rect = directionBounds;
    if (!contains(rect, event.clientX, event.clientY)) return 0;
    const x = (event.clientX - rect.left) / rect.width;
    const y = (event.clientY - rect.top) / rect.height;
    return (x < 1 / 3 ? 64 : x > 2 / 3 ? 128 : 0) | (y < 1 / 3 ? 16 : y > 2 / 3 ? 32 : 0);
  }
  function capture(target, event, surface = target) {
    if (event.button !== 0) return false;
    // Chromium can retarget a touch in a gap to a nearby button. Check
    // only the starting point so captured drags can still leave the pad.
    if (event.pointerType === 'touch' &&
        !contains(surface.getBoundingClientRect(), event.clientX, event.clientY)) return false;
    event.preventDefault();
    target.setPointerCapture(event.pointerId);
    return true;
  }
  function release(pointerId) {
    systemPointers.delete(pointerId);
    directionPointers.delete(pointerId);
    facePointers.delete(pointerId);
    if (stick?.id === pointerId) resetStick();
  }

  function checkFaceLayout() {
    if (facePointers.size && moved(face, faceBounds)) facePointers.clear();
  }

  // A captured event keeps its original target. Use the finger's actual
  // position so even a wide touch can land in neutral space.
  function faceMask({ clientX: x, clientY: y }, previous) {
    if (!contains(faceBounds, x, y)) return 0;
    const gap = pair.getBoundingClientRect();
    if (x >= gap.left && x < gap.right) return combinations && contains(gap, x, y) ? 3 : 0;
    for (const button of singles) {
      const mask = Number(button.dataset.pad);
      const rect = button.getBoundingClientRect();
      const radius = rect.width / 2;
      // Give a held circle 2px of jitter tolerance, never into the gap.
      const distance = Math.hypot(x - rect.left - radius, y - rect.top - radius);
      if (distance <= radius + (previous === mask ? 2 : 0)) return mask;
    }
    return 0;
  }
  // Give Chromium a click target even in the empty margins so a wide
  // touch is less likely to be redirected to a nearby native control.
  for (const landing of [faceLanding, directionLanding]) {
    landing.addEventListener('click', event => event.preventDefault());
  }
  function startFace(event) {
    if (!touchEnabled || !enabled()) return;
    checkFaceLayout();
    if (!facePointers.size) faceBounds = face.getBoundingClientRect();
    const mask = faceMask(event);
    if ((!slideInput && !mask) || !capture(face, event, faceLanding)) return;
    facePointers.set(event.pointerId, mask);
    gesture();
  }
  face.addEventListener('pointermove', event => {
    const id = event.pointerId;
    if (!slideInput) return;
    checkFaceLayout();
    if (facePointers.has(id)) facePointers.set(id, faceMask(event, facePointers.get(id)));
  });
  function checkDirectionLayout() {
    if (directionPointers.size && moved(dpad, directionBounds)) {
      directionPointers.clear();
      resetStick();
    }
  }
  function moveStick(event) {
    const { id, x, y, baseX, baseY } = stick;
    const rect = directionBounds;
    if (!stick.engaged) {
      if (!contains(rect, event.clientX, event.clientY)) return;
      stick.engaged = true;
    }
    const dx = event.clientX - x;
    const dy = event.clientY - y;
    const mask = joystickMask(dx, dy, directionPointers.get(id));
    directionPointers.set(id, mask);
    dpad.toggleAttribute('data-active', Boolean(mask));

    // Limit only the artwork. Keep the true origin even at a floating
    // edge, and keep the knob center inside the pad on long drags.
    const scale = 40 / Math.max(40, Math.hypot(dx, dy));
    const left = Math.max(rect.left - baseX, Math.min(rect.right - baseX, dx * scale));
    const top = Math.max(rect.top - baseY, Math.min(rect.bottom - baseY, dy * scale));
    knob.style.transform = `translate(${left}px, ${top}px)`;
  }
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    panel.addEventListener(type, event => release(event.pointerId));
  }
  function startDirection(event) {
    if (!touchEnabled || !enabled()) return;
    checkDirectionLayout();
    if (stick || !capture(dpad, event, directionLanding)) return;
    if (!directionPointers.size) directionBounds = dpad.getBoundingClientRect();
    const digital = dpad.dataset.input === 'dpad';
    directionPointers.set(event.pointerId, digital ? direction(event) : 0);
    gesture();
    if (digital) return;
    const rect = directionBounds;
    const floating = dpad.dataset.input === 'floating';
    const x = floating ? event.clientX : rect.left + rect.width / 2;
    const y = floating ? event.clientY : rect.top + rect.height / 2;
    const baseX = Math.max(rect.left, Math.min(rect.right, x));
    const baseY = Math.max(rect.top, Math.min(rect.bottom, y));
    stick = { id: event.pointerId, x, y, baseX, baseY, engaged: floating };
    base.style.left = `${baseX - rect.left}px`;
    base.style.top = `${baseY - rect.top}px`;
    dpad.setAttribute('data-held', '');
    moveStick(event);
  }
  dpad.addEventListener('pointermove', event => {
    checkDirectionLayout();
    if (stick?.id === event.pointerId) moveStick(event);
    else if (directionPointers.has(event.pointerId)) {
      directionPointers.set(event.pointerId, direction(event));
    }
  });
  for (const button of buttons) {
    const mask = Number(button.dataset.pad);
    button.disabled = true;
    if (!dpad.contains(button) && !face.contains(button)) {
      button.addEventListener('pointerdown', event => {
        if (!touchEnabled || !enabled() || !capture(button, event)) return;
        systemPointers.set(event.pointerId, mask);
        gesture();
      });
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
    setFaceInput(slide, adjacent) {
      if (slideInput === slide && combinations === adjacent) return;
      facePointers.clear();
      slideInput = slide;
      combinations = adjacent;
      face.toggleAttribute('data-no-pair', !adjacent);
      pair.removeAttribute('data-active');
    },
    setDirectionalInput(input) {
      if (dpad.dataset.input === input) return;
      clear();
      dpad.dataset.input = input;
      dpad.ariaLabel = input === 'dpad' ? 'Directional pad' : input === 'fixed' ? 'Fixed joystick' : 'Floating joystick';
    },
    setEnabled(value, canRewind, rewinding) {
      speedHold.setEnabled(value);
      rewindHold.setEnabled(canRewind);
      touchEnabled = value && !rewinding;
      // Busy operations like quick-save block new touches but can preserve
      // existing ones. Other interruptions explicitly clear input in main.
      if (rewinding) clearTouches();
      dpad.ariaDisabled = String(!touchEnabled);
      for (const button of buttons) button.disabled = !touchEnabled;
    },
    sample() {
      // Safe insets can move either group without a resize or pointer move.
      checkDirectionLayout();
      checkFaceLayout();
      let local = 0;
      for (const key of keyboard) local |= keys.get(key);
      for (const mask of systemPointers.values()) local |= mask;
      for (const mask of directionPointers.values()) local |= mask;
      for (const mask of facePointers.values()) local |= mask;
      for (const mask of keyboardButtons) local |= mask;
      const [firstPad, secondPad] = Array.from(connectedPads()).filter(standard);
      for (const modifier of modifiers) modifier.sample(firstPad);
      if (!enabled()) return;
      const first = clean(local | (firstPad ? gamepad(firstPad) : 0));
      pair.toggleAttribute('data-active', combinations && (first & 3) === 3);
      for (const button of buttons) button.toggleAttribute('data-active', Boolean(first & Number(button.dataset.pad)));
      return [first, secondPad ? clean(gamepad(secondPad)) : 0];
    },
  };
}
