'use strict';

// The selector list (renderer/selectors.js) is the single source of truth for the Teams DOM the recorder reads. This
// fails when a renderer tool carries a selector of its own, because the probe script
// (scripts/probe-recorder-selectors.js) would not know about it.

const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { GROUPS, allSelectors } = require('../../app/plugins/recorder/renderer/selectors');
const { pageExpression, mergeCounts, groupVerdicts } = require('../../scripts/probe-recorder-selectors');

const rendererDir = path.join(__dirname, '..', '..', 'app', 'plugins', 'recorder', 'renderer');
const known = new Set(allSelectors().map((s) => s.selector));

// String literals in a source file that look like a DOM selector.
function selectorLiterals(source) {
	const out = [];
	for (const m of source.matchAll(/(["'`])((?:\\.|(?!\1).)*)\1/g)) {
		const text = m[2];
		if (/\[(?:data-|id|role|aria-)|^#[\w-]+$|^\.fui-|^time\[|\bdata-tid=/.test(text)) out.push(text);
	}
	return out;
}

describe('recorder selector list', () => {
	for (const file of ['captionRecorder.js', 'chatArchiver.js', 'stageView.js']) {
		it(`${file} uses only selectors from selectors.js`, () => {
			const source = fs.readFileSync(path.join(rendererDir, file), 'utf8')
				.split('\n').filter((line) => !/^\s*(?:\/\/|\*|\/\*)/.test(line)).join('\n'); // comments may name a data-tid
			const stray = selectorLiterals(source).filter((s) => !known.has(s));
			assert.deepStrictEqual(stray, [], `inline selectors not in selectors.js: ${stray.join(' | ')}`);
		});
	}

	it('every renderer helper list is built from the list', () => {
		const { helpers } = require('../../app/plugins/recorder/renderer/captionRecorder');
		assert.deepStrictEqual(helpers.ROOT_SELECTORS, GROUPS.captionRoot.selectors);
		assert.deepStrictEqual(helpers.MEETING_SELECTORS, GROUPS.meeting.selectors);
		assert.deepStrictEqual(helpers.ROSTER_SELECTORS, GROUPS.roster.selectors);
		assert.strictEqual(helpers.CHAT_MSG_SEL, GROUPS.chatMessage.selectors[0]);
	});

	it('has the stage view groups, all for a call', () => {
		for (const g of ['shareContent', 'shareControl', 'stageTiles', 'stageNameTag', 'stageMedia', 'stageTid']) assert.strictEqual(GROUPS[g]?.when, 'call', g);
	});

	it('has no empty group, duplicate selector within a group or unknown "when"', () => {
		for (const [name, g] of Object.entries(GROUPS)) {
			assert.ok(g.selectors.length > 0, name);
			assert.strictEqual(new Set(g.selectors).size, g.selectors.length, name);
			assert.ok(['captions', 'call', 'chat', 'menu'].includes(g.when), name);
		}
	});
});

describe('probe script helpers', () => {
	it('the page expression is valid JavaScript and returns only numbers', () => {
		const els = [{ getClientRects: () => [1] }, { getClientRects: () => [] }];
		const document = { querySelectorAll: (s) => { if (s === 'bad') throw new Error('x'); return s === 'two' ? els : []; } };
		const result = vm.runInNewContext(pageExpression(['two', 'none', 'bad']), { document, Array });
		assert.deepStrictEqual(JSON.parse(JSON.stringify(result)), [[2, 1], [0, 0], [-1, -1]]);
	});

	it('merges the largest counts and judges a group by any match', () => {
		assert.deepStrictEqual(mergeCounts([[[0, 0], [2, 1]], [[1, 1], [0, 0]]], 2), [[1, 1], [2, 1]]);
		const rows = [
			{ group: 'a', when: 'call', matches: 0 }, { group: 'a', when: 'call', matches: 2 },
			{ group: 'b', when: 'chat', matches: 0 }, { group: 'c', when: 'menu', matches: 0 },
		];
		const v = Object.fromEntries(groupVerdicts(rows, ['menu']).map((g) => [g.group, g]));
		assert.ok(v.a.matched);
		assert.ok(!v.b.matched && !v.b.skipped);
		assert.ok(v.c.skipped);
	});
});
