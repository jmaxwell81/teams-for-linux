'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Switching the built-in Meeting recorder plugin off must leave no IPC listener, shortcut, timer or tray line behind.
describe('built-in recorder plugin', () => {
	it('registers its menu, context menu and CLI flag, and removes everything on deactivate', async () => {
		const electronPath = require.resolve('electron');
		const ipc = new EventEmitter();
		ipc.handle = (c) => ipc.handles.add(c);
		ipc.removeHandler = (c) => ipc.handles.delete(c);
		ipc.handles = new Set();
		const shortcuts = new Set();
		class Notification { static isSupported() { return false; } }
		class BrowserWindow {}
		const original = require.cache[electronPath];
		require.cache[electronPath] = { id: electronPath, filename: electronPath, loaded: true, exports: { globalShortcut: { register: (k) => (shortcuts.add(k), true), unregister: (k) => shortcuts.delete(k) }, ipcMain: ipc, Notification, shell: {}, BrowserWindow } };
		const keys = Object.keys(require.cache).filter((k) => k.includes(`${path.sep}plugins${path.sep}recorder${path.sep}`) || k.includes(`${path.sep}plugins${path.sep}panelHost`));
		for (const k of keys) delete require.cache[k];
		try {
			const plugin = require('../../app/plugins/recorder/main');
			const menu = [];
			const context = [];
			const flags = new Map();
			const tray = {};
			const subscribers = [];
			const config = { recorder: { enabled: true, saveDir: fs.mkdtempSync(path.join(os.tmpdir(), 'rec-plugin-')), shortcut: 'Ctrl+Alt+R', snap: { shortcut: 'Ctrl+Alt+S' }, livePanel: { enabled: false } } };
			const ctx = {
				log: { info() {}, warn() {} },
				core: { userData: os.tmpdir(), config: () => config, getWindow: () => null, stateFile: (n) => path.join(os.tmpdir(), n), saveSettings: () => ({ ok: true }), openSettings() {}, reservedShortcuts: () => [], claimShortcuts() {}, appEvents: { on() {} } },
				ui: { menuItem: (i) => menu.push(i), contextMenuItem: (i) => context.push(i), refreshMenu() {}, text: (k, o) => { tray[k] = o.text; } },
				state: { define() {}, set() {} },
				cli: { flag: (n, fn) => flags.set(n, fn) },
				config: { subscribe: (fn) => subscribers.push(fn) },
			};
			const api = plugin.activate(ctx);
			assert.deepStrictEqual(menu.map((m) => (typeof m.label === 'function' ? m.label() : m.label)), ['Start meeting recording', 'Start a new recording (save this one)', 'Share pack for the last recording...', 'Live transcript panel', 'Screenshot', 'Meeting recordings...', 'Cancel chat archive', 'Archive this chat']);
			const shotMenu = menu[4].submenu.map((i) => i.label).filter(Boolean);
			assert.deepStrictEqual(shotMenu, ['Region...', 'Full screen', 'Teams window', 'Clipboard image', 'Choose screenshot region...']);
			assert.strictEqual(typeof menu[4].submenu.find((i) => i.label === 'Choose screenshot region...').click, 'function');
			assert.strictEqual(menu[1].visible(), false, 'no live panel entry while recorder.livePanel.enabled is off');
			assert.strictEqual(context[0].label, 'Save chat transcript');
			assert.strictEqual(context[0].visible(), true);
			assert.ok(flags.has('archive-chat'));
			assert.strictEqual(api.isInCall(), false);
			assert.ok(ipc.listenerCount('plugin:recorder:register') > 0 && ipc.handles.has('plugin:recorder:local-viewer-list'));
			assert.ok(shortcuts.has('Ctrl+Alt+R') && shortcuts.has('Ctrl+Alt+S'), 'recorder and screenshot shortcuts');
			await plugin.deactivate();
			for (const name of ipc.eventNames()) assert.strictEqual(ipc.listenerCount(name), 0, `${String(name)} still has a listener`);
			assert.strictEqual(ipc.handles.size, 0);
			assert.strictEqual(shortcuts.size, 0);
			// and it can come back without a restart
			plugin.activate(ctx);
			assert.ok(shortcuts.has('Ctrl+Alt+R'));
			await plugin.deactivate();
			assert.strictEqual(ipc.eventNames().reduce((n, e) => n + ipc.listenerCount(e), 0), 0);
		} finally {
			if (original) require.cache[electronPath] = original;
			else delete require.cache[electronPath];
			for (const k of Object.keys(require.cache).filter((x) => x.includes(`${path.sep}plugins${path.sep}recorder${path.sep}`))) delete require.cache[k];
		}
	});
});
