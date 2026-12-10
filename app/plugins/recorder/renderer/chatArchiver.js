"use strict";

/**
 * Chat Archiver (renderer side of "Archive this chat")
 *
 * Ported and finished from the Teams Meeting Documenter's chat archive mode.
 * The original captured whatever the user scrolled past by hand; this one
 * scrolls the open chat back itself, in steps, over Teams' virtualised message
 * list, until the range start has been passed or the top of the history is
 * reached, and sends each new message to the main process (app/plugins/recorder/
 * chatArchive.js), which writes the files.
 *
 * Identity, not "whatever is visible": the archive is bound to ONE conversation
 * by its thread id (19:...@thread.v2 / @unq.gbl.spaces), taken when the user
 * starts it, and only reads message bodies inside the pane that belongs to that
 * thread. It never touches the meeting recorder's state, so both can run at once.
 *
 * Message text, names and thread ids are never logged.
 */

const { helpers } = require("./captionRecorder");

const { parseChatMessage, queryAll, queryOne, isElementVisible, findThreadId, CHAT_MSG_SEL } = helpers;

const PANE_SELECTORS = [
	'[data-tid="message-pane-list-viewport"]',
	'[data-tid="message-pane-list-runway"]',
	'[data-tid="message-pane-body"]',
	'[data-tid="message-pane-layout"]',
	'[data-tid="chat-pane-list"]',
	'[role="log"]',
];
const TITLE_SELECTORS = [
	'[data-tid="chat-title"]',
	'[data-tid="chat-header-title"]',
	'[data-tid="chatHeaderTitle"]',
	'[data-tid="thread-header-title"]',
	'[data-tid="right-side-panel-header-title"]',
	'[data-tid="chat-header"] h1',
	'[data-tid="chat-header"] h2',
];
const THREAD_RE = /19:[^/?#&"\s]+@(?:thread\.(?:v2|tacv2|skype)|unq\.gbl\.spaces)/;

const SCROLL_FRACTION = 0.8;
const SETTLE_MS = 600;
const TOP_CONFIRM_POLLS = 3;
const MAX_STEPS = 5000;

/** The thread id of the chat on screen: the URL first (stable), else the pane's own. */
function currentThreadId(doc, pane) {
	try {
		const m = THREAD_RE.exec(decodeURIComponent(String(doc.location?.href ?? "")));
		if (m) return m[0];
	} catch {
		// exotic href
	}
	const body = pane ? queryOne(pane, CHAT_MSG_SEL) : null;
	return (body ? findThreadId(body, doc) : "") || threadIdFromChatList(doc);
}

// Live Teams keeps neither the URL nor the message DOM tied to the thread; only the chat list does. The open chat
// is the list entry whose title is the header's title (the list marks no selection).
function threadIdFromChatList(doc) {
	const title = chatTitle(doc);
	if (!title) return "";
	for (const el of queryAll(doc, '[id^="title-chat-list-item_"]')) {
		if (el.textContent.replaceAll(/\s+/g, " ").trim() !== title) continue;
		const id = el.id.slice("title-chat-list-item_".length); // 19:...@thread.v2, or 48:notes for the self chat
		if (id) return id;
	}
	return "";
}

function chatTitle(doc) {
	for (const sel of TITLE_SELECTORS) {
		const el = queryOne(doc, sel);
		const t = el && (el.getAttribute("aria-label") || el.textContent || "").trim();
		if (t) return t.replaceAll(/\s+/g, " ").slice(0, 120);
	}
	return "";
}

/** The message pane showing the most messages (the open chat), or null. */
function findPane(doc) {
	let best = null;
	let bestCount = 0;
	for (const sel of PANE_SELECTORS) {
		for (const el of queryAll(doc, sel)) {
			if (!isElementVisible(el)) continue;
			const count = queryAll(el, CHAT_MSG_SEL).length;
			if (count > bestCount) {
				best = el;
				bestCount = count;
			}
		}
	}
	return best;
}

/** The element that actually scrolls: the pane or the descendant with the most to scroll. */
function findScroller(pane) {
	let best = pane;
	let bestRoom = (pane.scrollHeight || 0) - (pane.clientHeight || 0);
	for (const el of queryAll(pane, "*")) {
		const room = (el.scrollHeight || 0) - (el.clientHeight || 0);
		if (room > bestRoom) {
			best = el;
			bestRoom = room;
		}
	}
	return best;
}

/**
 * Scroll back through a virtualised list, collecting messages.
 *
 * @param {object} o
 * @param {() => object[]} o.getMessages - parsed messages mounted right now (this thread only)
 * @param {{scrollTop: number, clientHeight: number}} o.scroller
 * @param {number|null|(() => number|null)} o.sinceMs - stop once a message older than this has been seen (may change mid-run)
 * @param {(ms: number) => Promise<void>} o.wait
 * @param {(messages: object[]) => void} o.onBatch - NEW messages only
 * @param {(p: {captured: number}) => void} [o.onProgress]
 * @param {() => boolean} [o.isCancelled]
 * @returns {Promise<{reason: string, reachedTop: boolean, captured: number}>}
 */
async function scrollAndCollect({ getMessages, scroller, sinceMs, wait, onBatch, onProgress = () => {}, isCancelled = () => false, maxSteps = MAX_STEPS }) {
	const seen = new Set();
	let oldest = Infinity;
	const collect = () => {
		const fresh = [];
		for (const m of getMessages()) {
			if (seen.has(m.id)) continue;
			seen.add(m.id);
			fresh.push(m);
			if (m.ts != null && m.ts < oldest) oldest = m.ts;
		}
		if (fresh.length > 0) {
			onBatch(fresh);
			onProgress({ captured: seen.size });
		}
		return fresh.length;
	};

	collect();
	for (let step = 0; step < maxSteps; step++) {
		if (isCancelled()) return { reason: "cancelled", reachedTop: false, captured: seen.size };
		const since = typeof sinceMs === "function" ? sinceMs() : sinceMs;
		if (since != null && oldest < since) return { reason: "range-start-passed", reachedTop: false, captured: seen.size };

		scroller.scrollTop = Math.max(0, scroller.scrollTop - scroller.clientHeight * SCROLL_FRACTION);
		await wait(SETTLE_MS);
		let added = collect();

		if (added === 0 && scroller.scrollTop <= 0) {
			// At the top with nothing new: Teams may still be loading older history, so poll a few times.
			for (let i = 0; i < TOP_CONFIRM_POLLS && added === 0; i++) {
				await wait(SETTLE_MS);
				if (isCancelled()) return { reason: "cancelled", reachedTop: false, captured: seen.size };
				added = collect();
			}
			if (added === 0) return { reason: "top-reached", reachedTop: true, captured: seen.size };
		}
	}
	return { reason: "step-limit", reachedTop: false, captured: seen.size };
}

/** Parsed messages mounted in the pane right now; one that belongs to another thread (the user switched chats) is left out. */
function paneMessages(doc, pane, threadId) {
	const mine = [];
	for (const body of queryAll(pane, CHAT_MSG_SEL)) {
		const m = parseChatMessage(body, doc);
		if (!m) continue;
		if (threadId && m.threadId && m.threadId !== threadId) continue;
		mine.push(m);
	}
	return mine;
}

class ChatArchiver {
	#pulling = false;
	#ipc = null;
	#doc = null;
	#running = false;
	#cancelled = false;
	#sinceMs = null;

	init(config, ipcRenderer, doc = globalThis.document) {
		// Always listens: main only sends commands while recorder.enabled, which can change live.
		this.#ipc = ipcRenderer;
		this.#doc = doc;
		// "Pull chat" from the live panel: read the open chat now, back to the recording's start.
		ipcRenderer.on("plugin:recorder:command", (_event, command) => {
			if (command?.action === "pull-chat") this.#pull(command);
		});
		ipcRenderer.on("plugin:recorder:archive-command", (_event, command) => {
			if (command?.action === "start") this.#run(command);
			else if (command?.action === "cancel") this.#cancelled = true;
			else if (command?.action === "since") this.#sinceMs = Number.isFinite(command.sinceMs) ? command.sinceMs : null;
		});
	}

	async #pull({ sinceMs }) {
		if (this.#pulling) return;
		this.#pulling = true;
		let result = { reason: "error", captured: 0 };
		let scroller = null;
		try {
			const pane = findPane(this.#doc);
			if (!pane) {
				result = { reason: "no-chat-open", captured: 0 };
				return;
			}
			const threadId = currentThreadId(this.#doc, pane);
			scroller = findScroller(pane);
			const done = await scrollAndCollect({
				getMessages: () => paneMessages(this.#doc, pane, threadId),
				scroller,
				sinceMs: Number.isFinite(sinceMs) ? sinceMs : null,
				wait: (ms) => new Promise((r) => setTimeout(r, ms)),
				onBatch: (messages) => this.#ipc.send("plugin:recorder:chat", { messages, threadId, pulled: true }),
			});
			result = { reason: done.reason, captured: done.captured };
		} catch (error) {
			console.warn("[ChatArchiver] Pull stopped by an error:", error.message);
		} finally {
			if (scroller) scroller.scrollTop = scroller.scrollHeight; // leave the chat at the newest message
			this.#pulling = false;
			this.#ipc.send("plugin:recorder:chat-pull-done", result);
		}
	}

	async #run({ sinceMs }) {
		if (this.#running) return;
		this.#running = true;
		this.#cancelled = false;
		this.#sinceMs = Number.isFinite(sinceMs) ? sinceMs : null;
		let result = { reason: "error", reachedTop: false, captured: 0 };
		let threadId = "";
		let title = "";
		try {
			const pane = findPane(this.#doc);
			if (!pane) {
				result = { reason: "no-chat-open", reachedTop: false, captured: 0 };
				return;
			}
			// Bound at the moment the user asked: this thread, whatever is opened later.
			threadId = currentThreadId(this.#doc, pane);
			title = chatTitle(this.#doc);
			this.#ipc.send("plugin:recorder:archive-start", { threadId, title });
			const scroller = findScroller(pane);
			result = await scrollAndCollect({
				getMessages: () => paneMessages(this.#doc, pane, threadId),
				scroller,
				sinceMs: () => this.#sinceMs,
				wait: (ms) => new Promise((r) => setTimeout(r, ms)),
				onBatch: (messages) => this.#ipc.send("plugin:recorder:archive-batch", { messages, threadId }),
				onProgress: (p) => this.#ipc.send("plugin:recorder:archive-progress", p),
				isCancelled: () => this.#cancelled,
			});
		} catch (error) {
			console.warn("[ChatArchiver] Stopped by an error:", error.message);
			result = { ...result, reason: "error" };
		} finally {
			this.#running = false;
			// Always report: main saves what was captured, however it ended.
			this.#ipc.send("plugin:recorder:archive-done", { ...result, threadId, title });
		}
	}
}

module.exports = new ChatArchiver();
module.exports.helpers = { scrollAndCollect, findPane, findScroller, currentThreadId, chatTitle };
