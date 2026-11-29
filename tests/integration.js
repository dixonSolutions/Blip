// Run inside a real GNOME Shell with tests/run.sh.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

let assertions = 0;
function check(condition, message) {
    if (!condition)
        throw new Error(message);
    assertions++;
    console.log(`PASS: ${message}`);
}
const settle = () => Scripting.sleep(150);

async function runTests() {
    Main.overview.hide();
    await Scripting.sleep(1000);
    // The Shell may still be loading extensions when the script starts.
    let entry = Main.extensionManager.lookup('blip@dixonSolutions');
    for (let i = 0; i < 100 && entry?.state !== 1; i++) {
        await Scripting.sleep(100);
        entry = Main.extensionManager.lookup('blip@dixonSolutions');
    }
    check(entry?.state === 1, `extension enabled (state ${entry?.state}, ${entry?.error || 'no error'})`);
    let ext = entry.stateObj;
    let settings = ext._settings;
    if (GLib.getenv('BLIP_TRACE_INPUT')) {
        global.stage.connect('captured-event', (_stage, event) => {
            if (event.type() === Clutter.EventType.BUTTON_PRESS || event.type() === Clutter.EventType.BUTTON_RELEASE)
                console.log('STAGE INPUT', event.type(), event.get_time(), event.get_coords(), String(event.get_source()), String(global.stage.get_event_actor(event)),
                    String(global.stage.get_grab_actor()), `hidden=${ext._pointerHidden}, inhibited=${ext._seat.is_unfocus_inhibited()}`);
            return Clutter.EVENT_PROPAGATE;
        });
        for (const name of ['_pointerDown', '_pointerUp']) {
            const original = ext[name].bind(ext);
            ext[name] = (blip, event) => {
                console.log('INPUT', name, event.get_time(), event.get_button(), event.get_coords(),
                    `config=${blip.config}, clicks=${blip.clickCount}, flags=${event.get_flags()}`);
                return original(blip, event);
            };
        }
    }

    settings.set_boolean('show-hints', false);
    settings.set_boolean('sounds', false);
    const clickTimeout = 600;
    settings.set_int('click-timeout', clickTimeout);
    ext._removeAll();
    const seat = global.stage.context.get_backend().get_default_seat();
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const move = async (x, y) => {
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
        await settle();
        // Mutter 50's virtual pointer can drop the y of an absolute move; finish the move relatively.
        const [px, py] = global.get_pointer();
        if (Math.abs(px - x) > 1 || Math.abs(py - y) > 1) {
            pointer.notify_relative_motion(GLib.get_monotonic_time(), x - px, y - py);
            await settle();
        }
    };
    const button = async down => {
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY,
            down ? Clutter.ButtonState.PRESSED : Clutter.ButtonState.RELEASED);
        await Scripting.sleep(50);
    };
    const click = async (count = 1) => {
        for (let i = 0; i < count; i++) {
            await button(true);
            await button(false);
        }
        await settle();
    };
    const key = async symbol => {
        keyboard.notify_keyval(GLib.get_monotonic_time(), symbol, Clutter.KeyState.PRESSED);
        await Scripting.sleep(30);
        keyboard.notify_keyval(GLib.get_monotonic_time(), symbol, Clutter.KeyState.RELEASED);
        await settle();
    };
    const saved = () => JSON.parse(settings.get_string('blips'));
    const add = async () => {
        ext._addBlip();
        await settle();
        return ext._blips.at(-1);
    };
    const drag = async (x, y, dx, dy) => {
        await move(x, y);
        await button(true);
        await move(x + dx, y + dy);
        await button(false);
    };

    // Exercise the actual global shortcuts through Mutter's virtual keyboard.
    const shortcut = async symbol => {
        keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Super_L, Clutter.KeyState.PRESSED);
        keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Alt_L, Clutter.KeyState.PRESSED);
        await key(symbol);
        keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Alt_L, Clutter.KeyState.RELEASED);
        keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Super_L, Clutter.KeyState.RELEASED);
        await settle();
    };
    const artifacts = GLib.getenv('BLIP_TEST_ARTIFACT_DIR');
    const shot = async name => {
        if (!artifacts)
            return;
        const stream = Gio.File.new_for_path(`${artifacts}/${name}.png`).replace(null, false, Gio.FileCreateFlags.NONE, null);
        await new Shell.Screenshot().screenshot(false, stream);
        stream.close(null);
    };
    // Sounds really play through GStreamer, into a silent sink so tests stay quiet.
    ext._sound.sink = 'fakesink sync=true';
    await shortcut(Clutter.KEY_b);
    let blip = ext._blips.at(-1);
    check(blip?.config && blip.isNew, 'add shortcut opens placement');
    check(saved().length === 0, 'draft is not saved');
    check(!ext._pointerHidden, 'cursor visible while placing');
    await key(Clutter.KEY_Escape);
    check(ext._blips.length === 0 && Main.modalCount === 0, 'Escape discards draft and releases modal grab');

    blip = await add();
    const start = {...blip.data};
    await drag(start.x + 100, start.y + 100, 55, 35);
    check(blip.data.x === start.x + 55 && blip.data.y === start.y + 35, 'pointer drag moves overlay');
    await drag(blip.data.x + blip.data.width - 2, blip.data.y + blip.data.height - 2, 40, 20);
    check(blip.data.width === start.width + 40 && blip.data.height === start.height + 20, 'corner drag resizes overlay');
    const [rx, ry] = blip.ready.get_transformed_position();
    await move(rx + blip.ready.width / 2, ry + blip.ready.height / 2);
    await click();
    check(!blip.config && saved().length === 1, 'Ready click commits placement');
    check(Main.modalCount === 0, 'Ready releases modal grab');
    const committed = {...blip.data};

    await move(blip.data.x + 100, blip.data.y + 100);
    check(ext._pointerHidden, 'cursor disappears over overlay');
    await click(3);
    check(blip.config && !ext._pointerHidden,
        `triple click reopens placement and restores cursor (config=${blip.config}, clicks=${blip.clickCount}, hidden=${ext._pointerHidden})`);
    await drag(blip.data.x + 100, blip.data.y + 100, -30, -20);
    ext._save();
    check(saved()[0].x === committed.x, 'uncommitted movement stays out of saved data');
    await key(Clutter.KEY_Escape);
    check(blip.data.x === committed.x && blip.data.y === committed.y, 'Escape restores previous geometry');
    await move(20, 60);
    check(!ext._pointerHidden, 'cursor restored outside overlay');

    await move(blip.data.x + 100, blip.data.y + 100);
    await click(2);
    await Scripting.sleep(clickTimeout + 100);
    check(ext._blips.length === 0 && saved().length === 0, 'double click removes overlay');
    check(!ext._pointerHidden, 'removal restores cursor');

    settings.set_int('configure-clicks', 1);
    settings.set_int('remove-clicks', 3);
    blip = await add();
    await key(Clutter.KEY_Return);
    await move(blip.data.x + 100, blip.data.y + 100);
    await click();
    await Scripting.sleep(clickTimeout + 100);
    check(blip.config, 'lower configure count works when remove count is higher');
    await key(Clutter.KEY_Escape);
    await click(3);
    check(ext._blips.length === 0, 'higher remove count remains reachable');
    settings.reset('configure-clicks');
    settings.reset('remove-clicks');

    // Invalid external data must neither crash the extension nor destroy valid overlays.
    blip = await add();
    await key(Clutter.KEY_Return);
    settings.set_string('blips', '{broken');
    await settle();
    check(ext._blips.length === 1, 'invalid JSON preserves current overlays');
    settings.set_string('blips', '{}');
    await settle();
    check(ext._blips.length === 1, 'non-array JSON preserves current overlays');
    settings.set_string('blips', JSON.stringify([null, {}, {id: 'bad', x: 0, y: 0, width: -1, height: 4},
        {id: 'valid', x: 100000, y: -100000, width: 240, height: 160, color: 'bad; border: 100px solid red'},
        {id: 'valid', x: 1, y: 1, width: 20, height: 20}]));
    await settle();
    check(ext._blips.length === 1 && ext._blips[0].data.id === 'valid', 'invalid records and duplicate IDs are skipped');
    blip = ext._blips[0];
    check(blip.data.x >= 0 && blip.data.x < global.stage.width && blip.data.y >= 0, 'off-screen saved overlay recovered');
    check(!blip.body.style.includes('100px solid red') && blip.data.tint === 0.78, 'invalid styling gets safe defaults');

    settings.set_string('stick-mode', 'surface');
    await settle();
    check(blip.actor.get_parent() === Main.layoutManager._backgroundGroup, 'surface mode attaches to wallpaper');
    const workspace = global.workspace_manager.get_active_workspace();
    const other = global.workspace_manager.get_workspace_by_index(workspace.index() + 1);
    other.activate(global.get_current_time());
    await Scripting.sleep(400);
    check(!blip.actor.visible, 'surface overlay hidden on other workspace');
    workspace.activate(global.get_current_time());
    await Scripting.sleep(400);
    check(blip.actor.visible, 'surface overlay returns to original workspace');
    settings.set_string('stick-mode', 'light');
    await settle();
    check(blip.layer === 'light' && blip.actor.get_parent() === Main.uiGroup, 'light mode attaches above windows');
    await Scripting.createTestWindow({width: 900, height: 600, maximized: true});
    await Scripting.waitTestWindows();
    await Scripting.sleep(500);
    const testWindow = global.get_window_actors().map(actor => actor.meta_window)
        .find(window => window.get_window_type() === Meta.WindowType.NORMAL);
    check(Boolean(testWindow), 'real application window is mapped');
    await move(blip.data.x + 80, blip.data.y + 80);
    check(ext._pointerHidden, 'light overlay intercepts input above application');
    testWindow.make_fullscreen();
    await Scripting.sleep(500);
    check(!blip.actor.visible && !ext._pointerHidden, 'light overlay yields to fullscreen and restores stationary cursor');
    settings.set_string('stick-mode', 'ultra');
    await settle();
    check(blip.layer === 'ultra' && ext._unredirectDisabled, 'ultra mode keeps compositing enabled');
    await move(blip.data.x + 81, blip.data.y + 81);
    check(blip.actor.visible && ext._pointerHidden, 'ultra overlay intercepts input above fullscreen application');
    testWindow.unmake_fullscreen();
    await Scripting.sleep(300);
    settings.set_string('stick-mode', 'surface');
    await settle();
    check(!ext._cursorTouchesBlip(blip.data.x + 80, blip.data.y + 80), 'application covers surface overlay without hiding cursor');
    await Scripting.destroyTestWindows();
    await settle();
    settings.set_string('stick-mode', 'ultra');
    Main.overview.show();
    await Scripting.sleep(300);
    check(blip.actor.is_mapped(), 'ultra overlay remains visible in overview');
    Main.overview.hide();
    await Scripting.sleep(300);

    settings.set_string('tray-visibility', 'never');
    check(!ext._indicator.visible, 'tray can be hidden');
    settings.set_string('tray-visibility', 'with-blips');
    check(ext._indicator.visible, 'tray appears for placed overlays');
    ext._setLatest('mode', 'color');
    ext._setLatest('color', '#e53935ff');
    check(ext._trayIcon.style.includes('229, 57, 53'), 'tray follows overlay color');
    ext._syncMenu();
    check(ext._colorMenu.visible && !ext._sliderRow.visible, 'menu reflects color mode');

    await shot('overlay');
    const expected = saved();
    await move(blip.data.x + 80, blip.data.y + 80);
    check(ext._pointerHidden, 'cursor hidden before disable');
    ext.disable();
    check(!ext._pointerHidden && !ext._unredirectDisabled && Main.modalCount === 0, 'disable restores cursor, compositor and grabs');
    ext.enable();
    settings = ext._settings;
    ext._sound.sink = 'fakesink sync=true';
    check(ext._blips.length === expected.length && ext._blips[0].data.id === expected[0].id, 'saved overlays restored after re-enable');
    blip = ext._blips[0];
    ext._configureBlip(blip);
    ext.disable();
    check(Main.modalCount === 0, 'disable during placement releases modal grab');
    ext.enable();
    ext._sound.sink = 'fakesink sync=true';
    ext._removeAll();
    settings = ext._settings;
    for (const mode of ['ultra', 'light', 'surface']) {
        settings.set_string('stick-mode', mode);
        let destroyed = 0;
        for (let i = 0; i < 2; i++) {
            const overlay = await add();
            overlay.actor.connect('destroy', () => destroyed++);
            await key(Clutter.KEY_Return);
        }
        ext._removeAll();
        check(destroyed === 2 && ext._blips.length === 0 && !ext._pointerHidden,
            `remove all destroys multiple ${mode} overlays and restores cursor`);
    }

    // ---- Effects ----
    settings.set_string('stick-mode', 'ultra');
    settings.set_boolean('sounds', true);
    for (let i = 0; i < 100 && !ext._sound.ready; i++)
        await Scripting.sleep(100);
    check(ext._sound.ready, 'sound helper started GStreamer');
    const startDelay = await new Promise(resolve => {
        const begin = GLib.get_monotonic_time();
        ext._sound.play('beep', () => resolve((GLib.get_monotonic_time() - begin) / 1000));
    });
    check(startDelay < 200, `Opus sound starts playing promptly (${startDelay.toFixed(0)} ms)`);
    ext._sound.played = [];

    const monitor = Main.layoutManager.primaryMonitor;
    await move(monitor.x + 500, monitor.y + 380);
    await shortcut(Clutter.KEY_c);
    const crack = ext._blips.at(-1);
    check(crack?.data.effect === 'crack' && !crack.config && crack.data.width === monitor.width &&
        crack.data.height === monitor.height && saved().some(data => data.effect === 'crack'),
    'crack covers the whole screen and is saved at once');
    check(Math.abs(monitor.x + crack.data.ix * monitor.width - (monitor.x + 500)) < 2 &&
        Math.abs(monitor.y + crack.data.iy * monitor.height - (monitor.y + 380)) < 2, 'glass breaks at the pointer');
    check(crack.layer === 'ultra' && !crack.actor.reactive && !crack.body.style, 'crack has no background and stays over everything');
    await Scripting.sleep(500);
    check(ext._sound.played.includes('shatter') && crack.art.visible && crack.crackProgress === 1, 'crack spreads with the shatter sound');
    const picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, monitor.x + 700, monitor.y + 300);
    check(!picked || !crack.actor.contains(picked), 'clicks go through the crack');
    check(!ext._pointerHidden, 'cursor stays visible over a crack');
    // A small control blip sits at the impact and takes the effect's clicks.
    const controlAt = blip => ext._controlCenter(blip).map(Math.round);
    let [cx, cy] = controlAt(crack);
    const onControl = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, cx, cy);
    check(crack.control?.is_mapped() && onControl === crack.control, 'crack has a clickable control blip at the impact');
    await shot('crack');
    await move(cx, cy);
    await click(3);
    check(crack.config && Main.modalCount === 1, 'triple-click on the control blip starts moving the crack');
    const startIx = crack.data.ix;
    await drag(cx, cy, 120, 60);
    await key(Clutter.KEY_Return);
    check(!crack.config && Math.abs((crack.data.ix - startIx) * monitor.width - 120) < 2 &&
        Math.abs(saved().find(data => data.id === crack.data.id).ix - crack.data.ix) < 1e-6 && !crack.actor.reactive,
    'dragging the control blip moves the crack, Enter saves it and clicks pass through again');
    [cx, cy] = controlAt(crack);
    await move(cx, cy);
    await click(2);
    await Scripting.sleep(clickTimeout + 100);
    check(!ext._blips.includes(crack) && ext._sound.played.at(-1) === 'poof', 'double-click on the control blip removes the crack with a poof');

    await shortcut(Clutter.KEY_p);
    const paparazzi = ext._blips.at(-1);
    check(paparazzi?.data.effect === 'paparazzi' && !paparazzi.config && paparazzi.data.width === monitor.width &&
        !paparazzi.actor.reactive && paparazzi.layer === 'ultra' && !paparazzi.body.style,
    'paparazzi covers the screen at once, with no background, over everything');
    await Scripting.sleep(230);
    check(ext._sound.played.includes('shutter') && paparazzi.timeline && paparazzi.flashes.length >= 2,
        `flashes fire with the shutter clicks (${paparazzi.flashes.length} so far)`);
    await shot('paparazzi');
    await Scripting.sleep(1600);
    check(!paparazzi.timeline && paparazzi.burstTimer > 0, 'burst ends and the next one is scheduled');
    [cx, cy] = controlAt(paparazzi);
    await move(cx + 200 < monitor.x + monitor.width ? cx + 200 : cx - 200, cy);
    await shortcut(Clutter.KEY_BackSpace);
    await Scripting.sleep(100);
    check(!ext._blips.includes(paparazzi) && ext._sound.played.at(-1) === 'poof', 'remove shortcut removes paparazzi anywhere on the screen');

    ext._sound.played = [];
    await shortcut(Clutter.KEY_d);
    const pixels = ext._blips.filter(item => item.data.effect === 'pixel');
    check(pixels.length === 3 && saved().filter(data => data.effect === 'pixel').length === 3, 'dead pixels shortcut adds and saves pixels');
    await Scripting.sleep(800);
    check(ext._sound.played.filter(name => name === 'beep').length === 3 && pixels.every(pixel => pixel.body.opacity === 255),
        'each dead pixel appears with its own beep');
    settings.set_string('stick-mode', 'surface');
    await settle();
    check(pixels.every(pixel => pixel.layer === 'ultra'), 'dead pixels stay over everything in any stickiness');
    settings.set_string('stick-mode', 'ultra');
    const hit = pixel => {
        const actor = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, pixel.data.x + 1, pixel.data.y + 1);
        return Boolean(actor) && pixel.actor.contains(actor);
    };
    await Scripting.createTestWindow({width: 900, height: 600, maximized: true});
    await Scripting.waitTestWindows();
    await Scripting.sleep(500);
    const fullscreenWindow = global.get_window_actors().map(actor => actor.meta_window)
        .find(window => window.get_window_type() === Meta.WindowType.NORMAL);
    fullscreenWindow.make_fullscreen();
    await Scripting.sleep(500);
    check(pixels.every(pixel => pixel.actor.is_mapped() && hit(pixel)) && ext._unredirectDisabled,
        'dead pixels visible and clickable over a fullscreen app');
    await shot('pixels');
    // Cracks and flashes also stay over fullscreen apps and on every workspace.
    await move(monitor.x + monitor.width / 2, monitor.y + monitor.height / 2);
    await shortcut(Clutter.KEY_c);
    const fullCrack = ext._blips.at(-1);
    await shortcut(Clutter.KEY_p);
    const fullFlash = ext._blips.at(-1);
    await Scripting.sleep(400);
    check(fullCrack.data.effect === 'crack' && fullFlash.data.effect === 'paparazzi' && fullCrack.actor.is_mapped() &&
        fullFlash.actor.is_mapped() && fullCrack.crackProgress === 1, 'crack and flashes show over a fullscreen app');
    await shot('crack-fullscreen');
    const workspaces = global.workspace_manager;
    const home = workspaces.get_active_workspace_index();
    const away = workspaces.get_workspace_by_index(home + 1) ?? workspaces.append_new_workspace(false, global.get_current_time());
    away.activate(global.get_current_time());
    await Scripting.sleep(400);
    check(fullCrack.actor.is_mapped() && fullFlash.actor.is_mapped(), 'crack and flashes stay on other workspaces');
    workspaces.get_workspace_by_index(home).activate(global.get_current_time());
    await Scripting.sleep(400);
    ext._removeBlip(fullFlash);
    ext._removeBlip(fullCrack);
    // Aim a few pixels off: the tiny pixel still takes the click.
    let pixel = pixels[0];
    await move(pixel.data.x + 7, pixel.data.y - 5);
    check(!ext._pointerHidden, 'cursor stays visible over a dead pixel');
    await click(3);
    check(pixel.config && Main.modalCount === 1, 'triple-click near a dead pixel opens move');
    const pixelStart = {...pixel.data};
    // Pixels land anywhere, so drag towards the middle of the screen to stay clear of the edges.
    const dx = pixel.data.x > monitor.x + monitor.width / 2 ? -40 : 40;
    const dy = pixel.data.y > monitor.y + monitor.height / 2 ? -30 : 30;
    await drag(pixel.data.x + 1, pixel.data.y + 1, dx, dy);
    check(pixel.data.x === pixelStart.x + dx && pixel.data.width === pixelStart.width, 'dragging moves the pixel without resizing it');
    await key(Clutter.KEY_Return);
    await move(pixel.data.x - 6, pixel.data.y + 4);
    await click(2);
    await Scripting.sleep(clickTimeout + 100);
    check(!ext._blips.includes(pixel), 'double-click removes a dead pixel over a fullscreen app');
    await Scripting.destroyTestWindows();
    await settle();
    Main.overview.show();
    await Scripting.sleep(500);
    pixel = pixels[1];
    check(pixel.actor.is_mapped() && hit(pixel), 'dead pixel clickable in the overview');
    await move(pixel.data.x + 1, pixel.data.y + 1);
    await click(2);
    await Scripting.sleep(clickTimeout + 100);
    check(!ext._blips.includes(pixel), 'double-click removes a dead pixel in the overview');
    Main.overview.hide();
    await Scripting.sleep(500);
    pixel = pixels[2];
    await move(pixel.data.x + 5, pixel.data.y + 5);
    await shortcut(Clutter.KEY_BackSpace);
    check(!ext._blips.includes(pixel), 'remove shortcut catches a dead pixel near the pointer');

    settings.set_boolean('sounds', false);
    ext._sound.played = [];
    const quiet = await add();
    check(ext._sound.played.length === 0 && quiet.body.opacity === 255, 'sounds off: silent, and the blip still appears');
    await key(Clutter.KEY_Escape);
    settings.reset('sounds');
    await shortcut(Clutter.KEY_b);
    await shot('blip');
    await key(Clutter.KEY_Escape);
    ext._indicator.menu.open();
    await Scripting.sleep(400);
    await shot('menu');
    ext._indicator.menu.close();
    await shortcut(Clutter.KEY_Delete);
    check(ext._blips.length === 0, 'remove-all shortcut clears everything');
    check(Main.modalCount === 0 && !ext._pointerHidden, 'effects leave no grab or hidden cursor behind');
    const source = Gio.File.new_for_uri(import.meta.url).get_parent().get_child('preferences.js').get_path();
    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE});
    launcher.setenv('GSETTINGS_BACKEND', 'memory', true);
    launcher.setenv('BLIP_TEST_EXTENSION_DIR', ext.path, true);
    // Shell changes WAYLAND_DISPLAY to its isolated display before running this script.
    launcher.setenv('GDK_BACKEND', 'wayland', true);
    const process = launcher.spawnv(['gjs', '-m', source]);
    const [, stdout, stderr] = await new Promise((resolve, reject) => {
        process.communicate_utf8_async(null, null, (object, result) => {
            try { resolve(object.communicate_utf8_finish(result)); } catch (error) { reject(error); }
        });
    });
    console.log(stdout);
    if (stderr)
        console.log(stderr);
    check(process.get_successful() && `${stdout}${stderr}`.includes('BLIP PREFERENCES PASSED'), 'preferences controls pass in isolated GNOME session');
    console.log(`BLIP TESTS PASSED (${assertions} assertions)`);
}

export async function run() {
    try {
        await runTests();
    } catch (error) {
        const ext = Main.extensionManager.lookup('blip@dixonSolutions')?.stateObj;
        console.log('Failure state:', JSON.stringify({pointer: global.get_pointer(), pointerHidden: ext?._pointerHidden, inhibited: ext?._seat?.is_unfocus_inhibited(), modalCount: Main.modalCount,
            blips: ext?._blips.map(blip => ({data: blip.data, config: blip.config,
                ready: [blip.ready.x, blip.ready.y, blip.ready.width, blip.ready.height],
                readyPressed: blip.readyPressed, clicks: blip.clickCount, mapped: blip.actor.is_mapped(), visible: blip.actor.visible}))}));
        const artifacts = GLib.getenv('BLIP_TEST_ARTIFACT_DIR');
        if (artifacts) {
            const stream = Gio.File.new_for_path(`${artifacts}/failure.png`).replace(null, false, Gio.FileCreateFlags.NONE, null);
            await new Shell.Screenshot().screenshot(false, stream);
            stream.close(null);
        }
        throw error;
    }
}
