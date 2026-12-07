'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { migrateImportFile, pendingSkipped } = require('../../app/plugins/servicenow/settings/migrate');
const { saveChanges, readConfigFile } = require('../../app/plugins/teams2-settings/store');
const { mergeFilters, resolveConfig } = require('../../app/plugins/servicenow/config');

const HOST = 'https://example.service-now.com';
const monitor = {
	settings: { domain: 'placeholder.service-now.com', refreshInterval: 2, additionalFields: ['caller_id'], colors: { red: '#ff0000' } },
	queues: [
		{ id: 'q1', name: 'Queue one', url: `${HOST}/incident_list.do?sysparm_query=active%3Dtrue`, jsonUri: `${HOST}/incident_list.do?JSONv2&sysparm_query=active%3Dtrue`, link_type: 'count' },
		{ id: 'q2', name: 'Queue two', url: `${HOST}/task_list.do?sysparm_query=a`, jsonUri: `${HOST}/task_list.do?JSONv2&sysparm_query=a`, link_type: 'count' },
		{ id: 'q3', name: 'A bookmark', url: `${HOST}/now/nav/ui/classic/params/target/some_page`, jsonUri: `${HOST}/now/nav/ui/classic/params/target/some_page`, link_type: 'bookmark' },
		{ id: 'q4', name: 'Odd one', url: `${HOST}/home`, jsonUri: `${HOST}/home`, link_type: 'count' },
	],
};
const quiet = { info() {}, warn() {} };

describe('Ticket Monitor queues move into servicenow.filters once', () => {
	let dir, cfgFile, monFile;
	const write = (o) => fs.writeFileSync(cfgFile, JSON.stringify(o));
	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-migrate-'));
		cfgFile = path.join(dir, 'config.json');
		monFile = path.join(dir, 'monitor.json');
		fs.writeFileSync(monFile, JSON.stringify(monitor));
	});
	afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

	it('fills an empty filters list from importFile, logs it, and keeps every queue key', () => {
		write({ servicenow: { enabled: true, instance: HOST, importFile: monFile } });
		const running = { enabled: true, instance: HOST, importFile: monFile };
		const lines = [];
		const r = migrateImportFile(cfgFile, running, { info: (m) => lines.push(m), warn() {} });
		assert.strictEqual(r.migrated, true);
		const sn = readConfigFile(cfgFile).servicenow;
		assert.deepStrictEqual(sn.filters.map((f) => [f.id, f.name, f.link_type]), [['q1', 'Queue one', 'count'], ['q2', 'Queue two', 'count'], ['q3', 'A bookmark', 'bookmark']]);
		assert.strictEqual(sn.filters[0].url, monitor.queues[0].url);
		assert.strictEqual(sn.filters[0].jsonUri, monitor.queues[0].jsonUri);
		assert.strictEqual(sn.importMigrated, true);
		assert.strictEqual(sn.pollSec, 120);
		assert.deepStrictEqual(sn.additionalFields, ['caller_id']);
		assert.strictEqual(sn.colors.red, '#ff0000');
		assert.strictEqual(running.filters.length, 3, 'the running config is updated too');
		assert.ok(lines.some((l) => /Moved 3 queues \(1 not importable\)/.test(l)));
	});

	it('never replaces an instance that is already set with the file domain', () => {
		write({ servicenow: { instance: HOST, importFile: monFile } });
		migrateImportFile(cfgFile, null, quiet);
		assert.strictEqual(readConfigFile(cfgFile).servicenow.instance, HOST);
		write({ servicenow: { importFile: monFile } });
		fs.rmSync(cfgFile);
		write({ servicenow: { instance: '', importFile: monFile } });
		migrateImportFile(cfgFile, null, quiet);
		assert.strictEqual(readConfigFile(cfgFile).servicenow.instance, 'https://placeholder.service-now.com', 'only an empty instance is filled');
	});

	it('does nothing when filters already exist, when there is no importFile, or after it ran', () => {
		write({ servicenow: { importFile: monFile, filters: [{ name: 'Mine', table: 'incident', query: '' }] } });
		assert.strictEqual(migrateImportFile(cfgFile, null, quiet).migrated, false);
		write({ servicenow: { instance: HOST } });
		assert.strictEqual(migrateImportFile(cfgFile, null, quiet).migrated, false);
	});

	it('a removal persists: emptying the list later does not bring the queues back', () => {
		write({ servicenow: { instance: HOST, importFile: monFile } });
		migrateImportFile(cfgFile, null, quiet);
		const filters = readConfigFile(cfgFile).servicenow.filters;
		assert.ok(saveChanges(cfgFile, { 'servicenow.filters': filters.filter((f) => f.id !== 'q2') }).ok);
		migrateImportFile(cfgFile, null, quiet);
		assert.deepStrictEqual(readConfigFile(cfgFile).servicenow.filters.map((f) => f.id), ['q1', 'q3']);
		assert.ok(saveChanges(cfgFile, { 'servicenow.filters': [] }).ok);
		assert.strictEqual(migrateImportFile(cfgFile, null, quiet).migrated, false);
		assert.deepStrictEqual(readConfigFile(cfgFile).servicenow.filters ?? [], []);
	});

	it('keeps trying (without marking it done) when the file cannot be read', () => {
		write({ servicenow: { importFile: path.join(dir, 'missing.json') } });
		assert.strictEqual(migrateImportFile(cfgFile, null, quiet).migrated, false);
		assert.strictEqual(readConfigFile(cfgFile).servicenow.importMigrated, undefined);
	});

	it('lists the queue that could not be imported, with its reason, until it is fixed by name', () => {
		const sn = { importFile: monFile, instance: HOST };
		const pending = pendingSkipped(sn, []);
		assert.deepStrictEqual(pending.map((q) => q.name), ['Odd one']);
		assert.match(pending[0].reason, /ServiceNow list/);
		assert.deepStrictEqual(pendingSkipped(sn, [{ name: 'odd ONE' }]), []);
	});

	it('the saved filters drive the poller: jsonUri gives the table and query, bookmarks are not polled', () => {
		write({ servicenow: { instance: HOST, importFile: monFile } });
		migrateImportFile(cfgFile, null, quiet);
		const cfg = resolveConfig(readConfigFile(cfgFile).servicenow);
		assert.deepStrictEqual(cfg.filters.map((f) => [f.name, f.table, f.query]), [['Queue one', 'incident', 'active=true'], ['Queue two', 'task', 'a']]);
	});
});

describe('Import merges by name', () => {
	const existing = [{ name: 'Queue one', table: 'incident', query: 'mine=1' }];
	const incoming = [{ name: 'queue ONE', id: 'q1', jsonUri: `${HOST}/incident_list.do?sysparm_query=x`, link_type: 'count' }, { name: 'New', id: 'q9', url: `${HOST}/task_list.do?sysparm_query=y`, link_type: 'count' }];

	it('adds new queues and leaves existing ones alone by default', () => {
		const r = mergeFilters(existing, incoming);
		assert.deepStrictEqual([r.added, r.replaced, r.kept], [1, 0, 1]);
		assert.deepStrictEqual(r.filters[0], existing[0]);
		assert.strictEqual(r.filters.length, 2);
		assert.deepStrictEqual(existing, [{ name: 'Queue one', table: 'incident', query: 'mine=1' }], 'input is not mutated');
	});

	it('overwrites the imported keys of a same-named queue only when asked', () => {
		const r = mergeFilters(existing, incoming, true);
		assert.deepStrictEqual([r.added, r.replaced, r.kept], [1, 1, 0]);
		assert.strictEqual(r.filters[0].id, 'q1');
		assert.strictEqual(r.filters[0].query, 'mine=1', 'keys the file does not carry stay');
	});
});
