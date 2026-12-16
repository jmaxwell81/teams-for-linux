"use strict";

/**
 * A muted transcript icon at the top of the Teams window while the recorder is recording.
 * The recorder pushes `plugin:recorder:rec-state` ({recording, since}) on every state change and
 * when this script announces itself with `plugin:recorder:chat-button-ready`.
 */

const MARK = "data-teams2-rec";

class RecIndicator {

	init(config, ipcRenderer, doc = globalThis.document) {
		if (!doc?.body) return;
		ipcRenderer.on("plugin:recorder:rec-state", (_e, s) => this.#render(doc, s));
		const start = () => ipcRenderer.send("plugin:recorder:chat-button-ready");
		if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", start, { once: true });
		else start();
	}

	#render(doc, s) {
		doc.querySelector(`[${MARK}]`)?.remove();
		if (s?.recording !== true) return;
		// A small, muted transcript glyph (page with text lines): it reads as "a transcript is being kept", not as a recording alarm.
		const pill = doc.createElement("div");
		pill.setAttribute(MARK, "");
		pill.setAttribute("role", "status");
		pill.setAttribute("aria-label", "Transcript is being saved");
		pill.title = "Transcript is being saved";
		pill.style.cssText = "position:fixed;top:8px;right:140px;z-index:2147483647;width:16px;height:16px;opacity:.45;pointer-events:none";
		// Built from nodes: Teams' TrustedHTML policy refuses innerHTML on its page.
		const ns = "http://www.w3.org/2000/svg";
		const svg = doc.createElementNS(ns, "svg");
		for (const [k, v] of Object.entries({ viewBox: "0 0 16 16", width: "16", height: "16", fill: "none", stroke: "currentColor", "stroke-width": "1.2", "stroke-linecap": "round", "stroke-linejoin": "round" })) svg.setAttribute(k, v);
		for (const d of ["M3.5 1.5h6l3 3v10h-9z", "M9.5 1.5v3h3M5.5 8h5M5.5 10.5h5M5.5 13h3"]) {
			const path = doc.createElementNS(ns, "path");
			path.setAttribute("d", d);
			svg.append(path);
		}
		pill.append(svg);
		pill.style.color = "currentColor";
		doc.body.append(pill);
	}
}

module.exports = new RecIndicator();
