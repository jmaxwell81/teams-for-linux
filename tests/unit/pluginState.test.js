'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert');
const { BUILTIN_STATES, cleanText, cleanColor, cleanDefinitions, formatLine, resolveTargets, createStateHub } = require('../../app/plugins/state');
const { createContext } = require('../../app/plugins/context');
const { PermissionError } = require('../../app/plugins/errors');
const { textState } = require('../../app/plugins/keepalive/controller');
const { describe: describeSn } = require('../../app/plugins/servicenow/summary');
const { manifest, fakeDeps } = require('./helpers/pluginFixtures');

describe('state vocabulary and validation', () => {
	it('has the six built-in states with a colour and glyph each', () => {
		assert.deepStrictEqual(Object.keys(BUILTIN_STATES), ['ok', 'info', 'warn', 'critical', 'idle', 'off']);
		for (const s of Object.values(BUILTIN_STATES)) assert.ok(/^#[0-9a-f]{6}$/.test(s.color) && s.glyph);
	});

	it('strips HTML and control characters and clamps text to 200', () => {
		assert.strictEqual(cleanText('<b>hi</b> <script>x</script>there\u0007'), 'hi xthere');
		assert.strictEqual(cleanText('a'.repeat(500)).length, 200);
		assert.strictEqual(cleanText(null), '');
	});

	it('accepts only #rrggbb colours and sane state names', () => {
		assert.strictEqual(cleanColor('#AABBCC'), '#aabbcc');
		for (const bad of ['red', '#abc', 'url(x)', 7]) assert.strictEqual(cleanColor(bad), null);
		assert.throws(() => cleanDefinitions({ 'Bad Name': {} }), /bad state name/);
		assert.deepStrictEqual(cleanDefinitions({ busy: { label: '<i>Busy</i>', color: 'nope' } }).busy.label, 'Busy');
	});

	it('formats a line as glyph + text, falling back to the state label', () => {
		assert.strictEqual(formatLine('3 tickets', BUILTIN_STATES.warn), '▲ 3 tickets');
		assert.strictEqual(formatLine('', BUILTIN_STATES.off), '– Off');
		assert.strictEqual(formatLine('plain', null), 'plain');
	});

	it('resolves targets: default tray+menu, user switches narrow them', () => {
		assert.deepStrictEqual(resolveTargets(undefined, {}), ['tray', 'menu']);
		assert.deepStrictEqual(resolveTargets(['tray', 'tab', 'bogus'], { tray: false }), ['tab']);
	});
});

describe('state hub', () => {
	it('keeps custom states per plugin, rejects unknown names, and caps them', () => {
		const hub = createStateHub();
		hub.define('a', { busy: { label: 'Busy', color: '#112233' } });
		assert.strictEqual(hub.resolve('a', 'busy').label, 'Busy');
		assert.strictEqual(hub.resolve('b', 'busy'), null);
		assert.throws(() => hub.set('b', 'k', 'busy', ''), /unknown state/);
		hub.set('a', 'k', 'busy', 'x');
		assert.deepStrictEqual(hub.get('a', 'k'), { state: 'busy', text: 'x' });
		assert.throws(() => hub.define('a', Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`s${i}`, {}]))), /at most/);
		hub.drop('a');
		assert.strictEqual(hub.get('a', 'k'), null);
	});

	it('lists menu rows only for entries that target the menu', () => {
		const hub = createStateHub();
		hub.setText('a', 'one', { line: '● up', targets: ['tray', 'menu'] });
		hub.setText('a', 'two', { line: 'tab only', targets: ['tab'] });
		assert.deepStrictEqual(hub.menuRows('a'), [{ label: '● up', enabled: false }]);
	});
});

describe('ctx.state and ctx.ui.text', () => {
	const build = (perms = ['ui.tray', 'ui.panel'], { config = {}, hub = createStateHub(), id = 'demo', granted = perms } = {}) => {
		const f = fakeDeps();
		const tray = {};
		const rec = { id, builtin: false, dir: '/x', manifest: { ...manifest({}), id, permissions: perms, network: [], networkPost: [], options: {}, configNamespace: null }, panels: [], menu: [] };
		const out = createContext(rec, { ...f.deps, stateHub: hub, getConfig: () => config, granted: () => granted, setTrayStatus: (k, t) => { if (t) tray[k] = t; else delete tray[k]; } });
		return { ...out, f, tray, rec, hub };
	};

	it('renders text to the tray with a glyph and to the menu rows, and removes both on empty text', () => {
		const { ctx, tray, hub, f } = build();
		ctx.ui.text('status', { text: 'Recording', state: 'critical' });
		assert.strictEqual(tray['demo:status'], '✖ Recording');
		assert.deepStrictEqual(hub.menuRows('demo'), [{ label: '✖ Recording', enabled: false }]);
		assert.strictEqual(f.menu.changes, 1);
		ctx.ui.text('status', { text: 'Recording', state: 'critical' });
		assert.strictEqual(f.menu.changes, 1, 'an unchanged line does not rebuild the menu');
		ctx.ui.text('status', { text: '' });
		assert.deepStrictEqual(tray, {});
		assert.deepStrictEqual(hub.menuRows('demo'), []);
		assert.strictEqual(ctx.state.get('status'), null);
	});

	it('honours the statusText switches', () => {
		const { ctx, tray, hub } = build(undefined, { config: { plugins: { demo: { statusText: { tray: false } } } } });
		ctx.ui.text('s', { text: 'x', state: 'ok' });
		assert.deepStrictEqual(tray, {});
		assert.strictEqual(hub.menuRows('demo').length, 1);
	});

	it('drives the edge tab of its panels with short text and the state colour, and gives it back', () => {
		const { ctx, rec } = build();
		const calls = [];
		rec.panels.push({ setHandle: (v) => calls.push(v) });
		const sinks = [];
		ctx.ui.onTab((v) => sinks.push(v));
		ctx.ui.text('n', { text: 'long text here', short: '12', state: 'warn', show: ['tab'] });
		assert.deepStrictEqual(calls[0], { text: '12', color: BUILTIN_STATES.warn.color });
		assert.deepStrictEqual(sinks[0], calls[0]);
		ctx.ui.clearText('n');
		assert.strictEqual(calls.at(-1), null);
	});

	it('validates keys and states, and supports plugin-defined states', () => {
		const { ctx } = build();
		assert.throws(() => ctx.ui.text('Bad Key', { text: 'x' }), /bad text key/);
		assert.throws(() => ctx.ui.text('k', { text: 'x', state: 'nope' }), /unknown state/);
		ctx.state.define({ busy: { label: 'Busy', color: '#abcdef' } });
		const seen = [];
		ctx.state.onChange((k, v) => seen.push([k, v.state]));
		ctx.state.set('job', 'busy', { text: 'a'.repeat(300) });
		assert.strictEqual(ctx.state.get('job').text.length, 200);
		assert.deepStrictEqual(seen, [['job', 'busy']]);
	});

	it('lets another plugin read states only with state.read', () => {
		const hub = createStateHub();
		const a = build(['ui.tray'], { hub, id: 'alpha' });
		const b = build(['state.read'], { hub, id: 'beta' });
		const c = build(['ui.tray'], { hub, id: 'gamma', granted: [] });
		a.ctx.state.set('x', 'warn', { text: 'careful' });
		assert.deepStrictEqual(b.ctx.state.read('alpha', 'x'), { state: 'warn', text: 'careful' });
		assert.strictEqual(b.ctx.state.read('alpha', 'nothing'), null);
		assert.throws(() => c.ctx.state.read('alpha', 'x'), PermissionError);
	});

	it('skips tray and menu without ui.tray, and cleans everything on dispose', () => {
		const none = build([]);
		none.ctx.ui.text('s', { text: 'x', state: 'ok' });
		assert.deepStrictEqual(none.tray, {});
		const { ctx, dispose, tray, hub } = build();
		ctx.ui.text('s', { text: 'x', state: 'ok' });
		dispose();
		assert.deepStrictEqual(tray, {});
		assert.deepStrictEqual(hub.menuRows('demo'), []);
	});

	it('keeps statusLine working as a tray-only wrapper', () => {
		const { ctx, tray, hub } = build();
		ctx.ui.statusLine('Mic: x', 'mic');
		assert.strictEqual(tray['demo:mic'], 'Mic: x');
		assert.deepStrictEqual(hub.menuRows('demo'), []);
		ctx.ui.statusLine('', 'mic');
		assert.deepStrictEqual(tray, {});
	});
});

describe('built-in plugin state mapping', () => {
	it('keep-alive: off, active, timed, out of schedule', () => {
		assert.deepStrictEqual(textState({ on: false }), { state: 'off', text: 'Keep-alive off' });
		assert.strictEqual(textState({ on: true, remainingMs: null, scheduled: false }).state, 'ok');
		assert.match(textState({ on: true, remainingMs: 3600000, scheduled: false }).text, /left/);
		assert.strictEqual(textState({ on: true, remainingMs: null, scheduled: true, inSchedule: false }).state, 'idle');
	});

	it('servicenow: levels map to states, sign-in needed is a warning, errors are critical', () => {
		const filters = (level) => [{ count: 4, level, badge: true }];
		assert.strictEqual(describeSn({ status: 'ok', filters: filters('critical') }).state, 'critical');
		assert.strictEqual(describeSn({ status: 'ok', filters: filters('ok') }).short, '4');
		const signin = describeSn({ status: 'signin', error: 'x', filters: [] });
		assert.deepStrictEqual([signin.state, signin.text], ['warn', 'ServiceNow: sign in needed']);
		assert.strictEqual(describeSn({ status: 'failed', error: 'boom', filters: [] }).state, 'critical');
		assert.strictEqual(describeSn({ status: 'ok', filters: [{ count: 9, level: 'critical', badge: false }] }).state, 'idle');
	});
});
