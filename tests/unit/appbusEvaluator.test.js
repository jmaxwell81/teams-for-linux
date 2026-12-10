'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert');
const vectors = require('../../app/plugins/appbus/appbus-vectors.json');
const { evaluate } = require('../../app/plugins/appbus/evaluator');
const { validateRules } = require('../../app/plugins/appbus/validator');
const { decodeLine, prepareSend, subscribes, SeenIds, ulid } = require('../../app/plugins/appbus/protocol');

describe('AppBus conformance vectors', () => {
  for (const c of vectors.cases) {
    it(`evaluate: ${c.name}`, () => {
      assert.deepStrictEqual(evaluate(c.rules, c.stage, c.event), c.expect);
    });
  }

  for (const c of vectors.invalid) {
    it(`invalid: ${c.name}`, () => {
      const result = validateRules(c.rules);
      assert.strictEqual(result.ok, false);
      assert.deepStrictEqual(result.errors.map((e) => e.pointer).sort(), [...c.pointers].sort());
    });
  }

  for (const c of vectors.valid) {
    it(`valid: ${c.name}`, () => {
      assert.deepStrictEqual(validateRules(c.rules), { ok: true, errors: [] });
    });
  }

  for (const c of vectors.transport) {
    it(`transport ${c.kind}: ${c.name}`, () => {
      if (c.kind === 'subscribe') return assert.strictEqual(subscribes(c.types, c.type), c.expect);
      if (c.kind === 'send') {
        const plan = prepareSend(c.event, { self: c.self, peers: c.peers, to: c.to });
        assert.deepStrictEqual(plan.to, c.expect.to);
        assert.deepStrictEqual(plan.event.hops, c.expect.hops);
        return;
      }
      const line = c.raw ?? JSON.stringify(c.padData ? { ...c.line, data: { ...c.line.data, pad: 'x'.repeat(c.padData) } } : c.line);
      const res = decodeLine(line, { self: c.self, seen: { has: (id) => c.seen.includes(id) } });
      assert.strictEqual(res.ok ? 'deliver' : 'drop', c.expect.result);
      if (!res.ok) assert.strictEqual(res.reason, c.expect.reason);
    });
  }
});

describe('AppBus evaluator', () => {
  it('never modifies its input', () => {
    const rules = { version: 1, rules: [{ id: 'r', stage: 'ingress', when: {}, then: [{ set: { a: 'x' } }, { tag: 't' }, { notify: {} }] }] };
    const event = { v: 1, id: 'i', origin: 'o', hops: ['o'], type: 'notification.mail', data: { title: 't', tags: ['a'] } };
    const before = JSON.stringify([rules, event]);
    evaluate(rules, 'ingress', event);
    assert.strictEqual(JSON.stringify([rules, event]), before);
  });

  it('tolerates garbage rules without throwing', () => {
    assert.doesNotThrow(() => evaluate({ rules: [null, 5, { stage: 'ingress', when: 3, then: 'x' }] }, 'ingress', { type: 'a.b', data: {} }));
    assert.doesNotThrow(() => evaluate(null, 'egress', { type: 'a.b', data: {} }));
  });
});

describe('AppBus protocol helpers', () => {
  it('ulid is 26 Crockford characters and sorts by time', () => {
    const a = ulid(1000);
    const b = ulid(2000);
    assert.match(a, /^[0-9A-HJKMNP-TV-Z]{26}$/);
    assert.ok(a < b);
  });

  it('SeenIds keeps the last 2000 ids and reports repeats', () => {
    const seen = new SeenIds();
    assert.strictEqual(seen.add('a'), true);
    assert.strictEqual(seen.add('a'), false);
    for (let i = 0; i < 2000; i++) seen.add(`x${i}`);
    assert.strictEqual(seen.has('a'), false);
    assert.strictEqual(seen.has('x1999'), true);
  });
});
