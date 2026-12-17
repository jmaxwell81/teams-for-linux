"use strict";

// command.teams.chat from Outlook II: open a 1:1 chat with `to`, prefill the compose box, optionally send.
// A peer app triggers a write action here, so every gate is checked before anything touches the Teams page.

const ALLOWED_ORIGIN = "outlook-ii";
const MAX_TEXT = 2000;
const MAX_PER_HOUR = 10;
const DUPLICATE_MS = 10 * 60 * 1000;
const EMAIL = /^[^\s@<>(),;:"\\]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/;

/** The validated command, or { reason }. Never includes message text in the reason. */
function parseChatCommand(d, allow) {
  if (allow !== true) return { reason: "appbus.allowChatCommands is off" };
  if (!d || typeof d !== "object") return { reason: "data must be an object" };
  if (typeof d.to !== "string" || d.to.length > 254 || !EMAIL.test(d.to)) return { reason: "invalid recipient" };
  if (typeof d.text !== "string" || d.text.trim() === "" || d.text.length > MAX_TEXT) return { reason: "text empty or too long" };
  if (d.url !== undefined && (typeof d.url !== "string" || !d.url.startsWith("https://") || /\s/.test(d.url))) return { reason: "url must start with https://" };
  if (d.send !== undefined && typeof d.send !== "boolean") return { reason: "send must be a boolean" };
  const text = d.url && !d.text.includes(d.url) ? `${d.text.trim()}\n${d.url}` : d.text.trim();
  return { to: d.to, text, send: d.send === true };
}

/** Teams' own deep link: users and message prefill the compose box of a 1:1 chat. */
const chatDeepLink = (to, text) => `https://teams.microsoft.com/l/chat/0/0?users=${encodeURIComponent(to)}&message=${encodeURIComponent(text)}`;

/**
 * UNVERIFIED: no Send button selector exists elsewhere in this repo and none was checked against a live Teams client.
 * Runs in the page; returns true when a button was clicked. Keep every guess here so one edit fixes it.
 */
const SEND_SELECTORS = ['button[data-tid="newMessageCommands-send"]', 'button[aria-label^="Send" i]', '[data-tid="send-message-button"]'];
const SEND_SCRIPT = `(() => { for (const s of ${JSON.stringify(SEND_SELECTORS)}) { const b = document.querySelector(s); if (b && !b.disabled) { b.click(); return true; } } return false; })()`;

/**
 * The one place that validates, rate limits, navigates and sends. Both entry points call it: AppBus (fromEvent) and MCP
 * (send). Resolves { ok, sent, note } or { ok: false, message }; never rejects. Logs reasons, never message text.
 * @param {object} o
 * @param {() => boolean} o.allowed - reads appbus.allowChatCommands live
 * @param {() => Electron.WebContents|null} o.getTeams
 * @param {(url: string) => Promise<boolean>} o.open - navigate the Teams view to the deep link
 * @param {object} o.log
 */
function createChatCommandHandler({ allowed, getTeams, open, log, now = Date.now, delay = (ms) => new Promise((r) => setTimeout(r, ms)), sendDelayMs = 2500 }) {
  const stamps = [];
  const seen = new Map();
  const refuse = (message) => (log.warn("[appbus] chat command dropped", { reason: message }), { ok: false, message });
  async function send(data) {
    const cmd = parseChatCommand(data, allowed());
    if (cmd.reason) return refuse(cmd.reason);
    const t = now();
    while (stamps.length && t - stamps[0] > 3600000) stamps.shift();
    for (const [k, at] of seen) if (t - at > DUPLICATE_MS) seen.delete(k);
    const key = `${cmd.to.toLowerCase()}\n${cmd.text}`;
    if (seen.has(key)) return refuse("duplicate of a message sent in the last 10 minutes");
    if (stamps.length >= MAX_PER_HOUR) return refuse(`rate limit: ${MAX_PER_HOUR} per hour`);
    stamps.push(t);
    seen.set(key, t);
    try {
      if (!(await open(chatDeepLink(cmd.to, cmd.text)))) return { ok: false, message: "Teams is not open" };
      if (!cmd.send) return { ok: true, sent: false, note: "message is in the compose box, not sent" };
      await delay(sendDelayMs); // the compose box fills after the route lands
      const wc = getTeams();
      const clicked = wc && !wc.isDestroyed() ? await wc.executeJavaScript(SEND_SCRIPT) : false;
      if (clicked) return { ok: true, sent: true, note: "" };
      log.warn("[appbus] chat command: send button not found");
      return { ok: true, sent: false, note: "send was requested but the Send button was not found; the message is left in the compose box" };
    } catch (error) {
      log.warn("[appbus] chat command failed", { message: error.message });
      return { ok: false, message: "could not open the chat" };
    }
  }
  /** AppBus entry: only an outlook-ii command.teams.chat event that passed ingress. */
  async function fromEvent(event) {
    if (event?.type !== "command.teams.chat") return null;
    if (event.origin !== ALLOWED_ORIGIN) return refuse("origin not allowed");
    return send(event.data);
  }
  return { send, fromEvent };
}

module.exports = { parseChatCommand, chatDeepLink, createChatCommandHandler, SEND_SELECTORS, MAX_TEXT, MAX_PER_HOUR };
