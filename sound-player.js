// Blip's sound helper. The Shell starts it with `gjs -m sound-player.js <sounds dir>` so GStreamer never
// runs (or scans plugins) inside the compositor. Commands arrive on stdin, one per line:
//   play <id> <name>   play <sounds dir>/<name>.opus
//   sink <description> use another GStreamer sink, such as "fakesink sync=true"
// It answers "ready" once GStreamer is up and "started <id>" the moment a sound is playing (or has failed),
// so the Shell can start the matching animation in step. It exits when stdin closes.
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import Gst from 'gi://Gst?version=1.0';
import System from 'system';

const [dir] = System.programArgs;
let sink = 'autoaudiosink';
const loop = new GLib.MainLoop(null, false);
const output = new GioUnix.OutputStream({fd: 1, close_fd: false});
const input = new Gio.DataInputStream({base_stream: new GioUnix.InputStream({fd: 0, close_fd: false})});
const playing = new Set();

function send(line) {
    output.write_all(new TextEncoder().encode(`${line}\n`), null);
    output.flush(null);
}

function play(id, name) {
    if (!/^[\w-]+$/.test(name)) {
        send(`started ${id}`);
        return;
    }
    let pipeline;
    try {
        const path = GLib.build_filenamev([dir, `${name}.opus`]);
        pipeline = Gst.parse_launch(`filesrc location="${path.replace(/(["\\])/g, '\\$1')}" ! oggdemux ! opusdec ! ` +
            `audioconvert ! audioresample ! ${sink}`);
    } catch (e) {
        printerr(`Blip sound: ${e.message}`);
        send(`started ${id}`);
        return;
    }
    let started = false;
    const start = () => {
        if (!started)
            send(`started ${id}`);
        started = true;
    };
    const bus = pipeline.get_bus();
    const entry = {pipeline};
    const finish = () => {
        if (!playing.delete(entry))
            return;
        bus.remove_watch();
        pipeline.set_state(Gst.State.NULL);
    };
    bus.add_watch(GLib.PRIORITY_DEFAULT, (_bus, message) => {
        if (message.type === Gst.MessageType.STATE_CHANGED && message.src === pipeline) {
            if (message.parse_state_changed()[1] === Gst.State.PLAYING)
                start();
        } else if (message.type === Gst.MessageType.EOS) {
            finish();
        } else if (message.type === Gst.MessageType.ERROR) {
            printerr(`Blip sound ${name}: ${message.parse_error()[0].message}`);
            start();
            finish();
        }
        return GLib.SOURCE_CONTINUE;
    });
    playing.add(entry);
    if (pipeline.set_state(Gst.State.PLAYING) === Gst.StateChangeReturn.FAILURE) {
        start();
        finish();
    }
}

function readLine() {
    input.read_line_async(GLib.PRIORITY_DEFAULT, null, (stream, result) => {
        let line;
        try {
            [line] = stream.read_line_finish_utf8(result);
        } catch (e) {
            line = null;
        }
        if (line === null) {
            for (const entry of [...playing])
                entry.pipeline.set_state(Gst.State.NULL);
            loop.quit();
            return;
        }
        const [command, ...args] = line.trim().split(' ');
        if (command === 'play' && args.length === 2)
            play(args[0], args[1]);
        else if (command === 'sink' && args.length)
            sink = args.join(' ');
        readLine();
    });
}

Gst.init(null);
send('ready');
readLine();
loop.run();
