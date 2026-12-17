"use strict";

const { GROUPS } = require("./renderer/selectors");

/**
 * The script run in the main world of a Teams window (webContents.executeJavaScript) to put `text` in the open chat's compose
 * box. It focuses the box and types the text with the editor's own insert commands, so the editor sees real input events. It
 * never presses Enter or a send button. Resolves { ok: true } or { ok: false, reason } ("no-compose" | "not-inserted").
 * The text travels as a JSON string literal, never spliced into code. UNVERIFIED against a live Teams client: the selectors may need a fix in renderer/selectors.js (composeBox).
 * @param {string} text
 */
function buildInsertScript(text) {
  const selectors = JSON.stringify(GROUPS.composeBox.selectors);
  return `(() => {
  const text = ${JSON.stringify(String(text))};
  const visible = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const boxes = ${selectors}.flatMap((s) => [...document.querySelectorAll(s)]).filter((e) => visible(e) && !e.closest('[aria-label="Canvas"]'));
  const box = boxes[0];
  if (!box) return { ok: false, reason: "no-compose" };
  box.focus();
  const sel = getSelection();
  const range = document.createRange();
  range.selectNodeContents(box);
  range.collapse(false);
  sel.removeAllRanges();
  sel.addRange(range);
  const before = box.textContent.length;
  const lines = text.split("\\n");
  lines.forEach((line, i) => {
    if (i > 0) document.execCommand("insertLineBreak");
    if (line) document.execCommand("insertText", false, line);
  });
  return { ok: box.textContent.length > before, reason: "not-inserted" };
})()`;
}

module.exports = { buildInsertScript };
