'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { readZip, extractZip, writeZip, ZipError } = require('../../app/plugins/zip');
const { stagePlugin, commitStaged, removeFolder, verifyFolderChecksums, sha256 } = require('../../app/plugins/installer');
const { pack } = require('../../scripts/plugin-pack');
const { tmp, manifest, writePlugin } = require('./helpers/pluginFixtures');

const MAN = JSON.stringify(manifest());
const files = (extra = []) => [{ name: 'plugin.json', data: MAN }, { name: 'main.js', data: 'exports.activate=()=>{}' }, ...extra];

/** Hand-built zip with raw entry names/attributes, to test what writeZip would never emit. */
function rawZip(entries) {
	const parts = [];
	const central = [];
	let offset = 0;
	for (const e of entries) {
		const name = Buffer.from(e.name);
		const data = Buffer.from(e.data ?? '');
		const comp = zlib.deflateRawSync(data);
		const lh = Buffer.alloc(30);
		lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(8, 8); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(e.usize ?? data.length, 22); lh.writeUInt16LE(name.length, 26);
		parts.push(lh, name, comp);
		const ch = Buffer.alloc(46);
		ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(e.flags ?? 0, 8); ch.writeUInt16LE(8, 10);
		ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(e.usize ?? data.length, 24); ch.writeUInt16LE(name.length, 28);
		ch.writeUInt32LE(((e.mode ?? 0o100644) << 16) >>> 0, 38); ch.writeUInt32LE(offset, 42);
		central.push(ch, name);
		offset += 30 + name.length + comp.length;
	}
	const cd = Buffer.concat(central);
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
	return Buffer.concat([...parts, cd, end]);
}

describe('zip reader', () => {
	it('round-trips files through extract', () => {
		const out = tmp();
		const names = extractZip(writeZip(files([{ name: 'ui/panel.html', data: '<p>x</p>' }])), out);
		assert.deepStrictEqual(names.sort(), ['main.js', 'plugin.json', 'ui/panel.html']);
		assert.strictEqual(fs.readFileSync(path.join(out, 'ui', 'panel.html'), 'utf8'), '<p>x</p>');
	});

	it('refuses zip-slip and other unsafe names, writing nothing', () => {
		for (const name of ['../evil.js', 'a/../../evil.js', '/etc/cron.d/x', 'C:/x.js', 'a\\..\\b.js', 'a/./b', 'ok/../../x', 'x\0y']) {
			const out = tmp();
			assert.throws(() => extractZip(rawZip([{ name }]), out), ZipError, JSON.stringify(name));
			assert.deepStrictEqual(fs.readdirSync(out), [], `nothing written for ${JSON.stringify(name)}`);
		}
	});

	it('refuses symlink entries, encryption, duplicates and bombs', () => {
		assert.throws(() => readZip(rawZip([{ name: 'link', mode: 0o120777, data: '/etc/passwd' }])), /symlinks/);
		assert.throws(() => readZip(rawZip([{ name: 'a', flags: 1 }])), /encrypted/);
		assert.throws(() => readZip(rawZip([{ name: 'a' }, { name: 'A' }])), /duplicate/);
		assert.throws(() => readZip(rawZip([{ name: 'bomb', data: Buffer.alloc(5 * 1024 * 1024) }])), /ratio/);
		assert.throws(() => readZip(Buffer.from('not a zip at all, definitely')), /not a zip/);
		const lie = rawZip([{ name: 'lie', data: 'abc', usize: 2 }]);
		assert.throws(() => readZip(lie)[0].data(), ZipError);
	});

	it('caps the entry count', () => {
		const many = rawZip(Array.from({ length: 30 }, (_, i) => ({ name: `f${i}`, data: 'x' })));
		assert.throws(() => readZip(many, { totalBytes: 1e6, entries: 10, entryBytes: 1e6, ratio: 1000 }), /too many files/);
	});
});

describe('stagePlugin', () => {
	const deps = (over = {}) => ({ stageRoot: tmp(), fetchImpl: async () => { throw new Error('no network'); }, execFile: () => { throw new Error('no git'); }, builtinIds: new Set(['servicenow']), installed: () => null, ...over });

	it('stages a folder and reports the prompt data; symlinks are refused', async () => {
		const src = writePlugin(tmp(), 'demo', manifest({ permissions: ['storage'] }));
		const r = await stagePlugin(src, deps());
		assert.ok(r.ok, r.message);
		assert.strictEqual(r.manifest.id, 'demo');
		assert.strictEqual(r.checksum, 'absent');
		r.cleanup();
		fs.symlinkSync('/etc/hostname', path.join(src, 'leak.txt'));
		const bad = await stagePlugin(src, deps());
		assert.ok(!bad.ok && /symlink/.test(bad.message));
	});

	it('refuses invalid manifests and built-in ids without running anything', async () => {
		const marker = path.join(tmp(), 'ran');
		const evil = writePlugin(tmp(), 'evil', manifest({ id: 'Evil!' }), { 'main.js': `require('fs').writeFileSync(${JSON.stringify(marker)}, 'x')` });
		const r = await stagePlugin(evil, deps());
		assert.ok(!r.ok && /invalid plugin/.test(r.message));
		assert.strictEqual(fs.existsSync(marker), false);
		const shadow = writePlugin(tmp(), 'sn', manifest({ id: 'servicenow' }));
		assert.match((await stagePlugin(shadow, deps())).message, /built-in/);
	});

	it('installs from a zip, in a single top-level folder too, and verifies a sidecar checksum', async () => {
		const src = writePlugin(tmp(), 'demo', manifest());
		const out = path.join(tmp(), 'demo.zip');
		const r = pack(src, out);
		assert.strictEqual(r.id, 'demo');
		const staged = await stagePlugin(out, deps());
		assert.ok(staged.ok, staged.message);
		assert.strictEqual(staged.checksum, 'verified');
		staged.cleanup();
		// the sidecar no longer matches
		fs.appendFileSync(out, 'tamper');
		const bad = await stagePlugin(out, deps());
		assert.ok(!bad.ok);
		// one top-level folder
		const nested = path.join(tmp(), 'nested.zip');
		fs.writeFileSync(nested, writeZip(files().map((f) => ({ ...f, name: `demo-1.0.0/${f.name}` }))));
		assert.ok((await stagePlugin(nested, deps())).ok);
	});

	it('a checksum file inside the plugin must list every file and match', () => {
		const dir = writePlugin(tmp(), 'demo', manifest());
		const sums = (m) => Object.entries(m).map(([f, h]) => `${h}  ${f}`).join('\n');
		const good = { 'main.js': sha256(fs.readFileSync(path.join(dir, 'main.js'))), 'plugin.json': sha256(fs.readFileSync(path.join(dir, 'plugin.json'))) };
		fs.writeFileSync(path.join(dir, 'plugin.sha256'), sums(good));
		assert.strictEqual(verifyFolderChecksums(dir), 'verified');
		fs.writeFileSync(path.join(dir, 'plugin.sha256'), sums({ ...good, 'main.js': '0'.repeat(64) }));
		assert.throws(() => verifyFolderChecksums(dir), /mismatch/);
		fs.writeFileSync(path.join(dir, 'plugin.sha256'), sums({ 'plugin.json': good['plugin.json'] }));
		assert.throws(() => verifyFolderChecksums(dir), /does not list main.js/);
		fs.rmSync(path.join(dir, 'plugin.sha256'));
		assert.strictEqual(verifyFolderChecksums(dir), 'absent');
	});

	it('downloads an https .zip through the injected fetch and checks its .sha256', async () => {
		const zip = writeZip(files());
		const seen = [];
		const fetchImpl = async (url) => {
			seen.push(url);
			if (url.endsWith('.sha256')) return { ok: true, status: 200, headers: new Headers(), arrayBuffer: async () => Buffer.from(`${sha256(zip)}  p.zip\n`) };
			return { ok: true, status: 200, headers: new Headers(), arrayBuffer: async () => zip };
		};
		const r = await stagePlugin('https://example.com/dl/p.zip', deps({ fetchImpl }));
		assert.ok(r.ok, r.message);
		assert.strictEqual(r.checksum, 'verified');
		assert.deepStrictEqual(seen, ['https://example.com/dl/p.zip', 'https://example.com/dl/p.zip.sha256']);
		const notFound = async (url) => (url.endsWith('.sha256') ? { ok: false, status: 404, headers: new Headers(), arrayBuffer: async () => Buffer.alloc(0) } : { ok: true, status: 200, headers: new Headers(), arrayBuffer: async () => zip });
		assert.strictEqual((await stagePlugin('https://example.com/p.zip', deps({ fetchImpl: notFound }))).checksum, 'absent');
		const huge = async () => ({ ok: true, status: 200, headers: new Headers({ 'content-length': String(80 * 1024 * 1024) }), arrayBuffer: async () => Buffer.alloc(1) });
		assert.match((await stagePlugin('https://example.com/p.zip', deps({ fetchImpl: huge }))).message, /larger than 50 MB/);
	});

	it('clones with an argument array (no shell), hooks and other protocols off, and drops .git', async () => {
		let call;
		const execFile = (file, args, opts, cb) => {
			call = { file, args, opts };
			const dest = args.at(-1);
			writePlugin(path.dirname(dest), path.basename(dest), manifest());
			fs.mkdirSync(path.join(dest, '.git'));
			fs.writeFileSync(path.join(dest, '.git', 'config'), 'x');
			cb(null);
		};
		const r = await stagePlugin('https://example.com/me/plugin.git?x=$(touch pwned);rm -rf', deps({ execFile }));
		assert.ok(r.ok, r.message);
		assert.strictEqual(call.file, 'git');
		assert.ok(Array.isArray(call.args));
		assert.ok(call.args.includes('--depth') && call.args.includes('core.hooksPath=/dev/null') && call.args.includes('--'));
		assert.ok(call.args.some((a) => a.startsWith('https://example.com/me/plugin.git?x=')), 'the URL is passed as one argument');
		assert.strictEqual(call.opts.shell, undefined);
		assert.strictEqual(fs.existsSync(path.join(r.dir, '.git')), false);
		for (const bad of ['git http://example.com/x', 'git ssh://example.com/x', 'git file:///etc', 'git -oProxyCommand=x', 'http://example.com/p.zip', 'ext::sh -c id']) {
			assert.ok(!(await stagePlugin(bad, deps({ execFile }))).ok, bad);
		}
		assert.ok(!(await stagePlugin('https://user:pw@example.com/p.zip', deps())).ok);
	});

	it('installs, updates in place keeping the old copy until the move works, and removes', async () => {
		const plugins = tmp();
		const v1 = writePlugin(tmp(), 'demo', manifest({ version: '1.0.0' }));
		const s1 = await stagePlugin(v1, deps({ stageRoot: path.join(plugins, '.staging') }));
		commitStaged(s1, plugins);
		assert.ok(fs.existsSync(path.join(plugins, 'demo', 'plugin.json')));
		const v2 = writePlugin(tmp(), 'demo', manifest({ version: '1.1.0' }));
		const s2 = await stagePlugin(v2, deps({ stageRoot: path.join(plugins, '.staging'), installed: () => ({ version: '1.0.0' }) }));
		assert.strictEqual(s2.update, true);
		commitStaged(s2, plugins);
		assert.strictEqual(JSON.parse(fs.readFileSync(path.join(plugins, 'demo', 'plugin.json'))).version, '1.1.0');
		removeFolder(plugins, 'demo');
		assert.strictEqual(fs.existsSync(path.join(plugins, 'demo')), false);
		assert.throws(() => removeFolder(plugins, '../x'), /bad plugin id/);
	});
});

describe('plugin-pack', () => {
	it('refuses an invalid plugin and writes a zip plus checksum for a valid one', () => {
		const bad = writePlugin(tmp(), 'bad', manifest({ apiVersion: 9 }));
		assert.throws(() => pack(bad, path.join(tmp(), 'x.zip')), /invalid plugin/);
		const good = writePlugin(tmp(), 'good', manifest(), { 'node_modules/x/index.js': 'skip me', 'ui.html': '<p>' });
		const out = path.join(tmp(), 'good.zip');
		pack(good, out);
		assert.deepStrictEqual(readZip(fs.readFileSync(out)).map((e) => e.name).sort(), ['main.js', 'plugin.json', 'plugin.sha256', 'ui.html']);
		assert.match(fs.readFileSync(`${out}.sha256`, 'utf8'), /^[0-9a-f]{64} {2}good\.zip\n$/);
	});
});
