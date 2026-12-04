'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert');
const { handleVisible, handleBounds, registerPanelShortcut } = require('../../app/plugins/handle');
const { summarize, DEFAULT_COLORS } = require('../../app/plugins/servicenow/summary');

const base = { enabled: true, handle: true, panelVisible: false, windowKind: 'main', windowVisible: true };

describe('edge handle visibility', () => {
	it('shows only when enabled, the handle is on, the panel is closed and it is the main window', () => {
		assert.strictEqual(handleVisible(base), true);
		assert.strictEqual(handleVisible({ ...base, enabled: false }), false);
		assert.strictEqual(handleVisible({ ...base, handle: false }), false);
		assert.strictEqual(handleVisible({ ...base, handle: undefined }), true, 'on by default');
		assert.strictEqual(handleVisible({ ...base, panelVisible: true }), false, 'hidden while the panel is open (pinned or not)');
		assert.strictEqual(handleVisible({ ...base, windowVisible: false }), false);
	});

	it('never shows in a meeting pop-out or picture-in-picture window', () => {
		for (const windowKind of ['popout', 'pip', 'call', 'other']) assert.strictEqual(handleVisible({ ...base, windowKind }), false);
	});

	it('sits on the right edge, vertically centred, and stays inside a small window', () => {
		assert.deepStrictEqual(handleBounds({ width: 1000, height: 800 }), { x: 978, y: 352, width: 22, height: 96 });
		const small = handleBounds({ width: 300, height: 50 });
		assert.ok(small.y >= 0 && small.height <= 50 + 0 || small.height === 40);
		assert.strictEqual(small.x, 278);
	});
});

describe('handle count and colour', () => {
	const f = (count, level) => ({ count, level });
	it('sums the counts and takes the worst level, with the default colours', () => {
		assert.deepStrictEqual(summarize({ status: 'ok', filters: [f(2, 'ok'), f(6, 'warn')] }), { label: '8', level: 'warn', color: DEFAULT_COLORS.warn, title: 'ServiceNow: 8 tickets' });
		assert.strictEqual(summarize({ status: 'ok', filters: [f(1, 'ok'), f(12, 'critical'), f(6, 'warn')] }).color, DEFAULT_COLORS.critical);
		assert.strictEqual(summarize({ status: 'ok', filters: [f(0, 'ok')] }).color, DEFAULT_COLORS.ok);
	});
	it('uses the configured colours and caps the label', () => {
		const r = summarize({ status: 'ok', colors: { critical: '#aa0000' }, filters: [f(150, 'critical')] });
		assert.deepStrictEqual([r.label, r.color], ['99+', '#aa0000']);
	});
	it('shows a neutral "!" when it needs a sign-in or cannot reach the instance, and SN before the first poll', () => {
		for (const status of ['signin', 'unreachable', 'misconfigured']) assert.deepStrictEqual([summarize({ status, filters: [f(5, 'critical')] }).label, summarize({ status, filters: [] }).level], ['!', 'none']);
		assert.strictEqual(summarize({ status: 'ok', filters: [{ count: null, level: 'ok' }] }).label, 'SN');
		assert.strictEqual(summarize({ status: 'paused', filters: [f(3, 'ok')] }).label, '3', 'idle pause keeps the last counts');
	});
});

describe('panel shortcut registration', () => {
	const gs = (result) => { const calls = []; return { calls, register: (a) => { calls.push(a); if (result instanceof Error) throw result; return result; } }; };
	it('registers a free shortcut', () => {
		const g = gs(true);
		assert.deepStrictEqual(registerPanelShortcut({ globalShortcut: g, accelerator: 'Ctrl+Alt+S', onTrigger() {} }), { ok: true, reason: '' });
		assert.deepStrictEqual(g.calls, ['Ctrl+Alt+S']);
	});
	it('does nothing when empty (disabled)', () => {
		const g = gs(true);
		assert.strictEqual(registerPanelShortcut({ globalShortcut: g, accelerator: '', onTrigger() {} }).reason, 'disabled');
		assert.strictEqual(g.calls.length, 0);
	});
	it('skips a shortcut another Teams II feature holds, whatever the spelling, without asking the system', () => {
		const g = gs(true);
		const r = registerPanelShortcut({ globalShortcut: g, accelerator: 'Ctrl+Alt+S', reserved: ['Alt+CommandOrControl+s'], onTrigger() {} });
		assert.strictEqual(r.reason, 'reserved');
		assert.strictEqual(g.calls.length, 0);
	});
	it('reports a shortcut another application owns, and an invalid one, without throwing', () => {
		assert.strictEqual(registerPanelShortcut({ globalShortcut: gs(false), accelerator: 'Ctrl+Alt+S', onTrigger() {} }).reason, 'taken');
		assert.strictEqual(registerPanelShortcut({ globalShortcut: gs(new Error('bad accelerator')), accelerator: 'Nonsense', onTrigger() {} }).reason, 'invalid');
	});
});

describe('stacked handles', () => {
	it('puts two handles side by side vertically, centred as a pair, never overlapping', () => {
		const a = handleBounds({ width: 1000, height: 800 }, 0, 2);
		const b = handleBounds({ width: 1000, height: 800 }, 1, 2);
		assert.ok(b.y >= a.y + a.height);
		assert.strictEqual(handleBounds({ width: 1000, height: 800 }, 0, 1).y, 352);
	});
});
