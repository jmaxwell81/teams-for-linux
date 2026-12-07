// Moving one item of a list, shared by the queue cards' Up/Down buttons and drag-and-drop.
// Plain script in the settings window; also loadable from tests.
"use strict";

/** A copy of `list` with the item at `from` moved to index `to` (both clamped to the list). */
function moveItem(list, from, to) {
  const out = [...list];
  if (from < 0 || from >= out.length) return out;
  const at = Math.max(0, Math.min(out.length - 1, to));
  out.splice(at, 0, out.splice(from, 1)[0]);
  return out;
}

if (typeof module !== "undefined") module.exports = { moveItem };
