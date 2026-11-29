# Blip

Blip is a GNOME Shell extension that puts fake screen damage on your desktop: a dark blip that hides part of the screen, a cracked screen, a burst of paparazzi camera flashes, or a few dead pixels. Each effect can come with a matching sound.

## Effects

| Effect | Shortcut | Sound |
| --- | --- | --- |
| **Blip**: a dark glass or solid color block that hides the pointer while it is over it | **Super+Alt+B** | foam dropping, landing as the blip lands |
| **Screen crack**: a smashed LCD from where the pointer is: black ink bleeding out along the cracks, dead coloured lines across the panel, hairline cracks in the cover glass running to the edges | **Super+Alt+C** | glass shattering, cracks spread with it |
| **Paparazzi**: camera flashes going off across the screen, then again every few seconds | **Super+Alt+P** | a shutter click on every flash |
| **Dead pixels**: three stuck pixels in random places | **Super+Alt+D** | a soft beep as each one appears |

- Cracks and paparazzi cover the whole monitor with no background, and clicks go straight through them, so you can keep working on a "broken" screen. A small dark blip sits at the crack's impact (or where the paparazzi started) and takes their clicks: double-click it to remove the effect, triple-click it and drag to move the crack somewhere else.
- A blip opens in placement mode: hold the middle to drag, drag an edge or corner to resize, then press **Enter** or **Ready**. **Escape** discards it.
- Double-click a blip or dead pixel to remove it (a soft poof); triple-click it to move it again. Dead pixels have a few pixels of slack around them so they are easy to hit.
- **Super+Alt+Backspace** removes the effect under the pointer, **Super+Alt+Enter** moves it, and **Super+Alt+Delete** removes everything.
- The top bar menu adds any effect, removes all, changes the latest blip's color and tint, sets stickiness, and turns sounds on or off.

Cracks, paparazzi and dead pixels always stay over everything: fullscreen apps and video, the overview, menus and every workspace. Blips follow **Stickiness**:

- **Over everything** (default): like dead pixels.
- **Above windows**: above windows on every workspace, below Shell menus, hidden behind fullscreen apps.
- **On the wallpaper**: on the wallpaper of the workspace where it was placed; windows cover it.

Placed effects are saved across Shell restarts. Effects stranded by a disconnected display move back onto an available monitor.

## Sounds

Sounds are on by default; turn them off in the top bar menu or in settings. The Opus files in `sounds/` are synthesized by `tools/make-sounds.py` (Python 3 and ffmpeg with libopus), so they carry no third-party license. Each animation starts at the moment its sound starts playing, so the landing thud, the crack and each shutter click line up with what you see. Playback runs in a small GStreamer helper process (`sound-player.js`) so audio never blocks the Shell; if it is not running, Blip falls back to `pw-play`.

## Settings

Shortcuts come first: click a shortcut and press the new keys. A reset button appears next to changed shortcuts, and **Turn off** disables one. Shortcuts that clash with another Blip shortcut, or that are a plain typing key, are refused with a message. Below that are **Sounds**, the blip style (dark glass darkness or solid color, rounded corners, stickiness), and click gestures. Rarely needed options sit under **Advanced**.

## Install

```sh
./pack.sh
gnome-extensions install dist/blip@dixonSolutions.shell-extension.zip
```

GNOME Shell 50 and 51 are supported. Log out and back in after installing, then enable Blip in the Extensions app or with `gnome-extensions enable blip@dixonSolutions`. For an existing installation, use `gnome-extensions install --force` with the archive path, and log out and back in to load the updated JavaScript. Building requires `glib-compile-schemas` and `zip`.

## Test in GNOME

```sh
./tests/run.sh             # Nested GNOME Shell in Mutter Devkit
./tests/run.sh --headless  # Automated run without a desktop window
```

The tests build and install the archive into a temporary profile on a private D-Bus session. They use real virtual keyboard and pointer events for every effect shortcut, dragging, resizing, Ready, Enter, Escape, and click gestures, and check that each animation starts with its sound, that dead pixels stay visible and clickable over fullscreen apps and the overview, and that the settings window works. They also check saved data recovery, cursor cleanup, workspace and fullscreen behavior, tray settings, re-enabling, and the packaged GTK preferences. Your desktop's settings and installed extension are left untouched. Logs and screenshots of each effect, the menu and settings go to `artifacts/tests/`; use `BLIP_TEST_ARTIFACT_DIR` to change the destination.

Both modes require GNOME Shell 50 or 51, `gnome-shell-test-tool`, GJS, `dbus-run-session`, `timeout`, and `grep`, plus the build dependencies. Nested mode also requires Mutter Devkit (the `mutter-devkit` package on Fedora) and a working host graphical session. `BLIP_TEST_SHELL_WRAPPER` optionally supplies a wrapper executable to the GNOME test tool.

## Demo

See [demo.mp4](demo.mp4) for an illustrated UI walkthrough of adding, styling, moving, resizing, and removing a blip. Its GNOME desktop scenes are vector mockups, not a screen recording.

To capture the extension running in a headless GNOME Shell session, run:

```sh
./demo/run-headless.sh
```

The script starts an isolated PipeWire and WirePlumber pair for capture, records the real overlay in a 1600×900 Wayland session, saves an MP4 and poster image under `artifacts/headless/`, and writes `status.txt` plus `complete.txt` there so another process can poll for completion. If `notify-send` can reach your desktop session, it also sends a completion notification. Set `BLIP_DEMO_OUTPUT_DIR` or `BLIP_DEMO_OUTPUT_FILE` to choose a different destination. This capture demonstrates the visuals and changing blip settings; it does not simulate pointer clicks. It requires GNOME Shell, GJS, PipeWire, WirePlumber, and FFmpeg.

## License

Blip is available under the GNU General Public License, version 3 or later. See [COPYING](COPYING).
