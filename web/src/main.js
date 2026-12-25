import { loadCore } from './wasm.js';
import { biosSize, DiskSave, forgetBios, readBios, writeBios } from './disk-storage.js';
import { frameMs, RewindHistory, rewindSpeed } from './rewind.js';
import { Sound } from './audio.js';
import { setupFullscreen } from './fullscreen.js';
import { createWakeLock } from './wake-lock.js';
import { controls } from './controls.js';
import { createSaveControls } from './saves.js';
import {
  addProfile, hasStates, nativeKey, readCheckpoint, readProfiles, readSession, readState,
  writeCheckpoint, writeProfiles, writeSession,
} from './save-storage.js';
import {
  BatterySaves, identify, listGames, preferencesKey, remember, remembered, removeGame,
  requestPersistentStorage, storageAdvice, storageErrorMessage,
} from './storage.js';

const get = id => document.getElementById(id);
const presentation = get('game-presentation');
const screen = get('screen');
const canvas = screen.querySelector('canvas');
const context = canvas.getContext('2d', { alpha: false });
const image = context.createImageData(256, 240);
const picker = get('rom');
const gamePicker = get('cartridge-picker');
const gameButton = get('change-cartridge');
const library = get('library');
const play = get('play');
const diskSide = get('disk-side');
const diskToggle = get('disk-toggle');
const biosInput = get('bios');
const biosButton = get('open-bios');
const help = get('help');
const rewindButton = get('hold-rewind');
const speedButton = get('hold-speed');
const speedSelect = get('speed-multiplier');
const speedOptions = new Set(Array.from(speedSelect.options, option => Number(option.value)));
const directionSelect = get('directional-input');
const slideInput = get('slide-input');
const adjacentCombinations = get('adjacent-combinations');
const directions = new Set(Array.from(directionSelect.options, option => option.value));
const keepAwake = get('keep-awake');
const updateWakeLock = createWakeLock(get('wake-lock-status'));
const prefs = {
  scale: '3', display: 'crt', volume: 100, muted: false, speed: Number(speedSelect.value),
  directionalInput: directionSelect.value, slideInput: true, adjacentCombinations: true,
  keepAwake: true,
};
const sound = new Sound();
const saves = new BatterySaves();
const warnings = new Map();
const checkpointMs = 5000;
const diskSideBytes = 65_500;
const maxGameBytes = 16 + 255 * diskSideBytes;
const maxFastFrames = 8;
// One animation callback, with room for ~800 mono samples per NTSC frame.
const audioBatch = new Float32Array(maxFastFrames * 1024);
let core;
let active;
let pendingGame;
let biosRequest;
let biosRemembered = false;
let running = false;
let busy = false;
let restoringState = false;
let pageHidden = false;
let rewind = new RewindHistory();
let speedHeld = false;
let playbackSpeed = 1;
let previous;
let budget = 0;
let lastSave = 0;
let lastCheckpoint = 0;
let writingCheckpoint = false;
let queuedCheckpoint;
let noticeTimer;

function notice(message, duration) {
  clearTimeout(noticeTimer);
  const status = get('status');
  status.textContent = message;
  status.toggleAttribute('data-persistent', Boolean(message && !duration));
  status.removeAttribute('data-expired');
  if (duration) noticeTimer = setTimeout(() => notice(''), duration);
  else if (message) noticeTimer = setTimeout(() => status.setAttribute('data-expired', ''), 3000);
}

function warn(category, message) {
  if (message) warnings.set(category, message);
  else warnings.delete(category);
  syncWarnings();
}

function mobileResumeWarning() {
  if (!presentation.hasAttribute('data-mobile') || !active?.timeline) return '';
  return [warnings.get('session'), warnings.get('checkpoint')].filter(Boolean).join(' ');
}

function syncWarnings() {
  const diskWarning = active?.diskSave?.failed
    ? `Could not save disk changes for ${active.name}. Keep this tab open. ${storageAdvice}` : '';
  const saveWarning = [saves.warning, diskWarning].filter(Boolean).join(' ');
  const parts = [...warnings.values(), saveWarning].filter(Boolean);
  const text = parts.join(' ');
  if (get('warnings').textContent !== text) get('warnings').textContent = text;
  get('warnings').hidden = parts.length === 0;
  get('retry-save').hidden = Boolean(pendingGame?.conflict) || (!pendingGame && !saveWarning);
  const fullscreenWarning = get('fullscreen-save-message');
  // The pending game can differ from the one whose saves need a retry.
  const restoreWarning = presentation.hasAttribute('data-mobile') && !pendingGame?.conflict && warnings.get('restore');
  const resumeWarning = mobileResumeWarning();
  const fullscreenText = [restoreWarning, saveWarning, resumeWarning].filter(Boolean).join(' ');
  get('retry-restore').hidden = !restoreWarning;
  get('fullscreen-retry-save').hidden = !saveWarning && !resumeWarning;
  if (fullscreenWarning.textContent !== fullscreenText) fullscreenWarning.textContent = fullscreenText;
  get('fullscreen-save-warning').hidden = !fullscreenText;
}

function soundError(error) {
  warn('audio', `Audio is unavailable (${error.message}).`);
}

function unlockAudio() {
  if (!document.hidden && !prefs.muted && !sound.active) {
    sound.unlock().then(() => {
      warn('audio', '');
      if (document.hidden) return sound.suspend();
    }).catch(soundError);
  }
}

function enabled() {
  return Boolean(active && running && !busy && !document.hidden);
}

function syncWakeLock(retry = false) {
  const preview = active && rewind.active && !busy && !document.hidden;
  updateWakeLock(prefs.keepAwake && !pageHidden && !restoringState && (enabled() || Boolean(preview)), retry);
}

function gameplayGesture() {
  unlockAudio();
  syncWakeLock(true);
}

function resetPacing() {
  previous = undefined;
  budget = 0;
}

function updateSpeed(held = speedHeld) {
  speedHeld = held;
  const modified = held && !rewind.active;
  const speed = modified ? prefs.speed : 1;
  if (speed !== playbackSpeed) {
    resetPacing();
    if (!rewind.active) sound.clear();
  }
  playbackSpeed = speed;
  speedButton.toggleAttribute('data-active', modified);
}

const pads = controls(document.querySelector('.touch'), canvas, enabled, gameplayGesture, speedSelect, {
  speed: { button: speedButton, code: 'KeyF', shoulder: 5, change: updateSpeed },
  rewind: { button: rewindButton, code: 'KeyR', shoulder: 4, change: holdRewind },
});
const saveControls = createSaveControls({
  current: () => ({ active, busy: busy || rewind.active, core }), operate, notice, releaseInput: pads.clear,
  focusSaveControl, restoreState, changeProfile, importProfile, removeProfile, selectionChanged: rememberSession,
});

function focusSaveControl(control) {
  const focus = () => {
    // A resize can move the opener while a save dialog is on top.
    const menu = get('player-menu');
    if (menu.open && !menu.contains(control)) get('close-menu').focus({ preventScroll: true });
    else if (menu.contains(control) && !menu.open) get('more-controls').focus({ preventScroll: true });
    else control.focus({ preventScroll: true });
  };
  // The browser can exit a frame before fullscreenchange restores the
  // page controls. Let that handler finish before restoring picker focus.
  if (!document.fullscreenElement && gameButton.closest('[inert]')) {
    document.addEventListener('fullscreenchange', focus, { once: true });
  } else {
    focus();
  }
}

function syncUI() {
  const locked = busy || rewind.active;
  play.textContent = running ? 'Pause' : 'Play';
  play.disabled = !active || locked;
  get('reset').disabled = !active || locked;
  gameButton.disabled = !core || locked;
  get('open-file').disabled = !core || locked;
  get('retry-save').disabled = get('retry-restore').disabled = get('fullscreen-retry-save').disabled = locked;
  get('save-choices').disabled = locked;
  diskSide.disabled = diskToggle.disabled = locked;
  biosButton.disabled = get('forget-bios').disabled = get('cancel-bios').disabled = locked;
  for (const button of library.querySelectorAll('button')) button.disabled = locked;
  pads.setEnabled(enabled(), rewind.available && !busy && !document.hidden && !restoringState, rewind.active);
  rewindButton.toggleAttribute('data-active', rewind.active && !restoringState);
  syncWakeLock();
  saveControls.sync();
}

async function flushDisk(force = false) {
  const disk = active?.diskSave;
  if (disk?.dirty(core) && (force || (!disk.failed && !disk.writing))) {
    await disk.flush(core);
    warn('save', '');
  }
}

async function flushSave() {
  if (active?.diskSave) await flushDisk(true);
  saves.capture(active?.save, core);
  const writing = saves.flush(active?.save);
  warn('save', '');
  if (writing) {
    await writing;
    warn('save', '');
  }
}

function rememberSession() {
  if (!active?.timeline) return;
  const identity = { game: active.id, profile: active.profile?.id ?? 'game', timeline: active.timeline };
  try {
    writeSession({ ...identity, running, target: saveControls.selected(active)?.id });
    warn('session', '');
    return identity;
  } catch (error) {
    warn('session', storageErrorMessage(error, 'Could not remember this session.'));
  }
}

// Capture the bytes and their identity together, before any asynchronous work.
// While one write is pending, keep only the latest event-driven replacement.
async function checkpoint() {
  if (rewind.active) return;
  lastCheckpoint = performance.now();
  const identity = rememberSession();
  if (!identity) return;
  try {
    queuedCheckpoint = { ...identity, snapshot: core.snapshot() };
  } catch {
    warn('checkpoint', 'Could not capture automatic resume data.');
    return;
  }
  if (writingCheckpoint) return;
  writingCheckpoint = true;
  while (queuedCheckpoint) {
    const next = queuedCheckpoint;
    queuedCheckpoint = undefined;
    try {
      await writeCheckpoint(next);
      warn('checkpoint', '');
    } catch (error) {
      warn('checkpoint', `Could not save automatic resume data. ${storageErrorMessage(error, storageAdvice)}`);
    }
  }
  writingCheckpoint = false;
}

function startTimeline() {
  if (!active.remembered) return;
  // Invalidate the old branch even if the first replacement write fails.
  active.timeline = crypto.randomUUID();
  checkpoint();
}

async function resumeSession(session) {
  const sameProfile = session.profile === (active.profile?.id ?? 'game');
  running = session.running;
  if (sameProfile && session.target) {
    try {
      if (!await saveControls.restoreTarget(session.target)) notice('Saved state unavailable. New state selected.');
    } catch {
      notice('Could not read the selected state. New state selected.');
    }
  }
  try {
    const saved = sameProfile && await readCheckpoint();
    if (saved?.game !== active.id || saved.profile !== session.profile || saved.timeline !== session.timeline ||
        !(saved.snapshot instanceof Uint8Array) || saved.snapshot.length > core.snapshotLimit()) {
      throw new Error('Checkpoint unavailable.');
    }
    core.prepareSnapshot(saved.snapshot);
    // The regular open already recovered native saves and acquired the disk
    // lock. Automatic resume must never write an older snapshot over them.
    if (active.profile && !sameBytes(nativeBytes(true), nativeBytes())) {
      throw new Error('Native progress changed.');
    }
    activatePrepared();
    active.timeline = session.timeline;
    rememberSession();
  } catch {
    notice('Could not resume the last checkpoint. Opened the game with available save data.');
    startTimeline();
  } finally {
    core.discard();
  }
}

function updateScanlines(height) {
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  const samplesPerRow = Math.round(height * ratio) / canvas.height;
  const strength = Math.max(0, Math.min(1, samplesPerRow - 1.5));
  screen.style.setProperty('--scanline-height', `${height / canvas.height}px`);
  screen.style.setProperty('--scanline-opacity', String(strength * .07));
}

// Fade the scanlines at small output sizes, as in the SNES reference.
const picture = canvas.parentElement;
new ResizeObserver(([entry]) => updateScanlines(entry.contentRect.height)).observe(picture);
window.addEventListener('resize', () => updateScanlines(picture.getBoundingClientRect().height));

function applyPreferences() {
  keepAwake.checked = prefs.keepAwake;
  syncWakeLock();
  directionSelect.value = prefs.directionalInput;
  pads.setDirectionalInput(prefs.directionalInput);
  slideInput.checked = prefs.slideInput;
  adjacentCombinations.checked = prefs.adjacentCombinations;
  pads.setFaceInput(prefs.slideInput, prefs.adjacentCombinations);
  screen.dataset.scale = get('scale').value = prefs.scale;
  screen.dataset.display = get('display').value = prefs.display;
  const volume = prefs.muted ? 0 : prefs.volume;
  get('volume').value = volume;
  get('volume').setAttribute('aria-valuetext', volume ? `${volume}%` : '0% (muted)');
  const mute = get('mute');
  const muteLabel = prefs.muted ? 'Unmute' : 'Mute';
  mute.setAttribute('aria-pressed', String(prefs.muted));
  mute.setAttribute('aria-label', muteLabel);
  mute.title = muteLabel;
  sound.settings(prefs.volume / 100, prefs.muted);
  speedSelect.value = String(prefs.speed);
  speedButton.toggleAttribute('data-slow', prefs.speed < 1);
  updateSpeed();
}

try {
  const stored = JSON.parse(localStorage.getItem(preferencesKey));
  if (stored) {
    if (['fit', '1', '2', '3'].includes(stored.scale)) prefs.scale = stored.scale;
    if (['pixel', 'crt'].includes(stored.display)) prefs.display = stored.display;
    if (Number.isFinite(stored.volume) && stored.volume > 0) prefs.volume = Math.min(100, stored.volume);
    prefs.muted = stored.muted === true || stored.volume === 0;
    prefs.keepAwake = stored.keepAwake !== false;
    if (speedOptions.has(stored.speed)) prefs.speed = stored.speed;
    if (directions.has(stored.directionalInput)) prefs.directionalInput = stored.directionalInput;
    if (typeof stored.slideInput === 'boolean') prefs.slideInput = stored.slideInput;
    if (typeof stored.adjacentCombinations === 'boolean') prefs.adjacentCombinations = stored.adjacentCombinations;
  }
} catch {
  warn('preferences', 'Could not read preferences from browser storage.');
}
applyPreferences();

function storePreferences() {
  applyPreferences();
  try {
    localStorage.setItem(preferencesKey, JSON.stringify(prefs));
    warn('preferences', '');
  } catch {
    warn('preferences', `Could not save preferences in this browser. ${storageAdvice}`);
  }
}

async function refreshLibrary() {
  try {
    const games = await listGames();
    const nameCounts = new Map();
    for (const { name } of games) nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
    const rows = games.map(({ id, name }, index) => {
      const row = document.createElement('li');
      const open = document.createElement('button');
      open.textContent = name;
      open.type = 'button';
      open.onclick = () => {
        unlockAudio();
        operate(async () => {
          const record = await remembered(id);
          if (!record || record.id !== id) throw new Error('This game is missing from local storage.');
          await insert(record);
        });
      };
      const remove = document.createElement('button');
      remove.textContent = 'Remove';
      remove.type = 'button';
      remove.className = 'remove-cartridge';
      remove.setAttribute('aria-label', `Remove ${name}`);
      remove.onclick = () => operate(async () => {
        await removeGame(id);
        if (active?.id === id) {
          active.remembered = false;
          active.timeline = undefined;
        }
        await refreshLibrary();
        get('library-status').textContent = `Removed ${name} from this browser’s list.`;
      });
      if (nameCounts.get(name) > 1) {
        const hash = document.createElement('small');
        hash.id = `rom-hash-${index}`;
        hash.textContent = id.slice(0, 12);
        open.setAttribute('aria-label', name);
        open.setAttribute('aria-describedby', hash.id);
        remove.setAttribute('aria-describedby', hash.id);
        open.append(hash);
      }
      row.append(open, remove);
      return row;
    });
    library.replaceChildren(...rows);
    get('my-cartridges').hidden = rows.length === 0;
    warn('library', '');
    syncUI();
  } catch {
    warn('library', 'The remembered game list is unavailable.');
  }
}

function clearTransient() {
  pads.clear();
  sound.clear();
  resetPacing();
}

async function operate(operation, { message, preserveInput = false } = {}) {
  if (busy || rewind.active || !core) return;
  const focused = document.activeElement;
  const previousConflict = pendingGame?.conflict;
  busy = true;
  get('library-status').textContent = '';
  if (preserveInput) resetPacing();
  else clearTransient();
  syncUI();
  try {
    await operation();
  } catch (error) {
    const detail = storageErrorMessage(error);
    if (message) message.textContent = detail;
    else if (gamePicker.matches(':popover-open')) get('library-status').textContent = detail;
    else notice(detail);
  } finally {
    busy = false;
    syncUI();
    const menu = get('player-menu');
    if (menu.open) {
      // Disabling the action can drop focus. A successful retry also hides it.
      if (!saveControls.dialogOpen() && !menu.contains(document.activeElement)) {
        if (menu.contains(focused)) focused.focus({ preventScroll: true });
        if (!menu.contains(document.activeElement)) get('close-menu').focus({ preventScroll: true });
      }
    } else if (gamePicker.matches(':popover-open')) {
      if (biosRequest || !gamePicker.contains(document.activeElement)) {
        (biosRequest ? biosButton : get('open-file')).focus({ preventScroll: true });
      }
    } else if (pendingGame?.conflict && pendingGame.conflict !== previousConflict) {
      // Enter must not discard other copies before the user chooses a version.
      const warning = get('warnings');
      warning.focus({ preventScroll: true });
      warning.scrollIntoView({ block: 'start' });
    } else if (active && running && !document.hidden && !help.open && !saveControls.dialogOpen()) {
      canvas.focus({ preventScroll: true });
    }
  }
}

function showSaveChoices(record, rememberImport, conflict) {
  const options = get('save-versions');
  options.replaceChildren();
  get('save-choices').hidden = !conflict;
  if (!conflict) return;
  const addChoice = (label, raw) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.onclick = () => {
      unlockAudio();
      operate(() => insert(record, { rememberImport, selection: { conflict, raw } }));
    };
    options.append(button);
  };
  conflict.versions.forEach(({ raw, savedAt }, index) => {
    const date = savedAt ? ` (${new Date(savedAt).toLocaleString()})` : '';
    addChoice(`Use recovery copy ${index + 1}${date}`, raw);
  });
  addChoice(conflict.base === null ? 'Start without a save' : 'Use the stored save', conflict.base);
}

function showDiskState() {
  if (!active?.diskSave) return;
  const side = core.requestedDiskSide();
  const requested = side < 0 ? null : side;
  const inserted = core.diskSide();
  const action = requested === null ? 'Insert' : 'Eject';
  const status = requested === null ? 'Drive empty' : inserted === requested ? 'Inserted' : 'Changing side…';
  if (diskToggle.textContent !== action) diskToggle.textContent = action;
  if (get('disk-status').textContent !== status) get('disk-status').textContent = status;
}

function selectDisk(side) {
  if (busy || rewind.active || !active?.diskSave || !core.selectDisk(side ?? -1)) return;
  showDiskState();
  if (enabled()) canvas.focus({ preventScroll: true });
  flushDisk(true);
  startTimeline();
}

diskSide.onchange = () => {
  if (active?.diskSave && core.requestedDiskSide() >= 0) selectDisk(Number(diskSide.value));
};
diskToggle.onclick = () => selectDisk(core.requestedDiskSide() < 0 ? Number(diskSide.value) : null);

function syncBios() {
  get('bios-required').hidden = get('cancel-bios').hidden = !biosRequest;
  get('forget-bios').hidden = !biosRemembered || Boolean(biosRequest);
  biosButton.textContent = biosRequest || !biosRemembered ? 'Choose FDS BIOS…' : 'Replace FDS BIOS…';
}

function clearBiosRequest() {
  if (biosRequest) core.discard();
  biosRequest = undefined;
  syncBios();
}

function revealPlayer() {
  if (presentation.hasAttribute('data-mobile')) presentation.scrollIntoView({ block: 'start' });
}

async function insert(record, { rememberImport = false, selection, suppliedBios, session } = {}) {
  clearBiosRequest();
  const { name } = record;
  const bytes = new Uint8Array(record.bytes);
  const sides = core.inspect(bytes);
  // Both local imports and games opened from the library come through here.
  void requestPersistentStorage();
  const diskBytes = sides ? bytes.subarray(bytes.length - sides * diskSideBytes) : bytes;
  const hash = await identify(diskBytes);
  const id = sides ? `fds-${hash}` : hash;
  if (!rememberImport && record.id !== id) {
    core.discard();
    throw new Error('The remembered game no longer matches its identity.');
  }
  if (rememberImport) record = { ...record, id };
  let bios;
  if (sides) {
    let reason = '';
    try {
      bios = suppliedBios ?? await readBios();
      if (bios && (!(bios instanceof Uint8Array) || bios.byteLength !== biosSize)) {
        reason = 'The remembered FDS BIOS is invalid. Choose another file.';
        bios = undefined;
      }
    } catch {
      reason = 'Could not read the remembered FDS BIOS. Choose a local file.';
    }
    if (!bios) {
      biosRequest = { record, rememberImport, session };
      syncBios();
      if (!gamePicker.matches(':popover-open')) gamePicker.showPopover();
      biosButton.focus({ preventScroll: true });
      get('library-status').textContent = reason;
      return;
    }
  }
  const size = core.prepare(bios);
  await flushSave();
  const previousDisk = active?.diskSave;
  if (previousDisk && !await previousDisk.finish(core)) {
    core.discard();
    warn('save', '');
    throw new Error('Save the current disk changes before opening another game.');
  }
  let save;
  let diskSave;
  let profile;
  try {
    if (size) {
      // Take the FDS game-wide lock before reading the selected profile.
      if (sides) diskSave = previousDisk?.id === id ? previousDisk : await DiskSave.open(id);
      const catalog = readProfiles(id);
      profile = catalog.profiles.find(item => item.id === catalog.selected);
      const key = nativeKey(id, profile.id);
      if (sides) await diskSave.load(key, core);
      else save = await saves.open(key, name, size, core, selection);
    }
  } catch (error) {
    core.discard();
    if (diskSave && diskSave !== previousDisk) await diskSave.close();
    pendingGame = { record, rememberImport, session };
    showSaveChoices();
    gamePicker.hidePopover();
    const kind = sides ? 'disk progress' : 'battery save';
    warn('restore', `Could not restore the ${kind} for ${name}. Existing data is protected. ${storageErrorMessage(error)}`);
    if (presentation.hasAttribute('data-mobile')) notice(`Could not restore ${kind}. Open More to retry.`, 3000);
    return;
  }
  if (save?.conflict) {
    core.discard();
    pendingGame = { record, rememberImport, conflict: save.conflict };
    gamePicker.hidePopover();
    showSaveChoices(record, rememberImport, save.conflict);
    const reason = selection ? `The available save versions for ${name} changed.` : `Multiple recovery copies exist for ${name}.`;
    warn('restore', `${reason} Choose the version to keep. This removes the other copies.`);
    return;
  }
  if (previousDisk && previousDisk !== diskSave) await previousDisk.close();
  core.activate();
  rewind = new RewindHistory();
  if (diskSave) diskSave.track(nativeKey(id, profile.id), core.saveRevision());
  if (save) save.revision = core.saveRevision();
  pendingGame = undefined;
  showSaveChoices();
  active = { id, name, size, sides, bios, record, profile, save, diskSave };
  core.draw(context, image);
  get('disk-controls').hidden = !sides;
  diskSide.replaceChildren(...Array.from({ length: sides }, (_, side) =>
    new Option(`Disk ${Math.floor(side / 2) + 1} — ${side % 2 ? 'B' : 'A'}`, String(side))));
  showDiskState();
  running = true;
  budget = 1;
  get('empty').hidden = true;
  get('inserted').textContent = name;
  get('inserted').title = name;
  gameButton.textContent = 'Change game';
  gamePicker.hidePopover();
  revealPlayer();
  notice('');
  warn('restore', '');
  if (rememberImport) {
    try {
      await remember(record);
      await refreshLibrary();
    } catch {
      warn('library', `This game could not be remembered. It can still be played. ${storageAdvice}`);
      return;
    }
  }
  active.remembered = true;
  if (session) await resumeSession(session);
  else startTimeline();
}

async function flushRequired() {
  await flushSave();
  if (active.diskSave?.dirty(core) || active.save?.pending) {
    throw new Error('Save the current progress before continuing. Use Retry save storage and try again.');
  }
}

function nativeBytes(candidate = false) {
  return active.diskSave ? core.diskSave(candidate) : core.saveBytes(candidate);
}

function writeNative(profile, bytes) {
  const key = nativeKey(active.id, profile.id);
  return active.diskSave ? active.diskSave.write(key, bytes) : saves.writeProfile(key, bytes);
}

function removeNative(profile) {
  const key = nativeKey(active.id, profile.id);
  return active.diskSave ? active.diskSave.remove(key) : saves.removeProfile(key);
}

async function persistNewProfile(catalog, profile, bytes, select = false) {
  await writeNative(profile, bytes);
  try {
    const save = select && !active.diskSave
      ? await saves.open(nativeKey(active.id, profile.id), active.name, active.size, core)
      : undefined;
    if (select) catalog.selected = profile.id;
    writeProfiles(active.id, catalog);
    return save;
  } catch (error) {
    // The new key is still private to this operation.
    await removeNative(profile).catch(() => {});
    throw error;
  }
}

async function prepareProfile(profile, bytes) {
  core.inspect(new Uint8Array(active.record.bytes));
  core.prepare(active.bios);
  if (profile) {
    const key = nativeKey(active.id, profile.id);
    if (active.diskSave) await active.diskSave.load(key, core);
    else {
      const session = await saves.open(key, active.name, active.size, core);
      if (session.conflict) {
        throw new Error('This profile has multiple recovery copies. Close other emulator tabs and try again.');
      }
      return session;
    }
  } else if (bytes) {
    if (active.diskSave) core.restoreDisk(bytes, true);
    else if (!core.restore(bytes, true)) throw new Error(`Choose a raw ${active.size}-byte SRAM file from this ROM.`);
  }
}

function activatePrepared() {
  core.activate();
  if (active.diskSave) {
    active.diskSave.track(nativeKey(active.id, active.profile.id), core.saveRevision());
    const requested = core.requestedDiskSide();
    diskSide.value = String(Math.max(0, requested));
    showDiskState();
  }
  if (active.save) active.save.revision = core.saveRevision();
  if (!rewind.active) {
    rewind = new RewindHistory();
    clearTransient();
  }
  core.draw(context, image);
  warn('save', '');
}

async function changeProfile({ id, duplicate } = {}) {
  if (id === active.profile.id) return;
  try {
    await flushRequired();
    const catalog = readProfiles(active.id);
    let profile = catalog.profiles.find(item => item.id === id);
    if (id && !profile) throw new Error('This profile is unavailable.');
    let save = await prepareProfile(profile, duplicate ? nativeBytes() : undefined);
    if (profile) {
      catalog.selected = profile.id;
      writeProfiles(active.id, catalog);
    } else {
      profile = addProfile(catalog);
      save = await persistNewProfile(catalog, profile, nativeBytes(true), true);
    }
    Object.assign(active, { profile, save });
    activatePrepared();
    startTimeline();
    notice(`Restarted with ${profile.name}.`);
  } finally {
    core.discard();
  }
}

async function importProfile(bytes) {
  try {
    await prepareProfile(undefined, bytes);
    const catalog = readProfiles(active.id);
    const profile = addProfile(catalog);
    await persistNewProfile(catalog, profile, nativeBytes(true));
    return profile;
  } finally {
    core.discard();
  }
}

async function removeProfile(profile, confirmRemoval) {
  const catalog = readProfiles(active.id);
  if (await hasStates({ game: active.id, profile: profile.id })) {
    throw new Error(`Remove the saved states for ${profile.name} before removing this profile.`);
  }
  if (!await confirmRemoval(`Remove ${profile.name} and its game save data?`)) return;
  const updated = { ...catalog, profiles: catalog.profiles.filter(item => item.id !== profile.id) };
  try {
    let replacement;
    let newProfile;
    let save;
    if (profile.id === active.profile.id) {
      await flushRequired();
      replacement = updated.profiles[0];
      save = await prepareProfile(replacement);
      if (replacement) {
        updated.selected = replacement.id;
      } else {
        replacement = newProfile = addProfile(updated);
      }
    }
    if (newProfile) save = await persistNewProfile(updated, newProfile, nativeBytes(true), true);
    else writeProfiles(active.id, updated);
    try {
      await removeNative(profile);
    } catch (error) {
      // Keep the original record reachable if native storage rejects the deletion.
      writeProfiles(active.id, catalog);
      if (newProfile) await removeNative(newProfile).catch(() => {});
      throw error;
    }
    if (replacement) {
      Object.assign(active, { profile: replacement, save });
      activatePrepared();
      startTimeline();
    }
    return true;
  } finally {
    core.discard();
  }
}

function sameBytes(first, second) {
  return first.length === second.length && first.every((value, i) => value === second[i]);
}

async function restoreNativeProgress() {
  const restored = nativeBytes(true);
  if (sameBytes(restored, nativeBytes())) {
    // Persist matching live bytes before activation resets the save revision.
    await flushRequired();
  } else if (active.diskSave) {
    // Let a queued autosave finish before replacing the stored disk changes.
    await active.diskSave.writing?.promise;
    await writeNative(active.profile, restored);
  } else {
    await saves.replace(active.save, restored);
  }
}

function previewRewind(now) {
  const preview = rewind.step(now);
  if (!preview) return;
  try {
    core.prepareSnapshot(preview.bytes);
    core.draw(context, image, true);
  } catch (error) {
    core.discard();
    sound.clear();
    rewind.finish(false);
    core.draw(context, image);
    updateSpeed();
    syncUI();
    notice(`Could not rewind. ${error.message}`);
    return;
  }
  sound.queue(preview.samples, rewindSpeed);
}

function holdRewind(held) {
  if (!held) {
    if (rewind.active && !restoringState) finishRewind();
    return;
  }
  if (gamePicker.matches(':popover-open') || help.open || saveControls.dialogOpen() || get('player-menu').open) return;
  sound.clear();
  resetPacing();
  previewRewind(performance.now());
  updateSpeed();
  syncUI();
}

async function finishRewind() {
  // Keep the live machine and its future intact until the native write succeeds.
  sound.clear();
  restoringState = true;
  syncUI();
  try {
    if (active.profile) await restoreNativeProgress();
    activatePrepared();
    rewind.finish(true);
    startTimeline();
    notice('');
  } catch (error) {
    rewind.finish(false);
    core.draw(context, image);
    notice(`Could not rewind. ${storageErrorMessage(error)}`);
  } finally {
    core.discard();
    restoringState = false;
    resetPacing();
    updateSpeed();
    syncUI();
  }
}

async function restoreState(entry) {
  // Defer lifecycle saves while the load checks and stores native progress.
  restoringState = true;
  try {
    core.prepareSnapshot(await readState(entry));
    if (active.profile) await restoreNativeProgress();
    activatePrepared();
    startTimeline();
    notice('State loaded.', 3000);
  } finally {
    core.discard();
    restoringState = false;
  }
}

function openPicker() {
  unlockAudio();
  gamePicker.hidePopover();
  picker.value = '';
  picker.click();
}

get('open-file').onclick = openPicker;
gamePicker.addEventListener('beforetoggle', event => {
  if (event.newState === 'open') {
    pads.clear();
    get('library-status').textContent = warnings.get('library') || '';
    readBios().then(bios => {
      biosRemembered = bios != null;
      syncBios();
    }).catch(() => {});
  } else {
    clearBiosRequest();
  }
});
picker.addEventListener('cancel', () => {
  notice('File selection cancelled.');
  if (active) canvas.focus({ preventScroll: true });
});
picker.addEventListener('change', () => {
  const [file] = picker.files;
  picker.value = '';
  if (!file) return;
  operate(async () => {
    // Return from Change game to the mobile status overlay before validation.
    revealPlayer();
    if (file.size > maxGameBytes) throw new Error('Game file exceeds the maximum supported image size.');
    const bytes = await file.arrayBuffer();
    await insert({ name: file.name, bytes }, { rememberImport: true });
  });
});

biosButton.onclick = () => {
  unlockAudio();
  biosInput.value = '';
  biosInput.click();
};
get('cancel-bios').onclick = () => {
  clearBiosRequest();
  gamePicker.hidePopover();
  notice('Disk load cancelled.');
  if (active) canvas.focus({ preventScroll: true });
};
get('forget-bios').onclick = () => operate(async () => {
  await forgetBios();
  biosRemembered = false;
  syncBios();
  get('library-status').textContent = 'The remembered FDS BIOS was removed.';
});
biosInput.addEventListener('cancel', () => {
  get('library-status').textContent = 'BIOS selection cancelled.';
  biosButton.focus({ preventScroll: true });
});
biosInput.addEventListener('change', () => {
  const [file] = biosInput.files;
  biosInput.value = '';
  if (!file) return;
  operate(async () => {
    if (file.size !== biosSize) throw new Error('The FDS BIOS must be exactly 8192 bytes (8 KiB).');
    const bytes = new Uint8Array(await file.arrayBuffer());
    const request = biosRequest;
    void requestPersistentStorage();
    try {
      await writeBios(bytes);
      biosRemembered = true;
      syncBios();
      warn('bios', '');
      if (!request) get('library-status').textContent = 'The FDS BIOS was saved locally.';
    } catch {
      const message = `Could not remember the FDS BIOS in this browser. ${storageAdvice}`;
      if (request) warn('bios', message);
      else get('library-status').textContent = message;
    }
    if (request && request === biosRequest) await insert(request.record, { ...request, suppliedBios: bytes });
  });
});

play.onclick = () => {
  if (!active || busy) return;
  running = !running;
  clearTransient();
  if (running) {
    unlockAudio();
    canvas.focus({ preventScroll: true });
  } else {
    flushSave();
  }
  checkpoint();
  syncUI();
};
function restart() {
  clearTransient();
  rewind = new RewindHistory();
  core.reset();
  if (core.runFrame(0, 0)) core.draw(context, image);
  else {
    running = false;
    notice('The game stopped on a CPU jam.');
  }
  if (running) canvas.focus({ preventScroll: true });
  startTimeline();
  syncUI();
}
get('reset').onclick = () => {
  if (!active || busy) return;
  operate(async () => {
    if (active.profile) await flushRequired();
    restart();
  });
};
async function retryActiveSave() {
  const retryResume = Boolean(mobileResumeWarning());
  if (active?.diskSave) await active.diskSave.finish(core);
  else await flushSave();
  if (await saves.retry(active?.save, core)) {
    restart();
    if (running) notice('Battery save restored. Game restarted.');
  } else if (retryResume) {
    // A restart already starts a new timeline and checkpoints it.
    await checkpoint();
  }
  warn('save', '');
}
get('fullscreen-retry-save').onclick = () => operate(retryActiveSave);
get('retry-save').onclick = get('retry-restore').onclick = () => {
  if (!pendingGame) return operate(retryActiveSave);
  get('player-menu').close();
  unlockAudio();
  return operate(() => insert(pendingGame.record, pendingGame));
};
help.addEventListener('toggle', () => {
  if (help.open) pads.clear();
});
help.addEventListener('keydown', event => {
  if (event.key === 'Escape' && help.open) {
    event.preventDefault();
    help.open = false;
    help.querySelector('summary').focus();
  }
});
help.addEventListener('focusout', event => {
  if (!help.contains(event.relatedTarget)) help.open = false;
});
document.addEventListener('pointerdown', event => {
  if (help.open && !help.contains(event.target)) help.open = false;
});
get('mute').onclick = () => {
  prefs.muted = !prefs.muted;
  storePreferences();
  if (!prefs.muted) unlockAudio();
};
get('volume').oninput = event => {
  const volume = Number(event.target.value);
  prefs.muted = volume === 0;
  if (volume) prefs.volume = volume;
  storePreferences();
  if (volume) unlockAudio();
};
get('scale').onchange = event => { prefs.scale = event.target.value; storePreferences(); };
get('display').onchange = event => { prefs.display = event.target.value; storePreferences(); };
keepAwake.onchange = () => { prefs.keepAwake = keepAwake.checked; storePreferences(); };
directionSelect.onchange = () => {
  if (directions.has(directionSelect.value)) {
    prefs.directionalInput = directionSelect.value;
    storePreferences();
  }
};
slideInput.onchange = adjacentCombinations.onchange = () => {
  prefs.slideInput = slideInput.checked;
  prefs.adjacentCombinations = adjacentCombinations.checked;
  storePreferences();
};
speedSelect.onchange = () => {
  const speed = Number(speedSelect.value);
  if (speedOptions.has(speed)) {
    prefs.speed = speed;
    storePreferences();
  }
};

setupFullscreen({ presentation, canvas, pads, notice, saveControls, syncWarnings, loaded: () => Boolean(active) });
document.addEventListener('visibilitychange', () => {
  clearTransient();
  if (!restoringState && (document.hidden || !busy)) flushSave();
  if (document.hidden && !restoringState) checkpoint();
  if (document.hidden) sound.suspend().catch(soundError);
  else if (running) sound.resume().catch(soundError);
  syncUI();
});
window.addEventListener('beforeunload', event => {
  const disk = active?.diskSave;
  if (disk?.dirty(core)) {
    event.preventDefault();
    event.returnValue = true;
  }
});
window.addEventListener('pagehide', () => {
  pageHidden = true;
  syncWakeLock(true);
  clearTransient();
  if (!restoringState) {
    flushSave();
    checkpoint();
  }
});
window.addEventListener('pageshow', () => {
  pageHidden = false;
  syncWakeLock();
});

function animate(now) {
  const input = enabled() || !rewindButton.disabled ? pads.sample() : undefined;
  if (rewind.active) {
    if (!restoringState) previewRewind(now);
  } else if (enabled()) {
    let rate = playbackSpeed;
    if (previous !== undefined) {
      const maxFrames = playbackSpeed > 1 ? maxFastFrames : 5;
      const elapsed = now - previous;
      const due = elapsed / frameMs * playbackSpeed;
      // Cap new work without losing the previous fractional frame at 8×.
      budget += Math.min(maxFrames, due);
      // If fast-forward hits the frame cap, play what actually ran over
      // the callback interval. Allow for normal animation clock jitter.
      if (playbackSpeed > 1 && due > maxFrames + .1) {
        rate = maxFrames * frameMs / Math.min(elapsed, 100);
      }
    }
    previous = now;
    const hadHistory = rewind.available;
    let sampleCount = 0;
    let drew = false;
    while (budget >= 1) {
      budget--;
      if (!core.runFrame(...input)) {
        running = false;
        clearTransient();
        flushSave();
        checkpoint();
        notice('The game stopped on a CPU jam.');
        syncUI();
        break;
      }
      const samples = core.audio();
      audioBatch.set(samples, sampleCount);
      sampleCount += samples.length;
      rewind.captureFrame(core, samples);
      drew = true;
    }
    if (drew && running) {
      sound.queue(audioBatch.subarray(0, sampleCount), rate);
      core.draw(context, image);
    }
    if (rewind.available !== hadHistory) syncUI();
    showDiskState();
    flushDisk();
    if (now - lastSave >= 500 && !active.diskSave?.writing) {
      flushSave();
      lastSave = now;
    }
    if (now - lastCheckpoint >= checkpointMs && !writingCheckpoint) checkpoint();
  }
  requestAnimationFrame(animate);
}

try {
  core = await loadCore();
  notice('');
  await operate(async () => {
    await refreshLibrary();
    let session;
    try {
      session = readSession();
    } catch {
      notice('Could not read the previous session. Open a game to play.');
      return;
    }
    if (!session) return;
    const record = await remembered(session.game);
    if (!record || record.id !== session.game) throw new Error('The last game is missing. Open a game to play.');
    await insert(record, { session });
  });
  requestAnimationFrame(animate);
} catch (error) {
  notice(`Could not start the emulator. ${error.message}`);
}

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register(new URL('./service-worker.js', import.meta.url))
    .catch(error => console.warn('Could not enable offline play.', error));
}
