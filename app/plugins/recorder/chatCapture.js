const { msToTimestamp } = require("./format");

const PULL_TIMEOUT_MS = 120000; // a long chat is scrolled back in steps
const CHAT_BACKSCROLL_CUTOFF_MS = 60000; // chat older than this before the recording began belongs to an earlier meeting

/**
 * Chat rows are deduped by message id; an edited or deleted message updates its row.
 * @param {object} m - the message from the page
 * @param {string} threadId
 * @param {boolean} pulled - it came from "Pull chat" rather than live capture
 * @param {{session: object, merger: object, chatIndex: Map<string, number>, scheduleCheckpoint: () => void}} ctx
 */
function ingestChat(m, threadId, pulled, { session, merger, chatIndex, scheduleCheckpoint }) {
  if (typeof m?.id !== "string" || typeof m.author !== "string") return;
  const ts = Number(m.ts);
  const start = session.startTime;
  const elapsed = Number.isFinite(ts) && ts > 0 ? ts - start : Date.now() - start;
  if (!pulled && elapsed < -CHAT_BACKSCROLL_CUTOFF_MS) return; // backscroll from before this recording
  const clamped = Math.max(0, elapsed);
  const entry = {
    elapsed: msToTimestamp(clamped),
    timestamp: clamped,
    author: m.author.slice(0, 200),
    text: String(m.text ?? "").slice(0, 20000),
    source: "chat",
    sentAt: Number.isFinite(ts) && ts > 0 ? ts : Date.now(), // wall clock, so a line can be placed in the day
    pulled: pulled || undefined,
    id: m.id.slice(0, 100),
    threadId: String(m.threadId || threadId || "").slice(0, 200),
    edited: m.edited === true,
    deleted: m.deleted === true,
    attachments: Array.isArray(m.attachments) ? m.attachments.map((a) => String(a).slice(0, 300)) : [],
    replyTo: m.replyTo ? String(m.replyTo).slice(0, 300) : undefined,
    reactions: Array.isArray(m.reactions) ? m.reactions.slice(0, 10).map((r) => String(r).slice(0, 100)) : undefined,
    images: Array.isArray(m.images) ? m.images : undefined,
  };
  const known = chatIndex.get(entry.id);
  if (known !== undefined) {
    // Same message again: record the edit or deletion in place, never a second line.
    const kept = session.transcript[known];
    if (pulled && kept.text === entry.text && Boolean(kept.deleted) === entry.deleted) return; // already captured live
    entry.timestamp = kept.timestamp;
    entry.elapsed = kept.elapsed;
    entry.edited = entry.edited || m.revision === true;
    if (entry.deleted && !entry.text) entry.text = kept.text;
    if (session.apply({ op: "update", index: known, entry })) scheduleCheckpoint();
    return;
  }
  const change = merger.addChat(entry);
  if (session.apply(change)) {
    chatIndex.set(entry.id, change.index);
    scheduleCheckpoint();
  }
}

/** The on-demand chat pull: every Teams window reads its open chat back, and this collects their replies. */
class ChatPull {
  #replies = null;

  /** One window finished a chat pull. */
  reply(result) {
    this.#replies?.(result);
  }

  /**
   * @param {object} o
   * @param {number} o.targets - how many windows were asked
   * @param {() => void} o.scheduleCheckpoint
   * @param {() => void} o.ask - sends the pull-chat command to the windows
   * @returns {Promise<{ok: boolean, error?: string, captured?: number}>}
   */
  run({ targets, scheduleCheckpoint, ask }) {
    this.#replies?.({ superseded: true });
    return new Promise((resolve) => {
      let waiting = targets;
      let captured = 0;
      let reason = "";
      const finish = (result) => {
        clearTimeout(timer);
        this.#replies = null;
        resolve(result);
      };
      const timer = setTimeout(() => finish({ ok: false, error: "Timed out reading the chat." }), PULL_TIMEOUT_MS);
      this.#replies = (r) => {
        if (r?.superseded) return finish({ ok: false, error: "Superseded by another pull." });
        captured += Number(r?.captured) || 0;
        if (!reason || r?.reason !== "no-chat-open") reason = String(r?.reason ?? "");
        if (--waiting > 0) return;
        scheduleCheckpoint();
        finish(captured > 0 || reason !== "no-chat-open" ? { ok: true, captured } : { ok: false, error: "Open the meeting chat first." });
      };
      ask();
    });
  }
}

module.exports = { ingestChat, ChatPull };
