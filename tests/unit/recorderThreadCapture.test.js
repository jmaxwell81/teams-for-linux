'use strict';

// Thread id capture: target-status / chat handlers, session persistence, the join-link window, the page-side source and the brief match.

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { registerRecorderIpc } = require('../../app/plugins/recorder/recorderIpc');
const { RecorderSession } = require('../../app/plugins/recorder/session');
const { JoinLinkMemory, isTeamsJoinLink, WINDOW_MS } = require('../../app/plugins/recorder/joinLink');
const { findCallThreadId } = require('../../app/plugins/recorder/renderer/callThread');
const { matchKind } = require('../../app/plugins/recorder/preMeetingBrief');
const { threadIdFromJoinUrl } = require('../../app/plugins/recorder/meetingIdentity');

const T1 = '19:meeting_AbC123-x_y@thread.v2';
const T2 = '19:meeting_Zzz999@thread.v2';
const LINK = `https://teams.microsoft.com/l/meetup-join/${encodeURIComponent(T1)}/0?context=%7B%7D`;

function handlers(overrides = {}) {
	const on = {};
	const noted = [];
	registerRecorderIpc({ on: (ch, fn) => (on[ch] = fn) }, {
		config: {},
		isRecording: () => true,
		isPaused: () => false,
		getSession: () => ({}),
		setActiveSender() {},
		ingestChat() {},
		setTargetStatus() {},
		refreshCallStatus() {},
		noteThread: (id) => noted.push(id),
		...overrides,
	});
	return { on, noted };
}

describe('target-status and chat carry the thread id', () => {
	it('notes a valid id', () => {
		const { on, noted } = handlers();
		on['plugin:recorder:target-status']({}, { status: 'capturing', threadId: T1 });
		on['plugin:recorder:chat']({ sender: {} }, { messages: [], threadId: T2 });
		assert.deepStrictEqual(noted, [T1, T2]);
	});
	it('drops invalid, oversize and malformed ids', () => {
		const { on, noted } = handlers();
		for (const threadId of ['', 'nope', `${T1}extra`, `19:${'a'.repeat(300)}@thread.v2`, 42, null, { a: 1 }, '19:x@thread.v9']) on['plugin:recorder:target-status']({}, { status: 'x', threadId });
		on['plugin:recorder:target-status']({}, null);
		assert.deepStrictEqual(noted, []);
	});
	it('still keeps the status text behaviour', () => {
		let text = null;
		const { on } = handlers({ setTargetStatus: (t) => (text = t) });
		on['plugin:recorder:target-status']({}, { status: 'waiting', threadId: T1 });
		assert.match(text, /waiting/);
	});
	it('accepts other thread kinds in main (they are only filtered for matching, not for the page source)', () => {
		const { on, noted } = handlers();
		on['plugin:recorder:target-status']({}, { status: 'x', threadId: '19:abc_def@unq.gbl.spaces' });
		assert.strictEqual(noted.length, 1);
	});
});

describe('session threads', () => {
	let base;
	beforeEach(() => { base = fs.mkdtempSync(path.join(os.tmpdir(), 'recorder-thread-')); });
	afterEach(() => { fs.rmSync(base, { recursive: true, force: true }); });
	const meta = (s) => JSON.parse(fs.readFileSync(path.join(s.dir, 'meta.json'), 'utf8'));

	it('unions noted and row-derived ids, de-duplicated, and writes them at checkpoint and finalize', () => {
		const s = new RecorderSession({ baseDir: base });
		s.apply({ op: 'add', entry: { author: 'Ann', text: 'hi', source: 'chat', threadId: T1 } });
		assert.strictEqual(s.noteThread(T1), false, 'already known from a row');
		assert.strictEqual(s.noteThread(T2), true);
		assert.strictEqual(s.noteThread(T2), false);
		assert.strictEqual(s.noteThread('bad'), false);
		s.open();
		s.checkpoint();
		assert.deepStrictEqual(meta(s).threads, [T1, T2]);
		const late = '19:meeting_late@thread.v2';
		s.noteThread(late);
		s.finalize({});
		assert.deepStrictEqual(meta(s).threads, [T1, T2, late]);
	});
	it('works with no chat row at all and is bounded to 10', () => {
		const s = new RecorderSession({ baseDir: base });
		for (let i = 0; i < 15; i++) s.noteThread(`19:meeting_n${i}@thread.v2`);
		assert.strictEqual(s.threads.length, 10);
	});
	it('fills the calendar join link only when it has none', () => {
		const s = new RecorderSession({ baseDir: base });
		s.setCalendarJoinUrl(LINK);
		assert.strictEqual(s.calendar, null);
		s.setCalendar({ key: 'k', subject: 'S' });
		s.setCalendarJoinUrl(LINK);
		assert.strictEqual(s.calendar.joinUrl, LINK);
		s.setCalendarJoinUrl('https://teams.microsoft.com/l/meetup-join/other');
		assert.strictEqual(s.calendar.joinUrl, LINK);
	});
	it('brief matchKind is thread for a recording whose only thread id came through target-status', () => {
		const { on } = handlers({ noteThread: (id) => s.noteThread(id), getSession: () => s });
		const s = new RecorderSession({ baseDir: base });
		on['plugin:recorder:target-status']({}, { status: 'no-chat-pane', threadId: T1 });
		s.open();
		s.checkpoint();
		const want = { title: 'unrelated', calendar: { threadId: T1 } };
		assert.strictEqual(matchKind(want, { title: 'other', threads: meta(s).threads }), 'thread');
	});
});

describe('join link memory', () => {
	it('gives the thread id inside 15 minutes only', () => {
		const m = new JoinLinkMemory();
		assert.strictEqual(m.note(LINK, 1000), true);
		assert.strictEqual(m.recent(1000 + WINDOW_MS).threadId, T1);
		assert.strictEqual(m.recent(1000 + WINDOW_MS + 1), null);
		assert.strictEqual(m.recent(999), null, 'a link from the future is not trusted');
		assert.strictEqual(threadIdFromJoinUrl(m.recent(2000).url), T1);
	});
	it('rejects malformed and non-Teams links and keeps the previous good one', () => {
		const m = new JoinLinkMemory();
		m.note(LINK, 1000);
		for (const bad of ['', 'not a url', 'http://teams.microsoft.com/l/meetup-join/x', `https://evil.example/l/meetup-join/${encodeURIComponent(T1)}/0`, 'https://teams.microsoft.com/meet/123', 'https://teams.microsoft.com/l/channel/x', `${LINK} x`, 42, null]) assert.strictEqual(m.note(bad, 2000), false);
		assert.strictEqual(m.recent(3000).threadId, T1);
		assert.strictEqual(isTeamsJoinLink(LINK), true);
	});
});

describe('page-side call thread source', () => {
	// A fake element: attrs map and a querySelectorAll that answers for the selectors it was given.
	const el = (attrs, text = '') => ({ attrs, textContent: text, getAttribute: (n) => attrs[n] ?? null });
	const tree = (bySelector, extra = {}) => ({ querySelectorAll: (s) => bySelector[s] ?? [], ...extra });

	it('reads a meeting thread from an attribute inside the call surface', () => {
		const surface = tree({ '[data-convid]': [el({ 'data-convid': T1 })] });
		assert.strictEqual(findCallThreadId({}, { surface }), T1);
	});
	it('reads an encoded href', () => {
		const surface = tree({ 'a[href*="19%3Ameeting_"]': [el({ href: `/v2/conversations/${encodeURIComponent(T1)}?x=1` })] });
		assert.strictEqual(findCallThreadId({}, { surface }), T1);
	});
	it('falls back to the page URL, but only in a call', () => {
		const doc = { location: { href: `https://teams.microsoft.com/v2/#/conversations/${T1}?ctx=chat` }, querySelectorAll: () => [] };
		assert.strictEqual(findCallThreadId(doc, { surface: tree({}) }), T1);
		assert.strictEqual(findCallThreadId(doc, { surface: null }), '');
	});
	it('picks the chat list entry by meeting name when exactly one matches', () => {
		const item = (t, name) => el({ id: `title-chat-list-item_${t}` }, name);
		const doc = { querySelectorAll: (s) => (s === '[id^="title-chat-list-item_19:meeting_"]' ? [item(T1, 'Weekly Sync'), item(T2, 'Other')] : []) };
		assert.strictEqual(findCallThreadId(doc, { surface: tree({}), meetingName: 'weekly sync' }), T1);
		assert.strictEqual(findCallThreadId(doc, { surface: tree({}), meetingName: '' }), '');
		assert.strictEqual(findCallThreadId(doc, { surface: tree({}), meetingName: 'nothing' }), '');
	});
	it('ignores other thread kinds and ambiguous signals', () => {
		const other = ['19:abc@thread.v2', '19:abc_def@unq.gbl.spaces', '19:channel@thread.tacv2'];
		const surface = tree({ '[data-convid]': other.map((id) => el({ 'data-convid': id })) });
		assert.strictEqual(findCallThreadId({ location: { href: `https://x/${other[0]}` } }, { surface }), '');
		const two = tree({ '[data-convid]': [el({ 'data-convid': T1 }), el({ 'data-convid': T2 })] });
		assert.strictEqual(findCallThreadId({}, { surface: two }), '');
	});
	it('never throws', () => {
		const boom = { querySelectorAll() { throw new Error('x'); } };
		assert.strictEqual(findCallThreadId(boom, { surface: boom, meetingName: 'a' }), '');
		assert.strictEqual(findCallThreadId(null, { surface: {} }), '');
		assert.strictEqual(findCallThreadId(undefined), '');
	});
});
