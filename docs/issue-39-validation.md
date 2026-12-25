# Issue #39 mobile gesture starts

## Boundaries

Each landing area uses up to 44 CSS pixels of free space above and on
either side of its pad, plus the existing gap above Select or Start.
The controller column clips the area at its edges. Utility rows retain
their own gaps, including the space between Save and Load. Touch input
uses the topmost element at the contact coordinates to choose the group
once. Only the original group receives the drag.

The D-pad's three-by-three grid ends at its visible bounds. The former
15% extension on drags would have asserted a direction in the new neutral
margin. The fixed stick starts steering on entry into the original pad
rectangle and continues beyond it. For the floating stick only the
artwork is constrained to the pad. The thumb's first position remains
the origin for direction and dead zone calculations.

## Local checks

The [input suite](../web/test/directional-input.spec.js) sends Chromium
touch events and reads the diagnostic cartridge's controller byte. It
covers neutral starts, repeated presses, both face settings, all three
direction modes, concurrent touches, cancellation and crossing unrelated
controls. It also exercises the cached app offline with native fullscreen
unavailable. The [layout suite](../web/test/player-layout.spec.js) checks
rotation, safe insets, fullscreen, hidden pads and tool placement.

In windowed mobile Chromium, the following measurements matched the
[previous picture sizes and Start spacing](issue-35-validation.md).
Sampling hit targets every five CSS pixels across the canvas, utility
buttons, inputs, selectors and system buttons found no landing area
intercepting those points.

| Viewport | Canvas (CSS px) | D-pad to Select | B to Start |
| --- | --- | --- | --- |
| 390 × 844 | 390 × 365.63 | 24 | 26 |
| 320 × 568 | 281.59 × 263.98 | 24 | 26 |
| 640 × 360 | 376 × 352.5 | 24 | 26 |
| 480 × 240 with 30 px top and bottom insets | 192 × 180 | 2 | 2 |

Rust formatting, Clippy with warnings denied, locked workspace tests,
NES and FDS fixture checks, the release Wasm and production web build,
and the static asset check passed locally. An initial browser run exposed
the Save/Load gap losing its original hit target. After preserving whole
utility rows and rebuilding, `npm --prefix web test` passed all 143 tests
with the default timeouts.

## After deployment

Physical phones and installed PWAs remain unverified. Refresh the app
online, try repeated slides from beside A and B while steering in each
direction mode, then rotate and repeat in fullscreen. Confirm that taps
beside controls stay neutral and that utility buttons still work. Reopen
the installed app offline and check that saved preferences persist.
