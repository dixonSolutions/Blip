import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';
import Shell from 'gi://Shell';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PointerWatcher from 'resource:///org/gnome/shell/ui/pointerWatcher.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';

const HANDLE_SIZE = 18;
const HINT_FADE_TIME = 200;
const READY_GAP = 10;
// Corner handles use the Shell's screenshot selector style and sit half outside the blip, so grabs reach past the edge.
const HANDLE_REACH = 12;
const STICK_MODES = [
    ['ultra', 'Ultra stick'],
    ['light', 'Light stick'],
    ['surface', 'Surface stick'],
];
const COLORS = ['#111111ff', '#e53935ff', '#fb8c00ff', '#fdd835ff', '#43a047ff', '#1e88e5ff', '#8e24aaff', '#ffffffff'];

// St's CSS parser ignores #rrggbbaa, so pass colors with alpha as rgba().
function cssColor(color) {
    const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color);
    if (!match)
        return color;
    const [r, g, b, a] = match.slice(1).map(hex => parseInt(hex, 16));
    return `rgba(${r}, ${g}, ${b}, ${(a / 255).toFixed(3)})`;
}

export default class BlipExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._cursorTracker = global.backend.get_cursor_tracker();
        this._seat = global.stage.context.get_backend().get_default_seat();
        this._blips = [];
        this._signalIds = [];
        this._pointerHidden = false;
        this._unredirectDisabled = false;
        this._spriteGeometry = null;
        this._hint = null;
        this._hintTimer = 0;
        // Enter/leave events are unreliable once the cursor is hidden, so poll the position instead.
        this._pointerWatch = PointerWatcher.getPointerWatcher().addWatch(16, (x, y) => this._syncPointer(x, y));
        const workspaceManager = global.workspace_manager;
        this._workspaceSignalIds = [
            workspaceManager.connect('active-workspace-changed', () => this._syncSurfaces()),
            workspaceManager.connect('workspace-removed', (_manager, index) => this._onWorkspaceRemoved(index)),
        ];
        // Wallpaper changes add new background actors on top; keep surface blips above them.
        this._backgroundSignalId = Main.layoutManager._backgroundGroup.connect('child-added', () => this._syncSurfaces());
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
        this._signalIds.push(this._settings.connect('changed::default-mode', () => this._syncMenu()));
        this._signalIds.push(this._settings.connect('changed::stick-mode', () => {
            for (const blip of this._blips)
                this._attachBlip(blip);
            this._syncPointer();
            this._syncMenu();
        }));
        this._signalIds.push(this._settings.connect('changed::default-color', () => {
            const latest = this._blips.at(-1);
            if (latest?.data.mode === 'color') {
                latest.data.color = this._settings.get_string('default-color');
                this._styleBlip(latest);
                this._save();
            }
        }));
        this._updateIndicator();
    }

    disable() {
        this._unregisterKeybindings();
        for (const id of this._signalIds)
            this._settings.disconnect(id);
        this._signalIds = [];
        this._pointerWatch?.remove();
        this._pointerWatch = null;
        for (const id of this._workspaceSignalIds)
            global.workspace_manager.disconnect(id);
        this._workspaceSignalIds = [];
        Main.layoutManager._backgroundGroup.disconnect(this._backgroundSignalId);
        for (const blip of this._blips)
            this._destroyBlip(blip);
        this._blips = [];
        this._syncUnredirect();
        this._showPointer();
        if (this._hintTimer)
            GLib.Source.remove(this._hintTimer);
        this._hintTimer = 0;
        this._hint?.destroy();
        this._hint = null;
        this._indicator?.destroy();
        this._indicator = null;
        this._seat = null;
        this._settings = null;
    }

    _registerKeybindings() {
        Main.wm.addKeybinding('add-shortcut', this._settings, Meta.KeyBindingFlags.NONE,
            Shell.ActionMode.NORMAL, () => this._addBlip());
        Main.wm.addKeybinding('remove-shortcut', this._settings, Meta.KeyBindingFlags.NONE,
            Shell.ActionMode.NORMAL, () => this._withPointerBlip(blip => this._removeBlip(blip)));
        Main.wm.addKeybinding('configure-shortcut', this._settings, Meta.KeyBindingFlags.NONE,
            Shell.ActionMode.NORMAL, () => this._withPointerBlip(blip => this._configureBlip(blip)));
    }

    _unregisterKeybindings() {
        for (const key of ['add-shortcut', 'remove-shortcut', 'configure-shortcut'])
            Main.wm.removeKeybinding(key);
    }

    _buildMenu() {
        this._indicator.menu.addAction('Add a blip', () => this._addBlip());
        this._indicator.menu.addAction('Remove all blips', () => this._removeAll());
        this._indicator.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._modeItem = new PopupMenu.PopupSwitchMenuItem('Color mode', false);
        this._modeItem.connect('toggled', (_item, enabled) => this._setLatest('mode', enabled ? 'color' : 'glass'));
        this._indicator.menu.addMenuItem(this._modeItem);
        this._sliderRow = new PopupMenu.PopupBaseMenuItem({activate: false});
        this._sliderRow.add_child(new St.Label({text: 'Tint', y_align: Clutter.ActorAlign.CENTER}));
        this._sliderItem = new Slider(this._settings.get_double('default-tint'));
        this._sliderItem.x_expand = true;
        this._sliderItem.connect('notify::value', () => {
            if (!this._syncingMenu)
                this._setLatest('tint', this._sliderItem.value);
        });
        this._sliderRow.add_child(this._sliderItem);
        this._indicator.menu.addMenuItem(this._sliderRow);
        this._colorMenu = new PopupMenu.PopupSubMenuMenuItem('Blip color');
        for (const color of COLORS) {
            const item = new PopupMenu.PopupMenuItem(color);
            item.add_child(new St.Widget({style: `background-color: ${color}; width: 14px; height: 14px; margin-left: 8px;`}));
            item.connect('activate', () => this._setLatest('color', color));
            this._colorMenu.menu.addMenuItem(item);
        }
        const custom = new PopupMenu.PopupMenuItem('Custom color…');
        custom.connect('activate', () => this.openPreferences());
        this._colorMenu.menu.addMenuItem(custom);
        this._indicator.menu.addMenuItem(this._colorMenu);
        this._stickMenu = new PopupMenu.PopupSubMenuMenuItem('Stickiness');
        this._stickItems = new Map();
        for (const [id, label] of STICK_MODES) {
            const item = new PopupMenu.PopupMenuItem(label);
            item.connect('activate', () => this._settings.set_string('stick-mode', id));
            this._stickMenu.menu.addMenuItem(item);
            this._stickItems.set(id, item);
        }
        this._indicator.menu.addMenuItem(this._stickMenu);
        this._indicator.menu.addAction('Advanced settings…', () => this.openPreferences());
        this._indicator.menu.connect('open-state-changed', (_menu, open) => {
            if (open)
                this._syncMenu();
        });
    }

    _syncMenu() {
        const latest = this._blips.at(-1);
        this._modeItem.setToggleState((latest?.data.mode ?? this._settings.get_string('default-mode')) === 'color');
        const mode = latest?.data.mode ?? this._settings.get_string('default-mode');
        this._sliderRow.visible = mode === 'glass';
        this._colorMenu.visible = mode === 'color';
        const stickMode = this._stickMode();
        for (const [id, item] of this._stickItems)
            item.setOrnament(id === stickMode ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE);
        this._syncingMenu = true;
        this._sliderItem.value = latest?.data.tint ?? this._settings.get_double('default-tint');
        this._syncingMenu = false;
    }

    _loadBlips() {
        let saved = [];
        try { saved = JSON.parse(this._settings.get_string('blips')); } catch (e) { logError(e, 'Could not read Blip data'); }
        const old = new Map(this._blips.map(blip => [blip.data.id, blip]));
        this._blips = saved.map(data => {
            const existing = old.get(data.id);
            if (existing) {
                existing.data = data;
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
    }

    _save() {
        this._settings.set_string('blips', JSON.stringify(this._blips.map(blip => blip.data)));
        this._updateIndicator();
    }

    _addBlip() {
        const [x, y, width, height] = this._newGeometry();
        const mode = this._settings.get_string('default-mode');
        const data = {
            id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
            x, y, width, height, mode,
            color: this._settings.get_string('default-color'),
            tint: this._settings.get_double('default-tint'),
            workspace: global.workspace_manager.get_active_workspace_index(),
        };
        const blip = this._createBlip(data);
        blip.isNew = true;
        this._blips.push(blip);
        this._syncUnredirect();
        this._save();
        this._configureBlip(blip);
    }

    _newGeometry() {
        const [screenWidth, screenHeight] = global.display.get_size();
        let width = Math.min(this._settings.get_int('default-width'), screenWidth);
        let height = Math.min(this._settings.get_int('default-height'), screenHeight);
        let x = Math.floor((screenWidth - width) / 2);
        let y = Math.floor((screenHeight - height) / 2);
        const place = this._settings.get_string('default-position');
        if (place === 'full-screen') { x = 0; y = 0; width = screenWidth; height = screenHeight; }
        else if (place === 'last' && this._blips.length) {
            const last = this._blips.at(-1).data;
            ({x, y, width, height} = last);
        } else if (place === 'random') {
            width = Math.max(80, Math.floor(screenWidth * (0.2 + Math.random() * 0.45)));
            height = Math.max(80, Math.floor(screenHeight * (0.2 + Math.random() * 0.45)));
            x = Math.floor(Math.random() * Math.max(1, screenWidth - width));
            y = Math.floor(Math.random() * Math.max(1, screenHeight - height));
        }
        return [x, y, width, height];
    }

    _createBlip(data) {
        // The outer actor catches input, including a cursor-sized margin when partial cover counts as a click;
        // the body inside it is what you see.
        const actor = new St.Widget({reactive: true, can_focus: true});
        const body = new St.Widget({style_class: 'blip-overlay', layout_manager: new Clutter.BinLayout()});
        actor.add_child(body);
        const blip = {data, actor, body, clickCount: 0, clickTimer: 0, config: false, drag: null, grab: null};
        // Placement guides, shown only while the blip is being configured.
        blip.guides = [new St.Label({
            text: 'Hold the middle to drag · Drag edges to resize\nEnter or Ready to place · Esc to cancel',
            style: 'color: white; background-color: rgba(0, 0, 0, 0.6); padding: 6px 10px; border-radius: 12px; text-align: center;',
            x_expand: true, y_expand: true, x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER,
        })];
        const {START, END} = Clutter.ActorAlign;
        for (const x_align of [START, END]) {
            for (const y_align of [START, END]) {
                blip.guides.push(new St.Widget({style_class: 'screenshot-ui-area-selector-handle',
                    x_expand: true, y_expand: true, x_align, y_align,
                    translation_x: x_align === START ? -HANDLE_REACH : HANDLE_REACH,
                    translation_y: y_align === START ? -HANDLE_REACH : HANDLE_REACH}));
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
        this._attachBlip(blip);
        this._styleBlip(blip);
        return blip;
    }

    _stickMode() {
        const mode = this._settings.get_string('stick-mode');
        return STICK_MODES.some(([id]) => id === mode) ? mode : 'ultra';
    }

    _attachBlip(blip) {
        // Blips being placed float on top so they stay visible whatever their mode.
        const layer = blip.config ? 'ultra' : this._stickMode();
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

    _styleBlip(blip) {
        const {data, actor, body} = blip;
        // A hotspot anywhere in this margin means part of the cursor overlaps the blip.
        let [left, top, right, bottom] = [0, 0, 0, 0];
        if (this._settings.get_string('click-area') === 'partial' && !blip.config && this._spriteGeometry) {
            const [hotX, hotY, width, height] = this._spriteGeometry;
            [left, top, right, bottom] = [width - hotX, height - hotY, hotX, hotY];
        }
        actor.set_position(data.x - left, data.y - top);
        actor.set_size(data.width + left + right, data.height + top + bottom);
        body.set_position(left, top);
        body.set_size(data.width, data.height);
        const radius = this._settings.get_int('corner-radius');
        // Ease the tint so most of the slider is spent on the dark end; the top is still solid black.
        const background = data.mode === 'color' ? cssColor(data.color) : `rgba(0, 0, 0, ${1 - (1 - data.tint) ** 2})`;
        body.set_style(`background-color: ${background}; border-radius: ${radius}px;` +
            (blip.config ? ' border: 2px solid white;' : ''));
        for (const guide of blip.guides)
            guide.visible = blip.config;
        blip.ready.visible = blip.config;
        if (blip.config) {
            const [, readyWidth] = blip.ready.get_preferred_width(-1);
            const [, readyHeight] = blip.ready.get_preferred_height(readyWidth);
            // Above the top edge, or just inside it when the blip touches the top of the screen.
            const above = data.y - readyHeight - READY_GAP - HANDLE_REACH >= 0;
            blip.ready.set_position(Math.floor(left + (data.width - readyWidth) / 2),
                above ? top - readyHeight - READY_GAP - HANDLE_REACH : top + HANDLE_SIZE + READY_GAP);
        }
    }

    _destroyBlip(blip) {
        this._releaseGrab(blip);
        if (blip.clickTimer)
            GLib.Source.remove(blip.clickTimer);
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
        blip.drag = {x, y, startX: data.x, startY: data.y,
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

    _zoneAt(blip, x, y) {
        const {data} = blip;
        if (x < data.x - HANDLE_REACH || y < data.y - HANDLE_REACH ||
            x >= data.x + data.width + HANDLE_REACH || y >= data.y + data.height + HANDLE_REACH)
            return null;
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
                blip.data.width = Math.max(80, blip.drag.startW + dx);
            if (blip.drag.left) {
                const width = Math.max(80, blip.drag.startW - dx);
                blip.data.x = blip.drag.startX + blip.drag.startW - width;
                blip.data.width = width;
            }
            if (blip.drag.bottom)
                blip.data.height = Math.max(80, blip.drag.startH + dy);
            if (blip.drag.top) {
                const height = Math.max(80, blip.drag.startH - dy);
                blip.data.y = blip.drag.startY + blip.drag.startH - height;
                blip.data.height = height;
            }
        } else {
            blip.data.x = blip.drag.startX + dx;
            blip.data.y = blip.drag.startY + dy;
        }
        this._styleBlip(blip);
        return Clutter.EVENT_STOP;
    }

    _pointerUp(blip, event) {
        blip.drag = null;
        const [x, y] = event.get_coords();
        if (blip.config) {
            const readyClicked = blip.readyPressed && this._overReady(blip, x, y);
            blip.readyPressed = false;
            if (readyClicked && event.get_button() === 1)
                this._commitConfig(blip);
            else
                blip.actor.set_cursor_type(this._hoverCursor(blip, x, y));
            return Clutter.EVENT_STOP;
        }
        if (event.get_button() !== 1)
            return Clutter.EVENT_STOP;
        if (this._settings.get_string('click-area') === 'full' && !this._cursorInside(blip, x, y)) {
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
        const count = blip.clickCount;
        if (count >= this._settings.get_int('configure-clicks')) {
            blip.clickCount = 0;
            this._configureBlip(blip);
        } else {
            blip.clickTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT,
                this._settings.get_int('click-timeout'), () => {
                    const shouldRemove = blip.clickCount >= this._settings.get_int('remove-clicks');
                    blip.clickCount = 0;
                    blip.clickTimer = 0;
                    if (shouldRemove)
                        this._removeBlip(blip);
                    return GLib.SOURCE_REMOVE;
                });
        }
    }

    _configureBlip(blip) {
        if (!blip || blip.config)
            return;
        if (blip.clickTimer) {
            GLib.Source.remove(blip.clickTimer);
            blip.clickTimer = 0;
        }
        blip.clickCount = 0;
        blip.config = true;
        blip.beforeConfig = {...blip.data};
        this._attachBlip(blip);
        // A modal grab delivers keys and drags that leave the blip to it.
        blip.grab = Main.pushModal(blip.actor, {actionMode: Shell.ActionMode.POPUP});
        blip.actor.grab_key_focus();
        const [x, y] = global.get_pointer();
        blip.actor.set_cursor_type(this._hoverCursor(blip, x, y));
        this._styleBlip(blip);
        this._syncPointer();
        this._showHint(blip.isNew
            ? 'Placing blip · Enter or Ready to place · Esc to cancel'
            : 'Moving blip · Enter or Ready to place · Esc to undo');
    }

    _commitConfig(blip) {
        this._releaseGrab(blip);
        blip.config = false;
        blip.drag = null;
        blip.isNew = false;
        blip.data.workspace = global.workspace_manager.get_active_workspace_index();
        this._attachBlip(blip);
        this._styleBlip(blip);
        this._save();
        this._syncPointer();
        this._showHint(`Blip placed · ${this._gestureHint()}`);
    }

    _cancelConfig(blip) {
        this._releaseGrab(blip);
        blip.config = false;
        blip.drag = null;
        if (blip.isNew) {
            this._removeBlip(blip, 'Blip discarded');
            return;
        }
        blip.data = blip.beforeConfig;
        this._attachBlip(blip);
        this._styleBlip(blip);
        this._syncPointer();
        this._showHint(`Blip unchanged · ${this._gestureHint()}`);
    }

    _releaseGrab(blip) {
        blip.actor.set_cursor_type(Clutter.CursorType.INHERIT);
        if (!blip.grab)
            return;
        Main.popModal(blip.grab);
        blip.grab = null;
    }

    _syncPointer(x, y) {
        if (x === undefined)
            [x, y] = global.get_pointer();
        if (this._cursorTouchesBlip(x, y))
            this._hidePointer();
        else
            this._showPointer();
    }

    _cursorTouchesBlip(x, y) {
        const [left, top, width, height] = this._cursorRect(x, y);
        for (const blip of this._blips) {
            if (blip.config || !blip.actor.is_mapped())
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

    _removeBlip(blip, hint = `Blip removed${this._addHint()}`) {
        const index = this._blips.indexOf(blip);
        if (index < 0) return;
        this._blips.splice(index, 1);
        this._destroyBlip(blip);
        this._syncUnredirect();
        this._save();
        this._syncPointer();
        this._showHint(hint);
    }

    _removeAll() {
        for (const blip of this._blips)
            this._destroyBlip(blip);
        this._blips = [];
        this._syncUnredirect();
        this._save();
        this._syncPointer();
        this._showHint(`All blips removed${this._addHint()}`);
    }

    _clickName(count) {
        return ['Single-click', 'Double-click', 'Triple-click'][count - 1] ?? `Click ${count} times`;
    }

    _gestureHint() {
        const remove = this._clickName(this._settings.get_int('remove-clicks'));
        const configure = this._clickName(this._settings.get_int('configure-clicks'));
        return `${remove} to remove · ${configure} to move or resize`;
    }

    _addHint() {
        const accel = this._settings.get_strv('add-shortcut')[0];
        if (!accel)
            return '';
        const label = accel.replace(/<(\w+)>/g, '$1+').replace(/\+(\w)$/, (_match, key) => `+${key.toUpperCase()}`);
        return ` · ${label} adds another`;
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
        const latest = this._blips.at(-1);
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

    _withPointerBlip(callback) {
        const [x, y] = global.get_pointer();
        const blip = this._blipAt(x, y);
        if (blip) callback(blip);
    }

    _blipAt(x, y) {
        return [...this._blips].reverse().find(({data, actor}) => actor.is_mapped() && x >= data.x && y >= data.y && x < data.x + data.width && y < data.y + data.height);
    }

    _updateIndicator() {
        if (!this._indicator) return;
        const visibility = this._settings.get_string('tray-visibility');
        this._indicator.visible = visibility === 'always' ||
            (visibility === 'with-blips' && this._blips.some(blip => !blip.isNew));
        const blip = this._settings.get_string('tray-style') === 'first' ? this._blips[0] : this._blips.at(-1);
        // Symbolic like other panel icons; it takes the blip's color only for colored blips.
        this._trayIcon.set_style(blip?.data.mode === 'color' ? `color: ${cssColor(blip.data.color)};` : null);
    }
}
