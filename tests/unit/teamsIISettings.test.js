'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const options = require('../../app/config/options');
const { buildSchema, fieldIndex, describeField, LIVE_PATHS, SECTIONS } = require('../../app/settings/schema');
const { validateChanges, mergeChanges, saveChanges, readConfigFile } = require('../../app/settings/store');
const { applyLive, classify } = require('../../app/settings/live');
const { allowedChannels, appPageOnlyChannels } = require('../../app/security/ipcValidator');

describe('settings schema', () => {
	const index = fieldIndex();

	it('maps option types to widgets', () => {
		assert.strictEqual(index.get('recorder.audio').widget, 'toggle');
		assert.strictEqual(index.get('recorder.screenshotIntervalSec').widget, 'number');
		assert.strictEqual(index.get('reminders.urgency').widget, 'select');
		assert.strictEqual(index.get('media.microphone.noiseSuppression').widget, 'select');
		assert.strictEqual(index.get('keepAlive.schedule.days').widget, 'days');
		assert.strictEqual(index.get('reminders.events').widget, 'multi');
		assert.strictEqual(index.get('servicenow.filters').widget, 'filters');
		assert.strictEqual(index.get('recorder.saveDir').widget, 'path');
	});

	it('takes choices, help text and defaults from options.js', () => {
		const f = index.get('media.microphone.noiseSuppression');
		assert.deepStrictEqual(f.choices, ['auto', 'device', 'builtin', 'off']);
		assert.strictEqual(f.describe, options.media.fields['microphone.noiseSuppression'].describe);
		assert.strictEqual(f.default, 'auto');
		assert.strictEqual(index.get('keepAlive.schedule.startHour').default, 8);
		assert.strictEqual(index.get('media.microphone.preferredDevicePattern').default, undefined);
	});

	it('resolves every field it lists against options.js', () => {
		for (const section of SECTIONS) {
			const paths = [section.toggle, ...section.groups.flatMap((g) => g.fields)].filter(Boolean);
			for (const p of paths) assert.ok(describeField(p), `${p} is missing from options.js fields`);
		}
		assert.strictEqual(buildSchema().length, SECTIONS.length);
	});

	it('covers the requested options', () => {
		const wanted = [
			'recorder.enabled', 'recorder.saveDir', 'recorder.screenshots', 'recorder.screenshotIntervalSec', 'recorder.audio',
			'recorder.captureMeetingChat', 'recorder.autoStartOnMeeting', 'recorder.weekStart', 'recorder.endGraceSec',
			'recorder.transcribe.endpoint', 'recorder.transcribe.model', 'recorder.summary.enabled', 'recorder.summary.provider',
			'recorder.summary.endpoint', 'recorder.summary.model',
			'keepAlive.enabled', 'keepAlive.startOnLaunch', 'keepAlive.schedule.days', 'keepAlive.schedule.startHour', 'keepAlive.schedule.endHour', 'keepAlive.nudgeIntervalSec',
			'reminders.enabled', 'reminders.events', 'reminders.repeatEverySec', 'reminders.maxRepeats', 'reminders.urgency', 'reminders.sound',
			'servicenow.enabled', 'servicenow.instance', 'servicenow.importFile', 'servicenow.pollSec', 'servicenow.maxTickets',
			'servicenow.thresholds.warn', 'servicenow.thresholds.critical', 'servicenow.panel.shortcut', 'servicenow.panel.reserveSpace', 'servicenow.filters',
			'media.microphone.noiseSuppression', 'media.microphone.preferredDevicePattern',
		];
		for (const p of wanted) assert.ok(index.has(p), `${p} has no editor`);
	});

	it('exposes no credential-like setting', () => {
		for (const p of index.keys()) assert.doesNotMatch(p, /password|secret|token|credential|user$|passwordCommand/i, p);
	});

	it('marks the live paths and leaves the rest as restart', () => {
		assert.strictEqual(index.get('keepAlive.enabled').apply, 'live');
		assert.strictEqual(index.get('servicenow.enabled').apply, 'restart');
		assert.strictEqual(index.get('media.microphone.noiseSuppression').apply, 'restart');
		for (const p of LIVE_PATHS) assert.ok(index.has(p), `${p} is live but not editable`);
	});
});

describe('settings validation', () => {
	it('rejects unknown and secret-bearing paths', () => {
		const { errors } = validateChanges({ 'mqtt.password': 'x', 'recorder.nope': 1, '__proto__.x': 1 });
		assert.deepStrictEqual(Object.keys(errors).sort(), ['__proto__.x', 'mqtt.password', 'recorder.nope']);
	});

	it('checks type, range and choices', () => {
		const { errors, clean } = validateChanges({
			'recorder.screenshotIntervalSec': 0,
			'keepAlive.nudgeIntervalSec': 4,
			'servicenow.pollSec': 29,
			'servicenow.maxTickets': 101,
			'reminders.urgency': 'loud',
			'recorder.audio': 'yes',
			'keepAlive.schedule.endHour': 24,
			'keepAlive.schedule.days': [],
		});
		assert.deepStrictEqual(Object.keys(errors).sort(), [
			'keepAlive.nudgeIntervalSec', 'keepAlive.schedule.days', 'recorder.audio', 'recorder.screenshotIntervalSec',
			'reminders.urgency', 'servicenow.maxTickets', 'servicenow.pollSec',
		]);
		assert.deepStrictEqual(clean, { 'keepAlive.schedule.endHour': 24 });
	});

	it('requires https for the ServiceNow instance and http(s) for endpoints', () => {
		const bad = validateChanges({ 'servicenow.instance': 'http://x.example.com', 'recorder.summary.endpoint': 'ftp://localhost' });
		assert.strictEqual(Object.keys(bad.errors).length, 2);
		const ok = validateChanges({ 'servicenow.instance': 'https://example.service-now.com', 'recorder.summary.endpoint': 'http://localhost:11434', 'servicenow.importFile': '' });
		assert.deepStrictEqual(ok.errors, {});
	});

	it('validates the device pattern as a regular expression and drops it when empty', () => {
		assert.ok(validateChanges({ 'media.microphone.preferredDevicePattern': '(' }).errors['media.microphone.preferredDevicePattern']);
		assert.strictEqual(validateChanges({ 'media.microphone.preferredDevicePattern': 'krisp|rnnoise' }).clean['media.microphone.preferredDevicePattern'], 'krisp|rnnoise');
		assert.strictEqual(validateChanges({ 'media.microphone.preferredDevicePattern': '  ' }).clean['media.microphone.preferredDevicePattern'], null);
	});

	it('normalizes days and checks filters', () => {
		assert.deepStrictEqual(validateChanges({ 'keepAlive.schedule.days': [5, 1, 1, 3] }).clean['keepAlive.schedule.days'], [1, 3, 5]);
		const good = [{ name: ' Mine ', table: 'incident', query: 'active=true', fields: ['number'] }];
		const { errors, clean } = validateChanges({ 'servicenow.filters': good });
		assert.deepStrictEqual(errors, {});
		assert.strictEqual(clean['servicenow.filters'][0].name, 'Mine');
		assert.deepStrictEqual(clean['servicenow.filters'][0].fields, ['number']);
		for (const bad of [
			[{ name: '', table: 'incident', query: '' }],
			[{ name: 'a', table: 'Incident Table', query: '' }],
			[{ name: 'a', table: 'incident', query: '' }, { name: 'A', table: 'incident', query: '' }],
			[{ name: 'a', table: 'incident', query: 5 }],
			'nope',
		]) {
			assert.ok(validateChanges({ 'servicenow.filters': bad }).errors['servicenow.filters'], JSON.stringify(bad));
		}
	});
});

describe('settings write', () => {
	let dir;
	let file;
	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), 'teams2-settings-'));
		file = path.join(dir, 'config.json');
	});
	afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

	it('merges only the changed keys and keeps unknown ones', () => {
		fs.writeFileSync(file, JSON.stringify({ url: 'https://example.invalid', recorder: { enabled: true, custom: 1 }, mqtt: { enabled: false } }));
		const result = saveChanges(file, { 'recorder.audio': true, 'keepAlive.nudgeIntervalSec': 30 });
		assert.deepStrictEqual(result.written.sort(), ['keepAlive.nudgeIntervalSec', 'recorder.audio']);
		assert.deepStrictEqual(readConfigFile(file), {
			url: 'https://example.invalid',
			recorder: { enabled: true, custom: 1, audio: true },
			mqtt: { enabled: false },
			keepAlive: { nudgeIntervalSec: 30 },
		});
	});

	it('creates the file when missing, with owner-only permissions', () => {
		saveChanges(file, { 'reminders.sound': false });
		assert.deepStrictEqual(readConfigFile(file), { reminders: { sound: false } });
		assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
	});

	it('does not touch the file when nothing changes or validation fails', () => {
		fs.writeFileSync(file, '{"recorder":{"audio":true}}');
		const before = fs.statSync(file).mtimeMs;
		assert.deepStrictEqual(saveChanges(file, { 'recorder.audio': true }).written, []);
		assert.strictEqual(saveChanges(file, { 'recorder.audio': 'x' }).ok, false);
		assert.strictEqual(fs.statSync(file).mtimeMs, before);
		assert.strictEqual(fs.readFileSync(file, 'utf8'), '{"recorder":{"audio":true}}');
	});

	it('refuses to overwrite a config.json that is not valid JSON', () => {
		fs.writeFileSync(file, '{ not json');
		assert.throws(() => saveChanges(file, { 'recorder.audio': true }), /not valid JSON/);
		assert.strictEqual(fs.readFileSync(file, 'utf8'), '{ not json');
	});

	it('writes through a symlinked config.json', () => {
		const real = path.join(dir, 'real.json');
		fs.writeFileSync(real, '{}');
		fs.symlinkSync(real, file);
		saveChanges(file, { 'recorder.audio': true });
		assert.ok(fs.lstatSync(file).isSymbolicLink());
		assert.deepStrictEqual(JSON.parse(fs.readFileSync(real, 'utf8')), { recorder: { audio: true } });
		assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['config.json', 'real.json']);
	});

	it('null removes a key and prunes the parent it empties', () => {
		const out = mergeChanges({ keepAlive: { schedule: { startHour: 9 } }, other: 1 }, { 'keepAlive.schedule.startHour': null });
		assert.deepStrictEqual(out, { other: 1 });
	});

	it('refuses a parent that is not an object', () => {
		assert.throws(() => mergeChanges({ recorder: 'x' }, { 'recorder.audio': true }), /not an object/);
	});

	it('checks cross-field rules on the resulting file', () => {
		assert.ok(saveChanges(file, { 'servicenow.thresholds.warn': 20 }).errors['servicenow.thresholds.warn']);
		assert.ok(saveChanges(file, { 'keepAlive.schedule.startHour': 18 }).errors['keepAlive.schedule.endHour']);
		assert.strictEqual(fs.existsSync(file), false);
		assert.strictEqual(saveChanges(file, { 'servicenow.thresholds.warn': 20, 'servicenow.thresholds.critical': 30 }).ok, true);
	});
});

describe('settings live apply', () => {
	it('splits live from restart paths', () => {
		assert.deepStrictEqual(classify(['keepAlive.enabled', 'servicenow.pollSec']), { live: ['keepAlive.enabled'], restart: ['servicenow.pollSec'] });
	});

	it('writes live leaves into the running config and re-arms only the touched modules', () => {
		const config = { recorder: { audio: false }, keepAlive: { enabled: false, nudgeIntervalSec: 60 }, servicenow: { pollSec: 300 } };
		const calls = [];
		const modules = { recorder: { reconfigure: () => calls.push('recorder') }, keepAlive: { reconfigure: () => calls.push('keepAlive') }, reminders: { reconfigure: () => calls.push('reminders') } };
		const clean = { 'keepAlive.enabled': true, 'keepAlive.nudgeIntervalSec': null, 'servicenow.pollSec': 60 };
		const res = applyLive({ config, clean, written: Object.keys(clean), modules });
		assert.deepStrictEqual(calls, ['keepAlive']);
		assert.strictEqual(config.keepAlive.enabled, true);
		assert.strictEqual(config.keepAlive.nudgeIntervalSec, 60, 'null resets to the default');
		assert.strictEqual(config.servicenow.pollSec, 300, 'restart-only values stay as running');
		assert.deepStrictEqual(res.restart, ['servicenow.pollSec']);
	});
});

describe('settings IPC allow-list', () => {
	for (const channel of ['teams2-settings:load', 'teams2-settings:save', 'teams2-settings:restart']) {
		it(`${channel} is allowlisted and app-page only`, () => {
			assert.ok(allowedChannels.has(channel));
			assert.ok(appPageOnlyChannels.has(channel));
		});
	}

	it('the preload exposes exactly the allowlisted channels', () => {
		const src = fs.readFileSync(path.join(__dirname, '../../app/settings/ui/preload.js'), 'utf8');
		const used = [...src.matchAll(/"(teams2-settings:[a-z-]+)"/g)].map((m) => m[1]).sort();
		assert.deepStrictEqual(used, ['teams2-settings:load', 'teams2-settings:restart', 'teams2-settings:save']);
	});
});

describe('KeepAlive.reconfigure', () => {
	const KeepAlive = require('../../app/keepAlive');

	it('starts and stops the timer when keepAlive.enabled changes at runtime', () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'teams2-ka-'));
		const config = { enabled: false };
		let changes = 0;
		const ka = new KeepAlive({ config, getTarget: () => null, statusFile: path.join(dir, 'status.json'), onChange: () => { changes++; } });
		ka.initialize();
		assert.strictEqual(fs.existsSync(path.join(dir, 'status.json')), false, 'disabled: nothing armed');
		config.enabled = true;
		ka.reconfigure();
		assert.ok(fs.existsSync(path.join(dir, 'status.json')), 'enabled: armed and status written');
		ka.reconfigure();
		config.enabled = false;
		ka.reconfigure();
		assert.strictEqual(ka.handle({ action: 'on' }), 'disabled');
		assert.strictEqual(changes, 3);
		ka.dispose();
		fs.rmSync(dir, { recursive: true, force: true });
	});
});

describe('platform presets', () => {
	const { platformPresets, presetToChanges, detectPreset } = require('../../app/settings/presets');
	const { validateChanges } = require('../../app/settings/store');
	const V = '156.0.8078.109';
	const defaultUa = 'Mozilla/5.0 (X11; Linux x86_64) default';

	it('maps each preset to both options, tracking the Chromium version', () => {
		const chrome = presetToChanges('windows-chrome', V);
		assert.strictEqual(chrome['platform.chromeUserAgent'], `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${V} Safari/537.36`);
		assert.strictEqual(chrome['platform.emulateWindowsChromium'], true);
		const edge = presetToChanges('windows-edge', '157.0.1.2')['platform.chromeUserAgent'];
		assert.match(edge, /Chrome\/157\.0\.1\.2 Safari\/537\.36 Edg\/157\.0\.0\.0$/);
		assert.deepStrictEqual(presetToChanges('linux', V), { 'platform.chromeUserAgent': null, 'platform.emulateWindowsChromium': null });
		assert.deepStrictEqual(presetToChanges('custom', V), {});
	});

	it('produces changes the validator accepts', () => {
		for (const id of ['linux', 'windows-chrome', 'windows-edge']) {
			assert.deepStrictEqual(validateChanges(presetToChanges(id, V)).errors, {}, id);
		}
		assert.ok(validateChanges({ 'platform.chromeUserAgent': '' }).errors['platform.chromeUserAgent']);
	});

	it('detects the preset from current values; a stale hand-set version is custom', () => {
		const ua = presetToChanges('windows-chrome', V)['platform.chromeUserAgent'];
		assert.strictEqual(detectPreset({ ua, emulate: true, defaultUa }, V), 'windows-chrome');
		assert.strictEqual(detectPreset({ ua: presetToChanges('windows-edge', V)['platform.chromeUserAgent'], emulate: true, defaultUa }, V), 'windows-edge');
		assert.strictEqual(detectPreset({ ua: defaultUa, emulate: false, defaultUa }, V), 'linux');
		assert.strictEqual(detectPreset({ ua: ua.replace(V, '100.0.0.0'), emulate: true, defaultUa }, V), 'custom');
		assert.strictEqual(platformPresets(V).length, 4);
	});

	it('the platform fields need a restart', () => {
		assert.strictEqual(fieldIndex().get('platform.chromeUserAgent').apply, 'restart');
		assert.strictEqual(fieldIndex().get('platform.emulateWindowsChromium').apply, 'restart');
	});
});
