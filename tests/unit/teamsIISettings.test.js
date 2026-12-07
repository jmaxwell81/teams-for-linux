'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const options = require('../../app/config/options');
const { buildSchema, fieldIndex, describeField, LIVE_PATHS, SECTIONS } = require('../../app/plugins/teams2-settings/schema');
const { validateChanges, mergeChanges, saveChanges, readConfigFile } = require('../../app/plugins/teams2-settings/store');
const { applyLive, classify } = require('../../app/plugins/teams2-settings/live');
const { validateIpcChannel, isSenderAllowed, setPluginActive } = require('../../app/security/ipcValidator');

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
		assert.strictEqual(index.get('servicenow.pollSec').apply, 'restart');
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

	it('writes live leaves into the running config and tells the plugins which paths changed', () => {
		const config = { recorder: { audio: false }, keepAlive: { enabled: false, nudgeIntervalSec: 60 }, servicenow: { pollSec: 300 } };
		const calls = [];
		const modules = { plugins: { onConfigChanged: (paths) => calls.push(...paths) } };
		const clean = { 'keepAlive.enabled': true, 'keepAlive.nudgeIntervalSec': null, 'servicenow.pollSec': 60 };
		const res = applyLive({ config, clean, written: Object.keys(clean), modules });
		assert.deepStrictEqual(calls, ['keepAlive.enabled', 'keepAlive.nudgeIntervalSec']);
		assert.strictEqual(config.keepAlive.enabled, true);
		assert.strictEqual(config.keepAlive.nudgeIntervalSec, 60, 'null resets to the default');
		assert.strictEqual(config.servicenow.pollSec, 300, 'restart-only values stay as running');
		assert.deepStrictEqual(res.restart, ['servicenow.pollSec']);
	});
});

describe('settings IPC allow-list', () => {
	for (const channel of ['plugin:teams2-settings:local-load', 'plugin:teams2-settings:local-save', 'plugin:teams2-settings:local-restart', 'plugin:teams2-settings:local-import-monitor', 'plugin:teams2-settings:local-export-monitor', 'plugin:teams2-settings:local-test-instance']) {
		it(`${channel} is allowlisted and app-page only`, () => {
			setPluginActive('teams2-settings', true);
			assert.ok(validateIpcChannel(channel));
			assert.strictEqual(isSenderAllowed(channel, { senderFrame: { url: 'https://teams.microsoft.com/' } }), false);
		});
	}

	it('the preload exposes exactly the allowlisted channels', () => {
		const src = fs.readFileSync(path.join(__dirname, '../../app/plugins/teams2-settings/ui/preload.js'), 'utf8');
		const used = [...src.matchAll(/"(plugin:teams2-settings:local-[a-z-]+)"/g)].map((m) => m[1]).sort();
		assert.ok(used.length >= 6);
		setPluginActive('teams2-settings', true);
		for (const channel of used) assert.ok(validateIpcChannel(channel), `${channel} is not allowed`);
	});
});

describe('KeepAlive.reconfigure', () => {
	const KeepAlive = require('../../app/plugins/keepalive');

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
	const { platformPresets, presetToChanges, detectPreset } = require('../../app/plugins/platform/presets');
	const { validateChanges } = require('../../app/plugins/teams2-settings/store');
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

describe('ServiceNow instance, import/export and failure mapping', () => {
	const { parseInstanceInput, monitorToChanges, exportMonitorConfig, importMonitorConfig, resolveConfig } = require('../../app/plugins/servicenow/config');
	const { classifyFailure, ConfigError, instanceProblem } = require('../../app/plugins/servicenow/errors');
	const { probeInstance } = require('../../app/plugins/servicenow/probe');
	const { Poller } = require('../../app/plugins/servicenow/poller');

	it('normalises the instance to https://host', () => {
		assert.deepStrictEqual(parseInstanceInput('Acme.service-now.com'), { instance: 'https://acme.service-now.com' });
		assert.deepStrictEqual(parseInstanceInput(' https://acme.service-now.com/nav/ui '), { instance: 'https://acme.service-now.com' });
		assert.deepStrictEqual(parseInstanceInput('https://sn.example.org'), { instance: 'https://sn.example.org' });
		for (const bad of ['', '  ', 'http://acme.service-now.com', 'acme.example.com', 'acme', 'ftp://x', 'https://']) {
			assert.ok(parseInstanceInput(bad).error, `"${bad}" should be refused`);
		}
	});

	it('the settings validator uses it and stores the normalised form', () => {
		assert.strictEqual(validateChanges({ 'servicenow.instance': 'Acme.service-now.com' }).clean['servicenow.instance'], 'https://acme.service-now.com');
		assert.ok(validateChanges({ 'servicenow.instance': 'acme.example.com' }).errors['servicenow.instance']);
		assert.deepStrictEqual(validateChanges({ 'servicenow.instance': '' }).errors, {});
	});

	it('validates the new ServiceNow options', () => {
		const ok = validateChanges({
			'servicenow.additionalFields': ['caller_id', 'caller_id', 'a.b'],
			'servicenow.tableFields': { incident: ['caller_id'] },
			'servicenow.colors.red': '#FF0000',
			'servicenow.debug': true,
			'servicenow.filters': [{ name: 'A', table: 'incident', query: '', enabled: false, fields: ['number'], thresholds: { warn: 1, critical: 2 } }],
		});
		assert.deepStrictEqual(ok.errors, {});
		assert.deepStrictEqual(ok.clean['servicenow.additionalFields'], ['caller_id', 'a.b']);
		const bad = validateChanges({
			'servicenow.additionalFields': ['bad field'],
			'servicenow.tableFields': { 'Bad Table': [] },
			'servicenow.colors.red': 'red',
			'servicenow.filters': [{ name: 'A', table: 'incident', query: '', thresholds: { warn: 5, critical: 1 } }],
		});
		assert.strictEqual(Object.keys(bad.errors).length, 4);
	});

	it('imports the ticket monitor file and exports the same format back', () => {
		const monitor = {
			settings: { domain: 'acme.service-now.com', colors: { red: '#ff0000', yellow: '#ffff00', green: '#00ff00' }, additionalFields: ['caller_id'], tableSpecificFields: { incident: ['category'] }, refreshInterval: 5, debug: true, username: 'ignored', password: 'ignored' },
			queues: [{ id: 'a', name: 'Mine', url: 'https://acme.service-now.com/incident_list.do?sysparm_query=active%3Dtrue', link_type: 'count' }, { id: 'b', name: 'Bookmark', url: 'https://acme.service-now.com/nav', link_type: 'bookmark' }],
		};
		const { changes, filters, skipped } = monitorToChanges(monitor);
		assert.strictEqual(changes['servicenow.instance'], 'https://acme.service-now.com');
		assert.strictEqual(changes['servicenow.pollSec'], 300);
		assert.strictEqual(changes['servicenow.colors.red'], '#ff0000');
		assert.deepStrictEqual(changes['servicenow.tableFields'], { incident: ['category'] });
		assert.deepStrictEqual(filters.map((f) => [f.id, f.name, f.link_type]), [['a', 'Mine', 'count'], ['b', 'Bookmark', 'bookmark']]);
		assert.strictEqual(skipped, 0);
		assert.ok(!JSON.stringify(changes).includes('ignored'), 'credentials are never read');
		assert.deepStrictEqual(validateChanges(changes).errors, {});
		const out = exportMonitorConfig({ instance: changes['servicenow.instance'], pollSec: 300, additionalFields: ['caller_id'], tableFields: { incident: ['category'] }, colors: {}, debug: true, filters });
		assert.strictEqual(out.settings.domain, 'acme.service-now.com');
		assert.strictEqual(out.settings.refreshInterval, 5);
		assert.strictEqual(out.settings.colors.green, '#00ff00');
		assert.deepStrictEqual(importMonitorConfig(out).filters.map((f) => [f.id, f.name, f.url]), filters.map((f) => [f.id, f.name, f.url]), 'id, name and url round-trip');
	});

	it('resolves per-table fields, extra fields, colours and disabled filters', () => {
		const cfg = resolveConfig({
			instance: 'https://acme.service-now.com',
			additionalFields: ['caller_id'],
			tableFields: { incident: ['category'] },
			colors: { red: '#ff0000', green: 'nope' },
			debug: true,
			filters: [{ name: 'A', table: 'incident', query: '' }, { name: 'B', table: 'task', query: '', enabled: false }],
		});
		assert.deepStrictEqual(cfg.filters.map((f) => f.name), ['A']);
		assert.ok(cfg.filters[0].fields.includes('caller_id') && cfg.filters[0].fields.includes('category'));
		assert.deepStrictEqual(cfg.colors, { critical: '#ff0000' });
		assert.strictEqual(cfg.debug, true);
	});

	it('maps failures to an actionable state with the host only', () => {
		const dns = classifyFailure(new Error('net::ERR_NAME_NOT_RESOLVED'), 'https://typo.service-now.com');
		assert.strictEqual(dns.status, 'misconfigured');
		assert.strictEqual(dns.host, 'typo.service-now.com');
		assert.match(dns.error, /Could not find typo\.service-now\.com\. Check the instance name in settings\./);
		const cfg = classifyFailure(new ConfigError(instanceProblem('', null)), '');
		assert.strictEqual(cfg.status, 'misconfigured');
		assert.strictEqual(cfg.retry, false);
		assert.match(cfg.error, /Check the instance name in settings/);
		assert.match(instanceProblem('http://x', null), /not a valid https address/);
		const other = classifyFailure(new Error('net::ERR_CONNECTION_REFUSED'), 'https://a.service-now.com/secret/path?token=1');
		assert.strictEqual(other.status, 'unreachable');
		assert.strictEqual(other.host, 'a.service-now.com');
		assert.ok(!JSON.stringify(other).includes('secret'));
	});

	it('stops retrying a host that does not resolve, and a bad instance at once', async () => {
		const timers = [];
		const fake = { setTimeout: (fn, ms) => { timers.push(ms); return 1; }, clearTimeout() {} };
		const mk = (checkSession) => new Poller({ client: { checkSession }, filters: [], instance: 'https://typo.service-now.com', pollSec: 30, maxTickets: 5, timers: fake });
		const dns = mk(async () => { throw new Error('net::ERR_NAME_NOT_RESOLVED'); });
		for (let i = 0; i < 6; i++) await dns.refresh();
		assert.strictEqual(timers.length, 4, 'four retries scheduled, the fifth failure stops');
		assert.ok(timers.every((ms) => ms >= 60000), 'never faster than once a minute');
		assert.strictEqual(dns.state.status, 'misconfigured');
		assert.match(dns.state.error, /Stopped retrying/);
		const before = timers.length;
		const bad = mk(async () => { throw new ConfigError('The ServiceNow instance is not set. Check the instance name in settings.'); });
		await bad.refresh();
		assert.strictEqual(timers.length, before, 'a config error is not rescheduled');
		await dns.refresh({ force: true });
		assert.strictEqual(timers.length, before + 1, 'Retry starts the cycle again');
	});

	it('probes without credentials and treats 401 as reachable', async () => {
		let init;
		const r401 = await probeInstance('acme.service-now.com', async (url, i) => { init = { url, ...i }; return { status: 401 }; });
		assert.ok(r401.ok);
		assert.strictEqual(init.credentials, 'omit');
		assert.strictEqual(init.method, 'GET');
		assert.ok(init.url.startsWith('https://acme.service-now.com/api/now/table/sys_user'));
		assert.ok(!init.headers.Authorization && !init.headers.Cookie);
		const dns = await probeInstance('acme.service-now.com', async () => { throw new Error('net::ERR_NAME_NOT_RESOLVED'); });
		assert.strictEqual(dns.ok, false);
		assert.match(dns.message, /Check the instance name in settings/);
		assert.strictEqual((await probeInstance('nope.example.com', async () => ({ status: 200 }))).ok, false);
		assert.strictEqual((await probeInstance('acme.service-now.com', async () => ({ status: 500 }))).ok, true, 'any HTTP answer means the host is reachable');
	});
});
