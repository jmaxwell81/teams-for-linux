'use strict';

// Shared fixtures for the plugin tests: temp plugin folders and a fake `deps` for the manager.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-test-'));

function manifest(over = {}) {
	return {
		id: 'demo', name: 'Demo', version: '1.0.0', apiVersion: 1, description: 'A demo plugin.',
		author: 'Test', license: 'MIT', main: 'main.js', permissions: [], ...over,
	};
}

/** Write a plugin folder; `files` maps relative path to content. */
function writePlugin(root, folder, man, files = {}) {
	const dir = path.join(root, folder);
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify(man));
	for (const [name, content] of Object.entries({ 'main.js': 'exports.activate = () => {};', ...files })) {
		fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
		fs.writeFileSync(path.join(dir, name), content);
	}
	return dir;
}

function fakePanel() {
	const panel = {
		sent: [], badges: [], disposed: false, visible: false,
		owns: (wc) => wc === panel.wc, wc: { id: 'panel-wc' },
		send: (e, d) => panel.sent.push([e, d]), setBadge: (b) => panel.badges.push(b),
		toggle: () => { panel.visible = !panel.visible; }, show() {}, hide() {}, dispose: () => { panel.disposed = true; },
	};
	return panel;
}

function fakeDeps(over = {}) {
	const logs = [];
	const log = Object.fromEntries(['debug', 'info', 'warn', 'error'].map((l) => [l, (...a) => logs.push([l, a.join(' ')])]));
	const handlers = new Map();
	const panels = [];
	const menu = { changes: 0 };
	return {
		logs, handlers, panels, menu,
		deps: {
			log, dataDir: tmp(), safeStorage: { isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'gnome_libsecret', encryptString: (s) => Buffer.from(`enc:${s}`), decryptString: (b) => b.toString().slice(4) },
			fetchImpl: async () => { throw new Error('no network in tests'); },
			ipc: { handle: (c, fn) => handlers.set(c, fn), remove: (c) => handlers.delete(c) },
			createPanel: (o) => { const p = fakePanel(); p.opts = o; panels.push(p); return p; },
			notify: () => {}, teams: { paste: async () => true, search: async () => true, focus: () => true },
			onMenuChange: () => { menu.changes++; }, core: () => ({ secret: 'core' }),
			...over,
		},
	};
}

/** A persist() that writes into a config object, like the app's does. */
function memoryConfig(initial = {}) {
	const config = structuredClone(initial);
	const set = (obj, dotted, value) => {
		const parts = dotted.split('.');
		const leaf = parts.pop();
		let node = obj;
		for (const p of parts) node = node[p] ??= {};
		if (value === null) delete node[leaf]; else node[leaf] = value;
	};
	return { config, persist: (changes) => { for (const [p, v] of Object.entries(changes)) set(config, p, v); } };
}

module.exports = { tmp, manifest, writePlugin, fakeDeps, fakePanel, memoryConfig };
