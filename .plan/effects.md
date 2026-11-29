# Blip: make it work + effects + sounds + settings

## Asks (verbatim, 2026-11-30)
> Blip
> The Gnome extension, make it actually work, and effects as well, notnjust blip, like paparazzi or screen crack or break, fix any the bugs, make sure dead pixels works and work everywhere and clicking on them.
> Also add optional sounds effects to adding them, they come as opus  sound and are well matched to the scene and actions, glass shattering, foam falling, soft beep, you csn turn them on and off, on by default, they bundle, make sure they match the action perfectly and also clearer settings, concise, easy minimal and shortcut management top.

## Acceptance checks
- Installed extension loads on host GNOME 51.1 (state ACTIVE, not OUT OF DATE).
- Effects: Blip (existing), Screen crack, Paparazzi, Dead pixels. Each added from menu + own shortcut.
- Dead pixels: visible over everything (fullscreen, overview, top bar), clickable (double-click removes, triple moves) despite tiny size.
- Sounds: bundled .opus files, played at the moment of the action: crack -> glass shatter, blip -> soft foam fall, dead pixels -> soft beep, paparazzi -> shutter bursts synced with flashes. Toggle, on by default.
- Prefs: shortcuts group first with capture-style rows; concise, minimal groups.
- Headless GNOME test passes; screenshots of each effect + prefs inspected.

## Milestones
1. Baseline: shell 51 metadata, run existing tests on 51.
2. Effects in extension.js (crack, paparazzi, dead pixels) + per-effect shortcuts.
3. Sounds: synthesize, encode opus, Gst playback synced.
4. Prefs rewrite.
5. Tests updated, screenshots, install on host.

## State
Done (2026-11-30): all milestones. Headless suite: BLIP TESTS PASSED (70 Shell assertions) and BLIP PREFERENCES PASSED (27). Screenshots in artifacts/tests/ checked: crack, paparazzi, pixels over fullscreen, blip, menu, prefs.
Verify: ./tests/run.sh --headless
Known gap: prefs-advanced.png snapshot renders nothing in headless GTK (skipped, not a failure).
