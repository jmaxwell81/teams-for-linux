'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { validateManifest, readManifest } = require('../../app/plugins/manifest');
const { requiredTokens, missingTokens } = require('../../app/plugins/permissions');
const { tmp, manifest, writePlugin } = require('./helpers/pluginFixtures');

const check = (over, files, opts = {}) => {
	const dir = writePlugin(tmp(), 'demo', manifest(over), files);
	return validateManifest(manifest(over), { dir, ...opts });
};
const fails = (r, text) => assert.ok(!r.ok && r.errors.some((e) => e.includes(text)), `expected "${text}" in ${JSON.stringify(r.errors ?? 'ok')}`);

describe('manifest validation', () => {
	it('accepts a minimal manifest', () => {
		const r = check({});
		assert.ok(r.ok, JSON.stringify(r.errors));
		assert.deepStrictEqual(r.manifest.permissions, []);
	});

	it('rejects bad ids', () => {
		for (const id of ['', 'A', '../x', 'a b', 'x', '1abc', 'a'.repeat(40), 'a/b', 'a.b']) fails(check({ id }), 'id must');
	});

	it('rejects unsupported apiVersion and missing fields', () => {
		fails(check({ apiVersion: 2 }), 'apiVersion');
		fails(check({ version: '1.0' }), 'version');
		fails(check({ author: '' }), 'author');
		fails(check({ description: undefined }), 'description');
	});

	it('refuses entry paths that leave the folder', () => {
		for (const main of ['../evil.js', '/etc/passwd.js', 'a\\b.js', 'C:/x.js', './main.js', 'sub//main.js', 'missing.js', 'main.txt']) {
			assert.ok(!check({ main }).ok, main);
		}
	});

	it('refuses a symlinked entry that points outside', () => {
		const root = tmp();
		const dir = writePlugin(root, 'demo', manifest({ main: 'link.js' }));
		const outside = path.join(root, 'outside.js');
		fs.writeFileSync(outside, 'x');
		fs.symlinkSync(outside, path.join(dir, 'link.js'));
		fails(validateManifest(manifest({ main: 'link.js' }), { dir }), 'outside the plugin folder');
	});

	it('rejects unknown permissions and checks pairs', () => {
		fails(check({ permissions: ['root'] }), 'permissions must');
		fails(check({ permissions: ['ui.panel'] }), 'needs a ui page');
		fails(check({ permissions: ['renderer.inject'] }), 'needs a renderer');
		fails(check({ renderer: 'main.js' }), 'needs the renderer.inject');
	});

	it('network hosts must be exact, https-style names with the permission', () => {
		for (const host of ['*.example.com', 'https://example.com', 'example.com:8443', '10.0.0.1', 'localhost', 'EXAMPLE.com', 'a b.com']) {
			assert.ok(!check({ permissions: ['network'], network: [host] }).ok, host);
		}
		fails(check({ permissions: ['network'], network: [] }), 'at least one host');
		fails(check({ network: ['api.example.com'] }), 'need the network permission');
		assert.ok(check({ permissions: ['network'], network: ['api.example.com'] }).ok);
	});

	it('networkPost needs a reason and a host that is also in network', () => {
		const base = { permissions: ['network'], network: ['api.example.com'] };
		fails(check({ ...base, networkPost: [{ host: 'api.example.com', reason: 'short' }] }), 'networkPost');
		fails(check({ ...base, networkPost: [{ host: 'other.example.com', reason: 'to upload the report' }] }), 'also be listed');
		assert.ok(check({ ...base, networkPost: [{ host: 'api.example.com', reason: 'to upload the report' }] }).ok);
	});

	it('configNamespace is for built-ins only and replaces options', () => {
		fails(check({ configNamespace: 'servicenow' }), 'only allowed for built-in');
		assert.strictEqual(check({ configNamespace: 'servicenow' }, {}, { builtin: true }).manifest.configNamespace, 'servicenow');
		fails(check({ configNamespace: 'servicenow', options: {} }, {}, { builtin: true }), 'options.js');
	});

	it('validates options and reserves enabled, granted and shortcut', () => {
		const ok = { options: { size: { type: 'number', default: 3, describe: 'Size.' } } };
		assert.ok(check(ok).ok);
		fails(check({ options: { enabled: { type: 'boolean', default: true, describe: 'x' } } }), 'reserved');
		fails(check({ options: { granted: { type: 'boolean', default: true, describe: 'x' } } }), 'reserved');
		fails(check({ options: { size: { type: 'number', default: 'x', describe: 'Size.' } } }), 'default must be a number');
		fails(check({ options: { size: { type: 'object', default: {}, describe: 'Size.' } } }), 'type must be');
		fails(check({ options: { size: { type: 'number', default: 1, describe: 'Size.', ui: { widget: 'eval' } } } }), 'unknown widget');
		fails(check({ options: { '__proto__x!': { type: 'number', default: 1, describe: 'x' } } }), 'bad or reserved');
	});

	it('readManifest never throws on a missing or broken file', () => {
		const dir = tmp();
		fails(readManifest(dir), 'missing');
		fs.writeFileSync(path.join(dir, 'plugin.json'), '{nope');
		fails(readManifest(dir), 'not valid JSON');
		fs.writeFileSync(path.join(dir, 'plugin.json'), 'x'.repeat(70 * 1024));
		fails(readManifest(dir), 'larger than 64 KB');
	});
});

describe('grant tokens', () => {
	const m = { permissions: ['network', 'secrets'], network: ['a.example.com'], networkPost: [{ host: 'a.example.com', reason: 'upload' }] };
	it('expands hosts into tokens and reports what is missing', () => {
		assert.deepStrictEqual(requiredTokens(m), ['network', 'network:a.example.com', 'networkPost:a.example.com', 'secrets']);
		assert.deepStrictEqual(missingTokens(m, ['network', 'secrets']), ['network:a.example.com', 'networkPost:a.example.com']);
		assert.deepStrictEqual(missingTokens(m, requiredTokens(m)), []);
		assert.deepStrictEqual(missingTokens(m, 'junk'), requiredTokens(m));
	});
});
