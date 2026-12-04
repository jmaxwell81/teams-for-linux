"use strict";

/**
 * Caption Recorder (renderer side of the meeting recorder)
 *
 * Ported from the Teams Meeting Documenter Chrome extension's content.js.
 * While the main process is recording, this tool reads Teams' Live Captions
 * (and the meeting chat) out of the DOM, folds the progressive re-emits into
 * one row per utterance (app/recorder/captionMerger.js) and sends add/update
 * events to the main process over IPC. The main process owns the transcript on
 * disk; this tool keeps only the working copy it needs to merge.
 *
 * It also watches for a call starting or ending so recorder.autoStartOnMeeting
 * works. Teams' markup changes without notice, so every selector list has
 * fallbacks and every DOM read is wrapped.
 *
 * PII: caption text, author names and the meeting title are never logged.
 */

const CaptionMerger = require("../../recorder/captionMerger");
const { msToTimestamp } = require("../../recorder/format");

const ROOT_SELECTORS = [
	'[data-tid="closed-caption-v2-virtual-list-content"]',
	'[data-tid="closed-caption-renderer-wrapper"]',
	'[aria-label="Live Captions"]',
];
const TEXT_SEL = '[data-tid="closed-caption-text"]';
const AUTHOR_SEL = '[data-tid="author"]';
const CAPTION_BODY_SEL = ".fui-ChatMessageCompact__body";

const MEETING_TITLE_SELECTORS = [
	'[data-tid="call-title"]',
	'[data-tid="calling-meeting-title"]',
	'[data-tid="meeting-title"]',
	'[data-tid="title-bar-title"]',
];

// Candidate selectors for the meeting stage, so screenshots can be cropped to
// the shared content instead of the whole Teams window.
const STAGE_SELECTORS = [
	'[data-tid="calling-stage"]',
	'[data-tid="calling-stage-layout"]',
	'[data-tid="stage"]',
	'[data-tid="screen-share-stage"]',
	'[data-tid="shared-content"]',
	'[data-tid="maingrid-video-container"]',
	'[data-tid="main-stage-content"]',
];

// Call-only UI. NOT a plain text chat, which a fuzzy "Leave" match would hit.
const MEETING_SELECTORS = [
	"#hangup-button",
	'[data-tid="hangup-button"]',
	'[data-tid="call-hangup"]',
	'[data-tid="call-duration"]',
	'[data-tid="call-duration-custom"]',
	'[data-tid="modern-stage-wrapper"]',
	'[data-tid="calling-stage"]',
	'[data-tid="ubar-toolbar-wrapper"]',
];
// A second, independent signal that people are in the call.
const ROSTER_SELECTORS = [
	'[data-tid="participant-info-nametag"]',
	'[data-tid="roster-button-tile"]',
	'[data-tid="roster-button"]',
	'[data-tid="call-recording-indicator"]',
	'[data-tid="closed-caption-v2-virtual-list-content"]',
];

const CHAT_MSG_SEL = '[data-tid="chat-pane-message"], [id^="message-body-"]';

const WATCHDOG_MS = 2000;
const CHAT_SCAN_MS = 2500;
const MEETING_WATCH_MS = 3000;

function queryAll(root, selector) {
	try {
		return Array.from(root.querySelectorAll(selector));
	} catch {
		return []; // bad selector or detached root
	}
}

function queryOne(root, selector) {
	try {
		return root.querySelector(selector);
	} catch {
		return null;
	}
}

/** First element matching any selector, in order. */
function findFirst(doc, selectors) {
	for (const sel of selectors) {
		const el = queryOne(doc, sel);
		if (el) return el;
	}
	return null;
}

/**
 * Visible only when not display:none / visibility:hidden and, in a real
 * browser, it has a layout box. Teams leaves call controls in the DOM (hidden)
 * after you leave, so a bare querySelector match would keep a meeting "active".
 */
function isElementVisible(el) {
	if (!el) return false;
	try {
		if (el.hidden) return false;
		const win = el.ownerDocument?.defaultView;
		const cs = win?.getComputedStyle?.(el);
		if (cs && (cs.display === "none" || cs.visibility === "hidden")) return false;
		if (typeof el.getClientRects === "function") return el.getClientRects().length > 0;
		return true;
	} catch {
		return true;
	}
}

function anyVisible(doc, selectors) {
	for (const sel of selectors) {
		for (const el of queryAll(doc, sel)) {
			if (isElementVisible(el)) return true;
		}
	}
	return false;
}

/** Strip Teams' "Calendar | ..." prefix; a bare "Calendar" is not a meeting name. */
function normalizeMeetingName(s) {
	let name = String(s ?? "").trim();
	name = name.replace(/^calendar\s*[|｜›>:\-–—]\s*/i, "").trim();
	return /^calendar$/i.test(name) ? "" : name;
}

function detectMeetingName(doc) {
	for (const sel of MEETING_TITLE_SELECTORS) {
		const t = queryOne(doc, sel)?.textContent?.trim();
		if (t) {
			const n = normalizeMeetingName(t);
			if (n) return n;
		}
	}
	let title = String(doc.title ?? "").trim();
	title = title.replace(/^\(\d+\)\s*/, ""); // "(3) " unread count
	title = title.replace(/\s*[|–-]\s*Microsoft Teams.*$/i, ""); // " | Microsoft Teams" suffix
	title = normalizeMeetingName(title);
	return title && !/^microsoft teams$/i.test(title) ? title : "";
}

/** [{ author, text }] for every caption row currently in the DOM. */
function readCaptionRows(doc) {
	const rows = [];
	for (const el of queryAll(doc, TEXT_SEL)) {
		const body = el.closest(CAPTION_BODY_SEL);
		const author = body?.querySelector(AUTHOR_SEL)?.textContent?.trim() || "Unknown";
		const text = el.textContent.trim();
		if (text) rows.push({ author, text });
	}
	return rows;
}

/** Real (shared) images in a chat message; drops emoji, reactions and glyphs. */
function chatImages(scope) {
	const out = [];
	for (const im of queryAll(scope, "img")) {
		const src = im.currentSrc || im.getAttribute("src") || "";
		const alt = (im.getAttribute("alt") || "").trim();
		const cls = im.className || "";
		if (/emoji|reaction|sticker|presence|avatar/i.test(cls)) continue;
		if (/^:.+:$/.test(alt)) continue;
		const w = im.naturalWidth || im.width || 0;
		const h = im.naturalHeight || im.height || 0;
		if (w && h && w <= 28 && h <= 28) continue;
		if (!src) continue;
		if (src.startsWith("data:image") && src.length < 512) continue;
		out.push({ src: src.startsWith("data:") ? "" : src, alt });
	}
	return out;
}

function chatAuthorOf(scope) {
	if (!scope?.querySelector) return "";
	const nameEl = queryOne(scope, '[data-tid="message-author-name"]');
	if (nameEl?.textContent?.trim()) return nameEl.textContent.trim();
	const chip = queryOne(scope, "[data-person-mri][aria-label]");
	return chip?.getAttribute("aria-label")?.trim() || "";
}

/**
 * Extract { id, author, text, ts, images } from a chat message body, or null
 * for system messages ("X joined") and empty ones. Teams renders each message
 * body as id="message-body-<mid>" data-mid="<mid>" where <mid> is the send time
 * in epoch ms; system messages carry data-tid="control-message-renderer".
 */
function parseChatMessage(bodyEl) {
	if (!bodyEl) return null;
	if (bodyEl.getAttribute("data-tid") === "control-message-renderer") return null;
	if (queryOne(bodyEl, '[data-tid="control-message-renderer"]')) return null;
	const id = bodyEl.getAttribute("data-mid") || (bodyEl.id || "").replace(/^message-body-/, "");
	const contentEl = queryOne(bodyEl, '[id^="content-"]') || queryOne(bodyEl, "[data-message-content]");
	const text = contentEl ? (contentEl.getAttribute("aria-label") || contentEl.textContent || "").trim() : "";
	const images = chatImages(contentEl || bodyEl);

	const msg =
		bodyEl.closest('[data-tid="chat-pane-item"]') || bodyEl.closest(".fui-ChatMessage") || bodyEl.parentElement;
	// Grouped consecutive messages from one sender omit the author: walk back.
	let author = chatAuthorOf(msg);
	let scan = msg;
	while (!author && scan?.previousElementSibling) {
		scan = scan.previousElementSibling;
		author = chatAuthorOf(scan);
	}
	if (!author) author = "Unknown";

	let ts = null;
	const timeEl = msg ? queryOne(msg, "time[datetime]") : null;
	if (timeEl) {
		const d = new Date(timeEl.getAttribute("datetime"));
		if (!Number.isNaN(d.getTime())) ts = d.getTime();
	}
	if (ts == null && /^\d{13}$/.test(id)) ts = Number.parseInt(id, 10);
	if (!id || (!text && images.length === 0)) return null;
	return { id, author, text, ts, images };
}

/** On-screen rect (CSS px) of the main stage, or null when not confidently found. */
function findStageRect(doc) {
	try {
		const win = doc.defaultView;
		const vw = win?.innerWidth || 0;
		const vh = win?.innerHeight || 0;
		if (!vw || !vh) return null;
		for (const sel of STAGE_SELECTORS) {
			const el = queryOne(doc, sel);
			if (!el || !isElementVisible(el)) continue;
			const r = el.getBoundingClientRect();
			// Must cover a meaningful share of the viewport, so we never crop to a stray element.
			if (r.width > 100 && r.height > 100 && r.width * r.height >= 0.15 * vw * vh) {
				return {
					x: Math.round(Math.max(0, r.left)),
					y: Math.round(Math.max(0, r.top)),
					width: Math.round(r.width),
					height: Math.round(r.height),
				};
			}
		}
	} catch {
		// fall back to the full frame
	}
	return null;
}

class CaptionRecorder {
	#ipc = null;
	#doc = null;
	#merger = new CaptionMerger();
	#active = false;
	#startTime = 0;
	#hasRecordedBefore = false;
	#seenChatIds = new Set();
	#meetingName = "";
	#lastStageKey = "";
	#observer = null;
	#observedRoot = null;
	#warnedNoCaptions = false;
	#activeSince = 0;
	#watchdogTimer = null;
	#chatTimer = null;
	#meetingTimer = null;
	// Meeting watcher state (debounced so a transient DOM swap is not a meeting edge).
	#meetingActive = false;
	#presentChecks = 0;
	#absentChecks = 0;

	init(config, ipcRenderer, doc = globalThis.document) {
		if (!config?.recorder?.enabled) {
			console.debug("[CaptionRecorder] Disabled");
			return;
		}
		this.#ipc = ipcRenderer;
		this.#doc = doc;
		ipcRenderer.on("recorder:command", (_event, command) => this.#onCommand(command));
		// Tell main this renderer exists; if a recording is already running (page
		// reload) main answers with a resume command carrying the transcript so far.
		ipcRenderer.send("recorder:register");
		this.#meetingTimer = setInterval(() => this.#meetingWatchTick(), MEETING_WATCH_MS);
		console.info("[CaptionRecorder] Ready");
	}

	/** Stop all timers and observers (used by tests). */
	dispose() {
		this.#teardown();
		clearInterval(this.#meetingTimer);
		this.#meetingTimer = null;
	}

	#onCommand(command) {
		if (command?.action === "start") this.#begin(command);
		else if (command?.action === "stop") this.#end();
	}

	#begin({ startTime, transcript, resume }) {
		if (this.#active) this.#teardown();
		this.#active = true;
		this.#activeSince = Date.now();
		this.#startTime = Number(startTime) || Date.now();
		this.#merger.restore(transcript);
		this.#seenChatIds.clear();
		this.#warnedNoCaptions = false;

		// A second recording on this page must not scrape the previous meeting's
		// still-visible captions; a resume after reload must keep capturing.
		const seedExisting = this.#hasRecordedBefore && !resume;
		this.#hasRecordedBefore = true;
		this.#attachObserver(seedExisting);
		this.#watchdogTimer = setInterval(() => this.#watchdogTick(), WATCHDOG_MS);
		this.#chatTimer = setInterval(() => this.scanChat(), CHAT_SCAN_MS);
		console.info("[CaptionRecorder] Capturing started");
	}

	#end() {
		if (!this.#active) return;
		this.extract(); // one last read so the final caption is not lost
		this.#teardown();
		console.info("[CaptionRecorder] Capturing stopped");
	}

	#teardown() {
		this.#active = false;
		clearInterval(this.#watchdogTimer);
		clearInterval(this.#chatTimer);
		this.#watchdogTimer = null;
		this.#chatTimer = null;
		this.#observer?.disconnect();
		this.#observer = null;
		this.#observedRoot = null;
	}

	#attachObserver(seedExisting) {
		this.#observer?.disconnect();
		this.#observer = null;
		const root = findFirst(this.#doc, ROOT_SELECTORS);
		if (!root) return; // the watchdog retries until Live Captions appear
		if (seedExisting) {
			this.#merger.seed(readCaptionRows(this.#doc));
			// The seeded rows are marked seen; later growth of those rows is still
			// folded in by ingest, which only skips text identical to the seed.
		} else {
			this.extract();
		}
		this.#observer = new MutationObserver(() => this.extract());
		this.#observer.observe(root, { childList: true, subtree: true, characterData: true });
		this.#observedRoot = root;
	}

	// Teams virtualizes the captions list and rebuilds its container at
	// unpredictable times; when the observed node is replaced or detached no more
	// mutations fire and capture silently freezes. Re-attach to the current root.
	#watchdogTick() {
		if (!this.#active) return;
		const root = findFirst(this.#doc, ROOT_SELECTORS);
		const stale = this.#observedRoot && !this.#observedRoot.isConnected;
		if (root && (root !== this.#observedRoot || stale)) {
			this.#attachObserver(false);
		} else if (!root && !this.#warnedNoCaptions && Date.now() - this.#activeSince > 12000) {
			this.#warnedNoCaptions = true;
			console.warn("[CaptionRecorder] Live Captions panel not found after 12s. Is Live Captions turned on?");
		}
		this.#reportMeta();
	}

	#send(event) {
		if (event) this.#ipc.send("recorder:caption", event);
	}

	/** Read the caption rows and send whatever changed. Exposed for tests. */
	extract(now = Date.now()) {
		if (!this.#active) return;
		const elapsed = now - this.#startTime;
		for (const { author, text } of readCaptionRows(this.#doc)) {
			this.#send(this.#merger.ingest(author, text, elapsed));
		}
	}

	scanChat(now = Date.now()) {
		if (!this.#active) return;
		for (const bodyEl of queryAll(this.#doc, CHAT_MSG_SEL)) {
			// Cheap id check before the costlier parse, so a long chat is not re-parsed every tick.
			const quickId = bodyEl.getAttribute("data-mid") || (bodyEl.id || "").replace(/^message-body-/, "");
			if (quickId && this.#seenChatIds.has(quickId)) continue;
			const m = parseChatMessage(bodyEl);
			if (!m) {
				if (quickId) this.#seenChatIds.add(quickId); // system message: do not re-evaluate
				continue;
			}
			if (this.#seenChatIds.has(m.id)) continue;
			this.#seenChatIds.add(m.id);
			const elapsed = m.ts == null ? now - this.#startTime : m.ts - this.#startTime;
			if (m.ts != null && elapsed < -60000) continue; // history from before this recording
			const clamped = Math.max(0, elapsed);
			const entry = { elapsed: msToTimestamp(clamped), timestamp: clamped, author: m.author, text: m.text, source: "chat" };
			if (m.images.length > 0) entry.images = m.images;
			this.#send(this.#merger.addChat(entry));
		}
	}

	#reportMeta() {
		const meta = {};
		if (!this.#meetingName) {
			const name = detectMeetingName(this.#doc);
			if (name) {
				this.#meetingName = name;
				meta.meetingName = name;
			}
		}
		const stage = findStageRect(this.#doc);
		const key = stage ? `${stage.x},${stage.y},${stage.width},${stage.height}` : "";
		if (key !== this.#lastStageKey) {
			this.#lastStageKey = key;
			meta.stageRect = stage;
		}
		if (Object.keys(meta).length > 0) this.#ipc.send("recorder:meta", meta);
	}

	#meetingWatchTick() {
		const inMeeting = anyVisible(this.#doc, MEETING_SELECTORS);
		if (inMeeting) {
			this.#absentChecks = 0;
			if (!this.#meetingActive) {
				// Confirm with a second signal for 2 consecutive ticks before reporting.
				if (anyVisible(this.#doc, ROSTER_SELECTORS)) {
					if (++this.#presentChecks >= 2) {
						this.#meetingActive = true;
						this.#presentChecks = 0;
						this.#ipc.send("recorder:meeting-state", { inMeeting: true });
					}
				} else {
					this.#presentChecks = 0;
				}
			}
		} else if (this.#meetingActive) {
			this.#presentChecks = 0;
			if (++this.#absentChecks >= 2) {
				this.#meetingActive = false;
				this.#absentChecks = 0;
				this.#meetingName = "";
				this.#ipc.send("recorder:meeting-state", { inMeeting: false });
			}
		}
	}
}

const instance = new CaptionRecorder();
module.exports = instance;
// Pure helpers, exported for unit tests.
module.exports.helpers = {
	readCaptionRows,
	parseChatMessage,
	detectMeetingName,
	normalizeMeetingName,
	findFirst,
	findStageRect,
	anyVisible,
	ROOT_SELECTORS,
	MEETING_SELECTORS,
	ROSTER_SELECTORS,
};
