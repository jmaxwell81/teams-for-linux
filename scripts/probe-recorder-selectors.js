#!/usr/bin/env node
"use strict";

/**
 * Selector-drift canary for the meeting recorder.
 *
 * Connects to a Teams II started with --remote-debugging-port=9333, counts how many elements each selector in
 * app/plugins/recorder/renderer/selectors.js matches in the Teams page(s), and prints a table. Structure only:
 * the page-side code returns two numbers per selector (matches, visible matches), never element text or attributes.
 *
 * Usage: node scripts/probe-recorder-selectors.js [--host 127.0.0.1] [--port 9333] [--skip chat,menu] [--stage]
 *   --stage: during a call, run the stage-view classifier (renderer/stageView.js, the same code the recorder runs) and print the
 *   view (gallery / share / unknown), the evidence counts (tiles, videos, canvases, nameTags, largestMediaPct, gridTiles by geometry, share signals) and the sorted data-tid names inside the stage (max 60). Names only.
 *   Exit 0: every group (except the skipped `when` kinds, default "menu") has a match. Exit 1: a group has none.
 *   Exit 2: could not reach Teams II.
 */

const { allSelectors } = require("../app/plugins/recorder/renderer/selectors");
const { PAGE_EXPRESSION } = require("../app/plugins/recorder/renderer/stageView");

const TEAMS_URL = /^https:\/\/(?:[\w-]+\.)*(?:teams\.microsoft\.com|teams\.live\.com|teams\.cloud\.microsoft)\//;

function parseArgs(argv) {
	const opts = { host: "127.0.0.1", port: 9333, skip: ["menu"], stage: false };
	for (let i = 0; i < argv.length; i++) {
		if (argv[i] === "--host") opts.host = argv[++i];
		else if (argv[i] === "--port") opts.port = Number(argv[++i]);
		else if (argv[i] === "--stage") opts.stage = true;
		else if (argv[i] === "--skip") opts.skip = String(argv[++i]).split(",").filter(Boolean);
	}
	return opts;
}

/** The page-side expression: [[matches, visible], ...] for the selectors, nothing else leaves the page. */
function pageExpression(selectors) {
	return `(${(list) =>
		list.map((s) => {
			try {
				const els = Array.from(document.querySelectorAll(s));
				return [els.length, els.filter((e) => e.getClientRects().length > 0).length];
			} catch {
				return [-1, -1]; // invalid selector
			}
		})})(${JSON.stringify(selectors)})`;
}

function evaluate(wsUrl, expression) {
	return new Promise((resolve, reject) => {
		const ws = new WebSocket(wsUrl);
		const timer = setTimeout(() => {
			ws.close();
			reject(new Error("timed out"));
		}, 10000);
		ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, returnByValue: true } }));
		ws.onerror = () => {
			clearTimeout(timer);
			reject(new Error("websocket error"));
		};
		ws.onmessage = (event) => {
			const msg = JSON.parse(event.data);
			if (msg.id !== 1) return;
			clearTimeout(timer);
			ws.close();
			if (msg.error || msg.result?.exceptionDetails) reject(new Error("evaluation failed"));
			else resolve(msg.result.result.value);
		};
	});
}

/** Per selector, the largest match counts over all probed pages (a call may sit in a pop-out). */
function mergeCounts(perPage, n) {
	return Array.from({ length: n }, (_, i) => [Math.max(...perPage.map((p) => p[i][0])), Math.max(...perPage.map((p) => p[i][1]))]);
}

/** Group verdicts: a group is OK when any of its selectors matches. */
function groupVerdicts(rows, skip) {
	const groups = new Map();
	for (const r of rows) {
		const g = groups.get(r.group) ?? { group: r.group, when: r.when, matched: false };
		g.matched ||= r.matches > 0;
		groups.set(r.group, g);
	}
	return [...groups.values()].map((g) => ({ ...g, skipped: skip.includes(g.when) }));
}

function printTable(rows, verdicts) {
	const w = Math.max(...rows.map((r) => r.selector.length), 8);
	const pad = (s, n) => String(s).padEnd(n);
	console.log(`${pad("group", 22)} ${pad("when", 9)} ${pad("selector", w)}  match visible`);
	for (const r of rows) console.log(`${pad(r.group, 22)} ${pad(r.when, 9)} ${pad(r.selector, w)}  ${pad(r.matches, 5)} ${r.visible}`);
	console.log("\ngroup verdicts (a group is fine when at least one of its selectors matches)");
	for (const v of verdicts) console.log(`${pad(v.group, 22)} ${pad(v.when, 9)} ${v.matched ? "ok" : v.skipped ? "no match (skipped)" : "MISS"}`);
}

/** Only counts, the view and data-tid names leave the page; anything else in a result is dropped here too. */
function sanitizeStage(r) {
	const e = r?.evidence ?? {};
	const evidence = {};
	for (const k of ["stage", "stageFallback", "tiles", "videos", "canvases", "nameTags", "largestMediaPct", "gridTiles", "gridCoveragePct", "shareContent", "shareControl"]) evidence[k] = Number(e[k]) || 0;
	const tids = (Array.isArray(e.tids) ? e.tids : []).filter((t) => typeof t === "string" && /^[\w.:-]{1,80}$/.test(t)).slice(0, 60);
	return { view: ["gallery", "share", "unknown"].includes(r?.view) ? r.view : "unknown", evidence, tids };
}

async function probeStage(pages) {
	for (const page of pages) {
		try {
			const r = sanitizeStage(await evaluate(page.webSocketDebuggerUrl, PAGE_EXPRESSION));
			console.log(`view: ${r.view}`);
			console.log(`evidence: ${JSON.stringify(r.evidence)}`);
			console.log(`data-tid names inside the stage (${r.tids.length}):\n${r.tids.join("\n")}\n`);
		} catch (error) {
			console.error(`Skipped one page: ${error.message}`);
		}
	}
	return 0;
}

async function main() {
	const { host, port, skip, stage } = parseArgs(process.argv.slice(2));
	const base = `http://${host}:${port}`;
	let targets;
	try {
		targets = await (await fetch(`${base}/json`)).json();
	} catch {
		console.error(`Cannot reach ${base}. Start Teams II with --remote-debugging-port=${port}.`);
		return 2;
	}
	const pages = targets.filter((t) => t.type === "page" && TEAMS_URL.test(t.url ?? "") && t.webSocketDebuggerUrl);
	if (pages.length === 0) {
		console.error("No Teams page found among the debug targets.");
		return 2;
	}
	if (stage) return probeStage(pages);
	const selectors = allSelectors();
	const expression = pageExpression(selectors.map((s) => s.selector));
	const perPage = [];
	for (const page of pages) {
		try {
			perPage.push(await evaluate(page.webSocketDebuggerUrl, expression));
		} catch (error) {
			console.error(`Skipped one page: ${error.message}`);
		}
	}
	if (perPage.length === 0) return 2;
	const counts = mergeCounts(perPage, selectors.length);
	const rows = selectors.map((s, i) => ({ ...s, matches: counts[i][0], visible: counts[i][1] }));
	const verdicts = groupVerdicts(rows, skip);
	console.log(`Probed ${perPage.length} Teams page(s).\n`);
	printTable(rows, verdicts);
	const misses = verdicts.filter((v) => !v.matched && !v.skipped);
	if (misses.length > 0) {
		console.log(`\n${misses.length} group(s) without a match. If that surface was on screen (a call, Live Captions, the meeting chat), Teams changed its markup: update selectors.js.`);
		return 1;
	}
	return 0;
}

module.exports = { parseArgs, pageExpression, mergeCounts, groupVerdicts, sanitizeStage };

if (require.main === module) main().then((code) => process.exit(code));
