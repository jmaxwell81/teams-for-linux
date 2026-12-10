'use strict';

const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { RulesStore, FILE } = require('../../app/plugins/appbus/rulesStore');
const { AppBus, mapTeamsNotification } = require('../../app/plugins/appbus/bus');

const defaults = { ingress: 'notify', egress: 'forward:*' };
const rule = (id) => ({ id, stage: 'ingress', when: { type: 'notification.mail' }, then: [{ drop: true }] });
const until = async (fn, ms = 3000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 20));
  }
  return false;
};

describe('AppBus rules store', () => {
  const dirs = [];
  const stores = [];
  const make = (onChange) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appbus-rules-'));
    dirs.push(dir);
    const store = new RulesStore({ dir, defaults, onChange });
    stores.push(store);
    return { dir, store };
  };
  afterEach(() => {
    for (const s of stores.splice(0)) s.stop();
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  it('creates version 1 with the configured defaults', () => {
    const { dir, store } = make();
    store.start();
    assert.strictEqual(store.get().version, 1);
    assert.deepStrictEqual(store.doc.defaults, defaults);
    assert.strictEqual(fs.statSync(path.join(dir, FILE)).mode & 0o777, 0o600);
  });

  it('set needs the current version and bumps it', () => {
    const { store } = make();
    store.start();
    const stale = store.set({ rules: [rule('a')] }, 7);
    assert.strictEqual(stale.ok, false);
    assert.strictEqual(stale.code, 'stale');
    assert.strictEqual(stale.current, 1);
    const ok = store.set({ rules: [rule('a')] }, 1);
    assert.strictEqual(ok.ok, true);
    assert.strictEqual(ok.version, 2);
    assert.strictEqual(store.doc.rules.length, 1);
    assert.strictEqual(store.set({ rules: [] }, 1).code, 'stale');
    assert.strictEqual(store.set({ version: 9, rules: [] }, 2).code, 'invalid');
  });

  it('refuses an invalid document with pointers and keeps the file', () => {
    const { store } = make();
    store.start();
    const res = store.set({ rules: [{ id: 'x', stage: 'nope', when: {}, then: [] }] }, 1);
    assert.strictEqual(res.code, 'invalid');
    assert.deepStrictEqual(res.errors.map((e) => e.pointer).sort(), ['/rules/0/stage', '/rules/0/then']);
    assert.strictEqual(store.get().version, 1);
  });

  it('keeps the previous rules and exposes the error when the file is edited into something invalid', () => {
    const { dir, store } = make();
    store.start();
    store.set({ rules: [rule('a')] }, 1);
    fs.writeFileSync(path.join(dir, FILE), '{ not json');
    assert.strictEqual(store.reload(), false);
    assert.strictEqual(store.doc.rules.length, 1);
    assert.match(store.get().error.errors[0].message, /not valid JSON/);
    fs.writeFileSync(path.join(dir, FILE), JSON.stringify({ version: 3, rules: [{ id: 'b', stage: 'x' }] }));
    assert.strictEqual(store.reload(), false);
    assert.ok(store.get().error.errors.some((e) => e.pointer === '/rules/0/stage'));
    assert.strictEqual(store.get().version, 2);
  });

  it('an edit that does not raise the version is refused', () => {
    const { dir, store } = make();
    store.start();
    fs.writeFileSync(path.join(dir, FILE), JSON.stringify({ version: 1, rules: [rule('a')] }));
    assert.strictEqual(store.reload(), false);
    assert.strictEqual(store.get().error.errors[0].pointer, '/version');
  });

  it('reloads a hand edit live through fs.watch', async () => {
    const changes = [];
    const { dir, store } = make((c) => changes.push(c.version));
    store.start();
    fs.writeFileSync(path.join(dir, FILE), JSON.stringify({ version: 5, rules: [rule('a')] }));
    assert.ok(await until(() => store.get().version === 5));
    assert.deepStrictEqual(changes.slice(-1), [5]);
    assert.strictEqual(store.get().error, null);
  });

  it('keeps 20 versions in the history and rolls back as a new version', () => {
    const { store } = make();
    store.start();
    for (let v = 1; v <= 24; v++) assert.strictEqual(store.set({ rules: [rule(`r${v}`)] }, v).ok, true);
    const history = store.history();
    assert.strictEqual(history.length, 20);
    assert.strictEqual(history[0].version, 25);
    assert.strictEqual(history[19].version, 6);
    const back = store.rollback(10, 25);
    assert.strictEqual(back.ok, true);
    assert.strictEqual(back.version, 26);
    assert.strictEqual(store.doc.rules[0].id, 'r9');
    assert.strictEqual(store.rollback(2, 26).code, 'unknown');
    assert.strictEqual(store.rollback(10, 3).code, 'stale');
  });
});

describe('AppBus orchestration', () => {
  const buses = [];
  afterEach(async () => {
    for (const b of buses.splice(0)) await b.stop();
  });
  const shared = fs.mkdtempSync(path.join(os.tmpdir(), 'appbus-shared-'));
  const make = async (app, extra = {}) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'appbus-bus-'));
    const shown = [];
    const bus = new AppBus({ app, version: '1.0.0', dataDir: path.join(root, 'data'), busDir: shared, rescanMs: 100, notify: (n) => shown.push(n), defaults, log: { warn() {} }, ...extra });
    buses.push(bus);
    return { bus, shown, root };
  };

  it('maps Teams notifications to notification kinds', () => {
    const classify = ({ title }) => (/starts in/.test(title) ? 'meetingReminder' : /mentioned/.test(title) ? 'mention' : null);
    assert.strictEqual(mapTeamsNotification({ title: 'Ann', body: 'hi', type: 'new-message' }, { classify }).type, 'notification.message');
    assert.strictEqual(mapTeamsNotification({ title: 'Standup starts in 5 minutes', body: '', type: 'new-message' }, { classify }).type, 'notification.calendar');
    assert.strictEqual(mapTeamsNotification({ title: 'x', body: '', type: 'meeting-started' }, { classify }).type, 'notification.calendar');
    assert.strictEqual(mapTeamsNotification({ title: 'Ann is calling', body: '', type: 'new-message' }, { classify }).type, 'notification.call');
    assert.strictEqual(mapTeamsNotification({ title: 'Ann mentioned you', body: '' }, { classify }).type, 'notification.message');
    assert.strictEqual(mapTeamsNotification({ title: 't', body: '', type: 'something-else' }, { classify }).type, 'notification.other');
    assert.strictEqual(mapTeamsNotification({ title: 't'.repeat(500), body: '' }).data.title.length, 300);
  });

  it('a notification published in one app is shown in the other by default, and rules can change that', async () => {
    const a = await make('outlook-ii');
    const t = await make('teams-ii');
    await a.bus.start();
    await t.bus.start();
    assert.ok(await until(() => t.bus.status().peers.some((p) => p.connected) && a.bus.status().peers.some((p) => p.connected)));
    const res = a.bus.publish({ type: 'notification.mail', data: { title: 'Hello', body: 'World' } });
    assert.deepStrictEqual([res.ok, res.sent], [true, ['teams-ii']]);
    assert.ok(await until(() => t.shown.length === 1));
    assert.deepStrictEqual(t.shown[0], { title: '[Outlook II] Hello', body: 'World' });
    assert.deepStrictEqual(a.shown, []);
    assert.strictEqual(t.bus.recentEvents({ type: 'notification.*' })[0].origin, 'outlook-ii');
    // a rule on the receiving side drops it
    const v = t.bus.rulesGet().version;
    assert.strictEqual(t.bus.rulesSet({ rules: [{ id: 'quiet', stage: 'ingress', when: { type: 'notification.mail' }, then: [{ drop: true }] }] }, v).ok, true);
    a.bus.publish({ type: 'notification.mail', data: { title: 'Second' } });
    assert.ok(await until(() => t.bus.recentEvents({ type: 'notification.mail' }).length === 2));
    assert.strictEqual(t.shown.length, 1);
  });

  it('egress rules decide what leaves, and publish validates input', async () => {
    const a = await make('outlook-ii');
    await a.bus.start();
    assert.strictEqual(a.bus.publish({ type: 'Bad', data: {} }).ok, false);
    assert.strictEqual(a.bus.publish({ type: 'notification.mail', data: {} }).ok, false);
    assert.strictEqual(a.bus.publish({ type: 'notification.weird', data: { title: 't' } }).ok, false);
    a.bus.rulesSet({ rules: [{ id: 'mute', stage: 'egress', when: { type: 'notification.*' }, then: [{ drop: true }] }] }, 1);
    assert.deepStrictEqual(a.bus.publish({ type: 'notification.mail', data: { title: 't' } }).actions, ['drop']);
  });

  it('bus_recent_events honours the ring size and never holds more', async () => {
    const a = await make('outlook-ii', { ringSize: 3 });
    await a.bus.start();
    for (let i = 0; i < 5; i++) a.bus.publish({ type: 'app.state', data: { n: i } });
    const events = a.bus.recentEvents({ limit: 10 });
    assert.deepStrictEqual(events.map((e) => e.data.n), [4, 3, 2]);
    assert.strictEqual(a.bus.status().rules.version, 1);
  });

  it('rulesTest runs the evaluator without changing anything', async () => {
    const a = await make('teams-ii');
    await a.bus.start();
    const rules = { version: 1, rules: [{ id: 'r', stage: 'ingress', when: { type: 'notification.mail' }, then: [{ tag: 'x' }] }], defaults: { ingress: 'drop' } };
    const res = a.bus.rulesTest({ event: { type: 'notification.mail', data: { title: 't' } }, rules });
    assert.deepStrictEqual([res.ok, res.actions, res.event.data.tags], [true, [{ drop: true }], ['x']]);
    assert.strictEqual(a.bus.rulesTest({ event: { type: 'a.b' }, rules: { version: 1, rules: 5 } }).ok, false);
    assert.strictEqual(a.bus.rulesGet().version, 1);
  });
});
