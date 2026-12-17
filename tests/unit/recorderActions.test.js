'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { parseDate, findDue } = require('../../app/plugins/recorder/actionDates');
const { extractItems, itemKey, toMarkdown, toCsv } = require('../../app/plugins/recorder/actionItems');
const { setItemState, readState, loadItems, realFolder } = require('../../app/plugins/recorder/actionState');
const { listOpenItems, groupOpenItems, countOpenItems } = require('../../app/plugins/recorder/openItems');
const { ActionDigest, parseDigestTime, isValidDigestTime, digestText } = require('../../app/plugins/recorder/actionDigest');
const hub = require('../../app/plugins/appbus/hub');

// The recording: Thursday 17 December 2026, local time. Every relative date below resolves from it, never from the real today.
const THU = new Date(2026, 11, 17, 10, 0, 0);
const SAT = new Date(2026, 11, 19, 10, 0, 0);

describe('parseDate', () => {
	const table = [
		// absolute
		['2026-12-20', '2026-12-20'],
		['2026/12/20', '2026-12-20'],
		['Dec 20', '2026-12-20'],
		['December 20th', '2026-12-20'],
		['dec. 20, 2027', '2027-12-20'],
		['20 Dec', '2026-12-20'],
		['the 20th of December', '2026-12-20'],
		['3 March 2027', '2027-03-03'],
		['Jan 5', '2027-01-05'], // a January date from a December meeting is next January
		['Dec 1', '2026-12-01'], // recent past stays this year
		['12/20', '2026-12-20'], // 20 cannot be a month: month first
		['20/12/2026', '2026-12-20'],
		['20.12.2026', '2026-12-20'],
		// relative to the recording
		['today', '2026-12-17'],
		['EOD', '2026-12-17'],
		['tomorrow', '2026-12-18'],
		['day after tomorrow', '2026-12-19'],
		['Friday', '2026-12-18'],
		['fri', '2026-12-18'],
		['by Friday', '2026-12-18'],
		['this Friday', '2026-12-18'],
		['Monday', '2026-12-21'],
		['next Monday', '2026-12-21'],
		['next Friday', '2026-12-25'],
		['next week', '2026-12-25'],
		['this week', '2026-12-18'],
		['end of week', '2026-12-18'],
		['end of month', '2026-12-31'],
		['end of the month', '2026-12-31'],
		['EOM', '2026-12-31'],
		['end of next month', '2027-01-31'],
		['end of year', '2026-12-31'],
		['end of quarter', '2026-12-31'],
		['in 3 days', '2026-12-20'],
		['in two weeks', '2026-12-31'],
		['in a week', '2026-12-24'],
		// not certain: nothing
		['Thursday', ''], // said on a Thursday: this one or the next
		['this Thursday', ''],
		['next month', ''],
		['soon', ''],
		['TBD', ''],
		['', ''],
		['12/11', ''], // 12 Nov or 11 Dec
		['20.12', ''],
		['Feb 30', ''],
		['2026-02-30', ''],
		['2026-13-01', ''],
		['13/13/2026', ''],
		['Nov 1', ''], // eleven months ahead: too unsure
		['Friday the 13th of never', ''],
	];
	for (const [text, want] of table) {
		it(`"${text}" -> ${want || 'nothing'}`, () => assert.strictEqual(parseDate(text, THU), want));
	}

	it('relative dates and dates without a year need the recording date', () => {
		assert.strictEqual(parseDate('Friday', null), '');
		assert.strictEqual(parseDate('Dec 20', null), '');
		assert.strictEqual(parseDate('Friday', 'not a date'), '');
		assert.strictEqual(parseDate('2026-12-20', null), '2026-12-20');
	});

	it('uses the recording date, not today', () => {
		assert.strictEqual(parseDate('tomorrow', new Date(2020, 0, 31)), '2020-02-01');
		assert.strictEqual(parseDate('end of month', '2024-02-10T12:00:00'), '2024-02-29');
		assert.strictEqual(parseDate('Friday', new Date(2026, 11, 14)), '2026-12-18'); // from a Monday
	});

	it('a weekend recording has no "this week", but Monday is still the next Monday', () => {
		assert.strictEqual(parseDate('this week', SAT), '');
		assert.strictEqual(parseDate('Monday', SAT), '2026-12-21');
		assert.strictEqual(parseDate('next week', SAT), '2026-12-25');
	});
});

describe('findDue', () => {
	const cases = [
		['Send the deck by Friday', '2026-12-18'],
		['Send the deck by Friday.', '2026-12-18'],
		['Send the deck, due Dec 20', '2026-12-20'],
		['Send the deck due on 2026-12-20', '2026-12-20'],
		['Review no later than next Monday', '2026-12-21'],
		['Ship the fix before Dec 24', '2026-12-24'],
		['Book the room tomorrow', '2026-12-18'],
		['Follow up next week', '2026-12-25'],
		['Finish by end of month', '2026-12-31'],
		['Reply within in 2 days is fine, due in 2 days', '2026-12-19'],
		['Do it by EOD', '2026-12-17'],
		['Send by 12/20', '2026-12-20'],
	];
	for (const [text, want] of cases) it(`"${text}"`, () => assert.strictEqual(findDue(text, THU)?.date, want));

	it('finds nothing in text without a date, and nothing for two different dates', () => {
		for (const text of ['Send the deck', 'Meet on Friday for lunch', 'Discuss the 5 options', 'Pay by card', 'Fix it by May', 'Take 2 weeks to think', 'Update by 5pm']) {
			assert.strictEqual(findDue(text, THU), null, text);
		}
		assert.strictEqual(findDue('Draft by Friday and publish by Dec 24', THU), null);
	});

	it('two phrases for the same day are fine', () => {
		assert.strictEqual(findDue('Send by Friday, so by 2026-12-18', THU)?.date, '2026-12-18');
	});

	it('does not resolve a relative date without the recording date', () => {
		assert.strictEqual(findDue('Send by Friday', null), null);
		assert.strictEqual(findDue('Send by 2026-12-20', null)?.date, '2026-12-20');
	});
});

describe('extractItems: owner and due', () => {
	const one = (line, ref = THU) => extractItems(`## Action Items\n${line}\n`, { recordedAt: ref })[0];

	const table = [
		// the shape the prompt asks for
		['- [ ] Send the deck (Owner: Dana, due: 2026-12-20)', { owner: 'Dana', task: 'Send the deck', due: '2026-12-20' }],
		['- [ ] Send the deck (Owner: Unassigned, due: 2026-12-20)', { owner: '', task: 'Send the deck', due: '2026-12-20' }],
		['- [ ] Send the deck (Owner: Dana)', { owner: 'Dana', task: 'Send the deck', due: '' }],
		['- [ ] Send the deck (Owner: Dana Smith, due: Friday)', { owner: 'Dana Smith', task: 'Send the deck', due: '2026-12-18' }],
		['- [ ] Send the deck (owner: dana, due: Dec 20)', { owner: 'dana', task: 'Send the deck', due: '2026-12-20' }],
		['- [ ] Send the deck (due: 2026-12-20, Owner: Dana)', { owner: 'Dana', task: 'Send the deck', due: '2026-12-20' }],
		// the older shape
		['- Dana: send the deck (due: 2026-12-20)', { owner: 'Dana', task: 'send the deck', due: '2026-12-20' }],
		['- **Dana**: send the deck', { owner: 'Dana', task: 'send the deck', due: '' }],
		['- [Dana]: send the deck (due: next Monday)', { owner: 'Dana', task: 'send the deck', due: '2026-12-21' }],
		['- Dana - send the deck', { owner: 'Dana', task: 'send the deck', due: '' }],
		['- Dana and Bob: send the deck', { owner: 'Dana and Bob', task: 'send the deck', due: '' }],
		['- Owner: Dana - send the deck', { owner: 'Dana', task: 'send the deck', due: '' }],
		['- Unassigned: send the deck', { owner: '', task: 'send the deck', due: '' }],
		// free text
		['- Dana to send the deck by Friday', { owner: 'Dana', task: 'Dana to send the deck by Friday', due: '2026-12-18' }],
		['- Dana will book the room tomorrow', { owner: 'Dana', task: 'Dana will book the room tomorrow', due: '2026-12-18' }],
		['- Dana Smith needs to pay the invoice by end of month', { owner: 'Dana Smith', task: 'Dana Smith needs to pay the invoice by end of month', due: '2026-12-31' }],
		['- Send the deck (Dana)', { owner: 'Dana', task: 'Send the deck', due: '' }],
		['- Send the deck (Dana) by Friday', { owner: '', task: 'Send the deck (Dana) by Friday', due: '2026-12-18' }],
		['- Send the deck - Owner: Dana, due: Dec 20', { owner: 'Dana', task: 'Send the deck', due: '2026-12-20' }],
		['- Send the deck [due: Dec 20]', { owner: '', task: 'Send the deck', due: '2026-12-20' }],
		['- Send the deck (Dec 20)', { owner: '', task: 'Send the deck', due: '2026-12-20' }],
		['- Send the deck (@dana)', { owner: 'dana', task: 'Send the deck', due: '' }],
		// no guesses
		['- We should send the deck', { owner: '', task: 'We should send the deck', due: '' }],
		['- The team will send the deck', { owner: '', task: 'The team will send the deck', due: '' }],
		['- Someone needs to send the deck', { owner: '', task: 'Someone needs to send the deck', due: '' }],
		['- Follow up with Dana to confirm', { owner: '', task: 'Follow up with Dana to confirm', due: '' }],
		['- Send the deck (see appendix)', { owner: '', task: 'Send the deck (see appendix)', due: '' }],
		['- Send the deck (due: soon)', { owner: '', task: 'Send the deck', due: '' }],
		['- Fix: the login page', { owner: '', task: 'Fix: the login page', due: '' }],
		['- Meet on Friday for lunch', { owner: '', task: 'Meet on Friday for lunch', due: '' }],
		['- Plan Q3 by Friday and by Dec 24', { owner: '', task: 'Plan Q3 by Friday and by Dec 24', due: '' }],
	];
	for (const [line, want] of table) {
		it(line, () => {
			const got = one(line);
			assert.deepStrictEqual({ owner: got.owner, task: got.task, due: got.due }, want);
		});
	}

	it('keeps the original text intact and the date as written', () => {
		const got = one('- [ ] **Dana**: send the deck (due: next Monday)');
		assert.strictEqual(got.text, '**Dana**: send the deck (due: next Monday)');
		assert.strictEqual(got.dueText, 'next Monday');
	});

	it('an unusable date stays as written with no ISO date', () => {
		const got = one('- Send the deck (due: after the offsite)');
		assert.strictEqual(got.due, '');
		assert.strictEqual(got.dueText, 'after the offsite');
	});

	it('resolves against the recording date, whatever day it is now', () => {
		assert.strictEqual(one('- Send by Friday', new Date(2019, 5, 3)).due, '2019-06-07');
		assert.strictEqual(one('- Send by Friday', null).due, '');
	});

	it('skips None and sections that are not Action Items', () => {
		assert.deepStrictEqual(extractItems('## Action Items\n- None\n'), []);
		assert.deepStrictEqual(extractItems('## Summary\n- Dana to send the deck'), []);
		assert.deepStrictEqual(extractItems(undefined), []);
	});

	it('exports markdown and CSV with owner, due and status', () => {
		const items = [
			{ owner: 'Dana', task: 'send, the deck', due: '2026-12-20', dueText: '', done: true },
			{ owner: '', task: 'fix it', due: '', dueText: '', done: false },
		];
		assert.strictEqual(toMarkdown(items), '- [x] Dana: send, the deck (due: 2026-12-20)\n- [ ] Unassigned: fix it\n');
		assert.strictEqual(toCsv(items), 'Owner,Task,Due,Status\r\nDana,"send, the deck",2026-12-20,done\r\nUnassigned,fix it,,open\r\n');
	});
});

describe('item ids', () => {
	it('stay the same when a re-summary changes only the owner, date or formatting', () => {
		const a = extractItems('## Action Items\n- [ ] Send the deck (Owner: Dana, due: 2026-12-20)\n- Fix bug\n')[0].id;
		const b = extractItems('## Action Items\n- **Send the deck.**  (Owner: Dana, due: 2026-12-22)\n')[0].id;
		const c = extractItems('## Action Items\n- Dana: send the deck\n')[0].id;
		assert.strictEqual(a, b);
		assert.strictEqual(a, c);
		assert.strictEqual(a, itemKey('send THE deck!'));
	});

	it('differ for different tasks, and repeated tasks get their own ids', () => {
		const items = extractItems('## Action Items\n- Send the deck\n- Send the deck\n- Fix bug\n');
		assert.strictEqual(new Set(items.map((i) => i.id)).size, 3);
		assert.match(items[0].id, /^[0-9a-f]{12}$/);
		assert.match(items[1].id, /^[0-9a-f]{12}-2$/);
	});
});

let base;
const rec = (name, { summary, meta = {}, state } = {}) => {
	const dir = path.join(base, name);
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ title: `Meeting ${name}`, recordedAt: `${name.slice(0, 10)}T10:00:00`, transcript: [], ...meta }));
	if (summary !== undefined) fs.writeFileSync(path.join(dir, 'summary.md'), summary);
	if (state) fs.writeFileSync(path.join(dir, 'actions.json'), JSON.stringify(state));
	return dir;
};
const SUMMARY = '## Summary\n- x\n\n## Action Items\n- [ ] Send the deck (Owner: Dana, due: 2026-12-20)\n- [ ] Fix bug (Owner: Bob)\n\n## Open Questions\n- q\n';

beforeEach(() => {
	base = fs.mkdtempSync(path.join(os.tmpdir(), 'recorder-actions-'));
});
afterEach(() => {
	hub.removeAllListeners();
	fs.rmSync(base, { recursive: true, force: true });
});

describe('action state (actions.json)', () => {
	it('ticks an item off, writes the documented file, and loadItems shows it', () => {
		const dir = rec('2026-12-10_0900', { summary: SUMMARY });
		const [first] = loadItems(dir);
		const r = setItemState(base, dir, first.id, { done: true }, Date.parse('2026-12-11T08:00:00Z'));
		assert.deepStrictEqual(r, { ok: true, done: true, doneAt: '2026-12-11T08:00:00.000Z' });
		assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'actions.json'), 'utf8')), { version: 1, items: [{ id: first.id, done: true, doneAt: '2026-12-11T08:00:00.000Z' }] });
		const items = loadItems(dir);
		assert.deepStrictEqual(items.map((i) => i.done), [true, false]);
		assert.strictEqual(items[0].doneAt, '2026-12-11T08:00:00.000Z');
	});

	it('unticking removes the entry, and the file is written atomically (no temp file left)', () => {
		const dir = rec('2026-12-10_0900', { summary: SUMMARY });
		const [first] = loadItems(dir);
		setItemState(base, dir, first.id, { done: true });
		setItemState(base, dir, first.id, { done: false });
		assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'actions.json'), 'utf8')).items, []);
		assert.deepStrictEqual(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp')), []);
	});

	it('keeps ticks for unchanged items across a re-summary and drops nothing else', () => {
		const dir = rec('2026-12-10_0900', { summary: SUMMARY });
		const [first] = loadItems(dir);
		setItemState(base, dir, first.id, { done: true });
		fs.writeFileSync(path.join(dir, 'summary.md'), '## Action Items\n- Dana: send the deck (due: 2027-01-05)\n- Eve: new thing\n');
		const items = loadItems(dir);
		assert.deepStrictEqual(items.map((i) => [i.task, i.done]), [['send the deck', true], ['new thing', false]]);
	});

	it('snoozes and clears a snooze', () => {
		const dir = rec('2026-12-10_0900', { summary: SUMMARY });
		const [first] = loadItems(dir);
		assert.strictEqual(setItemState(base, dir, first.id, { snoozedUntil: '2026-12-30' }).ok, true);
		assert.strictEqual(readState(dir).get(first.id).snoozedUntil, '2026-12-30');
		assert.strictEqual(setItemState(base, dir, first.id, { snoozedUntil: '' }).ok, true);
		assert.strictEqual(readState(dir).size, 0);
		assert.strictEqual(setItemState(base, dir, first.id, { snoozedUntil: 'tomorrow' }).ok, false);
	});

	it('refuses folders outside the save folder, a symlink out of it, and ids the summary does not have', () => {
		const dir = rec('2026-12-10_0900', { summary: SUMMARY });
		const [first] = loadItems(dir);
		const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'recorder-outside-'));
		fs.writeFileSync(path.join(outside, 'summary.md'), SUMMARY);
		try {
			assert.strictEqual(setItemState(base, outside, first.id, { done: true }).ok, false);
			assert.strictEqual(setItemState(base, path.join(dir, '..', '..'), first.id, { done: true }).ok, false);
			assert.strictEqual(setItemState(base, base, first.id, { done: true }).ok, false);
			fs.symlinkSync(outside, path.join(base, 'link'));
			assert.strictEqual(setItemState(base, path.join(base, 'link'), first.id, { done: true }).ok, false);
			assert.strictEqual(realFolder(base, path.join(base, 'link')), null);
			assert.strictEqual(fs.existsSync(path.join(outside, 'actions.json')), false);
			for (const id of ['../../etc/passwd', 'zzzzzzzzzzzz', '', 5, null, '0'.repeat(12)]) assert.strictEqual(setItemState(base, dir, id, { done: true }).ok, false, String(id));
			assert.strictEqual(setItemState(base, 7, first.id, { done: true }).ok, false);
			assert.strictEqual(fs.existsSync(path.join(dir, 'actions.json')), false);
		} finally {
			fs.rmSync(outside, { recursive: true, force: true });
		}
	});

	it('a damaged actions.json reads as empty and is replaced on the next tick', () => {
		const dir = rec('2026-12-10_0900', { summary: SUMMARY });
		fs.writeFileSync(path.join(dir, 'actions.json'), '{ not json');
		const [first] = loadItems(dir);
		assert.strictEqual(first.done, false);
		assert.strictEqual(setItemState(base, dir, first.id, { done: true }).ok, true);
		assert.strictEqual(readState(dir).get(first.id).done, true);
	});

	it('ignores bad entries in the file', () => {
		const dir = rec('2026-12-10_0900', { summary: SUMMARY, state: { version: 1, items: [{ id: '../x', done: true }, { done: true }, null, { id: 'abcdef012345', done: true, snoozedUntil: 'nope' }] } });
		assert.deepStrictEqual([...readState(dir).keys()], ['abcdef012345']);
		assert.strictEqual(readState(dir).get('abcdef012345').snoozedUntil, undefined);
	});
});

describe('open items across recordings', () => {
	it('lists open items newest recording first, skips ticked ones and recordings without a summary', () => {
		rec('2026-12-01_0900', { summary: '## Action Items\n- Ann: old thing (due: 2026-12-05)\n' });
		const d2 = rec('2026-12-10_0900', { summary: SUMMARY });
		rec('2026-12-12_0900', {});
		rec('2026-12-14_0900', { summary: '## Summary\n- nothing\n' });
		setItemState(base, d2, loadItems(d2)[0].id, { done: true });
		const items = listOpenItems({ saveDir: base });
		assert.deepStrictEqual(items.map((i) => [path.basename(i.dir), i.task, i.owner, i.due]), [
			['2026-12-10_0900', 'Fix bug', 'Bob', ''],
			['2026-12-01_0900', 'old thing', 'Ann', '2026-12-05'],
		]);
		assert.strictEqual(items[0].title, 'Meeting 2026-12-10_0900');
	});

	it('resolves relative dates against each recording, not today', () => {
		rec('2026-12-08_0900', { summary: '## Action Items\n- Send the deck by Friday\n' }); // a Tuesday
		assert.strictEqual(listOpenItems({ saveDir: base })[0].due, '2026-12-11');
	});

	it('caches by file time: a change to summary.md or actions.json shows, a repeat read does not re-parse', () => {
		const dir = rec('2026-12-10_0900', { summary: SUMMARY });
		assert.strictEqual(listOpenItems({ saveDir: base }).length, 2);
		const t = new Date(Date.now() + 5000);
		fs.writeFileSync(path.join(dir, 'summary.md'), '## Action Items\n- Only one\n');
		fs.utimesSync(path.join(dir, 'summary.md'), t, t);
		assert.deepStrictEqual(listOpenItems({ saveDir: base }).map((i) => i.task), ['Only one']);
		const id = listOpenItems({ saveDir: base })[0].id;
		setItemState(base, dir, id, { done: true });
		const t2 = new Date(Date.now() + 10000);
		fs.utimesSync(path.join(dir, 'actions.json'), t2, t2);
		assert.deepStrictEqual(listOpenItems({ saveDir: base }), []);
	});

	it('is bounded in folders and items, and copes with a missing save folder', () => {
		for (let i = 1; i <= 5; i++) rec(`2026-12-0${i}_0900`, { summary: '## Action Items\n- a\n- b\n- c\n' });
		assert.strictEqual(listOpenItems({ saveDir: base, maxItems: 4 }).length, 4);
		assert.deepStrictEqual([...new Set(listOpenItems({ saveDir: base, maxFolders: 2 }).map((i) => path.basename(i.dir)))], ['2026-12-05_0900', '2026-12-04_0900']);
		assert.deepStrictEqual(listOpenItems({ saveDir: path.join(base, 'nope') }), []);
	});

	const NOW = new Date(2026, 11, 17, 12, 0).getTime(); // Thursday
	const at = (due) => ({ due, task: due || 'none' });

	it('groups by due date: overdue, today, this week, later, no date', () => {
		const groups = groupOpenItems([at('2026-12-31'), at(''), at('2026-12-20'), at('2026-12-17'), at('2026-12-10'), at('2026-12-18'), at('2026-12-21'), at('2026-12-03')], NOW);
		assert.deepStrictEqual(groups.map((g) => [g.key, g.items.map((i) => i.due)]), [
			['overdue', ['2026-12-03', '2026-12-10']],
			['today', ['2026-12-17']],
			['week', ['2026-12-18', '2026-12-20']], // up to Sunday the 20th
			['later', ['2026-12-21', '2026-12-31']],
			['none', ['']],
		]);
		assert.deepStrictEqual(groups.map((g) => g.label), ['Overdue', 'Due today', 'This week', 'Later', 'No date']);
	});

	it('on a Sunday "this week" is only today', () => {
		const sunday = new Date(2026, 11, 20, 9, 0).getTime();
		const groups = groupOpenItems([at('2026-12-20'), at('2026-12-21')], sunday);
		assert.deepStrictEqual(groups.map((g) => g.items.length), [0, 1, 0, 1, 0]);
	});

	it('counts open, overdue and due today, leaving snoozed items out', () => {
		const items = [at('2026-12-10'), at('2026-12-17'), at(''), { ...at('2026-12-01'), snoozedUntil: '2026-12-30' }, { ...at('2026-12-01'), snoozedUntil: '2026-12-16' }];
		assert.deepStrictEqual(countOpenItems(items, NOW), { open: 4, overdue: 2, today: 1 });
	});
});

describe('action digest', () => {
	let stateFile;
	let clock;
	let shown;
	let emitted;
	let items;
	let cfg;
	const at = (h, m = 0, day = 17) => new Date(2026, 11, day, h, m).getTime();
	const make = () =>
		new ActionDigest({
			getConfig: () => cfg,
			getSaveDir: () => base,
			stateFile,
			notify: (title, body) => shown.push({ title, body }),
			emit: (counts) => emitted.push(counts),
			now: () => clock,
			list: () => items,
		});

	beforeEach(() => {
		stateFile = path.join(base, 'state', 'digest.json');
		clock = at(8, 59);
		shown = [];
		emitted = [];
		cfg = { digest: true, digestTime: '09:00', remind: false };
		items = [{ due: '2026-12-10', task: 'SECRET words' }, { due: '2026-12-17', task: 'more' }, { due: '', task: 'x' }];
	});

	it('waits for the time, fires once, then not again the same day', () => {
		const d = make();
		assert.strictEqual(d.check(), null);
		clock = at(9, 0);
		assert.deepStrictEqual(d.check(), { open: 3, overdue: 1, today: 1 });
		assert.strictEqual(shown.length, 1);
		clock = at(15);
		assert.strictEqual(d.check(), null);
		assert.strictEqual(shown.length, 1);
		clock = at(9, 0, 18);
		assert.ok(d.check());
		assert.strictEqual(shown.length, 2);
	});

	it('survives a restart: a new instance reads the day from the state file', () => {
		clock = at(10);
		make().check();
		assert.strictEqual(shown.length, 1);
		assert.strictEqual(make().check(), null);
		assert.strictEqual(shown.length, 1);
		assert.deepStrictEqual(JSON.parse(fs.readFileSync(stateFile, 'utf8')), { lastDay: '2026-12-17' });
	});

	it('an app started later in the day still gets the digest at its first check', () => {
		clock = at(14, 30);
		assert.ok(make().check());
		assert.strictEqual(shown.length, 1);
	});

	it('the notification has counts only, never an item\'s words', () => {
		clock = at(9);
		make().check();
		assert.deepStrictEqual(shown, [{ title: 'Open action items', body: '3 open action items, 1 overdue, 1 due today' }]);
		assert.doesNotMatch(JSON.stringify(shown), /SECRET|more/);
		assert.strictEqual(digestText({ open: 1, overdue: 0, today: 0 }), '1 open action item');
		assert.strictEqual(digestText({ open: 2, overdue: 2, today: 0 }), '2 open action items, 2 overdue');
	});

	it('shows nothing when nothing is open, and does not try again that day', () => {
		items = [];
		clock = at(9);
		const d = make();
		assert.deepStrictEqual(d.check(), { open: 0, overdue: 0, today: 0 });
		assert.deepStrictEqual(shown, []);
		items = [{ due: '', task: 'late arrival' }];
		clock = at(12);
		assert.strictEqual(d.check(), null);
	});

	it('is off with recorder.actions.digest false (and no remind)', () => {
		cfg = { digest: false, digestTime: '09:00', remind: false };
		clock = at(10);
		assert.strictEqual(make().check(), null);
		assert.strictEqual(fs.existsSync(stateFile), false);
	});

	it('remind emits counts only when something is overdue or due today, and works with the notification off', () => {
		cfg = { digest: false, digestTime: '09:00', remind: true };
		clock = at(10);
		make().check();
		assert.deepStrictEqual(shown, []);
		assert.deepStrictEqual(emitted, [{ open: 3, overdue: 1, today: 1 }]);
		fs.rmSync(stateFile);
		emitted = [];
		items = [{ due: '2027-01-30', task: 'later' }];
		make().check();
		assert.deepStrictEqual(emitted, []);
	});

	it('a bad digestTime counts as 09:00; times are validated', () => {
		assert.strictEqual(parseDigestTime('09:00'), 540);
		assert.strictEqual(parseDigestTime('7:05'), 425);
		assert.strictEqual(parseDigestTime('23:59'), 1439);
		for (const bad of ['24:00', '9', '09:60', 'noon', '', null, undefined, '09:00pm']) assert.strictEqual(parseDigestTime(bad), 540, String(bad));
		assert.strictEqual(isValidDigestTime('08:30'), true);
		assert.strictEqual(isValidDigestTime('8:30 '), true);
		assert.strictEqual(isValidDigestTime('25:00'), false);
		assert.strictEqual(isValidDigestTime('x'), false);
		cfg = { digest: true, digestTime: 'garbage' };
		clock = at(8, 59);
		assert.strictEqual(make().check(), null);
		clock = at(9);
		assert.ok(make().check());
	});

	it('an unreadable state file counts as a new day, and a failing list does not throw', () => {
		fs.mkdirSync(path.dirname(stateFile), { recursive: true });
		fs.writeFileSync(stateFile, 'garbage');
		clock = at(10);
		assert.ok(make().check());
		fs.rmSync(stateFile);
		const d = new ActionDigest({ getConfig: () => cfg, getSaveDir: () => base, stateFile, notify: () => assert.fail('no'), now: () => clock, list: () => { throw new Error('boom'); } });
		assert.strictEqual(d.check(), null);
	});
});

describe('reminders plugin hears recorder.actions.due', () => {
	const electronPath = require.resolve('electron');
	const remindersPath = require.resolve('../../app/plugins/reminders/index');
	afterEach(() => {
		delete require.cache[remindersPath];
		delete require.cache[electronPath];
	});

	const load = (config) => {
		const shown = [];
		class Notification {
			constructor(opts) {
				this.opts = opts;
			}
			static isSupported() {
				return true;
			}
			on() {}
			show() {
				shown.push(this.opts);
			}
			close() {}
		}
		require.cache[electronPath] = { id: electronPath, filename: electronPath, loaded: true, exports: { app: { on() {}, removeListener() {} }, ipcMain: { on() {}, removeListener() {} }, Notification } };
		delete require.cache[remindersPath];
		const Reminders = require(remindersPath);
		const r = new Reminders({ config, getWindow: () => null });
		r.initialize();
		return { r, shown };
	};

	it('shows one reminder with counts only, even with no reminders.events', () => {
		const { r, shown } = load({ enabled: true, events: [] });
		hub.emit('recorder.actions.due', { overdue: 2, today: 1, open: 9, task: 'SECRET' });
		assert.strictEqual(shown.length, 1);
		assert.strictEqual(shown[0].body, '2 overdue, 1 due today');
		assert.doesNotMatch(JSON.stringify(shown), /SECRET/);
		r.dispose();
		assert.strictEqual(hub.listenerCount('recorder.actions.due'), 0);
	});

	it('shows nothing when reminders are off or the counts are empty', () => {
		const off = load({ enabled: false, events: ['mention'] });
		hub.emit('recorder.actions.due', { overdue: 2, today: 1 });
		assert.strictEqual(off.shown.length, 0);
		off.r.dispose();
		const on = load({ enabled: true, events: [] });
		hub.emit('recorder.actions.due', { overdue: 0, today: 0 });
		hub.emit('recorder.actions.due', null);
		assert.strictEqual(on.shown.length, 0);
		on.r.dispose();
	});
});

describe('viewer page for action items', () => {
	const dir = path.join(__dirname, '..', '..', 'app', 'plugins', 'recorder', 'viewer');
	const js = fs.readFileSync(path.join(dir, 'actions.js'), 'utf8');
	const html = fs.readFileSync(path.join(dir, 'viewer.html'), 'utf8');

	it('loads actions.js, has the Open items button, and builds DOM without innerHTML', () => {
		assert.match(html, /<script src="actions\.js"><\/script>/);
		assert.match(html, /id="btn-open-items"/);
		assert.doesNotMatch(js, /innerHTML|insertAdjacentHTML|document\.write/);
		assert.match(js, /actionDone\(/);
	});
});

describe('review fixes: ReDoS, bare owners, apostrophes, date-only recordings', () => {
	const { extractItems } = require('../../app/plugins/recorder/actionItems');
	const { parseDate } = require('../../app/plugins/recorder/actionDates');
	it('a bullet with a huge run of spaces is handled in milliseconds', () => {
		const t = Date.now();
		extractItems('## Action Items\n- a' + ' '.repeat(60000) + 'x');
		extractItems('## Action Items\n- a (' + ' '.repeat(60000) + ')');
		assert.ok(Date.now() - t < 500);
	});
	it('with the participants known, a bare name in brackets or before a colon must be one of them', () => {
		const people = ['Dana Whitfield', 'Joel Maxwell'];
		const items = extractItems('## Action Items\n- Fix login (Safari)\n- Send the deck (Dana)\n- API: add endpoint\n- Joel: book the room', { participants: people });
		assert.deepStrictEqual(items.map((i) => i.owner), ['', 'Dana', '', 'Joel']);
		// labelled owners are trusted whoever they are
		assert.strictEqual(extractItems('## Action Items\n- Send it (Owner: Priya)', { participants: people })[0].owner, 'Priya');
	});
	it('"tomorrow\'s launch" is not a deadline, but "by tomorrow" still is', () => {
		const ref = '2026-12-17';
		assert.strictEqual(extractItems("## Action Items\n- Review tomorrow's launch plan", { recordedAt: ref })[0].due, '');
		assert.strictEqual(extractItems('## Action Items\n- Review the plan by tomorrow', { recordedAt: ref })[0].due, '2026-12-18');
	});
	it('a date-only recording day is that calendar day in any time zone', () => {
		const saved = process.env.TZ;
		process.env.TZ = 'America/Los_Angeles';
		try {
			assert.strictEqual(parseDate('tomorrow', '2026-12-17'), '2026-12-18');
		} finally {
			if (saved === undefined) delete process.env.TZ;
			else process.env.TZ = saved;
		}
	});
});
