"use strict";

/**
 * Stage view: is the meeting stage showing the people grid (cameras, avatars) or shared content?
 * Used by recorder.screenshotsSkipCameras: timed screenshots are skipped while the answer is "gallery".
 *
 * classifyStage(doc) -> { view: "gallery" | "share" | "unknown", evidence: { counts only } }
 *
 * FAIL-OPEN: "gallery" needs positive evidence. Anything not found, hidden, unmeasurable or ambiguous is "unknown",
 * and "unknown" is captured like a share. A spotlighted single camera is "unknown" too.
 *
 * Evidence (counts only, never text): stage (a stage element was found), stageFallback (none was, so the whole window is
 * the stage), tiles, videos, canvases, nameTags, largestMediaPct (area share of the biggest <video>/<canvas>, steps of 5),
 * gridTiles + gridCoveragePct (the GEOMETRY method below), shareContent, shareControl (a visible Stop sharing / Stop presenting
 * control; so "does a Stop sharing control exist" is shareControl > 0). Main logs and shows them, and meta.json keeps the view
 * on every timed screenshot, so a wrong answer can be diagnosed after the meeting.
 *
 * Geometry method (needs NO data-tid): take the visible elements of the stage that are at least 60 px each way and between
 * 0.4% and 50% of its area, find the largest set whose width and height are within 25% of one seed element, with distinct
 * positions (12 px steps), no member inside another and lined up in rows or columns (at least 75% of them share a row or a
 * column with another member). Its size is gridTiles, its area share of the stage gridCoveragePct.
 *
 * Rules, in order (the selector groups are in selectors.js; all of them are UNVERIFIED guesses at Teams' markup):
 *  1. "share": a visible `shareControl` element exists, or a visible `shareContent` element covers at least 25% of the stage
 *     (or of the window when no stage is found).
 *  2. "share": one <video>/<canvas> covers more than 55% of the stage and at least one other tile is on screen
 *     (the small filmstrip next to shared content).
 *  3. "gallery": no share signal above, AND (gridTiles >= 4 with gridCoveragePct >= 40, OR tiles >= 4 (name tags, tile
 *     containers or <video> elements, the largest of the three), OR videos >= 3, OR (videos >= 1 and nameTags >= 3, the
 *     avatar tiles of people with the camera off)), AND no single <video>/<canvas> covers more than 60% of the stage
 *     (45% when the stage is the whole window, because the toolbar then takes part of it).
 *  4. everything else: "unknown" (a spotlighted single camera, a share nothing marks, nothing found).
 *
 * The decision runs in the Teams page, and the probe runs the SAME source there: PAGE_EXPRESSION is
 * classifyCore's text, so what the probe prints is what the recorder decides. classifyCore must stay
 * self-contained (no outer variables), because it is serialised.
 *
 * Checking the selectors during a call (they were never verified in a live call):
 *   start Teams II with --remote-debugging-port=9333, join a call, then
 *   node scripts/probe-recorder-selectors.js --stage
 * once with the people grid on screen and once while someone shares. It prints the view, the evidence counts and the
 * sorted data-tid names found inside the stage (names only: no text, no other attribute values). If the grid
 * reads "unknown" or a share reads "gallery", edit the groups shareContent, shareControl and stageTiles in selectors.js.
 */

const sel = require("./selectors");

function classifyCore(doc, cfg) {
	const all = (root, selector) => {
		try {
			return Array.from(root.querySelectorAll(selector));
		} catch {
			return [];
		}
	};
	const uniq = (arr) => Array.from(new Set(arr));
	const rectOf = (el) => {
		try {
			if (el.hidden || el.getClientRects().length === 0) return null;
			const r = el.getBoundingClientRect();
			return r.width > 0 && r.height > 0 ? r : null;
		} catch {
			return null;
		}
	};
	const area = (r) => r.width * r.height;
	const evidence = { stage: 0, stageFallback: 0, tiles: 0, videos: 0, canvases: 0, nameTags: 0, largestMediaPct: 0, gridTiles: 0, gridCoveragePct: 0, shareContent: 0, shareControl: 0 };
	const result = (view) => ({ view, evidence });
	const step5 = (x) => Math.min(100, Math.max(0, Math.round((x * 100) / 5) * 5));
	try {
		const win = doc.defaultView;
		const viewW = win?.innerWidth || 0;
		const viewH = win?.innerHeight || 0;
		const viewArea = viewW * viewH;
		let stage = null;
		let stageRect = null;
		for (const s of cfg.stage) {
			for (const el of all(doc, s)) {
				const r = rectOf(el);
				// Same test as findStageRect in captionRecorder.js: a meaningful share of the window, never a stray element.
				if (r && r.width > 100 && r.height > 100 && viewArea > 0 && area(r) >= 0.15 * viewArea) {
					stage = el;
					stageRect = r;
					break;
				}
			}
			if (stage) break;
		}
		evidence.stage = stage ? 1 : 0;
		// No stage element found (the selectors are guesses): the whole window stands in for it, with a stricter media limit.
		let scope = stage;
		let box = stageRect;
		if (!stage && viewArea > 0) {
			scope = doc;
			box = { left: 0, top: 0, width: viewW, height: viewH, right: viewW, bottom: viewH };
			evidence.stageFallback = 1;
		}
		const ref = box ? area(box) : viewArea;
		const visibleMatches = (root, groups) => uniq(groups.flatMap((s) => all(root, s))).filter((el) => rectOf(el));
		// Share of the stage an element covers (the part inside the stage only).
		const coverage = (r) => {
			if (!box || ref <= 0) return 0;
			const w = Math.min(r.right ?? r.left + r.width, box.right) - Math.max(r.left, box.left);
			const h = Math.min(r.bottom ?? r.top + r.height, box.bottom) - Math.max(r.top, box.top);
			return w > 0 && h > 0 ? (w * h) / ref : 0;
		};
		const within = (a, b) => Math.abs(a - b) <= 0.25 * Math.max(a, b);

		evidence.shareControl = visibleMatches(doc, cfg.shareControl).length;
		evidence.shareContent = visibleMatches(doc, cfg.shareContent).filter((el) => ref > 0 && area(rectOf(el)) >= 0.25 * ref).length;

		const media = scope ? visibleMatches(scope, cfg.media) : [];
		const isTag = (el, t) => String(el.tagName).toLowerCase() === t;
		const videos = media.filter((el) => isTag(el, "video"));
		// One tile can match several selectors (its stream, its avatar, its name tag): count per selector and keep the largest, not the union.
		const tileCount = scope ? Math.max(0, ...cfg.tiles.map((one) => visibleMatches(scope, [one]).length)) : 0;
		evidence.videos = videos.length;
		evidence.canvases = media.filter((el) => isTag(el, "canvas")).length;
		evidence.nameTags = scope ? visibleMatches(scope, cfg.nameTag).length : 0;
		evidence.tiles = Math.max(tileCount, videos.length);
		const mediaPcts = media.map((el) => coverage(rectOf(el)));
		const largest = mediaPcts.length > 0 ? Math.max(...mediaPcts) : 0;
		evidence.largestMediaPct = step5(largest);

		// Geometry: the largest set of similar-sized, distinct, aligned boxes. No selector involved.
		if (scope && ref > 0) {
			const cands = all(scope, cfg.any)
				.slice(0, 2000)
				.map((el) => ({ r: rectOf(el) }))
				.filter((c) => c.r && c.r.width >= 60 && c.r.height >= 60 && area(c.r) <= 0.5 * ref && area(c.r) >= 0.004 * ref)
				.sort((a, b) => area(b.r) - area(a.r))
				.slice(0, 300);
			let best = { n: 0, cov: 0 };
			for (const seed of cands) {
				const members = [];
				const keys = new Set();
				for (const c of cands) {
					if (!within(c.r.width, seed.r.width) || !within(c.r.height, seed.r.height)) continue;
					const key = `${Math.round(c.r.left / 12)},${Math.round(c.r.top / 12)}`;
					if (keys.has(key)) continue;
					const cx = c.r.left + c.r.width / 2;
					const cy = c.r.top + c.r.height / 2;
					if (members.some((m) => cx > m.r.left && cx < m.r.left + m.r.width && cy > m.r.top && cy < m.r.top + m.r.height)) continue;
					keys.add(key);
					members.push(c);
				}
				if (members.length <= best.n) continue;
				const aligned = members.filter((m) =>
					members.some((o) => o !== m && (Math.abs(o.r.top - m.r.top) <= 0.1 * m.r.height || Math.abs(o.r.left - m.r.left) <= 0.1 * m.r.width)),
				);
				if (aligned.length >= 3 && aligned.length >= 0.75 * members.length && aligned.length > best.n) {
					best = { n: aligned.length, cov: aligned.reduce((sum, m) => sum + area(m.r), 0) / ref };
				}
			}
			evidence.gridTiles = best.n;
			evidence.gridCoveragePct = step5(best.cov);
		}

		if (cfg.collectTids) {
			const tids = scope ? all(scope, cfg.tid).map((el) => el.getAttribute("data-tid")).filter((t) => typeof t === "string" && t) : [];
			evidence.tids = uniq(tids).sort().slice(0, 60);
		}

		if (evidence.shareControl > 0 || evidence.shareContent > 0) return result("share");
		if (largest > 0.55 && evidence.tiles >= 2) return result("share");
		const many = (evidence.gridTiles >= 4 && evidence.gridCoveragePct >= 40) || evidence.tiles >= 4 || evidence.videos >= 3 || (evidence.videos >= 1 && evidence.nameTags >= 3);
		if (scope && many && largest <= (evidence.stageFallback ? 0.45 : 0.6)) return result("gallery");
		return result("unknown");
	} catch {
		return result("unknown");
	}
}

const config = (extra = {}) => ({
	stage: sel.list("stage"),
	shareContent: sel.list("shareContent"),
	shareControl: sel.list("shareControl"),
	tiles: sel.list("stageTiles"),
	media: sel.list("stageMedia"),
	nameTag: sel.list("stageNameTag"),
	any: "*",
	tid: sel.one("stageTid"),
	collectTids: false,
	...extra,
});

/** Classify the stage of `doc`. Never throws; any failure is "unknown". */
function classifyStage(doc) {
	return classifyCore(doc, config());
}

/** A page-side expression for CDP Runtime.evaluate: the same classifyCore, with the data-tid listing switched on. */
const PAGE_EXPRESSION = `(${classifyCore.toString()})(document, ${JSON.stringify(config({ collectTids: true }))})`;

const VIEWS = new Set(["gallery", "share", "unknown"]);

module.exports = { classifyStage, classifyCore, PAGE_EXPRESSION, VIEWS };
