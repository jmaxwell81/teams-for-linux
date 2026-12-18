"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { pathToFileURL } = require("node:url");
const steps = require("./steps");
const words = require("./summaries");
const writer = require("./writer");
const video = require("./video");

// One "Generate a demo" run: choose the steps, write their words, then demo.md, demo.pdf and demo.mp4 into <recording>/demo/.
// Everything is built in demo/.tmp-<id>/ and moved into place at the end, so a failure or a cancel never leaves a half-written
// demo.* file and a re-run replaces the previous demo in one step. Side effects (model, speech, ffmpeg, Electron) are injected.

const DEMO_DIR = "demo";
const FILES = { markdown: "demo.md", pdf: "demo.pdf", video: "demo.mp4" };

const num = (v) => (Number.isFinite(v) ? v : 0);
const aborted = (signal) => signal?.throwIfAborted();

/**
 * @param {object} p
 * @param {string} p.folder - the recording folder (already checked by the caller)
 * @param {object} p.meta - meta.json
 * @param {{imagePath: (rel: string) => string|null}} p.io
 * @param {{range: object, maxSteps: number, title: string}} p.request - from steps.normalizeRequest
 * @param {{markdown: boolean, pdf: boolean, video: boolean}} p.formats
 * @param {boolean} p.narrate
 * @param {object} p.deps - { complete, hashFile, decode, getTts, synth, renderPdf, renderSlides, ffmpeg: { probe, run }, width, now }
 * @param {AbortSignal} p.signal
 * @param {Set<object>} p.children - running child processes (the caller kills them on cancel)
 * @param {(phase: string, done: number, total: number, message: string) => void} p.progress
 * @returns {Promise<{ok: true, steps: number, files: object[], warnings: string[]}>}
 */
async function runDemo({ folder, meta, io, request, formats, narrate, deps, signal, children, progress }) {
  const demoDir = path.join(folder, DEMO_DIR);
  fs.mkdirSync(demoDir, { recursive: true });
  for (const n of fs.readdirSync(demoDir)) if (n.startsWith(".tmp-")) fs.rmSync(path.join(demoDir, n), { recursive: true, force: true }); // left by a crash
  const work = path.join(demoDir, `.tmp-${crypto.randomBytes(4).toString("hex")}`);
  const cacheDir = path.join(demoDir, ".cache");
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "teams-ii-demo-"));
  const warnings = [];
  let keepCache = false;
  try {
    fs.mkdirSync(path.join(work, "images"), { recursive: true });

    // 1. Steps: the key screenshots of the range, each with what was said around it.
    progress("steps", 0, 1, "Choosing the key screenshots");
    const all = steps.listShots(meta).filter((s) => io.imagePath(s.file));
    const picked = await steps.selectSteps({ shots: all, range: request.range, maxSteps: request.maxSteps, hashOf: (file) => deps.hashFile(io.imagePath(file)), signal });
    if (picked.length === 0) throw Object.assign(new Error("There is no screenshot in that time range."), { userMessage: true });
    let context = steps.gatherContext(meta, picked, request.range);
    const images = [];
    const usable = [];
    for (const step of context) {
      aborted(signal);
      try {
        images.push(writer.copyStepImage(io.imagePath(step.file), path.join(work, "images"), usable.length + 1, deps.decode));
        usable.push(step);
      } catch {
        warnings.push(`The screenshot at ${step.elapsed} could not be read and was left out.`);
      }
    }
    context = usable;
    if (context.length === 0) throw Object.assign(new Error("The screenshots in that range could not be read."), { userMessage: true });
    progress("steps", 1, 1, `${context.length} steps chosen`);

    // 2. Words: titles, explanations and narration (one model request per ten steps; plain wording without a model).
    progress("summaries", 0, 1, "Writing the steps");
    const text = await words.writeWords({
      steps: context,
      recordingTitle: String(meta.title ?? ""),
      demoTitle: request.title,
      complete: deps.complete,
      signal,
      onProgress: (d, t) => progress("summaries", d, t, "Writing the steps"),
    });
    warnings.push(...text.warnings);
    const model = {
      title: text.title,
      intro: text.intro,
      steps: context.map((c, i) => ({ ...text.steps[i], elapsed: c.elapsed, timestampMs: c.timestampMs, image: images[i].name, shot: c.file })),
      about: { recordingTitle: String(meta.title ?? "") || "Meeting recording", recordedAt: String(meta.recordedAt ?? ""), range: request.range },
    };

    // 3. Markdown and the steps file.
    progress("markdown", 0, 1, "Writing the Markdown");
    fs.writeFileSync(path.join(work, "demo.json"), JSON.stringify({ version: 1, title: model.title, intro: model.intro, createdAt: new Date((deps.now ?? Date.now)()).toISOString(), range: request.range, steps: model.steps.map(({ title, explanation, narration, timestampMs, image, shot }) => ({ title, explanation, narration, timestampMs, image: `images/${image}`, shot })) }, null, 2));
    if (formats.markdown) fs.writeFileSync(path.join(work, FILES.markdown), writer.buildMarkdown(model));
    progress("markdown", 1, 1, "Markdown ready");

    // 4. PDF.
    if (formats.pdf) {
      progress("pdf", 0, 1, "Making the PDF");
      const html = path.join(scratch, "demo.html");
      fs.writeFileSync(html, writer.buildHtml(model, (img) => pathToFileURL(path.join(work, "images", img)).href));
      fs.writeFileSync(path.join(work, FILES.pdf), await deps.renderPdf(html));
      progress("pdf", 1, 1, "PDF ready");
    }

    // 5. Speech, 6. video.
    if (formats.video) {
      const probe = await deps.ffmpeg.probe();
      if (!probe.available) throw Object.assign(new Error(`The video could not be made. ${probe.hint}`), { userMessage: true });
      const audio = new Array(model.steps.length).fill(null);
      if (narrate) {
        const tts = await deps.getTts();
        if (!tts.available) warnings.push(`Narration was asked for but no speech engine is available, so the video has no voice. ${tts.hint}`);
        else {
          let failed = 0;
          for (const [i, s] of model.steps.entries()) {
            aborted(signal);
            progress("speech", i, model.steps.length, "Recording the narration");
            try {
              audio[i] = await deps.synth({ text: s.narration, spec: tts.spec, cacheDir, signal, children });
            } catch (error) {
              if (signal?.aborted) throw error;
              failed++;
              console.warn("[Recorder] Demo narration failed for a step", { message: String(error.message).slice(0, 120) });
            }
          }
          progress("speech", model.steps.length, model.steps.length, "Narration ready");
          if (failed) warnings.push(`The narration could not be made for ${failed} of ${model.steps.length} steps; those play without a voice.`);
          if (failed === model.steps.length) audio.fill(null);
        }
      }
      const size = video.videoSize(deps.width);
      progress("video", 0, 1, "Drawing the slides");
      const slideDir = path.join(scratch, "slides");
      fs.mkdirSync(slideDir);
      const plan = [
        { html: video.slideHtml({ kind: "intro", ...size, title: model.title, text: model.intro }), png: path.join(slideDir, "s-000.png"), wav: null, seconds: video.INTRO_SECONDS },
        ...model.steps.map((s, i) => ({ html: video.slideHtml({ kind: "step", ...size, title: s.title, text: s.explanation, n: i + 1, imageUrl: pathToFileURL(path.join(work, "images", s.image)).href }), png: path.join(slideDir, `s-${String(i + 1).padStart(3, "0")}.png`), wav: audio[i]?.wav ?? null, seconds: video.stepSeconds(audio[i]?.seconds ?? 0) })),
        { html: video.slideHtml({ kind: "end", ...size, title: "That is the end of the demo", text: model.title }), png: path.join(slideDir, "s-end.png"), wav: null, seconds: video.END_SECONDS },
      ];
      await deps.renderSlides(plan.map(({ html, png }) => ({ html, png })), size, signal);
      const segDir = path.join(scratch, "segments");
      fs.mkdirSync(segDir);
      const part = path.join(work, "video.part.mp4");
      await video.buildVideo({ slides: plan, size, workDir: segDir, out: part, signal, children, run: deps.ffmpeg.run, onProgress: (d, t) => progress("video", d, t, "Making the video") });
      fs.renameSync(part, path.join(work, FILES.video));
      fs.rmSync(cacheDir, { recursive: true, force: true }); // the narration is inside the video now
    }

    // 7. Move the finished files over the old demo, one rename each.
    aborted(signal);
    const produced = ["demo.json", ...Object.entries(FILES).filter(([k]) => formats[k]).map(([, n]) => n)];
    fs.rmSync(path.join(demoDir, "images"), { recursive: true, force: true });
    fs.renameSync(path.join(work, "images"), path.join(demoDir, "images"));
    for (const name of produced) fs.renameSync(path.join(work, name), path.join(demoDir, name));
    const files = Object.entries(FILES)
      .filter(([k]) => formats[k])
      .map(([kind, name]) => ({ kind, name, path: path.join(demoDir, name), bytes: num(fs.statSync(path.join(demoDir, name)).size) }));
    return { ok: true, steps: model.steps.length, files, warnings };
  } catch (error) {
    keepCache = !signal?.aborted && !error.userMessage;
    throw error;
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
    fs.rmSync(scratch, { recursive: true, force: true });
    if (!keepCache) fs.rmSync(cacheDir, { recursive: true, force: true });
  }
}

/** The files a demo folder holds now: { kind, name, bytes, mtimeMs }. */
function existingFiles(folder) {
  const out = [];
  for (const [kind, name] of Object.entries(FILES)) {
    try {
      const st = fs.statSync(path.join(folder, DEMO_DIR, name));
      if (st.isFile()) out.push({ kind, name, bytes: st.size, mtimeMs: Math.round(st.mtimeMs) });
    } catch {
      // not there
    }
  }
  return out;
}

module.exports = { runDemo, existingFiles, DEMO_DIR, FILES };
