'use strict';

const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const net = require('node:net');
const { spawn } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');
const { AppBusNode } = require('../../app/plugins/appbus/node');
const { ulid } = require('../../app/plugins/appbus/protocol');

const until = async (fn, ms = 4000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 20));
  }
  return false;
};
const envelope = (o = {}) => ({ v: 1, id: ulid(), ts: Date.now(), origin: 'teams-ii', hops: ['teams-ii'], type: 'notification.message', data: { title: 't' }, corr: null, ...o });

describe('AppBus node', () => {
  const nodes = [];
  let dir;
  const make = (app, extra = {}) => {
    const got = [];
    const node = new AppBusNode({ app, version: '1.0.0', dir, rescanMs: 100, log: { warn() {} }, onEvent: (e, from) => got.push({ e, from }), ...extra });
    nodes.push(node);
    return { node, got };
  };
  const setup = () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appbus-'));
  };
  afterEach(async () => {
    for (const n of nodes.splice(0)) await n.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('creates the directory 0700 and the socket 0600', async () => {
    setup();
    fs.rmSync(dir, { recursive: true });
    const { node } = make('teams-ii');
    await node.start();
    assert.strictEqual(fs.statSync(dir).mode & 0o777, 0o700);
    assert.strictEqual(fs.statSync(path.join(dir, 'teams-ii.sock')).mode & 0o777, 0o600);
  });

  it('two nodes find each other and exchange an event, honouring subscriptions', async () => {
    setup();
    const a = make('outlook-ii', { types: ['notification.*'] });
    const b = make('teams-ii', { types: ['app.state'] });
    await a.node.start();
    await b.node.start();
    assert.ok(await until(() => a.node.peers().some((p) => p.connected) && b.node.peers().some((p) => p.connected)));
    assert.deepStrictEqual(b.node.peers()[0].types, ['notification.*']);
    // b publishes a notification: a subscribes to it; then an app.state, which a does not
    assert.deepStrictEqual(b.node.send(envelope()), ['outlook-ii']);
    assert.deepStrictEqual(b.node.send(envelope({ type: 'app.state' })), []);
    assert.ok(await until(() => a.got.length === 1));
    assert.strictEqual(a.got[0].from, 'teams-ii');
    assert.deepStrictEqual(a.got[0].e.hops, ['teams-ii']);
    // and back: a sends app.state, which b subscribes to
    assert.deepStrictEqual(a.node.send(envelope({ origin: 'outlook-ii', hops: ['outlook-ii'], type: 'app.state' })), ['teams-ii']);
    assert.ok(await until(() => b.got.length === 1));
  });

  it('refuses to take over the socket of a running instance with the same name, and leaves it working', async () => {
    setup();
    const { node: first } = make('teams-ii');
    await first.start();
    const { node: second } = make('teams-ii');
    await assert.rejects(second.start(), (e) => e.code === 'EADDRINUSE');
    await second.stop();
    const probe = net.connect(path.join(dir, 'teams-ii.sock'));
    await new Promise((resolve, reject) => { probe.once('connect', resolve); probe.once('error', reject); });
    probe.destroy();
  });

  it('two Teams II instances (same family) keep separate sockets and do not dial each other, but both reach Outlook II', async () => {
    setup();
    const a = make('teams-ii', { family: 'teams-ii' });
    const b = make('teams-ii-work', { family: 'teams-ii' });
    const o = make('outlook-ii');
    for (const n of [a, b, o]) await n.node.start();
    assert.ok(await until(() => o.node.peers().filter((p) => p.connected).length === 2));
    assert.deepStrictEqual(a.node.peers().map((p) => p.app), ['outlook-ii']);
    assert.deepStrictEqual(b.node.peers().map((p) => p.app), ['outlook-ii']);
  });
  it('drops a repeated id, an event that already carries this node in hops, and v greater than 1', async () => {
    setup();
    const a = make('outlook-ii');
    await a.node.start();
    const sock = net.connect(path.join(dir, 'outlook-ii.sock'));
    await new Promise((r) => sock.once('connect', r));
    const write = (o) => sock.write(`${typeof o === 'string' ? o : JSON.stringify(o)}\n`);
    write({ v: 1, id: ulid(), ts: 1, origin: 'zeta', hops: ['zeta'], type: 'peer.hello', data: { app: 'zeta', version: '1', types: ['*'] } });
    assert.ok(await until(() => a.node.peers().some((p) => p.app === 'zeta' && p.connected)));
    const ok = envelope({ origin: 'zeta', hops: ['zeta'] });
    write(ok);
    write(ok);
    write(envelope({ origin: 'zeta', hops: ['zeta', 'outlook-ii'] }));
    write(envelope({ origin: 'zeta', hops: ['zeta'], v: 2 }));
    write('{nope');
    write(envelope({ origin: 'zeta', hops: ['zeta'], type: 'brand.new', extra: true }));
    assert.ok(await until(() => a.got.length === 2));
    await new Promise((r) => setTimeout(r, 100));
    assert.strictEqual(a.got.length, 2);
    assert.deepStrictEqual(a.got.map((g) => g.e.type), ['notification.message', 'brand.new']);
    const d = a.node.counters.dropped;
    assert.deepStrictEqual([d.duplicate, d.loop, d.version, d.invalid], [1, 1, 1, 1]);
    sock.destroy();
  });

  it('closes a connection that sends a line over 256 KiB', async () => {
    setup();
    const a = make('outlook-ii');
    await a.node.start();
    const sock = net.connect(path.join(dir, 'outlook-ii.sock'));
    await new Promise((r) => sock.once('connect', r));
    const closed = new Promise((r) => sock.once('close', r));
    sock.on('error', () => {});
    sock.write('x'.repeat(300 * 1024));
    await closed;
    assert.strictEqual(a.node.counters.dropped.oversize, 1);
  });

  it('removes a stale socket file after a refused connect', async () => {
    setup();
    const stale = path.join(dir, 'zeta.sock');
    // A process killed with SIGKILL leaves its socket file behind.
    const child = spawn(process.execPath, ['-e', `require('net').createServer().listen(${JSON.stringify(stale)}, () => process.stdout.write('up'))`]);
    await new Promise((r) => child.stdout.once('data', r));
    child.kill('SIGKILL');
    await new Promise((r) => child.once('exit', r));
    assert.ok(fs.existsSync(stale));
    const a = make('teams-ii');
    await a.node.start();
    assert.ok(await until(() => !fs.existsSync(stale)));
  });
});
