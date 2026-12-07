'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { PluginManager } = require('../../app/plugins/manager');
const { PluginService } = require('../../app/plugins/service');
const { pluginSections, fieldIndex, buildSchema } = require('../../app/plugins/teams2-settings/schema');
const { validateChanges } = require('../../app/plugins/teams2-settings/store');
const { applyLive } = require('../../app/plugins/teams2-settings/live');
const { validateConfigFile } = require('../../app/config/validator');
const options = require('../../app/config/options');
const { requiredTokens } = require('../../app/plugins/permissions');
const { tmp, manifest, writePlugin, fakeDeps, memoryConfig } = require('./helpers/pluginFixtures');

const BUILTIN = path.join(__dirname, '..', '..', 'app', 'plugins');

function setup({ builtinDir = tmp(), initial = {}, load } = {}) {
	const userDir = tmp();
	const mem = memoryConfig(initial);
	const f = fakeDeps();
	const manager = new PluginManager({ builtinDir, userDir, getConfig: () => mem.config, persist: mem.persist, deps: f.deps, ...(load ? { load } : {}) });
	return { manager, userDir, builtinDir, f, mem };
}

describe('discovery and validation', () => {
	it('lists built-ins first, then user plugins; invalid ones are kept with their errors and never loaded', async () => {
		const s = setup();
		writePlugin(s.builtinDir, 'core', manifest({ id: 'core' }));
		writePlugin(s.userDir, 'good', manifest({ id: 'good' }));
		writePlugin(s.userDir, 'bad', manifest({ id: 'BAD ID' }));
		writePlugin(s.userDir, 'wrongname', manifest({ id: 'other' }));
		fs.mkdirSync(path.join(s.userDir, 'nomanifest'));
		fs.mkdirSync(path.join(s.userDir, '.staging'));
		const loaded = [];
		s.manager = new PluginManager({ builtinDir: s.builtinDir, userDir: s.userDir, getConfig: () => ({ plugins: { good: { enabled: true, granted: [] }, bad: { enabled: true } } }), persist() {}, deps: s.f.deps, load: (file) => { loaded.push(file); return { activate() {} }; } });
		await s.manager.start();
		const list = s.manager.list();
		assert.deepStrictEqual(list.map((p) => [p.id, p.state]), [['core', 'disabled'], ['bad', 'invalid'], ['good', 'active'], ['other', 'invalid']]);
		assert.deepStrictEqual(loaded.map((f) => path.basename(path.dirname(f))), ['good']);
		assert.match(list.find((p) => p.state === 'invalid' && p.errors.some((e) => e.includes('folder name'))).error, /folder name/);
	});

	it('refuses a user plugin that reuses a built-in id', () => {
		const s = setup();
		writePlugin(s.builtinDir, 'core', manifest({ id: 'core' }));
		writePlugin(s.userDir, 'core', manifest({ id: 'core' }));
		const list = s.manager.discover();
		assert.strictEqual(list.filter((r) => r.manifest).length, 1);
		assert.ok(list.find((r) => !r.manifest).errors.some((e) => e.includes('already used')));
		assert.ok(list.find((r) => r.manifest).builtin);
	});
});

describe('lifecycle', () => {
	it('activates in order (built-ins first, then by id) and deactivates in reverse', async () => {
		const order = [];
		const s = setup({
			initial: { plugins: { zeta: { enabled: true }, alpha: { enabled: true }, core: { enabled: true } } },
			load: (file) => { const id = path.basename(path.dirname(file)); return { activate() { order.push(`+${id}`); }, deactivate() { order.push(`-${id}`); } }; },
		});
		writePlugin(s.builtinDir, 'core', manifest({ id: 'core' }));
		writePlugin(s.userDir, 'zeta', manifest({ id: 'zeta' }));
		writePlugin(s.userDir, 'alpha', manifest({ id: 'alpha' }));
		s.mem.persist({ 'plugins.zeta.granted': [], 'plugins.alpha.granted': [] });
		await s.manager.start();
		await s.manager.shutdown();
		assert.deepStrictEqual(order, ['+core', '+alpha', '+zeta', '-zeta', '-alpha', '-core']);
	});

	it('a plugin that throws or rejects does not take down the others, and its registrations are cleaned up', async () => {
		const s = setup({
			initial: { plugins: { boom: { enabled: true, granted: ['ui.panel'] }, rejects: { enabled: true }, fine: { enabled: true } } },
			load: (file) => ({ boom: { activate: (ctx) => { ctx.ui.panel({}); ctx.handle('x', () => {}); throw new Error('kaboom'); } }, rejects: { activate: async () => { throw new Error('async kaboom'); } }, fine: { activate: () => ({ ok: 1 }) } }[path.basename(path.dirname(file))]),
		});
		writePlugin(s.userDir, 'boom', manifest({ id: 'boom', permissions: ['ui.panel'], ui: 'p.html' }), { 'p.html': '<p>' });
		writePlugin(s.userDir, 'rejects', manifest({ id: 'rejects' }));
		writePlugin(s.userDir, 'fine', manifest({ id: 'fine' }));
		await s.manager.start();
		const st = Object.fromEntries(s.manager.list().map((p) => [p.id, p]));
		assert.strictEqual(st.boom.state, 'error');
		assert.match(st.boom.error, /kaboom/);
		assert.strictEqual(st.rejects.state, 'error');
		assert.strictEqual(st.fine.state, 'active');
		assert.deepStrictEqual(s.manager.api('fine'), { ok: 1 });
		assert.strictEqual(s.f.panels[0].disposed, true, 'the panel the failing plugin made is torn down');
		assert.strictEqual(s.f.handlers.size, 0);
		assert.ok(s.f.logs.some(([l, m]) => l === 'error' && m.includes('[plugin:boom] activation failed')));
	});

	it('a plugin without main activates a UI-only panel', async () => {
		const s = setup({ initial: { plugins: { shell: { enabled: true, granted: ['ui.panel'] } } } });
		writePlugin(s.userDir, 'shell', manifest({ id: 'shell', main: undefined, ui: 'p.html', permissions: ['ui.panel'] }), { 'p.html': '<p>' });
		await s.manager.start();
		assert.strictEqual(s.manager.get('shell').state, 'active');
		assert.strictEqual(s.f.panels.length, 1);
	});

	it('does not activate without every grant; an update that adds a permission asks again', async () => {
		const s = setup({ initial: { plugins: { net: { enabled: true, granted: ['network', 'network:a.example.com'] } } }, load: () => ({ activate() {} }) });
		const man = manifest({ id: 'net', permissions: ['network'], network: ['a.example.com'] });
		writePlugin(s.userDir, 'net', man);
		await s.manager.start();
		assert.strictEqual(s.manager.get('net').state, 'active');
		await s.manager.deactivate('net');
		writePlugin(s.userDir, 'net', { ...man, version: '2.0.0', network: ['a.example.com', 'b.example.com'] });
		s.manager.discover();
		assert.strictEqual(await s.manager.activate('net'), false);
		assert.strictEqual(s.manager.get('net').state, 'needs-approval');
		assert.deepStrictEqual(s.manager.list().find((p) => p.id === 'net').missing, ['network:b.example.com']);
		// enabling without a grant answers with what to ask; with it, grants and starts
		const refused = await s.manager.setEnabled('net', true, { grant: false });
		assert.ok(!refused.ok && refused.needsApproval.length > 0);
		const ok = await s.manager.setEnabled('net', true, { grant: true });
		assert.ok(ok.ok);
		assert.strictEqual(s.manager.get('net').state, 'active');
		assert.deepStrictEqual(s.mem.config.plugins.net.granted, requiredTokens(s.manager.get('net').manifest));
	});

	it('safeMode skips user plugins but not built-ins', async () => {
		const s = setup({ initial: { plugins: { safeMode: true, uu: { enabled: true, granted: [] }, bb: { enabled: true } } }, load: () => ({ activate() {} }) });
		writePlugin(s.builtinDir, 'bb', manifest({ id: 'bb' }));
		writePlugin(s.userDir, 'uu', manifest({ id: 'uu' }));
		await s.manager.start();
		assert.strictEqual(s.manager.get('bb').state, 'active');
		assert.strictEqual(s.manager.get('uu').state, 'disabled');
	});

	it('config changes reach subscribers, and enabling from settings activates at once', async () => {
		let ctxRef;
		const s = setup({ load: () => ({ activate(ctx) { ctxRef = ctx; } }) });
		writePlugin(s.userDir, 'live', manifest({ id: 'live', options: { size: { type: 'number', default: 2, describe: 'Size.', applyMode: 'live' } } }));
		await s.manager.start();
		assert.strictEqual(s.manager.get('live').state, 'disabled');
		s.mem.persist({ 'plugins.live.granted': [], 'plugins.live.enabled': true });
		await s.manager.onConfigChanged(['plugins.live.enabled']);
		assert.strictEqual(s.manager.get('live').state, 'active');
		assert.strictEqual(ctxRef.config.get('size'), 2, 'falls back to the manifest default');
		const seen = [];
		ctxRef.config.subscribe((keys) => seen.push(keys));
		s.mem.persist({ 'plugins.live.size': 5 });
		await s.manager.onConfigChanged(['plugins.live.size', 'recorder.audio']);
		assert.deepStrictEqual(seen, [['size']]);
		assert.strictEqual(ctxRef.config.get('size'), 5);
		s.mem.persist({ 'plugins.live.enabled': false });
		await s.manager.onConfigChanged(['plugins.live.enabled']);
		assert.strictEqual(s.manager.get('live').state, 'disabled');
	});
});

describe('settings integration', () => {
	it('plugin options become schema sections whose fields validate and apply live', async () => {
		const s = setup();
		writePlugin(s.userDir, 'live', manifest({ id: 'live', permissions: ['ui.panel'], ui: 'p.html', options: { size: { type: 'number', default: 2, describe: 'Size.', applyMode: 'live', ui: { min: 1, max: 9, integer: true } }, mode: { type: 'string', default: 'a', choices: ['a', 'b'], describe: 'Mode.' } } }), { 'p.html': '<p>' });
		s.manager.discover();
		const sections = pluginSections(s.manager.optionDefs(), new Map([['live', 'Live']]));
		assert.strictEqual(sections.length, 1);
		const fields = sections[0].groups[0].fields;
		assert.deepStrictEqual(fields.map((f) => f.path).sort(), ['plugins.live.mode', 'plugins.live.shortcut', 'plugins.live.size']);
		const size = fields.find((f) => f.path.endsWith('size'));
		assert.deepStrictEqual([size.widget, size.min, size.max, size.apply, size.default], ['number', 1, 9, 'live', 2]);
		assert.strictEqual(sections[0].toggle.path, 'plugins.live.enabled');
		// the index save() validates against
		const index = fieldIndex();
		for (const f of [sections[0].toggle, ...fields]) index.set(f.path, f);
		const { errors, clean } = validateChanges({ 'plugins.live.size': 4, 'plugins.live.mode': 'b', 'plugins.live.enabled': true }, index);
		assert.deepStrictEqual(errors, {});
		assert.deepStrictEqual(clean, { 'plugins.live.size': 4, 'plugins.live.mode': 'b', 'plugins.live.enabled': true });
		assert.ok(validateChanges({ 'plugins.live.size': 99 }, index).errors['plugins.live.size']);
		assert.ok(validateChanges({ 'plugins.live.mode': 'c' }, index).errors['plugins.live.mode']);
		// granted is not a setting: the form cannot write it
		assert.ok(validateChanges({ 'plugins.live.granted': ['network'] }, index).errors['plugins.live.granted']);
		assert.ok(validateChanges({ 'plugins.other.size': 4 }, index).errors['plugins.other.size']);
		// live apply reaches the running config and the manager
		const config = {};
		let notified;
		const r = applyLive({ config, clean: { 'plugins.live.size': 4 }, written: ['plugins.live.size'], modules: { plugins: { onConfigChanged: (p) => { notified = p; } } }, index });
		assert.deepStrictEqual(r.live, ['plugins.live.size']);
		assert.deepStrictEqual(notified, ['plugins.live.size']);
		assert.strictEqual(config.plugins.live.size, 4);
	});

	it('the plugins option is known to the config validator, per-plugin keys are free', () => {
		assert.deepStrictEqual(validateConfigFile({ plugins: { safeMode: false, clock: { enabled: true, granted: ['ui.panel'], format24h: false } } }, options), []);
		assert.ok(validateConfigFile({ plugins: 'x' }, options).length > 0);
		assert.ok(buildSchema().length > 0);
	});
});

describe('built-in plugins through the real loader', () => {
	it('servicenow validates with its servicenow namespace alias and keeps its config keys', async () => {
		const load = (file) => ({ activate: (ctx) => ({ ns: ctx.config.get('pollSec'), core: ctx.core }) , file });
		const s = setup({ builtinDir: BUILTIN, initial: { servicenow: { enabled: true, pollSec: 120 } }, load });
		await s.manager.start();
		const sn = s.manager.get('servicenow');
		assert.strictEqual(sn.state, 'active', sn.error);
		assert.strictEqual(sn.manifest.configNamespace, 'servicenow');
		assert.strictEqual(s.manager.isEnabled(sn), true, 'enabled is servicenow.enabled');
		assert.strictEqual(s.manager.api('servicenow').ns, 120, 'ctx.config reads servicenow.*');
		assert.deepStrictEqual(s.manager.api('servicenow').core, { secret: 'core' }, 'built-ins get ctx.core');
		assert.ok(!('servicenow' in s.manager.optionDefs().default), 'its options stay in options.js');
		await s.manager.onConfigChanged(['servicenow.pollSec']);
		const off = setup({ builtinDir: BUILTIN, initial: {}, load });
		await off.manager.start();
		assert.strictEqual(off.manager.get('servicenow').state, 'disabled');
	});

	it('the clock example runs end to end: loader, ctx, panel, handler, config, menu', async () => {
		const s = setup({ builtinDir: BUILTIN, initial: { plugins: { clock: { enabled: true, format24h: false } } } });
		await s.manager.start();
		const clock = s.manager.get('clock');
		assert.strictEqual(clock.state, 'active', clock.error);
		assert.strictEqual(s.f.panels.length, 1);
		const panel = s.f.panels[0];
		assert.strictEqual(panel.opts.shortcut, 'Ctrl+Alt+K');
		assert.ok(panel.opts.uiFile.endsWith(path.join('clock', 'panel.html')));
		const state = await s.f.handlers.get('plugin:clock:get-state')({ sender: panel.wc });
		assert.strictEqual(state.format24h, false);
		assert.strictEqual(state.showSeconds, false);
		assert.strictEqual(await s.f.handlers.get('plugin:clock:get-state')({ sender: {} }), null);
		const items = s.manager.menuItems();
		assert.deepStrictEqual(items.map((i) => i.label), ['Clock panel']);
		items[0].click();
		assert.strictEqual(panel.visible, true);
		s.mem.persist({ 'plugins.clock.format24h': true });
		await s.manager.onConfigChanged(['plugins.clock.format24h']);
		assert.strictEqual(panel.sent.at(-1)[1].format24h, true);
		await s.manager.deactivate('clock');
		assert.strictEqual(panel.disposed, true);
		assert.strictEqual(s.manager.menuItems().length, 0);
		assert.strictEqual(s.f.handlers.size, 0);
	});

	it('every built-in manifest in the repo is valid', () => {
		const s = setup({ builtinDir: BUILTIN });
		const list = s.manager.discover();
		assert.deepStrictEqual(list.filter((r) => !r.manifest).map((r) => [r.id, r.errors]), []);
		assert.ok(list.some((r) => r.id === 'servicenow') && list.some((r) => r.id === 'clock'));
	});
});

describe('service (install, remove, cli)', () => {
	function withService() {
		const s = setup();
		const persist = s.mem.persist;
		const service = new PluginService(s.manager, { stageRoot: path.join(s.userDir, '.staging'), fetchImpl: async () => { throw new Error('offline'); }, execFile() {}, dataDir: s.f.deps.dataDir, safeStorage: s.f.deps.safeStorage, persist });
		return { ...s, service };
	}

	it('stage, then commit without a grant leaves it installed but off (the CLI path)', async () => {
		const s = withService();
		const src = writePlugin(tmp(), 'hello', manifest({ id: 'hello', permissions: ['storage'] }));
		const staged = await s.service.stage(src);
		assert.ok(staged.ok);
		assert.match(staged.trust, /running its code/);
		assert.deepStrictEqual(staged.permissions.map((p) => p.token), ['storage']);
		const done = await s.service.commit(staged.token, { grant: false, enable: false });
		assert.ok(done.ok);
		assert.strictEqual(s.manager.get('hello').state, 'disabled');
		assert.strictEqual(s.mem.config.plugins, undefined, 'nothing granted');
		assert.match(await s.service.cli({ action: 'enable', arg: 'hello' }), /approve its permissions/);
		assert.strictEqual(s.manager.get('hello').state, 'disabled');
		assert.match(await s.service.cli({ action: 'list' }), /hello\t1\.0\.0\tuser\tdisabled/);
	});

	it('commit with grant and enable starts it; a stale token is refused; remove keeps or drops data', async () => {
		const s = withService();
		const src = writePlugin(tmp(), 'hello', manifest({ id: 'hello', permissions: ['storage'] }));
		const staged = await s.service.stage(src);
		const done = await s.service.commit(staged.token, { grant: true, enable: true });
		assert.ok(done.ok, done.message);
		assert.strictEqual(s.manager.get('hello').state, 'active');
		assert.deepStrictEqual(s.mem.config.plugins.hello.granted, ['storage']);
		assert.ok(!(await s.service.commit(staged.token, {})).ok);
		const data = path.join(s.f.deps.dataDir, 'plugin-data', 'hello');
		fs.mkdirSync(data, { recursive: true });
		assert.ok((await s.service.remove('hello', { keepData: true })).ok);
		assert.ok(fs.existsSync(data), 'data kept');
		assert.strictEqual(s.mem.config.plugins.hello, undefined);
		assert.strictEqual(s.manager.get('hello'), null);
		assert.ok(!(await s.service.remove('clock', {})).ok);
		const again = await s.service.stage(src);
		await s.service.commit(again.token, { grant: true, enable: true });
		await s.service.remove('hello', { keepData: false });
		assert.strictEqual(fs.existsSync(data), false, 'data deleted');
	});

	it('built-in plugins cannot be removed or replaced', async () => {
		const s = setup({ builtinDir: BUILTIN });
		s.manager.discover();
		const service = new PluginService(s.manager, { stageRoot: path.join(s.userDir, '.s'), fetchImpl: async () => {}, execFile() {}, dataDir: tmp(), safeStorage: s.f.deps.safeStorage, persist: s.mem.persist });
		assert.ok(!(await service.remove('servicenow', {})).ok);
		const shadow = writePlugin(tmp(), 'x', manifest({ id: 'servicenow' }));
		assert.match((await service.stage(shadow)).message, /built-in/);
	});
});
