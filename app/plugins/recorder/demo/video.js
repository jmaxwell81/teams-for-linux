"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawn, execFile } = require("node:child_process");
const { escapeHtml } = require("../meetingPack");

// The demo video: one slide picture per step (drawn by Electron from escaped HTML), one ffmpeg run per slide, then a copy-concat.
// ffmpeg is started with argument arrays, at nice 10, killable, and writes to a temp name that the caller renames.

const FPS = 25;
const INTRO_SECONDS = 3;
const END_SECONDS = 3;
const SILENT_STEP_SECONDS = 5;
const MIN_STEP_SECONDS = 4;
const PAD_SECONDS = 0.8;
const DEFAULT_WIDTH = 1280;
const HINT = "Video needs ffmpeg with the libx264 and aac encoders (for example: sudo pacman -S ffmpeg, or sudo apt install ffmpeg).";

/** A 16:9 size with even sides; the width is kept between 640 and 3840. */
function videoSize(width) {
  const w = Math.max(640, Math.min(3840, Math.round(Number(width) || DEFAULT_WIDTH))) & ~1;
  return { w, h: Math.round((w * 9) / 16 / 2) * 2 };
}

/** How long a step stays on screen: its narration plus 0.8 s, at least 4 s; 5 s without narration. */
const stepSeconds = (audioSeconds) => (audioSeconds > 0 ? Math.max(audioSeconds + PAD_SECONDS, MIN_STEP_SECONDS) : SILENT_STEP_SECONDS);

const SLIDE_CSS = (w, h) => {
  const s = w / 1280;
  const px = (n) => `${Math.round(n * s * 100) / 100}px`;
  return `*{box-sizing:border-box}html,body{margin:0;width:${w}px;height:${h}px;overflow:hidden;background:#0e1116;color:#eef2f8;font-family:"Noto Sans","DejaVu Sans",Arial,sans-serif}
.bar{position:absolute;left:0;top:0;width:${w}px;height:${px(84)};padding:0 ${px(40)};display:flex;align-items:center;background:#1a2230;border-bottom:${px(3)} solid #3b82f6;font-size:${px(34)};font-weight:700;overflow:hidden}
.bar span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.n{color:#7fb0ff;margin-right:${px(14)}}
.pic{position:absolute;left:0;top:${px(84)};width:${w}px;height:${h - Math.round(84 * s) - Math.round(150 * s)}px;display:flex;align-items:center;justify-content:center;padding:${px(14)}}
.pic img{max-width:100%;max-height:100%;border:${px(1)} solid #334155}
.sub{position:absolute;left:0;bottom:0;width:${w}px;height:${px(150)};padding:${px(14)} ${px(60)};display:flex;align-items:center;justify-content:center;text-align:center;font-size:${px(26)};line-height:1.35;background:#0a0d12}
.sub div{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.title{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:${px(80)}}
.title h1{font-size:${px(54)};margin:0 0 ${px(24)};line-height:1.2;max-height:${px(200)};overflow:hidden}.title p{font-size:${px(28)};color:#b7c3d6;max-width:${px(1000)};margin:0;line-height:1.4;max-height:${px(240)};overflow:hidden}`;
};

/**
 * The HTML of one slide. kind "intro" | "end" | "step". Every text is escaped; the page has no script and allows only file: images.
 * @param {object} p - { kind, w, h, title, text, n, imageUrl }
 */
function slideHtml({ kind, w, h, title, text = "", n = 0, imageUrl = "" }) {
  const head = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src file:; style-src 'unsafe-inline'"><title>slide</title><style>${SLIDE_CSS(w, h)}</style></head><body>`;
  if (kind === "step") {
    const img = imageUrl ? `<img src="${escapeHtml(imageUrl)}" alt="">` : "";
    return `${head}<div class="bar"><span><span class="n">${escapeHtml(n)}</span>${escapeHtml(title)}</span></div><div class="pic">${img}</div><div class="sub"><div>${escapeHtml(text)}</div></div></body></html>`;
  }
  return `${head}<div class="title"><h1>${escapeHtml(title)}</h1><p>${escapeHtml(text)}</p></div></body></html>`;
}

/**
 * The last frame a hidden offscreen window paints during `settleMs` after this call, as PNG bytes (capturePage fails in some
 * sessions, a paint event does not). The first frames can still lack a late-decoded picture, hence the wait for the last one. The
 * image of a paint event is only valid inside the handler, so it is encoded there.
 */
const lastPaint = (win, settleMs, w, h) =>
  new Promise((resolve, reject) => {
    let png = null;
    const timer = setTimeout(() => {
      win.webContents.removeListener("paint", onPaint);
      return png ? resolve(png) : reject(new Error("the slide was not drawn"));
    }, settleMs);
    function onPaint(_event, _dirty, image) {
      const { width, height } = image.getSize();
      if (image.isEmpty() || width < 1 || height < 1) return;
      const copy = require("electron").nativeImage.createFromBitmap(Buffer.from(image.toBitmap()), { width, height });
      png = (width === w && height === h ? copy : copy.resize({ width: w, height: h })).toPNG();
    }
    win.webContents.on("paint", onPaint);
    timer.refresh();
  });

/**
 * Draw each slide's HTML to a PNG file with one hidden offscreen Electron window (page script is blocked by its CSP, no network,
 * no navigation).
 * @param {{html: string, png: string}[]} slides - html is written to a temp .html next to the png
 * @param {{w: number, h: number}} size
 * @param {AbortSignal} [signal]
 * @param {(done: number) => void} [onProgress]
 */
async function renderSlides(slides, { w, h }, signal, onProgress = () => {}) {
  const { BrowserWindow } = require("electron");
  const win = new BrowserWindow({ show: false, width: w, height: h, useContentSize: true, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, offscreen: true, partition: "demo-slides", backgroundThrottling: false } });
  try {
    win.webContents.setFrameRate(5);
    win.webContents.session.webRequest.onBeforeRequest((details, cb) => cb({ cancel: !details.url.startsWith("file:") && !details.url.startsWith("devtools:") }));
    win.webContents.on("will-navigate", (e) => e.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.setContentSize(w, h);
    for (const [i, slide] of slides.entries()) {
      signal?.throwIfAborted();
      const html = slide.png.replace(/\.png$/, ".html");
      fs.writeFileSync(html, slide.html);
      await win.loadFile(html);
      await win.webContents.executeJavaScript("Promise.all([...document.images].map((i) => i.decode().catch(() => 0))).then(() => true)"); // the picture is decoded before the frame is taken
      const painted = lastPaint(win, 700, w, h);
      painted.catch(() => {});
      win.webContents.invalidate();
      fs.writeFileSync(slide.png, await painted);
      fs.rmSync(html, { force: true });
      onProgress(i + 1);
    }
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
}

const BASE = ["-y", "-hide_banner", "-loglevel", "error", "-nostdin", "-progress", "pipe:1", "-nostats"];

/** ffmpeg arguments for one slide: a still picture for `seconds`, with its narration (padded with silence) or a silent track. */
function segmentArgs({ png, wav, seconds, withAudio, w, h, out }) {
  const args = [...BASE, "-loop", "1", "-framerate", String(FPS), "-i", png];
  if (withAudio) args.push(...(wav ? ["-i", wav] : ["-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo"]));
  args.push("-t", seconds.toFixed(3), "-vf", `scale=${w}:${h},format=yuv420p`, "-r", String(FPS), "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p");
  if (withAudio) args.push("-af", "apad", "-c:a", "aac", "-b:a", "128k", "-ar", "44100", "-ac", "2");
  args.push(out);
  return args;
}

/** ffmpeg arguments that join the segments (all made by segmentArgs) without re-encoding. */
function concatArgs({ listFile, out }) {
  return [...BASE, "-f", "concat", "-safe", "0", "-i", listFile, "-c", "copy", "-movflags", "+faststart", "-f", "mp4", out];
}

/** The concat list: one `file '<path>'` line per segment. */
const concatList = (files) => files.map((f) => `file '${f.replaceAll("'", "'\\''")}'`).join("\n") + "\n";

/** The seconds an ffmpeg `-progress` chunk reports, or null. */
function progressSeconds(chunk) {
  let sec = null;
  for (const m of String(chunk).matchAll(/^out_time_(?:us|ms)=(\d+)$/gm)) sec = Number(m[1]) / 1e6;
  return sec;
}

/**
 * Run ffmpeg (at nice 10 when `nice` exists). Rejects on a failure or when `signal` aborts (the child is killed).
 * @param {string[]} args
 * @param {{signal?: AbortSignal, children?: Set<object>, onSeconds?: (s: number) => void, ffmpeg?: string, nice?: string|null}} o
 */
function runFfmpeg(args, { signal, children = new Set(), onSeconds = () => {}, ffmpeg = "ffmpeg", nice = "nice" } = {}) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const [cmd, argv] = nice ? [nice, ["-n", "10", ffmpeg, ...args]] : [ffmpeg, args];
    const child = spawn(cmd, argv, { stdio: ["ignore", "pipe", "pipe"], shell: false });
    children.add(child);
    let err = "";
    const onAbort = () => child.kill("SIGKILL");
    signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", (d) => {
      const s = progressSeconds(d);
      if (s !== null) onSeconds(s);
    });
    child.stderr.on("data", (d) => {
      err = (err + d).slice(-800);
    });
    const done = () => {
      signal?.removeEventListener("abort", onAbort);
      children.delete(child);
    };
    child.on("error", (e) => {
      done();
      reject(e);
    });
    child.on("close", (code) => {
      done();
      if (signal?.aborted) reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      else if (code === 0) resolve();
      else reject(new Error(`ffmpeg failed (code ${code}): ${err.trim().split("\n").at(-1) ?? ""}`));
    });
  });
}

/** Is ffmpeg usable for the video? Checks the encoders once per call; cheap (one short run). */
function probeFfmpeg({ ffmpeg = "ffmpeg", run = (cmd, args, cb) => execFile(cmd, args, { timeout: 5000 }, cb) } = {}) {
  return new Promise((resolve) => {
    run(ffmpeg, ["-hide_banner", "-encoders"], (error, stdout) => {
      if (error) return resolve({ available: false, hint: HINT });
      const out = String(stdout);
      resolve(/\blibx264\b/.test(out) && /\baac\b/.test(out) ? { available: true, hint: "" } : { available: false, hint: HINT });
    });
  });
}

/**
 * Make the video: one segment per slide, then join. Written to `out` (a temp name; the caller renames it).
 * @param {object} p
 * @param {{png: string, wav: string|null, seconds: number}[]} p.slides - in play order
 * @param {{w: number, h: number}} p.size
 * @param {string} p.workDir - an empty folder for the segments
 * @param {string} p.out
 * @param {(done: number, total: number) => void} p.onProgress
 * @param {(args: string[], opts: object) => Promise<void>} [p.run] - runFfmpeg (tests)
 * @returns {Promise<{seconds: number}>}
 */
async function buildVideo({ slides, size, workDir, out, onProgress, signal, children, run = runFfmpeg }) {
  const withAudio = slides.some((s) => s.wav);
  const total = slides.length + 1;
  const files = [];
  for (const [i, s] of slides.entries()) {
    const seg = path.join(workDir, `seg-${String(i).padStart(3, "0")}.mp4`);
    onProgress(i, total);
    await run(segmentArgs({ png: s.png, wav: s.wav, seconds: s.seconds, withAudio, ...size, out: seg }), { signal, children });
    files.push(seg);
  }
  onProgress(slides.length, total);
  const list = path.join(workDir, "list.txt");
  fs.writeFileSync(list, concatList(files));
  await run(concatArgs({ listFile: list, out }), { signal, children });
  onProgress(total, total);
  return { seconds: slides.reduce((a, s) => a + s.seconds, 0) };
}

module.exports = { videoSize, stepSeconds, slideHtml, renderSlides, segmentArgs, concatArgs, concatList, progressSeconds, runFfmpeg, probeFfmpeg, buildVideo, FPS, INTRO_SECONDS, END_SECONDS, SILENT_STEP_SECONDS, DEFAULT_WIDTH, HINT };
