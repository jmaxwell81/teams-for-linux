"use strict";

/**
 * Electron 44+ replaced the main-process clipboard (write({text, html}), readHTML) with the W3C Clipboard API
 * (write(ClipboardItem[]), read(), readText()). This adapter keeps the plugin code to three plain calls.
 */
function createClipboard({ clipboard, ClipboardItem }) {
  const blob = (type, data) => new Blob([data], { type });
  return {
    /** @param {{text: string, html?: string}} payload */
    async write({ text, html }) {
      const parts = { "text/plain": blob("text/plain", text ?? "") };
      if (html) parts["text/html"] = blob("text/html", html);
      await clipboard.write([new ClipboardItem(parts)]);
    },
    async writeText(text) {
      await clipboard.writeText(text);
    },
    /** What is on the clipboard now, to put back later. Never throws; empty when it cannot be read. */
    async snapshot() {
      try {
        const text = await clipboard.readText();
        let html = "";
        for (const item of await clipboard.read()) {
          if (item.types.includes("text/html")) html = await (await item.getType("text/html")).text();
        }
        return { text, html };
      } catch {
        return { text: "", html: "" };
      }
    },
  };
}

module.exports = { createClipboard };
