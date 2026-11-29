import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';
import Shell from 'gi://Shell';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';

const HANDLE_SIZE = 18;
const HINT_FADE_TIME = 200;
const READY_GAP = 10;
// Corner handles use the Shell's screenshot selector style and sit half outside the blip, so grabs reach past the edge.
const HANDLE_REACH = 12;
// The small blip that sits at a crack's impact (or among the paparazzi) and takes its clicks.
const CONTROL_SIZE = 22;
const MIN_SIZE = 80;
// Dead pixels are tiny, so their clickable area reaches this far past the visible pixel.
const PIXEL_SIZE = 3;
const PIXEL_REACH = 10;
const PIXEL_BATCH = 3;
const PIXEL_STAGGER = 160;
// Cracks and flashes cover the whole monitor, let clicks through and stay over everything.
const SCREEN_EFFECTS = new Set(['crack', 'paparazzi']);
const PIXEL_COLORS = ['#000000ff', '#000000ff', '#000000ff', '#ffffffff', '#ff1a1aff', '#19ff3cff', '#2a5bffff'];

// These follow the bundled sounds (tools/make-sounds.py): the blip lands on the foam thud,
// cracks spread with the shatter, and each paparazzi flash fires with a shutter click.
const FOAM_LAND = 180;
const FOAM_DROP = 28;
const CRACK_SPREAD = 250;
// The liquid crystal keeps bleeding out after the glass has cracked.
const INK_SPREAD = 1400;
const PAPARAZZI_FLASHES = [0, 120, 200, 370, 450, 660, 740, 830, 1080, 1200];
const FLASH_RISE = 25;
const FLASH_FADE = 110;

const EFFECTS = [
    {id: 'blip', label: 'Blip', key: 'add-shortcut', sound: 'foam'},
    {id: 'crack', label: 'Screen crack', key: 'crack-shortcut', sound: 'shatter'},
    {id: 'paparazzi', label: 'Paparazzi', key: 'paparazzi-shortcut', sound: 'shutter'},
    {id: 'pixels', label: 'Dead pixels', key: 'pixels-shortcut', sound: 'beep'},
];
const EFFECT_IDS = ['blip', 'crack', 'paparazzi', 'pixel'];
const STICK_MODES = [
    ['ultra', 'Over everything'],
    ['light', 'Above windows'],
    ['surface', 'On the wallpaper'],
];
const COLORS = [
    ['#111111ff', 'Black'], ['#e53935ff', 'Red'], ['#fb8c00ff', 'Orange'], ['#fdd835ff', 'Yellow'],
    ['#43a047ff', 'Green'], ['#1e88e5ff', 'Blue'], ['#8e24aaff', 'Purple'], ['#ffffffff', 'White'],
];

// St's CSS parser ignores #rrggbbaa, so pass colors with alpha as rgba().
function cssColor(color) {
    const [valid, rgba] = Cogl.Color.from_string(typeof color === 'string' ? color : '');
    if (!valid)
        return 'rgba(23, 25, 29, 0.8)';
    return `rgba(${rgba.red}, ${rgba.green}, ${rgba.blue}, ${(rgba.alpha / 255).toFixed(3)})`;
}

function accelLabel(accel) {
    return accel ? accel.replace(/<(\w+)>/g, '$1+').replace(/\+(\w)$/, (_match, key) => `+${key.toUpperCase()}`) : '';
}

function capitalize(text) {
    return `${text[0].toUpperCase()}${text.slice(1)}`;
}

function seededRandom(seed) {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

// A crack pattern in units of the screen diagonal, relative to the impact point.
// Lines carry each point's distance from the impact along the crack, so the pattern can spread;
// the broken LCD underneath is described by ink, blots, bars and band.
function generateCrack(seed) {
    const rand = seededRandom(seed);
    const crack = {lines: [], glints: [], maxD: 0};
    const push = (pts, width) => {
        crack.lines.push({pts, width});
        crack.maxD = Math.max(crack.maxD, pts.at(-1)[2]);
    };
    // A crack wanders a little but keeps its heading, and forks now and then.
    const grow = (x, y, angle, d, length, width, depth) => {
        const pts = [[x, y, d]];
        let travelled = 0, heading = angle;
        while (travelled < length) {
            const step = 0.004 + rand() * 0.01 + travelled * 0.012;
            // Glass cracks run almost straight, with small sharp kinks.
            heading += (rand() - 0.5) * 0.08 + (angle - heading) * 0.15 + (rand() < 0.08 ? (rand() - 0.5) * 0.7 : 0);
            x += Math.cos(heading) * step;
            y += Math.sin(heading) * step;
            travelled += step;
            pts.push([x, y, d + travelled]);
            if (depth < 2 && travelled > 0.03 && rand() < (depth ? 0.008 : 0.018)) {
                grow(x, y, heading + (rand() < 0.5 ? -1 : 1) * (0.25 + rand() * 0.55), d + travelled,
                    (length - travelled) * (0.25 + rand() * 0.6), width * 0.7, depth + 1);
            }
            if (rand() < 0.01)
                crack.glints.push({x, y, d: d + travelled, r: 0.0015 + rand() * 0.003});
        }
        push(pts, width);
        return pts;
    };
    const count = 9 + Math.floor(rand() * 7);
    const radials = [];
    for (let i = 0; i < count; i++) {
        const angle = (i / count) * Math.PI * 2 + (rand() - 0.5) * (Math.PI * 2 / count) * 0.8;
        const long = rand() < 0.72;
        const r0 = rand() * 0.005;
        radials.push(grow(Math.cos(angle) * r0, Math.sin(angle) * r0, angle, r0, long ? 0.9 + rand() * 0.5 : 0.06 + rand() * 0.3, long ? 1.6 : 1.1, 0));
    }
    // A few ring cracks around the impact join neighbouring radial cracks with near-straight chords.
    const at = (pts, r) => pts.find(([px, py]) => Math.hypot(px, py) >= r);
    const rings = [0.02, 0.04, 0.07].map(r => r * (0.85 + rand() * 0.3));
    rings.forEach((ring, k) => {
        for (let i = 0; i < count; i++) {
            if (rand() > 0.6 - k * 0.15)
                continue;
            const p = at(radials[i], ring), q = at(radials[(i + 1) % count], ring * (0.9 + rand() * 0.2));
            if (!p || !q)
                continue;
            const pts = [[p[0], p[1], p[2]]];
            const parts = 2 + Math.floor(rand() * 3);
            const span = Math.hypot(q[0] - p[0], q[1] - p[1]);
            for (let j = 1; j < parts; j++) {
                const t = j / parts, jitter = (rand() - 0.5) * span * 0.08;
                const x = p[0] + (q[0] - p[0]) * t, y = p[1] + (q[1] - p[1]) * t, len = Math.hypot(x, y) || 1;
                pts.push([x + x / len * jitter, y + y / len * jitter, p[2] + span * t]);
            }
            pts.push([q[0], q[1], p[2] + span]);
            push(pts, 0.8 + (1 - k / rings.length) * 0.4);
        }
    });
    // Under the glass the LCD breaks too: liquid crystal bleeds out as a black blot that runs along the
    // cracks, and broken row and column drivers draw bright lines right across the panel.
    // Many small harmonics give the blot a rough, torn edge.
    const harmonics = n => Array.from({length: n}, (_, i) => ({k: i + 2, a: (0.04 + rand() * 0.2) / (i + 1) ** 0.85, p: rand() * Math.PI * 2}));
    // Ink creeps furthest along the cracks, as tapering tendrils.
    const tendrils = radials.filter(() => rand() < 0.7).map(pts => {
        const len = 0.03 + rand() * 0.16;
        return {pts: pts.filter(p => p[2] <= len), len, width: 0.004 + rand() * 0.008};
    }).filter(tendril => tendril.pts.length > 1);
    crack.ink = {r: 0.022 + rand() * 0.025, harmonics: harmonics(22), tendrils};
    crack.blots = [];
    for (const pts of radials) {
        if (rand() < 0.5)
            continue;
        const point = pts[Math.min(pts.length - 1, 3 + Math.floor(rand() * Math.min(25, pts.length)))];
        crack.blots.push({x: point[0], y: point[1], d: point[2], r: 0.003 + rand() * 0.01, harmonics: harmonics(10)});
    }
    const colors = [[1, 0, 1], [0, 1, 0.2], [0, 1, 1], [1, 1, 1], [1, 1, 1], [0, 0, 0], [1, 0.9, 0], [0.2, 0.3, 1]];
    const color = () => colors[Math.floor(rand() * colors.length)];
    crack.bars = [];
    const bundle = (vertical, pos, offset, end) => {
        const lines = 1 + Math.floor(rand() * 3);
        for (let i = 0; i < lines; i++) {
            const width = 1 + Math.floor(rand() * 3);
            crack.bars.push({vertical, pos, offset, width, rgb: color(), alpha: 0.75 + rand() * 0.25, end});
            offset += width;
        }
    };
    // Lines through the impact are the most likely; some only run from the impact to one edge.
    bundle(true, null, Math.round((rand() - 0.5) * 30), rand() < 0.35 ? (rand() < 0.5 ? -1 : 1) : 0);
    if (rand() < 0.6)
        bundle(false, null, Math.round((rand() - 0.5) * 30), rand() < 0.4 ? (rand() < 0.5 ? -1 : 1) : 0);
    for (let i = Math.floor(rand() * 4); i > 0; i--)
        bundle(true, rand(), 0, 0);
    for (let i = Math.floor(rand() * 2.5); i > 0; i--)
        bundle(false, rand(), 0, 0);
    // Sometimes a whole band of columns turns to rainbow noise.
    crack.band = rand() < 0.55 ? {offset: Math.round((rand() - 0.5) * 300), width: 8 + Math.floor(rand() * 26)} : null;
    return crack;
}

// Plays the bundled Opus sounds through sound-player.js, a GStreamer helper process, so audio never
// blocks the compositor. Falls back to pw-play while the helper starts or if it is unavailable.
class SoundPlayer {
    constructor(dir) {
        this._dir = `${dir}/sounds`;
        this._sink = 'autoaudiosink';
        this._pending = new Map();
        this._nextId = 1;
        this.ready = false;
        this.played = [];
        this._cancellable = new Gio.Cancellable();
        try {
            this._helper = Gio.Subprocess.new(['gjs', '-m', `${dir}/sound-player.js`, this._dir],
                Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE);
            this._stdin = this._helper.get_stdin_pipe();
            this._stdout = new Gio.DataInputStream({base_stream: this._helper.get_stdout_pipe()});
            this._readLine();
        } catch (e) {
            console.warn(`Blip: sound helper unavailable, using pw-play: ${e.message}`);
            this._helper = null;
        }
    }

    set sink(description) {
        this._sink = description;
        this._send(`sink ${description}`);
    }

    get sink() {
        return this._sink;
    }

    _send(line) {
        if (!this._stdin)
            return false;
        try {
            this._stdin.write_all(new TextEncoder().encode(`${line}\n`), null);
            return true;
        } catch (e) {
            console.warn(`Blip: sound helper stopped: ${e.message}`);
            this._stdin = null;
            this.ready = false;
            return false;
        }
    }

    _readLine() {
        this._stdout.read_line_async(GLib.PRIORITY_DEFAULT, this._cancellable, (stream, result) => {
            let line;
            try {
                [line] = stream.read_line_finish_utf8(result);
            } catch (e) {
                return;
            }
            if (line === null) {
                this.ready = false;
                this._stdin = null;
                return;
            }
            const [command, id] = line.split(' ');
            if (command === 'ready') {
                this.ready = true;
                if (this._sink !== 'autoaudiosink')
                    this._send(`sink ${this._sink}`);
            } else if (command === 'started') {
                this._pending.get(id)?.();
            }
            this._readLine();
        });
    }

    // onStart runs once the sound is actually playing, so visuals can start in step with it.
    play(name, onStart = null) {
        this.played.push(name);
        let started = false, timer = 0;
        const id = String(this._nextId++);
        const start = () => {
            if (started)
                return;
            started = true;
            this._pending.delete(id);
            if (timer)
                GLib.Source.remove(timer);
            onStart?.();
        };
        if (this.ready && this._send(`play ${id} ${name}`)) {
            this._pending.set(id, start);
            // Never hold visuals back for long if the audio server is slow.
            timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
                timer = 0;
                start();
                return GLib.SOURCE_REMOVE;
            });
            return;
        }
        try {
            Gio.Subprocess.new(['pw-play', `${this._dir}/${name}.opus`],
                Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE);
        } catch (e) {
            console.warn(`Blip: cannot play ${name}: ${e.message}`);
        }
        start();
    }

    destroy() {
        this._cancellable.cancel();
        for (const start of [...this._pending.values()])
            start();
        try {
            this._stdin?.close(null);
        } catch (e) {}
        this._stdin = null;
        this._helper = null;
        this.ready = false;
    }
}

export default class BlipExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._sound = new SoundPlayer(this.path);
        this._cursorTracker = global.backend.get_cursor_tracker();
        this._seat = global.stage.context.get_backend().get_default_seat();
        this._blips = [];
        this._signalIds = [];
        this._pointerHidden = false;
        this._unredirectDisabled = false;
        this._spriteGeometry = null;
        this._hint = null;
        this._hintTimer = 0;
        // GNOME 51 dropped PointerWatcher, and enter/leave events are unreliable once the cursor is hidden,
        // so poll the position; _syncPointer returns at once unless a blip can hide the cursor.
        this._pointerWatch = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 16, () => {
            this._syncPointer();
            return GLib.SOURCE_CONTINUE;
        });
        const workspaceManager = global.workspace_manager;
        this._workspaceSignalIds = [
            workspaceManager.connect('active-workspace-changed', () => this._syncSurfaces()),
            workspaceManager.connect('workspace-removed', (_manager, index) => this._onWorkspaceRemoved(index)),
        ];
        // Wallpaper changes add new background actors on top; keep surface blips above them.
        this._backgroundSignalId = Main.layoutManager._backgroundGroup.connect('child-added', () => this._syncSurfaces());
        this._monitorSignalId = Main.layoutManager.connect('monitors-changed', () => {
            for (const blip of this._blips) {
                this._keepOnScreen(blip.data);
                if (blip.config)
                    this._keepOnScreen(blip.beforeConfig);
                this._styleBlip(blip);
            }
            this._save();
        });
        this._loadBlips();
        this._indicator = new PanelMenu.Button(0.0, 'Blip', false);
        this._trayIcon = new St.Icon({
            gicon: Gio.icon_new_for_string(`${this.path}/icons/blip-symbolic.svg`),
            style_class: 'system-status-icon',
        });
        this._indicator.add_child(this._trayIcon);
        this._buildMenu();
        Main.panel.addToStatusArea(this.uuid, this._indicator);
        this._registerKeybindings();
        this._signalIds.push(this._settings.connect('changed::blips', () => this._loadBlips()));
        for (const key of ['tray-style', 'tray-visibility'])
            this._signalIds.push(this._settings.connect(`changed::${key}`, () => this._updateIndicator()));
        for (const key of ['corner-radius', 'click-area']) {
            this._signalIds.push(this._settings.connect(`changed::${key}`, () => {
                for (const blip of this._blips)
                    this._styleBlip(blip);
            }));
        }
        for (const key of ['default-mode', 'default-tint', 'sounds', ...EFFECTS.map(effect => effect.key)])
            this._signalIds.push(this._settings.connect(`changed::${key}`, () => this._syncMenu()));
        this._signalIds.push(this._settings.connect('changed::show-hints', () => {
            if (!this._settings.get_boolean('show-hints'))
                this._hint?.hide();
        }));
        this._signalIds.push(this._settings.connect('changed::stick-mode', () => {
            for (const blip of this._blips)
                this._attachBlip(blip);
            this._syncPointer();
            this._syncMenu();
        }));
        this._signalIds.push(this._settings.connect('changed::default-color', () => {
            const latest = this._latestBlip();
            if (latest?.data.mode === 'color') {
                latest.data.color = this._settings.get_string('default-color');
                this._styleBlip(latest);
                this._save();
            }
        }));
        this._displaySignalId = global.display.connect('restacked', () => this._syncPointer());
        this._overviewSignalIds = [
            Main.overview.connect('shown', () => this._syncPointer()),
            Main.overview.connect('hidden', () => this._syncPointer()),
        ];
        this._updateIndicator();
    }

    disable() {
        this._unregisterKeybindings();
        for (const id of this._signalIds)
            this._settings.disconnect(id);
        this._signalIds = [];
        if (this._pointerWatch)
            GLib.Source.remove(this._pointerWatch);
        this._pointerWatch = 0;
        for (const id of this._workspaceSignalIds)
            global.workspace_manager.disconnect(id);
        this._workspaceSignalIds = [];
        Main.layoutManager._backgroundGroup.disconnect(this._backgroundSignalId);
        Main.layoutManager.disconnect(this._monitorSignalId);
        global.display.disconnect(this._displaySignalId);
        for (const id of this._overviewSignalIds)
            Main.overview.disconnect(id);
        this._overviewSignalIds = [];
        const blips = this._blips;
        this._blips = [];
        for (const blip of blips)
            this._destroyBlip(blip);
        this._syncUnredirect();
        this._showPointer();
        if (this._hintTimer)
            GLib.Source.remove(this._hintTimer);
        this._hintTimer = 0;
        this._hint?.destroy();
        this._hint = null;
        this._sound.destroy();
        this._sound = null;
        this._indicator?.destroy();
        this._indicator = null;
        this._addItems = null;
        this._modeItem = null;
        this._sliderItem = null;
        this._sliderRow = null;
        this._colorMenu = null;
        this._stickMenu = null;
        this._stickItems = null;
        this._soundItem = null;
        this._trayIcon = null;
        this._hintLabel = null;
        this._seat = null;
        this._settings = null;
    }

    _registerKeybindings() {
        // Shortcuts also work in the overview, where blips and dead pixels stay visible.
        const modes = Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW;
        const bind = (key, callback) => Main.wm.addKeybinding(key, this._settings, Meta.KeyBindingFlags.NONE, modes, callback);
        for (const {id, key} of EFFECTS)
            bind(key, () => this._addEffect(id));
        bind('remove-shortcut', () => this._withPointerBlip(blip => this._removeBlip(blip)));
        bind('configure-shortcut', () => this._withPointerBlip(blip => this._configureBlip(blip)));
        bind('clear-shortcut', () => this._removeAll());
    }

    _unregisterKeybindings() {
        for (const key of [...EFFECTS.map(effect => effect.key), 'remove-shortcut', 'configure-shortcut', 'clear-shortcut'])
            Main.wm.removeKeybinding(key);
    }

    _buildMenu() {
        const menu = this._indicator.menu;
        this._addItems = new Map();
        for (const {id, label, key} of EFFECTS) {
            const item = new PopupMenu.PopupMenuItem(label);
            const accel = new St.Label({style_class: 'popup-inactive-menu-item', x_expand: true,
                x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.CENTER});
            item.add_child(accel);
            item.connect('activate', () => this._addEffect(id));
            menu.addMenuItem(item);
            this._addItems.set(key, accel);
        }
        menu.addAction('Remove all', () => this._removeAll());
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem('Blip style'));
        this._modeItem = new PopupMenu.PopupSwitchMenuItem('Color', false);
        this._modeItem.connect('toggled', (_item, enabled) => this._setLatest('mode', enabled ? 'color' : 'glass'));
        menu.addMenuItem(this._modeItem);
        this._sliderRow = new PopupMenu.PopupBaseMenuItem({activate: false});
        this._sliderRow.add_child(new St.Label({text: 'Tint', y_align: Clutter.ActorAlign.CENTER}));
        this._sliderItem = new Slider(this._settings.get_double('default-tint'));
        this._sliderItem.x_expand = true;
        this._sliderItem.connect('notify::value', () => {
            if (!this._syncingMenu)
                this._setLatest('tint', this._sliderItem.value);
        });
        this._sliderRow.add_child(this._sliderItem);
        menu.addMenuItem(this._sliderRow);
        this._colorMenu = new PopupMenu.PopupSubMenuMenuItem('Color');
        for (const [color, name] of COLORS) {
            const item = new PopupMenu.PopupMenuItem(name);
            item.add_child(new St.Widget({style: `background-color: ${cssColor(color)}; width: 14px; height: 14px; ` +
                'border-radius: 7px; border: 1px solid rgba(127, 127, 127, 0.6);',
            x_expand: true, x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.CENTER}));
            item.connect('activate', () => this._setLatest('color', color));
            this._colorMenu.menu.addMenuItem(item);
        }
        const custom = new PopupMenu.PopupMenuItem('Custom…');
        custom.connect('activate', () => this.openPreferences());
        this._colorMenu.menu.addMenuItem(custom);
        menu.addMenuItem(this._colorMenu);
        this._stickMenu = new PopupMenu.PopupSubMenuMenuItem('Stickiness');
        this._stickItems = new Map();
        for (const [id, label] of STICK_MODES) {
            const item = new PopupMenu.PopupMenuItem(label);
            item.connect('activate', () => this._settings.set_string('stick-mode', id));
            this._stickMenu.menu.addMenuItem(item);
            this._stickItems.set(id, item);
        }
        menu.addMenuItem(this._stickMenu);
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._soundItem = new PopupMenu.PopupSwitchMenuItem('Sounds', this._settings.get_boolean('sounds'));
        this._soundItem.connect('toggled', (_item, enabled) => this._settings.set_boolean('sounds', enabled));
        menu.addMenuItem(this._soundItem);
        menu.addAction('Settings', () => this.openPreferences());
        menu.connect('open-state-changed', (_menu, open) => {
            if (open)
                this._syncMenu();
        });
    }

    _syncMenu() {
        if (!this._modeItem)
            return;
        this._syncingMenu = true;
        const latest = this._latestBlip();
        const mode = latest?.data.mode ?? this._settings.get_string('default-mode');
        this._modeItem.setToggleState(mode === 'color');
        this._sliderRow.visible = mode === 'glass';
        this._colorMenu.visible = mode === 'color';
        const stickMode = this._stickMode();
        for (const [id, item] of this._stickItems)
            item.setOrnament(id === stickMode ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE);
        this._sliderItem.value = latest?.data.tint ?? this._settings.get_double('default-tint');
        this._soundItem.setToggleState(this._settings.get_boolean('sounds'));
        for (const [key, label] of this._addItems)
            label.text = accelLabel(this._settings.get_strv(key)[0]);
        this._syncingMenu = false;
    }

    _latestBlip() {
        return this._blips.findLast(blip => blip.data.effect === 'blip');
    }

    _loadBlips() {
        if (this._saving)
            return;
        let saved;
        try {
            saved = JSON.parse(this._settings.get_string('blips'));
            if (!Array.isArray(saved))
                throw new Error('Saved blips must be an array');
        } catch (e) {
            console.warn(`Could not read Blip data: ${e.message}`);
            return;
        }
        const ids = new Set();
        saved = saved.filter(data => {
            if (!data || typeof data.id !== 'string' || !data.id || ids.has(data.id) ||
                !['x', 'y', 'width', 'height'].every(key => Number.isFinite(data[key])) ||
                data.width <= 0 || data.height <= 0)
                return false;
            ids.add(data.id);
            data.effect = EFFECT_IDS.includes(data.effect) ? data.effect : 'blip';
            data.mode = data.mode === 'color' ? 'color' : 'glass';
            data.color = cssColor(data.color);
            data.tint = Number.isFinite(data.tint) ? Math.max(0.05, Math.min(1, data.tint)) : 0.78;
            data.seed = Number.isInteger(data.seed) ? data.seed : Math.floor(Math.random() * 2 ** 31);
            data.workspace = Number.isInteger(data.workspace)
                ? Math.max(0, Math.min(global.workspace_manager.n_workspaces - 1, data.workspace))
                : global.workspace_manager.get_active_workspace_index();
            this._keepOnScreen(data);
            return true;
        });
        const old = new Map(this._blips.map(blip => [blip.data.id, blip]));
        this._blips = saved.map(data => {
            const existing = old.get(data.id);
            if (existing && existing.data.effect === data.effect) {
                if (existing.config) {
                    this._releaseGrab(existing);
                    existing.config = false;
                    existing.isNew = false;
                    existing.drag = null;
                }
                existing.data = data;
                existing.crack = null;
                this._attachBlip(existing);
                this._styleBlip(existing);
                old.delete(data.id);
                return existing;
            }
            return this._createBlip(data);
        });
        for (const blip of old.values())
            this._destroyBlip(blip);
        this._syncSurfaces();
        this._syncUnredirect();
        this._updateIndicator();
        this._syncPointer();
        this._syncMenu();
    }

    _save() {
        // Keep drafts and uncommitted moves out of persistent settings.
        const saved = this._blips.filter(blip => !blip.isNew)
            .map(blip => blip.config ? blip.beforeConfig : blip.data);
        this._saving = true;
        try {
            this._settings.set_string('blips', JSON.stringify(saved));
        } finally {
            this._saving = false;
        }
        this._updateIndicator();
    }

    _playSound(name, onStart) {
        if (this._settings.get_boolean('sounds'))
            this._sound.play(name, onStart);
        else
            onStart?.();
    }

    _newData(effect, geometry) {
        return {
            id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
            effect, ...geometry,
            mode: this._settings.get_string('default-mode'),
            color: this._settings.get_string('default-color'),
            tint: this._settings.get_double('default-tint'),
            seed: Math.floor(Math.random() * 2 ** 31),
            workspace: global.workspace_manager.get_active_workspace_index(),
        };
    }

    _addBlip() {
        return this._addEffect('blip');
    }

    _addEffect(effect) {
        if (effect === 'pixels')
            return this._addPixels();
        if (SCREEN_EFFECTS.has(effect))
            return this._addScreenEffect(effect);
        const [x, y, width, height] = this._newGeometry(effect);
        const blip = this._createBlip(this._newData(effect, {x, y, width, height}));
        blip.isNew = true;
        this._blips.push(blip);
        this._syncUnredirect();
        // Hold the blip back until its sound starts, then drop it in step with it.
        blip.body.opacity = 0;
        this._configureBlip(blip);
        this._updateIndicator();
        if (!this._blips.includes(blip))
            return null;
        this._playSound(EFFECTS.find(e => e.id === effect).sound, () => {
            if (!this._blips.includes(blip))
                return;
            this._dropIn(blip);
        });
        return blip;
    }

    _addScreenEffect(effect) {
        const monitor = Main.layoutManager.currentMonitor ?? Main.layoutManager.primaryMonitor;
        const [px, py] = global.get_pointer();
        const data = this._newData(effect, {x: monitor.x, y: monitor.y, width: monitor.width, height: monitor.height});
        // The glass breaks where the pointer is.
        data.ix = Math.max(0.04, Math.min(0.96, (px - monitor.x) / monitor.width));
        data.iy = Math.max(0.04, Math.min(0.96, (py - monitor.y) / monitor.height));
        const blip = this._createBlip(data);
        blip.art.visible = false;
        this._blips.push(blip);
        this._syncUnredirect();
        this._save();
        this._updateIndicator();
        this._playSound(EFFECTS.find(e => e.id === effect).sound, () => {
            if (!this._blips.includes(blip))
                return;
            if (effect === 'crack')
                this._spreadCrack(blip);
            else
                this._startBurst(blip);
        });
        this._showHint(`${effect === 'crack' ? 'Screen cracked' : 'Paparazzi added'} · Use the small blip: ` +
            this._gestureHint());
        return blip;
    }

    _addPixels() {
        const monitor = Main.layoutManager.currentMonitor ?? Main.layoutManager.primaryMonitor;
        const margin = 24;
        const added = [];
        for (let i = 0; i < PIXEL_BATCH; i++) {
            const data = this._newData('pixel', {
                x: monitor.x + margin + Math.floor(Math.random() * Math.max(1, monitor.width - 2 * margin)),
                y: monitor.y + margin + Math.floor(Math.random() * Math.max(1, monitor.height - 2 * margin)),
                width: PIXEL_SIZE, height: PIXEL_SIZE,
            });
            data.color = PIXEL_COLORS[Math.floor(Math.random() * PIXEL_COLORS.length)];
            const blip = this._createBlip(data);
            blip.body.opacity = 0;
            this._blips.push(blip);
            added.push(blip);
        }
        this._syncUnredirect();
        this._save();
        // Each pixel dies with its own soft beep.
        added.forEach((blip, i) => {
            const reveal = () => this._playSound('beep', () => {
                if (this._blips.includes(blip))
                    blip.body.opacity = 255;
            });
            if (i === 0) {
                reveal();
                return;
            }
            blip.revealTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, i * PIXEL_STAGGER, () => {
                blip.revealTimer = 0;
                reveal();
                return GLib.SOURCE_REMOVE;
            });
        });
        this._showHint(`Dead pixels added · ${this._clickName(this._settings.get_int('remove-clicks'))} one to remove it`);
        return added;
    }

    _dropIn(blip) {
        const {body} = blip;
        body.remove_all_transitions();
        body.set_pivot_point(0.5, 1);
        body.translation_y = -FOAM_DROP;
        body.opacity = 0;
        body.ease({
            translation_y: 0, opacity: 255, duration: FOAM_LAND, mode: Clutter.AnimationMode.EASE_IN_QUAD,
            onComplete: () => {
                body.scale_y = 0.96;
                body.ease({scale_y: 1, duration: 240, mode: Clutter.AnimationMode.EASE_OUT_BACK});
            },
        });
    }

    _runTimeline(blip, duration, onFrame, onDone) {
        blip.timeline?.stop();
        const timeline = new Clutter.Timeline({actor: blip.art, duration});
        timeline.connect('new-frame', (_timeline, elapsed) => onFrame(elapsed));
        timeline.connect('stopped', (_timeline, finished) => {
            if (blip.timeline === timeline)
                blip.timeline = null;
            if (finished)
                onDone();
        });
        blip.timeline = timeline;
        timeline.start();
    }

    _spreadCrack(blip) {
        blip.art.visible = true;
        blip.crackProgress = 0;
        blip.inkProgress = 0;
        blip.art.queue_repaint();
        this._runTimeline(blip, INK_SPREAD, elapsed => {
            blip.crackProgress = Math.min(1, elapsed / CRACK_SPREAD);
            blip.inkProgress = Math.min(1, elapsed / INK_SPREAD);
            blip.art.queue_repaint();
        }, () => {
            blip.crackProgress = 1;
            blip.inkProgress = 1;
            blip.art.queue_repaint();
        });
    }

    _startBurst(blip) {
        if (blip.burstTimer) {
            GLib.Source.remove(blip.burstTimer);
            blip.burstTimer = 0;
        }
        blip.art.visible = true;
        blip.flashes = [];
        let next = 0;
        this._runTimeline(blip, PAPARAZZI_FLASHES.at(-1) + FLASH_RISE + FLASH_FADE * 4, elapsed => {
            const now = GLib.get_monotonic_time() / 1000;
            while (next < PAPARAZZI_FLASHES.length && PAPARAZZI_FLASHES[next] <= elapsed) {
                blip.flashes.push({x: 0.04 + Math.random() * 0.92, y: 0.08 + Math.random() * 0.88,
                    size: 0.6 + Math.random() * 0.6, start: now - (elapsed - PAPARAZZI_FLASHES[next])});
                next++;
            }
            blip.art.queue_repaint();
        }, () => {
            blip.flashes = [];
            blip.art.queue_repaint();
            // The crowd keeps shooting now and then, silently.
            this._startBurstLater(blip, 5000 + Math.floor(Math.random() * 9000));
        });
    }

    _startBurstLater(blip, delay) {
        if (blip.burstTimer)
            GLib.Source.remove(blip.burstTimer);
        blip.burstTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            blip.burstTimer = 0;
            if (blip.art.is_mapped() && !blip.timeline)
                this._startBurst(blip);
            else
                this._startBurstLater(blip, 2000);
            return GLib.SOURCE_REMOVE;
        });
    }

    _newGeometry(effect) {
        const monitor = Main.layoutManager.currentMonitor ?? Main.layoutManager.primaryMonitor;
        const {width: screenWidth, height: screenHeight} = monitor;
        let width = this._settings.get_int('default-width');
        let height = this._settings.get_int('default-height');
        width = Math.min(width, screenWidth);
        height = Math.min(height, screenHeight);
        let x = Math.floor((screenWidth - width) / 2);
        let y = Math.floor((screenHeight - height) / 2);
        const place = this._settings.get_string('default-position');
        const last = this._blips.findLast(blip => blip.data.effect === effect);
        if (place === 'full-screen') {
            x = 0; y = 0; width = screenWidth; height = screenHeight;
        } else if (place === 'last' && last) {
            ({x, y, width, height} = last.data);
        } else if (place === 'random') {
            width = Math.max(MIN_SIZE, Math.floor(screenWidth * (0.2 + Math.random() * 0.45)));
            height = Math.max(MIN_SIZE, Math.floor(screenHeight * (0.2 + Math.random() * 0.45)));
            x = Math.floor(Math.random() * Math.max(1, screenWidth - width));
            y = Math.floor(Math.random() * Math.max(1, screenHeight - height));
        }
        if (place !== 'last' || !last) {
            x += monitor.x;
            y += monitor.y;
        }
        const data = {x, y, width, height, effect};
        this._keepOnScreen(data);
        return [data.x, data.y, data.width, data.height];
    }

    _keepOnScreen(data) {
        const monitors = Main.layoutManager.monitors;
        if (!monitors.length)
            return;
        if (SCREEN_EFFECTS.has(data.effect)) {
            // Stay on the monitor holding the impact point, covering all of it.
            const cx = data.x + (data.ix ?? 0.5) * data.width, cy = data.y + (data.iy ?? 0.5) * data.height;
            const monitor = monitors.find(m => cx >= m.x && cy >= m.y && cx < m.x + m.width && cy < m.y + m.height) ??
                Main.layoutManager.primaryMonitor ?? monitors[0];
            data.ix = Math.max(0.04, Math.min(0.96, (cx - monitor.x) / monitor.width));
            data.iy = Math.max(0.04, Math.min(0.96, (cy - monitor.y) / monitor.height));
            Object.assign(data, {x: monitor.x, y: monitor.y, width: monitor.width, height: monitor.height});
            return;
        }
        const min = data.effect === 'pixel' ? PIXEL_SIZE : MIN_SIZE;
        const overlap = monitor => Math.max(0, Math.min(data.x + data.width, monitor.x + monitor.width) - Math.max(data.x, monitor.x)) *
            Math.max(0, Math.min(data.y + data.height, monitor.y + monitor.height) - Math.max(data.y, monitor.y));
        const monitor = monitors.reduce((best, candidate) => overlap(candidate) > overlap(best) ? candidate : best,
            Main.layoutManager.primaryMonitor ?? monitors[0]);
        // Preserve intentional spans across monitors, but recover inaccessible overlays after unplugging a display.
        const maxX = Math.max(...monitors.map(m => m.x + m.width));
        const maxY = Math.max(...monitors.map(m => m.y + m.height));
        const minX = Math.min(...monitors.map(m => m.x));
        const minY = Math.min(...monitors.map(m => m.y));
        if (data.effect === 'pixel') {
            data.width = data.height = PIXEL_SIZE;
        } else {
            data.width = Math.round(Math.max(min, Math.min(data.width, maxX - minX)));
            data.height = Math.round(Math.max(min, Math.min(data.height, maxY - minY)));
        }
        if (overlap(monitor) < Math.min(min, data.width) * Math.min(min, data.height)) {
            data.x = monitor.x + Math.max(0, Math.floor((monitor.width - data.width) / 2));
            data.y = monitor.y + Math.max(0, Math.floor((monitor.height - data.height) / 2));
        }
        data.x = Math.round(Math.max(minX, Math.min(data.x, maxX - data.width)));
        data.y = Math.round(Math.max(minY, Math.min(data.y, maxY - data.height)));
    }

    _createBlip(data) {
        // The outer actor catches input, including a cursor-sized margin when partial cover counts as a click
        // and a wider one around dead pixels; the body inside it is what you see.
        const screen = SCREEN_EFFECTS.has(data.effect);
        const actor = new St.Widget({reactive: !screen, can_focus: !screen});
        const body = new St.Widget({style_class: 'blip-overlay', layout_manager: new Clutter.BinLayout()});
        actor.add_child(body);
        const blip = {data, actor, body, clickCount: 0, clickTimer: 0, config: false, drag: null, grab: null,
            art: null, crack: null, crackProgress: 1, inkProgress: 1, flashes: [], timeline: null, burstTimer: 0, revealTimer: 0};
        if (screen) {
            blip.art = new St.DrawingArea({x_expand: true, y_expand: true});
            blip.art.connect('repaint', area => this._paint(blip, area));
            body.add_child(blip.art);
            // The rest of the screen lets clicks through; this small blip is how you click the effect.
            blip.control = new St.Widget({reactive: true, width: CONTROL_SIZE, height: CONTROL_SIZE});
            blip.control.connect('button-press-event', (_actor, event) => this._pointerDown(blip, event));
            blip.control.connect('button-release-event', (_actor, event) => this._pointerUp(blip, event));
            blip.control.connect('motion-event', (_actor, event) => this._pointerMove(blip, event));
            actor.add_child(blip.control);
        }
        // Placement guides, shown only while the blip is being configured.
        blip.guides = [];
        if (data.effect === 'blip') {
            blip.guides.push(new St.Label({
                text: 'Hold the middle to drag · Drag edges to resize\nEnter or Ready to place · Esc to cancel',
                style: 'color: white; background-color: rgba(0, 0, 0, 0.6); padding: 6px 10px; border-radius: 12px; text-align: center;',
                x_expand: true, y_expand: true, x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER,
            }));
            const {START, END} = Clutter.ActorAlign;
            for (const x_align of [START, END]) {
                for (const y_align of [START, END]) {
                    blip.guides.push(new St.Widget({style_class: 'screenshot-ui-area-selector-handle',
                        x_expand: true, y_expand: true, x_align, y_align,
                        translation_x: x_align === START ? -HANDLE_REACH : HANDLE_REACH,
                        translation_y: y_align === START ? -HANDLE_REACH : HANDLE_REACH}));
                }
            }
        }
        for (const guide of blip.guides)
            body.add_child(guide);
        // Floats above the blip while placing; it is a child so the modal grab still delivers its clicks.
        // Styled like a libadwaita "pill suggested-action" button.
        blip.ready = new St.Button({style_class: 'button default', label: 'Ready',
            style: 'padding: 10px 32px; border-radius: 999px; font-weight: bold;', can_focus: true, visible: false});
        blip.ready.connect('clicked', () => {
            if (blip.config)
                this._commitConfig(blip);
        });
        actor.add_child(blip.ready);
        actor.connect('button-press-event', (_actor, event) => this._pointerDown(blip, event));
        actor.connect('button-release-event', (_actor, event) => this._pointerUp(blip, event));
        actor.connect('motion-event', (_actor, event) => this._pointerMove(blip, event));
        actor.connect('key-press-event', (_actor, event) => this._keyPress(blip, event));
        actor.connect('notify::visible', () => this._syncPointer());
        this._attachBlip(blip);
        this._styleBlip(blip);
        if (data.effect === 'paparazzi')
            this._startBurstLater(blip, 3000 + Math.floor(Math.random() * 5000));
        return blip;
    }

    _paint(blip, area) {
        const cr = area.get_context();
        const [width, height] = area.get_surface_size();
        try {
            cr.rectangle(0, 0, width, height);
            cr.clip();
            if (blip.data.effect === 'crack')
                this._paintCrack(blip, cr, width, height);
            else
                this._paintFlashes(blip, cr, width, height);
        } finally {
            cr.$dispose();
        }
    }

    _paintCrack(blip, cr, width, height) {
        blip.crack ??= generateCrack(blip.data.seed);
        const {crack} = blip;
        const size = Math.hypot(width, height);
        const ox = (blip.data.ix ?? 0.5) * width, oy = (blip.data.iy ?? 0.5) * height;
        const X = x => ox + x * size, Y = y => oy + y * size;
        const limit = blip.crackProgress * crack.maxD;
        this._paintPanel(blip, cr, width, height, ox, oy, size);
        cr.setLineCap(Cairo.LineCap.ROUND);
        cr.setLineJoin(Cairo.LineJoin.ROUND);
        // Each crack is a dark fissure with a bright refracting edge, so it reads on light and dark content.
        // Cracks thin out and fade the further they run from the impact.
        for (const [dx, r, g, b, alpha, scale] of [[0.8, 0, 0, 0, 0.45, 1.6], [0, 0.92, 0.95, 1, 0.75, 0.75]]) {
            for (const {pts, width: lineWidth} of crack.lines) {
                for (let start = 0; start + 1 < pts.length && pts[start][2] <= limit; start += 6) {
                    const fade = Math.min(1, pts[start][2] / 0.9);
                    cr.setSourceRGBA(r, g, b, alpha * (1 - 0.45 * fade));
                    cr.setLineWidth(Math.max(0.5, lineWidth * scale * (1 - 0.55 * fade)));
                    cr.moveTo(X(pts[start][0]) + dx, Y(pts[start][1]) + dx);
                    for (let i = start + 1; i <= Math.min(start + 6, pts.length - 1); i++) {
                        const [px, py, d] = pts[i];
                        if (d > limit) {
                            const [qx, qy, qd] = pts[i - 1];
                            const t = (limit - qd) / (d - qd);
                            cr.lineTo(X(qx + (px - qx) * t) + dx, Y(qy + (py - qy) * t) + dx);
                            break;
                        }
                        cr.lineTo(X(px) + dx, Y(py) + dx);
                    }
                    cr.stroke();
                }
            }
        }
        // Where an edge catches the light.
        for (const {x, y, d, r} of crack.glints) {
            if (d > limit)
                continue;
            const glint = new Cairo.RadialGradient(X(x), Y(y), 0, X(x), Y(y), r * size);
            glint.addColorStopRGBA(0, 1, 1, 1, 0.75);
            glint.addColorStopRGBA(1, 1, 1, 1, 0);
            cr.setSource(glint);
            cr.arc(X(x), Y(y), r * size, 0, Math.PI * 2);
            cr.fill();
        }
    }

    // The broken LCD under the glass: dead lines, a band of noise and the spreading ink.
    _paintPanel(blip, cr, width, height, ox, oy, size) {
        const {crack} = blip;
        const t = blip.inkProgress;
        // Lines flicker on as the panel's drivers fail, then hold.
        if (t > 0.02) {
            for (const {vertical, pos, offset, width: lineWidth, rgb, alpha, end} of crack.bars) {
                const flicker = t < 0.3 && Math.random() < 0.45 ? 0.15 : 1;
                cr.setSourceRGBA(...rgb, alpha * flicker);
                if (vertical) {
                    const x = Math.round(pos === null ? ox + offset : pos * width);
                    cr.rectangle(x, end > 0 ? oy : 0, lineWidth, end ? (end > 0 ? height - oy : oy) : height);
                } else {
                    const y = Math.round(pos === null ? oy + offset : pos * height);
                    cr.rectangle(end > 0 ? ox : 0, y, end ? (end > 0 ? width - ox : ox) : width, lineWidth);
                }
                cr.fill();
            }
            if (crack.band) {
                const x = ox + crack.band.offset;
                const gradient = new Cairo.LinearGradient(x, 0, x + crack.band.width, 0);
                [[1, 0, 0.6], [1, 1, 0], [0, 1, 0.4], [0, 0.9, 1], [0.3, 0.2, 1], [1, 0, 1]].forEach((rgb, i, all) =>
                    gradient.addColorStopRGBA(i / (all.length - 1), ...rgb, 0.7));
                cr.setSource(gradient);
                cr.rectangle(x, 0, crack.band.width, height);
                cr.fill();
            }
        }
        // The ink blot: a soft coloured rim where the crystal is only partly dead, then solid black.
        const grow = 0.2 + 0.8 * (1 - (1 - t) ** 3);
        const blob = (ink, cx, cy, scale) => {
            for (let i = 0; i <= 160; i++) {
                const angle = (i / 160) * Math.PI * 2;
                let r = 1;
                for (const {k, a, p} of ink.harmonics)
                    r += a * Math.sin(k * angle + p);
                r = Math.max(0.3, r) * ink.r * size * scale * grow;
                const x = cx + Math.cos(angle) * r, y = cy + Math.sin(angle) * r;
                if (i === 0)
                    cr.moveTo(x, y);
                else
                    cr.lineTo(x, y);
            }
            cr.closePath();
            cr.fill();
        };
        const tendrils = scale => {
            for (const {pts, len, width: tendrilWidth} of crack.ink.tendrils) {
                const reach = len * grow;
                for (let i = 1; i < pts.length && pts[i - 1][2] < reach; i++) {
                    const taper = 1 - pts[i - 1][2] / reach;
                    cr.setLineWidth(Math.max(0.6, tendrilWidth * size * taper * scale));
                    cr.moveTo(ox + pts[i - 1][0] * size, oy + pts[i - 1][1] * size);
                    cr.lineTo(ox + pts[i][0] * size, oy + pts[i][1] * size);
                    cr.stroke();
                }
            }
        };
        cr.setLineCap(Cairo.LineCap.ROUND);
        const rim = [[0.5, 0.15, 0.7], [0.3, 0.15, 0.75], [0.1, 0.3, 0.75], [0.05, 0.45, 0.65], [0.05, 0.12, 0.25]];
        const passes = rim.map((rgb, i) => [1.4 - i * 0.08, [...rgb, 0.1 + i * 0.04]]);
        passes.push([1, [0.005, 0.005, 0.01, 0.97]]);
        for (const [scale, rgba] of passes) {
            cr.setSourceRGBA(...rgba);
            blob(crack.ink, ox, oy, scale);
            tendrils(scale * 1.6 - 0.6);
            for (const blot of crack.blots) {
                if (blot.d <= crack.maxD * t)
                    blob(blot, ox + blot.x * size, oy + blot.y * size, scale);
            }
        }
    }

    _paintFlashes(blip, cr, width, height) {
        const now = GLib.get_monotonic_time() / 1000;
        const scale = Math.min(width, height) / 7;
        const lit = blip.flashes.map(flash => {
            const age = now - flash.start;
            const level = age < FLASH_RISE ? Math.max(0, age / FLASH_RISE) : Math.exp(-(age - FLASH_RISE) / FLASH_FADE);
            return {...flash, level};
        }).filter(flash => flash.level > 0.01);
        // Each flash lights up the whole scene for an instant.
        const wash = Math.max(0, ...lit.map(flash => flash.level));
        if (wash) {
            cr.setSourceRGBA(1, 1, 1, 0.22 * wash * wash);
            cr.paint();
        }
        for (const {x, y, size, level} of lit) {
            const cx = x * width, cy = y * height, r = size * scale;
            const core = new Cairo.RadialGradient(cx, cy, 0, cx, cy, r);
            core.addColorStopRGBA(0, 1, 1, 1, level);
            core.addColorStopRGBA(0.12, 1, 1, 1, 0.95 * level);
            core.addColorStopRGBA(0.4, 0.82, 0.9, 1, 0.35 * level);
            core.addColorStopRGBA(1, 0.82, 0.9, 1, 0);
            cr.setSource(core);
            cr.arc(cx, cy, r, 0, Math.PI * 2);
            cr.fill();
            // Star spikes like a flash caught by a lens.
            for (const [ax, ay, length, lineWidth] of [[1, 0, 2.2, 2], [0, 1, 1.6, 2], [0.7, 0.7, 0.9, 1.2], [0.7, -0.7, 0.9, 1.2]]) {
                const ex = ax * r * length, ey = ay * r * length;
                const spike = new Cairo.LinearGradient(cx - ex, cy - ey, cx + ex, cy + ey);
                spike.addColorStopRGBA(0, 1, 1, 1, 0);
                spike.addColorStopRGBA(0.5, 1, 1, 1, 0.9 * level);
                spike.addColorStopRGBA(1, 1, 1, 1, 0);
                cr.setSource(spike);
                cr.setLineWidth(lineWidth);
                cr.moveTo(cx - ex, cy - ey);
                cr.lineTo(cx + ex, cy + ey);
                cr.stroke();
            }
        }
    }

    _stickMode() {
        const mode = this._settings.get_string('stick-mode');
        return STICK_MODES.some(([id]) => id === mode) ? mode : 'ultra';
    }

    _attachBlip(blip) {
        // Blips being placed float on top so they stay visible whatever their mode.
        // Dead pixels are part of the screen, so they are always over everything.
        const layer = blip.config || blip.data.effect !== 'blip' ? 'ultra' : this._stickMode();
        if (blip.layer !== layer) {
            this._detachBlip(blip);
            blip.actor.visible = true;
            if (layer === 'surface')
                Main.layoutManager._backgroundGroup.add_child(blip.actor);
            else if (layer === 'light')
                Main.layoutManager.addChrome(blip.actor, {affectsStruts: false, trackFullscreen: true});
            else
                Main.layoutManager.addTopChrome(blip.actor, {affectsStruts: false});
            blip.layer = layer;
        }
        this._syncSurfaces();
        this._syncUnredirect();
    }

    _detachBlip(blip) {
        if (blip.layer === 'surface')
            Main.layoutManager._backgroundGroup.remove_child(blip.actor);
        else if (blip.layer)
            Main.layoutManager.removeChrome(blip.actor);
        blip.layer = null;
    }

    _syncSurfaces() {
        const group = Main.layoutManager._backgroundGroup;
        const active = global.workspace_manager.get_active_workspace_index();
        for (const blip of this._blips) {
            if (blip.layer !== 'surface')
                continue;
            group.set_child_above_sibling(blip.actor, null);
            blip.actor.visible = (blip.data.workspace ?? active) === active;
        }
        this._syncPointer();
    }

    _onWorkspaceRemoved(index) {
        let changed = false;
        for (const blip of this._blips) {
            if (blip.data.workspace > index || blip.data.workspace >= global.workspace_manager.n_workspaces) {
                blip.data.workspace--;
                changed = true;
            }
        }
        if (changed)
            this._save();
        this._syncSurfaces();
    }

    _syncUnredirect() {
        // Fullscreen windows bypass the compositor unless unredirection is off, which would hide ultra blips.
        const wanted = this._blips.some(blip => blip.layer === 'ultra');
        if (wanted === this._unredirectDisabled)
            return;
        if (wanted)
            global.compositor.disable_unredirect();
        else
            global.compositor.enable_unredirect();
        this._unredirectDisabled = wanted;
    }

    _margins(blip) {
        // A hotspot anywhere in this margin means part of the cursor overlaps the blip.
        let margins = [0, 0, 0, 0];
        if (blip.data.effect === 'blip' && this._settings.get_string('click-area') === 'partial' && !blip.config &&
            this._spriteGeometry) {
            const [hotX, hotY, width, height] = this._spriteGeometry;
            margins = [width - hotX, height - hotY, hotX, hotY];
        }
        if (blip.data.effect === 'pixel')
            margins = margins.map(m => Math.max(m, PIXEL_REACH));
        return margins;
    }

    _styleBlip(blip) {
        const {data, actor, body} = blip;
        const [left, top, right, bottom] = this._margins(blip);
        actor.set_position(data.x - left, data.y - top);
        actor.set_size(data.width + left + right, data.height + top + bottom);
        body.set_position(left, top);
        body.set_size(data.width, data.height);
        const radius = this._settings.get_int('corner-radius');
        let style;
        if (data.effect === 'pixel') {
            style = `background-color: ${cssColor(data.color)};`;
            // A ring shows the tiny pixel while it is being moved.
            actor.set_style(blip.config
                ? `background-color: rgba(255, 255, 255, 0.12); border: 1px solid rgba(255, 255, 255, 0.85); border-radius: ${PIXEL_REACH * 2}px;`
                : null);
        } else if (SCREEN_EFFECTS.has(data.effect)) {
            style = '';
        } else {
            // Ease the tint so most of the slider is spent on the dark end; the top is still solid black.
            const background = data.mode === 'color' ? cssColor(data.color) : `rgba(0, 0, 0, ${1 - (1 - data.tint) ** 2})`;
            style = `background-color: ${background}; border-radius: ${radius}px;`;
        }
        if (blip.config && data.effect === 'blip')
            style += ' border: 2px solid white;';
        body.set_style(style);
        if (blip.control) {
            const [cx, cy] = this._controlCenter(blip);
            blip.control.set_position(Math.round(cx - data.x - CONTROL_SIZE / 2), Math.round(cy - data.y - CONTROL_SIZE / 2));
            blip.control.set_style(`background-color: rgba(0, 0, 0, 0.82); border-radius: 7px; ` +
                (blip.config ? 'border: 2px solid white;' : 'border: 1px solid rgba(255, 255, 255, 0.28);'));
            // While moving, the whole screen catches the drag; otherwise only the control blip does.
            actor.reactive = blip.config;
            blip.art?.queue_repaint();
        }
        for (const guide of blip.guides)
            guide.visible = blip.config;
        blip.ready.visible = blip.config;
        if (blip.config) {
            const [, readyWidth] = blip.ready.get_preferred_width(-1);
            const [, readyHeight] = blip.ready.get_preferred_height(readyWidth);
            const reach = data.effect === 'pixel' ? PIXEL_REACH : HANDLE_REACH;
            if (blip.control) {
                const x = blip.control.x + (CONTROL_SIZE - readyWidth) / 2;
                const above = blip.control.y - readyHeight - READY_GAP >= 0;
                blip.ready.set_position(Math.floor(Math.max(0, Math.min(x, data.width - readyWidth))),
                    above ? blip.control.y - readyHeight - READY_GAP : blip.control.y + CONTROL_SIZE + READY_GAP);
                return;
            }
            // Above the top edge, or below it when the blip touches the top of the screen.
            const above = data.y - readyHeight - READY_GAP - reach >= 0;
            const below = data.effect === 'pixel' ? top + data.height + reach + READY_GAP : top + HANDLE_SIZE + READY_GAP;
            blip.ready.set_position(Math.floor(left + (data.width - readyWidth) / 2),
                above ? top - readyHeight - READY_GAP - reach : below);
        }
    }

    _destroyBlip(blip) {
        this._releaseGrab(blip);
        for (const timer of ['clickTimer', 'burstTimer', 'revealTimer']) {
            if (blip[timer])
                GLib.Source.remove(blip[timer]);
            blip[timer] = 0;
        }
        const {timeline} = blip;
        blip.timeline = null;
        timeline?.stop();
        this._detachBlip(blip);
        blip.actor.destroy();
    }

    _pointerDown(blip, event) {
        if (event.get_button() !== 1)
            return Clutter.EVENT_STOP;
        if (!blip.config)
            return Clutter.EVENT_STOP;
        // The configuring blip holds a modal grab, so presses outside it land here too; only Enter or Ready place it.
        const [x, y] = event.get_coords();
        // The blip's handlers see presses on Ready before the button can turn them into a click,
        // so Ready is hit-tested here and placed on release.
        blip.readyPressed = this._overReady(blip, x, y);
        if (blip.readyPressed)
            return Clutter.EVENT_STOP;
        const zone = this._zoneAt(blip, x, y);
        if (!zone)
            return Clutter.EVENT_STOP;
        const {data} = blip;
        blip.drag = {x, y, startX: data.x, startY: data.y, startIx: data.ix, startIy: data.iy,
            startW: data.width, startH: data.height,
            resize: zone.right || zone.left || zone.top || zone.bottom, ...zone};
        blip.actor.set_cursor_type(blip.drag.resize ? this._resizeCursor(zone) : Clutter.CursorType.GRABBING);
        return Clutter.EVENT_STOP;
    }

    _overReady(blip, x, y) {
        const {ready} = blip;
        if (!ready.visible)
            return false;
        const [left, top] = [blip.actor.x + ready.x, blip.actor.y + ready.y];
        return x >= left && y >= top && x < left + ready.width && y < top + ready.height;
    }

    _controlCenter({data}) {
        return [data.x + (data.ix ?? 0.5) * data.width, data.y + (data.iy ?? 0.5) * data.height];
    }

    _zoneAt(blip, x, y) {
        const {data} = blip;
        if (blip.control) {
            const [cx, cy] = this._controlCenter(blip);
            const reach = CONTROL_SIZE / 2 + HANDLE_REACH;
            return Math.abs(x - cx) <= reach && Math.abs(y - cy) <= reach
                ? {right: false, left: false, bottom: false, top: false} : null;
        }
        const reach = data.effect === 'pixel' ? PIXEL_REACH : HANDLE_REACH;
        if (x < data.x - reach || y < data.y - reach ||
            x >= data.x + data.width + reach || y >= data.y + data.height + reach)
            return null;
        // Dead pixels only move.
        if (data.effect === 'pixel')
            return {right: false, left: false, bottom: false, top: false};
        const localX = x - data.x, localY = y - data.y;
        return {
            right: localX > data.width - HANDLE_SIZE,
            left: localX < HANDLE_SIZE,
            bottom: localY > data.height - HANDLE_SIZE,
            top: localY < HANDLE_SIZE,
        };
    }

    _resizeCursor({top, bottom, left, right}) {
        const {CursorType} = Clutter;
        if (top && left) return CursorType.NW_RESIZE;
        if (top && right) return CursorType.NE_RESIZE;
        if (bottom && left) return CursorType.SW_RESIZE;
        if (bottom && right) return CursorType.SE_RESIZE;
        if (top) return CursorType.N_RESIZE;
        if (bottom) return CursorType.S_RESIZE;
        if (left) return CursorType.W_RESIZE;
        return CursorType.E_RESIZE;
    }

    _hoverCursor(blip, x, y) {
        if (this._overReady(blip, x, y))
            return Clutter.CursorType.DEFAULT;
        const zone = this._zoneAt(blip, x, y);
        if (!zone)
            return Clutter.CursorType.DEFAULT;
        if (zone.top || zone.bottom || zone.left || zone.right)
            return this._resizeCursor(zone);
        return Clutter.CursorType.GRAB;
    }

    _pointerMove(blip, event) {
        if (!blip.config)
            return Clutter.EVENT_STOP;
        const [x, y] = event.get_coords();
        if (!blip.drag) {
            blip.actor.set_cursor_type(this._hoverCursor(blip, x, y));
            return Clutter.EVENT_STOP;
        }
        const dx = x - blip.drag.x, dy = y - blip.drag.y;
        if (blip.drag.resize) {
            if (blip.drag.right)
                blip.data.width = Math.max(MIN_SIZE, blip.drag.startW + dx);
            if (blip.drag.left) {
                const width = Math.max(MIN_SIZE, blip.drag.startW - dx);
                blip.data.x = blip.drag.startX + blip.drag.startW - width;
                blip.data.width = width;
            }
            if (blip.drag.bottom)
                blip.data.height = Math.max(MIN_SIZE, blip.drag.startH + dy);
            if (blip.drag.top) {
                const height = Math.max(MIN_SIZE, blip.drag.startH - dy);
                blip.data.y = blip.drag.startY + blip.drag.startH - height;
                blip.data.height = height;
            }
        } else if (blip.control) {
            // Moving the control blip moves the whole crack (or the paparazzi) with it.
            blip.data.ix = Math.max(0.04, Math.min(0.96, blip.drag.startIx + dx / blip.data.width));
            blip.data.iy = Math.max(0.04, Math.min(0.96, blip.drag.startIy + dy / blip.data.height));
        } else {
            blip.data.x = blip.drag.startX + dx;
            blip.data.y = blip.drag.startY + dy;
        }
        this._styleBlip(blip);
        return Clutter.EVENT_STOP;
    }

    _pointerUp(blip, event) {
        if (event.get_button() !== 1)
            return Clutter.EVENT_STOP;
        blip.drag = null;
        const [x, y] = event.get_coords();
        if (blip.config) {
            const readyClicked = blip.readyPressed && this._overReady(blip, x, y);
            blip.readyPressed = false;
            if (readyClicked)
                this._commitConfig(blip);
            else
                blip.actor.set_cursor_type(this._hoverCursor(blip, x, y));
            return Clutter.EVENT_STOP;
        }
        // Only the blip itself asks for the whole cursor inside; effects take any click on them.
        if (blip.data.effect === 'blip' && this._settings.get_string('click-area') === 'full' &&
            !this._cursorInside(blip, x, y)) {
            this._showHint('Move the whole cursor inside the blip to click it');
            return Clutter.EVENT_STOP;
        }
        this._click(blip);
        return Clutter.EVENT_STOP;
    }

    _keyPress(blip, event) {
        if (!blip.config)
            return Clutter.EVENT_STOP;
        const symbol = event.get_key_symbol();
        if (symbol === Clutter.KEY_Return || symbol === Clutter.KEY_KP_Enter)
            this._commitConfig(blip);
        else if (symbol === Clutter.KEY_Escape)
            this._cancelConfig(blip);
        return Clutter.EVENT_STOP;
    }

    _click(blip) {
        blip.clickCount++;
        if (blip.clickTimer) {
            GLib.Source.remove(blip.clickTimer);
            blip.clickTimer = 0;
        }
        const remove = this._settings.get_int('remove-clicks');
        const configure = this._settings.get_int('configure-clicks');
        const act = () => {
            const count = blip.clickCount;
            blip.clickCount = 0;
            blip.clickTimer = 0;
            if (count === configure)
                this._configureBlip(blip);
            else if (count === remove)
                this._removeBlip(blip);
        };
        if (blip.clickCount >= Math.max(remove, configure)) {
            act();
        } else {
            blip.clickTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT,
                this._settings.get_int('click-timeout'), () => {
                    act();
                    return GLib.SOURCE_REMOVE;
                });
        }
    }

    _name(blip) {
        return {blip: 'blip', crack: 'crack', paparazzi: 'paparazzi', pixel: 'dead pixel'}[blip.data.effect];
    }

    _configureBlip(blip) {
        if (!blip || blip.config)
            return;
        for (const other of [...this._blips]) {
            if (other.config)
                this._cancelConfig(other);
        }
        if (blip.clickTimer) {
            GLib.Source.remove(blip.clickTimer);
            blip.clickTimer = 0;
        }
        blip.clickCount = 0;
        blip.config = true;
        blip.beforeConfig = {...blip.data};
        this._attachBlip(blip);
        // A modal grab delivers keys and drags that leave the blip to it.
        const grab = Main.pushModal(blip.actor, {actionMode: Shell.ActionMode.POPUP});
        blip.grab = grab;
        // GNOME 51 wraps the grab, so look for the seat state on either object.
        const seatState = (grab.get_seat_state ?? grab.grab?.get_seat_state)?.call(grab.get_seat_state ? grab : grab.grab);
        if (seatState !== undefined && (seatState & Clutter.GrabState.KEYBOARD) === 0) {
            // Another grab holds the keyboard, so Enter and Escape could never reach the blip.
            this._cancelConfig(blip);
            this._showHint('Close the open menu or dialog, then try again');
            return;
        }
        blip.actor.grab_key_focus();
        const [x, y] = global.get_pointer();
        blip.actor.set_cursor_type(this._hoverCursor(blip, x, y));
        this._styleBlip(blip);
        this._syncPointer();
        const name = this._name(blip);
        this._showHint(blip.isNew
            ? `Placing ${name} · Enter or Ready to place · Esc to cancel`
            : `Moving ${name} · Enter or Ready to place · Esc to undo`);
    }

    _commitConfig(blip) {
        if (!blip.config)
            return;
        this._releaseGrab(blip);
        blip.config = false;
        blip.drag = null;
        blip.isNew = false;
        blip.data.workspace = global.workspace_manager.get_active_workspace_index();
        this._keepOnScreen(blip.data);
        this._attachBlip(blip);
        this._styleBlip(blip);
        this._save();
        this._syncPointer();
        this._showHint(`${capitalize(this._name(blip))} placed · ${this._gestureHint()}`);
    }

    _cancelConfig(blip) {
        if (!blip.config)
            return;
        this._releaseGrab(blip);
        blip.config = false;
        blip.drag = null;
        if (blip.isNew) {
            this._removeBlip(blip, `${capitalize(this._name(blip))} discarded`);
            return;
        }
        blip.data = blip.beforeConfig;
        this._attachBlip(blip);
        this._styleBlip(blip);
        this._syncPointer();
        this._showHint(`Unchanged · ${this._gestureHint()}`);
    }

    _releaseGrab(blip) {
        blip.actor.set_cursor_type(Clutter.CursorType.INHERIT);
        if (!blip.grab)
            return;
        Main.popModal(blip.grab);
        blip.grab = null;
    }

    _syncPointer(x, y) {
        // Only blips hide the cursor; effects keep it visible so you can aim at them.
        if (!this._pointerHidden && !this._blips.some(blip => blip.data.effect === 'blip'))
            return;
        if (x === undefined)
            [x, y] = global.get_pointer();
        if (this._cursorTouchesBlip(x, y))
            this._hidePointer();
        else
            this._showPointer();
    }

    _cursorTouchesBlip(x, y) {
        if (this._blips.some(blip => blip.config))
            return false;
        const [left, top, width, height] = this._cursorRect(x, y);
        for (const blip of this._blips) {
            if (blip.config || blip.data.effect !== 'blip' || !blip.actor.is_mapped())
                continue;
            const {data} = blip;
            const x1 = Math.max(left, data.x), y1 = Math.max(top, data.y);
            const x2 = Math.min(left + width, data.x + data.width), y2 = Math.min(top + height, data.y + data.height);
            if (x1 >= x2 || y1 >= y2)
                continue;
            // Sample the overlap so blips covered by windows or menus leave the cursor alone.
            const points = [[x1, y1], [x2 - 1, y1], [x1, y2 - 1], [x2 - 1, y2 - 1], [(x1 + x2) / 2, (y1 + y2) / 2]];
            for (const [px, py] of points) {
                const actor = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, Math.floor(px), Math.floor(py));
                if (actor && blip.actor.contains(actor))
                    return true;
            }
        }
        return false;
    }

    _cursorInside(blip, x, y) {
        const [left, top, width, height] = this._cursorRect(x, y);
        const {data} = blip;
        return left >= data.x && top >= data.y &&
            left + width <= data.x + data.width && top + height <= data.y + data.height;
    }

    _cursorRect(x, y) {
        // The sprite can be unavailable while the cursor is hidden, so keep the last known geometry.
        const sprite = this._cursorTracker.get_sprite();
        if (sprite) {
            const scale = this._cursorTracker.get_scale();
            const [hotX, hotY] = this._cursorTracker.get_hot();
            const geometry = [hotX * scale, hotY * scale, sprite.get_width() * scale, sprite.get_height() * scale];
            if (geometry.some((value, i) => value !== this._spriteGeometry?.[i])) {
                this._spriteGeometry = geometry;
                for (const blip of this._blips)
                    this._styleBlip(blip);
            }
        }
        if (!this._spriteGeometry)
            return [x, y, 1, 1];
        const [hotX, hotY, width, height] = this._spriteGeometry;
        return [x - hotX, y - hotY, width, height];
    }

    _hidePointer() {
        if (this._pointerHidden)
            return;
        // Without this, hiding the cursor drops pointer focus and the blip stops receiving clicks.
        this._seat.inhibit_unfocus();
        this._cursorTracker.inhibit_cursor_visibility();
        this._pointerHidden = true;
    }

    _showPointer() {
        if (!this._pointerHidden)
            return;
        this._cursorTracker.uninhibit_cursor_visibility();
        this._seat.uninhibit_unfocus();
        this._pointerHidden = false;
    }

    _removeBlip(blip, hint = null) {
        const index = this._blips.indexOf(blip);
        if (index < 0) return;
        hint ??= `${capitalize(this._name(blip))} removed${this._addHint()}`;
        this._blips.splice(index, 1);
        this._destroyBlip(blip);
        this._syncUnredirect();
        this._save();
        this._syncPointer();
        this._playSound('poof');
        this._showHint(hint);
    }

    _removeAll() {
        const blips = this._blips;
        this._blips = [];
        for (const blip of blips)
            this._destroyBlip(blip);
        this._syncUnredirect();
        this._save();
        this._syncPointer();
        if (blips.length)
            this._playSound('poof');
        this._showHint(`All effects removed${this._addHint()}`);
    }

    _clickName(count) {
        return ['Single-click', 'Double-click', 'Triple-click'][count - 1] ?? `Click ${count} times`;
    }

    _gestureHint() {
        const remove = this._clickName(this._settings.get_int('remove-clicks'));
        const configure = this._clickName(this._settings.get_int('configure-clicks'));
        return `${remove} to remove · ${configure} to move`;
    }

    _addHint() {
        const label = accelLabel(this._settings.get_strv('add-shortcut')[0]);
        return label ? ` · ${label} adds another` : '';
    }

    _showHint(text) {
        if (!this._settings.get_boolean('show-hints'))
            return;
        if (!this._hint) {
            this._hint = new St.BoxLayout({style_class: 'osd-window', style: 'spacing: 12px;', opacity: 0, reactive: false});
            this._hint.add_child(new St.Icon({icon_name: 'input-mouse-symbolic', icon_size: 24, y_align: Clutter.ActorAlign.CENTER}));
            this._hintLabel = new St.Label({y_align: Clutter.ActorAlign.CENTER});
            this._hint.add_child(this._hintLabel);
            Main.layoutManager.addTopChrome(this._hint);
        }
        this._hintLabel.text = text;
        const monitor = Main.layoutManager.currentMonitor ?? Main.layoutManager.primaryMonitor;
        const [, width] = this._hint.get_preferred_width(-1);
        const [, height] = this._hint.get_preferred_height(width);
        // The osd-window theme margin puts it where the volume pop-up appears.
        this._hint.set_position(Math.floor(monitor.x + (monitor.width - width) / 2),
            Math.floor(monitor.y + monitor.height - height));
        this._hint.show();
        this._hint.remove_all_transitions();
        this._hint.ease({opacity: 255, duration: HINT_FADE_TIME, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        if (this._hintTimer)
            GLib.Source.remove(this._hintTimer);
        this._hintTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, this._settings.get_int('hint-duration') * 1000, () => {
            this._hintTimer = 0;
            this._hint.ease({opacity: 0, duration: HINT_FADE_TIME, mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => this._hint?.hide()});
            return GLib.SOURCE_REMOVE;
        });
    }

    _setLatest(key, value) {
        if (this._syncingMenu)
            return;
        const latest = this._latestBlip();
        if (!latest) {
            if (key === 'mode') this._settings.set_string('default-mode', value);
            else if (key === 'tint') this._settings.set_double('default-tint', value);
            else if (key === 'color') this._settings.set_string('default-color', value);
            this._syncMenu();
            return;
        }
        latest.data[key] = value;
        this._styleBlip(latest);
        this._save();
        this._syncMenu();
    }

    _withPointerBlip(callback, screen = true) {
        const [x, y] = global.get_pointer();
        const blip = this._blipAt(x, y, screen);
        if (blip) callback(blip);
    }

    // Blips and dead pixels under the pointer win over the screen-wide cracks and flashes.
    _blipAt(x, y, screen = true) {
        const under = ({data, actor}) => {
            const reach = data.effect === 'pixel' ? PIXEL_REACH : 0;
            return actor.is_mapped() && x >= data.x - reach && y >= data.y - reach &&
                x < data.x + data.width + reach && y < data.y + data.height + reach;
        };
        return this._blips.findLast(blip => !SCREEN_EFFECTS.has(blip.data.effect) && under(blip)) ??
            (screen ? this._blips.findLast(blip => SCREEN_EFFECTS.has(blip.data.effect) && under(blip)) : undefined);
    }

    _updateIndicator() {
        if (!this._indicator) return;
        const visibility = this._settings.get_string('tray-visibility');
        this._indicator.visible = visibility === 'always' ||
            (visibility === 'with-blips' && this._blips.some(blip => !blip.isNew));
        const blips = this._blips.filter(blip => blip.data.effect === 'blip');
        const blip = this._settings.get_string('tray-style') === 'first' ? blips[0] : blips.at(-1);
        // Symbolic like other panel icons; it takes the blip's color only for colored blips.
        this._trayIcon.set_style(blip?.data.mode === 'color' ? `color: ${cssColor(blip.data.color)};` : null);
    }
}
