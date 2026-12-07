'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert');
const CaptionMerger = require('../../app/plugins/recorder/captionMerger');

describe('CaptionMerger progressive captions', () => {
	it('adds a new utterance and folds growing partials into the same row', () => {
		const m = new CaptionMerger();
		const a = m.ingest('Ann', 'We should', 1000);
		assert.deepStrictEqual([a.op, a.index], ['add', 0]);
		const b = m.ingest('Ann', 'We should ship on', 2000);
		assert.deepStrictEqual([b.op, b.index, b.entry.text], ['update', 0, 'We should ship on']);
		const c = m.ingest('Ann', 'We should ship on Friday.', 3000);
		assert.strictEqual(c.entry.text, 'We should ship on Friday.');
		assert.strictEqual(m.transcript.length, 1);
	});

	it('ignores unchanged text and shorter pieces of a fuller row', () => {
		const m = new CaptionMerger();
		m.ingest('Ann', 'We should ship on Friday', 1000);
		assert.strictEqual(m.ingest('Ann', 'We should ship on Friday', 1500), null);
		assert.strictEqual(m.ingest('Ann', 'should ship on', 1800), null);
		assert.strictEqual(m.transcript.length, 1);
	});

	it('keeps the finalized text of a re-punctuated re-emit', () => {
		const m = new CaptionMerger();
		m.ingest('Ann', 'like what do you actually want us to do', 1000);
		const r = m.ingest('Ann', 'Like, what do you actually want us to do?', 2000);
		assert.strictEqual(r.op, 'update');
		assert.strictEqual(r.entry.text, 'Like, what do you actually want us to do?');
	});

	it('keeps different authors in separate rows and tracks each author', () => {
		const m = new CaptionMerger();
		m.ingest('Ann', 'Hello there everyone', 1000);
		m.ingest('Bob', 'Hi Ann', 2000);
		const r = m.ingest('Ann', 'Hello there everyone and welcome', 3000);
		assert.deepStrictEqual([r.op, r.index], ['update', 0]);
		assert.strictEqual(m.transcript.length, 2);
	});

	it('starts a new row once the old one is outside the merge window', () => {
		const m = new CaptionMerger();
		m.ingest('Ann', 'We should ship on Friday', 1000);
		const r = m.ingest('Ann', 'We should ship on Friday and more', 120000);
		assert.strictEqual(r.op, 'add');
	});

	it('stamps elapsed as mm:ss', () => {
		const m = new CaptionMerger();
		assert.strictEqual(m.ingest('Ann', 'Hello', 125000).entry.elapsed, '02:05');
	});
});

describe('CaptionMerger restore and seed', () => {
	it('restore rebuilds state so a re-attached renderer keeps merging', () => {
		const m = new CaptionMerger();
		m.restore([{ elapsed: '00:01', timestamp: 1000, author: 'Ann', text: 'We should ship' }]);
		const r = m.ingest('Ann', 'We should ship on Friday', 2000);
		assert.deepStrictEqual([r.op, r.index], ['update', 0]);
	});

	it('seed marks on-screen captions as seen without recording them', () => {
		const m = new CaptionMerger();
		m.seed([{ author: 'Ann', text: 'Old meeting caption' }]);
		assert.strictEqual(m.ingest('Ann', 'Old meeting caption', 1000), null);
		assert.strictEqual(m.transcript.length, 0);
		assert.strictEqual(m.ingest('Ann', 'Something new entirely', 2000).op, 'add');
	});

	it('addChat appends without merging', () => {
		const m = new CaptionMerger();
		m.ingest('Ann', 'Hello there', 1000);
		const r = m.addChat({ elapsed: '00:02', timestamp: 2000, author: 'Ann', text: 'Hello there', source: 'chat' });
		assert.strictEqual(r.index, 1);
		assert.strictEqual(m.transcript.length, 2);
	});
});
