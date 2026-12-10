'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { parseCliCommands } = require('../../app/cliCommands');
const { validateIpcChannel, isSenderAllowed, registerPluginChannel, unregisterPluginChannel } = require('../../app/security/ipcValidator');
const { resolvePluginFile, fileResponse, CSP } = require('../../app/plugins/ui/protocol');
const { tmp, writePlugin, manifest } = require('./helpers/pluginFixtures');

describe('--plugin command line', () => {
	it('parses the five actions', () => {
		const p = (...a) => parseCliCommands(['teams-for-linux', ...a]);
		assert.deepStrictEqual(p('--plugin', 'list'), [{ type: 'plugin', action: 'list' }]);
		assert.deepStrictEqual(p('--plugin', 'enable', 'clock'), [{ type: 'plugin', action: 'enable', arg: 'clock' }]);
		assert.deepStrictEqual(p('--plugin=disable', 'clock'), [{ type: 'plugin', action: 'disable', arg: 'clock' }]);
		assert.deepStrictEqual(p('--plugin', 'install', '/tmp/x.zip'), [{ type: 'plugin', action: 'install', arg: '/tmp/x.zip' }]);
		assert.deepStrictEqual(p('--plugin', 'remove', 'clock'), [{ type: 'plugin', action: 'remove', arg: 'clock' }]);
	});
	it('ignores unknown actions and missing arguments, and leaves plugin flags to the plugins', () => {
		assert.deepStrictEqual(parseCliCommands(['x', '--plugin', 'rm-rf', 'a']), []);
		assert.deepStrictEqual(parseCliCommands(['x', '--plugin', 'enable']), []);
		assert.deepStrictEqual(parseCliCommands(['x', '--keep-alive', 'on', '--archive-chat', 'week']), []);
	});
});

describe('plugin IPC channels', () => {
	it('are callable only while registered, and only with a well-formed name', () => {
		const channel = 'plugin:clock:get-state';
		assert.strictEqual(validateIpcChannel(channel), false);
		registerPluginChannel(channel);
		assert.strictEqual(validateIpcChannel(channel), true);
		unregisterPluginChannel(channel);
		assert.strictEqual(validateIpcChannel(channel), false);
		for (const bad of ['plugin:Clock:x', 'plugin:clock:', 'plugin:clock', 'plugin::x', 'plugin:clock:a:b', 'servicenow:x', 'plugin:../x:y']) assert.throws(() => registerPluginChannel(bad), /bad plugin channel/, bad);
	});
	it('keeps the Plugins tab channels to app pages only', () => {
		for (const c of ['list', 'set-enabled', 'stage', 'commit', 'cancel', 'remove', 'reveal']) assert.strictEqual(isSenderAllowed(`plugin:teams2-settings:local-plugins-${c}`, { senderFrame: { url: 'https://teams.microsoft.com/' } }), false, c);
		assert.strictEqual(isSenderAllowed('plugin:teams2-settings:local-plugins-stage', { senderFrame: { url: 'plugin://clock/panel.html' } }), false);
		assert.strictEqual(isSenderAllowed('plugin:teams2-settings:local-plugins-stage', { senderFrame: { url: 'https://teams.microsoft.com/' } }), false);
	});
});

describe('plugin:// protocol', () => {
	const root = tmp();
	writePlugin(root, 'demo', manifest({ ui: 'panel.html' }), { 'panel.html': '<p>', 'ui/app.js': 'x' });
	const dir = path.join(root, 'demo');
	fs.writeFileSync(path.join(root, 'secret.txt'), 'nope');
	fs.symlinkSync(path.join(root, 'secret.txt'), path.join(dir, 'link.txt'));

	it('serves files inside the plugin folder with a strict CSP', () => {
		const f = resolvePluginFile(dir, 'demo', 'plugin://demo/ui/app.js');
		assert.strictEqual(f, fs.realpathSync(path.join(dir, 'ui', 'app.js')));
		const { headers } = fileResponse(f);
		assert.strictEqual(headers['content-security-policy'], CSP);
		assert.match(CSP, /connect-src 'none'/);
		assert.match(CSP, /default-src 'none'/);
		assert.doesNotMatch(CSP, /unsafe-inline|unsafe-eval|https?:/);
	});

	it('refuses other hosts, traversal, encoded separators, symlink escapes, directories', () => {
		for (const url of ['plugin://other/panel.html', 'plugin://demo/../secret.txt', 'plugin://demo/%2e%2e/secret.txt', 'plugin://demo/ui/..%2f..%2fsecret.txt', 'plugin://demo/link.txt', 'plugin://demo/ui', 'plugin://demo/missing.js', 'https://demo/panel.html', 'plugin://demo/a%5c..%5csecret.txt', 'junk']) {
			assert.strictEqual(resolvePluginFile(dir, 'demo', url), null, url);
		}
	});
});

describe('built-in ServiceNow plugin wiring', () => {
	it('lists every IPC channel its controller handles, so deactivate removes them all', () => {
		const source = fs.readFileSync(path.join(__dirname, '..', '..', 'app', 'plugins', 'servicenow', 'controller.js'), 'utf8');
		const handled = [...source.matchAll(/ipcMain\.handle\("(plugin:servicenow:local-[a-z-]+)"/g)].map((m) => m[1]).sort();
		const { CHANNELS } = require('../../app/plugins/servicenow/controller');
		assert.deepStrictEqual([...CHANNELS].sort(), handled);
		assert.ok(handled.length >= 14);
	});
});

describe('generic plugin channels and page tools', () => {
	const { setPluginActive } = require('../../app/security/ipcValidator');
	it('allows plugin:<id>:<name> only while that plugin is active', () => {
		assert.strictEqual(validateIpcChannel('plugin:recorder:captions'), false);
		setPluginActive('recorder', true);
		assert.strictEqual(validateIpcChannel('plugin:recorder:captions'), true);
		assert.strictEqual(validateIpcChannel('plugin:other:captions'), false);
		assert.strictEqual(validateIpcChannel('plugin:recorder:Bad'), false);
		setPluginActive('recorder', false);
		assert.strictEqual(validateIpcChannel('plugin:recorder:captions'), false);
	});
	it('keeps local-* plugin channels to the app\'s own pages', () => {
		assert.strictEqual(isSenderAllowed('plugin:recorder:local-viewer-load', { senderFrame: { url: 'https://teams.microsoft.com/' } }), false);
		assert.strictEqual(isSenderAllowed('plugin:recorder:captions', { senderFrame: { url: 'https://teams.microsoft.com/' } }), true);
	});
	it('only built-in plugins may declare config, alwaysOn and rendererTools', () => {
		const { validateManifest } = require('../../app/plugins/manifest');
		const root = tmp();
		writePlugin(root, 'demo', manifest({}), { 'a.js': 'x' });
		const raw = { ...manifest({}), rendererTools: ['a.js'], alwaysOn: true };
		assert.strictEqual(validateManifest(raw, { dir: path.join(root, 'demo') }).ok, false);
		const ok = validateManifest(raw, { dir: path.join(root, 'demo'), builtin: true });
		assert.ok(ok.ok, JSON.stringify(ok.errors));
		assert.deepStrictEqual(ok.manifest.rendererTools, ['a.js']);
	});
	it('the built-in config fragments carry every feature option and settings section', () => {
		const { fragments } = require('../../app/plugins/builtinConfig');
		const options = require('../../app/config/options');
		for (const key of ['recorder', 'servicenow', 'keepAlive', 'reminders', 'appbus', 'mcp']) assert.ok(options[key], key);
		assert.ok(options.media.fields['microphone.noiseSuppression']);
		assert.deepStrictEqual(fragments().map((f) => f.id), ['recorder', 'keepalive', 'reminders', 'appbus', 'servicenow', 'mcp', 'platform', 'microphone']);
	});
});

describe('built-in plugin folders', () => {
	it('every one under app/plugins has a valid built-in manifest', () => {
		const { readManifest } = require('../../app/plugins/manifest');
		const root = path.join(__dirname, '..', '..', 'app', 'plugins');
		const ids = [];
		for (const name of fs.readdirSync(root)) {
			if (!fs.existsSync(path.join(root, name, 'plugin.json'))) continue;
			const r = readManifest(path.join(root, name), { builtin: true });
			assert.ok(r.ok, `${name}: ${r.errors}`);
			ids.push(name);
		}
		for (const id of ['recorder', 'servicenow', 'keepalive', 'reminders', 'platform', 'microphone', 'teams2-settings']) assert.ok(ids.includes(id), id);
	});
});
