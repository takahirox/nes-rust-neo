const get = id => document.getElementById(id);

export function setupFullscreen({ presentation, canvas, pads, notice, saveControls, syncWarnings, loaded }) {
  const fullscreen = get('fullscreen');
  const exit = get('exit-fullscreen');
  const desktop = exit.parentElement;
  const toolbar = fullscreen.parentElement;
  const play = get('play');
  const reset = get('reset');
  const states = get('state-controls');
  const target = get('choose-state');
  const profile = get('save-data');
  const cartridge = profile.parentElement;
  const speed = get('speed-controls');
  const multiplier = get('speed-multiplier');
  const settings = speed.parentElement;
  const mute = get('mute');
  const sound = mute.parentElement;
  const volume = get('volume');
  const disk = get('disk-controls');
  const warning = get('fullscreen-save-warning');
  const status = get('status');
  const chrome = document.querySelectorAll('header, .toolbar, .game-entry, .notices');
  const touch = matchMedia('(pointer: coarse)');
  const small = matchMedia('(max-width: 760px), (orientation: landscape) and (max-height: 600px) and (max-width: 1100px)');
  const landscape = matchMedia('(orientation: landscape)');
  const left = get('left-tools');
  const right = get('right-tools');
  const playback = get('playback');
  const targets = get('targets');
  const navigation = get('navigation');
  const more = get('more-controls');
  const menu = get('player-menu');
  const options = get('menu-options');
  const controls = get('control-settings');
  const toggle = get('toggle-pads');
  let fromKeyboard = false;

  // Keep pointer capture and focus when an inset changes without moving a control.
  function place(element, parent, before) {
    if (element.parentElement === parent) return;
    if (before?.parentElement === parent) before.before(element);
    else parent.append(element);
  }

  // The grid gives each tool stack the space remaining above its actual
  // controller, including the system-button gap. A row needs a 44px target.
  function capacity(stack) {
    const { width, height } = stack.getBoundingClientRect();
    const gap = parseFloat(getComputedStyle(stack).rowGap);
    return { width, rows: Math.floor((height + gap) / (44 + gap)) };
  }

  function fitSaves({ width, rows }) {
    // Two 44px actions and a 6px gap. A 78px chooser can join them
    // at 178px, or share a row with the 72px profile at 156px.
    const quickRows = width < 94 ? 2 : 1;
    const quick = rows >= quickRows;
    const combined = rows === 1 && width >= 178;
    const chooser = combined || (width >= 78 && rows >= quickRows + 1);
    const wide = width >= 156;
    const profiles = chooser && !combined && (wide || rows >= quickRows + 2);

    // In a 132px gutter, pair Reset with the profile and Pause with
    // the chooser. On wider two-row layouts Pause fits beside Save/Load.
    const split = !wide && width >= 132 && rows === 3;
    const playbackRow = width >= 106 && rows >= (wide ? 3 : 4);
    const shareQuick = wide && rows === 2;
    const shareTarget = !wide && width >= 132 && (rows === 2 || split);
    place(play, shareTarget ? targets : playbackRow || shareQuick ? playback : options, reset);
    place(reset, playbackRow || split ? playback : options);
    place(target, chooser ? targets : options, targets.firstElementChild);
    place(profile, split ? playback : profiles ? targets : options);
    const quickRow = combined ? targets : shareQuick ? playback : left;
    place(states, quick ? quickRow : options);
  }

  function fitPlayback({ width, rows }) {
    // Reserve navigation and both holds first. If necessary share
    // navigation with mute (three 44px targets) and a compact slider.
    const single = width < 94;
    const soundRow = !single && rows >= 3;
    const inlineAudio = !soundRow && width >= 144;
    const speaker = soundRow || inlineAudio || (single && rows >= 5);
    // The multiplier needs 60px plus two 4px gaps beside the holds.
    const directSpeed = width >= 156 || (width >= 60 && rows >= (single ? 6 : 4));
    // In one column, navigation and holds take four rows, then mute,
    // the multiplier (when it fits) and the slider each need one more.
    const slider = soundRow || width >= 194 || (single && rows >= (directSpeed ? 7 : 6));
    place(sound, inlineAudio ? navigation : right, inlineAudio ? fullscreen : speed);
    place(mute, speaker ? sound : options, volume);
    place(volume, slider ? sound : get('menu-volume'));
    place(multiplier, directSpeed ? speed : get('menu-speed'));
  }

  function fitTools() {
    const focused = document.activeElement;
    const saves = capacity(left);
    const audio = capacity(right);
    fitSaves(saves);
    fitPlayback(audio);
    if (focused !== document.body && document.activeElement === document.body && !saveControls.dialogOpen()) {
      const fallback = loaded() ? canvas : more;
      (menu.open ? get('close-menu') : fallback).focus({ preventScroll: true });
    }
  }

  const observer = new ResizeObserver(() => {
    if (presentation.hasAttribute('data-mobile')) fitTools();
  });

  function layout(event) {
    const expanded = document.fullscreenElement === presentation;
    const mobile = touch.matches || (!expanded && small.matches);
    const wasMobile = presentation.hasAttribute('data-mobile');
    const sideways = mobile && landscape.matches;
    if (event?.type === 'change' && mobile === wasMobile &&
        sideways === presentation.hasAttribute('data-landscape')) return;
    for (const element of chrome) element.inert = expanded;
    pads.clear();
    observer.disconnect();
    presentation.toggleAttribute('data-mobile', mobile);
    presentation.toggleAttribute('data-landscape', sideways);
    syncWarnings();
    if (mobile) {
      if (!wasMobile) {
        navigation.append(fullscreen, exit);
        right.append(speed);
        options.before(warning, disk);
      }
      fitTools();
      observer.observe(left);
      observer.observe(right);
    } else {
      if (wasMobile) {
        menu.close();
        presentation.removeAttribute('data-pads-hidden');
        toggle.textContent = 'Hide touch pads';
        toolbar.append(play, reset, fullscreen);
        states.prepend(target);
        speed.append(multiplier);
        sound.replaceChildren(mute, volume);
        settings.querySelector('.options').before(sound);
        get('screen').append(disk);
        menu.after(warning);
        desktop.append(exit);
      }
      if (expanded) {
        exit.before(states, profile, speed);
      } else {
        fullscreen.before(states);
        cartridge.append(profile);
        settings.prepend(speed);
      }
    }
    // Native file pickers and browser shortcuts can leave fullscreen
    // while a dialog is open. Keep focus in the topmost dialog.
    if (event?.type !== 'fullscreenchange' || saveControls.dialogOpen() || menu.open) return;
    if (expanded) (loaded() ? canvas : exit).focus({ preventScroll: true });
    else (fromKeyboard || !loaded() ? fullscreen : canvas).focus({ preventScroll: true });
  }

  more.onclick = () => {
    pads.clear();
    options.before(controls);
    get('menu-title').after(status);
    menu.showModal();
  };
  get('close-menu').onclick = () => menu.close();
  menu.onclose = () => {
    settings.append(controls);
    presentation.querySelector('.touch').after(status);
    if (presentation.hasAttribute('data-mobile') && !saveControls.dialogOpen()) {
      more.focus({ preventScroll: true });
    }
  };
  toggle.onclick = () => {
    const hidden = presentation.toggleAttribute('data-pads-hidden');
    toggle.textContent = hidden ? 'Show touch pads' : 'Hide touch pads';
    menu.close();
  };
  fullscreen.onclick = async event => {
    fromKeyboard = event.detail === 0;
    try {
      await presentation.requestFullscreen();
    } catch {
      notice('Fullscreen is unavailable in this browser.');
    }
  };
  exit.onclick = () => document.exitFullscreen().catch(() => notice('Could not leave fullscreen.'));
  document.addEventListener('fullscreenchange', layout);
  for (const query of [touch, small, landscape]) query.addEventListener('change', layout);
  layout();
}
