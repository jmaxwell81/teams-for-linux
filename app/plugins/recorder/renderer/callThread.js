"use strict";

/**
 * The call's meeting chat thread id WITHOUT needing a chat message (second source next to findThreadId in captionRecorder.js).
 * Best effort and UNVERIFIED against a live Teams (no call was running when it was written): every signal is a guess, so the
 * result is only ever a "19:meeting_...@thread.*" id, an ambiguous or missing signal gives "", and nothing here throws.
 * Other thread kinds (1:1 chats, group chats, channels) are ignored on purpose. Selectors: selectors.js.
 */
const sel = require("./selectors");

const MEETING_THREAD_RE = /19:meeting_[\w-]+@thread\.(?:v2|tacv2|skype)/;
const HINT_SELECTORS = sel.list("callThreadHint");
const CHAT_LIST_SELECTORS = sel.list("meetingChatListItem");
const MAX_SCAN = 200; // elements looked at per selector

function meetingThreadIn(value) {
	if (typeof value !== "string" || value.length > 4000) return "";
	let text = value;
	try {
		text = decodeURIComponent(value);
	} catch {
		// keep the raw text
	}
	return MEETING_THREAD_RE.exec(text)?.[0] ?? "";
}

function all(root, selector) {
	try {
		return Array.from(root.querySelectorAll(selector)).slice(0, MAX_SCAN);
	} catch {
		return [];
	}
}

function idsOfElement(el) {
	const out = [];
	try {
		const attrs = el.attrs ?? Object.fromEntries(Array.from(el.attributes ?? [], (a) => [a.name, a.value]));
		for (const v of Object.values(attrs)) out.push(meetingThreadIn(String(v)));
	} catch {
		// an odd element yields nothing
	}
	return out.filter(Boolean);
}

/** The one distinct id of a list, or "" when there are none or several (several chats on screen: cannot tell which is the call's). */
const unique = (ids) => (new Set(ids).size === 1 ? ids[0] : "");

/**
 * @param {object} doc - the page document
 * @param {{surface?: object|null, meetingName?: string}} [o] - `surface` is the call surface element (null: not in a call, so nothing is read from the page URL or the call);
 *   `meetingName` is the meeting's name, which picks its entry in the chat list
 * @returns {string} a 19:meeting_...@thread.* id, or ""
 */
function findCallThreadId(doc, { surface = null, meetingName = "" } = {}) {
	try {
		if (!surface) return "";
		// 1. attributes of elements inside the call surface
		const hinted = unique(HINT_SELECTORS.flatMap((s) => all(surface, s).flatMap(idsOfElement)));
		if (hinted) return hinted;
		// 2. the page URL, when the call opened as a conversation (/conversations/19:meeting_...)
		const url = doc?.location?.href ?? doc?.defaultView?.location?.href ?? "";
		const fromUrl = meetingThreadIn(String(url));
		if (fromUrl) return fromUrl;
		// 3. the chat list entry of the meeting chat whose name is the call's name (exactly one)
		const name = String(meetingName).trim().toLowerCase();
		if (name) {
			const named = CHAT_LIST_SELECTORS.flatMap((s) => all(doc, s)).filter((el) => String(el.textContent ?? "").toLowerCase().includes(name));
			return unique(named.map((el) => meetingThreadIn(String(el.getAttribute?.("id") ?? ""))).filter(Boolean));
		}
		return "";
	} catch {
		return "";
	}
}

module.exports = { findCallThreadId, meetingThreadIn, MEETING_THREAD_RE };
