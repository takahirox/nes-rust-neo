const get = id => document.getElementById(id);

export function setupFullscreen({ presentation, canvas, pads, notice, saveControls, syncWarnings, loaded }) {
  const fullscreen = get('fullscreen');
  const exit = get('exit-fullscreen');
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
  const landscape = matchMedia('(pointer: coarse) and (orientation: landscape)');
  const left = get('left-tools');
  const right = get('right-tools');
  const more = get('more-controls');
  const menu = get('player-menu');
  const options = get('menu-options');
  const toggle = get('toggle-pads');
  let fromKeyboard = false;

  // Only move controls that change homes. In particular, don't break pointer
  // capture on an active speed button when a safe inset changes.
  function place(element, parent, before) {
    if (element.parentElement === parent) return;
    if (before?.parentElement === parent) before.before(element);
    else parent.append(element);
  }

  function fitTools() {
    const { width, height } = left.getBoundingClientRect();
    // Hiding the pads can leave space for only one button per row.
    const narrow = width < 100;
    const rows = Math.floor((height + 6) / 50); // 44px targets with 6px spacing.
    const directStates = rows >= (narrow ? 2 : 1);
    // On short, wide screens fit the selector and both quick actions
    // on one line. Otherwise share its row with the profile or speaker.
    const compact = width >= 184 && rows > 0 && rows < 3;
    const directTarget = compact || (rows >= 2 && width >= 128);
    const fullAudio = (compact && rows >= 2) || (rows >= 3 && width >= 112);
    const directProfile = (rows >= 4 && width >= 128) || (rows >= 3 && width >= 170);
    // Two 44px holds, a 66px select and two gaps, or a separate
    // multiplier row above the holds and below the navigation row.
    const directMultiplier = width >= 166 || (!narrow && right.clientHeight >= 144);
    const targets = get('targets');
    place(target, directTarget ? targets : options);
    place(profile, directProfile ? targets : options);
    const quickRow = compact ? targets : left;
    place(states, directStates ? quickRow : options, sound);
    const speakerRow = directTarget && !compact ? targets : options;
    if (fullAudio) place(mute, sound);
    else place(mute, rows >= 3 ? left : speakerRow);
    place(volume, fullAudio ? sound : get('menu-volume'));
    place(sound, left);
    place(exit, narrow && right.clientHeight < 194 ? options : get('navigation'));
    place(multiplier, directMultiplier ? speed : get('menu-speed'));
    if (document.activeElement === document.body && !saveControls.dialogOpen()) {
      const fallback = loaded() ? canvas : more;
      (menu.open ? get('close-menu') : fallback).focus({ preventScroll: true });
    }
  }

  const observer = new ResizeObserver(() => {
    if (presentation.hasAttribute('data-landscape')) fitTools();
  });

  function layout() {
    const expanded = document.fullscreenElement === presentation;
    const sideways = expanded && landscape.matches;
    for (const element of chrome) element.inert = expanded;
    pads.clear();
    observer.disconnect();
    const wasSideways = presentation.hasAttribute('data-landscape');
    presentation.toggleAttribute('data-landscape', sideways);
    syncWarnings();
    if (sideways) {
      right.append(speed);
      menu.querySelector('.save-dialog-header').after(warning, disk);
      fitTools();
      observer.observe(left);
    } else {
      if (wasSideways) {
        menu.close();
        presentation.removeAttribute('data-pads-hidden');
        toggle.textContent = 'Hide touch pads';
        states.prepend(target);
        speed.append(multiplier);
        sound.replaceChildren(mute, volume);
        settings.querySelector('.options').before(sound);
        get('screen').append(disk);
        menu.after(warning);
        right.after(exit);
      }
      if (expanded) {
        exit.before(states, profile, speed);
      } else {
        fullscreen.before(states);
        cartridge.append(profile);
        settings.prepend(speed);
      }
    }
    // A native picker or browser shortcut can leave fullscreen during a save dialog.
    if (saveControls.dialogOpen()) return;
    if (expanded) (loaded() ? canvas : exit).focus({ preventScroll: true });
    else (fromKeyboard || !loaded() ? fullscreen : canvas).focus({ preventScroll: true });
  }

  more.onclick = () => {
    pads.clear();
    options.before(status);
    menu.showModal();
  };
  get('close-menu').onclick = () => menu.close();
  menu.onclose = () => {
    presentation.querySelector('.touch').after(status);
    if (presentation.hasAttribute('data-landscape') && !saveControls.dialogOpen()) {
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
  landscape.addEventListener('change', () => {
    if (document.fullscreenElement === presentation) layout();
  });
}
