'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { createRegistry } = require('../../app/plugins/teams2-settings/ui/registry');
const { createWidgetHosts } = require('../../app/plugins/teams2-settings/widgets');
const { validateManifest } = require('../../app/plugins/manifest');
const { tmp, writePlugin, manifest } = require('./helpers/pluginFixtures');

describe('settings widget registry', () => {
	it('looks a field up by path first, then by widget name', () => {
		const r = createRegistry();
		r.begin([{ kind: 'widget', key: 'filters' }, { kind: 'path', key: 'a.b' }]);
		r.widget('filters', () => 'by-widget', { wide: true });
		r.field('a.b', () => 'by-path');
		r.end();
		assert.strictEqual(r.lookupField({ path: 'a.b', widget: 'filters' }).render(), 'by-path');
		const byWidget = r.lookupField({ path: 'x.y', widget: 'filters' });
		assert.strictEqual(byWidget.render(), 'by-widget');
		assert.strictEqual(byWidget.wide, true);
		assert.strictEqual(r.lookupField({ path: 'x.y', widget: 'text' }), null);
	});

	it('refuses registrations a plugin.json did not declare, and any outside a load', () => {
		const r = createRegistry();
		assert.throws(() => r.section('platform', {}), /not declared/);
		r.begin([{ kind: 'section', key: 'platform' }]);
		r.section('platform', { header: () => 'h' });
		assert.throws(() => r.extra('auth', () => null), /not declared/);
		assert.throws(() => r.widget('platform', () => null), /not declared/);
		r.end();
		assert.strictEqual(r.lookupSection('platform').header(), 'h');
		assert.strictEqual(r.lookupSection('other'), null);
		assert.strictEqual(r.lookupExtra('auth'), null);
	});

	it('runs onChange callbacks for their path only', () => {
		const r = createRegistry();
		const seen = [];
		r.begin([{ kind: 'path', key: 'a.mode' }]);
		r.onChange('a.mode', (field, value) => seen.push(value));
		r.end();
		r.changed({ path: 'a.mode' }, 'basic');
		r.changed({ path: 'a.other' }, 'ignored');
		assert.deepStrictEqual(seen, ['basic']);
	});
});

describe('settingsWidgets in plugin.json', () => {
	const dir = writePlugin(tmp(), 'demo', manifest(), { 'settings/w.js': '', 'settings/host.js': '' });
	const check = (over, builtin = true) => validateManifest(manifest(over), { dir, builtin });

	it('accepts a built-in plugin naming what each script draws', () => {
		const r = check({ settingsHost: 'settings/host.js', settingsWidgets: [{ widget: 'filters', script: 'settings/w.js' }, { section: 'demo', script: 'settings/w.js' }] });
		assert.ok(r.ok, JSON.stringify(r.errors));
		assert.deepStrictEqual(r.manifest.settingsWidgets, [{ kind: 'widget', key: 'filters', script: 'settings/w.js' }, { kind: 'section', key: 'demo', script: 'settings/w.js' }]);
		assert.strictEqual(r.manifest.settingsHost, 'settings/host.js');
	});

	it('rejects user plugins, entries without exactly one target, and missing files', () => {
		assert.strictEqual(check({ settingsWidgets: [] }, false).ok, false);
		assert.strictEqual(check({ settingsWidgets: [{ script: 'settings/w.js' }] }).ok, false);
		assert.strictEqual(check({ settingsWidgets: [{ widget: 'a', section: 'b', script: 'settings/w.js' }] }).ok, false);
		assert.strictEqual(check({ settingsWidgets: [{ widget: 'a', script: 'settings/missing.js' }] }).ok, false);
		assert.strictEqual(check({ settingsWidgets: [{ widget: 'a', script: '../w.js' }] }).ok, false);
	});
});

describe('settings widget hosts', () => {
	const entries = [{ id: 'demo', dir: path.join('/p', 'demo'), widgets: [{ kind: 'widget', key: 'a', script: 'settings/a.js' }, { kind: 'path', key: 'x.y', script: 'settings/a.js' }, { kind: 'section', key: 's', script: 'settings/b.js' }], host: 'settings/host.js' }];
	const host = { load: ({ values }) => ({ n: values.n }), handlers: { ping: async (env, payload) => ({ ok: true, payload, env: env.tag }) } };
	const hosts = createWidgetHosts(entries, () => host);

	it('groups declarations by script file', () => {
		const scripts = hosts.scripts();
		assert.strictEqual(scripts.length, 2);
		assert.ok(scripts[0].src.startsWith('file:///') && scripts[0].src.endsWith('/settings/a.js'));
		assert.deepStrictEqual(scripts[0].entries, [{ kind: 'widget', key: 'a' }, { kind: 'path', key: 'x.y' }]);
	});

	it('hands out start-up data and calls only exported handlers', async () => {
		assert.deepStrictEqual(hosts.data({ values: { n: 3 } }), { demo: { n: 3 } });
		assert.deepStrictEqual(await hosts.call('demo', 'ping', 7, { tag: 't' }), { ok: true, payload: 7, env: 't' });
		for (const [id, name] of [['demo', 'toString'], ['demo', 'nope'], ['other', 'ping'], ['demo', 5]]) assert.strictEqual((await hosts.call(id, name, null, {})).ok, false);
	});
});
