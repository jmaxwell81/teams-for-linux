"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { SHOT_FILE } = require("./snap/entry");
const { msToTimestamp } = require("./format");
const busEvents = require("./busEvents");
const { normalizeChapters, CHAPTERS_FILE } = require("./chapters");
const { normalizeRedact, createRedactor, redactModel, redactFileName } = require("./redact");

// "Meeting pack": a finished recording bundled for sharing (summary and action items, notes, transcript, chosen screenshots)
// as a Markdown folder and/or one PDF, saved inside the recording's folder. Nothing is uploaded. Everything read from a
// recording (titles, caption text, file names) is untrusted: the builders escape it, and image names are matched against
// a fixed pattern before they reach a path or a URL. The builders are pure; file access and the clock are injected.

/** An image the pack may include: a recording's own shots (manual-NNNN / screenshot-NNNN) or an archived chat's images/<hash>-N. */
const CHAT_IMAGE = /^images\/[0-9a-f]{10}-\d{1,3}\.(png|jpg|webp)$/;
const isPackImage = (name) => typeof name === "string" && name.length <= 64 && (SHOT_FILE.test(name) || CHAT_IMAGE.test(name));

const FORMATS = ["markdown", "pdf", "both"];
const MAX_IMAGES = 200;
const MAX_MS = 7 * 24 * 3600 * 1000;
const MAX_READ_BYTES = 4 * 1024 * 1024;
const MAILTO_ENCODED_MAX = 6000; // under the 8000 the email button accepts, with room for the rest of the link
const MAILTO_BODY_MAX = 1500;
const MAILTO_SUBJECT_MAX = 200;

const num = (v) => (Number.isFinite(v) ? v : null);
const text = (v) => (typeof v === "string" ? v : "");

// ── Choosing what goes in ────────────────────────────────────────────────────

/**
 * Every image of a recording the dialog can offer, oldest first: { file, ms, elapsed, kind, caption }. `kind` is "interval"
 * for the timed screenshots (unticked by default) and "manual" for the rest (ticked by default).
 * @param {object} meta - meta.json
 */
function listPackImages(meta) {
  const seen = new Map();
  const add = (file, ms, caption, auto) => {
    if (!isPackImage(file) || seen.has(file)) return;
    const t = Math.max(0, Math.round(num(ms) ?? 0));
    seen.set(file, { file, ms: t, elapsed: msToTimestamp(t), kind: auto || /^screenshot-/.test(file) ? "interval" : "manual", caption: String(caption ?? "").slice(0, 200) });
  };
  for (const row of Array.isArray(meta?.transcript) ? meta.transcript : []) {
    for (const im of Array.isArray(row?.images) ? row.images : []) if (im && typeof im === "object") add(im.file, row.timestamp, row.text, row.auto === true);
  }
  for (const s of Array.isArray(meta?.shots) ? meta.shots : []) add(s?.file, s?.timestamp, "", true);
  return [...seen.values()].sort((a, b) => a.ms - b.ms);
}

/**
 * Check the request from the dialog. Nothing in it is trusted: booleans must be true, the time range is bounded integers,
 * every image name must match the pattern and be one this recording has.
 * @param {object} raw - { summary, notes, transcript, fromMs, toMs, images, format }
 * @param {object} meta - meta.json
 * @param {string} defaultFormat - recorder.pack.defaultFormat
 * @param {string[]} redactNames - recorder.pack.redactNames, always hidden when "Hide sensitive details" is on (see redact.js)
 * @returns {{ok: true, options: object} | {ok: false, error: string}}
 */
function normalizeOptions(raw, meta, defaultFormat = "both", redactNames = []) {
  const r = raw && typeof raw === "object" ? raw : {};
  const format = FORMATS.includes(r.format) ? r.format : FORMATS.includes(defaultFormat) ? defaultFormat : "both";
  const bound = (v) => (v === null || v === undefined || v === "" ? null : Number.isInteger(v) && v >= 0 && v <= MAX_MS ? v : NaN);
  const fromMs = bound(r.fromMs);
  const toMs = bound(r.toMs);
  if (Number.isNaN(fromMs) || Number.isNaN(toMs)) return { ok: false, error: "The time range is not valid." };
  if (fromMs !== null && toMs !== null && fromMs > toMs) return { ok: false, error: "The time range starts after it ends." };
  const asked = Array.isArray(r.images) ? r.images : [];
  if (asked.length > MAX_IMAGES) return { ok: false, error: "Too many images chosen." };
  const known = new Set(listPackImages(meta).map((i) => i.file));
  const images = [];
  for (const name of asked) {
    if (!isPackImage(name)) return { ok: false, error: "An image name is not valid." };
    if (!known.has(name)) return { ok: false, error: "An image is not part of this recording." };
    if (!images.includes(name)) images.push(name);
  }
  const redact = r.redact && typeof r.redact === "object" ? normalizeRedact(r.redact, redactNames) : null;
  return { ok: true, options: { summary: r.summary === true, notes: r.notes === true, transcript: r.transcript === true, fromMs, toMs, images: redact?.noImages ? [] : images, format, redact } };
}

/** The rows whose time (ms from the start) lies in [fromMs, toMs]; a null end is open. Rows without a time are kept only when there is no range. */
function sliceTranscript(rows, fromMs = null, toMs = null) {
  const list = Array.isArray(rows) ? rows : [];
  if (fromMs === null && toMs === null) return list;
  return list.filter((r) => Number.isFinite(r?.timestamp) && (fromMs === null || r.timestamp >= fromMs) && (toMs === null || r.timestamp <= toMs));
}

// ── The model ────────────────────────────────────────────────────────────────

/**
 * Read what the pack contains. Parts the recording does not have (no summary yet, no notes) are skipped without an error;
 * a pack with nothing in it is refused.
 * @param {object} p
 * @param {{read: (rel: string) => string|null, imagePath: (rel: string) => string|null}} p.io - read: file text or null; imagePath: absolute path of an existing image inside the folder, else null
 * @param {object} p.options - from normalizeOptions
 * @param {() => number} [p.now]
 */
function buildModel({ io, options, now = Date.now }) {
  let meta;
  try {
    meta = JSON.parse(io.read("meta.json"));
  } catch {
    return { ok: false, error: "The recording could not be read." };
  }
  if (!meta || !Array.isArray(meta.transcript)) return { ok: false, error: "The recording could not be read." };
  const summary = options.summary ? text(io.read("summary.md")).trim() : "";
  const brief = options.summary ? text(io.read("brief.md")).replace(/^# [^\n]*\n+/, "").trim() : ""; // the pre-meeting brief travels with the summary
  const notes = options.notes ? text(io.read("notes.md")).replace(/^# [^\n]*\n+/, "").trim() : "";
  const transcript = options.transcript
    ? sliceTranscript(meta.transcript, options.fromMs, options.toMs)
        .filter((r) => r && r.source !== "shot" && (r.source === "mark" || text(r.text).trim()))
        .map((r) => ({ elapsed: text(r.elapsed) || msToTimestamp(num(r.timestamp) ?? 0), author: text(r.author), text: text(r.text) || (r.source === "mark" ? "(flagged this moment)" : ""), ...(r.source === "note" ? { note: true } : {}) }))
    : [];
  // The chapters are the pack's table of contents; with a time range only those inside it are listed.
  let saved = null;
  try {
    saved = normalizeChapters(JSON.parse(io.read(CHAPTERS_FILE) ?? "null")?.chapters, 0, { allowEmpty: true });
  } catch {
    // no chapters
  }
  const chapters = options.summary || options.transcript
    ? (saved ?? []).filter((c) => (options.fromMs === null || c.startMs >= options.fromMs) && (options.toMs === null || c.startMs <= options.toMs)).map((c) => ({ elapsed: msToTimestamp(c.startMs), title: c.title }))
    : [];
  const byName = new Map(listPackImages(meta).map((i) => [i.file, i]));
  const images = options.images.map((f) => byName.get(f)).filter((i) => i && io.imagePath(i.file));
  const model = {
    title: text(meta.title).trim() || "Meeting recording",
    recordedAt: text(meta.recordedAt),
    durationMs: num(meta.duration) ?? 0,
    createdAt: new Date(now()).toISOString(),
    brief,
    chapters,
    summary,
    notes,
    transcript,
    range: options.transcript && (options.fromMs !== null || options.toMs !== null) ? { fromMs: options.fromMs, toMs: options.toMs } : null,
    images,
  };
  if (!summary && !notes && transcript.length === 0 && images.length === 0) return { ok: false, error: "There is nothing to put in the pack. Pick a part this recording has." };
  return { ok: true, model };
}

// ── Markdown ─────────────────────────────────────────────────────────────────

/** One line of untrusted text as plain Markdown text: no markup survives and nothing starts a block. */
function mdText(value) {
  const t = String(value ?? "").replaceAll(/\s+/g, " ").trim().replaceAll(/[\\`*_[\]|~!]/g, "\\$&").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  return t.replace(/^([#+-]|\d+[.)])/, "\\$1");
}

/** Markdown the recording holds (summary, notes): kept as Markdown, but raw HTML, reference links and any link that is not http(s), mailto or "#" are removed. */
function cleanMarkdown(value) {
  return String(value ?? "")
    .replaceAll("\r", "")
    .replaceAll("<", "&lt;")
    .split("\n")
    .filter((l) => !/^[\s>*+-]*\[[^\]]+\]:\s*\S/.test(l)) // reference definitions, wherever a list or quote puts them
    .join("\n")
    .replaceAll(/!\[([^\]]*)\]\([^)]*\)/g, "$1") // remote or local images become their text: opening a pack must not fetch anything
    .replaceAll(/\]\(\s*([^)\s]*)[^)]*\)/g, (m, dest) => (/^(https?:\/\/|mailto:|#)/i.test(dest) ? m : "](#)"));
}

/** The label of a note row in the pack: it was typed by the user, not spoken. `md` escapes it for Markdown. */
const noteLabel = (r, md = true) => {
  const label = `Note added by ${r.author && r.author !== "Note" ? r.author : "you"}`;
  return md ? mdText(label) : label;
};

const durationText = (ms) => `${Math.max(1, Math.round(ms / 60000))} min`;
const dateText = (iso) => (Number.isNaN(Date.parse(iso)) ? "" : new Date(iso).toISOString().slice(0, 16).replace("T", " ") + " UTC");
const rangeText = (r) => `${r.fromMs === null ? "start" : msToTimestamp(r.fromMs)} to ${r.toMs === null ? "end" : msToTimestamp(r.toMs)}`;
const imageAlt = (i) => i.caption || `Screenshot ${i.elapsed}`;

/** pack.md. Images are referenced as images/<file name>, the same files copyPackImages writes. */
function buildPackMarkdown(model) {
  const out = [`# ${mdText(model.title)}`, ""];
  const when = [dateText(model.recordedAt), model.durationMs > 0 ? durationText(model.durationMs) : ""].filter(Boolean).join(" · ");
  if (when) out.push(`_${mdText(when)}_`, "");
  if (model.brief) out.push("## Pre-meeting brief", "", cleanMarkdown(model.brief), "");
  if (model.chapters?.length > 0) out.push("## Chapters", "", ...model.chapters.map((c) => `- **[${mdText(c.elapsed)}]** ${mdText(c.title)}`), "");
  if (model.summary) out.push("## Summary", "", cleanMarkdown(model.summary), "");
  if (model.notes) out.push("## Notes", "", cleanMarkdown(model.notes), "");
  if (model.transcript.length > 0) {
    out.push(model.range ? `## Transcript (${mdText(rangeText(model.range))})` : "## Transcript", "");
    for (const r of model.transcript) {
      if (r.note) out.push(`**[${mdText(r.elapsed)}]** 📝 _${noteLabel(r)}_`, "", ...cleanMarkdown(r.text).split("\n").map((l) => (l.trim() ? `> ${l}` : ">")), "");
      else out.push(`**[${mdText(r.elapsed)}]** ${r.author ? `**${mdText(r.author)}:** ` : ""}${mdText(r.text)}`, "");
    }
  }
  if (model.images.length > 0) {
    out.push("## Screenshots", "");
    for (const i of model.images) out.push(`![${mdText(imageAlt(i))}](images/${path.posix.basename(i.file)})`, "", `_${mdText(i.elapsed)}_`, "");
  }
  out.push("---", `Created by Teams II on ${mdText(model.createdAt.slice(0, 10))}.`, "");
  return out.join("\n");
}

// ── HTML (for the PDF) ───────────────────────────────────────────────────────

const escapeHtml = (v) => String(v ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");

/** The inline marks of a summary line, applied to text that is already escaped: **bold**, `code`. Links stay as plain text. */
const inlineHtml = (escaped) => escaped.replaceAll(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>").replaceAll(/`([^`]+)`/g, "<code>$1</code>");

/** Summary or notes Markdown as headings, lists and paragraphs; everything is escaped first, so nothing in it can become a tag or a link. */
function markdownToHtml(value) {
  const out = [];
  let list = false;
  for (const raw of String(value ?? "").replaceAll("\r", "").split("\n")) {
    const line = raw.trimEnd();
    const bullet = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (bullet) {
      if (!list) out.push("<ul>");
      list = true;
      out.push(`<li>${inlineHtml(escapeHtml(bullet[1]))}</li>`);
      continue;
    }
    if (list) out.push("</ul>");
    list = false;
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) out.push(`<h3>${inlineHtml(escapeHtml(h[2]))}</h3>`);
    else if (line.trim()) out.push(`<p>${inlineHtml(escapeHtml(line))}</p>`);
  }
  if (list) out.push("</ul>");
  return out.join("\n");
}

const CSS = "body{font:11pt/1.45 sans-serif;color:#111;margin:0}h1{font-size:20pt;margin:0 0 4pt}h2{font-size:14pt;margin:18pt 0 6pt;border-bottom:1px solid #ccc}h3{font-size:12pt;margin:10pt 0 4pt}.meta{color:#555;font-size:10pt}.row{margin:0 0 5pt;overflow-wrap:anywhere}.note blockquote{margin:2pt 0 0 6pt;padding-left:8pt;border-left:2px solid #ccc}.note p,.note ul{margin:2pt 0}.t{color:#555}figure{margin:10pt 0;break-inside:avoid}img{max-width:100%;max-height:230mm}figcaption{font-size:9pt;color:#555}footer{margin-top:18pt;color:#777;font-size:9pt}";

/**
 * A complete, self-contained HTML page of the pack. Its CSP allows only inline style and file: images; there is no script.
 * @param {object} model
 * @param {(file: string) => string} imageUrl - the file: URL of a validated image name
 */
function buildPackHtml(model, imageUrl) {
  const when = [dateText(model.recordedAt), model.durationMs > 0 ? durationText(model.durationMs) : ""].filter(Boolean).join(" · ");
  const body = [`<h1>${escapeHtml(model.title)}</h1>`];
  if (when) body.push(`<div class="meta">${escapeHtml(when)}</div>`);
  if (model.brief) body.push("<h2>Pre-meeting brief</h2>", markdownToHtml(model.brief));
  if (model.chapters?.length > 0) body.push("<h2>Chapters</h2>", `<ul>${model.chapters.map((c) => `<li><span class="t">[${escapeHtml(c.elapsed)}]</span> ${escapeHtml(c.title)}</li>`).join("")}</ul>`);
  if (model.summary) body.push("<h2>Summary</h2>", markdownToHtml(model.summary));
  if (model.notes) body.push("<h2>Notes</h2>", markdownToHtml(model.notes));
  if (model.transcript.length > 0) {
    body.push(`<h2>${model.range ? `Transcript (${escapeHtml(rangeText(model.range))})` : "Transcript"}</h2>`);
    for (const r of model.transcript) {
      if (r.note) body.push(`<div class="row note"><span class="t">[${escapeHtml(r.elapsed)}]</span> 📝 <em>${escapeHtml(noteLabel(r, false))}</em><blockquote>${markdownToHtml(r.text)}</blockquote></div>`);
      else body.push(`<div class="row"><span class="t">[${escapeHtml(r.elapsed)}]</span> ${r.author ? `<strong>${escapeHtml(r.author)}:</strong> ` : ""}${escapeHtml(r.text)}</div>`);
    }
  }
  const shots = model.images.filter((i) => isPackImage(i.file));
  if (shots.length > 0) {
    body.push("<h2>Screenshots</h2>");
    for (const i of shots) body.push(`<figure><img src="${escapeHtml(imageUrl(i.file))}" alt="${escapeHtml(imageAlt(i))}"><figcaption>${escapeHtml(i.elapsed)}${i.caption ? ` · ${escapeHtml(i.caption)}` : ""}</figcaption></figure>`);
  }
  body.push(`<footer>Created by Teams II on ${escapeHtml(model.createdAt.slice(0, 10))}.</footer>`);
  return `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src file:; style-src 'unsafe-inline'"><title>${escapeHtml(model.title)}</title><style>${CSS}</style></head><body>\n${body.join("\n")}\n</body></html>\n`;
}

// ── Email draft ──────────────────────────────────────────────────────────────

/** Summary Markdown as plain text for a mail body: heading marks and bold marks dropped, bullets kept. */
function plainText(md) {
  return String(md ?? "")
    .replaceAll("\r", "")
    .split("\n")
    .map((l) => l.replace(/^\s*#{1,6}\s+/, "").replaceAll(/\*\*|__|`/g, "").replace(/^\s*[*+]\s+/, "- ").trimEnd())
    .join("\n")
    .replaceAll(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * A mailto: link: subject is the meeting title, body the summary (which holds the action items), cut to about 1500 characters
 * with a note that the full pack is saved under `folderName` (a name, never a path). No recipient: attendee addresses are unknown.
 * @returns {{url: string, truncated: boolean}}
 */
function buildMailto({ title, summary, folderName }) {
  const subject = String(title ?? "").replaceAll(/[\r\n]+/g, " ").trim().slice(0, MAILTO_SUBJECT_MAX) || "Meeting recording";
  const note = `The full pack is saved in the recording folder "${String(folderName ?? "").replaceAll(/[\r\n]+/g, " ").slice(0, 120)}".`;
  let body = plainText(summary);
  const truncated = body.length > MAILTO_BODY_MAX;
  if (truncated) body = `${body.slice(0, MAILTO_BODY_MAX).replace(/\s+\S*$/, "").trimEnd()}...`;
  const compose = (b, cut) => [b, cut ? `[Shortened.] ${note}` : note].filter(Boolean).join("\n\n");
  let cut = truncated;
  body = compose(body, cut);
  // The limit that matters is the encoded length (non-Latin text grows about 9x when percent-encoded): shrink until the link fits.
  while (encodeURIComponent(body.replaceAll("\n", "\r\n")).length + encodeURIComponent(subject).length > MAILTO_ENCODED_MAX && body.length > 200) {
    cut = true;
    body = compose(`${body.slice(0, Math.floor(body.length * 0.8)).replace(/\s+\S*$/, "").trimEnd()}...`, true);
  }
  return { url: `mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body.replaceAll("\n", "\r\n"))}`, truncated: cut };
}

/** True only for a mailto: URL; the one scheme the email button may open. */
function isMailtoUrl(url) {
  if (typeof url !== "string" || url.length > 8000 || !/^mailto:/i.test(url)) return false;
  try {
    return new URL(url).protocol === "mailto:";
  } catch {
    return false;
  }
}

// ── Writing the pack ─────────────────────────────────────────────────────────

/** The reader a recording folder gets by default: files by relative name, and images only when their real path stays inside the folder. */
function folderIo(folder) {
  const root = fs.realpathSync(folder);
  return {
    read: (rel) => {
      try {
        const file = path.join(root, rel);
        const st = fs.lstatSync(file);
        if (!st.isFile() || st.size > MAX_READ_BYTES) return null; // a link (or a huge file) is not read into a pack or an email
        return fs.readFileSync(file, "utf8");
      } catch {
        return null;
      }
    },
    imagePath: (rel) => {
      if (!isPackImage(rel)) return null;
      try {
        const real = fs.realpathSync(path.join(root, rel));
        const inside = path.relative(root, real);
        return inside && !inside.startsWith("..") && !path.isAbsolute(inside) && fs.statSync(real).isFile() ? real : null;
      } catch {
        return null;
      }
    },
  };
}

const creating = new Set(); // pack folders being built right now

/** The pack folder's name for a recording folder. */
const packDirName = (folder) => `${path.basename(folder)} - pack`;

/**
 * Print an HTML file to PDF in a hidden window: no script, no network (CSP plus a blocked request filter), no navigation.
 * @param {string} htmlFile
 * @returns {Promise<Buffer>}
 */
async function renderPdf(htmlFile, { timeoutMs = 60000 } = {}) {
  const { BrowserWindow } = require("electron");
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false, partition: "meeting-pack-print" } });
  try {
    win.webContents.session.webRequest.onBeforeRequest((details, cb) => cb({ cancel: !details.url.startsWith("file:") && !details.url.startsWith("devtools:") }));
    win.webContents.on("will-navigate", (e) => e.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    let timer;
    await Promise.race([win.loadFile(htmlFile), new Promise((_, rej) => (timer = setTimeout(() => rej(new Error("timeout")), timeoutMs)))]).finally(() => clearTimeout(timer));
    let pdfTimer;
    return await Promise.race([
      win.webContents.printToPDF({ printBackground: true, pageSize: "A4", margins: { marginType: "default" } }),
      new Promise((_, rej) => (pdfTimer = setTimeout(() => rej(new Error("timeout")), timeoutMs))),
    ]).finally(() => clearTimeout(pdfTimer));
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
}

/**
 * Create the pack inside `folder`: `<recording name> - pack/` with pack.md and images/ and/or the PDF. An older pack is replaced.
 * @param {object} p
 * @param {string} p.folder - a recording folder the caller has already checked
 * @param {object} p.options - from normalizeOptions
 * @param {(msg: object) => void} [p.publish] - AppBus publisher; gets recorder.pack.ready
 * @param {(htmlFile: string) => Promise<Buffer>} [p.pdf] - defaults to renderPdf
 * @param {() => number} [p.now]
 * @param {object} [p.io] - see buildModel (tests)
 * @returns {Promise<{ok: true, packDir: string, packName: string, hasMarkdown: boolean, hasPdf: boolean} | {ok: false, error: string}>}
 */
async function createPack({ folder, options, publish = () => {}, pdf = renderPdf, now = Date.now, io = folderIo(folder) }) {
  const built = buildModel({ io, options, now });
  if (!built.ok) return built;
  const rd = options.redact ? createRedactor(options.redact) : null;
  const model = rd ? redactModel(built.model, rd) : built.model;
  const wantMd = options.format !== "pdf";
  const wantPdf = options.format !== "markdown";
  const packName = packDirName(folder);
  const packDir = path.join(folder, packName);
  if (creating.has(packDir)) return { ok: false, error: "A pack is already being created for this recording." };
  creating.add(packDir);
  const work = `${packDir}.tmp`; // built here, then swapped in: a failure leaves the earlier pack as it was
  let tmp = null;
  try {
    fs.rmSync(work, { recursive: true, force: true });
    fs.mkdirSync(work, { recursive: true });
    if (wantMd) {
      fs.writeFileSync(path.join(work, "pack.md"), buildPackMarkdown(model));
      if (model.images.length > 0) {
        fs.mkdirSync(path.join(work, "images"));
        for (const i of model.images) fs.copyFileSync(io.imagePath(i.file), path.join(work, "images", path.posix.basename(i.file)));
      }
    }
    if (wantPdf) {
      tmp = fs.mkdtempSync(path.join(os.tmpdir(), "teams-ii-pack-"));
      const htmlFile = path.join(tmp, "pack.html");
      fs.writeFileSync(htmlFile, buildPackHtml(model, (file) => pathToFileURL(io.imagePath(file)).href));
      fs.writeFileSync(path.join(work, `${rd ? redactFileName(rd, path.basename(folder)) : path.basename(folder)}.pdf`), await pdf(htmlFile));
    }
    fs.rmSync(packDir, { recursive: true, force: true });
    fs.renameSync(work, packDir);
  } catch (error) {
    console.warn("[Recorder] Meeting pack failed", { code: error.code });
    fs.rmSync(work, { recursive: true, force: true });
    return { ok: false, error: "The pack could not be created." };
  } finally {
    creating.delete(packDir);
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  }
  publish(busEvents.packReady({ title: model.title, folder, hasPdf: wantPdf }));
  return { ok: true, packDir, packName, hasMarkdown: wantMd, hasPdf: wantPdf };
}

/** What "Hide sensitive details" would replace in this pack, without writing anything: counts per kind and a few masked samples. */
function previewRedaction({ folder, options, io = folderIo(folder), now = Date.now }) {
  if (!options.redact) return { ok: true, counts: {}, total: 0, samples: [], summary: "Nothing found" };
  const built = buildModel({ io, options, now });
  if (!built.ok) return built;
  const rd = createRedactor(options.redact);
  redactModel(built.model, rd);
  rd.text(path.basename(folder));
  return { ok: true, ...rd.stats() };
}

module.exports = { PACK_CSS: CSS, previewRedaction, isPackImage, listPackImages, normalizeOptions, sliceTranscript, buildModel, buildPackMarkdown, buildPackHtml, markdownToHtml, buildMailto, isMailtoUrl, mdText, escapeHtml, folderIo, packDirName, renderPdf, createPack, MAILTO_BODY_MAX };
