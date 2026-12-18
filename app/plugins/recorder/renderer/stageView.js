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
 * Rules, in order (the selector groups are in selectors.js; all of them are UNVERIFIED guesses at Teams' markup):
 *  1. "share": a visible `shareControl` element (Stop sharing / Stop presenting) exists, or a visible `shareContent`
 *     element covers at least 25% of the stage (or of the window when no stage is found).
 *  2. "share": one <video>/<canvas> covers more than 55% of the stage and at least one other tile is on screen
 *     (the small filmstrip next to shared content).
 *  3. "gallery": a stage is found, no rule above applies, at least 4 visible tiles (name tags, tile containers or
 *     <video> elements; the largest of the three counts, so one tile is never counted twice) and no single
 *     <video>/<canvas> covers more than 55% of the stage.
 *  4. everything else: "unknown".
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
	const evidence = { stage: 0, tiles: 0, videos: 0, shareContent: 0, shareControl: 0, largestMediaPct: 0 };
	const result = (view) => ({ view, evidence });
	try {
		const win = doc.defaultView;
		const viewArea = (win?.innerWidth || 0) * (win?.innerHeight || 0);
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
		const ref = stageRect ? area(stageRect) : viewArea;
		const visibleMatches = (root, groups) => uniq(groups.flatMap((s) => all(root, s))).filter((el) => rectOf(el));
		// Share of the stage an element covers (the part inside the stage only).
		const coverage = (r) => {
			if (!stageRect || ref <= 0) return 0;
			const w = Math.min(r.right ?? r.left + r.width, stageRect.right ?? stageRect.left + stageRect.width) - Math.max(r.left, stageRect.left);
			const h = Math.min(r.bottom ?? r.top + r.height, stageRect.bottom ?? stageRect.top + stageRect.height) - Math.max(r.top, stageRect.top);
			return w > 0 && h > 0 ? (w * h) / ref : 0;
		};

		evidence.shareControl = visibleMatches(doc, cfg.shareControl).length;
		evidence.shareContent = visibleMatches(doc, cfg.shareContent).filter((el) => ref > 0 && area(rectOf(el)) >= 0.25 * ref).length;

		const scope = stage ?? null;
		const media = scope ? visibleMatches(scope, cfg.media) : [];
		const videos = media.filter((el) => String(el.tagName).toLowerCase() === "video");
		const tileEls = scope ? visibleMatches(scope, cfg.tiles) : [];
		evidence.videos = videos.length;
		evidence.tiles = Math.max(tileEls.length, videos.length);
		const mediaPcts = media.map((el) => coverage(rectOf(el)));
		const largest = mediaPcts.length > 0 ? Math.max(...mediaPcts) : 0;
		evidence.largestMediaPct = Math.round(largest * 100);

		if (cfg.collectTids) {
			const tids = scope ? all(scope, cfg.tid).map((el) => el.getAttribute("data-tid")).filter((t) => typeof t === "string" && t) : [];
			evidence.tids = uniq(tids).sort().slice(0, 60);
		}

		if (evidence.shareControl > 0 || evidence.shareContent > 0) return result("share");
		if (largest > 0.55 && evidence.tiles >= 2) return result("share");
		if (stage && evidence.tiles >= 4 && largest <= 0.55) return result("gallery");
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
