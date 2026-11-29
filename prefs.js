import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';
import Gdk from 'gi://Gdk';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export default class BlipPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const page = new Adw.PreferencesPage({title: 'Blip', icon_name: 'preferences-desktop-display-symbolic'});
        window.add(page);

        const behavior = new Adw.PreferencesGroup({title: 'Interaction'});
        page.add(behavior);
        behavior.add(this._clicks('Remove a blip', 'remove-clicks', settings));
        behavior.add(this._clicks('Move or resize a blip', 'configure-clicks', settings));
        const timeout = this._spin('Time between clicks (ms)', 'click-timeout', settings, 200, 1500, 50);
        timeout.subtitle = 'Clicks closer together than this count as one double- or triple-click';
        behavior.add(timeout);
        const area = this._choice('Clicks count when', 'click-area', settings,
            ['full', 'partial'], ['The whole cursor is inside the blip', 'Any part of the cursor covers the blip']);
        area.subtitle = 'Partial cover also catches clicks just outside the blip edge';
        behavior.add(area);

        const hints = new Adw.PreferencesGroup({title: 'Reminders'});
        page.add(hints);
        const showHints = new Adw.SwitchRow({title: 'Show reminders',
            subtitle: 'A small pop-up, like the volume one, when a blip is added, placed or removed'});
        settings.bind('show-hints', showHints, 'active', Gio.SettingsBindFlags.DEFAULT);
        hints.add(showHints);
        const duration = this._spin('Reminder duration (seconds)', 'hint-duration', settings, 1, 10);
        settings.bind('show-hints', duration, 'sensitive', Gio.SettingsBindFlags.GET);
        hints.add(duration);

        const shortcuts = new Adw.PreferencesGroup({title: 'Keyboard shortcuts'});
        page.add(shortcuts);
        shortcuts.add(this._shortcut('Add a blip', 'add-shortcut', settings));
        shortcuts.add(this._shortcut('Remove under pointer', 'remove-shortcut', settings));
        shortcuts.add(this._shortcut('Configure under pointer', 'configure-shortcut', settings));

        const appearance = new Adw.PreferencesGroup({title: 'Appearance and placement'});
        page.add(appearance);
        appearance.add(this._choice('New blip style', 'default-mode', settings,
            ['glass', 'color'], ['Glass', 'Color']));
        appearance.add(this._choice('New blip position', 'default-position', settings,
            ['center', 'last', 'full-screen', 'random'], ['Centered', 'Last blip', 'Whole screen', 'Random']));
        appearance.add(this._choice('Stickiness', 'stick-mode', settings,
            ['ultra', 'light', 'surface'],
            ['Ultra: over everything, everywhere', 'Light: above windows, yields to fullscreen', 'Surface: on one workspace wallpaper']));
        const tray = this._choice('Show top bar icon', 'tray-visibility', settings,
            ['always', 'with-blips', 'never'], ['Always', 'Only once a blip is placed', 'Never']);
        tray.subtitle = 'When hidden, add blips with the shortcut; settings stay in the Extensions app';
        appearance.add(tray);
        appearance.add(this._choice('Tray icon follows', 'tray-style', settings,
            ['latest', 'first'], ['Latest blip', 'First blip']));
        appearance.add(this._spin('Default width', 'default-width', settings, 80, 10000, 20));
        appearance.add(this._spin('Default height', 'default-height', settings, 80, 10000, 20));
        appearance.add(this._spin('Rounded corners (px)', 'corner-radius', settings, 0, 80));
        appearance.add(this._colorRow('Default color', 'default-color', settings));
        appearance.add(this._scale('Default glass tint', 'default-tint', settings));
    }

    _spin(title, key, settings, min, max, step = 1) {
        const row = new Adw.SpinRow({title, adjustment: new Gtk.Adjustment({
            lower: min, upper: max, step_increment: step, page_increment: step * 5,
        })});
        const read = () => row.set_value(settings.get_int(key));
        read();
        row.connect('notify::value', () => settings.set_int(key, Math.round(row.value)));
        settings.connect(`changed::${key}`, read);
        return row;
    }

    _clicks(title, key, settings) {
        const labels = ['Single-click', 'Double-click', 'Triple-click', 'Click 4 times', 'Click 5 times',
            'Click 6 times', 'Click 7 times', 'Click 8 times'];
        const row = new Adw.ComboRow({title, model: Gtk.StringList.new(labels)});
        const other = key === 'remove-clicks' ? 'configure-clicks' : 'remove-clicks';
        const sync = () => {
            row.set_selected(settings.get_int(key) - 1);
            // Equal counts make moving win; more clicks to remove than to move means removing never happens.
            const remove = settings.get_int('remove-clicks'), configure = settings.get_int('configure-clicks');
            row.subtitle = remove >= configure ? 'Remove needs fewer clicks than move or resize, or it never triggers' : '';
        };
        sync();
        row.connect('notify::selected', () => settings.set_int(key, row.selected + 1));
        settings.connect(`changed::${key}`, sync);
        settings.connect(`changed::${other}`, sync);
        return row;
    }

    _choice(title, key, settings, ids, labels) {
        const row = new Adw.ComboRow({title, model: Gtk.StringList.new(labels)});
        const sync = () => row.set_selected(Math.max(0, ids.indexOf(settings.get_string(key))));
        sync();
        row.connect('notify::selected', () => settings.set_string(key, ids[row.selected]));
        settings.connect(`changed::${key}`, sync);
        return row;
    }

    _shortcut(title, key, settings) {
        const row = new Adw.EntryRow({title});
        const read = () => row.set_text(settings.get_strv(key).join(', '));
        read();
        row.connect('apply', () => settings.set_strv(key, row.text.split(',').map(s => s.trim()).filter(Boolean)));
        settings.connect(`changed::${key}`, read);
        return row;
    }

    _colorRow(title, key, settings) {
        const row = new Adw.ActionRow({title});
        const button = new Gtk.ColorDialogButton({dialog: new Gtk.ColorDialog({with_alpha: true}), valign: Gtk.Align.CENTER});
        const parse = () => {
            const rgba = new Gdk.RGBA();
            if (rgba.parse(settings.get_string(key)) && !rgba.equal(button.rgba)) button.set_rgba(rgba);
        };
        parse();
        button.connect('notify::rgba', () => settings.set_string(key, button.get_rgba().to_string()));
        settings.connect(`changed::${key}`, parse);
        row.add_suffix(button);
        row.activatable_widget = button;
        return row;
    }

    _scale(title, key, settings) {
        const row = new Adw.SpinRow({title, adjustment: new Gtk.Adjustment({
            lower: 0.05, upper: 1, step_increment: 0.01, page_increment: 0.1,
        }), digits: 2});
        settings.bind(key, row, 'value', Gio.SettingsBindFlags.DEFAULT);
        return row;
    }
}
