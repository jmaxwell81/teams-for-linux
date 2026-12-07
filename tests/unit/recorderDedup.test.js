'use strict';

// Ported from the Teams Meeting Documenter's dedup.test.js (jest -> node:test).
const { describe, it } = require('node:test');
const assert = require('node:assert');
const { consolidateTranscript, removeDuplicates, boundaryOverlap, isContiguousSubsequence, isNearDuplicate, tokenize } =
	require('../../app/plugins/recorder/dedup');

const e = (timestamp, author, text) => ({ elapsed: '00:00', timestamp, author, text });

describe('consolidateTranscript: the reported repetition', () => {
	const reported = [
		e(556000, 'Nooner, Joey', "Like what do you actually want us to do like this this isn't a meeting"),
		e(560000, 'Nooner, Joey', 'Like, what do you actually want us to do like this?'),
		e(560000, 'Nooner, Joey', "This isn't a meeting to talk about planning stop calling it that"),
		e(563000, 'Nooner, Joey', "This isn't a meeting to talk about planning."),
		e(563000, 'Nooner, Joey', 'Stop calling it that.'),
	];

	it('collapses all five rows into one entry holding every distinct word', () => {
		const out = consolidateTranscript(reported);
		assert.strictEqual(out.length, 1);
		const words = out[0].text.toLowerCase();
		for (const w of ['like', 'actually', 'want', 'meeting', 'talk', 'planning', 'stop', 'calling']) {
			assert.ok(words.includes(w), w);
		}
		assert.strictEqual(out[0].author, 'Nooner, Joey');
		assert.strictEqual(out[0].timestamp, 556000);
	});
});

describe('consolidateTranscript: merge rules', () => {
	it('drops an exact duplicate and a re-cased one', () => {
		assert.strictEqual(consolidateTranscript([e(0, 'A', 'Hello world'), e(1000, 'A', 'Hello world')]).length, 1);
		assert.strictEqual(consolidateTranscript([e(0, 'A', 'this is a test'), e(1000, 'A', 'This is a test.')]).length, 1);
	});

	it('keeps the longer text when the new caption is a superset', () => {
		const out = consolidateTranscript([e(0, 'A', 'Yes'), e(1000, 'A', 'Yes I agree')]);
		assert.deepStrictEqual(out.map((x) => x.text), ['Yes I agree']);
	});

	it('appends the tail of a continuation', () => {
		const out = consolidateTranscript([e(0, 'A', 'I went to the store'), e(1000, 'A', 'to the store and bought milk')]);
		assert.strictEqual(out[0].text, 'I went to the store and bought milk');
	});

	it('never merges different speakers, distant entries, or a single shared word', () => {
		assert.strictEqual(consolidateTranscript([e(0, 'A', 'Hello there'), e(1000, 'B', 'Hello there')]).length, 2);
		assert.strictEqual(consolidateTranscript([e(0, 'A', 'Hello world'), e(120000, 'A', 'Hello world')]).length, 2);
		assert.strictEqual(consolidateTranscript([e(0, 'A', 'I like the meeting'), e(1000, 'A', 'the weather is nice today')]).length, 2);
	});

	it('is robust to bad input', () => {
		assert.deepStrictEqual(consolidateTranscript(null), []);
		assert.deepStrictEqual(consolidateTranscript([null, { text: 5 }, e(0, 'A', '   ')]), []);
	});
});

describe('removeDuplicates', () => {
	it('drops a non-adjacent repeat of the same speaker', () => {
		const out = removeDuplicates([
			e(0, 'A', 'We should ship on Friday'),
			e(1000, 'B', 'Agreed'),
			e(2000, 'A', 'We should ship on Friday'),
		]);
		assert.strictEqual(out.length, 2);
	});

	it('drops an earlier partial that a fuller line supersedes', () => {
		const out = removeDuplicates([e(0, 'A', 'We should ship'), e(1000, 'B', 'ok'), e(2000, 'A', 'We should ship on Friday')]);
		assert.strictEqual(out.length, 2);
		assert.ok(out.some((x) => x.text === 'We should ship on Friday'));
		assert.ok(!out.some((x) => x.text === 'We should ship'));
	});
});

describe('token helpers', () => {
	it('boundaryOverlap and isContiguousSubsequence', () => {
		assert.strictEqual(boundaryOverlap(['a', 'b', 'c'], ['b', 'c', 'd']), 2);
		assert.ok(isContiguousSubsequence(['a', 'b', 'c'], ['b', 'c']));
		assert.ok(!isContiguousSubsequence(['a', 'b', 'c'], ['a', 'c']));
	});

	it('very short utterances only match exactly', () => {
		assert.ok(!isNearDuplicate(tokenize('Yeah').map((t) => t.norm), tokenize('Okay').map((t) => t.norm)));
	});
});
