'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { SecretStore, SecretStoreError } = require('../../app/plugins/servicenow/secrets');
const { createAuth, authSettings, oauthSignIn } = require('../../app/plugins/servicenow/auth');
const { createClient, UnauthenticatedError } = require('../../app/plugins/servicenow/api');
const { guardedFetch } = require('../../app/plugins/servicenow/guard');
const { AuthService } = require('../../app/plugins/servicenow/authService');
const { buildSchema, fieldIndex } = require('../../app/plugins/teams2-settings/schema');
const { validateChanges, saveChanges } = require('../../app/plugins/teams2-settings/store');

const INSTANCE = 'https://example.service-now.com';
const PASSWORD = 'pw-SECRET-123';
const CLIENT_SECRET = 'cs-SECRET-456';

// A reversible stand-in for the keyring: the "ciphertext" never contains the plaintext.
const fakeSafe = (over = {}) => ({
	isEncryptionAvailable: () => true,
	getSelectedStorageBackend: () => 'gnome_libsecret',
	encryptString: (s) => Buffer.from(`enc:${Buffer.from(s).toString('hex')}`),
	decryptString: (b) => Buffer.from(b.toString().slice(4), 'hex').toString(),
	...over,
});

function jsonRes(status, body, headers = {}) {
	return { status, ok: status >= 200 && status < 300, headers: { get: (h) => ({ 'content-type': 'application/json', ...headers }[h.toLowerCase()] ?? null) }, json: async () => body };
}

describe('SecretStore', () => {
	let dir;
	beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-secrets-')); });
	afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

	it('stores encrypted, mode 600, and reads back', () => {
		const store = new SecretStore({ dir, safeStorage: fakeSafe() });
		store.set('password', PASSWORD);
		const file = path.join(dir, 'servicenow-password.enc');
		assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
		assert.ok(!fs.readFileSync(file, 'utf8').includes(PASSWORD), 'plaintext is not on disk');
		assert.strictEqual(store.get('password'), PASSWORD);
		assert.strictEqual(store.has('password'), true);
		store.delete('password');
		assert.strictEqual(store.has('password'), false);
	});

	it('refuses to store without a real keyring (basic_text or unavailable) and says what to do', () => {
		for (const safe of [fakeSafe({ getSelectedStorageBackend: () => 'basic_text' }), fakeSafe({ isEncryptionAvailable: () => false })]) {
			const store = new SecretStore({ dir, safeStorage: safe });
			assert.throws(() => store.set('password', PASSWORD), (e) => e instanceof SecretStoreError && /keyring/i.test(e.message) && /Nothing was stored/.test(e.message));
			assert.deepStrictEqual(fs.readdirSync(dir), []);
			assert.strictEqual(store.get('password'), null);
		}
	});

	it('only knows its three names', () => {
		const store = new SecretStore({ dir, safeStorage: fakeSafe() });
		assert.throws(() => store.set('../evil', 'x'), /unknown secret/);
	});
});

describe('basic and OAuth request auth', () => {
	let dir, secrets, clock;
	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-auth-'));
		secrets = new SecretStore({ dir, safeStorage: fakeSafe() });
		clock = { t: 1_000_000 };
	});
	afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
	const now = () => clock.t;

	it('basic builds the Authorization header per request, from the stored password', async () => {
		secrets.set('password', PASSWORD);
		const auth = createAuth({ instance: INSTANCE, settings: authSettings({ auth: { mode: 'basic', username: 'alice' } }), secrets, fetchFn: null });
		assert.deepStrictEqual(await auth.headers(), { Authorization: `Basic ${Buffer.from(`alice:${PASSWORD}`).toString('base64')}` });
		assert.strictEqual(auth.strict, true);
	});

	it('basic without saved credentials is "missing", and a 401 is "rejected (401)"', async () => {
		const auth = createAuth({ instance: INSTANCE, settings: authSettings({ auth: { mode: 'basic', username: 'alice' } }), secrets, fetchFn: null });
		await assert.rejects(auth.headers(), (e) => e instanceof UnauthenticatedError && e.reason === 'missing');
		secrets.set('password', PASSWORD);
		const client = createClient({ instance: INSTANCE, fetchFn: async () => jsonRes(401, {}), auth });
		await assert.rejects(client.checkSession(), (e) => e instanceof UnauthenticatedError && e.reason === 'rejected' && e.status === 401);
	});

	it('basic sends no cookies and does not follow redirects; a redirect is not "rejected"', async () => {
		secrets.set('password', PASSWORD);
		const auth = createAuth({ instance: INSTANCE, settings: authSettings({ auth: { mode: 'basic', username: 'alice' } }), secrets, fetchFn: null });
		let init;
		const client = createClient({ instance: INSTANCE, fetchFn: async (u, i) => { init = i; return jsonRes(302, {}); }, auth });
		await assert.rejects(client.checkSession(), (e) => e.reason === 'redirect');
		assert.strictEqual(init.credentials, 'omit');
		assert.strictEqual(init.redirect, 'manual');
	});

	function oauthFixture(tokenHandler) {
		const calls = [];
		const fetchFn = guardedFetch(INSTANCE, async (url, init) => {
			calls.push({ url, init });
			if (new URL(url).pathname === '/oauth_token.do') return tokenHandler(Object.fromEntries(new URLSearchParams(init.body)), calls.length);
			return jsonRes(200, { result: [] });
		});
		return { calls, fetchFn };
	}

	it('runs the PKCE flow: challenge matches the verifier, the code is exchanged, tokens are stored encrypted', async () => {
		let authUrl;
		const { calls, fetchFn } = oauthFixture(() => jsonRes(200, { access_token: 'AT-1', refresh_token: 'RT-1', expires_in: 1800 }));
		secrets.set('clientSecret', CLIENT_SECRET);
		const result = await oauthSignIn({
			instance: INSTANCE, secrets, fetchFn, now,
			settings: authSettings({ auth: { mode: 'oauth', oauth: { clientId: 'cid' } } }),
			openWindow: async ({ url, state }) => { authUrl = new URL(url); assert.strictEqual(authUrl.searchParams.get('state'), state); return { code: 'CODE' }; },
		});
		assert.strictEqual(result.ok, true);
		assert.strictEqual(authUrl.pathname, '/oauth_auth.do');
		assert.strictEqual(authUrl.searchParams.get('code_challenge_method'), 'S256');
		assert.strictEqual(authUrl.searchParams.get('scope'), 'useraccount');
		assert.strictEqual(authUrl.searchParams.get('redirect_uri'), 'http://127.0.0.1:47865/callback');
		const form = Object.fromEntries(new URLSearchParams(calls[0].init.body));
		assert.strictEqual(form.grant_type, 'authorization_code');
		assert.strictEqual(form.code, 'CODE');
		assert.strictEqual(form.client_secret, CLIENT_SECRET);
		assert.strictEqual(crypto.createHash('sha256').update(form.code_verifier).digest('base64url'), authUrl.searchParams.get('code_challenge'));
		assert.ok(!fs.readFileSync(path.join(dir, 'servicenow-oauthTokens.enc'), 'utf8').includes('AT-1'));
	});

	it('refreshes before expiry and again on a 401, and drops a dead grant', async () => {
		let n = 0;
		const { calls, fetchFn } = oauthFixture((form) => {
			if (form.refresh_token === 'DEAD') return jsonRes(400, { error: 'invalid_grant' });
			n++;
			return jsonRes(200, { access_token: `AT-${n + 1}`, refresh_token: `RT-${n + 1}`, expires_in: 1800 });
		});
		const settings = authSettings({ auth: { mode: 'oauth', oauth: { clientId: 'cid' } } });
		secrets.set('oauthTokens', JSON.stringify({ access: 'AT-1', refresh: 'RT-1', expiresAt: clock.t + 10 * 60 * 1000 }));
		const auth = createAuth({ instance: INSTANCE, settings, secrets, fetchFn, now });
		assert.deepStrictEqual(await auth.headers(), { Authorization: 'Bearer AT-1' });
		assert.strictEqual(calls.length, 0, 'no refresh while valid');
		clock.t += 9.5 * 60 * 1000; // inside the 60 s margin
		assert.deepStrictEqual(await auth.headers(), { Authorization: 'Bearer AT-2' });
		assert.strictEqual(calls.length, 1);
		// A 401 on a request triggers one refresh and one repeat.
		let seen = [];
		const api = createClient({ instance: INSTANCE, auth, fetchFn: async (u, i) => { seen.push(i.headers.Authorization); return seen.length === 1 ? jsonRes(401, {}) : jsonRes(200, { result: [] }); } });
		await api.checkSession();
		assert.deepStrictEqual(seen, ['Bearer AT-2', 'Bearer AT-3']);
		// A refresh the server refuses removes the tokens: sign in again.
		secrets.set('oauthTokens', JSON.stringify({ access: 'x', refresh: 'DEAD', expiresAt: 0 }));
		await assert.rejects(auth.headers(), (e) => e.reason === 'missing');
		assert.strictEqual(secrets.has('oauthTokens'), false);
	});

	it('concurrent requests share one refresh', async () => {
		const { calls, fetchFn } = oauthFixture(() => jsonRes(200, { access_token: 'AT-2', refresh_token: 'RT-2', expires_in: 1800 }));
		secrets.set('oauthTokens', JSON.stringify({ access: 'AT-1', refresh: 'RT-1', expiresAt: 0 }));
		const auth = createAuth({ instance: INSTANCE, settings: authSettings({ auth: { mode: 'oauth', oauth: { clientId: 'c' } } }), secrets, fetchFn, now });
		await Promise.all([auth.headers(), auth.headers(), auth.headers()]);
		assert.strictEqual(calls.length, 1);
	});
});

describe('requests only go to the instance, GET only, with one named POST', () => {
	it('guardedFetch refuses other hosts, http, other methods and other POST paths', async () => {
		const sent = [];
		const f = guardedFetch(INSTANCE, async (u, i) => { sent.push([u, i.method]); return {}; });
		await f(`${INSTANCE}/api/now/table/incident`, { method: 'GET' });
		await f(`${INSTANCE}/oauth_token.do`, { method: 'POST' });
		for (const [url, method] of [['https://other.example.com/api/now/table/x', 'GET'], ['https://example.service-now.com.evil.example.com/x', 'GET'], ['http://example.service-now.com/x', 'GET'], [`${INSTANCE}/api/now/table/incident`, 'POST'], [`${INSTANCE}/oauth_token.do`, 'PUT'], [`${INSTANCE}/api/now/table/x`, 'DELETE']]) {
			assert.throws(() => f(url, { method }), /outside|read-only/, `${method} ${url}`);
		}
		assert.strictEqual(sent.length, 2);
		assert.throws(() => guardedFetch('http://example.service-now.com', async () => {}), /https/);
	});

	it('over a whole basic and OAuth session every request is https to the instance host; the token endpoint is the only POST', async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-flow-'));
		try {
			const secrets = new SecretStore({ dir, safeStorage: fakeSafe() });
			const log = [];
			const net = async (url, init) => {
				log.push({ url, init });
				if (new URL(url).pathname === '/oauth_token.do') return jsonRes(200, { access_token: 'AT', refresh_token: 'RT', expires_in: 1 });
				return jsonRes(200, { result: [{ number: 'X1' }] }, { 'x-total-count': '1' });
			};
			const service = new AuthService({ secrets, netFetch: net, BrowserWindow: class {}, partition: 'p' });
			service.setSecret('password', PASSWORD);
			const basic = { instance: INSTANCE, auth: { mode: 'basic', username: 'alice' } };
			assert.strictEqual((await service.test(basic)).ok, true);
			// OAuth, with a token that expires at once so a refresh happens too.
			secrets.set('oauthTokens', JSON.stringify({ access: 'AT0', refresh: 'RT0', expiresAt: 0 }));
			const oauth = { instance: INSTANCE, auth: { mode: 'oauth', oauth: { clientId: 'cid' } } };
			assert.strictEqual((await service.test(oauth)).ok, true);
			assert.ok(log.length >= 3);
			for (const { url, init } of log) {
				const u = new URL(url);
				assert.strictEqual(u.protocol, 'https:');
				assert.strictEqual(u.host, 'example.service-now.com');
				const isToken = u.pathname === '/oauth_token.do';
				assert.strictEqual(init.method, isToken ? 'POST' : 'GET', url);
			}
			assert.strictEqual(log.filter((c) => c.init.method === 'POST').length, 1, 'the refresh is the only POST');
			assert.ok(log.filter((c) => c.init.headers?.Authorization).every((c) => c.url.startsWith(`${INSTANCE}/`)));
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe('secrets never reach config.json, the settings reply, or logs', () => {
	it('the schema has no secret field and the generic write path refuses secret keys', () => {
		const paths = [...fieldIndex().keys()].join(' ');
		assert.doesNotMatch(paths, /password|secret|token/i);
		const labels = buildSchema().flatMap((sec) => sec.groups.flatMap((g) => g.fields.map((f) => `${f.path} ${f.label} ${f.widget}`))).join('\n');
		assert.doesNotMatch(labels, /password|secret|token/i);
		const r = validateChanges({ 'servicenow.auth.password': PASSWORD, 'servicenow.auth.oauth.clientSecret': CLIENT_SECRET, 'servicenow.auth.oauth.tokens': 'x' });
		assert.strictEqual(Object.keys(r.errors).length, 3);
		assert.deepStrictEqual(r.clean, {});
	});

	it('saving the auth form leaves no secret in config.json', () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-cfg-'));
		try {
			const file = path.join(dir, 'config.json');
			const res = saveChanges(file, { 'servicenow.auth.mode': 'basic', 'servicenow.auth.username': 'alice', 'servicenow.auth.password': PASSWORD });
			assert.strictEqual(res.ok, false);
			assert.ok(saveChanges(file, { 'servicenow.auth.mode': 'basic', 'servicenow.auth.username': 'alice' }).ok);
			const text = fs.readFileSync(file, 'utf8');
			assert.ok(!text.includes(PASSWORD));
			assert.deepStrictEqual(JSON.parse(text).servicenow.auth, { mode: 'basic', username: 'alice' });
			assert.ok(saveChanges(file, { 'servicenow.auth.username': 'a:b' }).ok === false, 'a colon cannot be in a basic username');
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it('status and secret replies hold yes/no and messages, and nothing is logged', async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-reply-'));
		const spied = [];
		const originals = {};
		for (const k of ['log', 'info', 'warn', 'error', 'debug']) { originals[k] = console[k]; console[k] = (...a) => spied.push(a.join(' ')); }
		try {
			const secrets = new SecretStore({ dir, safeStorage: fakeSafe() });
			const service = new AuthService({ secrets, netFetch: async () => jsonRes(401, {}), BrowserWindow: class {}, partition: 'p' });
			const replies = [service.setSecret('password', PASSWORD), service.setSecret('clientSecret', CLIENT_SECRET), service.status({ auth: { mode: 'basic', username: 'alice' } }), service.clearSecret('clientSecret'), service.setSecret('oauthTokens', 'x')];
			replies.push(await service.test({ instance: INSTANCE, auth: { mode: 'basic', username: 'alice' } }));
			const blob = JSON.stringify(replies) + spied.join('\n');
			assert.ok(!blob.includes(PASSWORD) && !blob.includes(CLIENT_SECRET));
			assert.strictEqual(replies[2].passwordSaved, true);
			assert.match(replies[5].message, /rejected \(HTTP 401\)/i);
			assert.strictEqual(replies[4].ok, false, 'tokens are not writable from the settings window');
		} finally {
			Object.assign(console, originals);
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});
