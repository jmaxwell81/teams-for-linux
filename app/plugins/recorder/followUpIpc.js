"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { clipboard } = require("electron");
const { realFolder, loadItems } = require("./actionState");
const { composeFollowUp, polishPrompt, acceptPolished, STYLES, MAX_TEXT } = require("./followUp");
const { completeOnce } = require("./summarizer");

const POLISH_TIMEOUT_MS = 60000;

/**
 * The viewer's "Follow-up" calls. The recording is the one this window was opened on, never a path from the page. The draft is
 * built from summary.md and actions.json; the model is only asked when the page ticks "Polish" and recorder.summary is on, and
 * its answer is dropped unless every action item survives (followUp.acceptPolished).
 * @param {object} o
 * @param {{handle: Function}} o.ipc
 * @param {(event: object) => boolean} o.fromViewer
 * @param {() => string|null} o.getFolder
 * @param {() => string} o.getSaveDir
 * @param {() => {summary?: object, fetchFn?: Function}} o.getModel - recorder.summary and the gated fetch
 * @param {(text: string) => Promise<{ok: boolean, error?: string}>} [o.insert] - put text in the open chat's compose box (RecorderManager.insertIntoCompose)
 */
function registerFollowUpIpc({ ipc, fromViewer, getFolder, getSaveDir, getModel, insert = null }) {
  const safeFolder = () => realFolder(getSaveDir(), getFolder());

  // What the Follow-up dialog needs to know: whether polishing and inserting in a chat are available, and the meeting title.
  ipc.handle("plugin:recorder:local-viewer-followup-info", (event) => {
    const folder = safeFolder();
    if (!fromViewer(event) || !folder) return { ok: false, error: "unavailable" };
    return { ok: true, canPolish: getModel().summary?.enabled === true, canInsert: insert !== null };
  });

  // Build the follow-up draft of the open recording: { style: "email"|"chat", polish: boolean }. Deterministic; with polish the
  // summary model rewords the tone (one model request through the gate) and the text is kept only when every action item survives.
  ipc.handle("plugin:recorder:local-viewer-followup-build", async (event, req) => {
    const folder = safeFolder();
    if (!fromViewer(event) || !folder) return { ok: false, error: "unavailable" };
    const style = STYLES.includes(req?.style) ? req.style : "email";
    let summary;
    let items;
    let meta = {};
    try {
      summary = fs.readFileSync(path.join(folder, "summary.md"), "utf8");
      items = loadItems(folder);
      meta = JSON.parse(fs.readFileSync(path.join(folder, "meta.json"), "utf8"));
    } catch {
      if (summary === undefined) return { ok: false, error: "There is no summary yet to build a follow-up from." };
    }
    const date = /^(\d{4}-\d{2}-\d{2})/.exec(path.basename(folder))?.[1] ?? "";
    const draft = composeFollowUp({ title: meta.title, date, summary, items, style });
    let { text, body } = draft;
    let polished = false;
    let note = "";
    const model = getModel();
    if (req?.polish === true && !draft.empty) {
      if (model.summary?.enabled !== true) note = "No summary model is set up, so this is the plain draft.";
      else {
        try {
          const out = acceptPolished(await completeOnce(polishPrompt(body, style), model.summary, { timeoutMs: POLISH_TIMEOUT_MS, ...(model.fetchFn ? { fetchFn: model.fetchFn } : {}) }), items);
          if (out) {
            body = out;
            text = style === "chat" ? out : `Subject: ${draft.subject}\n\n${out}`;
            polished = true;
          } else note = "The model changed an action item, so this is the plain draft.";
        } catch (error) {
          console.warn("[Recorder] Follow-up polish failed", { code: error.code, name: error.name });
          note = "The model could not be reached, so this is the plain draft.";
        }
      }
    }
    return { ok: true, text, subject: draft.subject, body, style, polished, note, empty: draft.empty };
  });

  // Copy the draft (max 12000 characters) to the system clipboard.
  ipc.handle("plugin:recorder:local-viewer-followup-copy", (event, text) => {
    if (!fromViewer(event) || typeof text !== "string" || !text || text.length > MAX_TEXT + 200) return { ok: false, error: "unavailable" };
    clipboard.writeText(text);
    return { ok: true };
  });

  // Put the Chat draft in the compose box of the chat open in Teams. It never sends: the person reads it and presses Enter.
  ipc.handle("plugin:recorder:local-viewer-followup-insert", async (event, text) => {
    if (!fromViewer(event) || !insert || typeof text !== "string" || !text || text.length > MAX_TEXT + 200) return { ok: false, error: "unavailable" };
    try {
      return await insert(text);
    } catch {
      return { ok: false, error: "The text could not be put in the chat. Copy it instead." };
    }
  });
}

module.exports = { registerFollowUpIpc };
