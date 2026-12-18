"use strict";

const fs = require("node:fs");
const { mdText, escapeHtml, PACK_CSS } = require("../meetingPack");
const { msToTimestamp } = require("../format");

// The written demo: demo.md (images by relative link) and the HTML that is printed to demo.pdf. The builders are pure; every text
// is escaped (a model's or a transcript's words are plain paragraphs, never Markdown or HTML).

const STEP_IMAGE = /^step-\d{2,3}\.(jpg|png)$/;
const MAX_WIDTH = 1600;
const TINY_PIXELS = 160 * 160; // an image this small stays a PNG: JPEG blurs it and saves nothing

const stepImageName = (n, ext) => `step-${String(n).padStart(2, "0")}.${ext}`;
const dateText = (iso) => (Number.isNaN(Date.parse(iso)) ? "" : new Date(iso).toISOString().slice(0, 16).replace("T", " ") + " UTC");
const rangeText = (r) => `${msToTimestamp(r.startMs)} to ${msToTimestamp(r.endMs)}`;
const atText = (elapsed) => `at ${elapsed} in the recording`;

/**
 * demo.md. model: { title, intro, steps: [{ title, explanation, elapsed, image }], about: { recordingTitle, recordedAt, range } }.
 * Images are referenced as images/<name> and must match the fixed name pattern.
 */
function buildMarkdown(model) {
  const out = [`# ${mdText(model.title)}`, "", mdText(model.intro), ""];
  model.steps.forEach((s, i) => {
    out.push(`## Step ${i + 1}: ${mdText(s.title)}`, "");
    if (STEP_IMAGE.test(s.image)) out.push(`![${mdText(`Step ${i + 1}: ${s.title}`)}](images/${s.image})`, "");
    out.push(mdText(s.explanation), "", `_${mdText(atText(s.elapsed))}_`, "");
  });
  const when = dateText(model.about.recordedAt);
  out.push("---", "", "## About this demo", "", `- Recording: ${mdText(model.about.recordingTitle)}`);
  if (when) out.push(`- Recorded: ${mdText(when)}`);
  out.push(`- Range: ${mdText(rangeText(model.about.range))}`, `- Steps: ${model.steps.length}`, "");
  return out.join("\n");
}

const DEMO_CSS = `${PACK_CSS}.step{break-inside:avoid;page-break-inside:avoid;margin:0 0 16pt}.step h2{margin-top:0}.step img{display:block;max-width:100%;max-height:150mm;margin:6pt 0;border:1px solid #ccc}.step p{margin:4pt 0}.at{color:#666;font-size:9pt;font-style:italic}.intro{font-size:12pt;margin:6pt 0 14pt}`;

/** The HTML the PDF is printed from: one section per step, images scaled to the page width. No script; images only from file: URLs. */
function buildHtml(model, imageUrl) {
  const body = [`<h1>${escapeHtml(model.title)}</h1>`, `<p class="intro">${escapeHtml(model.intro)}</p>`];
  model.steps.forEach((s, i) => {
    const img = STEP_IMAGE.test(s.image) ? `<img src="${escapeHtml(imageUrl(s.image))}" alt="${escapeHtml(`Step ${i + 1}: ${s.title}`)}">` : "";
    body.push(`<section class="step"><h2>Step ${i + 1}: ${escapeHtml(s.title)}</h2>${img}<p>${escapeHtml(s.explanation)}</p><p class="at">${escapeHtml(atText(s.elapsed))}</p></section>`);
  });
  const when = dateText(model.about.recordedAt);
  body.push(`<footer><strong>About this demo</strong><br>Recording: ${escapeHtml(model.about.recordingTitle)}${when ? `<br>Recorded: ${escapeHtml(when)}` : ""}<br>Range: ${escapeHtml(rangeText(model.about.range))}<br>Steps: ${model.steps.length}</footer>`);
  return `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src file:; style-src 'unsafe-inline'"><title>${escapeHtml(model.title)}</title><style>${DEMO_CSS}</style></head><body>\n${body.join("\n")}\n</body></html>\n`;
}

/**
 * Copy a screenshot into the demo as images/step-NN.jpg: at most 1600 px wide, JPEG quality 85; a tiny image stays a PNG.
 * `decode` is nativeImage-shaped so tests can run without Electron.
 * @param {string} src - absolute path of the recording's image
 * @param {string} destDir - the images folder
 * @param {number} n - the step number
 * @param {(file: string) => {isEmpty: () => boolean, getSize: () => {width: number, height: number}, resize: Function, toJPEG: Function, toPNG: Function}} [decode]
 * @returns {{name: string, width: number, height: number}}
 */
function copyStepImage(src, destDir, n, decode = (f) => require("electron").nativeImage.createFromPath(f)) {
  const img = decode(src);
  if (!img || img.isEmpty()) throw new Error("image could not be read");
  const { width, height } = img.getSize();
  const tiny = width * height <= TINY_PIXELS;
  let use = img;
  let w = width;
  let h = height;
  if (!tiny && width > MAX_WIDTH) {
    w = MAX_WIDTH;
    h = Math.max(1, Math.round((height * MAX_WIDTH) / width));
    use = img.resize({ width: w, height: h, quality: "best" });
  }
  const name = stepImageName(n, tiny ? "png" : "jpg");
  fs.mkdirSync(destDir, { recursive: true });
  fs.writeFileSync(`${destDir}/${name}`, tiny ? use.toPNG() : use.toJPEG(85));
  return { name, width: w, height: h };
}

module.exports = { buildMarkdown, buildHtml, copyStepImage, stepImageName, STEP_IMAGE, MAX_WIDTH };
