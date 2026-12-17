'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRecorderTools, resolveFolder, validateArgs, TOOLS, MAX_RESPONSE } = require('../../app/plugins/recorder/mcpTools');
const registry = require('../../app/plugins/mcp/registry');

function writeRecording(root, name, { title = name, rows = 3, state = 'complete', summary = false, notes = false, text } = {}) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  const transcript = Array.from({ length: rows }, (_, i) => ({ elapsed: `00:0${i % 10}`, author: 'Ann', text: text ?? `line ${i} budget`, source: 'caption' }));
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ title, state, recordedAt: '2026-12-01T10:00:00.000Z', duration: 600000, participants: ['Ann'], transcript, summary: summary ? 'summary.md' : null, hasNotes: notes }));
  fs.writeFileSync(path.join(dir, 'transcript.md'), transcript.map((e) => `**[${e.elapsed}]** **${e.author}:** ${e.text}`).join('\n'));
  if (summary) fs.writeFileSync(path.join(dir, 'summary.md'), '# Summary\n\nWe agreed.');
  if (notes) fs.writeFileSync(path.join(dir, 'notes.md'), '# Notes\n\nremember');
  return dir;
}

function fakeManager(over = {}) {
  const calls = { summarize: [], vocab: [] };
  const entries = [];
  return {
    calls,
    enabled: true,
    isEnabled() { return this.enabled; },
    isSummaryEnabled: () => true,
    getSummaryStatus: () => ({ phase: 'idle' }),
    listSummaryTemplates: () => [{ id: 'default' }, { id: 'standup' }],
    summarizeQueued(folder, template) { calls.summarize.push([folder, template]); return Promise.resolve({ ok: true }); },
    vocabulary(op, req) {
      calls.vocab.push([op, req]);
      if (op === 'add') {
        if (!req.entry.term && !req.entry.from) return { ok: false, error: 'bad', entries, enabled: true };
        entries.push({ id: 'x' + entries.length, kind: req.entry.term ? 'term' : 'rule', ...req.entry });
      }
      return { ok: true, entries, enabled: true };
    },
    ...over,
  };
}

describe('recorder MCP tools', () => {
  let root;
  let outside;
  let manager;
  let tools;
  const call = (name, args = {}) => tools.call(name, args);

  beforeEach(() => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'rec-mcp-'));
    root = path.join(base, 'save');
    outside = path.join(base, 'outside');
    fs.mkdirSync(root);
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'secret.md'), 'TOP SECRET');
    writeRecording(root, '2026-12-01 Budget', { summary: true, notes: true, rows: 5 });
    writeRecording(root, '2026-12-02 Chat Ann', { title: 'Ann', rows: 2 });
    manager = fakeManager();
    tools = createRecorderTools({ manager, saveDir: root });
  });
  afterEach(() => fs.rmSync(path.dirname(root), { recursive: true, force: true }));

  it('lists newest first with the fields an agent needs and no paths', () => {
    const r = call('recorder_list_recordings');
    assert.deepStrictEqual(r.recordings.map((x) => x.folder), ['2026-12-02 Chat Ann', '2026-12-01 Budget']);
    const b = r.recordings[1];
    assert.deepStrictEqual({ kind: b.kind, hasSummary: b.hasSummary, hasNotes: b.hasNotes, messages: b.messages, durationMin: b.durationMin }, { kind: 'meeting', hasSummary: true, hasNotes: true, messages: 5, durationMin: 10 });
    assert.strictEqual(r.recordings[0].kind, 'chat');
    assert.ok(!JSON.stringify(r).includes(root));
  });

  it('pages the list', () => {
    const p1 = call('recorder_list_recordings', { limit: 1 });
    assert.strictEqual(p1.recordings.length, 1);
    assert.strictEqual(p1.hasMore, true);
    const p2 = call('recorder_list_recordings', { limit: 1, offset: 1 });
    assert.strictEqual(p2.recordings[0].folder, '2026-12-01 Budget');
    assert.strictEqual(p2.hasMore, false);
    assert.strictEqual(call('recorder_list_recordings', { query: 'budget' }).recordings.length, 1);
  });

  it('gets a recording with a transcript slice', () => {
    const r = call('recorder_get_recording', { folder: '2026-12-01 Budget', offset: 1, limit: 2 });
    assert.deepStrictEqual(r.transcript.map((x) => x.index), [1, 2]);
    assert.strictEqual(r.hasMore, true);
    assert.strictEqual(r.messages, 5);
    assert.ok(!JSON.stringify(r).includes(root));
  });

  it('caps long row text and the whole response, and says so', () => {
    writeRecording(root, 'big', { rows: 500, text: 'x'.repeat(5000) });
    const r = call('recorder_get_recording', { folder: 'big', limit: 500 });
    assert.ok(r.transcript[0].text.length <= 1000);
    assert.ok(JSON.stringify(r).length <= MAX_RESPONSE);
    assert.strictEqual(r.truncated, true);
    fs.writeFileSync(path.join(root, 'big', 'summary.md'), 'y'.repeat(200000));
    const s = call('recorder_get_summary', { folder: 'big' });
    assert.ok(JSON.stringify(s).length <= MAX_RESPONSE);
    assert.strictEqual(s.truncated, true);
  });

  it('reads summary and notes, and reports their absence', () => {
    assert.match(call('recorder_get_summary', { folder: '2026-12-01 Budget' }).text, /We agreed/);
    assert.match(call('recorder_get_notes', { folder: '2026-12-01 Budget' }).text, /remember/);
    assert.strictEqual(call('recorder_get_summary', { folder: '2026-12-02 Chat Ann' }).text, null);
    assert.strictEqual(call('recorder_get_notes', { folder: '2026-12-02 Chat Ann' }).text, null);
  });

  it('refuses path traversal, absolute paths and separators', () => {
    for (const folder of ['../outside', '..', '.', outside, '/etc', 'a/b', '2026-12-01 Budget/..', '..\\outside', 'x\0y', '']) {
      for (const name of ['recorder_get_recording', 'recorder_get_summary', 'recorder_get_notes', 'recorder_summarize']) {
        const r = call(name, { folder });
        assert.strictEqual(r.ok, false, `${name} ${JSON.stringify(folder)}`);
      }
    }
    assert.deepStrictEqual(manager.calls.summarize, []);
  });

  it('refuses a folder symlink that leaves the save dir', () => {
    fs.symlinkSync(outside, path.join(root, 'evil'));
    assert.strictEqual(call('recorder_get_recording', { folder: 'evil' }).ok, false);
    assert.strictEqual(call('recorder_get_notes', { folder: 'evil' }).ok, false);
    assert.ok(resolveFolder(root, 'evil').error);
  });

  it('refuses a file symlink that leaves the recording folder', () => {
    fs.rmSync(path.join(root, '2026-12-01 Budget', 'summary.md'));
    fs.symlinkSync(path.join(outside, 'secret.md'), path.join(root, '2026-12-01 Budget', 'summary.md'));
    const r = call('recorder_get_summary', { folder: '2026-12-01 Budget' });
    assert.strictEqual(r.text, null);
    assert.ok(!JSON.stringify(r).includes('SECRET'));
    fs.rmSync(path.join(root, '2026-12-01 Budget', 'meta.json'));
    fs.symlinkSync(path.join(outside, 'secret.md'), path.join(root, '2026-12-01 Budget', 'meta.json'));
    assert.strictEqual(call('recorder_get_recording', { folder: '2026-12-01 Budget' }).ok, false);
  });

  it('works when the save dir itself is a symlink', () => {
    const link = path.join(path.dirname(root), 'link');
    fs.symlinkSync(root, link);
    const t = createRecorderTools({ manager, saveDir: link });
    assert.strictEqual(t.call('recorder_get_summary', { folder: '2026-12-01 Budget' }).ok, true);
  });

  it('searches with snippets, row index and paging', () => {
    const r = call('recorder_search', { query: 'BUDGET' });
    assert.strictEqual(r.hits.length, 7);
    assert.deepStrictEqual(Object.keys(r.hits[0]).sort(), ['date', 'folder', 'index', 'snippet', 'title']);
    assert.ok(!JSON.stringify(r).includes(root));
    const p = call('recorder_search', { query: 'budget', limit: 3, offset: 5 });
    assert.strictEqual(p.hits.length, 2);
    assert.strictEqual(p.hasMore, false);
    assert.strictEqual(call('recorder_search', { query: 'a' }).ok, false);
  });

  it('summarize queues without waiting and passes the template', () => {
    const r = call('recorder_summarize', { folder: '2026-12-01 Budget', template: 'standup' });
    assert.strictEqual(r.started, true);
    assert.deepStrictEqual(manager.calls.summarize, [[path.join(root, '2026-12-01 Budget'), 'standup']]);
    assert.strictEqual(call('recorder_summarize', { folder: '2026-12-01 Budget', template: 'nope' }).ok, false);
  });

  it('summarize refuses when disabled, running recordings, and already queued ones', () => {
    writeRecording(root, 'live', { state: 'recording' });
    assert.match(call('recorder_summarize', { folder: 'live' }).error, /in progress/);
    manager.getSummaryStatus = () => ({ phase: 'running' });
    assert.strictEqual(call('recorder_summarize', { folder: '2026-12-01 Budget' }).started, false);
    manager.isSummaryEnabled = () => false;
    assert.match(call('recorder_summarize', { folder: '2026-12-01 Budget' }).error, /not enabled/);
  });

  it('lists and adds vocabulary', () => {
    assert.strictEqual(call('recorder_add_vocabulary', { term: 'Kubernetes' }).ok, true);
    assert.strictEqual(call('recorder_add_vocabulary', { from: 'cooper netties', to: 'Kubernetes' }).ok, true);
    assert.strictEqual(call('recorder_add_vocabulary', {}).ok, false);
    assert.strictEqual(call('recorder_add_vocabulary', { term: 'a', from: 'b', to: 'c' }).ok, false);
    assert.strictEqual(call('recorder_add_vocabulary', { from: 'b' }).ok, false);
    const l = call('recorder_list_vocabulary');
    assert.deepStrictEqual(l.entries.map((e) => e.term ?? e.from), ['Kubernetes', 'cooper netties']);
  });

  it('validates arguments', () => {
    assert.match(call('recorder_get_recording', {}).error, /missing/);
    assert.match(call('recorder_get_recording', { folder: 5 }).error, /string/);
    assert.match(call('recorder_list_recordings', { limit: 1000 }).error, /between/);
    assert.match(call('recorder_list_recordings', { limit: 1.5 }).error, /integer/);
    assert.match(call('recorder_list_recordings', { bogus: 1 }).error, /unknown argument/);
    assert.match(call('recorder_search', { query: 'x'.repeat(201) }).error, /too long/);
    assert.strictEqual(validateArgs(TOOLS[0].inputSchema, {}), null);
    assert.throws(() => tools.call('nope', {}), /unknown tool/);
  });

  it('follows recorder.enabled and the registry', () => {
    const off = registry.register(tools);
    try {
      assert.ok(registry.active().includes(tools));
      manager.enabled = false;
      assert.ok(!registry.active().includes(tools));
      manager.enabled = true;
    } finally {
      off();
    }
    assert.ok(!registry.active().includes(tools));
  });

  it('flags write tools', () => {
    assert.deepStrictEqual(TOOLS.filter((t) => t.write).map((t) => t.name), ['recorder_summarize', 'recorder_add_vocabulary']);
  });
});
