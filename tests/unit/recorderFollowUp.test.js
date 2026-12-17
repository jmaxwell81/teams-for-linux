'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const f = require('../../app/plugins/recorder/followUp');
const { buildInsertScript } = require('../../app/plugins/recorder/composeInsert');

const SUMMARY = `## Summary
- **Launch** is on track for Friday.
- Budget approved.

## Decisions
- Ship the beta first.

## Action Items
- Dana: send the deck (due: 2026-12-20)
- Fix login bug
`;
const items = [
	{ task: 'send the deck', owner: 'Dana', due: '2026-12-20', dueText: '', done: true },
	{ task: 'Fix login bug', owner: '', due: '', dueText: '', done: false },
];

describe('composeFollowUp', () => {
	it('email: subject, greeting, sections, sign-off placeholder; open items before done ones', () => {
		const r = f.composeFollowUp({ title: 'Weekly sync', date: '2026-12-16', summary: SUMMARY, items });
		assert.strictEqual(r.subject, 'Follow-up: Weekly sync');
		assert.ok(r.text.startsWith('Subject: Follow-up: Weekly sync\n\nHi all,'));
		assert.match(r.text, /Summary\n- Launch is on track for Friday\.\n- Budget approved\./);
		assert.match(r.text, /Decisions\n- Ship the beta first\./);
		assert.ok(r.text.indexOf('Fix login bug') < r.text.indexOf('Dana: send the deck'));
		assert.match(r.text, /- Dana: send the deck \(due 2026-12-20\) - done/);
		assert.ok(r.text.trimEnd().endsWith('Best regards,\n[Your name]'));
	});
	it('chat: short message with bullets and a [done] mark, no subject line', () => {
		const r = f.composeFollowUp({ title: 'Weekly sync', summary: SUMMARY, items, style: 'chat' });
		assert.ok(!r.text.includes('Subject:'));
		assert.match(r.text, /^Follow-up from Weekly sync:/);
		assert.match(r.text, /Actions:\n- Fix login bug\n- Dana: send the deck \(due 2026-12-20\) \[done\]/);
		assert.ok(r.text.length < f.composeFollowUp({ title: 'Weekly sync', summary: SUMMARY, items }).text.length);
	});
	it('empty sections are left out, and an empty recording says so', () => {
		const r = f.composeFollowUp({ title: 'X', summary: '## Summary\n- Only this', items: [] });
		assert.ok(!r.text.includes('Decisions') && !r.text.includes('Action items'));
		const e = f.composeFollowUp({ title: '', summary: '', items: [], style: 'chat' });
		assert.strictEqual(e.empty, true);
		assert.match(e.text, /No summary or action items/);
		assert.match(f.composeFollowUp({ title: 'x', summary: '## Decisions\n- None\n' }).text, /No summary or action items/);
	});
	it('keeps long text bounded', () => {
		const long = 'word '.repeat(2000);
		const many = Array.from({ length: 200 }, (_, i) => ({ task: `${long}${i}`, owner: 'A', due: '' }));
		const r = f.composeFollowUp({ title: long, summary: `## Summary\n${Array.from({ length: 100 }, () => `- ${long}`).join('\n')}`, items: many });
		assert.ok(r.text.length <= f.MAX_TEXT + 200);
		assert.ok(r.subject.length < 150);
	});
	it('strips markup: HTML tags and links in the recording become plain text', () => {
		const r = f.composeFollowUp({ title: '<img src=x onerror=alert(1)>Plan', summary: '## Summary\n- see [docs](http://e.x/a) <b>bold</b> `code`', items: [{ task: '<script>x</script>go', owner: 'Dana' }] });
		assert.ok(!/[<>]/.test(r.text));
		assert.match(r.text, /see docs bold code/);
	});
	it('uses the given sender name', () => {
		assert.match(f.composeFollowUp({ title: 't', summary: SUMMARY, sender: 'Joel' }).text, /Best regards,\nJoel$/);
	});
});

describe('acceptPolished', () => {
	it('accepts text that still holds every owner, task and date', () => {
		const text = 'Hello!\n- Fix login bug\n- Dana: send the deck (due 2026-12-20) - done';
		assert.strictEqual(f.acceptPolished(text, items), text);
	});
	it('rejects text that lost or changed an item, an owner or a date, and empty text', () => {
		assert.strictEqual(f.acceptPolished('- Fix login bug\n- Dana: send the slides (due 2026-12-20)', items), null);
		assert.strictEqual(f.acceptPolished('- Fix login bug\n- send the deck (due 2026-12-21)', items), null);
		assert.strictEqual(f.acceptPolished('- Fix login bug\n- Dan: send the deck 2026-12-20', items), null);
		assert.strictEqual(f.acceptPolished('   ', items), null);
	});
	it('unwraps a code fence and puts the draft in the prompt', () => {
		assert.strictEqual(f.acceptPolished('```\n- Fix login bug\n- Dana: send the deck 2026-12-20\n```', items).startsWith('- Fix'), true);
		assert.match(f.polishPrompt('BODY', 'chat'), /BODY$/);
	});
});

describe('buildInsertScript', () => {
	it('carries the text as a literal and never touches Enter or a send button', () => {
		const text = 'a"b\n`${x}`\\ </script>';
		const src = buildInsertScript(text);
		assert.ok(src.includes(JSON.stringify(text)));
		assert.ok(!/Enter|keydown|submit|send|click\(/i.test(src.replace(JSON.stringify(text), '')));
	});
	it('types line by line with the editor commands and reports no compose box', () => {
		const calls = [];
		const box = { textContent: '', focus() {}, closest: () => null, getBoundingClientRect: () => ({ width: 5, height: 5 }) };
		const ctx = {
			document: {
				querySelectorAll: (s) => (s.includes('ckeditor') ? [box] : []),
				createRange: () => ({ selectNodeContents() {}, collapse() {} }),
				execCommand: (c, _u, v) => {
					calls.push([c, v]);
					if (c === 'insertText') box.textContent += v;
				},
			},
			getSelection: () => ({ removeAllRanges() {}, addRange() {} }),
		};
		const res = vm.runInNewContext(buildInsertScript('one\ntwo'), ctx);
		assert.deepStrictEqual(calls, [['insertText', 'one'], ['insertLineBreak', undefined], ['insertText', 'two']]);
		assert.strictEqual(res.ok, true);
		const none = vm.runInNewContext(buildInsertScript('x'), { ...ctx, document: { ...ctx.document, querySelectorAll: () => [] } });
		assert.deepStrictEqual({ ok: none.ok, reason: none.reason }, { ok: false, reason: 'no-compose' });
	});
});

describe('follow-up dialog source', () => {
	const src = fs.readFileSync(path.join(__dirname, '../../app/plugins/recorder/viewer/followUpDialog.js'), 'utf8');
	it('never writes HTML: no innerHTML, outerHTML or insertAdjacentHTML', () => {
		assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(src));
	});
});
