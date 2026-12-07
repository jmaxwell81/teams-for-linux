"use strict";

/**
 * "Save chat" button in the Teams chat view.
 *
 * Injects a small control next to the chat header actions (falling back to a
 * floating button at the top right of the message pane) with a menu: Today /
 * This week / All, and Cancel while it runs. It only asks the main process to
 * run the existing chat archive ("Archive this chat", see chatArchiver.js and
 * app/plugins/recorder/chatArchive.js), so the output is the same transcript folder
 * as a meeting recording. Progress and the done state come back from main.
 *
 * Shown only in a chat or channel thread: never over a call surface (the call
 * chat belongs to the meeting recorder) and never in a meeting pop-out window.
 * Re-injected after Teams re-renders (debounced MutationObserver), never twice.
 *
 * Anchor verified against live Teams 2026-12-04: entity-header-toolbar. When none
 * matches, the floating fallback is used.
 */

const { helpers: caption } = require("./captionRecorder");
const { helpers: archiver } = require("./chatArchiver");

const MARK = "data-teams2-save-chat";
const MARK_SEL = `[${MARK}]`;
const DEBOUNCE_MS = 400;

const ANCHOR_SELECTORS = [
	'[data-tid="entity-header-toolbar"]',
	'[data-tid="chat-header-actions"]',
	'[data-tid="thread-header-actions"]',
	'[data-tid="channel-header-actions"]',
	'[data-tid="chat-header"] [role="toolbar"]',
	'[data-tid="chat-title-bar"] [role="toolbar"]',
	'[data-tid="chat-header"] [data-tid*="actions" i]',
];
const POPOUT_RE = /pop-?out|meetup-join|\/calling\//i;
const OFF_TIP = "Recorder is off — enable in Teams II settings";
const RANGES = [["today", "Today"], ["week", "This week"], ["all", "All"]];

/**
 * Where the button goes right now.
 * @returns {{mode: "anchor", anchor: object} | {mode: "float", pane: object} | {mode: "none", reason: string}}
 */
function pickPlacement(doc, deps = {}) {
	const findPane = deps.findPane ?? archiver.findPane;
	const threadIdOf = deps.currentThreadId ?? archiver.currentThreadId;
	const inCall = deps.inCallSurface ?? caption.inCallSurface;
	const href = String(doc.location?.href ?? "");
	if (POPOUT_RE.test(href)) return { mode: "none", reason: "pop-out" };
	const pane = findPane(doc);
	if (!pane) return { mode: "none", reason: "no-chat" };
	if (inCall(pane)) return { mode: "none", reason: "call-surface" };
	if (!threadIdOf(doc, pane)) return { mode: "none", reason: "no-thread" };
	for (const sel of ANCHOR_SELECTORS) {
		const anchor = caption.queryOne(doc, sel);
		if (anchor && caption.isElementVisible(anchor)) return { mode: "anchor", anchor };
	}
	return { mode: "float", pane };
}

/** Whether the control is wanted at all: the setting is on and the page has told us its state. */
function wanted(state) {
	return state?.buttonEnabled !== false && state?.known === true;
}

/**
 * Make the page match: exactly one control, in the right place, or none.
 * Idempotent, so the MutationObserver it triggers settles at once.
 * @returns {object|null} the control element
 */
function sync(doc, state, { build, deps } = {}) {
	const existing = caption.queryAll(doc, MARK_SEL);
	const placement = wanted(state) ? pickPlacement(doc, deps) : { mode: "none", reason: "off" };
	if (placement.mode === "none") {
		for (const el of existing) el.remove();
		return null;
	}
	for (const extra of existing.slice(1)) extra.remove();
	let el = existing[0] ?? null;
	if (!el) el = build(doc);
	const host = placement.mode === "anchor" ? placement.anchor : doc.body;
	if (el.parentNode !== host) host.appendChild(el);
	el.setAttribute("data-placement", placement.mode);
	return el;
}

/** Position of the floating fallback: the top right of the message pane. */
function floatStyle(rect, innerWidth) {
	return { position: "fixed", top: `${Math.max(0, Math.round(rect.top) + 8)}px`, right: `${Math.max(0, Math.round(innerWidth - rect.right) + 8)}px`, zIndex: "2147483000" };
}

class ChatSaveButton {
	#ipc = null;
	#doc = null;
	#state = { known: false, recorderEnabled: false, buttonEnabled: true };
	#run = { phase: "idle", captured: 0, dir: "" };
	#timer = null;

	init(config, ipcRenderer, doc = globalThis.document) {
		if (!doc?.body) return;
		this.#ipc = ipcRenderer;
		this.#doc = doc;
		ipcRenderer.on("plugin:recorder:chat-button-config", (_e, cfg) => {
			this.#state = { known: true, recorderEnabled: cfg?.recorderEnabled === true, buttonEnabled: cfg?.buttonEnabled !== false };
			this.#schedule(0);
		});
		ipcRenderer.on("plugin:recorder:chat-save-state", (_e, s) => {
			this.#run = { phase: String(s?.phase ?? "idle"), captured: Number(s?.captured) || 0, dir: s?.dir ? "yes" : "", count: Number(s?.count) || 0, message: String(s?.message ?? "") };
			this.#render();
		});
		const start = () => {
			new MutationObserver(() => this.#schedule(DEBOUNCE_MS)).observe(doc.body, { childList: true, subtree: true });
			globalThis.addEventListener?.("resize", () => this.#schedule(DEBOUNCE_MS));
			ipcRenderer.send("plugin:recorder:chat-button-ready");
		};
		if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", start, { once: true });
		else start();
	}

	#schedule(ms) {
		clearTimeout(this.#timer);
		this.#timer = setTimeout(() => this.#sync(), ms);
	}

	#sync() {
		const el = sync(this.#doc, this.#state, { build: (doc) => this.#build(doc) });
		if (!el) return;
		if (el.getAttribute("data-placement") === "float") {
			const pane = archiver.findPane(this.#doc);
			if (pane) Object.assign(el.style, floatStyle(pane.getBoundingClientRect(), globalThis.innerWidth ?? 0));
		} else {
			el.style.position = "relative";
			el.style.top = el.style.right = "";
		}
		this.#render();
	}

	#build(doc) {
		const root = doc.createElement("div");
		root.setAttribute(MARK, "");
		Object.assign(root.style, { display: "inline-flex", alignItems: "center", gap: "6px", font: "12px system-ui, sans-serif", zIndex: "2147483000" });
		const button = doc.createElement("button");
		button.type = "button";
		button.setAttribute("data-role", "main");
		Object.assign(button.style, { cursor: "pointer", padding: "3px 10px", borderRadius: "4px", border: "1px solid #8886", background: "#2b2b2b", color: "#fff" });
		const menu = doc.createElement("div");
		menu.setAttribute("data-role", "menu");
		menu.hidden = true;
		Object.assign(menu.style, { position: "absolute", top: "100%", right: "0", background: "#2b2b2b", color: "#fff", border: "1px solid #8886", borderRadius: "6px", padding: "4px", minWidth: "170px", display: "flex", flexDirection: "column", gap: "2px" });
		const status = doc.createElement("span");
		status.setAttribute("data-role", "status");
		status.setAttribute("role", "status");
		status.addEventListener("click", () => {
			if (this.#state.recorderEnabled !== true) this.#ipc.send("plugin:recorder:chat-save-open", { action: "settings" });
			else if (this.#run.phase === "done") this.#ipc.send("plugin:recorder:chat-save-open", { action: "transcript" });
		});
		root.append(button, status, menu);
		button.addEventListener("click", () => this.#onMain(menu));
		doc.addEventListener("click", (e) => { if (!root.contains(e.target)) menu.hidden = true; });
		return root;
	}

	#onMain(menu) {
		if (this.#state.recorderEnabled !== true) {
			this.#ipc.send("plugin:recorder:chat-save-open", { action: "settings" });
			return;
		}
		if (this.#run.phase === "running") {
			this.#ipc.send("plugin:recorder:chat-save-cancel");
			return;
		}
		menu.hidden = !menu.hidden;
	}

	#item(doc, label, onClick) {
		const b = doc.createElement("button");
		b.type = "button";
		b.textContent = label;
		Object.assign(b.style, { all: "unset", cursor: "pointer", padding: "4px 8px", borderRadius: "4px" });
		b.addEventListener("click", onClick);
		return b;
	}

	#render() {
		const root = caption.queryOne(this.#doc, MARK_SEL);
		if (!root) return;
		const doc = this.#doc;
		const button = caption.queryOne(root, '[data-role="main"]');
		const menu = caption.queryOne(root, '[data-role="menu"]');
		const status = caption.queryOne(root, '[data-role="status"]');
		const on = this.#state.recorderEnabled === true;
		const { phase, captured, count, message } = this.#run;
		button.textContent = !on ? "Save chat" : phase === "running" ? "Cancel" : "Save chat ▾";
		button.title = on ? "Save this chat as a transcript" : OFF_TIP;
		button.setAttribute("aria-disabled", String(!on));
		button.style.opacity = on ? "1" : "0.55";
		status.textContent = phase === "running" ? `${captured} messages, scrolling...` : phase === "done" ? `Saved ${count} messages. Open` : phase === "failed" ? message : !on ? "Open settings" : "";
		status.style.cursor = phase === "done" || !on ? "pointer" : "";
		status.style.textDecoration = phase === "done" ? "underline" : "";
		status.title = phase === "done" ? "Open the saved transcript" : "";
		menu.replaceChildren();
		if (phase === "done") {
			menu.append(this.#item(doc, "Open transcript", () => this.#ipc.send("plugin:recorder:chat-save-open", { action: "transcript" })), this.#item(doc, "Show folder", () => this.#ipc.send("plugin:recorder:chat-save-open", { action: "folder" })));
		}
		for (const [range, label] of RANGES) menu.append(this.#item(doc, label, () => { menu.hidden = true; this.#ipc.send("plugin:recorder:chat-save", { range }); }));
		if (phase === "running") menu.hidden = true;
	}
}

module.exports = new ChatSaveButton();
module.exports.helpers = { pickPlacement, sync, wanted, floatStyle, ANCHOR_SELECTORS, MARK_SEL, OFF_TIP };
