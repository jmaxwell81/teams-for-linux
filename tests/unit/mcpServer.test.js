'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { createMcpServer } = require('../../app/plugins/mcp/server');
const { TOOLS } = require('../../app/plugins/mcp/tools');
const { AppBus } = require('../../app/plugins/appbus/bus');

const TOKEN = 'a'.repeat(64);

function request(port, { method = 'POST', headers = {}, body, path: p = '/mcp' } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers }, (res) => {
      let text = '';
      res.on('data', (c) => (text += c));
      res.on('end', () => resolve({ status: res.statusCode, text, json: text ? JSON.parse(text) : null }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(typeof body === 'string' ? body : JSON.stringify(body));
    req.end();
  });
}

describe('MCP server', () => {
  let server;
  let port;
  let bus;
  let allowWrites = true;
  let root;
  const auth = { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' };
  const rpc = (method, params, id = 1) => request(port, { headers: auth, body: { jsonrpc: '2.0', id, method, params } });
  const call = async (name, args) => {
    const res = await rpc('tools/call', { name, arguments: args });
    return { ...res, result: JSON.parse(res.json.result.content[0].text), isError: res.json.result.isError };
  };

  before(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-test-'));
    bus = new AppBus({ app: 'teams-ii', version: '1', dataDir: path.join(root, 'd'), busDir: path.join(root, 'b'), notify() {}, defaults: { ingress: 'notify', egress: 'drop' }, log: { warn() {} } });
    await bus.start();
    server = createMcpServer({ token: TOKEN, port: () => port, getApi: () => bus, allowWrites: () => allowWrites, version: '1' });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    port = server.address().port;
  });
  after(async () => {
    await new Promise((r) => server.close(r));
    await bus.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('rejects a missing or wrong token', async () => {
    assert.strictEqual((await request(port, { body: {} })).status, 401);
    assert.strictEqual((await request(port, { headers: { Authorization: 'Bearer nope' }, body: {} })).status, 401);
  });

  it('rejects any Origin header and a foreign Host', async () => {
    assert.strictEqual((await request(port, { headers: { ...auth, Origin: 'http://evil.example' }, body: {} })).status, 403);
    assert.strictEqual((await request(port, { headers: { ...auth, Host: 'evil.example' }, body: {} })).status, 403);
    assert.strictEqual((await request(port, { headers: { ...auth, Host: `localhost:${port}` }, body: { jsonrpc: '2.0', id: 1, method: 'ping' } })).status, 200);
  });

  it('answers POST /mcp only', async () => {
    assert.strictEqual((await request(port, { method: 'GET', headers: auth })).status, 405);
    assert.strictEqual((await request(port, { headers: auth, path: '/other', body: {} })).status, 404);
  });

  it('caps the body at 1 MB', async () => {
    const res = await request(port, { headers: auth, body: JSON.stringify({ pad: 'x'.repeat(1024 * 1024 + 10) }) }).catch((e) => ({ status: e.code }));
    assert.ok(res.status === 413 || res.status === 'ECONNRESET' || res.status === 'EPIPE', `got ${res.status}`);
  });

  it('initialize, notifications and tools/list', async () => {
    const init = await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } });
    assert.strictEqual(init.json.result.protocolVersion, '2025-03-26');
    assert.ok(init.json.result.capabilities.tools);
    const note = await request(port, { headers: auth, body: { jsonrpc: '2.0', method: 'notifications/initialized' } });
    assert.strictEqual(note.status, 202);
    const list = await rpc('tools/list');
    assert.deepStrictEqual(list.json.result.tools.map((t) => t.name), TOOLS.map((t) => t.name));
    assert.deepStrictEqual(list.json.result.tools.map((t) => t.name), ['bus_status', 'bus_recent_events', 'bus_publish', 'teams_message_user', 'rules_get', 'rules_validate', 'rules_test', 'rules_set', 'rules_history', 'rules_rollback']);
    assert.strictEqual((await rpc('nope')).json.error.code, -32601);
    assert.strictEqual((await request(port, { headers: auth, body: '{bad' })).status, 400);
  });

  it('the read tools work', async () => {
    const status = await call('bus_status', {});
    assert.strictEqual(status.result.app, 'teams-ii');
    const got = await call('rules_get', {});
    assert.strictEqual(got.result.version, 1);
    const valid = await call('rules_validate', { rules: { version: 1, rules: [{ id: 'x', stage: 'egress', when: {}, then: [{ forward: { to: ['nope!'] } }] }] } });
    assert.strictEqual(valid.result.ok, false);
    assert.strictEqual(valid.result.errors[0].pointer, '/rules/0/then/0/forward/to');
    const test = await call('rules_test', { event: { type: 'notification.mail', data: { title: 't' } } });
    assert.deepStrictEqual(test.result.actions, [{ notify: {} }]);
    assert.deepStrictEqual((await call('bus_recent_events', { limit: 5 })).result, { events: [] });
    assert.strictEqual((await rpc('tools/call', { name: 'nope', arguments: {} })).json.error.code, -32602);
  });

  it('the write tools edit the rules, enforce the version lock and roll back', async () => {
    const rules = { rules: [{ id: 'quiet', stage: 'ingress', when: { type: 'notification.*' }, then: [{ drop: true }] }] };
    const stale = await call('rules_set', { rules, expected_version: 5 });
    assert.strictEqual(stale.isError, true);
    assert.strictEqual(stale.result.code, 'stale');
    const ok = await call('rules_set', { rules, expected_version: 1 });
    assert.deepStrictEqual([ok.isError, ok.result.version], [false, 2]);
    const hist = await call('rules_history', {});
    assert.deepStrictEqual(hist.result.versions.map((v) => v.version), [2, 1]);
    const back = await call('rules_rollback', { version: 1 });
    assert.deepStrictEqual([back.result.ok, back.result.version], [true, 3]);
    assert.strictEqual((await call('rules_get', {})).result.rules.rules.length, 0);
    const pub = await call('bus_publish', { type: 'notification.message', data: { title: 'x' } });
    assert.deepStrictEqual([pub.result.ok, pub.result.actions], [true, ['drop']]);
    assert.strictEqual((await call('bus_publish', { type: 'bad', data: {} })).isError, true);
  });

  it('allowWrites off hides and refuses the write tools', async () => {
    allowWrites = false;
    try {
      const list = await rpc('tools/list');
      assert.deepStrictEqual(list.json.result.tools.map((t) => t.name), ['bus_status', 'bus_recent_events', 'rules_get', 'rules_validate', 'rules_test', 'rules_history']);
      const res = await call('rules_set', { rules: { rules: [] }, expected_version: 3 });
      assert.strictEqual(res.isError, true);
      assert.match(res.result.message, /switched off/);
      assert.strictEqual((await call('rules_get', {})).result.version, 3);
    } finally {
      allowWrites = true;
    }
  });

  it('reports a missing appbus plugin as a tool error', async () => {
    let p2;
    const s = createMcpServer({ token: TOKEN, port: () => p2, getApi: () => null, allowWrites: () => true, version: '1' });
    await new Promise((r) => s.listen(0, '127.0.0.1', r));
    p2 = s.address().port;
    const res = await request(p2, { headers: auth, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'bus_status', arguments: {} } } });
    await new Promise((r) => s.close(r));
    assert.strictEqual(res.json.result.isError, true);
  });
});

describe('MCP plugin token file', () => {
  it('creates mcp-token with mode 0600 and reuses it', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-token-'));
    const plugin = require('../../app/plugins/mcp/main');
    const menu = [];
    const ctx = {
      storage: { dir },
      core: { config: () => ({ mcp: { port: 40000 + Math.floor(Math.random() * 20000) } }), api: () => null },
      log: { info() {}, warn() {} },
      ui: { menuItem: (i) => menu.push(i) },
    };
    await plugin.activate(ctx);
    const file = path.join(dir, 'mcp-token');
    const token = fs.readFileSync(file, 'utf8').trim();
    assert.match(token, /^[0-9a-f]{64}$/);
    assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
    assert.strictEqual(menu[0].label, 'Copy MCP token');
    await plugin.deactivate();
    await plugin.activate(ctx);
    assert.strictEqual(fs.readFileSync(file, 'utf8').trim(), token);
    await plugin.deactivate();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('MCP server with tool providers', () => {
  const { createRecorderTools } = require('../../app/plugins/recorder/mcpTools');
  const registry = require('../../app/plugins/mcp/registry');
  let server;
  let port;
  let root;
  let recorderOn = true;
  let recorderTools = true;
  let allowWrites = true;
  let off;
  const auth = { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' };
  const rpc = (method, params) => request(port, { headers: auth, body: { jsonrpc: '2.0', id: 1, method, params } });
  const names = async () => (await rpc('tools/list')).json.result.tools.map((t) => t.name);
  const call = async (name, args) => {
    const res = await rpc('tools/call', { name, arguments: args });
    return { isError: res.json.result.isError, result: JSON.parse(res.json.result.content[0].text), json: res.json };
  };

  before(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-prov-'));
    const dir = path.join(root, '2026-12-01 Standup');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ title: 'Standup', recordedAt: '2026-12-01T09:00:00Z', duration: 60000, transcript: [{ elapsed: '00:01', author: 'Bo', text: 'ship it' }] }));
    fs.writeFileSync(path.join(dir, 'transcript.md'), '**[00:01]** **Bo:** ship it\n');
    const manager = { isEnabled: () => recorderOn, isSummaryEnabled: () => false, getSummaryStatus: () => ({ phase: 'idle' }), listSummaryTemplates: () => [], vocabulary: () => ({ ok: true, entries: [], enabled: true }) };
    off = registry.register(createRecorderTools({ manager, saveDir: root }));
    server = createMcpServer({ token: TOKEN, port: () => port, getApi: () => null, allowWrites: () => allowWrites, version: '1', getProviders: () => (recorderTools ? registry.active() : []) });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    port = server.address().port;
  });
  after(async () => {
    off();
    await new Promise((r) => server.close(r));
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('lists the recorder tools only while the recorder is enabled and recorderTools is on', async () => {
    assert.ok((await names()).includes('recorder_search'));
    recorderOn = false;
    assert.ok(!(await names()).some((n) => n.startsWith('recorder_')));
    assert.strictEqual((await rpc('tools/call', { name: 'recorder_search', arguments: { query: 'ship' } })).json.error.code, -32602);
    recorderOn = true;
    recorderTools = false;
    try {
      assert.ok(!(await names()).some((n) => n.startsWith('recorder_')));
    } finally {
      recorderTools = true;
    }
  });

  it('serves a recorder tool over HTTP without the appbus api', async () => {
    const hit = await call('recorder_search', { query: 'ship' });
    assert.strictEqual(hit.isError, false);
    assert.strictEqual(hit.result.hits[0].folder, '2026-12-01 Standup');
    assert.strictEqual((await call('bus_status', {})).isError, true);
  });

  it('returns validation and traversal failures as tool errors', async () => {
    assert.strictEqual((await call('recorder_get_recording', { folder: '../x' })).isError, true);
    assert.strictEqual((await call('recorder_get_recording', {})).isError, true);
  });

  it('allowWrites off hides and refuses the recorder write tools', async () => {
    allowWrites = false;
    try {
      const list = await names();
      assert.ok(list.includes('recorder_get_summary') && !list.includes('recorder_summarize') && !list.includes('recorder_add_vocabulary'));
      const res = await call('recorder_add_vocabulary', { term: 'x' });
      assert.strictEqual(res.isError, true);
      assert.match(res.result.message, /switched off/);
    } finally {
      allowWrites = true;
    }
  });
});
