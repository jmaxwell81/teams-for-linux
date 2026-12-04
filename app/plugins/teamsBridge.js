"use strict";

const CLIPBOARD_RESTORE_MS = 400;

/**
 * The few things a plugin may do to the Teams page, all behind permissions in context.js:
 * paste into the compose box (never sends), open search with text (never submits), focus.
 * Used by the ctx.teams API and by the built-in ServiceNow plugin.
 */
function createTeamsBridge({ getTeams, clipboard, delay = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const live = () => {
    const wc = getTeams();
    return wc && !wc.isDestroyed() ? wc : null;
  };
  const snapshot = () => clipboard.snapshot();
  const restore = (previous) => setTimeout(() => previous.then((p) => (p.text || p.html ? clipboard.write(p) : null)).catch(() => {}), CLIPBOARD_RESTORE_MS);
  return {
    /** @param {{text: string, html?: string}} payload */
    async paste({ text, html }) {
      const teams = live();
      if (!teams || typeof text !== "string" || text === "") return false;
      const previous = snapshot();
      await previous;
      await clipboard.write({ text, html });
      // Focus goes back to the Teams page, whose compose box still holds the caret; paste never presses Enter.
      teams.focus();
      teams.paste();
      restore(previous);
      return true;
    },
    async search(text) {
      const teams = live();
      if (!/^[\w .@-]{1,100}$/.test(text) || !teams) return false;
      const previous = snapshot();
      teams.focus();
      // Ctrl+E is Teams' "search" shortcut. Only pasted, never submitted.
      teams.sendInputEvent({ type: "keyDown", keyCode: "E", modifiers: ["control"] });
      teams.sendInputEvent({ type: "keyUp", keyCode: "E", modifiers: ["control"] });
      await delay(300);
      await previous;
      await clipboard.writeText(text);
      teams.paste();
      restore(previous);
      return true;
    },
    focus() {
      const teams = live();
      if (!teams) return false;
      teams.focus();
      return true;
    },
  };
}

module.exports = { createTeamsBridge };
