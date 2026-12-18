"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { isInsideSaveDir } = require("./search");
const pack = require("./meetingPack");
const demoSteps = require("./demo/steps");
const { runDemo, existingFiles, DEMO_DIR, FILES } = require("./demo/engine");
const speech = require("./demo/speech");
const video = require("./demo/video");
const { completeOnce } = require("./summarizer");

const PROBE_TTL_MS = 60000;
const MODEL_TIMEOUT_MS = 180000;
const OPEN_KINDS = { ...FILES, folder: null };

const clampSteps = (v) => Math.max(demoSteps.MIN_STEPS, Math.min(demoSteps.MAX_STEPS, Math.round(Number(v)) || 20));

/** The default side effects of a run (the model, speech, ffmpeg, Electron); tests pass their own. */
function realDeps({ getModel, getConfig }) {
  const cfg = getConfig();
  const model = getModel();
  const complete = model.summary?.enabled === true ? (prompt, signal) => completeOnce(prompt, model.summary, { timeoutMs: MODEL_TIMEOUT_MS, signal, ...(model.fetchFn ? { fetchFn: model.fetchFn } : {}) }) : null;
  return {
    complete,
    hashFile: demoSteps.hashFile,
    getTts: () => speech.detectEngine(cfg.tts),
    synth: speech.synthesize,
    renderPdf: (htmlFile) => pack.renderPdf(htmlFile),
    renderSlides: video.renderSlides,
    ffmpeg: { probe: () => video.probeFfmpeg(), run: video.runFfmpeg },
    width: cfg.video?.width,
    now: Date.now,
  };
}

/**
 * The viewer's "Generate a demo" calls (demo/engine.js). The recording is always the one this window was opened on, never a path
 * from the page; it must lie inside the save folder by its real path too. The page sends a time range, formats and numbers, every
 * one checked here; the files it opens are built from fixed names. One job runs at a time; progress is pushed to the viewer window.
 * @param {object} o
 * @param {{handle: Function}} o.ipc - the viewer's IPC scope
 * @param {(event: object) => boolean} o.fromViewer
 * @param {() => string|null} o.getFolder - the open recording
 * @param {() => string} o.getSaveDir
 * @param {() => ({webContents: {send: Function}, isDestroyed: () => boolean}|null)} o.getWindow
 * @param {() => {summary?: object, fetchFn?: Function}} o.getModel - recorder.summary and the gated fetch
 * @param {() => {maxSteps?: number, tts?: object, video?: {width?: number}}} o.getConfig - recorder.demo
 * @param {object} [o.shell] - electron shell (tests)
 * @param {(o: object) => object} [o.makeDeps] - side effects of a run (tests)
 * @returns {{cancel: () => void}}
 */
function registerDemoIpc({ ipc, fromViewer, getFolder, getSaveDir, getWindow, getModel, getConfig, shell = null, makeDeps = realDeps }) {
  const safeFolder = () => {
    const folder = getFolder();
    if (!folder || !isInsideSaveDir(getSaveDir(), folder)) return null;
    try {
      return isInsideSaveDir(fs.realpathSync(getSaveDir()), fs.realpathSync(folder)) ? folder : null;
    } catch {
      return null;
    }
  };
  const readMeta = (folder) => {
    try {
      const meta = JSON.parse(fs.readFileSync(path.join(folder, "meta.json"), "utf8"));
      return meta && Array.isArray(meta.transcript) ? meta : null;
    } catch {
      return null;
    }
  };
  const send = (payload) => {
    const win = getWindow();
    if (win && !win.isDestroyed()) win.webContents.send("plugin:recorder:viewer-demo-progress", payload);
  };

  let job = null; // { controller, children }
  const probes = { at: 0, tts: null, video: null };
  const probe = async () => {
    if (Date.now() - probes.at > PROBE_TTL_MS || !probes.tts) {
      const [tts, vid] = await Promise.all([speech.detectEngine(getConfig().tts), video.probeFfmpeg()]);
      Object.assign(probes, { at: Date.now(), tts, video: vid });
    }
    return probes;
  };

  // What the Generate a demo dialog offers for the open recording: the screenshots, the default range (first to last screenshot),
  // whether a summary model, a speech engine and ffmpeg exist (with a hint how to get them), and the demo files already there.
  ipc.handle("plugin:recorder:local-viewer-demo-plan", async (event) => {
    const folder = safeFolder();
    if (!fromViewer(event) || !folder) return { ok: false, error: "unavailable" };
    const meta = readMeta(folder);
    if (!meta) return { ok: false, error: "The recording could not be read." };
    const shots = demoSteps.listShots(meta);
    const { tts, video: vid } = await probe();
    return {
      ok: true,
      durationMs: Number(meta.duration) || 0,
      range: demoSteps.defaultRange(shots),
      shots: shots.map(({ index, timestampMs, elapsed, auto }) => ({ index, timestampMs, elapsed, auto })),
      transcriptRows: meta.transcript.filter((r) => r && r.source !== "shot").length,
      canSummarize: getModel().summary?.enabled === true,
      tts: { available: tts.available, engine: tts.engine, voice: tts.voice, hint: tts.hint },
      video: vid,
      existing: existingFiles(folder),
      defaults: { markdown: true, pdf: false, video: false, narrate: true, maxSteps: clampSteps(getConfig().maxSteps) },
    };
  });

  // Start making the demo from a time range: { range: {startMs, endMs}, formats: {markdown, pdf, video}, narrate, maxSteps 3..40, title? }.
  // Answers at once; one job at a time. Progress arrives on plugin:recorder:viewer-demo-progress.
  ipc.handle("plugin:recorder:local-viewer-demo-generate", (event, req) => {
    const folder = safeFolder();
    if (!fromViewer(event) || !folder) return { ok: false, error: "unavailable" };
    if (job) return { ok: false, error: "busy" };
    const meta = readMeta(folder);
    if (!meta) return { ok: false, error: "The recording could not be read." };
    const shots = demoSteps.listShots(meta);
    const checked = demoSteps.normalizeRequest(req, { durationMs: Number(meta.duration) || 0, shots });
    if (!checked.ok) return checked;
    const f = req.formats && typeof req.formats === "object" ? req.formats : {};
    const formats = { markdown: f.markdown === true, pdf: f.pdf === true, video: f.video === true };
    if (!formats.markdown && !formats.pdf && !formats.video) return { ok: false, error: "Pick at least one format." };
    const mine = { controller: new AbortController(), children: new Set() };
    job = mine;
    const io = pack.folderIo(folder);
    const narrate = req.narrate === true;
    (async () => {
      try {
        const result = await runDemo({
          folder,
          meta,
          io,
          request: checked,
          formats,
          narrate,
          deps: makeDeps({ getModel, getConfig }),
          signal: mine.controller.signal,
          children: mine.children,
          progress: (phase, done, total, message) => send({ phase, done, total, message }),
        });
        send({ phase: "done", done: 1, total: 1, message: "Done", result });
      } catch (error) {
        if (mine.controller.signal.aborted) send({ phase: "canceled", done: 0, total: 0, message: "Canceled" });
        else {
          if (!error.userMessage) console.warn("[Recorder] Demo failed", { code: error.code, name: error.name });
          send({ phase: "error", done: 0, total: 0, message: error.userMessage ? error.message : "The demo could not be made." });
        }
      } finally {
        if (job === mine) job = null;
      }
    })();
    return { ok: true, started: true };
  });

  const cancel = () => {
    if (!job) return;
    job.controller.abort();
    for (const child of job.children) child.kill("SIGKILL");
  };

  // Stop the running demo job: its ffmpeg and speech processes are killed and its unfinished files removed.
  ipc.handle("plugin:recorder:local-viewer-demo-cancel", (event) => {
    if (!fromViewer(event)) return { ok: false, error: "unavailable" };
    cancel();
    return { ok: true };
  });

  // Open a generated demo file ('markdown', 'pdf', 'video') or the demo folder ('folder') with the system's default app.
  // The path is built here from the open recording and a fixed name, never taken from the page.
  ipc.handle("plugin:recorder:local-viewer-demo-open", async (event, kind) => {
    const folder = safeFolder();
    if (!fromViewer(event) || !folder) return { ok: false, error: "unavailable" };
    if (typeof kind !== "string" || !Object.hasOwn(OPEN_KINDS, kind)) return { ok: false, error: "unavailable" };
    const dir = path.join(folder, DEMO_DIR);
    const target = kind === "folder" ? dir : path.join(dir, OPEN_KINDS[kind]);
    try {
      const real = fs.realpathSync(target);
      if (!isInsideSaveDir(fs.realpathSync(folder), real)) return { ok: false, error: "unavailable" };
      if (kind !== "folder" && !fs.statSync(real).isFile()) return { ok: false, error: "unavailable" };
    } catch {
      return { ok: false, error: kind === "folder" ? "There is no demo yet. Generate one first." : "That file does not exist yet." };
    }
    const err = await (shell ?? require("electron").shell).openPath(target);
    return err ? { ok: false, error: "The file could not be opened." } : { ok: true };
  });

  return { cancel };
}

module.exports = { registerDemoIpc, realDeps };
