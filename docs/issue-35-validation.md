# Issue #35 mobile face buttons

## Input rules

A primary-button press inside the A/B group captures that pointer, including
starts in empty space. With sliding enabled, the group tests the current
client coordinates on each move. Outside the group is neutral. Inside, the
middle column selects A+B only inside the marked strip and only when
combinations are enabled. The rest of the column is neutral. The strip
includes its top and left edges and excludes the bottom and right edges.
Each circle engages at its radius and stays held up to 2 CSS pixels beyond
it, clipped to its side of the group. Re-entry engages immediately. With
sliding off, the starting mask is fixed until release or cancellation.

One pointer contributes 0, A (1), B (2) or A+B (3). The player ORs these
masks with the other contacts, keyboard and first gamepad before applying
the existing opposite-direction rule. Lifting one contact removes only its
contribution. The player samples once per animation callback for the frames
it runs. A complete exit and re-entry between samples can be missed.
Holding still produces no automatic repeats.

## Local verification

The [input tests](../web/test/directional-input.spec.js) use Chromium touch
events and the diagnostic cartridge. That cartridge reads the serial bits
in reverse order, so A, B and A+B appear in RAM as 0x80, 0x40 and 0xc0.
The repeat test checks the entire sequence of observed changes, including
a neutral start, three presses of A, crossing A+B to B and leaving the
group over Start. The pixel jitter test uses mouse capture to avoid touch
movement thresholds.

I compared the production page before and after the change in Chromium.
Canvas, Select and Start rectangles were identical in each row. B moved
10 CSS pixels left and A moved 10 right. The gap grew from 8 to 28 pixels
to fit the 28 × 40 A+B strip. Turning it off keeps the same geometry.

| Viewport | Canvas size in CSS pixels (rounded) | Button diameter | B below A | Gap to Start from B |
| --- | --- | --- | --- | --- |
| 390 × 844 | 390 × 365.63 | 52 | 12 | 26 |
| 320 × 568 | 281.59 × 263.98 | 52 | 12 | 26 |
| 640 × 360 | 376 × 352.5 | 52 | 12 | 26 |
| 480 × 240 with 30 top and bottom insets | 192 × 180 | 44 | 0 | 2 |

The [layout suite](../web/test/player-layout.spec.js) checks safe bounds,
hit targets, button order, system gaps and picture size during rotation
and fullscreen play. I also installed the local app in a temporary Chromium
profile and verified standalone display mode. Both toggles stayed off after
closing the app and relaunching offline in landscape. Re-enabling them in
More and touching the strip activated both buttons in the diagnostic game.

## Check results

- Rust formatting, workspace Clippy with warnings denied, locked workspace
  tests, release Wasm build, `npm --prefix web ci`, the production build
  and `node tests/check-static.mjs` passed.
- The NES and FDS fixture scripts timed out on this host. Both passed
  with only the local process timeouts extended from 120 to 600 seconds
  for NES and from 30 to 300 seconds for FDS. This included both 18,060-frame
  replays and the FDS snapshot continuation test. CI limits are unchanged.
- The first `npm --prefix web test` run passed 112 of 116 tests. Three
  timed out and one assumed the D-pad was visible by default. That test
  now selects D-pad and checks the A+B target too. On the rebuilt app,
  32 focused tests passed with a 120-second runner timeout, including all
  four reruns and nine new cases. All 125 cases passed across these runs.

These checks used simulated input on macOS. Physical phone ergonomics and
mobile browser behavior still need a device check. After publication,
reopen the deployed app online to refresh its cache, check saved choices,
then try repeated slides and simultaneous A+B in normal and fullscreen
NES and FDS play. Reopen offline and check that the choices persist.
