# Issue #27 validation

## Rendered picture

I loaded the repository's Orbit Salvage cartridge in the production WebAssembly
player, started a round in portrait, entered fullscreen and rotated the
emulated screen. I compared the frontend at `00a34ec` with this change using
the same core, default CRT display, viewport and insets. Each cell gives
`canvas.getBoundingClientRect()` width × height in CSS pixels and the area
in square CSS pixels. Dimensions are rounded to two decimals and areas to
the nearest integer from the unrounded dimensions.

| Landscape viewport | Normal portrait | Old fullscreen | New fullscreen | Chromium screenshots |
| --- | --- | --- | --- | --- |
| 844×390 | 354×331.88 · 117,484 | 322.13×301.98 · 97,277 | 416×390 · 162,240 | [Before](player-ui/orbit-844-before.png) · [After](player-ui/orbit-844-after.png) |
| 812×375 | 339×317.81 · 107,738 | 306.13×286.98 · 87,853 | 400×375 · 150,000 | [Before](player-ui/orbit-812-before.png) · [After](player-ui/orbit-812-after.png) |
| 640×360 | 165.33×154.98 · 25,623 | 290.13×271.98 · 78,909 | 376×352.50 · 132,540 | [Before](player-ui/orbit-640-before.png) · [After](player-ui/orbit-640-after.png) |
| 568×320 | 102.39×95.98 · 9,828 | 247.45×231.98 · 57,405 | 304×285 · 86,640 | [Before](player-ui/orbit-568-before.png) · [After](player-ui/orbit-568-after.png) |
| 844×390, 44 on either side and 21 below | 354×331.88 · 117,484 | 304×285 · 86,640 | 393.59×368.98 · 145,230 | [Left notch](player-ui/orbit-inset-left.png) · [Right notch](player-ui/orbit-inset-right.png) |
| 640×360, 32 left and 16 below | 165.33×154.98 · 25,623 | 277.33×259.98 · 72,101 | 344×322.50 · 110,940 | |

I applied insets after rotation using Chromium's safe-area override. The
centered picture fills the smaller of the safe height at 256:240 and the
safe width minus two 132-pixel gutters. The three 44-pixel D-pad columns
set this minimum. At 640×360, using all 360 pixels of height would leave
only 128 pixels per side. Hiding the pads reduces the minimum to 44 pixels
per side for the remaining controls. Management rows, drive status and
notifications have no part in the picture size calculation.

## Interaction and regression coverage

- [Player layout tests](../web/test/player-layout.spec.js) measure the production
  canvas, center, aspect ratio, hit targets, pairwise intersections, scroll
  position and center hit-testing. They exercise empty, paused and running
  games, both landscape directions, rotation back to portrait, exit,
  direct and menu controls, profile and state selection, focus return,
  mute, volume, multiplier, Pixel display and save feedback. A separate
  local sweep checked 168 viewport and pad combinations with usable heights
  from 200 to 430 CSS pixels. Explicitly opened dialogs can scroll.
  I also resized from 480×240 to 844×390 and back while the state picker
  was open. Closing it returned focus inside the open menu or to More
  when the menu was closed. Leaving fullscreen with a nested profile
  dialog open restored focus to Save data on dismissal.
- The FDS relay test holds Right and 2× speed with two Chromium touch
  points, checks movement in guest RAM and samples the Web Audio playback
  rate. CDP ends a touch sequence as a group, so the first release in each
  order uses a simulated pointer-up on the actual capture target. Tests
  also cover cancel, blur, rewind release, action buttons and simulated
  standard gamepad input while the pads are hidden.
- [FDS tests](../web/test/fds.spec.js) exercise eject, insertion, side
  selection and status, persistent write failure indication, retry and
  cached offline play. An additional offline touch check resumed the disk
  game from the service worker at 568×320 with top/right/bottom/left insets
  of 10/7/16/23. The picture measured 274×256.88. Changing side and loading
  the manual state restored the original side.
- The [browser](../web/test/browser.spec.js), [gameplay](../web/test/gameplay.spec.js)
  and [save](../web/test/saves.spec.js) suites cover CRT and Pixel output,
  audio, keyboard and controller holds, state history, profile separation,
  checkpoint resume and recovery.

## Local checks

macOS, Rust stable 1.100.1 with the wasm32 target, Node 26.12.1,
Playwright 1.62 and Chromium 151.0.7922.34. The browser checks used touch
and screen emulation. Physical devices, OS-level orientation transitions,
native pickers and installed standalone apps remain unverified.

| Check | Result |
| --- | --- |
| `cargo fmt --all -- --check` and `cargo clippy --workspace --all-targets --locked -- -D warnings` | Passed |
| `cargo test --workspace --locked` | 30 passed, one fixture test run separately |
| `node tests/roms/check.mjs` and `node tests/fds/check.mjs` | Passed, including the fixture-dependent snapshot test |
| `npm --prefix web ci` and `npm --prefix web run build` | Passed, including the release Wasm build |
| `node tests/check-static.mjs` | Passed, including the new module's app-shell integrity check |
| `NES_WEB_PORT=4198 npm --prefix web test` | 71 Chromium tests passed |

## After publication

Check the Pages deployment for the merged revision. Open the
[published player](https://takahirox.github.io/nes-rust-neo/) online,
allow the updated service worker to activate and reopen it offline in the
installed app. Repeat portrait-to-landscape fullscreen play in both
directions with a cartridge and an FDS game. Check safe edges, side
controls, simultaneous direction and speed with audible release to 1×,
disk changes and state restoration. Record the deployment, browser,
device and results in the merged pull request or closed issue.
