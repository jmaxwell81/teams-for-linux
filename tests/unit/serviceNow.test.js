'use strict';

// Placeholder names only: example.service-now.com, INC0000001 and so on. No real instance, user or ticket data.

const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { normalizeInstance, parseListUrl, importMonitorConfig, resolveConfig } = require('../../app/plugins/servicenow/config');
const { createClient, UnauthenticatedError } = require('../../app/plugins/servicenow/api');
const fmt = require('../../app/plugins/servicenow/format');
const { Poller } = require('../../app/plugins/servicenow/poller');

const INSTANCE = 'https://example.service-now.com';

describe('instance and list URLs', () => {
	it('normalizes the instance to an https origin', () => {
		assert.strictEqual(normalizeInstance('example.service-now.com'), INSTANCE);
		assert.strictEqual(normalizeInstance('https://example.service-now.com/some/path'), INSTANCE);
		assert.strictEqual(normalizeInstance('http://example.service-now.com'), null);
		assert.strictEqual(normalizeInstance(''), null);
		assert.strictEqual(normalizeInstance(undefined), null);
	});

	it('reads table and encoded query from classic, JSONv2 and next-experience list URLs', () => {
		const q = 'active=true^priority=1';
		const enc = encodeURIComponent(q);
		assert.deepStrictEqual(parseListUrl(`${INSTANCE}/incident_list.do?sysparm_query=${enc}&sysparm_view=`), { table: 'incident', query: q });
		assert.deepStrictEqual(parseListUrl(`${INSTANCE}/rm_story_list.do?JSONv2&sysparm_query=${enc}`), { table: 'rm_story', query: q });
		const wrapped = encodeURIComponent(`rm_story_list.do?sysparm_query=${enc}`);
		assert.deepStrictEqual(parseListUrl(`${INSTANCE}/now/nav/ui/classic/params/target/${wrapped}`), { table: 'rm_story', query: q });
		assert.strictEqual(parseListUrl(`${INSTANCE}/home`), null);
		assert.strictEqual(parseListUrl('nope'), null);
	});
});

describe('importMonitorConfig (the ticket monitor file format)', () => {
	const monitor = {
		settings: {
			domain: 'example.service-now.com',
			additionalFields: ['caller_id'],
			tableSpecificFields: { incident: ['caller.name'], rm_story: ['sprint'] },
			refreshInterval: 5,
			colors: { red: '#f00' },
		},
		queues: [
			{ id: 'a1', name: 'My incidents', url: `${INSTANCE}/incident_list.do?sysparm_query=${encodeURIComponent('active=true')}`, jsonUri: `${INSTANCE}/incident_list.do?JSONv2&sysparm_query=${encodeURIComponent('active=true')}`, link_type: 'queue' },
			{ id: 'b2', name: 'Stories', url: `${INSTANCE}/rm_story_list.do?sysparm_query=state=2`, link_type: 'queue' },
			{ id: 'c3', name: 'A bookmark', url: `${INSTANCE}/incident_list.do?sysparm_query=x`, link_type: 'bookmark' },
			{ id: 'd4', name: 'Broken', url: `${INSTANCE}/home` },
		],
	};

	it('turns queues into filters with merged fields, skips bookmarks and unusable queues', () => {
		const r = importMonitorConfig(monitor);
		assert.strictEqual(r.instance, INSTANCE);
		assert.strictEqual(r.pollSec, 300, 'refreshInterval is minutes');
		assert.strictEqual(r.skipped, 1);
		assert.deepStrictEqual(r.skippedQueues.map((q) => q.name), ['Broken']);
		assert.match(r.skippedQueues[0].reason, /ServiceNow list/);
		// id, name, url, jsonUri and link_type are kept as they are; the bookmark stays a (non-polled) filter.
		assert.deepStrictEqual(r.filters.map((f) => [f.id, f.name, f.link_type]), [['a1', 'My incidents', 'count'], ['b2', 'Stories', 'count'], ['c3', 'A bookmark', 'bookmark']]);
		assert.strictEqual(r.filters[0].jsonUri, monitor.queues[0].jsonUri);
		assert.strictEqual(r.filters[1].jsonUri, undefined);
		// What actually runs is derived from jsonUri (or url) with the field lists merged in.
		const cfg = resolveConfig({ instance: INSTANCE, additionalFields: ['caller_id'], tableFields: { incident: ['caller.name'], rm_story: ['sprint'] } }, r);
		assert.deepStrictEqual(cfg.filters.map((f) => [f.name, f.table, f.query]), [['My incidents', 'incident', 'active=true'], ['Stories', 'rm_story', 'state=2']]);
		assert.ok(cfg.filters[0].fields.includes('caller.name') && cfg.filters[0].fields.includes('caller_id') && cfg.filters[0].fields.includes('number'));
		assert.ok(cfg.filters[1].fields.includes('sprint') && !cfg.filters[1].fields.includes('caller.name'));
	});

	it('gives a real reason for every queue it cannot use', () => {
		const q = (extra) => ({ id: 'x', name: 'Q', link_type: 'count', ...extra });
		const reasons = (queues, known) => importMonitorConfig({ queues }, { instance: known }).skippedQueues.map((s) => s.reason);
		assert.match(reasons([q({})])[0], /neither a url nor a jsonUri/);
		assert.match(reasons([q({ url: 'http://example.service-now.com/incident_list.do' })])[0], /https/);
		assert.match(reasons([q({ url: 'https://other.example.com/incident_list.do?sysparm_query=a' })], INSTANCE)[0], /another host/);
		assert.match(reasons([q({ url: `${INSTANCE}/home` })])[0], /ServiceNow list/);
		assert.deepStrictEqual(reasons([q({ url: `${INSTANCE}/incident_list.do?sysparm_query=a` })], INSTANCE), []);
		assert.match(reasons(Array.from({ length: 41 }, (_, i) => q({ name: `n${i}`, url: `${INSTANCE}/incident_list.do?sysparm_query=a` })))[0], /limit/);
	});

	it('survives garbage', () => {
		assert.deepStrictEqual(importMonitorConfig(null), { instance: null, filters: [], pollSec: null, skipped: 0, skippedQueues: [] });
		assert.deepStrictEqual(importMonitorConfig({ queues: 5 }).filters, []);
	});

	it('resolveConfig merges the import under explicit filters of the same name, with thresholds and clamps', () => {
		const imported = importMonitorConfig(monitor);
		const cfg = resolveConfig({ filters: [{ name: 'My incidents', table: 'incident', query: 'priority=1', thresholds: { warn: 1 } }, { name: 'bad', table: 'no spaces!' }], pollSec: 5, maxTickets: 500 }, imported);
		assert.strictEqual(cfg.instance, INSTANCE);
		assert.strictEqual(cfg.pollSec, 30, 'minimum 30s');
		assert.strictEqual(cfg.maxTickets, 100);
		assert.deepStrictEqual(cfg.filters.map((f) => f.name), ['My incidents', 'Stories']);
		assert.strictEqual(cfg.filters[0].query, 'priority=1');
		assert.deepStrictEqual(cfg.filters[0].thresholds, { warn: 1, critical: 10 });
	});

	it('drops invalid field names (no query-string injection through a field list)', () => {
		const cfg = resolveConfig({ instance: INSTANCE, filters: [{ name: 'x', table: 'incident', fields: ['number', 'a&b=c', 'caller.name'] }] });
		assert.deepStrictEqual(cfg.filters[0].fields, ['number', 'caller.name']);
	});
});

function recordingFetch(handler = () => ({ ok: true, status: 200, json: { result: [] } })) {
	const calls = [];
	const fetchFn = async (url, init) => {
		calls.push({ url, init });
		const r = handler(url, init);
		return {
			ok: r.ok ?? true, status: r.status ?? 200, redirected: false,
			headers: { get: (h) => ({ 'content-type': r.type ?? 'application/json', 'x-total-count': r.total }[h.toLowerCase()] ?? null) },
			json: async () => r.json,
		};
	};
	return { fetchFn, calls };
}

describe('read-only guard: nothing but GET is ever sent', () => {
	it('every request the client makes is a GET, for every operation', async () => {
		const { fetchFn, calls } = recordingFetch((url) => ({ json: { result: [{ number: 'INC0000001' }] }, total: url.includes('sys_user') ? undefined : '7' }));
		const client = createClient({ instance: INSTANCE, fetchFn });
		await client.checkSession();
		await client.fetchFilter({ table: 'incident', query: 'active=true', fields: ['number'] }, 10);
		await client.fetchFilter({ table: 'rm_story', query: '', fields: [] }, 5);
		assert.ok(calls.length >= 3);
		assert.ok(calls.every((c) => c.init.method === 'GET'));
		assert.ok(calls.every((c) => c.init.body === undefined));
	});

	it('refuses any other method before sending anything', async () => {
		const { fetchFn, calls } = recordingFetch();
		const client = createClient({ instance: INSTANCE, fetchFn });
		for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'get', 'HEAD']) {
			await assert.rejects(client.request(`${INSTANCE}/api/now/table/incident`, method), /read-only/);
		}
		assert.strictEqual(calls.length, 0);
	});

	it('refuses a URL outside the configured instance', async () => {
		const { fetchFn, calls } = recordingFetch();
		const client = createClient({ instance: INSTANCE, fetchFn });
		await assert.rejects(client.request('https://evil.example.com/api/now/table/incident'), /outside/);
		await assert.rejects(client.request(`${INSTANCE}.evil.example.com/x`), /outside/);
		assert.strictEqual(calls.length, 0);
	});

	it('the whole servicenow module has no write-capable HTTP call, except the one named token POST', () => {
		const dir = path.join(__dirname, '..', '..', 'app', 'plugins', 'servicenow');
		const files = fs.readdirSync(dir).filter((f) => f.endsWith('.js')).map((f) => path.join(dir, f));
		for (const f of files) {
			const src = fs.readFileSync(f, 'utf8');
			const writes = src.match(/method:\s*["'](?!GET)[A-Z]+["']/g) ?? [];
			// guard.js holds TOKEN_POST_ALLOWANCE, the single place a non-GET method is spelled out.
			assert.strictEqual(writes.length, path.basename(f) === 'guard.js' ? 1 : 0, f);
			assert.doesNotMatch(src, /\b(axios|got|https?\.request)\b/, f);
		}
		assert.match(fs.readFileSync(path.join(dir, 'guard.js'), 'utf8'), /TOKEN_POST_ALLOWANCE = \{ method: "POST", path: "\/oauth_token\.do" \}/);
	});

	it('no module logs a password, token, secret or cookie; secrets and headers have one home each', () => {
		const dir = path.join(__dirname, '..', '..', 'app', 'plugins', 'servicenow');
		for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.js'))) {
			const src = fs.readFileSync(path.join(dir, f), 'utf8');
			assert.doesNotMatch(src, /console\.[a-z]+\([^)]*(password|token|cookie|secret|authorization)/i, f);
			assert.doesNotMatch(src, /keytar|setPassword/i, f);
			if (!['secrets.js', 'authFactory.js'].includes(f)) assert.doesNotMatch(src, /safeStorage/, f);
			if (!['auth.js', 'oauth.js', 'configFragment.js'].includes(f)) assert.doesNotMatch(src, /authorization/i, f);
		}
	});
});

describe('api client', () => {
	it('builds a Table API query with display values, fields and a limit', () => {
		const client = createClient({ instance: INSTANCE, fetchFn: async () => {} });
		const url = new URL(client.buildUrl({ table: 'incident', query: 'active=true^priority=1', fields: ['number', 'caller.name'], limit: 25 }));
		assert.strictEqual(url.origin + url.pathname, `${INSTANCE}/api/now/table/incident`);
		assert.strictEqual(url.searchParams.get('sysparm_query'), 'active=true^priority=1');
		assert.strictEqual(url.searchParams.get('sysparm_fields'), 'number,caller.name,sys_id');
		assert.strictEqual(url.searchParams.get('sysparm_limit'), '25');
		assert.strictEqual(url.searchParams.get('sysparm_display_value'), 'all');
	});

	it('takes the count from X-Total-Count, not from the page size', async () => {
		const { fetchFn } = recordingFetch(() => ({ json: { result: [{ number: 'a' }, { number: 'b' }] }, total: '137' }));
		const r = await createClient({ instance: INSTANCE, fetchFn }).fetchFilter({ table: 'incident', query: '', fields: [] }, 2);
		assert.deepStrictEqual([r.count, r.records.length], [137, 2]);
		const { fetchFn: noHeader } = recordingFetch(() => ({ json: { result: [{}, {}, {}] } }));
		assert.strictEqual((await createClient({ instance: INSTANCE, fetchFn: noHeader }).fetchFilter({ table: 't', query: '', fields: [] }, 10)).count, 3);
	});

	it('treats 401 and an HTML login page as "not signed in"', async () => {
		for (const r of [{ status: 401, ok: false }, { type: 'text/html; charset=utf-8', json: null }]) {
			const { fetchFn } = recordingFetch(() => r);
			await assert.rejects(createClient({ instance: INSTANCE, fetchFn }).checkSession(), UnauthenticatedError);
		}
		const { fetchFn } = recordingFetch(() => ({ ok: false, status: 503 }));
		await assert.rejects(createClient({ instance: INSTANCE, fetchFn }).checkSession(), /HTTP 503/);
	});

	it('treats a 403 on a table as an access error, not "not signed in"', async () => {
		const { fetchFn } = recordingFetch(() => ({ status: 403, ok: false }));
		const client = createClient({ instance: INSTANCE, fetchFn });
		assert.equal(await client.checkSession(), true); // no read on sys_user is tolerated
		await assert.rejects(client.fetchFilter({ table: 'incident', query: '' }, 5), /HTTP 403/);
	});

	it('treats an unfollowed redirect (302, status 0, opaqueredirect) as "not signed in", not as an outage', async () => {
		for (const r of [{ status: 302, ok: false }, { status: 307, ok: false }, { status: 0, ok: false }, { status: 200, ok: false, rtype: 'opaqueredirect' }]) {
			const { fetchFn } = recordingFetch(() => r);
			const wrapped = async (...a) => ({ ...(await fetchFn(...a)), type: r.rtype });
			await assert.rejects(createClient({ instance: INSTANCE, fetchFn: wrapped }).checkSession(), UnauthenticatedError);
		}
	});
});

describe('formatting', () => {
	const t = { number: 'INC0000001', description: 'Printer [3rd floor] is down', state: 'In Progress', assignee: 'A. Person', priority: '2 - High', openedMs: Date.now() - 3 * 3600 * 1000, url: `${INSTANCE}/incident.do?sys_id=abc` };

	it('copies a ticket as "NUMBER - description (state, priority) <url>"', () => {
		assert.strictEqual(fmt.ticketText(t), `INC0000001 - Printer [3rd floor] is down (In Progress, 2 - High) <${INSTANCE}/incident.do?sys_id=abc>`);
		assert.strictEqual(fmt.ticketText({ ...t, state: '', priority: '', url: '' }), 'INC0000001 - Printer [3rd floor] is down');
	});

	it('writes a Markdown link with brackets escaped, and an HTML link', () => {
		assert.strictEqual(fmt.ticketMarkdown(t), `[INC0000001 - Printer \\[3rd floor\\] is down](${INSTANCE}/incident.do?sys_id=abc) (In Progress, 2 - High)`);
		assert.match(fmt.ticketHtml({ ...t, description: 'a <b> & "c"' }), /^<a href="[^"]+">INC0000001 - a &lt;b&gt; &amp; &quot;c&quot;<\/a> \(In Progress, 2 - High\)$/);
	});

	it('builds a Markdown table and a TSV, escaping pipes and tabs', () => {
		const { markdown, tsv } = fmt.ticketsTable([{ ...t, description: 'a | b\tc' }]);
		assert.match(markdown, /^\| Number \| Description \| State \| Assignee \| Priority \| Age \|\n\|---\|/);
		assert.match(markdown, /a \\\| b\tc/);
		assert.match(tsv.split('\n')[1], /^INC0000001\ta \| b c\tIn Progress/);
		assert.match(tsv.split('\n')[1], /\t3h$/);
	});

	it('maps a display_value=all record into a ticket with a UTC age and a sys_id link', () => {
		const ticket = fmt.toTicket(
			{ sys_id: { value: 'abc', display_value: 'abc' }, number: { value: 'INC0000002', display_value: 'INC0000002' }, short_description: 'Hi', state: { value: '2', display_value: 'In Progress' }, opened_at: { value: '2026-12-01 10:00:00', display_value: '12/01/2026 10:00 AM' }, 'caller.name': { display_value: 'A. Person' } },
			{ table: 'incident', fields: ['number', 'caller.name'] }, INSTANCE,
		);
		assert.deepStrictEqual([ticket.number, ticket.state, ticket.url, ticket.openedMs, ticket.extra], ['INC0000002', 'In Progress', `${INSTANCE}/incident.do?sys_id=abc`, Date.UTC(2026, 11, 1, 10), { 'caller.name': 'A. Person' }]);
	});

	it('colours counts by threshold, reports change, draws a sparkline, searches', () => {
		assert.deepStrictEqual(['0', '5', '12'].map((c) => fmt.levelFor(Number(c), { warn: 5, critical: 10 })), ['ok', 'warn', 'critical']);
		assert.deepStrictEqual(fmt.changeSince([3, 5]), { delta: 2, direction: 'up' });
		assert.deepStrictEqual(fmt.changeSince([5, 3]), { delta: -2, direction: 'down' });
		assert.deepStrictEqual(fmt.changeSince([4]), { delta: 0, direction: 'flat' });
		assert.strictEqual(fmt.sparklinePoints([1, 2, 3]).split(' ').length, 3);
		assert.strictEqual(fmt.sparklinePoints([]), '');
		assert.doesNotMatch(fmt.sparklinePoints([5, 5, 5]), /NaN/);
		const list = [t, { ...t, number: 'INC0000009', description: 'Laptop battery' }];
		assert.deepStrictEqual(fmt.searchTickets(list, 'printer down').map((x) => x.number), ['INC0000001']);
		assert.deepStrictEqual(fmt.searchTickets(list, 'inc0000009').map((x) => x.number), ['INC0000009']);
		assert.deepStrictEqual(fmt.searchTickets(list, ''), []);
	});

	it('formats ages', () => {
		const now = 1_000_000_000_000;
		assert.deepStrictEqual([30 * 1000, 5 * 60000, 3 * 3600000, 2 * 86400000].map((d) => fmt.formatAge(now - d, now)), ['1m', '5m', '3h', '2d']);
		assert.strictEqual(fmt.formatAge(null, now), '');
	});
});

describe('Poller', () => {
	const filters = [
		{ id: 'f0', name: 'Mine', table: 'incident', query: '', fields: ['number'], thresholds: { warn: 5, critical: 10 } },
		{ id: 'f1', name: 'Broken query', table: 'incident', query: 'bad', fields: ['number'], thresholds: { warn: 5, critical: 10 } },
	];
	const fakeTimers = () => {
		const scheduled = [];
		return { scheduled, setTimeout: (fn, ms) => { scheduled.push(ms); return { unref() {} }; }, clearTimeout() {} };
	};
	function make({ client, idle = false } = {}) {
		const timers = fakeTimers();
		let updates = 0;
		const c = client ?? { checkSession: async () => true, fetchFilter: async (f) => ({ count: f.id === 'f0' ? 4 : 0, records: [] }) };
		const p = new Poller({ client: c, filters, instance: INSTANCE, pollSec: 60, maxTickets: 10, isIdle: () => idle, onUpdate: () => updates++, timers });
		return { p, timers, updates: () => updates };
	}

	it('records count, level, change and history across polls, and reschedules', async () => {
		let n = 4;
		const { p, timers } = make({ client: { checkSession: async () => true, fetchFilter: async () => ({ count: n, records: [] }) } });
		await p.refresh();
		n = 11;
		await p.refresh();
		const f = p.state.filters[0];
		assert.deepStrictEqual([p.state.status, f.count, f.level, f.change.delta, f.history], ['ok', 11, 'critical', 7, [4, 11]]);
		assert.deepStrictEqual(timers.scheduled, [60000, 60000]);
	});

	it('one failing filter does not blank the others', async () => {
		const { p } = make({ client: { checkSession: async () => true, fetchFilter: async (f) => { if (f.id === 'f1') throw new Error('HTTP 400'); return { count: 2, records: [] }; } } });
		await p.refresh();
		assert.strictEqual(p.state.status, 'ok');
		assert.strictEqual(p.state.filters[0].count, 2);
		assert.strictEqual(p.state.filters[1].error, 'HTTP 400');
	});

	it('shows a sign-in state, not an error, when the session is gone', async () => {
		const { p } = make({ client: { checkSession: async () => { throw new UnauthenticatedError(); }, fetchFilter: async () => ({ count: 0, records: [] }) } });
		await p.refresh();
		assert.strictEqual(p.state.status, 'signin');
		assert.match(p.state.error, /Sign in/);
	});

	it('reports an unreachable instance clearly and backs off', async () => {
		const { p, timers } = make({ client: { checkSession: async () => { throw new Error('ECONNREFUSED'); }, fetchFilter: async () => ({}) } });
		await p.refresh();
		await p.refresh();
		assert.strictEqual(p.state.status, 'unreachable');
		assert.match(p.state.error, /not reachable/);
		assert.ok(timers.scheduled[1] > timers.scheduled[0], 'waits longer after each failure');
		assert.ok(timers.scheduled.every((ms) => ms <= 15 * 60 * 1000));
	});

	it('recovers and returns to the normal interval after the instance comes back', async () => {
		let up = false;
		const { p, timers } = make({ client: { checkSession: async () => { if (!up) throw new Error('down'); return true; }, fetchFilter: async () => ({ count: 1, records: [] }) } });
		await p.refresh();
		up = true;
		await p.refresh();
		assert.strictEqual(p.state.status, 'ok');
		assert.strictEqual(timers.scheduled.at(-1), 60000);
	});

	it('pauses while the system is idle (no requests), unless forced', async () => {
		let calls = 0;
		const { p } = make({ idle: true, client: { checkSession: async () => { calls++; return true; }, fetchFilter: async () => ({ count: 1, records: [] }) } });
		await p.refresh();
		assert.deepStrictEqual([p.state.status, calls], ['paused', 0]);
		await p.refresh({ force: true });
		assert.deepStrictEqual([p.state.status, calls], ['ok', 1]);
	});
});

describe('panel page and wiring (source-level)', () => {
	const root = path.join(__dirname, '..', '..', 'app', 'plugins', 'servicenow');
	const html = fs.readFileSync(path.join(root, 'panel', 'panel.html'), 'utf8');
	const js = fs.readFileSync(path.join(root, 'panel', 'panel.js'), 'utf8');
	const main = fs.readFileSync(path.join(root, 'controller.js'), 'utf8');
	const bridge = fs.readFileSync(path.join(root, '..', 'teamsBridge.js'), 'utf8');

	it('the panel page is CSP-locked with no inline script and builds DOM without HTML parsing', () => {
		const csp = html.match(/Content-Security-Policy" content="([^"]+)"/)[1];
		assert.match(csp, /default-src 'none'/);
		assert.doesNotMatch(csp, /unsafe|connect-src|https?:/);
		assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)/i);
		assert.doesNotMatch(js, /innerHTML|insertAdjacentHTML|document\.write/);
	});

	it('copy and insert are built in main from its own data; the page only names a ticket', () => {
		assert.match(main, /#payload\(req, ticketOf, filterOf\)/);
		assert.doesNotMatch(js, /navigator\.clipboard|clipboard\./);
		assert.match(js, /api\.copy\("ticket", filterId, t\.number\)/);
	});

	it('insert pastes into the Teams page and never presses Enter; search only pastes too', () => {
		assert.match(main, /this\.#teams\.paste\(/);
		assert.match(main, /this\.#teams\.search\(/);
		assert.match(bridge, /teams\.paste\(\)/);
		assert.doesNotMatch(main + bridge, /keyCode: "(Enter|Return)"/);
	});

	it('sign-in is a normal window on its own session partition, not a stored credential', () => {
		assert.match(main, /partition: PARTITION/);
		assert.match(main, /login\.do/);
	});
});

describe('group by', () => {
	const { cleanGroupBy, groupQuery, groupListUrl, parseStats } = require('../../app/plugins/servicenow/groups');
	const { moveItem } = require('../../app/plugins/teams2-settings/ui/order');
	const { validateChanges } = require('../../app/plugins/teams2-settings/store');
	const stats = {
		result: [
			{ stats: { count: '3' }, groupby_fields: [{ field: 'business_service', value: 'abc123', display_value: 'Payroll' }] },
			{ stats: { count: '12' }, groupby_fields: [{ field: 'business_service', value: 'def456', display_value: 'Email' }] },
			{ stats: { count: '5' }, groupby_fields: [{ field: 'business_service', value: '', display_value: '' }] },
			{ stats: { count: 'x' }, groupby_fields: [] },
		],
	};

	it('cleans group-by fields to at most two distinct valid names', () => {
		assert.deepStrictEqual(cleanGroupBy(['business_service', ' category ', 'business_service', 'a b', 5, 'x']), ['business_service', 'category']);
		assert.deepStrictEqual(cleanGroupBy('category, caller_id.name'), ['category', 'caller_id.name']);
		assert.deepStrictEqual(cleanGroupBy(undefined), []);
		assert.deepStrictEqual(resolveConfig({ instance: INSTANCE, filters: [{ name: 'A', table: 'incident', query: '', groupBy: ['category', 'x y'] }, { name: 'B', table: 'incident', query: '' }] }).filters.map((f) => f.groupBy), [['category'], []]);
	});

	it('narrows the queue query to one group and encodes the list URL', () => {
		const v = [{ field: 'business_service', value: 'abc123' }, { field: 'category', value: 'a^b' }];
		assert.strictEqual(groupQuery('active=true^priority=1', v), 'active=true^priority=1^business_service=abc123^category=a^^b');
		assert.strictEqual(groupQuery('', [{ field: 'category', value: '' }]), 'categoryISEMPTY');
		assert.strictEqual(groupQuery('a=1^EQ', [{ field: 'f', value: 'x' }]), 'a=1^f=x');
		assert.strictEqual(groupQuery('a=1^NQb=2', [{ field: 'f', value: 'x' }]), 'a=1^f=x^NQb=2^f=x');
		assert.strictEqual(groupListUrl(INSTANCE, 'incident', 'active=true', [{ field: 'category', value: 'net work' }]), `${INSTANCE}/incident_list.do?sysparm_query=${encodeURIComponent('active=true^category=net work')}`);
		assert.strictEqual(groupListUrl(INSTANCE, 'incident', 'active=true'), `${INSTANCE}/incident_list.do?sysparm_query=active%3Dtrue`);
	});

	it('parses Stats API groups, biggest first, skipping rows without a count', () => {
		const groups = parseStats(stats, ['business_service']);
		assert.deepStrictEqual(groups.map((g) => [g.label, g.count, g.values[0].value]), [['Email', 12, 'def456'], ['(empty)', 5, ''], ['Payroll', 3, 'abc123']]);
		assert.strictEqual(parseStats(null, ['x']).length, 0);
		const two = parseStats({ result: [{ stats: { count: '2' }, groupby_fields: [{ field: 'b', value: '2', display_value: 'Two' }, { field: 'a', value: '1', display_value: 'One' }] }] }, ['a', 'b']);
		assert.strictEqual(two[0].label, 'One / Two');
	});

	it('builds a read-only Stats URL and fetches groups and one group\'s records', async () => {
		const urls = [];
		const fetchFn = async (url, init) => {
			urls.push([url, init.method]);
			const body = url.includes('/stats/') ? stats : { result: [{ number: 'INC1' }] };
			return { ok: true, status: 200, headers: new Map([['content-type', 'application/json']]), json: async () => body };
		};
		const client = createClient({ instance: INSTANCE, fetchFn });
		const filter = { table: 'incident', query: 'active=true', fields: ['number'], groupBy: ['business_service'] };
		const { count, groups } = await client.fetchGroups(filter);
		assert.strictEqual(count, 20);
		const u = new URL(urls[0][0]);
		assert.strictEqual(u.pathname, '/api/now/stats/incident');
		assert.strictEqual(u.searchParams.get('sysparm_group_by'), 'business_service');
		assert.strictEqual(u.searchParams.get('sysparm_count'), 'true');
		assert.strictEqual(u.searchParams.get('sysparm_query'), 'active=true');
		const records = await client.fetchGroupRecords(filter, groups[0].values, 7);
		assert.strictEqual(records.length, 1);
		const t = new URL(urls[1][0]);
		assert.strictEqual(t.searchParams.get('sysparm_query'), 'active=true^business_service=def456');
		assert.strictEqual(t.searchParams.get('sysparm_limit'), '7');
		assert.ok(urls.every(([, m]) => m === 'GET'));
	});

	it('polls a grouped queue without listing tickets, and loads a group on demand', async () => {
		const calls = [];
		const filters = [{ id: 'f0', name: 'G', table: 'incident', query: 'active=true', fields: ['number'], thresholds: { warn: 5, critical: 10 }, groupBy: ['business_service'] }];
		const client = {
			checkSession: async () => true,
			fetchGroups: async () => ({ count: 20, groups: parseStats(stats, ['business_service']) }),
			fetchGroupRecords: async (f, values) => { calls.push(values[0].value); return [{ number: { display_value: 'INC1' }, sys_id: { value: 's1' } }]; },
		};
		let t = 0;
		const p = new Poller({ client, filters, instance: INSTANCE, pollSec: 60, maxTickets: 5, now: () => t, timers: { setTimeout: () => null, clearTimeout() {} } });
		await p.refresh({ force: true });
		const e = p.state.filters[0];
		assert.strictEqual(e.count, 20);
		assert.deepStrictEqual(e.tickets, []);
		assert.strictEqual(e.groups[0].url, `${INSTANCE}/incident_list.do?sysparm_query=${encodeURIComponent('active=true^business_service=def456')}`);
		assert.strictEqual(e.listUrl, `${INSTANCE}/incident_list.do?sysparm_query=active%3Dtrue`);
		const key = e.groups[0].key;
		assert.strictEqual((await p.groupTickets('f0', key))[0].number, 'INC1');
		await p.groupTickets('f0', key);
		assert.strictEqual(calls.length, 1, 'cached');
		assert.strictEqual(p.findTicket('f0', 'INC1').number, 'INC1');
		assert.strictEqual(await p.groupTickets('f0', 'nope'), null);
		await p.refresh({ force: true });
		await p.groupTickets('f0', key);
		assert.strictEqual(calls.length, 2, 'a poll drops the cache');
	});

	it('moves queues up, down and to a dragged position', () => {
		assert.deepStrictEqual(moveItem(['a', 'b', 'c'], 0, 1), ['b', 'a', 'c']);
		assert.deepStrictEqual(moveItem(['a', 'b', 'c'], 2, 0), ['c', 'a', 'b']);
		assert.deepStrictEqual(moveItem(['a', 'b', 'c'], 1, 9), ['a', 'c', 'b']);
		assert.deepStrictEqual(moveItem(['a', 'b'], 5, 0), ['a', 'b']);
	});

	it('keeps the configured order of queues and validates groupBy', () => {
		const filters = ['Z', 'A', 'M'].map((name) => ({ name, table: 'incident', query: '' }));
		assert.deepStrictEqual(resolveConfig({ instance: INSTANCE, filters }).filters.map((f) => f.name), ['Z', 'A', 'M']);
		const ok = validateChanges({ 'servicenow.filters': [{ name: 'G', table: 'incident', query: '', groupBy: ['business_service', 'category'], }, { name: 'H', table: 'incident', query: '', groupBy: [] }] });
		assert.deepStrictEqual(ok.errors, {});
		assert.strictEqual(ok.clean['servicenow.filters'][1].groupBy, undefined);
		for (const bad of [['a', 'b', 'c'], ['a', 'a'], ['a b'], 'category', [5]]) {
			assert.ok(validateChanges({ 'servicenow.filters': [{ name: 'G', table: 'incident', query: '', groupBy: bad }] }).errors['servicenow.filters'], JSON.stringify(bad));
		}
	});

	it('keeps the group-tickets channel to the plugin own local pages', () => {
		const { isSenderAllowed } = require('../../app/security/ipcValidator');
		assert.strictEqual(isSenderAllowed('plugin:servicenow:local-group-tickets', { senderFrame: { url: 'https://teams.microsoft.com/' } }), false);
	});
});
