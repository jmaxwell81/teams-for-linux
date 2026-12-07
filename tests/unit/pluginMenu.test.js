'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert');
const { validateMenuItem, resolveMenuItems } = require('../../app/plugins/menu');
const { validateManifest } = require('../../app/plugins/manifest');
const { PluginManager } = require('../../app/plugins/manager');
const { writeStatuses, answerStatus } = require('../../app/plugins/cliStatus');
const { tmp, manifest, writePlugin, fakeDeps, memoryConfig } = require('./helpers/pluginFixtures');

describe('plugin menu items', () => {
	it('accept the template subset and reject everything else', () => {
		assert.doesNotThrow(() => validateMenuItem({ label: 'a', click() {} }));
		assert.doesNotThrow(() => validateMenuItem({ type: 'separator' }));
		assert.doesNotThrow(() => validateMenuItem({ label: () => 'x', type: 'checkbox', checked: () => true, enabled: false, visible: () => true, click() {} }));
		for (const bad of [
			{ label: 'a', click() {}, accelerator: 'Ctrl+Q' },
			{ label: 'a', click() {}, role: 'quit' },
			{ label: 'a', type: 'radio', click() {} },
			{ label: 'a' },
			{ click() {} },
			{ label: 'a', click: 'x' },
			{ label: 'a', checked: 'yes', type: 'checkbox', click() {} },
			{ label: 'a', type: 'checkbox', submenu: [{ label: 'b', click() {} }] },
			{ label: 'a', submenu: [] },
		]) assert.throws(() => validateMenuItem(bad), undefined, JSON.stringify(Object.keys(bad)));
	});

	it('bound the nesting depth and the item count', () => {
		const leaf = { label: 'l', click() {} };
		assert.doesNotThrow(() => validateMenuItem({ label: 'a', submenu: [{ label: 'b', submenu: [leaf] }] }));
		assert.throws(() => validateMenuItem({ label: 'a', submenu: [{ label: 'b', submenu: [{ label: 'c', submenu: [leaf] }] }] }), /nest/);
		assert.throws(() => validateMenuItem({ label: 'a', submenu: Array.from({ length: 31 }, () => leaf) }), /1 to 30/);
	});

	it('are evaluated each time the menu is built, and a throwing function cannot break the menu', () => {
		let on = false;
		const clicks = [];
		const items = [validateMenuItem({ label: () => (on ? 'Stop' : 'Start'), type: 'checkbox', checked: () => on, visible: () => true, click: () => clicks.push('go') }),
			validateMenuItem({ label: 'Hidden', visible: () => false, click() {} }),
			validateMenuItem({ label: () => { throw new Error('boom'); }, enabled: () => { throw new Error('boom'); }, click() { throw new Error('click'); } })];
		const warnings = [];
		let built = resolveMenuItems(items, (m) => warnings.push(m));
		assert.deepStrictEqual(built.map((i) => i.label), ['Start', '']);
		assert.strictEqual(built[0].checked, false);
		on = true;
		built = resolveMenuItems(items, () => {});
		assert.deepStrictEqual([built[0].label, built[0].checked], ['Stop', true]);
		built[0].click();
		assert.deepStrictEqual(clicks, ['go']);
		assert.doesNotThrow(() => built[1].click());
		assert.ok(warnings.length > 0);
	});

	it('drop a submenu whose items are all hidden', () => {
		const items = [validateMenuItem({ label: 'a', submenu: [{ label: 'b', visible: false, click() {} }] })];
		assert.deepStrictEqual(resolveMenuItems(items), []);
	});
});

describe('built-in-only permissions', () => {
	it('cli and core are refused in a user plugin and accepted in a built-in one', () => {
		for (const perm of ['cli', 'core']) {
			const user = validateManifest(manifest({ permissions: [perm] }), { dir: tmp(), builtin: false });
			assert.strictEqual(user.ok, false);
			assert.ok(user.errors.some((e) => e.includes('only available to built-in')));
		}
		assert.strictEqual(validateManifest(manifest({ permissions: ['cli', 'core'], main: undefined }), { dir: tmp(), builtin: true }).ok, true);
	});

	it('a user plugin never gets ctx.core or ctx.cli even if the manifest check were bypassed', async () => {
		const { createContext } = require('../../app/plugins/context');
		const f = fakeDeps();
		const rec = { id: 'demo', builtin: false, dir: tmp(), manifest: { ...manifest(), permissions: ['cli', 'core'], options: {}, network: [], networkPost: [] }, panels: [], menu: [], contextMenu: [], cliFlags: [] };
		const { ctx } = createContext(rec, { ...f.deps, core: () => ({ secret: 1 }), getConfig: () => ({}), granted: () => ['cli', 'core'] });
		assert.strictEqual(ctx.core, undefined);
		assert.strictEqual(ctx.cli, undefined);
	});
});

describe('Plugins menu, context menu and CLI through the manager', () => {
	async function boot(main) {
		const builtinDir = tmp();
		writePlugin(builtinDir, 'demo', manifest({ permissions: ['ui.tray', 'ui.contextMenu', 'cli'] }), { 'main.js': main });
		const mem = memoryConfig({ plugins: { demo: { enabled: true } } });
		const f = fakeDeps();
		const opened = [];
		const manager = new PluginManager({ builtinDir, userDir: tmp(), getConfig: () => mem.config, persist: mem.persist, deps: { ...f.deps, openSettings: (s) => opened.push(s) } });
		await manager.start();
		return { manager, f, opened, mem };
	}

	it('builds Plugins > name from the plugin items plus a generic Enabled switch and settings entry', async () => {
		const s = await boot(`let n = 0; exports.activate = (ctx) => { ctx.ui.menuItem({ label: () => 'Count ' + n, click: () => { n++; ctx.ui.refreshMenu(); } }); ctx.ui.contextMenuItem({ label: 'Ctx', click() {} }); ctx.cli.flag('demo-flag', (v) => { global.__demoFlag = v; }, { status: () => 'ok' }); };`);
		assert.strictEqual(s.manager.get('demo').state, 'active', s.manager.get('demo').error);
		let [g] = s.manager.menuGroups();
		assert.deepStrictEqual(g.items.map((i) => i.label ?? i.type), ['Count 0', 'separator', 'Enabled', 'Demo settings...']);
		g.items[0].click();
		g = s.manager.menuGroups()[0];
		assert.strictEqual(g.items[0].label, 'Count 1');
		g.items[3].click();
		assert.deepStrictEqual(s.opened, ['plugins']);
		assert.deepStrictEqual(s.manager.contextMenuItems().map((i) => i.label), ['Ctx']);
		s.manager.handleCli(['x', '--demo-flag', 'abc']);
		assert.strictEqual(global.__demoFlag, 'abc');
		assert.deepStrictEqual(s.manager.cliStatus(), { 'demo-flag': 'ok' });
		await s.manager.deactivate('demo');
		const [off] = s.manager.menuGroups();
		assert.deepStrictEqual(off.items.map((i) => i.label), ['Enabled', 'Demo settings...'], 'a switched-off built-in can be switched back on');
		assert.strictEqual(off.items[0].checked, false);
		assert.deepStrictEqual(s.manager.contextMenuItems(), []);
		assert.deepStrictEqual(s.manager.cliStatus(), {});
		s.manager.handleCli(['x', '--demo-flag', 'again']);
		assert.strictEqual(global.__demoFlag, 'abc', 'a deactivated plugin hears nothing');
	});

	it('the Enabled switch turns the plugin off and on again', async () => {
		const s = await boot('exports.activate = (ctx) => { ctx.ui.menuItem({ label: "x", click() {} }); };');
		const toggle = () => s.manager.menuGroups()[0].items.find((i) => i.label === 'Enabled');
		toggle().click();
		await new Promise((r) => setTimeout(r, 20));
		assert.strictEqual(s.manager.get('demo').state, 'disabled');
		toggle().click();
		await new Promise((r) => setTimeout(r, 20));
		assert.strictEqual(s.manager.get('demo').state, 'active');
	});
});

describe('CLI status answers', () => {
	it('a second launch reads what the running instance mirrored', () => {
		const dir = tmp();
		const now = writeStatuses(dir, { 'keep-alive': 'on (8m left)' });
		assert.strictEqual(answerStatus(['app', '--keep-alive', 'status'], dir), 'on (8m left)');
		assert.strictEqual(answerStatus(['--keep-alive=status'], dir), 'on (8m left)');
		assert.strictEqual(answerStatus(['--keep-alive', 'on'], dir), null);
		assert.match(answerStatus(['--other', 'status'], dir), /unknown/);
		writeStatuses(dir, {}, now);
		assert.match(answerStatus(['--keep-alive', 'status'], dir), /unknown/);
	});
});
