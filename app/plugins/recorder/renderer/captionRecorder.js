"use strict";

/**
 * Caption Recorder (renderer side of the meeting recorder)
 *
 * Ported from the Teams Meeting Documenter Chrome extension's content.js.
 * While the main process is recording, this tool reads Teams' Live Captions
 * (and the meeting chat) out of the DOM and sends the rows it sees to the main
 * process, which folds the progressive re-emits into one row per utterance
 * (app/plugins/recorder/captionMerger.js). The merge state lives in main, not here, so
 * several webContents can feed one transcript (the main window, a pop-out
 * meeting window) and re-attaching after a navigation never duplicates lines.
 *
 * It also reports a call signal (a live RTCPeerConnection, or the in-call DOM
 * marker) so the main process can follow the CALL across windows; see
 * app/plugins/recorder/callState.js. Teams' markup changes without notice, so every
 * selector list has fallbacks and every DOM read is wrapped.
 *
 * PII: caption text, author names and the meeting title are never logged.
 */

// Every Teams selector lives in ./selectors.js (one list, also read by scripts/probe-recorder-selectors.js).
const sel = require("./selectors");
const { classifyStage } = require("./stageView");
const { findCallThreadId } = require("./callThread");

const ROOT_SELECTORS = sel.list("captionRoot");
const TEXT_SEL = sel.one("captionText");
const AUTHOR_SEL = sel.one("captionAuthor");
const CAPTION_BODY_SEL = sel.one("captionBody");
const MEETING_TITLE_SELECTORS = sel.list("meetingTitle");
// Candidate selectors for the meeting stage, so screenshots can be cropped to the shared content instead of the whole Teams window.
const STAGE_SELECTORS = sel.list("stage");
const MEETING_SELECTORS = sel.list("meeting");
const ROSTER_SELECTORS = sel.list("roster");
const CHAT_MSG_SEL = sel.one("chatMessage");

const WATCHDOG_MS = 2000;
const ENABLE_MAX_TRIES = 3;
const ENABLE_RETRY_MS = 30000;
const MENU_SETTLE_MS = 400;
const CHAT_SCAN_MS = 2500;
const SIGNAL_MS = 3000;
const SIGNAL_HEARTBEAT_MS = 9000;
// A connection in one of these states has ended (or is ending): evidence the call is over.
const CLOSED_STATES = new Set(["closed", "failed", "disconnected"]);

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

/** Strip Teams' section prefix ("Calendar | ", "Activity | ", "Chat | ", "Calls | ") and "Meeting join "; a bare section name is not a meeting name. */
function normalizeMeetingName(s) {
	let name = String(s ?? "").trim();
	name = name.replace(/^(?:calendar|activity|chat|calls)\s*[|｜›>:\-–—]\s*/i, "").replace(/^meeting join\s+/i, "").trim();
	if (/^(?:calendar|activity|chat|calls)$/i.test(name)) return "";
	return name.replace(/^[^\p{L}]+/u, "").trim(); // a meeting name starts with a letter: "| Weekly", "2026 Dec Summit" -> "Weekly", "Dec Summit"
}

/** The meeting chat's name in the chat list ("Meeting join Weekly Sync" becomes "Weekly Sync"), found by the meeting's thread id. */
function meetingNameFromChatList(doc, threadId) {
	if (!threadId) return "";
	const el = queryOne(doc, sel.chatListItemById(threadId));
	const name = String(el?.textContent ?? "").replaceAll(/\s+/g, " ").trim().replace(/^meeting join\s+/i, "");
	return normalizeMeetingName(name).slice(0, 200);
}

function detectMeetingName(doc, threadId = "") {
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
	if (title && !/^microsoft teams$/i.test(title)) return title;
	return meetingNameFromChatList(doc, threadId);
}

/**
 * The calendar event this call most likely is: not all-day or cancelled, still
 * running (or starting within 10 min), starting nearest the recording's start.
 * Meetings with a join link win over plain appointments.
 */
function pickCalendarEvent(events, startMs, nowMs = Date.now()) {
	let best = "";
	let bestGap = Infinity;
	for (const e of Array.isArray(events) ? events : []) {
		const start = Date.parse(`${e?.start?.dateTime}Z`);
		const end = Date.parse(`${e?.end?.dateTime}Z`);
		if (!e?.subject || e.isAllDay || e.isCancelled || !(start <= nowMs + 600000 && end >= startMs)) continue;
		const gap = Math.abs(start - startMs) + (e.isOnlineMeeting ? 0 : 3600000);
		const name = normalizeMeetingName(e.subject);
		if (name && gap < bestGap) {
			best = name;
			bestGap = gap;
		}
	}
	return best.slice(0, 200);
}

/** The signed-in user's display name (Graph /me), "" when unavailable. Lets an unnamed call be named after the others. */
async function selfNameFromGraph() {
	try {
		const auth = await globalThis.teamsForLinuxReactHandler?.acquireToken?.("https://graph.microsoft.com", {});
		if (!auth?.token) return "";
		const res = await fetch("https://graph.microsoft.com/v1.0/me?$select=displayName", { headers: { Authorization: `Bearer ${auth.token}` } });
		return res.ok ? String((await res.json()).displayName ?? "") : "";
	} catch {
		return "";
	}
}

/** Calendar lookup with the Teams session's own Graph token (the same one graphApi uses); "" when it is unavailable. */
async function meetingNameFromCalendar(startMs) {
	try {
		const auth = await globalThis.teamsForLinuxReactHandler?.acquireToken?.("https://graph.microsoft.com", {});
		if (!auth?.token) return "";
		const from = new Date(startMs - 4 * 3600000).toISOString();
		const to = new Date(Date.now() + 600000).toISOString();
		const url = `https://graph.microsoft.com/v1.0/me/calendarView?startDateTime=${from}&endDateTime=${to}&$select=subject,start,end,isAllDay,isCancelled,isOnlineMeeting&$top=50`;
		const res = await fetch(url, { headers: { Authorization: `Bearer ${auth.token}`, Prefer: 'outlook.timezone="UTC"' } });
		if (!res.ok) return "";
		return pickCalendarEvent((await res.json()).value, startMs);
	} catch {
		return "";
	}
}

/**
 * The menu item that turns Live Captions on, or null. An item that offers to turn them OFF is skipped: clicking it
 * would hide captions that are running. The selectors are UNVERIFIED against a live client (see selectors.js).
 */
function findCaptionToggle(doc) {
	for (const selector of sel.list("captionToggle")) {
		for (const el of queryAll(doc, selector)) {
			const label = `${el.getAttribute?.("aria-label") ?? ""} ${el.textContent ?? ""}`;
			if (!/\b(?:turn off|hide|stop)\b/i.test(label) && isElementVisible(el)) return el;
		}
	}
	return null;
}

/** [{ author, text }] for every caption row inside `root` (default: the whole document). */
function readCaptionRows(root) {
	const rows = [];
	for (const el of queryAll(root, TEXT_SEL)) {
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
	const nameEl = queryOne(scope, AUTHOR_NAME_SEL);
	if (nameEl?.textContent?.trim()) return nameEl.textContent.trim();
	const chip = queryOne(scope, AUTHOR_CHIP_SEL);
	return chip?.getAttribute("aria-label")?.trim() || "";
}

const THREAD_ID_RE = /19:[\w.-]+@(?:thread\.(?:v2|tacv2|skype)|unq\.gbl\.spaces)/;
const EDITED_SEL = sel.one("chatEdited");
const DELETED_SEL = sel.one("chatDeleted");
const REPLY_SEL = sel.one("chatReply");
const REACTION_SEL = sel.one("chatReaction");
const ATTACHMENT_SEL = sel.one("chatAttachment");
const [CONTENT_ID_SEL, CONTENT_ATTR_SEL] = sel.list("chatContent");
const CONTROL_MESSAGE_SEL = sel.one("chatControlMessage");
const [AUTHOR_NAME_SEL, AUTHOR_CHIP_SEL] = sel.list("chatAuthor");
const [CHAT_ITEM_SEL, CHAT_MESSAGE_CLASS_SEL] = sel.list("chatItem");
const CHAT_TIME_SEL = sel.one("chatTime");
// The call surface holds the stage; a mini call bar over another chat does not.
const STAGE_MARKERS = [...STAGE_SELECTORS, sel.list("meeting").find((s) => s.includes("modern-stage-wrapper"))];
const CALL_SURFACE_MAX_DEPTH = 6;

/**
 * The Teams conversation id (19:...@thread.v2 etc.) an element belongs to,
 * from its own or an ancestor's attributes, else from the page URL. Where
 * Teams puts it is UNVERIFIED against a live client; every caller treats
 * "unknown" as "do not trust", never as "match".
 */
function findThreadId(el, doc) {
	for (let n = el, depth = 0; n && depth < 30; n = n.parentElement, depth++) {
		for (const value of Object.values(n.attrs ?? attributeMap(n))) {
			const m = THREAD_ID_RE.exec(String(value));
			if (m) return m[0];
		}
	}
	const url = doc?.location?.href ?? doc?.defaultView?.location?.href ?? "";
	const m = THREAD_ID_RE.exec(decodeURIComponent(String(url)));
	return m ? m[0] : "";
}

function attributeMap(el) {
	const out = {};
	for (const a of el.attributes ?? []) out[a.name] = a.value;
	return out;
}

/**
 * The call surface of `el`: its nearest ancestor (a few levels up) that also
 * holds a visible call stage, or null. A chat opened over a call, with the call
 * shrunk to a bar, has none.
 */
function callSurfaceOf(el) {
	let n = el;
	for (let depth = 0; n && depth <= CALL_SURFACE_MAX_DEPTH; depth++, n = n.parentElement) {
		for (const sel of STAGE_MARKERS) {
			const stage = queryOne(n, sel);
			if (stage && isElementVisible(stage)) return n;
		}
	}
	return null;
}

function inCallSurface(el) {
	return callSurfaceOf(el) !== null;
}

function depthOf(el) {
	let d = 0;
	for (let n = el; n?.parentElement; n = n.parentElement) d++;
	return d;
}

/**
 * Message bodies of the meeting chat only. They must sit inside the call
 * surface; when several surfaces qualify (a wide ancestor also holds a second
 * chat) the innermost one wins; and once the call's thread id is known only
 * that thread counts.
 */
function meetingChatBodies(doc, targetThreadId = "") {
	const candidates = queryAll(doc, CHAT_MSG_SEL)
		.map((body) => ({ body, surface: callSurfaceOf(body), id: findThreadId(body, doc) }))
		.filter((x) => x.surface);
	const deepest = Math.max(-1, ...candidates.map((x) => depthOf(x.surface)));
	const inSurface = candidates.filter((x) => depthOf(x.surface) === deepest);
	if (!targetThreadId) {
		// Not bound yet: if panes of different conversations share the surface we
		// cannot tell which is the call's, so bind to none of them.
		const ids = new Set(inSurface.map((x) => x.id).filter(Boolean));
		return ids.size > 1 ? [] : inSurface.map((x) => x.body);
	}
	return inSurface.filter((x) => !x.id || x.id === targetThreadId).map((x) => x.body);
}

function linksIn(scope) {
	const out = [];
	for (const a of queryAll(scope, "a[href]")) {
		const href = a.getAttribute("href") || "";
		if (/^https?:/i.test(href) && !(scope.textContent || "").includes(href)) out.push(href);
	}
	return out;
}

/**
 * Extract { id, author, text, ts, images, links, attachments, edited, deleted,
 * threadId } from a chat message body, or null for system messages ("X
 * joined") and empty ones. Teams renders each message body as
 * id="message-body-<mid>" data-mid="<mid>" where <mid> is the send time in
 * epoch ms; system messages carry data-tid="control-message-renderer".
 */
function parseChatMessage(bodyEl, doc) {
	if (!bodyEl) return null;
	if (bodyEl.closest?.(CONTROL_MESSAGE_SEL)) return null;
	if (queryOne(bodyEl, CONTROL_MESSAGE_SEL)) return null;
	const id = bodyEl.getAttribute("data-mid") || (bodyEl.id || "").replace(/^message-body-/, "");
	const contentEl = queryOne(bodyEl, CONTENT_ID_SEL) || queryOne(bodyEl, CONTENT_ATTR_SEL);
	let text = contentEl ? (contentEl.getAttribute("aria-label") || contentEl.textContent || "").trim() : "";
	const deleted = Boolean(queryOne(bodyEl, DELETED_SEL));
	const links = contentEl ? linksIn(contentEl) : [];
	if (links.length > 0) text = `${text} ${links.map((l) => `<${l}>`).join(" ")}`.trim();
	const attachments = queryAll(bodyEl, ATTACHMENT_SEL)
		.map((a) => (a.textContent || "").trim())
		.filter(Boolean)
		.slice(0, 20);
	const images = chatImages(contentEl || bodyEl);
	// The address behind each attached file, so the archive can download it (the name alone is all `attachments` keeps).
	const files = [];
	for (const a of queryAll(bodyEl, ATTACHMENT_SEL)) {
		const link = a.matches?.("a[href]") ? a : queryOne(a, "a[href]") || a.closest?.("a[href]");
		const href = link?.getAttribute("href") || "";
		const name = (a.textContent || "").trim().replaceAll(/\s+/g, " ").slice(0, 200);
		if (/^https:/i.test(href) && name && !files.some((f) => f.href === href)) files.push({ name, href });
	}
	// A reply shows the message it answers as a quoted card; keep it as context, not as text of its own.
	const replyEl = queryOne(bodyEl, REPLY_SEL);
	const replyTo = replyEl && !replyEl.closest?.(CONTENT_ID_SEL) ? (replyEl.textContent || "").trim().slice(0, 300) : "";
	const reactions = queryAll(bodyEl, REACTION_SEL).map((r) => r.getAttribute("aria-label")).filter(Boolean).slice(0, 10);

	const msg =
		bodyEl.closest(CHAT_ITEM_SEL) || bodyEl.closest(CHAT_MESSAGE_CLASS_SEL) || bodyEl.parentElement;
	// Grouped consecutive messages from one sender omit the author: walk back.
	let author = chatAuthorOf(msg);
	let scan = msg;
	while (!author && scan?.previousElementSibling) {
		scan = scan.previousElementSibling;
		author = chatAuthorOf(scan);
	}
	if (!author) author = "Unknown";

	let ts = null;
	const timeEl = msg ? queryOne(msg, CHAT_TIME_SEL) : null;
	if (timeEl) {
		const d = new Date(timeEl.getAttribute("datetime"));
		if (!Number.isNaN(d.getTime())) ts = d.getTime();
	}
	if (ts == null && /^\d{13}$/.test(id)) ts = Number.parseInt(id, 10);
	if (!id || (!text && images.length === 0 && attachments.length === 0 && !deleted)) return null;
	return {
		id, author, text, ts, images, attachments, files, deleted, replyTo, reactions,
		edited: Boolean(queryOne(bodyEl, EDITED_SEL)),
		threadId: findThreadId(bodyEl, doc),
	};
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
	#active = false;
	#hasRecordedBefore = false;
	#sentRows = new Set(); // author|text of every row sent, so only changes cross IPC
	#chatState = new Map(); // message id -> fingerprint, to spot edits and deletions
	#meetingThreadId = "";
	#pageThreadId = ""; // learnt from the page without a chat message (scanThread)
	#captureChat = true;
	#lastTargetStatus = "";
	#meetingName = "";
	#splitOnName = false;
	#pendingName = ""; // a changed meeting name must be seen twice in a row before it is reported
	#lastStageKey = "";
	#lastStageView = "unknown";
	#lastStageEvidence = "";
	#calendarTriedAt = 0;
	#selfNameSent = false;
	#observer = null;
	#observedRoot = null;
	#warnedNoCaptions = false;
	#enableTries = 0;
	#enableAt = 0;
	#enableClicked = false;
	#enabling = false;
	#lastCaptionStatusKey = "";
	#activeSince = 0;
	#watchdogTimer = null;
	#chatTimer = null;
	#signalTimer = null;
	#peers = new Set();
	#closedSeen = false;
	#lastSignalKey = "";
	#lastSignalAt = 0;

	init(config, ipcRenderer, doc = globalThis.document, env = globalThis) {
		if (!config?.recorder?.enabled) {
			console.debug("[CaptionRecorder] Disabled");
			return;
		}
		this.#ipc = ipcRenderer;
		this.#doc = doc;
		this.#captureChat = config.recorder.captureMeetingChat !== false;
		this.#splitOnName = config.recorder.splitOnNameChange === true;
		this.#patchPeerConnection(env);
		ipcRenderer.on("plugin:recorder:command", (_event, command) => this.#onCommand(command));
		// Tell main this renderer exists. If a recording is running (a pop-out
		// window opened, or the page navigated) main answers with a start command.
		ipcRenderer.send("plugin:recorder:register");
		this.#signalTimer = setInterval(() => this.reportSignal(), SIGNAL_MS);
		console.info("[CaptionRecorder] Ready");
	}

	// Track this page's peer connections: a connected one is the strongest sign
	// a call is live in this window, a closed one is evidence it ended.
	#patchPeerConnection(env) {
		const Orig = env.RTCPeerConnection;
		if (!Orig) return;
		const peers = this.#peers;
		const onState = (pc) => {
			if (CLOSED_STATES.has(pc.connectionState)) {
				this.#closedSeen = true;
				if (pc.connectionState !== "disconnected") peers.delete(pc);
				this.reportSignal();
			}
		};
		function PatchedRTC(...args) {
			const pc = new Orig(...args);
			peers.add(pc);
			pc.addEventListener("connectionstatechange", () => onState(pc));
			return pc;
		}
		PatchedRTC.prototype = Orig.prototype;
		Object.setPrototypeOf(PatchedRTC, Orig);
		env.RTCPeerConnection = PatchedRTC;
	}

	/**
	 * Report whether a call is live in THIS window. Sent on change and as a
	 * heartbeat; main turns the reports of every window into one call state.
	 * Exposed for tests.
	 */
	reportSignal(now = Date.now()) {
		if (!this.#ipc) return;
		let connected = 0;
		for (const pc of this.#peers) if (pc.connectionState === "connected") connected++;
		const inCall = anyVisible(this.#doc, MEETING_SELECTORS) && anyVisible(this.#doc, ROSTER_SELECTORS);
		const closed = this.#closedSeen;
		this.#closedSeen = false;
		const key = `${inCall}|${connected}|${closed}`;
		if (key === this.#lastSignalKey && now - this.#lastSignalAt < SIGNAL_HEARTBEAT_MS) return;
		this.#lastSignalKey = key;
		this.#lastSignalAt = now;
		this.#ipc.send("plugin:recorder:call-signal", { inCall, connected, closed });
	}

	/** Stop all timers and observers (used by tests). */
	dispose() {
		this.#teardown();
		clearInterval(this.#signalTimer);
		this.#signalTimer = null;
	}

	#onCommand(command) {
		if (command?.action === "start") this.#begin(command);
		else if (command?.action === "stop") this.#end();
	}

	#begin({ resume }) {
		if (this.#active) this.#teardown();
		this.#active = true;
		this.#activeSince = Date.now();
		this.#sentRows.clear();
		this.#chatState.clear();
		this.#meetingThreadId = "";
		this.#pageThreadId = "";
		this.#lastTargetStatus = "";
		this.#warnedNoCaptions = false;
		this.#enableTries = 0;
		this.#enableAt = 0;
		this.#enableClicked = false;
		this.#lastCaptionStatusKey = "";
		this.#lastStageEvidence = "";
		this.#lastStageView = "unknown"; // main clears its copy on every start
		this.#calendarTriedAt = 0;
		this.#selfNameSent = false;

		// A second recording on this page must not scrape the previous meeting's
		// still-visible captions; a resume after reload must keep capturing.
		const seedExisting = this.#hasRecordedBefore && !resume;
		this.#hasRecordedBefore = true;
		this.#attachObserver(seedExisting);
		this.#watchdogTimer = setInterval(() => this.#watchdogTick(), WATCHDOG_MS);
		this.#chatTimer = setInterval(() => {
			this.scanThread();
			this.scanChat();
		}, CHAT_SCAN_MS);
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
		this.#lastStageView = "unknown";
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
			// Main marks these as already seen, so the previous meeting's leftovers are not captured.
			const rows = readCaptionRows(root);
			for (const r of rows) this.#sentRows.add(`${r.author}\u0000${r.text}`);
			this.#ipc.send("plugin:recorder:captions", { seed: true, rows });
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
		if (!root && Date.now() - this.#activeSince > 12000) this.#tryEnableCaptions();
		this.#reportCaptionStatus(Boolean(root));
		this.#reportMeta();
	}

	// Tells main whether this page shows a Live Captions panel and whether it tried to turn captions on, so the
	// caption watchdog's warning can say what is wrong. Sent on change only.
	#reportCaptionStatus(panelFound) {
		const key = `${panelFound}|${this.#enableTries > 0}|${this.#enableClicked}`;
		if (key === this.#lastCaptionStatusKey) return;
		this.#lastCaptionStatusKey = key;
		this.#ipc.send("plugin:recorder:caption-status", { panelFound, enableTried: this.#enableTries > 0, enableClicked: this.#enableClicked });
	}

	// Best effort, only while a call is on screen and the captions panel is missing: open the call's More menu and click
	// "turn on live captions". At most ENABLE_MAX_TRIES per recording, ENABLE_RETRY_MS apart. UNVERIFIED against a
	// live client; every step is optional and a miss changes nothing.
	async #tryEnableCaptions() {
		const now = Date.now();
		if (this.#enabling || this.#enableTries >= ENABLE_MAX_TRIES || now - this.#enableAt < ENABLE_RETRY_MS) return;
		if (!anyVisible(this.#doc, MEETING_SELECTORS)) return;
		this.#enabling = true;
		this.#enableTries++;
		this.#enableAt = now;
		const settle = () => new Promise((resolve) => setTimeout(resolve, MENU_SETTLE_MS));
		try {
			let item = findCaptionToggle(this.#doc);
			if (!item) {
				const more = findFirst(this.#doc, sel.list("captionMore"));
				if (!more || !isElementVisible(more)) return;
				more.click();
				await settle();
				item = findCaptionToggle(this.#doc);
				if (!item) {
					findFirst(this.#doc, sel.list("captionLanguageMenu"))?.click();
					await settle();
					item = findCaptionToggle(this.#doc);
				}
			}
			if (item) {
				item.click();
				this.#enableClicked = true;
				console.info("[CaptionRecorder] Asked Teams to turn Live Captions on");
			} else {
				this.#doc.dispatchEvent?.(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); // close the menu we opened
				console.debug("[CaptionRecorder] Live Captions menu item not found");
			}
		} catch {
			// a changed menu must never break the recorder
		} finally {
			this.#enabling = false;
		}
	}

	/** Read the caption rows and send the ones that changed. Exposed for tests. */
	extract() {
		if (!this.#active) return;
		const rows = [];
		// Only the captions container: never a chat pane, whatever else is on screen.
		const root = findFirst(this.#doc, ROOT_SELECTORS);
		if (!root) return;
		for (const row of readCaptionRows(root)) {
			const key = `${row.author}\u0000${row.text}`;
			if (this.#sentRows.has(key)) continue; // unchanged since last send
			if (this.#sentRows.size > 10000) this.#sentRows.clear();
			this.#sentRows.add(key);
			rows.push(row);
		}
		if (rows.length > 0) this.#ipc.send("plugin:recorder:captions", { rows });
	}

	/**
	 * Meeting chat. Bound to the CALL, not to whichever chat is on screen: only
	 * message bodies inside the call surface count, and once the call's thread id
	 * is known only that thread. Opening another chat mid-call changes nothing.
	 * Exposed for tests.
	 */
	scanChat() {
		if (!this.#active || !this.#captureChat) return;
		const bodies = meetingChatBodies(this.#doc, this.#meetingThreadId);
		if (bodies.length === 0) {
			this.#reportTarget(this.#meetingThreadId ? "waiting" : "no-chat-pane");
			return;
		}
		const messages = [];
		for (const bodyEl of bodies) {
			const m = parseChatMessage(bodyEl, this.#doc);
			if (!m) continue;
			if (!this.#meetingThreadId && m.threadId) this.#meetingThreadId = m.threadId;
			const known = this.#chatState.get(m.id);
			const fingerprint = `${m.text}|${m.edited}|${m.deleted}`;
			if (known === fingerprint) continue;
			this.#chatState.set(m.id, fingerprint);
			messages.push({ ...m, revision: known !== undefined });
		}
		this.#reportTarget("capturing");
		if (messages.length > 0) this.#ipc.send("plugin:recorder:chat", { messages, threadId: this.#meetingThreadId });
	}

	/**
	 * The call's meeting chat thread id from the page itself (callThread.js), for when no chat message has been read yet or chat capture
	 * is off. Sent once per change, and only a 19:meeting_ id. Never throws. Exposed for tests.
	 */
	scanThread() {
		if (!this.#active) return;
		try {
			const stage = STAGE_SELECTORS.map((s) => queryOne(this.#doc, s)).find((el) => el && isElementVisible(el));
			const surface = stage ? callSurfaceOf(stage.parentElement ?? stage) : null;
			const id = findCallThreadId(this.#doc, { surface, meetingName: this.#meetingName });
			if (!id || id === this.#pageThreadId || id === this.#meetingThreadId) return;
			this.#pageThreadId = id; // does not bind the chat reader: a wrong guess must never hide the real chat
			this.#ipc.send("plugin:recorder:target-status", { status: this.#lastTargetStatus || "no-chat-pane", threadId: id });
		} catch {
			// best effort
		}
	}

	#reportTarget(status) {
		if (status === this.#lastTargetStatus) return;
		this.#lastTargetStatus = status;
		this.#ipc.send("plugin:recorder:target-status", { status, threadId: this.#meetingThreadId });
	}

	// recorder.splitOnNameChange: report a new meeting name once it has been read twice in a row, so a title that flickers while
	// Teams re-renders does not cut the recording. The main process decides whether the change is a split (naming.js).
	#watchNameChange(meta) {
		const name = detectMeetingName(this.#doc, this.#meetingThreadId);
		if (!name || name === this.#meetingName) {
			this.#pendingName = "";
		} else if (name === this.#pendingName) {
			this.#meetingName = name;
			this.#pendingName = "";
			meta.meetingName = name;
		} else {
			this.#pendingName = name;
		}
	}

	#reportMeta() {
		const meta = {};
		if (!this.#meetingName) {
			const name = detectMeetingName(this.#doc, this.#meetingThreadId);
			if (name) {
				this.#meetingName = name;
				meta.meetingName = name;
			} else if (Date.now() - this.#calendarTriedAt > 60000) {
				// Joined from Calendar or a call link: the page title never names the meeting. Ask the calendar, once a minute.
				this.#calendarTriedAt = Date.now();
				meetingNameFromCalendar(this.#activeSince).then((n) => {
					if (n && this.#active && !this.#meetingName) {
						this.#meetingName = n;
						this.#ipc.send("plugin:recorder:meta", { meetingName: n });
					} else if (!n && this.#active && !this.#selfNameSent) {
						// No calendar event: an ad-hoc call. Tell main who "me" is so it can name the call after the others.
						this.#selfNameSent = true;
						selfNameFromGraph().then((self) => self && this.#ipc.send("plugin:recorder:meta", { selfName: self }));
					}
				});
			}
		} else if (this.#splitOnName) {
			this.#watchNameChange(meta);
		}
		const stage = findStageRect(this.#doc);
		const key = stage ? `${stage.x},${stage.y},${stage.width},${stage.height}` : "";
		if (key !== this.#lastStageKey) {
			this.#lastStageKey = key;
			meta.stageRect = stage;
		}
		// recorder.screenshotsSkipCameras: what the stage shows. Only while in a call; "unknown" otherwise. Sent on change only.
		let view = "unknown";
		let evidence = null;
		try {
			if (anyVisible(this.#doc, MEETING_SELECTORS)) {
				const r = classifyStage(this.#doc);
				view = r.view;
				evidence = r.evidence;
			}
		} catch {
			view = "unknown";
			evidence = null;
		}
		// Counts only; sent with the view whenever either changes.
		const evKey = evidence ? JSON.stringify(evidence) : "";
		if (view !== this.#lastStageView || evKey !== this.#lastStageEvidence) {
			this.#lastStageView = view;
			this.#lastStageEvidence = evKey;
			meta.stageView = view;
			meta.stageEvidence = evidence;
		}
		if (Object.keys(meta).length > 0) this.#ipc.send("plugin:recorder:meta", meta);
	}
}

const instance = new CaptionRecorder();
module.exports = instance;
// Pure helpers, exported for unit tests.
module.exports.helpers = {
	readCaptionRows,
	parseChatMessage,
	queryAll,
	queryOne,
	isElementVisible,
	CHAT_MSG_SEL,
	findThreadId,
	inCallSurface,
	meetingChatBodies,
	detectMeetingName,
	pickCalendarEvent,
	meetingNameFromChatList,
	normalizeMeetingName,
	findFirst,
	findCaptionToggle,
	findStageRect,
	anyVisible,
	ROOT_SELECTORS,
	MEETING_SELECTORS,
	ROSTER_SELECTORS,
};
