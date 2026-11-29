// Launched by integration.js on the isolated Shell's Wayland display.
import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import System from 'system';

Gio.Resource.load('/usr/share/gnome-shell/org.gnome.Shell.Extensions.src.gresource')._register();
Gio.Resource.load('/usr/share/gnome-shell/gnome-shell-dbus-interfaces.gresource')._register();
const [, launcherBytes] = Gio.File.new_for_path('/usr/share/gnome-shell/org.gnome.Shell.Extensions').load_contents(null);
const launcher = new TextDecoder().decode(launcherBytes);
imports.package.init({name: 'gnome-shell', prefix: /prefix: '([^']+)'/.exec(launcher)[1],
    libdir: /libdir: '([^']+)'/.exec(launcher)[1]});
const project = GLib.getenv('BLIP_TEST_EXTENSION_DIR')
    ? Gio.File.new_for_path(GLib.getenv('BLIP_TEST_EXTENSION_DIR'))
    : Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const {default: Preferences} = await import(project.get_child('prefs.js').get_uri());
Adw.init();
const [, metadataBytes] = project.get_child('metadata.json').load_contents(null);
const metadata = JSON.parse(new TextDecoder().decode(metadataBytes));
metadata.dir = project;
metadata.path = project.get_path();
const prefs = new Preferences(metadata);
const settings = prefs.getSettings();
prefs.getSettings = () => settings;
const window = new Adw.PreferencesWindow();
prefs.fillPreferencesWindow(window);
window.present();

let assertions = 0;
function check(value, message) {
    if (!value)
        throw new Error(message);
    assertions++;
    console.log(`PASS: ${message}`);
}
function find(widget, title) {
    if (widget instanceof Adw.PreferencesRow && widget.title === title)
        return widget;
    for (let child = widget.get_first_child(); child; child = child.get_next_sibling()) {
        const match = find(child, title);
        if (match)
            return match;
    }
    return null;
}
function snapshot(widget, path) {
    const paintable = new Gtk.WidgetPaintable({widget});
    const shot = Gtk.Snapshot.new();
    paintable.snapshot(shot, widget.get_width(), widget.get_height());
    const node = shot.to_node();
    if (!node) {
        console.log(`SKIP screenshot ${path}: nothing rendered (${widget.get_width()}x${widget.get_height()}, mapped ${widget.get_mapped()})`);
        return;
    }
    widget.get_native().get_renderer().render_texture(node, null).save_to_png(path);
}
let pending = null;
let pendingLast = null;
const loop = new GLib.MainLoop(null, false);
let failed = false;
GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
    try {
        const groups = [];
        const collect = widget => {
            if (widget instanceof Adw.PreferencesGroup)
                groups.push(widget.title);
            for (let child = widget.get_first_child(); child; child = child.get_next_sibling())
                collect(child);
        };
        collect(window);
        check(groups[0] === 'Shortcuts', `shortcuts group comes first (${groups.join(', ')})`);
        for (const title of ['Add blip', 'Add screen crack', 'Add paparazzi', 'Add dead pixels', 'Remove under pointer', 'Move under pointer', 'Remove all'])
            check(find(window, title) instanceof Adw.ActionRow, `shortcut row "${title}" present`);
        const add = find(window, 'Add blip');
        check(add.label.accelerator === '<Super><Alt>b' && !add.reset.visible, 'default shortcut shown without reset button');
        const same = (a, b) => { const [, ka, ma] = Gtk.accelerator_parse(a ?? ''); const [, kb, mb] = Gtk.accelerator_parse(b); return ka === kb && ma === mb; };
        check(prefs.applyShortcut('add-shortcut', '<Super><Alt>n') === null && same(settings.get_strv('add-shortcut')[0], '<Super><Alt>n'), 'valid shortcut saved');
        check(same(add.label.accelerator, '<Super><Alt>n') && add.reset.visible, 'changed shortcut shows reset button');
        check(prefs.applyShortcut('add-shortcut', 'b') !== null && same(settings.get_strv('add-shortcut')[0], '<Super><Alt>n'), 'unmodified typing key rejected');
        check(prefs.applyShortcut('add-shortcut', 'not a shortcut') !== null, 'invalid shortcut rejected');
        const clash = prefs.applyShortcut('add-shortcut', '<Alt><Super>c');
        check(clash?.includes('Add screen crack') && same(settings.get_strv('add-shortcut')[0], '<Super><Alt>n'), 'conflicting shortcut rejected and named');
        check(prefs.applyShortcut('add-shortcut', 'F9') === null, 'function key alone allowed');
        add.reset.emit('clicked');
        check(settings.get_strv('add-shortcut')[0] === '<Super><Alt>b' && !add.reset.visible, 'reset restores default');
        add.emit('activated');
        const dialog = prefs._captureDialog;
        check(dialog instanceof Adw.AlertDialog, 'clicking a shortcut opens the capture dialog');
        dialog.emit('response', 'off');
        check(settings.get_strv('add-shortcut').length === 0 && add.label.accelerator === '', 'turn off disables the binding');
        dialog.force_close();
        settings.reset('add-shortcut');
        check(find(window, 'Sounds').active === true, 'sounds on by default');
        find(window, 'Sounds').active = false;
        check(settings.get_boolean('sounds') === false, 'sounds switch saves');
        settings.set_string('default-mode', 'glass');
        check(find(window, 'Darkness').visible && !find(window, 'Color').visible, 'glass shows darkness, hides color');
        settings.set_string('default-mode', 'color');
        check(!find(window, 'Darkness').visible && find(window, 'Color').visible, 'color shows color, hides darkness');
        settings.set_int('default-width', 820);
        check(find(window, 'Blip width').value === 820, 'width reflects external settings change');
        find(window, 'Blip height').value = 440;
        check(settings.get_int('default-height') === 440, 'height control saves changes');
        settings.set_int('remove-clicks', 3);
        settings.set_int('configure-clicks', 3);
        check(find(window, 'Remove').subtitle.length > 0, 'equal gesture counts show warning');
        settings.set_int('remove-clicks', 5);
        check(find(window, 'Remove').subtitle === '', 'different gesture counts accepted in either order');
        const artifacts = GLib.getenv('BLIP_TEST_ARTIFACT_DIR');
        if (artifacts) {
            settings.reset('default-mode');
            settings.reset('remove-clicks');
            settings.reset('sounds');
            pending = () => {
                snapshot(window, `${artifacts}/prefs.png`);
                find(window, 'Advanced').expanded = true;
            };
            pendingLast = () => {
            const scroller = (function findScroll(widget) {
                if (widget instanceof Gtk.ScrolledWindow) return widget;
                for (let child = widget.get_first_child(); child; child = child.get_next_sibling()) {
                    const match = findScroll(child);
                    if (match) return match;
                }
                return null;
            })(window);
                scroller.vadjustment.value = scroller.vadjustment.upper;
                snapshot(window, `${artifacts}/prefs-advanced.png`);
            };
        }
    } catch (error) {
        console.error(error);
        failed = true;
        loop.quit();
        return GLib.SOURCE_REMOVE;
    }
    // Give the expanded rows a moment to lay out before the last screenshot.
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, pending ? 600 : 0, () => {
        try {
            pending?.();
        } catch (error) {
            console.error(error);
        }
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, pendingLast ? 600 : 0, () => {
        try {
            pendingLast?.();
            const signalCount = prefs._settingsSignals.length;
            window.close();
            check(signalCount > 0 && prefs._settingsSignals.length === 0, 'closing preferences disconnects settings callbacks');
            settings.set_int('default-width', 900);
            console.log(`BLIP PREFERENCES PASSED (${assertions} assertions)`);
        } catch (error) {
            console.error(error);
            failed = true;
        }
        loop.quit();
        return GLib.SOURCE_REMOVE;
        });
        return GLib.SOURCE_REMOVE;
    });
    return GLib.SOURCE_REMOVE;
});
loop.run();
if (failed)
    System.exit(1);
