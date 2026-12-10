'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const { pickerRect, validPickerPercent, matchOutput } = require('../../app/plugins/recorder/snap/displays');
const { nativeSize, desktopCropPlan } = require('../../app/plugins/recorder/snap/geometry');
const { kwinScript, moveWithKwin, moveWithHyprland, movePicker, PICKER_TITLE } = require('../../app/plugins/recorder/snap/placement');
const { chooseBackends } = require('../../app/plugins/recorder/snap/backends');
const { grabKwinScreen } = require('../../app/plugins/recorder/snap/kwinShot');
const { OPTIONS } = require('../../app/plugins/recorder/livePanel');
const fragment = require('../../app/plugins/recorder/configFragment');

const mon = { x: 3340, y: 0, width: 3414, height: 1920 };

describe('picker window size', () => {
	it('is the percentage of the monitor, centred on it', () => {
		assert.deepStrictEqual(pickerRect(mon, 75), { x: 3340 + 426, y: 240, width: 2561, height: 1440 });
		assert.deepStrictEqual(pickerRect({ x: 0, y: 0, width: 2000, height: 1000 }, 50), { x: 500, y: 250, width: 1000, height: 500 });
	});
	it('defaults to 75 for a bad value and is null (fullscreen) at 100', () => {
		assert.deepStrictEqual(pickerRect(mon, 'x'), pickerRect(mon, 75));
		assert.deepStrictEqual(pickerRect(mon, undefined), pickerRect(mon, 75));
		assert.strictEqual(pickerRect(mon, 100), null);
	});
	it('keeps a 640x400 minimum, but never more than the monitor', () => {
		assert.deepStrictEqual(pickerRect({ x: 0, y: 0, width: 1000, height: 600 }, 30), { x: 180, y: 100, width: 640, height: 400 });
		assert.deepStrictEqual(pickerRect({ x: 10, y: 20, width: 500, height: 300 }, 30), { x: 10, y: 20, width: 500, height: 300 });
	});
	it('validates the option: integers 30 to 100', () => {
		for (const v of [30, 75, 100]) assert.ok(validPickerPercent(v) && OPTIONS.pickerSizePercent.valid(v));
		for (const v of [29, 101, 75.5, '75', null, NaN]) assert.ok(!validPickerPercent(v) && !OPTIONS.pickerSizePercent.valid(v));
		assert.strictEqual(OPTIONS.pickerSizePercent.path, 'recorder.snap.pickerSizePercent');
	});
	it('is a setting with a default, a field in the group and a live path', () => {
		const { default: defaults, fields } = fragment.options.recorder;
		assert.strictEqual(defaults.snap.pickerSizePercent, 75);
		assert.strictEqual(fields['snap.pickerSizePercent'].type, 'number');
		assert.ok(fragment.settings.livePaths.includes('recorder.snap.pickerSizePercent'));
		assert.ok(JSON.stringify(fragment.settings.sections).includes('recorder.snap.pickerSizePercent'));
	});
});

describe('native size and the desktop-grab crop', () => {
	const bounds = [{ x: 0, y: 0, width: 3340, height: 1879 }, { x: 3340, y: 0, width: 3414, height: 1920 }, { x: 6754, y: 0, width: 2845, height: 1600 }];
	it('native size is DIP size times scale factor', () => {
		assert.deepStrictEqual(nativeSize({ bounds: bounds[1], scaleFactor: 1.5 }), { width: 5121, height: 2880 });
		assert.deepStrictEqual(nativeSize({ bounds: bounds[0] }), { width: 3340, height: 1879 });
	});
	it('crops the display out of a 2x desktop grab and targets its native size', () => {
		const plan = desktopCropPlan({ bounds: bounds[0], scaleFactor: 1.15 }, bounds, { width: 19196, height: 3840 });
		assert.deepStrictEqual(plan.rect, { x: 0, y: 0, width: 6679, height: 3758 });
		assert.deepStrictEqual(plan.target, { width: 3841, height: 2161 });
	});
	it('leaves a crop alone that is already no bigger than native', () => {
		const plan = desktopCropPlan({ bounds: bounds[0], scaleFactor: 2 }, bounds, { width: 9599, height: 1920 });
		assert.strictEqual(plan.target, null);
	});
	it('matches a KWin output by origin and logical size', () => {
		const outputs = [{ name: 'DP-2', enabled: true, pos: { x: 3340, y: 0 }, size: { width: 5120, height: 2880 }, scale: 1.5 }, { name: 'DP-1', enabled: true, pos: { x: 0, y: 0 }, size: { width: 3840, height: 2160 }, scale: 1.15 }];
		assert.strictEqual(matchOutput(bounds[1], outputs).name, 'DP-2');
		assert.strictEqual(matchOutput(bounds[0], outputs).name, 'DP-1');
		assert.strictEqual(matchOutput(bounds[2], outputs), null);
	});
	it('tries the KWin screenshot interface first on KDE only, and by name', () => {
		const wl = { XDG_SESSION_TYPE: 'wayland' };
		assert.strictEqual(chooseBackends({ platform: 'linux', env: { ...wl, XDG_CURRENT_DESKTOP: 'KDE' } })[0], 'kwin');
		assert.ok(!chooseBackends({ platform: 'linux', env: { ...wl, XDG_CURRENT_DESKTOP: 'sway' } }).includes('kwin'));
		assert.deepStrictEqual(chooseBackends({ platform: 'linux', env: wl, setting: 'kwin' }), ['kwin']);
	});
	it('the kwin backend refuses a monitor kscreen-doctor does not list and passes the output name as an argument', async () => {
		const outputs = JSON.stringify({ outputs: [{ name: 'DP-1', enabled: true, pos: { x: 0, y: 0 }, size: { width: 3840, height: 2160 }, scale: 1.15 }] });
		const calls = [];
		const exec = (cmd, args, o, cb) => {
			calls.push([cmd, args]);
			if (cmd === 'kscreen-doctor') return cb(null, outputs);
			fs.writeFileSync(args.at(-1), Buffer.from('png'));
			cb(null, '');
		};
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kw-'));
		await assert.rejects(grabKwinScreen({ execFile: exec, tmpDir: tmp, bounds: bounds[1] }), /no KWin output/);
		assert.deepStrictEqual((await grabKwinScreen({ execFile: exec, tmpDir: tmp, bounds: bounds[0] })).toString(), 'png');
		const py = calls.find((c) => c[0] === 'python3');
		assert.strictEqual(py[1][2], 'DP-1');
		assert.deepStrictEqual(fs.readdirSync(tmp), []);
	});
});

describe('centred (non-fullscreen) placement', () => {
	const run = (windows, centre = true) => {
		const outputs = [{ name: 'DP-2', geometry: { x: 3340, y: 0, width: 3414, height: 1920 } }, { name: 'DP-1', geometry: { x: 0, y: 0, width: 3340, height: 1879 } }];
		const workspace = { screens: outputs, windowList: () => windows, sendClientToScreen: (w, o) => { w.output = o; } };
		vm.runInNewContext(kwinScript({ caption: PICKER_TITLE, pid: 42, name: 'x', geometry: { x: 3340, y: 0, width: 3414, height: 1920 }, centre }), { workspace, print: () => {} });
	};
	const win = (extra = {}) => ({ caption: PICKER_TITLE, pid: 42, fullScreen: true, output: { name: 'DP-1' }, frameGeometry: { x: 5, y: 5, width: 2560, height: 1440 }, ...extra });
	it('leaves fullscreen, goes to the output and sits in its middle', () => {
		const w = win();
		run([w]);
		assert.strictEqual(w.fullScreen, false);
		assert.strictEqual(w.output.name, 'DP-2');
		assert.deepStrictEqual({ ...w.frameGeometry }, { x: 3340 + 427, y: 240, width: 2560, height: 1440 });
	});
	it('still touches only its own window', () => {
		const other = win({ pid: 43 });
		run([other]);
		assert.strictEqual(other.fullScreen, true);
		assert.strictEqual(other.output.name, 'DP-1');
	});
	it('fullscreen mode is unchanged when centre is not asked for', () => {
		const w = win();
		run([w], false);
		assert.strictEqual(w.fullScreen, true);
	});
	it('hyprland: floats the window and moves it to the centre; kwin: passes centre through to the script', async () => {
		const log = [];
		const exec = (cmd, args, o, cb) => {
			log.push([cmd, ...args]);
			if (args.includes('clients')) return cb(null, JSON.stringify([{ pid: 42, title: PICKER_TITLE, address: '0xabc', floating: false, size: [2560, 1440] }]));
			if (args.includes('loadScript')) return cb(null, '9\n');
			cb(null, '');
		};
		await moveWithHyprland({ execFile: exec, pid: 42, display: { bounds: mon }, centre: true });
		assert.ok(log.some((l) => l.includes('togglefloating') && l.includes('address:0xabc')));
		assert.ok(log.some((l) => l.includes(`exact ${3340 + 427} 240,address:0xabc`)));
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kw-'));
		let seen = '';
		const kexec = (cmd, args, o, cb) => {
			if (args.includes('loadScript')) { seen = fs.readFileSync(args[3], 'utf8'); return cb(null, '9\n'); }
			cb(null, '');
		};
		await moveWithKwin({ execFile: kexec, tmpDir: tmp, pid: 42, display: { label: 'x', bounds: mon }, centre: true });
		assert.ok(seen.includes('"centre":true'));
		assert.strictEqual(await movePicker({ platform: 'linux', env: {}, execFile: kexec, tmpDir: tmp, display: { bounds: mon }, centre: true }), false);
	});
});
