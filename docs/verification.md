# Verification record

What was actually run against this code, where, and what could not be.

## Environment

A Linux container with no GPU. Browsers render through SwiftShader
(software WebGL2), which exercises the same shaders and code paths as a
real GPU at a fraction of the speed — good for correctness, useless for
frame-rate numbers.

## Automated checks

| Check                       | Command             | Result               |
| --------------------------- | ------------------- | -------------------- |
| Lint (strict, type-checked) | `npm run lint`      | clean                |
| Formatting                  | `npm run format`    | clean                |
| Types (strict)              | `npm run typecheck` | clean                |
| Unit tests                  | `npm run test`      | 425 passed, 30 files |
| Production build            | `npm run build`     | succeeds             |
| End-to-end                  | `npm run e2e`       | 52 of 52 checks pass |

## End-to-end scenarios (`scripts/visual-check.mjs`)

Each scenario runs in a fresh browser context against the production
build. `--only <names>` runs a few of them, so they can be split across
processes.

1. **Desktop, pointer lock** — the world generates and meshes; the player
   stands on solid ground; the title menu is shown; the frame has real
   variety; pointer lock engages; placing, walking, breaking; `E` opens
   the inventory and a choice fills the hotbar slot; double-tap jump takes
   off and flight climbs and descends; leaving pointer lock pauses to a
   menu that offers to resume; a setting changes live; after a reload the
   position, hotbar, settings, flight state and world edits are all
   restored.
   A separate page confirms the French interface (menu and block names).
   **Adventure mode** — the bag starts empty; holding the button digs
   through the ground over time and the block lands in the bag; flight
   is refused; a recipe turns a log into planks and unaffordable ones are
   disabled; the journal records the first dig and craft; bag and journal
   survive a reload.
2. **Graphics tiers** — medium, high and ultra each compile their shaders
   and render a varied frame with no console errors (low is the tier the
   other scenarios run on).
3. **Pointer lock refused** — the game falls back to drag-look and stays
   playable: movement, look, tap-to-break.
4. **No WebGL** — the CPU raycaster engages, renders, moves and breaks.
5. **Phone (touch only)** — touch is detected and gets lighter defaults;
   play starts; the on-screen controls appear; the joystick moves; a tap
   breaks; the fly, inventory and pause buttons work.
6. **Animals** — some settle around the player; aiming at one names it and
   offers to pet it; a click pets it, unlocks its journal entry and breaks
   nothing behind it; it then follows the player. The same by a tap on a
   touchscreen.
7. **Offline** — the service worker installs and takes control; with the
   network disabled, a reload still boots the game and builds the world.
8. No console errors across all of the above.

## Shells

- **Desktop (Electron)** — launched under Xvfb in this container: the game
  boots in WebGL2 from `app://game/`, the page has no `require` or
  `process`, the preload flag is visible, and a path-traversal request
  (`app://game/..%2F..%2Fpackage.json`) returns 404. Packaging with
  `electron-builder` was **not** run here.
- **Mobile (Capacitor 8, Android)** — the committed Android project is
  compiled by the `Android` workflow on GitHub's runners: the first run
  built a debug APK (target API 36) from the customized project —
  immersive activity, back-button handling, generated icons. **The APK has
  not been installed on any device or emulator**, and the signed release
  bundle has not been built (it needs the upload key). iOS was not
  attempted (needs macOS).
- **GitHub Actions** — `ci.yml` (checks and the end-to-end job), the Pages
  deployment and `android.yml` have all run green on GitHub. The manual
  `release.yml` workflow (desktop installers, signed Android bundle) has
  **not** been run.

## Looked at, not asserted

The animals' models, shadows, hearts and night glow were checked by eye in
staged screenshots, on the low, medium and high tiers. Their calls were not
listened to.

Rain, snow, the overcast sky and the held block were checked by eye in
staged screenshots (`scripts/screenshot.mjs`, and `window.__mc.setWeather`
to force a front): rain stops under tree canopies, snow replaces it on the
tundra, the block in hand is lit and glows when emissive. No automated
check looks at those pixels.

## Not verified

- **Frame rate on real hardware.** Nothing here measures it. The design
  targets it (8-byte vertices, cave culling, a tier with no post passes,
  adaptive render scale), but the numbers have to come from real devices.
- **Real touch devices, notches, thermals, battery.**
- **Real controllers.** The mapping from a standard gamepad to actions is
  unit-tested against synthetic pad states; no physical pad (or Steam
  Deck) was connected.
- **Audio output** — the sound engine is exercised for not throwing; what
  it sounds like was not listened to.
- **Safari / iOS WebKit and Firefox** — only Chromium was driven. The
  renderer needs WebGL2 and, for the tiers above low, a renderable
  half-float target; without the former the game uses the CPU renderer,
  without the latter it stays on the low tier.
- **Store submission, signing, notarization.**
