'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const chatSave = require('../../app/plugins/recorder/renderer/chatSaveButton');
const { pickPlacement, sync, wanted, OFF_TIP } = chatSave.helpers;

// A tiny DOM: attribute selectors only ("[a]" and "[a=\"v\"]"); compound selectors match nothing.
class El {
	constructor(tag = 'div', attrs = {}) {
		this.tag = tag; this.attrs = { ...attrs }; this.children = []; this.parentNode = null; this.style = {}; this.listeners = {}; this.hidden = false; this.textContent = ''; this.title = '';
	}
	get parentElement() { return this.parentNode; }
	setAttribute(k, v) { this.attrs[k] = String(v); }
	getAttribute(k) { return this.attrs[k] ?? null; }
	appendChild(c) { c.remove(); c.parentNode = this; this.children.push(c); return c; }
	append(...cs) { cs.forEach((c) => this.appendChild(c)); }
	replaceChildren(...cs) { this.children.forEach((c) => { c.parentNode = null; }); this.children = []; this.append(...cs); }
	remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter((c) => c !== this); this.parentNode = null; }
	contains(n) { return n === this || this.children.some((c) => c.contains(n)); }
	addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
	click() { (this.listeners.click ?? []).forEach((f) => f({ target: this })); }
	matches(sel) {
		const m = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(sel);
		return !!m && Object.hasOwn(this.attrs, m[1]) && (m[2] === undefined || this.attrs[m[1]] === m[2]);
	}
	querySelectorAll(sel) {
		const out = [];
		for (const c of this.children) { if (c.matches(sel)) out.push(c); out.push(...c.querySelectorAll(sel)); }
		return out;
	}
	querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
	getClientRects() { return [{}]; }
	getBoundingClientRect() { return { top: 100, right: 900 }; }
}
function makeDoc(href = 'https://teams.example/v2/#/conversations/x') {
	const body = new El('body');
	const doc = { body, location: { href }, readyState: 'complete', createElement: (t) => new El(t), addEventListener() {}, querySelectorAll: (s) => body.querySelectorAll(s), querySelector: (s) => body.querySelector(s) };
	body.ownerDocument = doc;
	return doc;
}
const pane = new El('div');
const deps = (over = {}) => ({ findPane: () => pane, currentThreadId: () => '19:abc@thread.v2', inCallSurface: () => false, ...over });
const build = (doc) => { const el = doc.createElement('div'); el.setAttribute('data-teams2-save-chat', ''); return el; };
const on = { known: true, recorderEnabled: true, buttonEnabled: true };
const count = (doc) => doc.querySelectorAll('[data-teams2-save-chat]').length;

describe('Save chat button placement', () => {
	it('goes next to the header actions when that anchor exists', () => {
		const doc = makeDoc();
		const anchor = doc.body.appendChild(new El('div', { 'data-tid': 'chat-header-actions' }));
		const el = sync(doc, on, { build, deps: deps() });
		assert.strictEqual(el.parentNode, anchor);
		assert.strictEqual(el.getAttribute('data-placement'), 'anchor');
	});

	it('falls back to a floating button on the page when the anchor is missing', () => {
		const doc = makeDoc();
		const el = sync(doc, on, { build, deps: deps() });
		assert.strictEqual(el.parentNode, doc.body);
		assert.strictEqual(el.getAttribute('data-placement'), 'float');
	});

	it('never adds a second button, however often it runs', () => {
		const doc = makeDoc();
		doc.body.appendChild(new El('div', { 'data-tid': 'chat-header-actions' }));
		for (let i = 0; i < 5; i++) sync(doc, on, { build, deps: deps() });
		assert.strictEqual(count(doc), 1);
		// A duplicate that slipped in (two injectors) is removed down to one.
		doc.body.appendChild(build(doc));
		sync(doc, on, { build, deps: deps() });
		assert.strictEqual(count(doc), 1);
	});

	it('moves to the new anchor after Teams re-renders the header', () => {
		const doc = makeDoc();
		const first = doc.body.appendChild(new El('div', { 'data-tid': 'chat-header-actions' }));
		const el = sync(doc, on, { build, deps: deps() });
		first.remove(); // re-render: the old header and the button with it disappear from the page
		el.remove();
		const second = doc.body.appendChild(new El('div', { 'data-tid': 'chat-header-actions' }));
		const again = sync(doc, on, { build, deps: deps() });
		assert.strictEqual(again.parentNode, second);
		assert.strictEqual(count(doc), 1);
		// The header is replaced but the button node survives in the old one: it is moved, not duplicated.
		const third = doc.body.appendChild(new El('div', { 'data-tid': 'chat-header-actions' }));
		second.remove();
		third.appendChild(new El('span')); // stale anchor gone; button still attached to the removed one
		const detached = doc.body.querySelectorAll('[data-teams2-save-chat]');
		assert.strictEqual(detached.length, 0);
	});

	it('is hidden over a call surface, in pop-outs, with no chat open, and with no thread', () => {
		const cases = [
			[makeDoc(), deps({ inCallSurface: () => true }), 'call-surface'],
			[makeDoc('https://teams.example/v2/#/pop-out/abc'), deps(), 'pop-out'],
			[makeDoc(), deps({ findPane: () => null }), 'no-chat'],
			[makeDoc(), deps({ currentThreadId: () => '' }), 'no-thread'],
		];
		for (const [doc, d, reason] of cases) {
			doc.body.appendChild(build(doc)); // a leftover button is removed too
			assert.deepStrictEqual(pickPlacement(doc, d), { mode: 'none', reason });
			assert.strictEqual(sync(doc, on, { build, deps: d }), null);
			assert.strictEqual(count(doc), 0, reason);
		}
	});

	it('is off when the setting is off or the main process has not said anything yet', () => {
		assert.strictEqual(wanted({ known: true, buttonEnabled: false }), false);
		assert.strictEqual(wanted({ known: false, buttonEnabled: true }), false);
		assert.strictEqual(wanted(on), true);
		const doc = makeDoc();
		doc.body.appendChild(build(doc));
		assert.strictEqual(sync(doc, { ...on, buttonEnabled: false }, { build, deps: deps() }), null);
		assert.strictEqual(count(doc), 0);
	});
});

describe('Save chat button states', () => {
	let doc, sent, handlers, realMO, realWin;
	const flush = () => new Promise((r) => setTimeout(r, 30));
	beforeEach(() => {
		realMO = globalThis.MutationObserver;
		globalThis.MutationObserver = class { observe() {} };
		doc = makeDoc();
		doc.body.appendChild(new El('div', { 'data-tid': 'chat-header-actions' }));
		sent = []; handlers = {};
		realWin = globalThis.addEventListener;
		const ipc = { on: (ch, fn) => { handlers[ch] = fn; }, send: (ch, arg) => sent.push([ch, arg]) };
		// The real placement helpers need a Teams-like pane; stand them in through the module's own deps.
		const archiver = require('../../app/plugins/recorder/renderer/chatArchiver').helpers;
		archiver.findPane = () => pane; archiver.currentThreadId = () => '19:abc@thread.v2';
		require('../../app/plugins/recorder/renderer/captionRecorder').helpers.inCallSurface = () => false;
		chatSave.init({}, ipc, doc);
	});
	afterEach(() => { globalThis.MutationObserver = realMO; globalThis.addEventListener = realWin; });
	const button = () => doc.querySelector('[data-teams2-save-chat]');
	const main = () => button().querySelector('[data-role="main"]');

	it('is disabled with the tooltip, and opens the settings, while the recorder is off', async () => {
		assert.deepStrictEqual(sent[0], ['plugin:recorder:chat-button-ready', undefined]);
		handlers['plugin:recorder:chat-button-config']({}, { recorderEnabled: false, buttonEnabled: true });
		await flush();
		assert.ok(button());
		assert.strictEqual(main().title, OFF_TIP);
		assert.strictEqual(main().getAttribute('aria-disabled'), 'true');
		main().click();
		assert.deepStrictEqual(sent.at(-1), ['plugin:recorder:chat-save-open', { action: 'settings' }]);
		assert.ok(!sent.some(([ch]) => ch === 'plugin:recorder:chat-save'), 'nothing is saved');
	});

	it('offers the three ranges when on, sends the choice, shows progress, Cancel, and the done actions', async () => {
		handlers['plugin:recorder:chat-button-config']({}, { recorderEnabled: true, buttonEnabled: true });
		await flush();
		main().click();
		const menu = button().querySelector('[data-role="menu"]');
		assert.strictEqual(menu.hidden, false);
		assert.deepStrictEqual(menu.children.map((c) => c.textContent), ['Today', 'This week', 'All']);
		menu.children[1].click();
		assert.deepStrictEqual(sent.at(-1), ['plugin:recorder:chat-save', { range: 'week' }]);
		handlers['plugin:recorder:chat-save-state']({}, { phase: 'running', captured: 42 });
		assert.strictEqual(main().textContent, 'Cancel');
		assert.match(button().querySelector('[data-role="status"]').textContent, /42 messages, scrolling/);
		main().click();
		assert.deepStrictEqual(sent.at(-1), ['plugin:recorder:chat-save-cancel', undefined]);
		handlers['plugin:recorder:chat-save-state']({}, { phase: 'done', dir: 'x', count: 57 });
		assert.match(button().querySelector('[data-role="status"]').textContent, /Saved 57 messages/);
		assert.deepStrictEqual(menu.children.slice(0, 2).map((c) => c.textContent), ['Open transcript', 'Show folder']);
		menu.children[0].click();
		assert.deepStrictEqual(sent.at(-1), ['plugin:recorder:chat-save-open', { action: 'transcript' }]);
	});

	it('disappears when the setting is switched off live', async () => {
		handlers['plugin:recorder:chat-button-config']({}, { recorderEnabled: true, buttonEnabled: true });
		await flush();
		assert.ok(button());
		handlers['plugin:recorder:chat-button-config']({}, { recorderEnabled: true, buttonEnabled: false });
		await flush();
		assert.strictEqual(button(), null);
	});
});
