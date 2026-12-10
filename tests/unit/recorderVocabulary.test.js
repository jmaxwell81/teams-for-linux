'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const rec = (f) => path.join(__dirname, '..', '..', 'app', 'plugins', 'recorder', f);
const { VocabularyStore, applyVocabulary, suggestFromEdit, normalizeEntry, parseLine, fuzzyFix } = require(rec('vocabulary'));
const { RecorderSession } = require(rec('session'));
const { summarizeMeta } = require(rec('summarizer'));

const rule = (from, to, o = {}) => ({ kind: 'rule', from, to, wholeWord: true, caseSensitive: false, ...o });

describe('replacement rules', () => {
	it('replaces whole words only by default, ignoring case', () => {
		const v = { rules: [rule('mcmullen', 'McMullen')] };
		assert.strictEqual(applyVocabulary('Ask MCMULLEN, not mcmullens.', v).text, 'Ask McMullen, not mcmullens.');
	});
	it('can match inside words and match case', () => {
		assert.strictEqual(applyVocabulary('xcatx Cat', { rules: [rule('cat', 'dog', { wholeWord: false, caseSensitive: true })] }).text, 'xdogx Cat');
	});
	it('treats the pattern literally', () => {
		assert.strictEqual(applyVocabulary('a.b axb', { rules: [rule('a.b', 'ok')] }).text, 'ok axb');
	});
	it('reports whether anything changed', () => {
		assert.strictEqual(applyVocabulary('nothing here', { rules: [rule('zzz', 'y')] }).changed, false);
		assert.strictEqual(applyVocabulary('zzz', { rules: [rule('zzz', 'y')] }).changed, true);
	});
	it('replaces with the text as written, not as a regex template', () => {
		assert.strictEqual(applyVocabulary('foo', { rules: [rule('foo', '$& $1')] }).text, '$& $1');
	});
});

describe('fuzzy fix of saved names and terms', () => {
	const terms = ['Don McMullen', 'Kubernetes', 'Walter'];
	it('fixes a one-letter near miss of a long word', () => {
		assert.strictEqual(fuzzyFix('Mcmulen said', terms), 'McMullen said');
		assert.strictEqual(fuzzyFix('we run Kubernetis', terms), 'we run Kubernetes');
		assert.strictEqual(fuzzyFix('Kubernetes is up', terms), 'Kubernetes is up');
	});
	it('leaves words under 5 letters, a different first letter, and two edits alone', () => {
		assert.strictEqual(fuzzyFix('Dan said', terms), 'Dan said');
		assert.strictEqual(fuzzyFix('Xalter', terms), 'Xalter');
		assert.strictEqual(fuzzyFix('Waltxx', terms), 'Waltxx');
		assert.strictEqual(fuzzyFix('Walters', terms), 'Walters', 'a plural is not a misspelling');
	});
	it('does not turn an ordinary lower-case word into a capitalised name', () => {
		assert.strictEqual(fuzzyFix('walter ran', terms), 'walter ran');
		assert.strictEqual(fuzzyFix('Walte ran', terms), 'Walter ran');
	});
	it('does nothing when two saved words could claim the word', () => {
		assert.strictEqual(fuzzyFix('Smith', ['Smitt', 'Smits']), 'Smith');
	});
	it('does not touch a word that is itself saved', () => {
		assert.strictEqual(fuzzyFix('Smith and Smyth', ['Smith', 'Smyth']), 'Smith and Smyth');
	});
	it('keeps an all-caps word in capitals', () => {
		assert.strictEqual(fuzzyFix('KUBERNETIS', terms), 'KUBERNETES');
	});
	it('runs after the rules', () => {
		assert.strictEqual(applyVocabulary('Mcmulen and teh', { rules: [rule('teh', 'the')], terms }).text, 'McMullen and the');
	});
});

describe('suggestFromEdit', () => {
	it('names the replaced words', () => {
		assert.deepStrictEqual(suggestFromEdit('We ship on Frydae with Mcmulen', 'We ship on Friday with McMullen.'), [
			{ from: 'Frydae', to: 'Friday' },
			{ from: 'Mcmulen', to: 'McMullen' },
		]);
	});
	it('offers a short run of words and ignores punctuation around words', () => {
		assert.deepStrictEqual(suggestFromEdit('talk to Don Mac Mullen, now', 'talk to Don McMullen now'), [{ from: 'Mac Mullen', to: 'McMullen' }]);
	});
	it('offers nothing for an insertion, a deletion or no change', () => {
		assert.deepStrictEqual(suggestFromEdit('a b c', 'a b c d'), []);
		assert.deepStrictEqual(suggestFromEdit('a b c', 'a c'), []);
		assert.deepStrictEqual(suggestFromEdit('a b c', 'a b c.'), []);
	});
	it('offers nothing for a rewritten line', () => {
		assert.deepStrictEqual(suggestFromEdit('one two three four five six', 'alpha beta gamma delta epsilon zeta'), []);
		assert.deepStrictEqual(suggestFromEdit('a b c d e f g h', 'A B C D E F G H'), []);
	});
	it('counts a change of case', () => {
		assert.deepStrictEqual(suggestFromEdit('ask mcmullen', 'ask McMullen'), [{ from: 'mcmullen', to: 'McMullen' }]);
	});
	it('copes with missing text', () => {
		assert.deepStrictEqual(suggestFromEdit(undefined, 'x'), []);
	});
});

describe('entries and the store', () => {
	let dir, file;
	beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recorder-vocab-')); file = path.join(dir, 'v.json'); });
	afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

	it('normalizes and refuses bad entries', () => {
		assert.strictEqual(normalizeEntry({ from: 'a', to: 'a' }), null);
		assert.strictEqual(normalizeEntry({ from: '', to: 'a' }), null);
		assert.strictEqual(normalizeEntry({ term: '  ' }), null);
		assert.strictEqual(normalizeEntry('x'), null);
		assert.deepStrictEqual({ ...normalizeEntry({ term: ' Kube\n netes ' }), id: 'x' }, { id: 'x', kind: 'term', term: 'Kube netes' });
		assert.strictEqual(normalizeEntry({ from: 'a', to: 'b' }).wholeWord, true);
	});
	it('parses bulk lines', () => {
		assert.deepStrictEqual({ ...parseLine('Mcmullen => McMullen'), id: 0 }, { id: 0, kind: 'rule', from: 'Mcmullen', to: 'McMullen', wholeWord: true, caseSensitive: false });
		assert.strictEqual(parseLine('Kubernetes').kind, 'term');
		assert.strictEqual(parseLine(' => x'), null);
	});
	it('adds, updates, removes and survives a restart', () => {
		const s = new VocabularyStore({ file });
		const a = s.add({ from: 'teh', to: 'the' });
		assert.ok(a.ok);
		assert.ok(s.add({ term: 'Kubernetes' }).ok);
		assert.strictEqual(s.add({ from: 'TEH', to: 'The' }).ok, true, 'same wrong word updates the entry');
		assert.strictEqual(s.list().length, 2);
		assert.ok(s.update(a.entry.id, { from: 'teh', to: 'thee', wholeWord: false }).ok);
		const again = new VocabularyStore({ file });
		assert.strictEqual(again.list().find((e) => e.id === a.entry.id).to, 'thee');
		assert.ok(again.remove(a.entry.id).ok);
		assert.strictEqual(again.remove(a.entry.id).ok, false);
		assert.strictEqual(new VocabularyStore({ file }).list().length, 1);
	});
	it('adds many lines and counts the unusable ones', () => {
		const s = new VocabularyStore({ file });
		const r = s.bulkAdd('a => b\n\nKubernetes\nsame => same\nKubernetes');
		assert.deepStrictEqual({ added: r.added, skipped: r.skipped }, { added: 3, skipped: 1 });
		assert.strictEqual(s.list().length, 2);
	});
	it('starts empty on a damaged file and applies what it holds', () => {
		fs.writeFileSync(file, '{nope');
		const s = new VocabularyStore({ file });
		assert.deepStrictEqual(s.list(), []);
		s.add({ from: 'teh', to: 'the' });
		assert.strictEqual(s.apply('teh cat').text, 'the cat');
	});
	it('says what a suggestion already has', () => {
		const s = new VocabularyStore({ file });
		s.add({ from: 'Frydae', to: 'Friday' });
		s.add({ term: 'McMullen' });
		assert.ok(s.has({ from: 'frydae', to: 'Friday' }));
		assert.ok(s.has({ from: 'Mcmulen', to: 'mcmullen' }));
		assert.ok(!s.has({ from: 'x', to: 'y' }));
	});
	it('writes the summary note', () => {
		const s = new VocabularyStore({ file });
		assert.strictEqual(s.promptNote(), '');
		s.add({ term: 'Don McMullen' });
		s.add({ from: 'cube ernetes', to: 'Kubernetes' });
		const note = s.promptNote();
		assert.match(note, /Known names and terms \(use exactly these spellings\): Don McMullen, Kubernetes\./);
		assert.match(note, /"cube ernetes" = "Kubernetes"/);
	});
});

describe('recording and summary', () => {
	let base;
	beforeEach(() => { base = fs.mkdtempSync(path.join(os.tmpdir(), 'recorder-vocab-rec-')); });
	afterEach(() => { fs.rmSync(base, { recursive: true, force: true }); });
	const vocabulary = { apply: (t) => applyVocabulary(t, { rules: [rule('mcmullen', 'McMullen')], terms: [] }) };

	it('fixes captions and speech-to-text as they arrive, flags the row, and follows later updates', () => {
		const s = new RecorderSession({ baseDir: base, vocabulary });
		const entry = { uid: 'a', elapsed: '00:01', timestamp: 1000, author: 'X', text: 'hi mcmullen' };
		assert.ok(s.apply({ op: 'add', index: 0, entry }));
		assert.strictEqual(s.transcript[0].text, 'hi McMullen');
		assert.strictEqual(s.transcript[0].vocab, true);
		assert.ok(s.apply({ op: 'update', index: 0, entry: { ...entry, text: 'hi mcmullen and you' } }));
		assert.strictEqual(s.transcript[0].text, 'hi McMullen and you');
		s.addAsr([{ elapsed: '00:02', timestamp: 2000, author: 'Speech', text: 'mcmullen', source: 'asr' }]);
		assert.strictEqual(s.merged().at(-1).text, 'McMullen');
		s.apply({ op: 'add', index: 1, entry: { uid: 'b', timestamp: 3000, author: 'X', text: 'plain' } });
		assert.strictEqual(s.transcript[1].vocab, undefined);
	});
	it('leaves chat alone and keeps a corrected row as the user wrote it', () => {
		const s = new RecorderSession({ baseDir: base, vocabulary });
		s.apply({ op: 'add', index: 0, entry: { uid: 'c', timestamp: 1, author: 'X', text: 'mcmullen', source: 'chat' } });
		assert.strictEqual(s.transcript[0].text, 'mcmullen');
		s.apply({ op: 'add', index: 1, entry: { uid: 'd', timestamp: 2, author: 'X', text: 'mcmullen' } });
		const done = s.editEntry({ uid: 'd', text: 'mcmullen, by hand' });
		assert.strictEqual(done.before, 'McMullen');
		assert.strictEqual(done.entry.vocab, undefined);
		s.apply({ op: 'update', index: 1, entry: { uid: 'd', timestamp: 2, author: 'X', text: 'mcmullen more' } });
		assert.strictEqual(s.transcript[1].text, 'mcmullen, by hand');
		assert.strictEqual(s.transcript[1].vocab, undefined);
	});
	it('puts the names note in front of every summary prompt', async () => {
		const prompts = [];
		const fetchFn = async (url, init) => {
			prompts.push(JSON.parse(init.body).prompt);
			return { ok: true, json: async () => ({ response: 'ok' }) };
		};
		const meta = { title: 't', transcript: [{ elapsed: '0', author: 'A', text: 'x'.repeat(50) }, { elapsed: '1', author: 'A', text: 'y'.repeat(50) }] };
		await summarizeMeta(meta, { provider: 'ollama' }, { fetchFn, chunkChars: 60, vocabulary: 'Known names and terms: Zed.' });
		assert.ok(prompts.length > 1);
		assert.ok(prompts.every((p) => p.startsWith('Known names and terms: Zed.\n\n')));
		prompts.length = 0;
		await summarizeMeta(meta, { provider: 'ollama' }, { fetchFn });
		assert.ok(!prompts[0].includes('Known names'));
	});
});

describe('pages', () => {
	const read = (f) => fs.readFileSync(rec(f), 'utf8');
	it('load the shared dialog from their own folder tree (CSP: script and style from self only)', () => {
		for (const [page, dir] of [['viewer.html', 'viewer'], ['panel.html', 'live']]) {
			const html = read(`${dir}/${page}`);
			assert.match(html, /<script src="\.\.\/vocabDialog\.js">/);
			assert.match(html, /href="\.\.\/vocabDialog\.css"/);
			assert.match(html, /id="btn-vocab"/);
			assert.doesNotMatch(html, /<script>|style=/);
		}
	});
	it('the config option is on by default', () => {
		assert.strictEqual(require(rec('configFragment')).options.recorder.default.vocabulary.enabled, true);
	});
});
