'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert');
const { parseChatCommand, chatDeepLink, createChatCommandHandler, MAX_TEXT } = require('../../app/plugins/appbus/chatCommand');

const ev = (data, extra = {}) => ({ type: 'command.teams.chat', origin: 'outlook-ii', data, ...extra });
const good = { to: 'a.b@example.com', text: 'hi', send: false };

describe('parseChatCommand', () => {
  it('accepts a valid command and appends the url', () => {
    assert.deepStrictEqual(parseChatCommand({ ...good, url: 'https://x.test/a' }, true), { to: good.to, text: 'hi\nhttps://x.test/a', send: false });
  });
  it('rejects wrong origin, option off, bad email, empty/long text, non-https url', () => {
    assert.ok(parseChatCommand(good, false).reason);
    assert.ok(parseChatCommand({ ...good, to: 'a@b' }, true).reason);
    assert.ok(parseChatCommand({ ...good, to: 'a@b.com&users=x@y.com' }, true).reason);
    assert.ok(parseChatCommand({ ...good, text: '  ' }, true).reason);
    assert.ok(parseChatCommand({ ...good, text: 'x'.repeat(MAX_TEXT + 1) }, true).reason);
    assert.ok(parseChatCommand({ ...good, url: 'http://x.test' }, true).reason);
    assert.ok(parseChatCommand({ ...good, send: 'yes' }, true).reason);
  });
  it('encodes the deep link', () => {
    assert.strictEqual(chatDeepLink('a@b.com', 'x y&z'), 'https://teams.microsoft.com/l/chat/0/0?users=a%40b.com&message=x%20y%26z');
  });
});

describe('createChatCommandHandler', () => {
  const make = (over = {}) => {
    const calls = { open: [], js: [], warn: [] };
    let t = 0;
    const wc = { isDestroyed: () => false, executeJavaScript: async (s) => (calls.js.push(s), true) };
    const h = createChatCommandHandler({
      allowed: () => true, getTeams: () => wc, open: async (u) => (calls.open.push(u), true),
      log: { warn: (m, d) => calls.warn.push(d?.reason) }, now: () => t, delay: async () => {}, ...over,
    });
    const handle = h.fromEvent;
    return { h, handle, calls, tick: (ms) => { t += ms; } };
  };
  it('opens the chat and clicks Send only when send is true', async () => {
    const { handle, calls } = make();
    assert.deepStrictEqual(await handle(ev(good)), { ok: true, sent: false, note: 'message is in the compose box, not sent' });
    assert.strictEqual(calls.js.length, 0);
    assert.strictEqual((await handle(ev({ ...good, text: 'two', send: true }))).sent, true);
    assert.strictEqual(calls.open.length, 2);
    assert.strictEqual(calls.js.length, 1);
  });
  it('drops duplicates within 10 minutes and allows them after', async () => {
    const { handle, calls, tick } = make();
    assert.ok((await handle(ev(good))).ok);
    assert.strictEqual((await handle(ev(good))).ok, false);
    assert.strictEqual(calls.warn.length, 1);
    tick(11 * 60 * 1000);
    assert.ok((await handle(ev(good))).ok);
  });
  it('rate limits to 10 per hour', async () => {
    const { handle, calls } = make();
    for (let i = 0; i < 10; i++) assert.ok((await handle(ev({ ...good, text: `m${i}` }))).ok);
    assert.strictEqual((await handle(ev({ ...good, text: 'm10' }))).ok, false);
    assert.strictEqual(calls.warn.length, 1);
  });
  it('refuses a wrong origin', async () => {
    const { handle, calls } = make();
    assert.strictEqual((await handle(ev(good, { origin: 'teams-ii' }))).ok, false);
    assert.strictEqual(calls.open.length, 0);
  });
  it('MCP and AppBus entry points share limits; a missing Send button is reported', async () => {
    const { h, calls } = make({ getTeams: () => ({ isDestroyed: () => false, executeJavaScript: async () => false }) });
    const r = await h.send({ ...good, send: true });
    assert.deepStrictEqual([r.ok, r.sent], [true, false]);
    assert.match(r.note, /compose box/);
    assert.strictEqual((await h.fromEvent(ev({ ...good, send: true }))).ok, false); // duplicate across entry points
    for (let i = 0; i < 9; i++) assert.ok((await h.send({ ...good, text: `m${i}` })).ok);
    assert.strictEqual((await h.fromEvent(ev({ ...good, text: 'late' }))).ok, false); // 10 used
    assert.strictEqual(calls.open.length, 10);
  });
  it('does nothing when the option is off', async () => {
    const { handle, calls } = make({ allowed: () => false });
    assert.strictEqual((await handle(ev(good))).ok, false);
    assert.strictEqual(calls.open.length, 0);
  });
});

describe('MCP tool teams_message_user', () => {
  const { callTool, visible } = require('../../app/plugins/mcp/tools');
  const mk = (allowed) => {
    const opened = [];
    const h = createChatCommandHandler({ allowed: () => allowed, getTeams: () => null, open: async (u) => (opened.push(u), true), log: { warn() {} }, delay: async () => {} });
    return { api: { messageUser: h.send }, opened };
  };
  const call = (api, writes, args) => callTool(api, writes, 'teams_message_user', args);
  it('is a write tool, hidden when writes are off', () => {
    assert.ok(visible(true).some((t) => t.name === 'teams_message_user'));
    assert.ok(!visible(false).some((t) => t.name === 'teams_message_user'));
  });
  it('is refused when mcp.allowWrites is off', () => {
    assert.strictEqual(call(mk(true).api, false, { to: 'a@b.com', text: 'x' }).ok, false);
  });
  it('is refused when allowChatCommands is off or the email is invalid', async () => {
    const off = mk(false);
    assert.match((await call(off.api, true, { to: 'a@b.com', text: 'x' }).result).message, /allowChatCommands/);
    assert.strictEqual(off.opened.length, 0);
    const on = mk(true);
    assert.match((await call(on.api, true, { to: 'nope', text: 'x' }).result).message, /recipient/);
  });
  it('opens the chat on success', async () => {
    const on = mk(true);
    const r = await call(on.api, true, { to: 'a@b.com', text: 'x' }).result;
    assert.strictEqual(r.ok, true);
    assert.strictEqual(on.opened.length, 1);
  });
});
