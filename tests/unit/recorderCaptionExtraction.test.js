'use strict';

// Runs the captionRecorder renderer tool over REAL Teams markup captured from a
// live meeting (tests/fixtures/teams_client.html: Live Captions;
// teams_chat.html: the meeting chat pane), through a tiny DOM (helpers/miniDom).

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { parseHtml } = require('./helpers/miniDom');

const tool = require('../../app/plugins/recorder/renderer/captionRecorder');
const { readCaptionRows, parseChatMessage, detectMeetingName, pickCalendarEvent, normalizeMeetingName, findFirst, ROOT_SELECTORS } = tool.helpers;

const fixture = (name) => fs.readFileSync(path.join(__dirname, '..', 'fixtures', name), 'utf8');

let clientDoc;
let chatDoc;
before(() => {
	clientDoc = parseHtml(fixture('teams_client.html'), { title: '(2) Calendar | Weekly Sync | Microsoft Teams' });
	chatDoc = parseHtml(fixture('teams_chat.html'));
});

describe('caption extraction against real Teams markup', () => {
	it('finds the caption root with the primary selector', () => {
		const root = findFirst(clientDoc, ROOT_SELECTORS);
		assert.ok(root);
		assert.strictEqual(root.getAttribute('data-tid'), 'closed-caption-v2-virtual-list-content');
	});

	it('falls back to later selectors when the primary one is gone', () => {
		const wrapperOnly = parseHtml('<div data-tid="closed-caption-renderer-wrapper"></div>');
		assert.strictEqual(findFirst(wrapperOnly, ROOT_SELECTORS).getAttribute('data-tid'), 'closed-caption-renderer-wrapper');
		const ariaOnly = parseHtml('<div aria-label="Live Captions"></div>');
		assert.ok(findFirst(ariaOnly, ROOT_SELECTORS));
		assert.strictEqual(findFirst(parseHtml('<div></div>'), ROOT_SELECTORS), null);
	});

	it('reads author and text for all 20 captured rows', () => {
		const rows = readCaptionRows(clientDoc);
		assert.strictEqual(rows.length, 20);
		assert.deepStrictEqual(rows[0].author, 'Nicholls, Melissa');
		assert.match(rows[0].text, /^Well, and that's sort of the conversation/);
		assert.ok(rows.every((r) => r.author && r.text));
		assert.ok(new Set(rows.map((r) => r.author)).size >= 2);
	});

	it('uses "Unknown" when a row has no author element', () => {
		const doc = parseHtml('<div class="fui-ChatMessageCompact__body"><span data-tid="closed-caption-text">hi there</span></div>');
		assert.deepStrictEqual(readCaptionRows(doc), [{ author: 'Unknown', text: 'hi there' }]);
	});

	it('drops the "Calendar |" prefix and the Teams suffix from the page title', () => {
		assert.strictEqual(detectMeetingName(clientDoc), 'Weekly Sync');
		assert.strictEqual(normalizeMeetingName('Calendar | Standup'), 'Standup');
		assert.strictEqual(normalizeMeetingName('Calendar'), '');
	});
});

describe('calendar fallback for the meeting name', () => {
	const at = (h, m) => Date.UTC(2026, 11, 9, h, m);
	const ev = (subject, s, e, extra = {}) => ({ subject, start: { dateTime: s }, end: { dateTime: e }, isOnlineMeeting: true, ...extra });
	const events = [
		ev('ERP-Lite: PoC', '2026-12-09T14:00:00.0000000', '2026-12-09T14:30:00.0000000'),
		ev('ServiceNow Team Standup', '2026-12-09T15:00:00.0000000', '2026-12-09T15:30:00.0000000'),
		ev('Hotel booked', '2026-12-04T00:00:00.0000000', '2026-12-12T00:00:00.0000000', { isAllDay: true }),
		ev('Cancelled sync', '2026-12-09T15:00:00.0000000', '2026-12-09T15:30:00.0000000', { isCancelled: true }),
	];

	it('picks the running meeting that starts nearest the recording start', () => {
		assert.strictEqual(pickCalendarEvent(events, at(14, 58), at(15, 20)), 'ServiceNow Team Standup');
	});

	it('ignores events that ended before the recording and all-day events', () => {
		assert.strictEqual(pickCalendarEvent(events, at(16, 0), at(16, 5)), '');
	});

	it('prefers a meeting with a join link over a plain appointment', () => {
		const list = [ev('Focus time', '2026-12-09T15:00:00.0000000', '2026-12-09T16:00:00.0000000', { isOnlineMeeting: false }), ev('Review', '2026-12-09T15:05:00.0000000', '2026-12-09T16:00:00.0000000')];
		assert.strictEqual(pickCalendarEvent(list, at(15, 0), at(15, 10)), 'Review');
	});
});

describe('meeting chat extraction', () => {
	it('skips every system message in the captured chat pane (call started/ended)', () => {
		const bodies = chatDoc.querySelectorAll('[id^="message-body-"]');
		assert.strictEqual(bodies.length, 6);
		assert.ok(bodies.every((b) => parseChatMessage(b) === null));
	});

	it('parses a message laid out like the live structure (mid = send time, person chip, content-*)', () => {
		const doc = parseHtml(
			'<div data-tid="chat-pane-item"><span data-person-mri="8:orgid:1" aria-label="Ryan, Susy"></span>' +
			'<div id="message-body-1781716701652" data-mid="1781716701652"><div id="content-1781716701652">See the doc</div></div></div>',
		);
		const m = parseChatMessage(doc.querySelector('[id^="message-body-"]'));
		assert.deepStrictEqual([m.id, m.author, m.text, m.ts], ['1781716701652', 'Ryan, Susy', 'See the doc', 1781716701652]);
	});

	it('takes the author from the previous item when consecutive messages are grouped', () => {
		const doc = parseHtml(
			'<div><div data-tid="chat-pane-item"><span data-person-mri="x" aria-label="Lee, Kim"></span><div id="message-body-1" data-mid="1"><div id="content-1">one</div></div></div>' +
			'<div data-tid="chat-pane-item"><div id="message-body-2" data-mid="2"><div id="content-2">two</div></div></div></div>',
		);
		assert.strictEqual(parseChatMessage(doc.querySelector('#message-body-2')).author, 'Lee, Kim');
	});

	it('returns null for a join/leave control message and for an empty body', () => {
		const doc = parseHtml('<div id="message-body-1" data-mid="1" data-tid="control-message-renderer">X joined</div><div id="message-body-2" data-mid="2"></div>');
		assert.strictEqual(parseChatMessage(doc.querySelector('#message-body-1')), null);
		assert.strictEqual(parseChatMessage(doc.querySelector('#message-body-2')), null);
	});
});

describe('captionRecorder tool end to end', () => {
	const sent = [];
	let handler;
	const ipc = {
		on: (channel, fn) => { if (channel === 'plugin:recorder:command') handler = fn; },
		send: (channel, payload) => sent.push([channel, payload]),
	};
	const rowsSent = () => sent.filter(([c]) => c === 'plugin:recorder:captions').flatMap(([, p]) => p.rows);

	before(() => {
		globalThis.MutationObserver = class { observe() {} disconnect() {} };
		tool.init({ recorder: { enabled: true } }, ipc, clientDoc, {});
	});
	after(() => {
		tool.dispose();
		delete globalThis.MutationObserver;
	});

	it('registers with the main process on init', () => {
		assert.deepStrictEqual(sent[0], ['plugin:recorder:register', undefined]);
	});

	it('sends the caption rows once recording starts, and only what changed afterwards', () => {
		handler({}, { action: 'start', resume: false });
		const first = rowsSent();
		assert.ok(first.length >= 15 && first.length <= 20, `got ${first.length}`);
		assert.ok(first.every((r) => r.author && r.text));
		tool.extract();
		assert.strictEqual(rowsSent().length, first.length, 'unchanged rows are not resent');
		handler({}, { action: 'stop' });
	});
});

describe('meeting name from the chat list', () => {
	it('uses the meeting chat title for the thread, without the "Meeting join" prefix', () => {
		const el = { textContent: '  Meeting join   Weekly Sync ' };
		const doc = { querySelector: (sel) => (sel.includes('19:abc@thread.v2') ? el : null), querySelectorAll: () => [] };
		assert.strictEqual(tool.helpers.meetingNameFromChatList(doc, '19:abc@thread.v2'), 'Weekly Sync');
		assert.strictEqual(tool.helpers.meetingNameFromChatList(doc, ''), '');
	});
});

describe('findCaptionToggle', () => {
	const { findCaptionToggle } = tool.helpers;
	it('finds the turn-on item and ignores a turn-off one', () => {
		const on = parseHtml('<div data-tid="closed-captions-button" aria-label="Turn on live captions">Turn on live captions</div>');
		assert.ok(findCaptionToggle(on));
		const off = parseHtml('<div data-tid="closed-captions-button" aria-label="Turn off live captions">Turn off live captions</div>');
		assert.strictEqual(findCaptionToggle(off), null);
		assert.strictEqual(findCaptionToggle(parseHtml('<div></div>')), null);
	});
});
