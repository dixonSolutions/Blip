import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GLibUnix from 'gi://GLibUnix';

const [fileTemplate, readyPath] = ARGV;
if (!fileTemplate || !readyPath)
    throw new Error('Usage: record-screen.js FILE_TEMPLATE READY_FILE');

const bus = Gio.bus_get_sync(Gio.BusType.SESSION, null);
const screencastPath = '/org/gnome/Shell/Screencast';
const screencastInterface = 'org.gnome.Shell.Screencast';
const options = new GLib.Variant('a{sv}', {
    framerate: new GLib.Variant('i', 24),
    'draw-cursor': new GLib.Variant('b', false),
});
const startReply = bus.call_sync(
    'org.gnome.Shell.Screencast',
    screencastPath,
    screencastInterface,
    'Screencast',
    GLib.Variant.new_tuple([
        new GLib.Variant('s', fileTemplate),
        options,
    ]),
    new GLib.VariantType('(bs)'),
    Gio.DBusCallFlags.NONE,
    -1,
    null);
const [started, filename] = startReply.deep_unpack();
if (!started)
    throw new Error(`GNOME Screencast refused to record ${fileTemplate}`);

GLib.file_set_contents(readyPath, filename);
const loop = new GLib.MainLoop(null, false);
let stopping = false;

function stopRecording() {
    if (stopping)
        return GLib.SOURCE_REMOVE;
    stopping = true;
    try {
        bus.call_sync(
            'org.gnome.Shell.Screencast',
            screencastPath,
            screencastInterface,
            'StopScreencast',
            null,
            new GLib.VariantType('(b)'),
            Gio.DBusCallFlags.NONE,
            10000,
            null);
    } catch (error) {
        printerr(`Could not stop GNOME Screencast cleanly: ${error.message}`);
    }
    loop.quit();
    return GLib.SOURCE_REMOVE;
}

GLibUnix.signal_add(GLib.PRIORITY_DEFAULT, 2, stopRecording);
GLibUnix.signal_add(GLib.PRIORITY_DEFAULT, 15, stopRecording);
loop.run();
