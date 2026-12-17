# Issue #29 mobile player validation

## Picture and controller layout

I compared the production WebAssembly player at `f0e1fdd` and the updated
player with the repository's generated Orbit Salvage game running in CRT
mode. The table shows the canvas width × height from
`getBoundingClientRect()` in CSS pixels, rounded to two decimals. The
emulated viewport and safe insets stayed fixed during each fullscreen
toggle. Real browser chrome can change the available height.

| Viewport | Normal before | Fullscreen before | Normal and fullscreen after | Screenshots |
| --- | --- | --- | --- | --- |
| 390×844 | 354×331.88 | 374×350.63 | 390×365.63 | Normal [before](player-ui/29-390x844-normal-before.png) / [after](player-ui/29-390x844-normal-after.png) · Fullscreen [before](player-ui/29-390x844-full-before.png) / [after](player-ui/29-390x844-full-after.png) |
| 375×812 | 339×317.81 | 359×336.56 | 375×351.56 | |
| 360×640 | 165.33×154.98 | 320×300 | 358.39×335.98 | |
| 844×390 | 215.45×201.98 | 416×390 | 416×390 | Normal [before](player-ui/29-844x390-normal-before.png) / [after](player-ui/29-844x390-normal-after.png) · Fullscreen [before](player-ui/29-844x390-full-before.png) / [after](player-ui/29-844x390-full-after.png) |
| 812×375 | 199.45×186.98 | 400×375 | 400×375 | |
| 640×360 | 147.19×137.98 | 376×352.50 | 376×352.50 | Normal [before](player-ui/29-640x360-normal-before.png) / [after](player-ui/29-640x360-normal-after.png) |
| 844×300, reduced browser height | 119.45×111.98 | 320×300 | 320×300 | Normal [before](player-ui/29-844x300-normal-before.png) / [after](player-ui/29-844x300-normal-after.png) |
| 480×240 | 102.39×95.98 | 216×202.50 | 216×202.50 | Normal [before](player-ui/29-480x240-normal-before.png) / [after](player-ui/29-480x240-normal-after.png) |
| 844×390, 44 left and 21 bottom | 215.45×201.98 | 393.59×368.98 | 393.59×368.98 | |

Landscape centers the picture in the safe content box. At the default
scale the width is the smaller of the available height × 256/240 and
the available width minus two 132px gutters. Hiding the pads reduces the
minimum gutter to 44px. In portrait, two columns below the picture share
the same controls. Each column reserves space for its own pad, gap and
system button before measuring how many tool rows fit. At 568×320 the
right column can show the volume slider even though the left has only
two rows. At 596×240 mute fits with navigation and the slider is in More.
The two holds stay directly accessible.

At 844×390, 812×375, 640×360 and their portrait counterparts, the
nearest edges of Select and Down are 24px apart. Start and B are 26px
apart. The corresponding gaps at 844×300 are 20px and 22px, and at
480×240 they are 12px and 14px. The very short fallback aligns A/B
horizontally and moves secondary controls into More. With only 180px of
safe height, four 44px rows leave 4px for all spacing, including a 2px
system gap. Below 176px of safe height those four rows cannot fit.
Dialogs can scroll. The page remains scrollable outside fullscreen.

## Checks

- The [layout tests](../web/test/player-layout.spec.js) compare the canvas
  and picture bounds, safe edges, hit testing, 44px minimum dimensions,
  pairwise intersections and distances between actual button rectangles.
  They exercise both notch positions, changes in available height, rotation
  and fullscreen transitions. A separate local sweep found no clipped or
  overlapping targets in 442 viewport and pad-visibility combinations.
- Chromium touch input covered A+B, touches near the bottom edges of B
  and Down, intentional Start and Select, cancellation, and simultaneous
  Right and speed. A separate check tapped 2px below Down, B and A on
  seven phone layouts. None of those 21 taps triggered a system button.
  The FDS relay test also checks guest movement and audio rate, simulating
  the first independent pointer release on its capture target because CDP
  ends a touch sequence as a group.
- The [FDS](../web/test/fds.spec.js), [save](../web/test/saves.spec.js),
  [browser](../web/test/browser.spec.js) and [gameplay](../web/test/gameplay.spec.js)
  suites cover drive status, retry, focus return, state and profile selection,
  checkpoint resume, keyboard and simulated gamepads, rewind, audio and video.
- I served the release build at the Pages subpath on localhost. I used
  Chromium's PWA commands to install it in a temporary profile, set
  standalone mode and launch it. I verified the standalone media query,
  saved a diagnostic game, rotated to 844×390 with 44px left and 21px
  bottom insets and reloaded offline from the service worker. The canvas
  measured 393.59×368.99. Loading the state and hiding the pads worked.
  I then uninstalled the test app.

Local coverage used macOS, rustup stable 1.100.1, Node 26.12.1,
Playwright 1.62 and Chromium 151.0.7922.34 with emulated touch screens
and safe areas. No physical phones or native mobile file pickers were used.

| Local check | Result |
| --- | --- |
| `cargo fmt --all -- --check` and `cargo clippy --workspace --all-targets --locked -- -D warnings` | Passed |
| `cargo test --workspace --locked` | 30 passed, one fixture test run separately |
| `node tests/roms/check.mjs` and `node tests/fds/check.mjs` | Passed, including the fixture-dependent snapshot test |
| `npm --prefix web ci` and `npm --prefix web run build` | Passed with the rustup stable toolchain first on PATH |
| `node tests/check-static.mjs` | Passed, including release Wasm and service worker integrity |
| `NES_WEB_PORT=4403 npm --prefix web test` | All 83 Chromium tests passed |

## After publication

The Pages workflow deploys only after a push to main. Once the merged
revision is live, open the [published player](https://takahirox.github.io/nes-rust-neo/)
online and allow the new worker to activate. Close the old windows,
reopen the installed app offline and repeat cartridge and FDS play in
both orientations. Check the safe edges as browser chrome changes, both
fullscreen directions, Right plus speed, audio release, disk changes,
save selection and resume. Record deployment, device, browser and results
on the merged pull request or closed issue.
