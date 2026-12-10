'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const { resolveDisplay, validMonitorSpec, describeDisplays } = require('../../app/plugins/recorder/snap/displays');
const { kwinScript, moveWithKwin, moveWithHyprland, chooseMover, movePicker, PICKER_TITLE } = require('../../app/plugins/recorder/snap/placement');
const { loupeMath: L, selectionToPixels } = require('../../app/plugins/recorder/snap/geometry');
const { isTooSmall } = require('../../app/plugins/recorder/snap/pickerWindow');
const { OPTIONS } = require('../../app/plugins/recorder/livePanel');
const fragment = require('../../app/plugins/recorder/configFragment');

const D = (id, label, x, w, h) => ({ id, label, bounds: { x, y: 0, width: w, height: h } });
const displays = [D(1, 'ASUSTek PA27JCV', 3340, 3413, 1920), D(2, 'LG Electronics LG ULTRAGEAR', 6754, 2844, 1600), D(3, 'LG Electronics LG Ultra HD', 0, 3339, 1878)];
const ctx = { displays, primary: displays[2], cursorPoint: { x: 4000, y: 100 }, teamsBounds: { x: 7000, y: 50, width: 800, height: 600 } };

describe('resolveDisplay', () => {
	it('knows primary, cursor and teams', () => {
		assert.strictEqual(resolveDisplay('primary', ctx).id, 3);
		assert.strictEqual(resolveDisplay('cursor', ctx).id, 1);
		assert.strictEqual(resolveDisplay('teams', ctx).id, 2);
		assert.strictEqual(resolveDisplay(' Teams ', ctx).id, 2);
	});
	it('takes a 1-based position or a label, case-insensitive', () => {
		assert.strictEqual(resolveDisplay('2', ctx).id, 2);
		assert.strictEqual(resolveDisplay(1, ctx).id, 1);
		assert.strictEqual(resolveDisplay('lg ultra hd', ctx).id, 3);
		assert.strictEqual(resolveDisplay('PA27', ctx).id, 1);
	});
	it('falls back instead of throwing', () => {
		for (const spec of [undefined, null, '', 'nope', '9', '0', {}, 7]) assert.strictEqual(resolveDisplay(spec, ctx).id, 3, String(spec));
		assert.strictEqual(resolveDisplay('teams', { ...ctx, teamsBounds: null }).id, 1, 'no Teams window: the cursor display');
		assert.strictEqual(resolveDisplay('teams', { ...ctx, teamsBounds: { x: -9000, y: 0, width: 10, height: 10 } }).id, 1);
		assert.strictEqual(resolveDisplay('cursor', { ...ctx, cursorPoint: undefined }).id, 3);
		assert.strictEqual(resolveDisplay('cursor', { ...ctx, cursorPoint: { x: 99999, y: 0 } }).id, 2, 'outside every display: the nearest');
		assert.strictEqual(resolveDisplay('primary', { displays, cursorPoint: { x: 0, y: 0 } }).id, 1, 'no primary given: the first');
		assert.strictEqual(resolveDisplay('primary', { displays: [] }), null);
		assert.strictEqual(resolveDisplay('primary'), null);
	});
	it('validates specs and describes the choices', () => {
		for (const ok of ['primary', 'teams', 'cursor', 2, '3', 'DP-1', 'LG Ultra HD']) assert.ok(validMonitorSpec(ok), String(ok));
		for (const bad of ['', '  ', null, undefined, {}, 'a\nb', 'x'.repeat(65)]) assert.ok(!validMonitorSpec(bad), String(bad));
		const [first, , third] = describeDisplays(ctx);
		assert.strictEqual(first.value, '1');
		assert.match(first.label, /^1: ASUSTek PA27JCV 3413x1920$/);
		assert.match(third.label, /3339x1878 \(primary\)$/);
	});
});

describe('picker monitor options', () => {
	it('are in the config fragment, the settings group and the live save path', () => {
		const { default: defaults, fields: properties } = fragment.options.recorder;
		for (const key of ['pickerMonitor', 'captureMonitor']) {
			assert.ok(properties[`snap.${key}`].describe, key);
			assert.ok(JSON.stringify(fragment.settings.sections).includes(`recorder.snap.${key}`), 'in the settings group');
			assert.ok(fragment.settings.livePaths.includes(`recorder.snap.${key}`), 'applies live');
		}
		assert.strictEqual(defaults.snap.pickerMonitor, 'primary');
		assert.strictEqual(defaults.snap.captureMonitor, 'teams');
	});
	it('are validated on the main side before the live panel saves them', () => {
		assert.strictEqual(OPTIONS.pickerMonitor.path, 'recorder.snap.pickerMonitor');
		assert.strictEqual(OPTIONS.captureMonitor.path, 'recorder.snap.captureMonitor');
		assert.ok(OPTIONS.pickerMonitor.valid('primary') && OPTIONS.captureMonitor.valid('2'));
		assert.ok(!OPTIONS.pickerMonitor.valid('') && !OPTIONS.captureMonitor.valid({}) && !OPTIONS.pickerMonitor.valid('x'.repeat(200)));
	});
});

describe('KWin script', () => {
	const display = displays[2];
	const run = (windows, source = kwinScript({ caption: PICKER_TITLE, pid: 42, name: display.label, geometry: display.bounds })) => {
		const outputs = [{ name: 'DP-2', geometry: { x: 3340, y: 0, width: 3413, height: 1920 } }, { name: 'DP-1', geometry: { x: 0, y: 0, width: 3339, height: 1878 } }];
		const moved = [];
		const workspace = { screens: outputs, windowList: () => windows, sendClientToScreen: (w, o) => { moved.push([w.id, o.name]); w.output = o; } };
		vm.runInNewContext(source, { workspace, print: () => {} });
		return moved;
	};
	const win = (id, caption, pid, extra = {}) => ({ id, caption, pid, fullScreen: true, output: { name: 'DP-2' }, ...extra });

	it('is valid JavaScript with the guard values embedded as JSON', () => {
		const source = kwinScript({ caption: PICKER_TITLE, pid: 42, name: 'n', geometry: display.bounds });
		assert.doesNotThrow(() => new vm.Script(source));
		assert.ok(source.includes(JSON.stringify(PICKER_TITLE)) && source.includes('"pid":42'));
		assert.match(source, /w\.pid !== want\.pid \|\| w\.caption !== want\.caption/);
	});
	it('cannot be broken out of by a hostile caption or name', () => {
		const evil = '"});globalThis.pwned=1;// `${1}';
		const source = kwinScript({ caption: evil, pid: '7;boom()', name: evil, geometry: { x: '1);boom(', y: 0, width: 1, height: 1 } });
		assert.doesNotThrow(() => new vm.Script(source));
		const sandbox = { workspace: { screens: [], windowList: () => [] }, print: () => {} };
		vm.runInNewContext(source, sandbox);
		assert.strictEqual(sandbox.pwned, undefined);
		assert.ok(!source.includes('boom()'));
	});
	it('moves only the window with the exact caption and pid, to the matching output, exiting and re-entering fullscreen', () => {
		const target = win(1, PICKER_TITLE, 42);
		const wrongPid = win(2, PICKER_TITLE, 43);
		const wrongCaption = win(3, 'Teams', 42);
		const moved = run([wrongPid, target, wrongCaption]);
		assert.deepStrictEqual(moved, [[1, 'DP-1']]);
		assert.strictEqual(target.fullScreen, true);
		assert.strictEqual(wrongPid.output.name, 'DP-2');
		assert.strictEqual(wrongCaption.output.name, 'DP-2');
	});
	it('leaves a window alone that is already fullscreen on the target output, and does nothing without a matching output', () => {
		assert.deepStrictEqual(run([win(1, PICKER_TITLE, 42, { output: { name: 'DP-1' } })]), []);
		const source = kwinScript({ caption: PICKER_TITLE, pid: 42, name: 'x', geometry: { x: 99999, y: 0, width: 1, height: 1 } });
		assert.deepStrictEqual(run([win(1, PICKER_TITLE, 42)], source), []);
	});
});

describe('picker placement commands', () => {
	const fakeExec = (log, { fail } = {}) => (cmd, args, opts, cb) => {
		log.push([cmd, ...args]);
		assert.ok(opts.timeout > 0, 'every call has a timeout');
		if (fail && fail(cmd, args)) return cb(Object.assign(new Error('x'), { code: 1 }));
		if (args.includes('loadScript')) return cb(null, '17\n');
		if (cmd === 'hyprctl' && args.includes('clients')) return cb(null, JSON.stringify([{ pid: 1, title: PICKER_TITLE, address: '0x1' }, { pid: 42, title: PICKER_TITLE, address: '0xabc' }]));
		cb(null, '');
	};

	it('loads, runs and unloads the script over qdbus6 with no shell, and deletes the file', async () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'picker-kwin-'));
		const log = [];
		let seen = null;
		const exec = (cmd, args, opts, cb) => {
			if (args.includes('loadScript')) { seen = { file: args[3], mode: fs.statSync(args[3]).mode & 0o777, source: fs.readFileSync(args[3], 'utf8') }; }
			fakeExec(log)(cmd, args, opts, cb);
		};
		await moveWithKwin({ execFile: exec, tmpDir: tmp, pid: 42, display: displays[2] });
		assert.deepStrictEqual(log.map((l) => l.slice(0, 4).join(' ')), [`qdbus6 org.kde.KWin /Scripting loadScript`, 'qdbus6 org.kde.KWin /Scripting/Script17 run', 'qdbus6 org.kde.KWin /Scripting unloadScript']);
		assert.strictEqual(log[0][5], log[2][4], 'the plugin name loaded is the one unloaded');
		assert.strictEqual(seen.mode, 0o600);
		assert.ok(seen.source.includes('"pid":42'));
		assert.deepStrictEqual(fs.readdirSync(tmp), []);
		fs.rmSync(tmp, { recursive: true, force: true });
	});
	it('still unloads and deletes when running fails, and never throws from movePicker', async () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'picker-kwin-'));
		const log = [];
		const exec = fakeExec(log, { fail: (cmd, args) => args.includes('run') });
		const env = { XDG_SESSION_TYPE: 'wayland', XDG_CURRENT_DESKTOP: 'KDE' };
		assert.strictEqual(await movePicker({ platform: 'linux', env, execFile: exec, tmpDir: tmp, display: displays[2], pid: 42 }), false);
		assert.ok(log.some((l) => l.includes('unloadScript')));
		assert.deepStrictEqual(fs.readdirSync(tmp), []);
		assert.strictEqual(await movePicker({ platform: 'linux', env, execFile: fakeExec([], { fail: () => true }), tmpDir: tmp, display: displays[2] }), false);
		fs.rmSync(tmp, { recursive: true, force: true });
	});
	it('uses hyprctl on Hyprland: finds the window by title and pid, then moves it to the display origin', async () => {
		const log = [];
		await moveWithHyprland({ execFile: fakeExec(log), pid: 42, display: displays[1] });
		assert.deepStrictEqual(log, [['hyprctl', '-j', 'clients'], ['hyprctl', 'dispatch', 'movewindowpixel', 'exact 6754 0,address:0xabc']]);
		await assert.rejects(moveWithHyprland({ execFile: fakeExec([]), pid: 5, display: displays[1] }), /not found/);
	});
	it('picks the tool from the session and does nothing elsewhere', async () => {
		assert.strictEqual(chooseMover({ platform: 'linux', env: { XDG_SESSION_TYPE: 'wayland', XDG_CURRENT_DESKTOP: 'KDE' } }), 'kwin');
		assert.strictEqual(chooseMover({ platform: 'linux', env: { WAYLAND_DISPLAY: 'w', HYPRLAND_INSTANCE_SIGNATURE: 'x' } }), 'hyprland');
		assert.strictEqual(chooseMover({ platform: 'linux', env: { XDG_SESSION_TYPE: 'wayland', XDG_CURRENT_DESKTOP: 'GNOME' } }), null);
		assert.strictEqual(chooseMover({ platform: 'linux', env: { XDG_SESSION_TYPE: 'x11', XDG_CURRENT_DESKTOP: 'KDE' } }), null);
		assert.strictEqual(chooseMover({ platform: 'win32', env: { XDG_SESSION_TYPE: 'wayland' } }), null);
		const log = [];
		assert.strictEqual(await movePicker({ platform: 'linux', env: { XDG_SESSION_TYPE: 'x11' }, execFile: fakeExec(log), tmpDir: '/nonexistent', display: displays[0] }), false);
		assert.deepStrictEqual(log, []);
	});
	it('retries fullscreen only when the window is clearly smaller than its monitor', () => {
		assert.ok(isTooSmall({ width: 1561, height: 909 }, displays[2]));
		assert.ok(!isTooSmall({ width: 3339, height: 1878 }, displays[2]));
		assert.ok(!isTooSmall({ width: 3100, height: 1750 }, displays[2]));
		assert.ok(isTooSmall({ width: 3339, height: 1000 }, displays[2]));
	});
});

describe('magnifier math', () => {
	// A 4K grab shown in a 1000 x 562.5 frame inside a 1200 x 800 window.
	const imageSize = { width: 4000, height: 2250 };
	const frame = L.fitFrame({ width: 1200, height: 800 }, imageSize);

	it('fits the picture whole and centred', () => {
		assert.strictEqual(frame.width, 1200);
		assert.strictEqual(frame.height, 675);
		assert.strictEqual(frame.top, 62.5);
	});
	it('maps a window point to the native pixel, clamped to the picture', () => {
		assert.deepStrictEqual(L.pixelAt({ x: 0, y: 62.5 }, frame, imageSize), { x: 0, y: 0 });
		assert.deepStrictEqual(L.pixelAt({ x: 600, y: 400 }, frame, imageSize), { x: 2000, y: 1125 });
		assert.deepStrictEqual(L.pixelAt({ x: -50, y: 9999 }, frame, imageSize), { x: 0, y: 2249 });
	});
	it('a 1 DIP error is about 3.33 native pixels, and the crop starts at the pixel the magnifier showed', () => {
		const sizes = [];
		for (const px of [300, 301, 599.9, 600]) {
			const pixel = L.pixelAt({ x: px, y: 300 }, frame, imageSize);
			const rect = L.rectFromCorners(pixel, { x: pixel.x + 99, y: pixel.y + 49 });
			const sel = L.pixelRectToSelection(rect, frame, imageSize);
			const crop = selectionToPixels(sel, sel.viewport, imageSize);
			assert.deepStrictEqual(crop, rect, `crop equals the pixel rect at x=${px}`);
			assert.strictEqual(crop.x, pixel.x, 'the crop starts at the pixel under the cursor');
			sizes.push(pixel.x);
		}
		assert.ok(sizes[1] - sizes[0] >= 3 && sizes[1] - sizes[0] <= 4, `1 DIP = ${sizes[1] - sizes[0]} px`);
		// the magnifier's centre cell is that same pixel
		const pixel = L.pixelAt({ x: 301, y: 300 }, frame, imageSize);
		const view = L.loupeView(pixel, 220, 4, imageSize);
		assert.strictEqual(view.src.x + (view.cells - 1) / 2, pixel.x);
		assert.strictEqual(view.src.y + (view.cells - 1) / 2, pixel.y);
		assert.deepStrictEqual(view.centre, { x: 108, y: 108, size: 4 });
	});
	it('sizes the magnifier to an odd number of cells and clips at the picture edge', () => {
		const v = L.loupeView({ x: 0, y: 0 }, 220, 4, imageSize);
		assert.strictEqual(v.cells, 55);
		assert.strictEqual(v.canvas, 220);
		assert.deepStrictEqual(v.src, { x: 0, y: 0, width: 28, height: 28 });
		assert.deepStrictEqual(v.dst, { x: 108, y: 108, width: 112, height: 112 });
		const far = L.loupeView({ x: 3999, y: 2249 }, 220, 16, imageSize);
		assert.strictEqual(far.cells % 2, 1);
		assert.ok(far.src.x + far.src.width <= 4000 && far.src.y + far.src.height <= 2250);
	});
	it('steps zoom between 2x and 16x', () => {
		assert.strictEqual(L.stepZoom(4, 1), 6);
		assert.strictEqual(L.stepZoom(4, -1), 3);
		assert.strictEqual(L.stepZoom(2, -1), 2);
		assert.strictEqual(L.stepZoom(16, 1), 16);
		assert.strictEqual(L.stepZoom(5, 1), 8);
	});
	it('flips the magnifier near the edges and never lands on the pointer', () => {
		const win = { width: 1200, height: 800 };
		const box = { width: 224, height: 248 };
		const covers = (p, at) => p.x >= at.x && p.x <= at.x + box.width && p.y >= at.y && p.y <= at.y + box.height;
		for (const p of [{ x: 100, y: 100 }, { x: 1190, y: 100 }, { x: 100, y: 790 }, { x: 1190, y: 790 }, { x: 600, y: 400 }, { x: 0, y: 0 }]) {
			const at = L.loupePlacement(p, box, win);
			assert.ok(!covers(p, at), JSON.stringify(p));
			assert.ok(at.x >= 0 && at.y >= 0 && at.x + box.width <= win.width && at.y + box.height <= win.height);
		}
		assert.ok(L.loupePlacement({ x: 1190, y: 100 }, box, win).x < 1190, 'flipped to the left');
		assert.ok(L.loupePlacement({ x: 100, y: 790 }, box, win).y < 790, 'flipped above');
	});
	it('nudges by whole native pixels and stays on the picture', () => {
		assert.deepStrictEqual(L.nudgePixel({ x: 0, y: 5 }, -1, 10, imageSize), { x: 0, y: 15 });
		assert.deepStrictEqual(L.nudgePixel({ x: 3999, y: 2249 }, 10, 10, imageSize), { x: 3999, y: 2249 });
		assert.deepStrictEqual(L.shiftRect({ x: 3900, y: 0, width: 100, height: 50 }, 10, -5, imageSize), { x: 3900, y: 0, width: 100, height: 50 });
		assert.deepStrictEqual(L.centredRect({ x: 5, y: 5 }, 1280, 720, imageSize), { x: 0, y: 0, width: 1280, height: 720 });
		assert.deepStrictEqual(L.centredRect({ x: 2000, y: 1000 }, 5000, 100, imageSize), { x: 0, y: 950, width: 4000, height: 100 });
	});
});
