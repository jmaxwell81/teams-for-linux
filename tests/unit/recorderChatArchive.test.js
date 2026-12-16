'use strict';

const { describe, it, test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseHtml } = require('./helpers/miniDom');
const { computeSince, buildChatMarkdown, findPreviousArchive, ChatArchiveSession } = require('../../app/plugins/recorder/chatArchive');
const { flagValue, parseDuration } = require('../../app/cliCommands');
const archiver = require('../../app/plugins/recorder/renderer/chatArchiver');
const captionTool = require('../../app/plugins/recorder/renderer/captionRecorder');

const { scrollAndCollect } = archiver.helpers;
const THREAD = '19:chat_AAAA@unq.gbl.spaces';
const OTHER = '19:other_BBBB@thread.v2';

describe('computeSince', () => {
	const zone = process.env.TZ;
	afterEach(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; });

	it('today is local midnight; all is unbounded', () => {
		process.env.TZ = 'America/New_York';
		const now = new Date(2026, 11, 4, 15, 30).getTime(); // Fri 4 Dec 2026, local
		assert.strictEqual(computeSince('today', now), new Date(2026, 11, 4).getTime());
		assert.strictEqual(computeSince('all', now), null);
	});

	it('week starts Monday 00:00 local by default and is configurable', () => {
		process.env.TZ = 'America/New_York';
		const fri = new Date(2026, 11, 4, 15, 30).getTime();
		assert.strictEqual(computeSince('week', fri), new Date(2026, 10, 30).getTime()); // Mon 30 Nov
		assert.strictEqual(computeSince('week', fri, 0), new Date(2026, 10, 29).getTime()); // Sun 29 Nov
		const monday = new Date(2026, 10, 30, 0, 5).getTime();
		assert.strictEqual(computeSince('week', monday), new Date(2026, 10, 30).getTime());
		const sunday = new Date(2026, 11, 6, 23, 0).getTime();
		assert.strictEqual(computeSince('week', sunday), new Date(2026, 10, 30).getTime());
	});

	it('is exact across a DST change (calendar days, not 24h blocks)', () => {
		process.env.TZ = 'Europe/London';
		const afterShift = new Date(2026, 2, 30, 12, 0).getTime(); // Mon 30 Mar 2026, clocks went forward 29 Mar
		assert.strictEqual(computeSince('week', afterShift), new Date(2026, 2, 30).getTime());
		const wed = new Date(2026, 3, 1, 9, 0).getTime();
		const since = new Date(computeSince('week', wed));
		assert.deepStrictEqual([since.getMonth(), since.getDate(), since.getHours()], [2, 30, 0]);
	});

	it('rejects an unknown range', () => assert.throws(() => computeSince('month'), /unknown range/));
});

// A virtualised list: only a window of messages is "mounted"; more history loads as the user nears the top.
function fakeList({ total, perPage = 10, spacingMs = 60_000, base = 1_781_000_000_000 }) {
	const scroller = { scrollTop: 400, clientHeight: 100, loaded: perPage };
	const msg = (i) => ({ id: String(base + i * spacingMs), author: 'Kim', text: `m${i}`, ts: base + i * spacingMs });
	return {
		scroller,
		getMessages: () => Array.from({ length: Math.min(scroller.loaded, total) }, (_, k) => msg(total - 1 - k)),
		// each "wait" the list loads another page when the user is near the top
		wait: async () => { if (scroller.scrollTop < 200 && scroller.loaded < total) { scroller.loaded += perPage; scroller.scrollTop = 400; } },
		msg,
	};
}

describe('scrollAndCollect', () => {
	it('scrolls back until the top of the history and reports it', async () => {
		const list = fakeList({ total: 35 });
		const got = [];
		const r = await scrollAndCollect({ ...list, sinceMs: null, onBatch: (m) => got.push(...m) });
		assert.strictEqual(r.reason, 'top-reached');
		assert.strictEqual(r.reachedTop, true);
		assert.strictEqual(new Set(got.map((m) => m.id)).size, 35);
		assert.strictEqual(got.length, 35, 'each message delivered once');
	});

	it('stops as soon as a message older than the range start has been seen', async () => {
		const list = fakeList({ total: 200 });
		const since = list.msg(150).ts;
		const got = [];
		const r = await scrollAndCollect({ ...list, sinceMs: since, onBatch: (m) => got.push(...m) });
		assert.strictEqual(r.reason, 'range-start-passed');
		assert.strictEqual(r.reachedTop, false);
		assert.ok(got.length < 200, 'did not scroll through the whole history');
		assert.ok(got.some((m) => m.ts < since));
	});

	it('honours a range start that moves mid-run (incremental mode)', async () => {
		const list = fakeList({ total: 200 });
		let since = null;
		const got = [];
		const r = await scrollAndCollect({
			...list, sinceMs: () => since,
			onBatch: (m) => { got.push(...m); since = list.msg(190).ts; },
		});
		assert.strictEqual(r.reason, 'range-start-passed');
		assert.ok(got.length <= 30);
	});

	it('a cancel returns what was captured so far', async () => {
		const list = fakeList({ total: 200 });
		let calls = 0;
		const got = [];
		const r = await scrollAndCollect({ ...list, sinceMs: null, onBatch: (m) => got.push(...m), isCancelled: () => ++calls > 3 });
		assert.strictEqual(r.reason, 'cancelled');
		assert.strictEqual(r.captured, got.length);
		assert.ok(got.length > 0);
	});

	it('waits for slow history loading before declaring the top', async () => {
		const list = fakeList({ total: 20 });
		let slow = 0;
		const wait = async () => { if (list.scroller.scrollTop <= 0 && list.scroller.loaded < 20 && ++slow === 2) list.scroller.loaded = 20; };
		const got = [];
		const r = await scrollAndCollect({ ...list, wait, sinceMs: null, onBatch: (m) => got.push(...m) });
		assert.strictEqual(got.length, 20);
		assert.strictEqual(r.reachedTop, true);
	});
});

describe('chat message selectors (pinned against synthetic markup; no captured fixture has a human message)', () => {
	const doc = parseHtml(
		`<div data-thread="${THREAD}"><div data-tid="chat-pane-item"><span data-person-mri="x" aria-label="Lee, Kim"></span>` +
		'<div id="message-body-1781716701652" data-mid="1781716701652">' +
		'<div data-tid="quoted-reply-card">Ann: can you send the deck?</div>' +
		'<div id="content-1781716701652">Sent it <a href="https://example.test/deck">deck</a></div>' +
		'<span data-tid="message-edited"></span>' +
		'<span data-tid="file-card-name">Deck.pptx</span>' +
		'<span data-tid="message-reaction" aria-label="2 Like reactions"></span></div></div></div>',
	);

	it('extracts author, time, text, link, edit marker, attachment name, reply context and reactions', () => {
		const m = captionTool.helpers.parseChatMessage(doc.querySelector('[id^="message-body-"]'), doc);
		assert.strictEqual(m.author, 'Lee, Kim');
		assert.strictEqual(m.ts, 1781716701652);
		assert.match(m.text, /Sent it deck <https:\/\/example\.test\/deck>/);
		assert.strictEqual(m.edited, true);
		assert.deepStrictEqual(m.attachments, ['Deck.pptx']);
		assert.match(m.replyTo, /can you send the deck/);
		assert.deepStrictEqual(m.reactions, ['2 Like reactions']);
		assert.strictEqual(m.threadId, THREAD);
	});
});

const m = (id, ts, extra = {}) => ({ id, author: 'Kim', text: `text ${id}`, ts, threadId: THREAD, ...extra });
const DAY = 86400000;

describe('ChatArchiveSession', () => {
	let base;
	beforeEach(() => { base = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-archive-')); });
	afterEach(() => fs.rmSync(base, { recursive: true, force: true }));
	const read = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));

	it('writes the meeting-shaped folder with kind=chat, range, count and whether the top was reached', () => {
		const now = Date.now();
		const s = new ChatArchiveSession({ baseDir: base, range: 'all', since: null, threadId: THREAD });
		s.setTitle('Project: chat');
		s.add([m('2', now - 1000), m('1', now - 2000, { replyTo: 'earlier', reactions: ['1 Like'] })]);
		const dir = s.finish({ reason: 'top-reached', reachedTop: true });
		const meta = read(dir);
		assert.deepStrictEqual([meta.kind, meta.range, meta.messageCount, meta.reachedTopOfHistory, meta.state], ['chat', 'all', 2, true, 'complete']);
		assert.deepStrictEqual(meta.transcript.map((e) => e.id), ['1', '2'], 'oldest first');
		assert.strictEqual(meta.threadId, THREAD);
		assert.match(path.basename(dir), /^\d{4}-\d{2}-\d{2}_\d{4} Chat - Project chat$/);
		const md = fs.readFileSync(path.join(dir, 'transcript.md'), 'utf8');
		assert.match(md, /\| \*\*Reached the start of the history\*\* \| yes \|/);
		assert.match(md, /> earlier\n\*\*\[\d\d:\d\d\]\*\* \*\*Kim:\*\* text 1/);
	});

	it('drops messages before the range start and messages of another thread', () => {
		const now = Date.now();
		const s = new ChatArchiveSession({ baseDir: base, range: 'today', since: now - DAY, threadId: THREAD });
		s.add([m('new', now - 1000), m('old', now - 3 * DAY), m('x', now - 500, { threadId: OTHER })]);
		assert.strictEqual(s.count, 1);
		assert.strictEqual(read(s.finish({ reason: 'x', reachedTop: false })).transcript[0].id, 'new');
	});

	it('a cancel or an error still saves what was captured, marked partial', () => {
		const s = new ChatArchiveSession({ baseDir: base, range: 'all', since: null, threadId: THREAD });
		s.add([m('1', Date.now())]);
		const meta = read(s.finish({ reason: 'cancelled', reachedTop: false }));
		assert.deepStrictEqual([meta.state, meta.endReason, meta.messageCount, meta.reachedTopOfHistory], ['partial', 'cancelled', 1, false]);
	});

	it('saves nothing when nothing was captured', () => {
		const s = new ChatArchiveSession({ baseDir: base, range: 'all', since: null, threadId: THREAD });
		assert.strictEqual(s.finish({ reason: 'no-chat-open', reachedTop: false }), null);
		assert.deepStrictEqual(fs.readdirSync(base), []);
	});

	it('incremental: appends only newer messages to the earlier archive and says so in meta.json', () => {
		const now = Date.now();
		const first = new ChatArchiveSession({ baseDir: base, range: 'all', since: null, threadId: THREAD });
		first.add([m('1', now - 3000), m('2', now - 2000)]);
		const dir = first.finish({ reason: 'top-reached', reachedTop: true });

		const prev = findPreviousArchive(base, THREAD);
		assert.strictEqual(prev.dir, dir);
		assert.strictEqual(findPreviousArchive(base, OTHER), null);

		const second = new ChatArchiveSession({ baseDir: base, range: 'all', since: null, threadId: THREAD, previous: prev });
		second.add([m('2', now - 2000), m('3', now - 1000)]);
		assert.strictEqual(second.added, 1);
		const meta = read(second.finish({ reason: 'range-start-passed', reachedTop: false }));
		assert.strictEqual(second.dir, dir, 'same folder');
		assert.deepStrictEqual(meta.transcript.map((e) => e.id), ['1', '2', '3']);
		assert.deepStrictEqual(meta.incremental, { appendedToExisting: true, messagesAdded: 1, previousNewest: now - 2000 });
		assert.strictEqual(meta.reachedTopOfHistory, true, 'remembers the earlier archive reached the top');
	});

	it('an edit seen on a re-read replaces the stored line instead of duplicating it', () => {
		const s = new ChatArchiveSession({ baseDir: base, range: 'all', since: null, threadId: THREAD });
		s.add([m('1', Date.now())]);
		s.add([m('1', Date.now(), { text: 'text edited', edited: true })]);
		const meta = read(s.finish({ reason: 'x', reachedTop: false }));
		assert.deepStrictEqual(meta.transcript.map((e) => [e.text, e.edited]), [['text edited', true]]);
	});
});

describe('buildChatMarkdown', () => {
	it('groups by local day', () => {
		const a = new Date(2026, 11, 3, 23, 50).getTime();
		const b = new Date(2026, 11, 4, 0, 10).getTime();
		const md = buildChatMarkdown({ title: 'T', range: 'week', reachedTop: false, since: a, entries: [
			{ timestamp: a, author: 'A', text: 'late' }, { timestamp: b, author: 'B', text: 'early', deleted: true },
		] });
		assert.match(md, /## 2026-12-03[\s\S]*\*\*\[23:50\]\*\* \*\*A:\*\* late[\s\S]*## 2026-12-04[\s\S]*\*\*\[00:10\]\*\* \*\*B:\*\* early _\(deleted\)_/);
	});
});

describe('command line', () => {
	it('reads flag values in both spellings (the plugins validate them)', () => {
		assert.strictEqual(flagValue(['app', '--archive-chat', 'week'], 'archive-chat'), 'week');
		assert.strictEqual(flagValue(['--archive-chat=today'], 'archive-chat'), 'today');
		assert.strictEqual(flagValue(['--keep-alive'], 'keep-alive'), '');
		assert.strictEqual(flagValue(['--keep-alive=45m'], 'keep-alive'), '45m');
		assert.strictEqual(flagValue([], 'archive-chat'), null);
	});

	it('parseDuration accepts s/m/h within one second to 24 hours', () => {
		assert.strictEqual(parseDuration('90s'), 90000);
		assert.strictEqual(parseDuration('2h'), 7200000);
		assert.strictEqual(parseDuration('1.5h'), 5400000);
		assert.strictEqual(parseDuration('0m'), null);
		assert.strictEqual(parseDuration('48h'), null);
		assert.strictEqual(parseDuration('x'), null);
	});
});

test("pictures sent with a chat message are saved under images/ and linked in the transcript", () => {
  const os = require("node:os");
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "chatpic-"));
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16)]);
  const session = new ChatArchiveSession({ baseDir: base, range: "all", since: null, threadId: "19:a@thread.v2" });
  session.setTitle("Pics");
  session.add([
    { id: "m1", author: "Ann", ts: Date.now(), text: "look", images: [{ src: "https://x/y", alt: "diagram", data: png.toString("base64") }, { src: "", alt: "bad", data: Buffer.from("not an image at all").toString("base64") }] },
  ]);
  const dir = session.finish({ reason: "done", reachedTop: true });
  const files = fs.readdirSync(path.join(dir, "images"));
  assert.equal(files.length, 1);
  assert.match(fs.readFileSync(path.join(dir, "transcript.md"), "utf8"), /!\[diagram\]\(images\/[0-9a-f]{10}-1\.png\)/);
  fs.rmSync(base, { recursive: true, force: true });
});

test("a message's linked file is saved under files/ and the transcript links to it", () => {
  const base = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "chatfile-"));
  const session = new ChatArchiveSession({ baseDir: base, range: "all", since: null, threadId: "19:a@thread.v2" });
  session.add([{ id: "m1", author: "Ann", ts: Date.now(), text: "see attached", attachments: ["Plan.docx"], files: [{ name: "Plan.docx", href: "https://x.sharepoint.com/Plan.docx" }, { name: "bad", href: "file:///etc/passwd" }] }]);
  assert.deepEqual(session.pendingFiles().map((f) => f.name), ["Plan.docx"]);
  session.setFile("m1", "https://x.sharepoint.com/Plan.docx", Buffer.from("hello"));
  assert.equal(session.pendingFiles().length, 0);
  const dir = session.finish({ reason: "done", reachedTop: true });
  assert.equal(fs.readFileSync(path.join(dir, "files", "Plan.docx"), "utf8"), "hello");
  assert.match(fs.readFileSync(path.join(dir, "transcript.md"), "utf8"), /\[Plan\.docx\]\(files\/Plan\.docx\)/);
  fs.rmSync(base, { recursive: true, force: true });
});

test('chat folders start with "Chat - " after the date, without doubling a title that already has it', () => {
	const base = fs.mkdtempSync(path.join(os.tmpdir(), 'chatname-'));
	const name = (title) => {
		const session = new ChatArchiveSession({ baseDir: base, range: 'all', since: null, threadId: `19:${title.length}@thread.v2` });
		session.setTitle(title);
		session.add([{ id: `m${title.length}`, author: 'Ann', ts: Date.now(), text: 'hi' }]);
		return path.basename(session.finish({ reason: 'done', reachedTop: true })).replace(/^\d{4}-\d{2}-\d{2}_\d{4} /, '');
	};
	assert.strictEqual(name('McMullen, Don'), 'Chat - McMullen, Don');
	assert.strictEqual(name('CHAT - LA SAPC SLA'), 'Chat - LA SAPC SLA');
	assert.strictEqual(name('Full Chat - McMullen, Don!'), 'Chat - McMullen, Don!');
	fs.rmSync(base, { recursive: true, force: true });
});

test('a second run on the same chat adds only what is new to the same folder and keeps its notes, pictures and range', () => {
	const base = fs.mkdtempSync(path.join(os.tmpdir(), 'chatdelta-'));
	const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16)]);
	const thread = '19:delta@thread.v2';
	const first = new ChatArchiveSession({ baseDir: base, range: 'all', since: null, threadId: thread });
	first.setTitle('Delta');
	first.add([
		{ id: '1000', author: 'Ann', ts: 1000, text: 'one', images: [{ src: 'https://x/y', alt: 'pic', data: png.toString('base64') }] },
		{ id: '2000', author: 'Bob', ts: 2000, text: 'two' },
	]);
	first.setNotes('Agenda');
	const dir = first.finish({ reason: 'top-reached', reachedTop: true });

	const prev = findPreviousArchive(base, thread);
	assert.strictEqual(prev.dir, dir);
	const second = new ChatArchiveSession({ baseDir: base, range: 'today', since: 5000, threadId: thread, previous: prev });
	assert.strictEqual(second.appended, true);
	second.add([
		{ id: '2000', author: 'Bob', ts: 2000, text: 'two' }, // already there
		{ id: '9000', author: 'Ann', ts: 9000, text: 'three' },
	]);
	assert.strictEqual(second.added, 1);
	assert.strictEqual(second.finish({ reason: 'range-start-passed', reachedTop: false }), dir);
	assert.strictEqual(fs.readdirSync(base).length, 1); // no second folder
	const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
	assert.strictEqual(meta.messageCount, 3);
	assert.strictEqual(meta.range, 'all');
	assert.strictEqual(meta.reachedTopOfHistory, true);
	assert.strictEqual(meta.transcript[0].images[0].file.startsWith('images/'), true);
	const md = fs.readFileSync(path.join(dir, 'transcript.md'), 'utf8');
	assert.match(md, /## Notes\n\nAgenda/);
	assert.match(md, /three/);
	fs.rmSync(base, { recursive: true, force: true });
});
