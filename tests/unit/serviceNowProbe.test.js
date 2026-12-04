'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert');
const { probeInstance } = require('../../app/plugins/servicenow/probe');
const { describeError, isNetworkFailure } = require('../../app/plugins/servicenow/errors');

const INSTANCE = 'https://example.service-now.com';
const answer = (res) => async () => res;
const fail = (error) => async () => { throw error; };

describe('Test connection (probeInstance)', () => {
	it('any HTTP answer, including redirects and opaque redirects, means reachable', async () => {
		const cases = [
			[{ status: 0, type: 'opaqueredirect' }, /redirects to sign-in/],
			[{ status: 0 }, /redirects to sign-in/],
			[{ status: 301 }, /redirects to sign-in \(HTTP 301\)/],
			[{ status: 302 }, /redirects to sign-in \(HTTP 302\)/],
			[{ status: 307 }, /redirects to sign-in \(HTTP 307\)/],
			[{ status: 401 }, /asks for a sign-in \(HTTP 401\)/],
			[{ status: 403 }, /asks for a sign-in \(HTTP 403\)/],
			[{ status: 200 }, /is reachable \(HTTP 200\)/],
			[{ status: 404 }, /reachable but answered HTTP 404/],
			[{ status: 503 }, /reachable but answered HTTP 503/],
		];
		for (const [res, text] of cases) {
			const r = await probeInstance(INSTANCE, answer(res));
			assert.strictEqual(r.ok, true, JSON.stringify(res));
			assert.match(r.message, text);
			assert.strictEqual(r.host, 'example.service-now.com');
		}
	});

	it('sends one unauthenticated GET and nothing else', async () => {
		const calls = [];
		await probeInstance('example.service-now.com', async (url, init) => { calls.push({ url, init }); return { status: 401 }; });
		assert.strictEqual(calls.length, 1);
		assert.strictEqual(calls[0].init.method, 'GET');
		assert.strictEqual(calls[0].init.credentials, 'omit');
		assert.deepStrictEqual(Object.keys(calls[0].init.headers), ['Accept']);
		assert.ok(calls[0].url.startsWith(`${INSTANCE}/api/now/table/sys_user`));
	});

	it('a DNS error fails and shows the real code and message', async () => {
		const r = await probeInstance(INSTANCE, fail(new TypeError('net::ERR_NAME_NOT_RESOLVED')));
		assert.strictEqual(r.ok, false);
		assert.match(r.message, /Could not find example\.service-now\.com/);
		assert.match(r.message, /ERR_NAME_NOT_RESOLVED/);
	});

	it('connection, TLS and timeout errors fail with their text', async () => {
		const timeout = Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
		for (const [error, text] of [
			[new TypeError('net::ERR_CONNECTION_REFUSED'), /ERR_CONNECTION_REFUSED/],
			[new TypeError('net::ERR_CERT_AUTHORITY_INVALID'), /ERR_CERT_AUTHORITY_INVALID/],
			[Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:443'), { code: 'ECONNREFUSED' }), /ECONNREFUSED/],
			[timeout, /aborted due to timeout/],
		]) {
			const r = await probeInstance(INSTANCE, fail(error));
			assert.strictEqual(r.ok, false);
			assert.match(r.message, /Could not reach example\.service-now\.com: /);
			assert.match(r.message, text);
		}
	});

	it('a manual redirect that makes fetch throw is retried following it, and counts as reachable', async () => {
		const redirects = [];
		const r = await probeInstance(INSTANCE, async (url, init) => {
			redirects.push(init.redirect);
			if (init.redirect === 'manual') throw new TypeError('net::ERR_FAILED');
			return { status: 200 };
		});
		assert.deepStrictEqual(redirects, ['manual', 'follow']);
		assert.strictEqual(r.ok, true);
	});

	it('a network error is not retried', async () => {
		let n = 0;
		await probeInstance(INSTANCE, async () => { n++; throw new TypeError('net::ERR_NAME_NOT_RESOLVED'); });
		assert.strictEqual(n, 1);
	});

	it('does not send anything for an unusable instance', async () => {
		let n = 0;
		const r = await probeInstance('http://example.service-now.com', async () => { n++; });
		assert.strictEqual(r.ok, false);
		assert.strictEqual(n, 0);
	});

	it('error text helpers keep the code and the message, and classify network errors', () => {
		assert.match(describeError(new TypeError('net::ERR_CONNECTION_RESET')), /ERR_CONNECTION_RESET/);
		assert.match(describeError(Object.assign(new Error('boom'), { code: 'E_X' })), /^E_X: boom/);
		assert.strictEqual(isNetworkFailure(new TypeError('net::ERR_FAILED')), false);
		assert.strictEqual(isNetworkFailure(new TypeError('net::ERR_SSL_PROTOCOL_ERROR')), true);
	});
});
