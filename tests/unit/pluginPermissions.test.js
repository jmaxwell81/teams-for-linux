'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { checkRequest, createHttp } = require('../../app/plugins/http');
const { createSecrets } = require('../../app/plugins/secrets');
const { createContext } = require('../../app/plugins/context');
const { PermissionError } = require('../../app/plugins/errors');
const { requiredTokens } = require('../../app/plugins/permissions');
const { tmp, manifest, fakeDeps } = require('./helpers/pluginFixtures');

const M = { network: ['api.example.com'], networkPost: [{ host: 'api.example.com', reason: 'upload report' }] };
const ALL = ['network', 'network:api.example.com', 'networkPost:api.example.com'];
const GET_ONLY = ['network', 'network:api.example.com'];

describe('ctx.http choke point', () => {
	it('allows https GET to a granted host only', () => {
		assert.strictEqual(checkRequest(M, GET_ONLY, 'https://api.example.com/x?y=1').hostname, 'api.example.com');
		const denied = [
			'http://api.example.com/x', 'https://other.example.com/x', 'https://api.example.com.evil.net/x',
			'https://user:pw@api.example.com/x', 'https://api.example.com:8443/x', 'ftp://api.example.com/x', 'not a url', 'https://sub.api.example.com/',
		];
		for (const url of denied) {
			assert.throws(() => checkRequest(M, GET_ONLY, url), PermissionError, url);
		}
		assert.throws(() => checkRequest(M, GET_ONLY, 'https://evil.net@api.example.com/x'), /credentials/);
	});

	it('needs the network grant itself, and each host token', () => {
		assert.throws(() => checkRequest(M, [], 'https://api.example.com/'), PermissionError);
		assert.throws(() => checkRequest(M, ['network'], 'https://api.example.com/'), PermissionError);
	});

	it('is GET-only unless the host is granted for POST', () => {
		assert.throws(() => checkRequest(M, GET_ONLY, 'https://api.example.com/', 'POST'), /POST is not granted/);
		assert.throws(() => checkRequest(M, ALL, 'https://api.example.com/', 'DELETE'), /not allowed/);
		assert.throws(() => checkRequest(M, ALL, 'https://api.example.com/', 'PUT'), PermissionError);
		assert.ok(checkRequest(M, ALL, 'https://api.example.com/', 'post'));
		// a manifest that lists the host but a grant that does not
		assert.throws(() => checkRequest(M, GET_ONLY, 'https://api.example.com/', 'POST'), PermissionError);
	});

	it('checks every redirect hop again and caps the body', async () => {
		const calls = [];
		const respond = (status, headers = {}, body = 'ok') => ({ status, ok: status < 400, headers: new Headers(headers), arrayBuffer: async () => Buffer.from(body) });
		const fetchImpl = async (url, init) => {
			calls.push([url, init.method]);
			return url.includes('/start') ? respond(302, { location: 'https://evil.example.net/steal' }) : respond(200);
		};
		const denied = [];
		const http = createHttp({ manifest: M, granted: () => GET_ONLY, fetchImpl, onDenied: (c) => denied.push(c) });
		await assert.rejects(http.get('https://api.example.com/start'), PermissionError);
		assert.deepStrictEqual(calls.map((c) => c[0]), ['https://api.example.com/start']);
		assert.deepStrictEqual(denied, ['http.get']);
		const ok = createHttp({ manifest: M, granted: () => GET_ONLY, fetchImpl: async () => respond(200, {}, '{"a":1}') });
		assert.deepStrictEqual((await ok.get('https://api.example.com/x')).json(), { a: 1 });
		const big = createHttp({ manifest: M, granted: () => GET_ONLY, fetchImpl: async () => ({ status: 200, ok: true, headers: new Headers(), arrayBuffer: async () => Buffer.alloc(6 * 1024 * 1024) }) });
		await assert.rejects(big.get('https://api.example.com/x'), /larger than 5 MB/);
	});

	it('reads the grants at call time, so a revoke applies at once', async () => {
		let grants = GET_ONLY;
		const http = createHttp({ manifest: M, granted: () => grants, fetchImpl: async () => ({ status: 200, ok: true, headers: new Headers(), arrayBuffer: async () => Buffer.from('') }) });
		await http.get('https://api.example.com/');
		grants = [];
		await assert.rejects(http.get('https://api.example.com/'), PermissionError);
	});
});

describe('ctx.secrets', () => {
	const safe = (backend = 'gnome_libsecret', available = true) => ({ isEncryptionAvailable: () => available, getSelectedStorageBackend: () => backend, encryptString: (s) => Buffer.from(`enc:${s}`), decryptString: (b) => b.toString().slice(4) });

	it('refuses basic_text and a missing keyring, storing nothing', () => {
		for (const s of [safe('basic_text'), safe('gnome_libsecret', false)]) {
			const dir = tmp();
			const secrets = createSecrets({ dir, id: 'demo', safeStorage: s });
			assert.throws(() => secrets.set('token', 'x'), /no system keyring/);
			assert.strictEqual(fs.existsSync(path.join(dir, 'plugin-secrets')), false);
			assert.strictEqual(secrets.get('token'), null);
		}
	});

	it('keeps each plugin in its own folder, so ids and names cannot collide', () => {
		const dir = tmp();
		const a = createSecrets({ dir, id: 'a', safeStorage: safe() });
		const ab = createSecrets({ dir, id: 'a-b', safeStorage: safe() });
		a.set('b-c', 'one');
		ab.set('c', 'two');
		assert.strictEqual(a.get('b-c'), 'one');
		assert.strictEqual(ab.get('c'), 'two');
		assert.strictEqual(ab.get('b-c'), null);
		assert.ok((fs.statSync(path.join(dir, 'plugin-secrets', 'a', 'b-c.enc')).mode & 0o077) === 0, 'mode 600');
		ab.deleteAll();
		assert.strictEqual(ab.get('c'), null);
		assert.strictEqual(a.get('b-c'), 'one');
	});

	it('rejects names that could escape the folder', () => {
		const secrets = createSecrets({ dir: tmp(), id: 'demo', safeStorage: safe() });
		for (const name of ['../x', 'a/b', '', 'a b', 'x'.repeat(41), 7]) assert.throws(() => secrets.has(name), /bad secret name/);
		assert.throws(() => secrets.set('ok', ''), /empty/);
	});
});

describe('ctx permission enforcement', () => {
	const rec = (perms, extra = {}, granted = []) => ({ id: 'demo', builtin: false, dir: tmp(), manifest: { ...manifest({ ...extra }), permissions: perms, network: [], networkPost: [], options: {}, configNamespace: null, ui: 'p.html', ...extra }, panels: [], menu: [], granted });

	const build = (perms, granted, extra = {}) => {
		const r = rec(perms, extra);
		const f = fakeDeps();
		const { ctx, dispose } = createContext(r, { ...f.deps, getConfig: () => ({}), granted: () => granted });
		return { ctx, dispose, f, r };
	};

	it('denied calls throw PermissionError and are logged', async () => {
		const { ctx, f } = build(['ui.panel', 'ui.tray', 'notifications', 'storage', 'secrets', 'teams.paste', 'teams.search', 'teams.focus'], []);
		const attempts = [
			() => ctx.ui.panel({}), () => ctx.ui.menuItem({ label: 'x', click() {} }), () => ctx.ui.notify({ title: 't' }), () => ctx.storage.dir,
			() => ctx.secrets.set('a', 'b'), () => ctx.teams.paste('x'), () => ctx.teams.search('x'), () => ctx.teams.focus(), () => ctx.ui.badge('1'),
		];
		for (const attempt of attempts) assert.throws(attempt, PermissionError);
		assert.strictEqual(f.logs.filter(([l, m]) => l === 'warn' && m.includes('[plugin:demo] denied')).length, attempts.length);
		await assert.rejects(ctx.http.get('https://api.example.com/'), PermissionError);
	});

	it('allows exactly what is granted', () => {
		const { ctx, f } = build(['storage', 'ui.panel'], ['storage', 'ui.panel']);
		assert.ok(ctx.storage.dir.endsWith(path.join('plugin-data', 'demo')));
		assert.ok(fs.existsSync(ctx.storage.dir));
		ctx.ui.panel({ title: 'T' });
		assert.strictEqual(f.panels.length, 1);
		assert.throws(() => ctx.ui.notify({}), PermissionError);
	});

	it('a revoke applies to a running plugin', () => {
		let granted = ['storage'];
		const r = rec(['storage']);
		const f = fakeDeps();
		const { ctx } = createContext(r, { ...f.deps, getConfig: () => ({}), granted: () => granted });
		assert.ok(ctx.storage.dir);
		granted = [];
		assert.throws(() => ctx.storage.dir, PermissionError);
	});

	it('built-in plugins hold what they declare, user plugins do not', () => {
		const r = { ...rec(['ui.tray', 'core']), builtin: true };
		const f = fakeDeps();
		const { ctx } = createContext(r, { ...f.deps, getConfig: () => ({}), granted: () => [] });
		ctx.ui.menuItem({ label: 'x', click() {} });
		assert.ok(ctx.core);
		assert.deepStrictEqual(requiredTokens(r.manifest), ['core', 'ui.tray']);
		const user = build(['ui.tray'], ['ui.tray']);
		assert.strictEqual(user.ctx.core, undefined);
	});

	it('handlers only answer the plugin\'s own panel', async () => {
		const { ctx, f, r } = build(['ui.panel'], ['ui.panel']);
		const panel = ctx.ui.panel({});
		ctx.handle('get-state', (p) => ({ echo: p }));
		const fn = f.handlers.get('plugin:demo:get-state');
		assert.deepStrictEqual(await fn({ sender: panel.wc }, 5), { echo: 5 });
		assert.strictEqual(await fn({ sender: { id: 'other page' } }, 5), null);
		assert.throws(() => ctx.handle('Bad Name', () => {}), /bad handler name/);
		assert.strictEqual(r.panels.length, 1);
	});

	it('dispose tears down everything the plugin registered', () => {
		const { ctx, f, dispose } = build(['ui.panel', 'ui.tray'], ['ui.panel', 'ui.tray']);
		const panel = ctx.ui.panel({});
		ctx.handle('x', () => {});
		ctx.ui.menuItem({ label: 'L', click() {} });
		ctx.config.subscribe(() => {});
		ctx.setInterval(() => {}, 1000);
		dispose();
		assert.strictEqual(panel.disposed, true);
		assert.strictEqual(f.handlers.size, 0);
	});
});
