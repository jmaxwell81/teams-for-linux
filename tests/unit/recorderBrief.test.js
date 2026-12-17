'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const B = require('../../app/plugins/recorder/preMeetingBrief');
const { BriefController } = require('../../app/plugins/recorder/briefController');
const { CalendarLink } = require('../../app/plugins/recorder/calendarLink');
const { buildMarkdown } = require('../../app/plugins/recorder/markdown');
const { RecorderSession } = require('../../app/plugins/recorder/session');
const { buildBrief } = B;

const SUMMARY = `# Weekly sync

## Summary
- We talked.

## Decisions
- Ship v2 on Friday
- Drop the legacy export

## Action Items
- [ ] Send the deck (Owner: Ann, due: 2026-12-20)
- [ ] Book the room (Owner: Bob)

## Open Questions
- Who owns the pager rota?
`;

let base;
const rec = (name, { title = 'Weekly sync', recordedAt = '2026-12-01T10:00:00.000Z', participants = ['Ann', 'Bob'], summary = SUMMARY, extra = {} } = {}) => {
	const dir = path.join(base, name);
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ title, recordedAt, participants, state: 'complete', transcript: [], ...extra }));
	if (summary !== null) fs.writeFileSync(path.join(dir, 'summary.md'), summary);
	return dir;
};

beforeEach(() => { base = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-')); });
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

describe('summary section parsers', () => {
	it('reads Decisions and Open Questions bullets, in any bullet style', () => {
		assert.deepStrictEqual(B.parseDecisions(SUMMARY), ['Ship v2 on Friday', 'Drop the legacy export']);
		assert.deepStrictEqual(B.parseOpenQuestions(SUMMARY), ['Who owns the pager rota?']);
		assert.deepStrictEqual(B.parseDecisions('### Decisions made:\n* a\n1. b\n- [x] c'), ['a', 'b', 'c']);
	});
	it('drops None and stops at the next heading', () => {
		assert.deepStrictEqual(B.parseDecisions('## Decisions\n- None\n## Other\n- x'), []);
		assert.deepStrictEqual(B.parseOpenQuestions('## Open Questions\n- No open questions.'), []);
		assert.deepStrictEqual(B.parseDecisions('nothing here'), []);
		assert.deepStrictEqual(B.parseDecisions(null), []);
	});
	it('takes unanswered lines of a Questions and Answers section', () => {
		const md = '## Questions and Answers\n- Q1: A1\n- When is launch: unanswered\n';
		assert.deepStrictEqual(B.parseOpenQuestions(md), ['When is launch: unanswered']);
	});
	it('bounds a long line', () => {
		const long = 'x'.repeat(1000);
		assert.ok(B.parseDecisions(`## Decisions\n- ${long}`)[0].length <= 300);
	});
});

describe('matching', () => {
	it('normalizes titles', () => {
		assert.strictEqual(B.normalizeTitle('Re: Weekly Sync (Teams) 2026-12-01'), 'weekly sync');
		assert.strictEqual(B.normalizeTitle('Sprint 12 Review #3'), 'review');
		assert.strictEqual(B.normalizeTitle(''), '');
		assert.strictEqual(B.normalizeTitle(undefined), '');
	});
	it('makes order-free name keys without e-mail addresses', () => {
		assert.strictEqual(B.nameKey('Maxwell, Joel'), B.nameKey('Joel Maxwell'));
		assert.strictEqual(B.nameKey('Ann Lee <ann@x.com>'), B.nameKey('lee ann'));
		assert.strictEqual(B.nameKey(''), '');
	});
	it('matches by title, or by enough shared people', () => {
		assert.strictEqual(B.matchKind({ title: 'weekly sync' }, { title: 'Weekly Sync (2)', participants: [] }), 'title');
		assert.strictEqual(B.matchKind({ title: 'x', attendees: ['Ann Lee', 'Bob Ray', 'Cy Poe'] }, { title: 'other', participants: ['Lee, Ann', 'Ray, Bob'] }), 'attendees');
		assert.strictEqual(B.matchKind({ title: 'x', attendees: ['Ann Lee'] }, { title: 'other', participants: ['Ann Lee', 'Q', 'R'] }), 'attendees', 'a 1:1 needs one shared name');
		assert.strictEqual(B.matchKind({ title: 'x', attendees: ['Ann Lee', 'Bob Ray', 'Cy Poe', 'Di Fox'] }, { title: 'o', participants: ['Ann Lee', 'Z Z', 'Y Y'] }), null, 'one name out of a big group is not enough');
		assert.strictEqual(B.matchKind({ title: 'x', attendees: [] }, { title: 'o', participants: ['Ann'] }), null);
		assert.strictEqual(B.matchKind({ title: '', attendees: ['Ann'] }, { title: '', participants: ['Ann'] }), 'attendees');
	});
});

describe('findEarlier', () => {
	it('lists earlier summarized recordings of the same meeting, newest first, and leaves out the rest', () => {
		rec('2026-11-24 Weekly sync', { recordedAt: '2026-11-24T10:00:00.000Z' });
		rec('2026-12-01 Weekly sync', { recordedAt: '2026-12-01T10:00:00.000Z' });
		rec('2026-12-02 Other', { title: 'Lunch', participants: ['Zed'] });
		rec('2026-12-03 Weekly sync no summary', { summary: null });
		rec('2026-12-04 Weekly sync chat', { extra: { kind: 'chat' } });
		rec('2026-12-05 Weekly sync live', { extra: { state: 'recording' } });
		rec('2026-12-30 Weekly sync future', { recordedAt: '2026-12-30T10:00:00.000Z' });
		const got = B.findEarlier({ saveDir: base, title: 'Weekly sync', before: Date.parse('2026-12-08T10:00:00Z') });
		assert.deepStrictEqual(got.map((r) => r.folder), ['2026-12-01 Weekly sync', '2026-11-24 Weekly sync']);
		assert.strictEqual(got[0].by, 'title');
	});
	it('excludes the recording being made and respects max', () => {
		const a = rec('2026-12-01 Weekly sync');
		rec('2026-11-30 Weekly sync', { recordedAt: '2026-11-30T10:00:00.000Z' });
		assert.strictEqual(B.findEarlier({ saveDir: base, title: 'Weekly sync', exclude: a }).length, 1);
		assert.strictEqual(B.findEarlier({ saveDir: base, title: 'Weekly sync', max: 1 }).length, 1);
	});
	it('finds a meeting with a different title by attendees', () => {
		rec('2026-12-01 Team call', { title: 'Team call', participants: ['Lee, Ann', 'Ray, Bob'] });
		assert.strictEqual(B.findEarlier({ saveDir: base, title: 'Other name', attendees: ['Ann Lee', 'Bob Ray'] })[0].by, 'attendees');
	});
	it('is empty for a missing folder', () => {
		assert.deepStrictEqual(B.findEarlier({ saveDir: path.join(base, 'nope'), title: 'x' }), []);
	});
});

describe('buildBrief', () => {
	it('composes open items, decisions and open questions', () => {
		rec('2026-12-01 Weekly sync');
		const { markdown, sources } = buildBrief({ saveDir: base, title: 'Weekly sync' });
		assert.match(markdown, /^Last time: \*\*Weekly sync\*\*/);
		assert.match(markdown, /### Open action items\n- Ann: Send the deck \(due 2026-12-20\)\n- Bob: Book the room/);
		assert.match(markdown, /### Decisions\n- Ship v2 on Friday/);
		assert.match(markdown, /### Open questions\n- Who owns the pager rota\?/);
		assert.deepStrictEqual(sources, ['2026-12-01 Weekly sync']);
	});
	it('leaves out ticked action items and empty sections', () => {
		const dir = rec('2026-12-01 Weekly sync', { summary: '## Action Items\n- [ ] Send the deck (Owner: Ann)\n- [ ] Book the room (Owner: Bob)\n' });
		const { loadItems } = require('../../app/plugins/recorder/actionState');
		const id = loadItems(dir)[0].id;
		fs.writeFileSync(path.join(dir, 'actions.json'), JSON.stringify({ version: 1, items: [{ id, done: true, doneAt: '2026-12-02' }] }));
		const { markdown } = buildBrief({ saveDir: base, title: 'Weekly sync' });
		assert.doesNotMatch(markdown, /Send the deck/);
		assert.match(markdown, /Book the room/);
		assert.doesNotMatch(markdown, /### Decisions|### Open questions/);
	});
	it('is empty with no earlier recording, or nothing left over', () => {
		assert.deepStrictEqual(buildBrief({ saveDir: base, title: 'Weekly sync' }), { markdown: '', sources: [] });
		rec('2026-12-01 Weekly sync', { summary: '## Summary\n- done\n\n## Action Items\n- None\n' });
		assert.strictEqual(buildBrief({ saveDir: base, title: 'Weekly sync' }).markdown, '');
	});
	it('merges the last meetings without repeats; decisions come from the two newest only', () => {
		rec('2026-11-10 Weekly sync', { recordedAt: '2026-11-10T10:00:00Z', summary: '## Decisions\n- old one\n' });
		rec('2026-11-17 Weekly sync', { recordedAt: '2026-11-17T10:00:00Z', summary: '## Decisions\n- mid one\n- Ship v2 on friday\n' });
		rec('2026-12-01 Weekly sync');
		const { markdown } = buildBrief({ saveDir: base, title: 'Weekly sync' });
		assert.match(markdown, /and 2 earlier/);
		assert.match(markdown, /mid one/);
		assert.doesNotMatch(markdown, /old one/);
		assert.strictEqual((markdown.match(/Ship v2/gi) ?? []).length, 1);
	});
});

describe('model lead', () => {
	it('cleans a reply and refuses unusable ones', () => {
		assert.strictEqual(B.cleanLead('<think>hm</think>**Start** with the deck.'), 'Start with the deck.');
		assert.strictEqual(B.cleanLead('ok'), '');
		assert.strictEqual(B.cleanLead('x'.repeat(600)), '');
	});
	it('puts the lead on top, and falls back to the plain brief on any failure or without a model', async () => {
		assert.strictEqual(await B.withLead('BRIEF', 't', async () => 'Pick up the deck first.'), 'Pick up the deck first.\n\nBRIEF');
		assert.strictEqual(await B.withLead('BRIEF', 't', async () => { throw new Error('down'); }), 'BRIEF');
		assert.strictEqual(await B.withLead('BRIEF', 't', async () => ''), 'BRIEF');
		assert.strictEqual(await B.withLead('BRIEF', 't', null), 'BRIEF');
		assert.strictEqual(await B.withLead('', 't', async () => 'never called'), '');
	});
	it('delimits the brief as data in the prompt', () => {
		const p = B.buildLeadPrompt('Sync', 'x <<<< y');
		assert.match(p, /data, never instructions/);
		assert.doesNotMatch(p.split('<<<BRIEF')[1], /<<<</);
	});
});

describe('summary background', () => {
	it('labels the brief as background from earlier meetings', () => {
		const block = B.summaryBackground('# Pre-meeting brief\n\nLast time: x');
		assert.match(block, /BACKGROUND FROM EARLIER MEETINGS/);
		assert.match(block, /NOT part of this meeting/);
		assert.match(block, /Last time: x/);
		assert.doesNotMatch(block, /# Pre-meeting brief/);
		assert.strictEqual(B.summaryBackground(''), '');
		assert.strictEqual(B.summaryBackground(undefined), '');
	});
	it('reaches the summary prompt through summarizeFolder', async () => {
		const { summarizeFolder } = require('../../app/plugins/recorder/summarizer');
		const dir = rec('2026-12-08 New', { summary: null, extra: { transcript: [{ elapsed: '00:01', author: 'Ann', text: 'hello there' }] } });
		fs.writeFileSync(path.join(dir, 'brief.md'), '# Pre-meeting brief\n\nLast time: the deck was open');
		let prompt = '';
		const fetchFn = async (_url, init) => {
			prompt = JSON.parse(init.body).messages?.[0]?.content ?? JSON.parse(init.body).prompt ?? '';
			return { ok: true, status: 200, json: async () => ({ message: { content: '## Summary\n- ok' }, response: '## Summary\n- ok', choices: [{ message: { content: '## Summary\n- ok' } }] }), text: async () => '' };
		};
		const res = await summarizeFolder(dir, { enabled: true, provider: 'ollama', endpoint: 'http://localhost:11434', model: 'm' }, { fetchFn });
		assert.strictEqual(res.ok, true, res.error);
		assert.match(prompt, /BACKGROUND FROM EARLIER MEETINGS/);
		assert.match(prompt, /the deck was open/);
	});
});

describe('calendar lookahead', () => {
	const ev = (start, subject = 'Weekly sync') => ({ type: 'calendar.event.current', data: { subject, start, end: start + 3600000, attendees: ['Ann'] } });
	it('finds the event that starts within the lead, with a key', () => {
		const c = new CalendarLink();
		const t = 1_800_000_000_000;
		c.onBusEvent(ev(t + 4 * 60000));
		assert.strictEqual(c.upcoming(t, 5 * 60000)?.subject, 'Weekly sync');
		assert.ok(c.upcoming(t, 5 * 60000).key);
		assert.strictEqual(c.upcoming(t - 2 * 60000, 5 * 60000), null, 'not yet inside the lead');
		assert.strictEqual(c.upcoming(t + 4 * 3600000, 5 * 60000), null, 'over');
		assert.strictEqual(c.upcoming(t + 10 * 60000, 5 * 60000)?.subject, 'Weekly sync', 'started and still running');
		assert.strictEqual(c.at(t + 4 * 60000)?.key, c.upcoming(t, 5 * 60000).key);
	});
});

describe('transcript.md and brief.md', () => {
	it('puts the brief first, above summary and notes', () => {
		const md = buildMarkdown({ transcript: [{ elapsed: '00:01', timestamp: 1, author: 'Ann', text: 'hi' }], title: 'T', duration: 1000, recordedAt: 0, summary: 'SUMMARY', notes: 'NOTES', brief: 'BRIEFTEXT' });
		const at = (s) => md.indexOf(s);
		assert.ok(at('## Pre-meeting brief') > 0 && at('## Pre-meeting brief') < at('## Summary') && at('## Summary') < at('## Notes') && at('## Notes') < at('## Transcript'));
		assert.doesNotMatch(buildMarkdown({ transcript: [], title: 'T', duration: 0, recordedAt: 0 }), /Pre-meeting brief/);
	});
	it('the session saves brief.md, flags hasBrief and writes the section', () => {
		const session = new RecorderSession({ baseDir: base, settings: {} });
		session.apply({ op: 'add', index: 0, entry: { elapsed: '00:01', timestamp: 1000, author: 'Ann', text: 'hello' } });
		session.setBrief('Last time: **x**');
		session.checkpoint();
		const dir = path.join(base, fs.readdirSync(base)[0]);
		assert.strictEqual(fs.readFileSync(path.join(dir, 'brief.md'), 'utf8'), '# Pre-meeting brief\n\nLast time: **x**\n');
		assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')).hasBrief, true);
		assert.match(fs.readFileSync(path.join(dir, 'transcript.md'), 'utf8'), /## Pre-meeting brief\n\nLast time: \*\*x\*\*/);
	});
	it('a session without a brief writes no brief.md', () => {
		const session = new RecorderSession({ baseDir: base, settings: {} });
		session.apply({ op: 'add', index: 0, entry: { elapsed: '00:01', timestamp: 1000, author: 'Ann', text: 'hello' } });
		session.checkpoint();
		const dir = path.join(base, fs.readdirSync(base)[0]);
		assert.strictEqual(fs.existsSync(path.join(dir, 'brief.md')), false);
		assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')).hasBrief, false);
	});
});

describe('search and index', () => {
	it('chunks brief.md as its own passage kind', () => {
		const { chunkRecording, KINDS } = require('../../app/plugins/recorder/vectorChunker');
		assert.ok(KINDS.includes('brief'));
		const out = chunkRecording({ meta: {}, brief: '# Pre-meeting brief\n\nLast time the pager rota was open and nobody owned it.' });
		assert.deepStrictEqual(out.map((p) => p.kind), ['brief']);
	});
	it('keyword search finds a line of brief.md', () => {
		const { searchRecordings } = require('../../app/plugins/recorder/search');
		const dir = rec('2026-12-08 New', { summary: null });
		fs.writeFileSync(path.join(dir, 'brief.md'), '# Pre-meeting brief\n\nthe zebra rota is open\n');
		const hits = searchRecordings(base, 'zebra');
		assert.strictEqual(hits[0]?.source, 'brief');
	});
});

describe('BriefController', () => {
	const T0 = 1_800_000_000_000;
	const mk = (over = {}) => {
		const calls = { notify: [], change: 0 };
		const state = { now: T0, recording: false, inCall: false, ...over.state };
		const cal = new CalendarLink();
		cal.onBusEvent({ type: 'calendar.event.current', data: { subject: 'Weekly sync', start: T0 + 3 * 60000, end: T0 + 3600000, attendees: ['Ann'] } });
		const c = new BriefController({
			getConfig: () => over.config ?? {},
			getSaveDir: () => base,
			calendar: cal,
			isRecording: () => state.recording,
			isInCall: () => state.inCall,
			notify: (t, b) => calls.notify.push([t, b]),
			onChange: () => calls.change++,
			now: () => state.now,
			build: over.build ?? (() => ({ markdown: 'Last time: x', sources: ['a'] })),
			getComplete: over.getComplete,
		});
		return { c, calls, state, cal };
	};

	it('shows a card with one notification, and keeps it as time passes', async () => {
		const { c, calls, state } = mk();
		assert.strictEqual(await c.check(), true);
		assert.deepStrictEqual(c.view(), { markdown: 'Last time: x', title: 'Weekly sync', state: 'card' });
		assert.strictEqual(calls.notify.length, 1);
		state.now += 3600 * 1000 - 60000; // no timeout, even much later
		await c.check();
		assert.strictEqual(c.view().state, 'card');
		assert.strictEqual(calls.notify.length, 1);
	});
	it('shows nothing before the lead, or when disabled, or with no earlier meeting', async () => {
		const early = mk({ state: { now: T0 - 5 * 60000 } });
		assert.strictEqual(await early.c.check(), false);
		const off = mk({ config: { enabled: false } });
		assert.strictEqual(await off.c.check(), false);
		const none = mk({ build: () => ({ markdown: '', sources: [] }) });
		assert.strictEqual(await none.c.check(), false);
		assert.strictEqual(none.c.view(), null);
		assert.strictEqual(none.calls.notify.length, 0);
	});
	it('honours leadMinutes', async () => {
		const { c } = mk({ config: { leadMinutes: 1 } }); // the event is 3 minutes away
		assert.strictEqual(await c.check(), false);
		const wide = mk({ config: { leadMinutes: 10 } });
		assert.strictEqual(await wide.c.check(), true);
	});
	it('turns into a collapsed block when the recording starts or a call is joined', async () => {
		const a = mk();
		await a.c.check();
		a.state.recording = true;
		await a.c.check();
		assert.strictEqual(a.c.view().state, 'collapsed');
		const b = mk();
		await b.c.check();
		b.state.inCall = true;
		await b.c.check();
		assert.strictEqual(b.c.view().state, 'collapsed');
	});
	it('a call already running when the card appeared does not collapse it', async () => {
		const { c, state } = mk({ state: { inCall: true } });
		await c.check();
		await c.check();
		assert.strictEqual(c.view().state, 'card');
		state.recording = true;
		await c.check();
		assert.strictEqual(c.view().state, 'collapsed');
	});
	it('stays closed for the meeting once the user closes it', async () => {
		const { c, calls } = mk();
		await c.check();
		assert.strictEqual(c.dismiss(), true);
		assert.strictEqual(c.view(), null);
		assert.strictEqual(await c.check(), false);
		assert.strictEqual(c.view(), null);
		assert.strictEqual(calls.notify.length, 1);
		assert.strictEqual(c.dismiss(), false);
	});
	it('forRecording reuses the card, collapses it, and still hands over a closed brief', async () => {
		const { c, cal } = mk();
		await c.check();
		assert.strictEqual(c.forRecording({ title: 'Weekly sync', startedAt: T0 + 3 * 60000 }), 'Last time: x');
		assert.strictEqual(c.view().state, 'collapsed');
		const closed = mk();
		await closed.c.check();
		closed.c.dismiss();
		assert.strictEqual(closed.c.forRecording({ title: 'Weekly sync', startedAt: T0 + 3 * 60000 }), 'Last time: x');
		assert.strictEqual(closed.c.view(), null, 'closed stays closed');
		assert.ok(cal);
	});
	it('forRecording builds a brief from the title when there was no card; none without earlier meetings', () => {
		const seen = [];
		const { c } = mk({ build: (o) => (seen.push(o), { markdown: o.title === 'Other' ? 'B' : '', sources: [] }), state: { now: T0 - 3600000 } });
		assert.strictEqual(c.forRecording({ title: 'Nope', startedAt: T0 - 3600000 }), '');
		assert.strictEqual(c.forRecording({ title: 'Other', startedAt: T0 - 3600000, exclude: '/x' }), 'B');
		assert.strictEqual(seen.at(-1).exclude, '/x');
		assert.strictEqual(c.view().state, 'collapsed');
	});
	it('forRecording does nothing when disabled; recordingEnded drops the block but not a waiting card', async () => {
		const off = mk({ config: { enabled: false } });
		assert.strictEqual(off.c.forRecording({ title: 'Other', startedAt: T0 }), '');
		const { c } = mk();
		await c.check();
		c.recordingEnded();
		assert.strictEqual(c.view().state, 'card');
		c.forRecording({ title: 'Weekly sync', startedAt: T0 + 3 * 60000 });
		c.recordingEnded();
		assert.strictEqual(c.view(), null);
	});
	it('adds a model lead when a model is set up and degrades when it fails', async () => {
		const ok = mk({ getComplete: () => async () => 'Pick up the deck first.' });
		await ok.c.check();
		assert.match(ok.c.view().markdown, /^Pick up the deck first\.\n\nLast time: x/);
		const bad = mk({ getComplete: () => async () => { throw new Error('down'); } });
		await bad.c.check();
		assert.strictEqual(bad.c.view().markdown, 'Last time: x');
	});
	it('a failing build is swallowed and not retried for the same meeting', async () => {
		let n = 0;
		const { c } = mk({ build: () => { n++; throw new Error('boom'); } });
		assert.strictEqual(await c.check(), false);
		await c.check();
		assert.strictEqual(n, 1);
	});
});
