'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const T = require('../../app/plugins/recorder/summaryTemplates');
const { parseActionItems, toMarkdown, toCsv } = require('../../app/plugins/recorder/actionItems');
const { buildSummaryPrompt, summarizeFolder } = require('../../app/plugins/recorder/summarizer');

const DEFAULT_STRUCTURE = `Respond in this exact markdown format:

## Summary
- [2-4 bullets: what the meeting was about and what was concluded]

## Decisions
- [decision]

## Action Items
- [ ] [task] (Owner: [name, or Unassigned], due: [yyyy-mm-dd, only if a date was stated])

## Open Questions
- [question or follow-up]

Be concise. Only include items explicitly mentioned. Write "Unassigned" when no owner was named, and leave out the due part when no date was stated. Write each due date as yyyy-mm-dd, working out words like "Friday" or "next week" from the meeting DATE above. If a section has nothing, write "- None".`;

describe('summary templates', () => {
	it('the default template reproduces the original format and header', () => {
		assert.strictEqual(T.structureOf(T.getTemplate('default')), DEFAULT_STRUCTURE);
		const p = buildSummaryPrompt({ title: 'X', participants: ['A'], transcript: [] }, 'body');
		assert.ok(p.startsWith('You are a meeting analyst. Analyze this Teams meeting transcript and extract a structured summary.\n\nMEETING: X'));
		assert.ok(p.endsWith(DEFAULT_STRUCTURE));
	});

	it('every built-in has an Action Items section', () => {
		for (const t of T.BUILTIN) assert.ok(t.sections.some((s) => s.title === 'Action Items'), t.id);
	});

	it('a template adds its instruction and sections to the prompt', () => {
		const p = buildSummaryPrompt({ title: 'X', participants: [], transcript: [] }, 'body', T.getTemplate('standup'));
		assert.match(p, /short team standup/);
		assert.match(p, /## Blockers/);
	});

	it('unknown ids fall back to the default', () => {
		assert.strictEqual(T.getTemplate('nope').id, 'default');
	});

	it('loads user templates, skips bad ones and adds Action Items when missing', () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tpl-'));
		const file = path.join(dir, 't.json');
		fs.writeFileSync(file, JSON.stringify([{ name: 'Sales call', instruction: 'Focus on the deal.', sections: ['Deal Status', { title: 'Objections', hint: 'objection raised' }] }, { name: '', sections: [] }, { name: 'Bad' }]));
		const list = T.loadUserTemplates(file);
		assert.strictEqual(list.length, 1);
		assert.strictEqual(list[0].id, 'custom-sales-call');
		assert.deepStrictEqual(list[0].sections.map((s) => s.title), ['Deal Status', 'Objections', 'Action Items']);
		assert.match(T.structureOf(list[0]), /- \[objection raised\]/);
		assert.strictEqual(T.getTemplate('custom-sales-call', file).name, 'Sales call');
		assert.deepStrictEqual(T.loadUserTemplates(path.join(dir, 'missing.json')), []);
		fs.rmSync(dir, { recursive: true });
	});

	it('autoPickTemplate uses title keywords, then participant count', () => {
		const pick = (title, n = 5) => T.autoPickTemplate({ title, participants: Array.from({ length: n }, (_, i) => `P${i}`) });
		assert.strictEqual(pick('Daily Standup'), 'standup');
		assert.strictEqual(pick('Joel / Ann 1:1'), 'one-on-one');
		assert.strictEqual(pick('Safety training workshop'), 'workshop');
		assert.strictEqual(pick('Steering decision meeting'), 'decision');
		assert.strictEqual(pick('Catch up', 2), 'one-on-one');
		assert.strictEqual(pick('Project kickoff', 6), 'default');
		assert.strictEqual(T.autoPickTemplate({}), 'default');
	});
});

describe('summarizeFolder with templates', () => {
	const fetchFn = (reply, prompts) => async (url, init) => {
		prompts.push(JSON.parse(init.body).prompt);
		return { ok: true, status: 200, json: async () => ({ response: reply }) };
	};
	const makeFolder = () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tplsum-'));
		fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ title: 'Daily Standup', participants: ['A', 'B', 'C'], transcript: [{ elapsed: '0', author: 'A', text: 'hi' }] }));
		return dir;
	};

	it('auto-picks, records the template, writes action-items.json', async () => {
		const dir = makeFolder();
		const prompts = [];
		const r = await summarizeFolder(dir, {}, { fetchFn: fetchFn('## Action Items\n- Ann: ship it (due: Friday)', prompts), autoTemplate: true });
		assert.ok(r.ok);
		assert.match(prompts[0], /short team standup/);
		assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')).summaryTemplate, 'standup');
		assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'action-items.json'), 'utf8')), [{ owner: 'Ann', task: 'ship it', due: 'Friday' }]);
		fs.rmSync(dir, { recursive: true });
	});

	it('keeps the old summary when the new run fails', async () => {
		const dir = makeFolder();
		fs.writeFileSync(path.join(dir, 'summary.md'), 'OLD');
		const r = await summarizeFolder(dir, {}, { fetchFn: async () => ({ ok: false, status: 500 }), templateId: 'workshop' });
		assert.strictEqual(r.ok, false);
		assert.strictEqual(fs.readFileSync(path.join(dir, 'summary.md'), 'utf8'), 'OLD');
		fs.rmSync(dir, { recursive: true });
	});

	it('an explicit template wins over auto and the stored one', async () => {
		const dir = makeFolder();
		const prompts = [];
		await summarizeFolder(dir, {}, { fetchFn: fetchFn('ok', prompts), autoTemplate: true, templateId: 'decision' });
		assert.match(prompts[0], /reach decisions/);
		fs.rmSync(dir, { recursive: true });
	});
});

describe('parseActionItems', () => {
	it('parses owner, task and due', () => {
		const md = '# T\n\n## Summary\n- x\n\n## Action Items\n- Ann: send the deck (due: 2026-12-12)\n- Bob: fix bug\n- Unassigned: book room\n\n## Open Questions\n- Q: later';
		assert.deepStrictEqual(parseActionItems(md), [
			{ owner: 'Ann', task: 'send the deck', due: '2026-12-12' },
			{ owner: 'Bob', task: 'fix bug', due: '' },
			{ owner: 'Unassigned', task: 'book room', due: '' },
		]);
	});

	it('is tolerant of bullets, bold, brackets and checkboxes', () => {
		const md = '### Action Items:\n* **Ann**: call Dan (due: Monday).\n1. [Bob]: review PR [due: Tue]\n- [ ] Cy - update docs\n- Just do the thing';
		assert.deepStrictEqual(parseActionItems(md), [
			{ owner: 'Ann', task: 'call Dan', due: 'Monday' },
			{ owner: 'Bob', task: 'review PR', due: 'Tue' },
			{ owner: 'Cy', task: 'update docs', due: '' },
			{ owner: 'Unassigned', task: 'Just do the thing', due: '' },
		]);
	});

	it('gives nothing for None, a missing section or empty input', () => {
		assert.deepStrictEqual(parseActionItems('## Action Items\n- None\n'), []);
		assert.deepStrictEqual(parseActionItems('## Summary\n- a'), []);
		assert.deepStrictEqual(parseActionItems(undefined), []);
	});

	it('exports markdown and safe CSV', () => {
		const items = [{ owner: 'Ann', task: 'say "hi", then go', due: '' }, { owner: 'Bob', task: '=SUM(A1)', due: 'Fri' }];
		assert.strictEqual(toMarkdown(items), '- [ ] Ann: say "hi", then go\n- [ ] Bob: =SUM(A1) (due: Fri)\n');
		assert.strictEqual(toCsv(items), 'Owner,Task,Due\r\nAnn,"say ""hi"", then go",\r\nBob,\'=SUM(A1),Fri\r\n');
	});
});
