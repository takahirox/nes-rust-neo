# Issue #31 directional input validation

## Digital input

The fixed joystick uses the center of the 132 × 132 CSS pixel D-pad area.
The floating joystick uses the exact point of contact, including near an
edge. The base and knob stay clipped to that area. Knob travel stops at
40 CSS pixels or the edge. A captured finger can move farther without
changing the origin or pressing a neighboring control.

Movement engages at a radius of 14 CSS pixels and releases below 10.
This leaves 4 pixels of tolerance when the thumb settles near neutral.
The nearest of eight directions wins, with a 5° allowance beyond the
usual 22.5° half-sector for a direction already held. A reversal takes
effect on the next pointer move. Up, Down, Left and Right use NES bits
16, 32, 64 and 128. Each diagonal combines one vertical and one
horizontal bit. Distance has no effect on speed.

## Local checks

I tested the production build at the Pages subpath on localhost using
Playwright 1.62 and Chromium 151.0.7922.34 on macOS. Touch input,
rotation and safe insets were simulated. I did not use a physical phone,
tablet or gamepad.

- [Directional input tests](../web/test/directional-input.spec.js) exercise
  the thresholds, all eight sectors, jitter, reversals and release. They
  read the diagnostic cartridge's controller byte in emulated RAM while
  holding A and fast-forward, moving beyond the pad, canceling A and
  losing joystick capture. Chromium ends a touch sequence as a group,
  so the test dispatches the individual A cancellation to its target.
  The tests also cover a second contact on the stick, lifting over Start,
  switching while held, blur, visibility, menu entry, rotation, fullscreen,
  pause, rewind, page hide and fresh contact after release.
- The selector worked with an empty player, after reload and after
  reopening offline. Invalid or blocked preferences defaulted to D-pad.
  A failed write left the chosen joystick active. Hiding and showing
  touch pads in fullscreen restored the selected style. At 360×640,
  the diagnostic game registered Right from a simulated gamepad with
  touch pads hidden and Up from the keyboard after restoring each
  joystick. Both returned to neutral on release.
- [Layout tests](../web/test/player-layout.spec.js) compare both joysticks
  against the D-pad during FDS play. The canvas, pad footprint, Select,
  Start, A/B and neighboring controls kept the same bounds and hit targets
  in normal and fullscreen modes. The selector remained reachable in
  More with a target height of at least 44 CSS pixels.

| Viewports in CSS pixels | Simulated safe insets |
| --- | --- |
| 390×844, 375×812, 360×640 | None |
| 844×390, 812×375, 640×360, 844×300, 480×240 | None |
| 390×844 | 47 top, 34 bottom |
| 844×390, 812×375 | 44 left or right respectively, 21 bottom |
| 480×240 | 30 top and bottom |

I also drove the generated FDS Relay game at 844×390 with fast-forward
held. Fixed joystick moved the player from 48 to 59 in normal mode and
floating joystick moved it back to 48 in fullscreen. Pausing retained
the pad bounds and ignored new gestures in both cases.

For a standalone check I installed the local app in a temporary Chromium
profile, verified the standalone display mode, selected Floating joystick
at 390×844 and closed the app. I relaunched it offline at 844×390. The
choice persisted. With 44 left and 21 bottom insets, the canvas measured
393.59 × 368.99 CSS pixels. Once the diagnostic game was running, a right
drag engaged and released Right. I uninstalled the test app afterward.

| Command | Result |
| --- | --- |
| `cargo fmt --all -- --check` | Passed |
| `cargo clippy --workspace --all-targets --locked -- -D warnings` | Passed |
| `cargo test --workspace --locked` | Passed |
| `node tests/roms/check.mjs` and `node tests/fds/check.mjs` | Passed, including the fixture-dependent snapshot test |
| `npm --prefix web ci --no-audit --no-fund` and `npm --prefix web run build` | Passed with rustup stable first on PATH for the build |
| `node tests/check-static.mjs` | Passed for Wasm, asset list and service worker integrity |
| `NES_WEB_PORT=24531 npm --prefix web test -- --reporter=dot` | 100 Chromium tests passed, including seven new tests |

## After publication

Once the merged build is live, open the [published player](https://takahirox.github.io/nes-rust-neo/)
online and allow the new service worker to activate. Repeat the three
input styles on a touchscreen with NES and FDS games. Check diagonals,
neutral, thumb reach at both safe edges, simultaneous A and speed holds,
and release over Select. Rotate and enter or leave fullscreen while
holding a direction. Expect neutral input until the next contact. Change
the style in More, close the installed app and reopen offline. Confirm
that the selected style and game progress return. Record the deployed
revision, browser, device and results on the merged pull request or
closed issue per the [development workflow](development-flow.md).
