"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

/**
 * Reads the text on screenshots with the `tesseract` command line tool (no npm dependency). Everything goes through
 * execFile with a fixed argument list (never a shell), one tesseract at a time, at the lowest CPU priority, so it
 * cannot slow the call. When tesseract is not installed the feature quietly does nothing.
 */

const LANGUAGE = /^[a-z]{3}(\+[a-z]{3})*$/;
const DEFAULT_LANGUAGE = "eng";
const DEFAULT_MAX_CHARS = 4000;
const MAX_CHARS_LIMIT = 20000;
const TIMEOUT_MS = 20000;
const MAX_PENDING = 20;
const MIN_BYTES = 2048;
const MIN_WIDTH = 120;
const MIN_HEIGHT = 40;
const UPSCALE_BELOW = 1500; // timed Teams screenshots are 960 px wide: too small to read, doubled they read well
const PSM = "3"; // fully automatic page segmentation: better than 6 (one uniform block) on slides and tables with mixed layouts
const MIN_ALNUM = 20;
const MIN_WORDS = 3;

/** Hint shown in the live panel and Settings when tesseract is missing. */
const MISSING_HINT = "Reading text on screenshots needs the tesseract command (for example: sudo pacman -S tesseract tesseract-data-eng).";

/** An Error carrying a short `code`, so a log line never needs the message. */
function fail(code) {
  return Object.assign(new Error(code), { code });
}

/** The pixel size of a PNG, JPEG or (extended) WebP from its first bytes; null when unknown. */
function imageSize(file) {
  let buf;
  try {
    const fd = fs.openSync(file, "r");
    try {
      buf = Buffer.alloc(262144);
      buf = buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, 0));
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
  if (buf.length >= 24 && buf.readUInt32BE(0) === 0x89504e47) return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  if (buf.length >= 30 && buf.toString("latin1", 0, 4) === "RIFF" && buf.toString("latin1", 12, 16) === "VP8X") {
    return { width: buf.readUIntLE(24, 3) + 1, height: buf.readUIntLE(27, 3) + 1 };
  }
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) return null;
      const marker = buf[i + 1];
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
      i += 2 + buf.readUInt16BE(i + 2);
    }
  }
  return null;
}

/** A line worth keeping: mostly letters and digits, not the symbol noise OCR makes of a face or a photo. */
function usefulLine(line) {
  const alnum = (line.match(/[\p{L}\p{N}]/gu) ?? []).length;
  return alnum >= 3 && alnum / line.length >= 0.5;
}

/**
 * Tidy what tesseract printed: control characters and runs of spaces collapsed, noise lines dropped, no line starting with
 * "**[" (that is how transcript.md marks a row; same rule as edit.js), capped at `maxChars`. Returns "" when what is left
 * is mostly garbage (under 20 letters or digits, or under 3 words), so a photo of a face adds nothing.
 * @param {unknown} raw
 * @param {number} [maxChars]
 * @returns {string}
 */
function cleanOcrText(raw, maxChars = DEFAULT_MAX_CHARS) {
  const max = Math.max(1, Math.min(MAX_CHARS_LIMIT, Math.round(Number(maxChars)) || DEFAULT_MAX_CHARS));
  const lines = String(raw ?? "")
    .replaceAll(/\r\n?|\f/g, "\n")
    .split("\n")
    .map((l) => l.replaceAll(/\p{Cc}/gu, " ").replaceAll(/\s+/g, " ").trim())
    .filter(usefulLine)
    .map((l) => (l.startsWith("**[") ? ` ${l}` : l));
  const text = lines.join("\n").slice(0, max).trimEnd();
  const alnum = (text.match(/[\p{L}\p{N}]/gu) ?? []).length;
  const words = (text.match(/\p{L}{2,}/gu) ?? []).length;
  return alnum >= MIN_ALNUM && words >= MIN_WORDS ? text : "";
}

/** The first of `names` found as an executable on PATH, or null. */
function findOnPath(names, env = process.env) {
  for (const dir of String(env.PATH ?? "").split(path.delimiter).filter(Boolean)) {
    for (const name of names) {
      try {
        fs.accessSync(path.join(dir, name), fs.constants.X_OK);
        return name;
      } catch {
        // not here
      }
    }
  }
  return null;
}

/**
 * @param {object} o
 * @param {typeof import("node:child_process").execFile} o.execFile
 * @param {object} o.config - the recorder config; `config.ocr` ({enabled, language, maxCharsPerShot}) is read on every use
 * @param {{warn?: Function, debug?: Function}} [o.log] - receives error codes only, never text read from an image
 * @param {object} [o.options] - timeoutMs, maxPending, nice (command name or null), imageMagick (command name or null), platform; for tests
 */
function createOcr({ execFile, config, log = {}, options = {} }) {
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
  const maxPending = options.maxPending ?? MAX_PENDING;
  const platform = options.platform ?? process.platform;
  const nice = "nice" in options ? options.nice : platform === "win32" ? null : findOnPath(["nice"]);
  const magick = "imageMagick" in options ? options.imageMagick : findOnPath(platform === "win32" ? ["magick.exe"] : ["magick", "convert"]);
  const pending = []; // {file, resolve, reject, signal, onAbort}
  let running = false;
  let probe = null;
  let probed = null; // the answer once known, for callers that cannot wait

  const settings = () => (config?.ocr && typeof config.ocr === "object" ? config.ocr : {});

  /** execFile as a promise that is killed on timeout or abort; rejects with a code, never with the output. */
  const run = (cmd, args, { cwd, signal, limit = timeoutMs } = {}) =>
    new Promise((resolve, reject) => {
      let done = false;
      let child = null;
      const kill = () => {
        try {
          child?.kill("SIGKILL");
        } catch {
          // already gone
        }
      };
      const finish = (fn, value) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        fn(value);
      };
      const onAbort = () => {
        kill();
        finish(reject, fail("CANCELLED"));
      };
      const timer = setTimeout(() => {
        kill();
        finish(reject, fail("TIMEOUT"));
      }, limit);
      timer.unref?.();
      if (signal?.aborted) return onAbort();
      signal?.addEventListener("abort", onAbort, { once: true });
      try {
        child = execFile(cmd, args, { cwd, env: { ...process.env, OMP_THREAD_LIMIT: "1" }, timeout: limit, killSignal: "SIGKILL", maxBuffer: 4 * 1024 * 1024, encoding: "utf8", windowsHide: true }, (error, stdout) => {
          if (!error) return finish(resolve, String(stdout ?? ""));
          finish(reject, fail(error.code === "ENOENT" ? "UNAVAILABLE" : String(error.code ?? error.signal ?? "FAILED")));
        });
      } catch (error) {
        finish(reject, fail(String(error?.code ?? "FAILED")));
      }
    });

  /** Whether `tesseract --version` works. A yes is kept; a no is asked again after a minute (a slow first start is not "not installed"). */
  const available = () => {
    probe ??= run("tesseract", ["--version"], { limit: 5000 }).then(
      () => (probed = true),
      () => {
        setTimeout(() => {
          probe = null;
          probed = null;
        }, 60000).unref?.();
        return (probed = false);
      },
    );
    return probe;
  };

  /** The language list from the config when valid, else English. */
  const language = () => {
    const l = String(settings().language ?? "").trim().toLowerCase();
    return LANGUAGE.test(l) ? l : DEFAULT_LANGUAGE;
  };

  /** Doubles a small image into a temp folder (ImageMagick, when installed); null when not possible. The caller removes `dir`. */
  const upscale = async (file, signal) => {
    const name = path.basename(file);
    if (!magick || !/^[\w.-]+$/.test(name) || name.startsWith("-")) return null;
    let dir = null;
    try {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), "t2-ocr-"));
      const out = path.join(dir, "big.png");
      await run(magick, ["-limit", "memory", "256MiB", "-limit", "time", "15", `./${name}`, "-resize", "200%", out], { cwd: path.dirname(file), signal, limit: 10000 }); // cwd and ./name: the folder's own name never reaches ImageMagick's parser
      return { file: out, dir };
    } catch (error) {
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
      if (error.code === "CANCELLED") throw error;
      return null;
    }
  };

  const recognizeNow = async (file, signal) => {
    const started = Date.now();
    if (!(await available())) throw fail("UNAVAILABLE");
    let bytes;
    try {
      bytes = fs.statSync(file).size;
    } catch {
      throw fail("ENOENT");
    }
    const size = imageSize(file);
    if (bytes < MIN_BYTES || (size && (size.width < MIN_WIDTH || size.height < MIN_HEIGHT))) return { text: "", ms: 0, skipped: "small" };
    const big = size && size.width < UPSCALE_BELOW ? await upscale(file, signal) : null;
    try {
      // The image is one argument after the program name and always absolute, so a name with spaces, quotes or a leading dash cannot be read as an option.
      const target = big ? big.file : path.resolve(file);
      const args = [target, "stdout", "-l", language(), "--psm", PSM];
      const [cmd, argv] = nice ? [nice, ["-n", "19", "tesseract", ...args]] : ["tesseract", args];
      const stdout = await run(cmd, argv, { signal });
      return { text: cleanOcrText(stdout, settings().maxCharsPerShot ?? DEFAULT_MAX_CHARS), ms: Date.now() - started };
    } finally {
      if (big) fs.rmSync(big.dir, { recursive: true, force: true });
    }
  };

  const pump = async () => {
    if (running) return;
    running = true;
    while (pending.length > 0) {
      const job = pending.shift();
      job.signal?.removeEventListener("abort", job.onAbort);
      try {
        job.resolve(await recognizeNow(job.file, job.signal));
      } catch (error) {
        if (error.code !== "CANCELLED") log.warn?.("[Recorder] OCR failed", { code: error.code });
        job.reject(error);
      }
    }
    running = false;
  };

  /**
   * Read the text of one image. Jobs run one at a time in the order given; beyond `maxPending` waiting jobs the OLDEST is dropped
   * (rejected with code DROPPED). Resolves with `{text, ms}` (text "" for an image too small or with nothing readable);
   * rejects with an Error whose `code` is UNAVAILABLE, TIMEOUT, CANCELLED, DROPPED or an exit code.
   * @param {string} imagePath
   * @param {{signal?: AbortSignal}} [o]
   * @returns {Promise<{text: string, ms: number, skipped?: string}>}
   */
  const recognize = (imagePath, { signal } = {}) =>
    new Promise((resolve, reject) => {
      if (typeof imagePath !== "string" || !imagePath || imagePath.includes("\0")) return reject(fail("BAD_PATH"));
      if (signal?.aborted) return reject(fail("CANCELLED"));
      const job = { file: imagePath, resolve, reject, signal };
      job.onAbort = () => {
        const at = pending.indexOf(job);
        if (at >= 0) pending.splice(at, 1);
        reject(fail("CANCELLED"));
      };
      signal?.addEventListener("abort", job.onAbort, { once: true });
      pending.push(job);
      while (pending.length > maxPending) {
        const old = pending.shift();
        old.signal?.removeEventListener("abort", old.onAbort);
        old.reject(fail("DROPPED"));
      }
      pump();
    });

  return {
    available,
    known: () => probed,
    enabled: () => settings().enabled === true,
    maxChars: () => Math.max(1, Math.min(MAX_CHARS_LIMIT, Math.round(Number(settings().maxCharsPerShot)) || DEFAULT_MAX_CHARS)),
    recognize,
    pendingCount: () => pending.length + (running ? 1 : 0),
  };
}

module.exports = { createOcr, cleanOcrText, imageSize, MISSING_HINT, LANGUAGE };
