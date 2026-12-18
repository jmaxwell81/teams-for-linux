'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { threadIdFromJoinUrl, seriesKeyOf } = require('../../app/plugins/recorder/meetingIdentity');
const { AgendaStore, validateAgenda } = require('../../app/plugins/recorder/agendaStore');
const { CalendarLink } = require('../../app/plugins/recorder/calendarLink');
const { findEarlier, matchKind, buildBrief, normalizeTitle } = require('../../app/plugins/recorder/preMeetingBrief');
const { BriefController } = require('../../app/plugins/recorder/briefController');
const { RecorderSession } = require('../../app/plugins/recorder/session');
const { relatedToRecording, relatedToEvent } = require('../../app/plugins/recorder/relatedMeetings');
const { registerRelatedIpc } = require('../../app/plugins/recorder/viewerRelated');
const { createRecorderTools } = require('../../app/plugins/recorder/mcpTools');

const THREAD = '19:meeting_AbC123-x_y@thread.v2';
const join = (t = THREAD, host = 'teams.microsoft.com') => `https://${host}/l/meetup-join/${encodeURIComponent(t)}/0?context=%7b%22Tid%22%3a%221%22%7d`;
const key = (s, a, b) => crypto.createHash('sha1').update(`${s}|${a}|${b}`).digest('hex').slice(0, 16);
const T0 = Date.parse('2026-12-18T10:00:00+01:00');
const iso = (ms) => new Date(ms).toISOString();
const ev = (subject, start, over = {}) => ({ key: key(subject, iso(start), iso(start + 1800000)), subject, start: iso(start), end: iso(start + 1800000), allDay: false, online: true, ...over });
const agendaOf = (events, over = {}) => ({ generatedAt: iso(T0 - 3600000), windowDays: 7, events, ...over });
const bus = (data) => ({ type: 'calendar.agenda', origin: 'outlook-ii', data });

let tmp;
before(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agenda-')); });
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('threadIdFromJoinUrl', () => {
	it('decodes an encoded link and a plain one', () => {
		assert.strictEqual(threadIdFromJoinUrl(join()), THREAD);
		assert.strictEqual(threadIdFromJoinUrl(`https://teams.microsoft.com/l/meetup-join/${THREAD}/0`), THREAD);
	});
	it('accepts other Teams hosts and other thread suffixes, and a double-encoded segment', () => {
		assert.strictEqual(threadIdFromJoinUrl(join(THREAD, 'teams.microsoft.us')), THREAD);
		assert.strictEqual(threadIdFromJoinUrl(join('19:meeting_Zz9@thread.skype')), '19:meeting_Zz9@thread.skype');
		assert.strictEqual(threadIdFromJoinUrl(`https://teams.live.com/l/meetup-join/${encodeURIComponent(encodeURIComponent(THREAD))}/0`), THREAD);
	});
	it('returns "" for anything that is not a valid link', () => {
		for (const bad of ['', null, undefined, 42, 'http://teams.microsoft.com/l/meetup-join/' + encodeURIComponent(THREAD), 'https://teams.microsoft.com/l/channel/x', join('19:abc@thread.v2'), join('19:meeting_@thread.v2'), `https://teams.microsoft.com/l/meetup-join/%E0%A4%A/0`, `https://x.test/l/meetup-join/${encodeURIComponent(THREAD)} /0`, join().slice(0, 12) + ' ' + join().slice(12), 'https://x.test/' + 'a'.repeat(700)]) {
			assert.strictEqual(threadIdFromJoinUrl(bad), '', String(bad).slice(0, 40));
		}
	});
	it('seriesKey is the thread, else the sha1 of the normalized subject', () => {
		assert.strictEqual(seriesKeyOf({ joinUrl: join(), subject: 'x' }), THREAD);
		assert.strictEqual(seriesKeyOf({ subject: 'Weekly sync (room 4) #3' }), crypto.createHash('sha1').update(normalizeTitle('Weekly sync')).digest('hex'));
		assert.strictEqual(seriesKeyOf({ subject: '' }), '');
	});
});

describe('agenda validation', () => {
	const ok = (data) => validateAgenda(data);
	it('accepts the contract example and derives thread and series', () => {
		const a = ok(agendaOf([ev('Weekly sync', T0, { joinUrl: join(), organizer: 'Ann', location: 'Room', recurring: true, attendees: ['Ann', 'Bob'] }), ev('Later', T0 - 7200000)]));
		assert.strictEqual(a.events.length, 2);
		assert.deepStrictEqual(a.events.map((e) => e.subject), ['Later', 'Weekly sync']); // sorted by start
		assert.strictEqual(a.events[1].threadId, THREAD);
		assert.strictEqual(a.events[1].seriesKey, THREAD);
		assert.strictEqual(a.windowDays, 7);
	});
	it('drops a bad envelope whole', () => {
		const e = ev('A', T0);
		for (const bad of [null, [], 'x', {}, { ...agendaOf([e]), events: 'no' }, agendaOf([e], { generatedAt: '2026-12-18 10:00' }), agendaOf([e], { generatedAt: '2026-12-18T10:00:00' }), agendaOf([e], { windowDays: 0 }), agendaOf([e], { windowDays: 61 }), agendaOf([e], { windowDays: 1.5 })]) assert.strictEqual(ok(bad), null);
		const many = Array.from({ length: 151 }, (_, i) => ev(`m${i}`, T0 + i * 60000));
		assert.strictEqual(ok(agendaOf(many)), null);
		assert.strictEqual(ok(agendaOf(many.slice(0, 150))).events.length, 150);
		assert.strictEqual(ok(agendaOf([ev('A', T0, { attendees: Array.from({ length: 50 }, (_, i) => 'p'.repeat(100) + i) }), ...Array.from({ length: 140 }, (_, i) => ev(`m${i}`, T0 + i * 60000, { location: 'l'.repeat(120), organizer: 'o'.repeat(200) }))])), null); // over 64 KB
	});
	it('drops an event that breaks a rule and keeps the rest', () => {
		const good = ev('Good', T0);
		const bads = [
			{ ...good, key: 'ABCDEF0123456789' }, { ...good, key: 'abc' }, { ...good, subject: '' }, { ...good, subject: 'x'.repeat(201) }, { ...good, subject: 7 },
			{ ...good, start: 'tomorrow' }, { ...good, start: '2026-12-18T10:00:00' }, { ...good, end: good.start }, { ...good, allDay: 'no' }, { ...good, online: 1 }, { ...good, recurring: 'y' },
			{ ...good, joinUrl: 'http://teams.microsoft.com/l/meetup-join/x' }, { ...good, joinUrl: 'https://a.b/c d' }, { ...good, joinUrl: `https://a.b/${'x'.repeat(600)}` }, { ...good, joinUrl: 5 },
			{ ...good, location: 'l'.repeat(121) }, { ...good, organizer: 3 }, { ...good, attendees: 'Ann' }, { ...good, attendees: Array.from({ length: 51 }, () => 'a') }, { ...good, attendees: ['a', 4] }, null, 'x', [],
		];
		const a = ok(agendaOf([...bads, good]));
		assert.deepStrictEqual(a.events.map((e) => e.subject), ['Good']);
		assert.strictEqual(ok(agendaOf([good, good])).events.length, 1); // a repeated key
	});
	it('limits of exactly the maximum are accepted', () => {
		const e = ev('x'.repeat(200), T0, { location: 'l'.repeat(120), joinUrl: 'https://a.b/' + 'x'.repeat(588), attendees: Array.from({ length: 50 }, () => 'a') });
		assert.strictEqual(e.joinUrl.length, 600);
		assert.strictEqual(ok(agendaOf([e])).events.length, 1);
	});
});

describe('AgendaStore', () => {
	it('keeps the latest valid agenda, ignores invalid and older ones, and survives a restart', () => {
		const file = path.join(tmp, 'a1', 'agenda.json');
		const s = new AgendaStore({ file });
		assert.strictEqual(s.onBusEvent(bus({ nope: 1 })), false);
		assert.strictEqual(s.onBusEvent({ type: 'calendar.event.current', data: agendaOf([]) }), false);
		assert.strictEqual(s.onBusEvent(bus(agendaOf([ev('A', T0)]))), true);
		assert.strictEqual(s.onBusEvent(bus(agendaOf([ev('Old', T0)], { generatedAt: iso(T0 - 9e6) }))), false);
		assert.strictEqual(s.agenda().events[0].subject, 'A');
		assert.deepStrictEqual(fs.readdirSync(path.dirname(file)), ['agenda.json']); // no temp file left
		const again = new AgendaStore({ file });
		assert.strictEqual(again.agenda().events[0].subject, 'A');
		assert.ok(fs.statSync(file).size < 64 * 1024);
	});
	it('starts empty from a damaged, oversize or invalid file', () => {
		const f = path.join(tmp, 'bad.json');
		for (const content of ['{not json', JSON.stringify({ events: [] }), 'x'.repeat(70 * 1024)]) {
			fs.writeFileSync(f, content);
			assert.strictEqual(new AgendaStore({ file: f }).agenda(), null);
		}
		assert.strictEqual(new AgendaStore({ file: path.join(tmp, 'missing.json') }).agenda(), null);
	});
	it('upcoming, eventAt and byKey', () => {
		const s = new AgendaStore();
		const a = ev('A', T0), b = ev('B', T0 + 3600000), c = ev('All day', T0, { allDay: true });
		s.onBusEvent(bus(agendaOf([a, b, c])));
		assert.strictEqual(s.upcoming(T0 - 5 * 60000, 10 * 60000).subject, 'A');
		assert.strictEqual(s.upcoming(T0 - 5 * 60000, 60000), null);
		assert.strictEqual(s.upcoming(T0 + 40 * 60000, 3 * 3600000).subject, 'B'); // A has ended
		assert.deepStrictEqual(s.upcomingList(T0, 3 * 3600000).map((e) => e.subject), ['A', 'B']);
		assert.strictEqual(s.eventAt(T0 + 60000).subject, 'A');
		assert.strictEqual(s.eventAt(T0 - 15 * 60000), null);
		assert.strictEqual(s.byKey(b.key).subject, 'B');
		assert.strictEqual(s.byKey('0'.repeat(16)), null);
	});
});

describe('CalendarLink with an agenda', () => {
	const mk = (events, current) => {
		const cal = new CalendarLink({ agendaFile: path.join(tmp, `cl-${Math.random()}.json`) });
		cal.onBusEvent(bus(agendaOf(events)));
		if (current) cal.onBusEvent({ type: 'calendar.event.current', data: current });
		return cal;
	};
	it('merges the agenda and the current event without duplicating it', () => {
		const a = ev('Weekly sync', T0, { joinUrl: join() });
		const cal = mk([a], { subject: 'weekly SYNC', start: T0, end: T0 + 1800000, attendees: ['Ann'] });
		const list = cal.upcomingList(T0, 600000);
		assert.strictEqual(list.length, 1);
		assert.strictEqual(list[0].key, a.key);
		assert.deepStrictEqual(list[0].attendees, ['Ann']); // taken from the current event
	});
	it('accepts the optional key and joinUrl of a current event', () => {
		const cal = mk([], { subject: 'S', start: T0, end: T0 + 1800000, key: 'abcdef0123456789', joinUrl: join() });
		const e = cal.at(T0);
		assert.strictEqual(e.key, 'abcdef0123456789');
		assert.strictEqual(e.threadId, THREAD);
	});
	it('identify prefers the event with the reported thread, even a few hours off', () => {
		const a = ev('Standup', T0, { joinUrl: join('19:meeting_Other@thread.v2') });
		const b = ev('Review', T0 - 1800000 * 2, { joinUrl: join() });
		const cal = mk([a, b]);
		assert.strictEqual(cal.identify(T0 + 60000, []).subject, 'Standup');
		assert.strictEqual(cal.identify(T0 + 60000, [THREAD]).subject, 'Review');
		assert.strictEqual(cal.identify(T0 + 60000, ['19:meeting_nope@thread.v2']).subject, 'Standup');
		assert.strictEqual(cal.identify(T0 + 10 * 3600000, [THREAD]), null);
	});
	it('closest start wins when several windows hold the start', () => {
		const cal = mk([ev('Long', T0 - 600000), ev('Near', T0 - 60000)]);
		assert.strictEqual(cal.at(T0).subject, 'Near');
	});
});

// A save folder of synthetic recordings.
function rec(base, name, meta, { summary = true } = {}) {
	const dir = path.join(base, name);
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ state: 'complete', transcript: [], ...meta }));
	if (summary) fs.writeFileSync(path.join(dir, 'summary.md'), '# S\n\n## Decisions\n- Ship it\n');
	return dir;
}
const when = (day) => `2026-11-${String(day).padStart(2, '0')}T09:00:00.000Z`;

describe('linking order', () => {
	let base;
	before(() => {
		base = path.join(tmp, 'link');
		fs.mkdirSync(base);
		rec(base, '2026-11-02 Thread', { title: 'Totally different', recordedAt: when(2), threads: [THREAD] });
		rec(base, '2026-11-03 Series', { title: 'Zzz', recordedAt: when(3), calendar: { seriesKey: 'abc', joinUrl: 'https://x.test/j' } });
		rec(base, '2026-11-04 Subject', { title: 'Zzz', recordedAt: when(4), calendar: { subject: 'WEEKLY Sync (Room)' } });
		rec(base, '2026-11-05 Title', { title: 'Weekly sync #5', recordedAt: when(5) });
		rec(base, '2026-11-06 People', { title: 'Other', recordedAt: when(6), participants: ['Ann A', 'Bob B'] });
		rec(base, '2026-11-07 Legacy', { title: 'Weekly sync', recordedAt: when(7), participants: ['Ann A', 'Bob B'] });
		rec(base, '2026-11-08 Calthread', { title: 'Q', recordedAt: when(8), calendar: { seriesKey: THREAD } });
	});
	const want = { title: 'Weekly sync', attendees: ['Ann A', 'Bob B'], calendar: { threadId: THREAD, seriesKey: 'abc', joinUrl: 'https://x.test/j', subject: 'Weekly Sync (Room)' } };
	it('matchKind order: thread, series, subject, title, attendees', () => {
		assert.strictEqual(matchKind(want, { threads: [THREAD] }), 'thread');
		assert.strictEqual(matchKind(want, { calendar: { seriesKey: THREAD } }), 'thread');
		assert.strictEqual(matchKind(want, { calendar: { seriesKey: 'abc' } }), 'series');
		assert.strictEqual(matchKind(want, { calendar: { joinUrl: 'https://x.test/j' } }), 'series');
		assert.strictEqual(matchKind(want, { calendar: { subject: 'weekly sync (room)' } }), 'subject');
		assert.strictEqual(matchKind(want, { title: 'Weekly sync 2026-11-01' }), 'title');
		assert.strictEqual(matchKind(want, { title: 'x', participants: ['Bob B', 'Ann A'] }), 'attendees');
		assert.strictEqual(matchKind(want, { title: 'x' }), null);
		assert.strictEqual(matchKind({ title: '', calendar: { threadId: '' } }, { threads: [], calendar: {} }), null); // no empty match
	});
	it('orders strongest then newest, with legacy recordings still found', () => {
		const r = findEarlier({ saveDir: base, ...want, before: Date.parse(when(20)), max: 10 });
		assert.deepStrictEqual(r.map((x) => `${x.folder.slice(11)}:${x.by}`), ['Calthread:thread', 'Thread:thread', 'Series:series', 'Subject:subject', 'Legacy:title', 'Title:title', 'People:attendees']);
	});
	it('a strong match is not lost to the cap behind newer weaker ones', () => {
		const r = findEarlier({ saveDir: base, ...want, before: Date.parse(when(20)), max: 2 });
		assert.deepStrictEqual(r.map((x) => x.by), ['thread', 'thread']);
		const noThread = findEarlier({ saveDir: base, title: 'Weekly sync', attendees: ['Ann A', 'Bob B'], before: Date.parse(when(20)), max: 1 });
		assert.strictEqual(noThread[0].by, 'title'); // legacy call shape still works
	});
	it('ignores later recordings, the excluded folder, and folders without a summary', () => {
		const r = findEarlier({ saveDir: base, ...want, before: Date.parse(when(3)), max: 10 });
		assert.deepStrictEqual(r.map((x) => x.folder), ['2026-11-02 Thread']);
		assert.strictEqual(findEarlier({ saveDir: base, ...want, before: Date.parse(when(3)), exclude: path.join(base, '2026-11-02 Thread') }).length, 0);
		rec(base, '2026-11-09 NoSummary', { title: 'Weekly sync', recordedAt: when(9) }, { summary: false });
		assert.ok(!findEarlier({ saveDir: base, ...want, before: Date.parse(when(20)), max: 20 }).some((x) => x.folder.includes('NoSummary')));
		assert.ok(findEarlier({ saveDir: base, ...want, before: Date.parse(when(20)), max: 20, requireSummary: false }).some((x) => x.folder.includes('NoSummary')));
	});
	it('the brief says how each earlier meeting was linked', () => {
		const b = buildBrief({ saveDir: base, ...want, before: Date.parse(when(20)) });
		assert.match(b.markdown, /### Earlier meetings/);
		assert.match(b.markdown, /\(same meeting chat\)/);
	});
	it('relatedToRecording links by the recording\'s own thread and calendar, and relatedToEvent by the event', () => {
		const cur = rec(base, '2026-11-15 Current', { title: 'Renamed by Teams', recordedAt: when(15), threads: [THREAD, '19:abc@unq.gbl.spaces'], calendar: { subject: 'Weekly Sync (Room)', seriesKey: THREAD, joinUrl: join() } });
		const r = relatedToRecording({ saveDir: base, dir: cur });
		assert.strictEqual(r[0].by, 'thread');
		assert.ok(r.every((x) => x.dir !== cur && Date.parse(x.recordedAt) < Date.parse(when(15))));
		assert.strictEqual(r[0].label, 'same meeting chat');
		assert.deepStrictEqual(relatedToRecording({ saveDir: base, dir: path.join(base, 'nope') }), []);
		const e = relatedToEvent({ saveDir: base, event: { subject: 'Weekly sync', start: Date.parse(when(20)), attendees: [], threadId: THREAD, seriesKey: THREAD, joinUrl: '' } });
		assert.strictEqual(e[0].by, 'thread');
	});
});

describe('identity on a recording', () => {
	it('is written to meta.json with the exact subject and a series key', () => {
		const s = new RecorderSession({ baseDir: path.join(tmp, 'sess'), startTime: T0 });
		s.setTitle('Meeting');
		s.open();
		s.setCalendar({ key: 'abcdef0123456789', subject: 'Weekly sync', start: T0, end: T0 + 1800000, joinUrl: join(), seriesKey: THREAD, extra: 'dropped' });
		s.checkpoint();
		const meta = JSON.parse(fs.readFileSync(path.join(s.dir, 'meta.json'), 'utf8'));
		assert.deepStrictEqual(meta.calendar, { key: 'abcdef0123456789', subject: 'Weekly sync', start: iso(T0), end: iso(T0 + 1800000), joinUrl: join(), seriesKey: THREAD });
		assert.strictEqual(meta.title, 'Meeting'); // the title is not changed by the identity
		s.setCalendar(null);
		s.checkpoint();
		assert.strictEqual('calendar' in JSON.parse(fs.readFileSync(path.join(s.dir, 'meta.json'), 'utf8')), false);
	});
	it('clamps hostile fields', () => {
		const s = new RecorderSession({ baseDir: path.join(tmp, 'sess2'), startTime: T0 });
		s.setCalendar({ key: 'k'.repeat(500), subject: 's'.repeat(500), start: 'bad', end: {}, joinUrl: 5, seriesKey: 'z'.repeat(500) });
		const c = s.calendar;
		assert.ok(c.key.length <= 64 && c.subject.length <= 200 && c.seriesKey.length <= 200);
		assert.strictEqual(c.start, '');
		assert.strictEqual(c.joinUrl, '');
	});
});

describe('brief trigger from the agenda', () => {
	const mk = (events, { config = {}, build } = {}) => {
		const cal = new CalendarLink({ agendaFile: path.join(tmp, `bc-${Math.random()}.json`) });
		cal.onBusEvent(bus(agendaOf(events)));
		const st = { now: T0 - 90 * 60000, notes: 0, built: [], recording: false };
		const c = new BriefController({ getConfig: () => config, getSaveDir: () => tmp, calendar: cal, isRecording: () => st.recording, isInCall: () => false, notify: () => st.notes++, onChange: () => {}, now: () => st.now, build: build ?? ((o) => (st.built.push(o), { markdown: 'Last time: x', sources: ['a'] })) });
		return { c, st };
	};
	it('shows the card up to leadMinutes ahead (agenda knows hours ahead), not before', async () => {
		const { c, st } = mk([ev('Weekly sync', T0, { joinUrl: join() })], { config: { leadMinutes: 120 } });
		assert.strictEqual(await c.check(), true); // 90 minutes ahead
		assert.deepStrictEqual(st.built[0].calendar, { threadId: THREAD, seriesKey: THREAD, joinUrl: join(), subject: 'Weekly sync' });
		const late = mk([ev('Weekly sync', T0)], { config: { leadMinutes: 30 } });
		assert.strictEqual(await late.c.check(), false);
		late.st.now = T0 - 20 * 60000;
		assert.strictEqual(await late.c.check(), true);
		const huge = mk([ev('Weekly sync', T0 + 3 * 3600000)], { config: { leadMinutes: 9999 } }); // clamped to 120
		assert.strictEqual(await huge.c.check(), false);
	});
	it('default lead is 5 minutes', async () => {
		const { c, st } = mk([ev('A', T0)]);
		assert.strictEqual(await c.check(), false);
		st.now = T0 - 4 * 60000;
		assert.strictEqual(await c.check(), true);
	});
	it('one card per occurrence, and a closed card stays closed', async () => {
		const { c, st } = mk([ev('A', T0)], { config: { leadMinutes: 120 } });
		assert.strictEqual(await c.check(), true);
		assert.strictEqual(await c.check(), false);
		assert.strictEqual(st.notes, 1);
		c.dismiss();
		st.now += 60000;
		assert.strictEqual(await c.check(), false);
		assert.strictEqual(c.view(), null);
	});
	it('a prepared meeting does not hide the next one', async () => {
		const { c, st } = mk([ev('A', T0 - 600000), ev('B', T0 + 600000)], { config: { leadMinutes: 60 } });
		st.now = T0;
		assert.strictEqual(await c.check(), true);
		assert.strictEqual(c.view().title, 'A');
		c.dismiss();
		assert.strictEqual(await c.check(), true);
		assert.strictEqual(c.view().title, 'B');
	});
	it('falls back to the current-event path without an agenda', async () => {
		const cal = new CalendarLink();
		cal.onBusEvent({ type: 'calendar.event.current', data: { subject: 'Solo', start: T0, end: T0 + 1800000, attendees: [] } });
		const c = new BriefController({ getConfig: () => ({}), getSaveDir: () => tmp, calendar: cal, isRecording: () => false, isInCall: () => false, notify() {}, onChange() {}, now: () => T0 - 120000, build: () => ({ markdown: 'x', sources: [] }) });
		assert.strictEqual(await c.check(), true);
		assert.strictEqual(c.view().title, 'Solo');
	});
});

describe('bus subscription and viewer channel', () => {
	it('subscribes to calendar.agenda by default', () => {
		const src = fs.readFileSync(path.join(__dirname, '../../app/plugins/appbus/bus.js'), 'utf8');
		assert.match(src, /types: o\.types \?\? \[[^\]]*"calendar\.agenda"/);
	});
	it('the related channel is commented, viewer-only and checks the open folder', () => {
		const base = path.join(tmp, 'ipc');
		const dir = rec(base, '2026-11-10 A', { title: 'Weekly', recordedAt: when(10) });
		rec(base, '2026-11-01 Old', { title: 'Weekly', recordedAt: when(1) });
		const handlers = new Map();
		let folder = dir;
		let fromViewer = true;
		registerRelatedIpc({ ipc: { handle: (c, f) => handlers.set(c, f) }, fromViewer: () => fromViewer, getFolder: () => folder, getSaveDir: () => base });
		const h = handlers.get('plugin:recorder:local-viewer-related');
		assert.strictEqual(h({}).items[0].by, 'title');
		fromViewer = false;
		assert.strictEqual(h({}).ok, false);
		fromViewer = true;
		for (const bad of [null, tmp, path.join(base, '..', 'link'), '/etc']) { folder = bad; assert.strictEqual(h({}).ok, false, String(bad)); }
		const src = fs.readFileSync(path.join(__dirname, '../../app/plugins/recorder/viewerRelated.js'), 'utf8');
		assert.match(src, /\/\/ [^\n]*\n\s+ipc\.handle\("plugin:recorder:local-viewer-related"/);
	});
});

describe('MCP agenda tools', () => {
	let tools, base, events;
	before(() => {
		base = path.join(tmp, 'mcp');
		rec(base, '2026-11-02 A', { title: 'Weekly', recordedAt: when(2), threads: [THREAD] });
		rec(base, '2026-11-03 B', { title: 'Weekly', recordedAt: when(3) }, { summary: false });
		const cal = new CalendarLink();
		cal.onBusEvent(bus(agendaOf([ev('Weekly sync', Date.now() + 3600000, { joinUrl: join() }), ev('Unrelated', Date.now() + 7200000)])));
		events = cal.ahead(Date.now());
		const manager = { isEnabled: () => true, agendaEvents: () => cal.ahead(Date.now()), agendaEvent: (k) => cal.byKey(k) };
		tools = createRecorderTools({ manager, saveDir: base });
	});
	it('are listed as read-only', () => {
		for (const n of ['recorder_agenda', 'recorder_related_meetings']) assert.strictEqual(tools.tools.find((t) => t.name === n).write, false);
	});
	it('recorder_agenda lists events with the number of linked recordings, marked untrusted', () => {
		const r = tools.call('recorder_agenda', {});
		assert.strictEqual(r.ok, true);
		assert.ok(r.untrusted);
		assert.deepStrictEqual(r.events.map((e) => [e.subject, e.earlierRecordings, e.online]), [['Weekly sync', 1, true], ['Unrelated', 0, true]]);
		assert.strictEqual(tools.call('recorder_agenda', { limit: 1 }).events.length, 1);
		assert.strictEqual(tools.call('recorder_agenda', { limit: 0 }).ok, false);
	});
	it('recorder_related_meetings by eventKey and by folder', () => {
		const r = tools.call('recorder_related_meetings', { eventKey: events[0].key });
		assert.deepStrictEqual(r.related.map((x) => [x.folder, x.by, x.summaryFile]), [['2026-11-02 A', 'thread', '2026-11-02 A/summary.md']]);
		assert.ok(r.untrusted);
		const dir = rec(base, '2026-11-10 C', { title: 'Weekly', recordedAt: when(10) });
		const f = tools.call('recorder_related_meetings', { folder: path.basename(dir) });
		assert.deepStrictEqual(f.related.map((x) => [x.folder, x.by, x.summaryFile]), [['2026-11-03 B', 'title', null], ['2026-11-02 A', 'title', '2026-11-02 A/summary.md']]);
		assert.ok(!JSON.stringify(f).includes(base)); // no absolute path
	});
	it('refuses bad input', () => {
		assert.strictEqual(tools.call('recorder_related_meetings', {}).ok, false);
		assert.strictEqual(tools.call('recorder_related_meetings', { folder: 'x', eventKey: '0123456789abcdef' }).ok, false);
		assert.strictEqual(tools.call('recorder_related_meetings', { eventKey: '0123456789abcdef' }).ok, false);
		assert.strictEqual(tools.call('recorder_related_meetings', { folder: '../x' }).ok, false);
		assert.strictEqual(tools.call('recorder_related_meetings', { eventKey: 'short' }).ok, false);
	});
});
