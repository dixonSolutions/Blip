import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export const SHORTCUTS = [
    ['add-shortcut', 'Add blip'],
    ['crack-shortcut', 'Add screen crack'],
    ['paparazzi-shortcut', 'Add paparazzi'],
    ['pixels-shortcut', 'Add dead pixels'],
    ['remove-shortcut', 'Remove under pointer'],
    ['configure-shortcut', 'Move under pointer'],
    ['clear-shortcut', 'Remove all'],
];
const CLICKS = ['Single-click', 'Double-click', 'Triple-click', 'Click 4 times', 'Click 5 times',
    'Click 6 times', 'Click 7 times', 'Click 8 times'];
const MODIFIER_KEYS = new Set([Gdk.KEY_Shift_L, Gdk.KEY_Shift_R, Gdk.KEY_Control_L, Gdk.KEY_Control_R,
    Gdk.KEY_Alt_L, Gdk.KEY_Alt_R, Gdk.KEY_Meta_L, Gdk.KEY_Meta_R, Gdk.KEY_Super_L, Gdk.KEY_Super_R,
    Gdk.KEY_Hyper_L, Gdk.KEY_Hyper_R, Gdk.KEY_ISO_Level3_Shift, Gdk.KEY_Caps_Lock]);

export default class BlipPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        this._settings = settings;
        this._window = window;
        this._settingsSignals = [];
        this._shortcutRows = new Map();
        window.set_default_size(560, 760);
        window.connect('close-request', () => {
            for (const id of this._settingsSignals)
                settings.disconnect(id);
            this._settingsSignals = [];
            return false;
        });
        const page = new Adw.PreferencesPage({title: 'Blip', icon_name: 'preferences-desktop-display-symbolic'});
        window.add(page);

        const shortcuts = new Adw.PreferencesGroup({title: 'Shortcuts', description: 'Click a shortcut to change it'});
        page.add(shortcuts);
        for (const [key, title] of SHORTCUTS)
            shortcuts.add(this._shortcutRow(key, title));

        const effects = new Adw.PreferencesGroup({title: 'Effects'});
        page.add(effects);
        const sounds = new Adw.SwitchRow({title: 'Sounds', subtitle: 'Glass shattering, foam dropping, shutter clicks and soft beeps'});
        settings.bind('sounds', sounds, 'active', Gio.SettingsBindFlags.DEFAULT);
        effects.add(sounds);

        const blip = new Adw.PreferencesGroup({title: 'Blip'});
        page.add(blip);
        blip.add(this._choice('Style', 'default-mode', ['glass', 'color'], ['Dark glass', 'Solid color']));
        const tint = this._scale('Darkness', 'default-tint');
        const color = this._colorRow('Color', 'default-color');
        const syncStyle = () => {
            const glass = settings.get_string('default-mode') === 'glass';
            tint.visible = glass;
            color.visible = !glass;
        };
        syncStyle();
        this._watch('default-mode', syncStyle);
        blip.add(tint);
        blip.add(color);
        blip.add(this._spin('Rounded corners', 'corner-radius', 0, 80));
        blip.add(this._choice('Stickiness', 'stick-mode', ['ultra', 'light', 'surface'],
            ['Over everything', 'Above windows', 'On the wallpaper'],
            'Cracks, flashes and dead pixels always stay over everything'));

        const clicks = new Adw.PreferencesGroup({title: 'Clicks'});
        page.add(clicks);
        clicks.add(this._clicks('Remove', 'remove-clicks'));
        clicks.add(this._clicks('Move or resize', 'configure-clicks'));
        const hints = new Adw.SwitchRow({title: 'Reminders', subtitle: 'A short pop-up after adding, placing or removing'});
        settings.bind('show-hints', hints, 'active', Gio.SettingsBindFlags.DEFAULT);
        clicks.add(hints);

        const advanced = new Adw.ExpanderRow({title: 'Advanced'});
        clicks.add(advanced);
        const timeout = this._spin('Double-click speed (ms)', 'click-timeout', 200, 1500, 50);
        advanced.add_row(timeout);
        advanced.add_row(this._choice('Blip clicks count when', 'click-area', ['full', 'partial'],
            ['Cursor fully inside', 'Cursor touches it']));
        const duration = this._spin('Reminder seconds', 'hint-duration', 1, 10);
        settings.bind('show-hints', duration, 'sensitive', Gio.SettingsBindFlags.GET);
        advanced.add_row(duration);
        advanced.add_row(this._choice('New effects appear', 'default-position', ['center', 'last', 'full-screen', 'random'],
            ['Centered', 'Where the last one was', 'Covering the screen', 'Anywhere']));
        advanced.add_row(this._spin('Blip width', 'default-width', 80, 10000, 20));
        advanced.add_row(this._spin('Blip height', 'default-height', 80, 10000, 20));
        advanced.add_row(this._choice('Top bar icon', 'tray-visibility', ['always', 'with-blips', 'never'],
            ['Always', 'While effects are on screen', 'Hidden']));
        advanced.add_row(this._choice('Icon color follows', 'tray-style', ['latest', 'first'], ['Latest blip', 'First blip']));
    }

    // Returns an error message, or null once the shortcut is saved.
    applyShortcut(key, accel) {
        const [parsed, keyval, modifiers] = Gtk.accelerator_parse(accel);
        if (!parsed || !keyval || !Gtk.accelerator_valid(keyval, modifiers) ||
            (modifiers === 0 && !(keyval >= Gdk.KEY_F1 && keyval <= Gdk.KEY_F35)))
            return 'Hold Super, Ctrl or Alt and press a key';
        const name = Gtk.accelerator_name(keyval, modifiers);
        const clash = SHORTCUTS.find(([other]) => other !== key &&
            this._settings.get_strv(other).some(existing => {
                const [ok, otherKeyval, otherModifiers] = Gtk.accelerator_parse(existing);
                return ok && otherKeyval === keyval && otherModifiers === modifiers;
            }));
        if (clash)
            return `Already used by “${clash[1]}”`;
        this._settings.set_strv(key, [name]);
        return null;
    }

    _shortcutRow(key, title) {
        const settings = this._settings;
        const row = new Adw.ActionRow({title, activatable: true});
        // Adw.ShortcutLabel replaces the deprecated Gtk.ShortcutLabel in libadwaita 1.8.
        const Label = Adw.ShortcutLabel ?? Gtk.ShortcutLabel;
        const label = new Label({disabled_text: 'Off', valign: Gtk.Align.CENTER});
        const reset = new Gtk.Button({icon_name: 'edit-undo-symbolic', tooltip_text: 'Reset to default',
            valign: Gtk.Align.CENTER, css_classes: ['flat', 'circular']});
        reset.connect('clicked', () => settings.reset(key));
        row.add_suffix(label);
        row.add_suffix(reset);
        const sync = () => {
            label.accelerator = settings.get_strv(key)[0] ?? '';
            reset.visible = !settings.get_value(key).equal(settings.get_default_value(key));
        };
        sync();
        this._watch(key, sync);
        row.connect('activated', () => this._captureShortcut(key, title));
        row.reset = reset;
        row.label = label;
        this._shortcutRows.set(key, row);
        return row;
    }

    _captureShortcut(key, title) {
        const dialog = new Adw.AlertDialog({heading: title, body: 'Press the new shortcut'});
        dialog.add_response('cancel', 'Cancel');
        dialog.add_response('off', 'Turn off');
        dialog.set_response_appearance('off', Adw.ResponseAppearance.DESTRUCTIVE);
        dialog.close_response = 'cancel';
        // Let Super combinations reach the dialog instead of the Shell (and Blip's own bindings).
        const surface = this._window.get_surface();
        surface?.inhibit_system_shortcuts?.(null);
        const controller = new Gtk.EventControllerKey({propagation_phase: Gtk.PropagationPhase.CAPTURE});
        controller.connect('key-pressed', (_controller, keyval, _keycode, state) => {
            const modifiers = state & Gtk.accelerator_get_default_mod_mask();
            if (MODIFIER_KEYS.has(keyval))
                return Gdk.EVENT_STOP;
            if (keyval === Gdk.KEY_Escape && !modifiers) {
                dialog.close();
                return Gdk.EVENT_STOP;
            }
            const error = this.applyShortcut(key, Gtk.accelerator_name(Gdk.keyval_to_lower(keyval), modifiers));
            if (error)
                dialog.body = error;
            else
                dialog.close();
            return Gdk.EVENT_STOP;
        });
        dialog.add_controller(controller);
        dialog.connect('response', (_dialog, response) => {
            if (response === 'off')
                this._settings.set_strv(key, []);
        });
        dialog.connect('closed', () => surface?.restore_system_shortcuts?.());
        dialog.present(this._window);
        this._captureDialog = dialog;
        return dialog;
    }

    _spin(title, key, min, max, step = 1) {
        const settings = this._settings;
        const row = new Adw.SpinRow({title, adjustment: new Gtk.Adjustment({
            lower: min, upper: max, step_increment: step, page_increment: step * 5,
        })});
        const read = () => row.set_value(settings.get_int(key));
        read();
        row.connect('notify::value', () => settings.set_int(key, Math.round(row.value)));
        this._watch(key, read);
        return row;
    }

    _clicks(title, key) {
        const settings = this._settings;
        const row = new Adw.ComboRow({title, model: Gtk.StringList.new(CLICKS)});
        const sync = () => {
            row.set_selected(settings.get_int(key) - 1);
            row.subtitle = settings.get_int('remove-clicks') === settings.get_int('configure-clicks')
                ? 'Same as the other gesture: move or resize wins' : '';
        };
        sync();
        row.connect('notify::selected', () => settings.set_int(key, row.selected + 1));
        this._watch('remove-clicks', sync);
        this._watch('configure-clicks', sync);
        return row;
    }

    _choice(title, key, ids, labels, subtitle = '') {
        const settings = this._settings;
        const row = new Adw.ComboRow({title, subtitle, model: Gtk.StringList.new(labels)});
        const sync = () => row.set_selected(Math.max(0, ids.indexOf(settings.get_string(key))));
        sync();
        row.connect('notify::selected', () => settings.set_string(key, ids[row.selected]));
        this._watch(key, sync);
        return row;
    }

    _colorRow(title, key) {
        const settings = this._settings;
        const row = new Adw.ActionRow({title});
        const button = new Gtk.ColorDialogButton({dialog: new Gtk.ColorDialog({with_alpha: true}), valign: Gtk.Align.CENTER});
        const parse = () => {
            const rgba = new Gdk.RGBA();
            if (rgba.parse(settings.get_string(key)) && !rgba.equal(button.rgba)) button.set_rgba(rgba);
        };
        parse();
        button.connect('notify::rgba', () => settings.set_string(key, button.get_rgba().to_string()));
        this._watch(key, parse);
        row.add_suffix(button);
        row.activatable_widget = button;
        return row;
    }

    _scale(title, key) {
        const row = new Adw.ActionRow({title});
        const scale = new Gtk.Scale({adjustment: new Gtk.Adjustment({lower: 0.05, upper: 1, step_increment: 0.01, page_increment: 0.1}),
            hexpand: true, valign: Gtk.Align.CENTER, width_request: 200, draw_value: false});
        this._settings.bind(key, scale.adjustment, 'value', Gio.SettingsBindFlags.DEFAULT);
        row.add_suffix(scale);
        row.scale = scale;
        return row;
    }

    _watch(key, callback) {
        this._settingsSignals.push(this._settings.connect(`changed::${key}`, callback));
    }
}
