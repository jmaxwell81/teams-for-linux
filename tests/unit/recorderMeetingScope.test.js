'use strict';

// The meeting recorder is bound to the CALL, not to whichever chat is on
// screen. Two conversations live in one DOM here: the call surface (stage plus
// its chat pane, thread A) and a separate 1:1 chat (thread B). Selectors and
// where the thread id lives are unverified against a live Teams client.

const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert');
const { parseHtml } = require('./helpers/miniDom');
const tool = require('../../app/plugins/recorder/renderer/captionRecorder');

const THREAD_A = '19:meeting_AAAA@thread.v2';
const THREAD_B = '19:bbbb_cccc@unq.gbl.spaces';
const T0 = 1_781_716_000_000;

const message = (mid, author, text, extra = '') =>
	`<div data-tid="chat-pane-item"><span data-person-mri="8:orgid:x" aria-label="${author}"></span>` +
	`<div id="message-body-${mid}" data-mid="${mid}"><div id="content-${mid}">${text}</div>${extra}</div></div>`;

const caption = (author, text) =>
	`<div class="fui-ChatMessageCompact__body"><span data-tid="author">${author}</span><span data-tid="closed-caption-text">${text}</span></div>`;

const page = ({ callChat = '', otherChat = '', stage = true, captions = '' } = {}) => parseHtml(
	'<div id="app">' +
	`<div data-tid="calling-screen" data-thread="${THREAD_A}">` +
	(stage ? '<div data-tid="calling-stage"></div><div data-tid="hangup-button"></div>' : '<div data-tid="hangup-button"></div>') +
	`<div data-tid="closed-caption-v2-virtual-list-content">${captions}</div>` +
	`<div id="meeting-chat">${callChat}</div></div>` +
	`<div id="other-chat" data-thread="${THREAD_B}">${otherChat}</div></div>`,
);

function makeTool(doc) {
	const sent = [];
	const handlers = {};
	globalThis.MutationObserver = class { observe() {} disconnect() {} };
	tool.init({ recorder: { enabled: true } }, { on: (c, f) => { handlers[c] = f; }, send: (c, p) => sent.push([c, p]) }, doc, {});
	handlers['plugin:recorder:command']({}, { action: 'start' });
	return { sent, chats: () => sent.filter(([c]) => c === 'plugin:recorder:chat').flatMap(([, p]) => p.messages) };
}

afterEach(() => {
	tool.dispose();
	delete globalThis.MutationObserver;
});

describe('meeting chat is read only inside the call surface', () => {
	it('captures the call chat and never the separate chat sitting in the same DOM', () => {
		const doc = page({
			callChat: message(T0 + 1000, 'Lee, Kim', 'agenda is in the doc'),
			otherChat: message(T0 + 2000, 'Ray, Ann', 'private lunch plans'),
		});
		const { chats } = makeTool(doc);
		tool.scanChat();
		assert.deepStrictEqual(chats().map((m) => m.text), ['agenda is in the doc']);
		assert.strictEqual(chats()[0].threadId, THREAD_A);
	});

	it('switching the visible chat mid-call changes nothing the meeting recorder reads', () => {
		const doc = page({ callChat: message(T0 + 1000, 'Lee, Kim', 'first') });
		const { chats } = makeTool(doc);
		tool.scanChat();
		// The user opens the 1:1 chat: the call collapses to a bar (no stage) and the other pane fills the screen.
		const stage = doc.querySelector('[data-tid="calling-stage"]');
		stage.hidden = true;
		const other = doc.querySelector('#other-chat');
		other.childNodes.push(...parseHtml(message(T0 + 5000, 'Ray, Ann', 'about something else')).children);
		for (const c of other.children) c.parentElement = other;
		tool.scanChat();
		assert.deepStrictEqual(chats().map((m) => m.text), ['first']);
	});

	it('both panes visible with nothing bound yet: ambiguous, so it binds to neither', () => {
		const doc = page({
			callChat: message(T0 + 1000, 'Lee, Kim', 'from the call'),
			otherChat: message(T0 + 2000, 'Ray, Ann', 'from the other chat'),
		});
		// Put the other chat inside the same surface as the stage.
		const surface = doc.querySelector('[data-tid="calling-screen"]');
		const other = doc.querySelector('#other-chat');
		other.parentElement.childNodes.splice(other.parentElement.childNodes.indexOf(other), 1);
		surface.childNodes.push(other);
		other.parentElement = surface;
		const { chats, sent } = makeTool(doc);
		tool.scanChat();
		assert.deepStrictEqual(chats(), []);
		assert.ok(!sent.some(([c, p]) => c === 'plugin:recorder:target-status' && p.status === 'capturing'));
	});

	it('reports "waiting" instead of capturing when the bound pane goes away', () => {
		const doc = page({ callChat: message(T0 + 1000, 'Lee, Kim', 'first') });
		const { sent } = makeTool(doc);
		tool.scanChat();
		doc.querySelector('[data-tid="calling-stage"]').hidden = true;
		tool.scanChat();
		const statuses = sent.filter(([c]) => c === 'plugin:recorder:target-status').map(([, p]) => p.status);
		assert.deepStrictEqual(statuses, ['capturing', 'waiting']);
	});

	it('flags an edit and a deletion of an already captured message instead of repeating it', () => {
		const doc = page({ callChat: message(T0 + 1000, 'Lee, Kim', 'v1') });
		const { chats } = makeTool(doc);
		tool.scanChat();
		doc.querySelector('#content-' + (T0 + 1000)).childNodes = ['v2'];
		tool.scanChat();
		doc.querySelector('#message-body-' + (T0 + 1000)).childNodes.push(...parseHtml('<span data-tid="message-deleted"></span>').children);
		tool.scanChat();
		const sent = chats();
		assert.deepStrictEqual(sent.map((m) => [m.text, m.revision, m.deleted]), [['v1', false, false], ['v2', true, false], ['v2', true, true]]);
	});

	it('captions come only from the captions container', () => {
		const doc = page({ captions: caption('Ann', 'We should ship on Friday') });
		doc.querySelector('#other-chat').childNodes.push(...parseHtml(caption('Eve', 'not a caption row')).children);
		const { sent } = makeTool(doc);
		const rows = sent.filter(([c]) => c === 'plugin:recorder:captions').flatMap(([, p]) => p.rows);
		assert.deepStrictEqual(rows, [{ author: 'Ann', text: 'We should ship on Friday' }]);
	});

	it('does nothing for chat when recorder.captureMeetingChat is off', () => {
		const doc = page({ callChat: message(T0 + 1000, 'Lee, Kim', 'hi') });
		const handlers = {};
		const sent = [];
		globalThis.MutationObserver = class { observe() {} disconnect() {} };
		tool.init({ recorder: { enabled: true, captureMeetingChat: false } }, { on: (c, f) => { handlers[c] = f; }, send: (c, p) => sent.push([c, p]) }, doc, {});
		handlers['plugin:recorder:command']({}, { action: 'start' });
		tool.scanChat();
		assert.ok(!sent.some(([c]) => c === 'plugin:recorder:chat'));
	});
});

describe('thread id lookup', () => {
	it('reads it from an ancestor attribute, else from the page URL, else unknown', () => {
		const { findThreadId } = tool.helpers;
		const doc = page({ callChat: message(1, 'A', 'x') });
		assert.strictEqual(findThreadId(doc.querySelector('#message-body-1'), doc), THREAD_A);
		const bare = parseHtml('<div id="x"></div>');
		assert.strictEqual(findThreadId(bare.querySelector('#x'), bare), '');
		bare.location = { href: `https://teams.example/l/chat/${encodeURIComponent(THREAD_B)}/0` };
		assert.strictEqual(findThreadId(bare.querySelector('#x'), bare), THREAD_B);
	});
});
