# Blip

Blip puts a dark, configurable screen overlay wherever you need a part of the desktop to stay out of the way. Each blip catches pointer input and hides the pointer while it is over the covered area. Use glass tint for a dark translucent block, or color mode for a solid colored block.

## Use it

- Press **Super+Alt+B** to add a glass blip. It opens in placement mode: press and hold the middle to drag it, drag an edge or corner handle to resize it, and release to drop it. The cursor changes to show what a drag will do. Only **Enter** or the floating **Ready** button above the blip places it; **Escape** discards the new blip.
- Double-click a blip to remove it. Triple-click to move or resize it again, using the same controls; **Escape** restores its previous position. By default a click only counts when the whole cursor is inside the blip; set **Clicks count when** to partial cover to also count clicks while the cursor only overlaps its edge.
- The cursor disappears as soon as any part of it touches a blip.
- A short reminder pops up, like the volume indicator, whenever a blip is added, placed or removed. It lists the click gestures and can be turned off or lengthened in settings.
- Use **Super+Alt+Backspace** to remove the blip under the pointer, or **Super+Alt+Enter** to configure it.
- Open the Blip icon in the top bar to add or remove blips and change the latest blip's mode, color, tint or stickiness. **Show top bar icon** in settings can keep it always visible (default), show it only once a blip is placed, or hide it entirely; the shortcut works either way.
- Open **Advanced settings…** to change shortcuts, click counts, default size and position, tray icon behavior, color, and rounded corners.

## Stickiness

Pick one mode for all blips from the top-bar menu or settings:

- **Ultra stick** (default): over everything on every workspace, including fullscreen apps, the overview, menus and the top bar — like dead pixels.
- **Light stick**: above windows on every workspace, but below Shell menus and hidden while a fullscreen app is shown.
- **Surface stick**: on the wallpaper of the workspace where it was placed. Windows, including new ones, cover it, and other workspaces don't show it.

New blips always float on top while you place them.

The initial shortcut is configurable in Extension Settings. Blips are saved across Shell restarts. Placement choices are centered, copy the most recently created blip, cover the screen, or random. The tray icon can follow the first or latest blip.

## Install

```sh
./pack.sh
gnome-extensions install dist/blip@dixonSolutions.shell-extension.zip
gnome-extensions enable blip@dixonSolutions
```

GNOME Shell 50 is currently supported. On Wayland, use GNOME Tweaks or the Extensions app to manage the extension after installation.

## Demo

See [demo.mp4](demo.mp4) for an illustrated UI walkthrough of adding, styling, moving, resizing, and removing a blip. Its GNOME desktop scenes are vector mockups, not a screen recording.

To capture the extension running in a headless GNOME Shell session, run:

```sh
./demo/run-headless.sh
```

The script starts an isolated PipeWire and WirePlumber pair for capture, records the real overlay in a 1600×900 Wayland session, saves an MP4 and poster image under `artifacts/headless/`, and writes `status.txt` plus `complete.txt` there so another process can poll for completion. If `notify-send` can reach your desktop session, it also sends a completion notification. Set `BLIP_DEMO_OUTPUT_DIR` or `BLIP_DEMO_OUTPUT_FILE` to choose a different destination. This capture demonstrates the visuals and changing blip settings; it does not simulate pointer clicks. It requires GNOME Shell, GJS, PipeWire, WirePlumber, and FFmpeg.

## License

Blip is available under the GNU General Public License, version 3 or later. See [COPYING](COPYING).
