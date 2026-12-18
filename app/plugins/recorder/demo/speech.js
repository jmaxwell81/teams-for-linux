"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawn, execFile } = require("node:child_process");

// Text to speech for the demo video, offline only. Engines, in 'auto' order: Piper, espeak-ng, then recorder.demo.tts.command.
// The text always goes through a temp file; commands are started with an argument array (never a shell).

const TTS_DIR = path.join(os.homedir(), ".local", "share", "teams-ii", "tts");
const VOICE_DIR = path.join(TTS_DIR, "voices");
const DEFAULT_VOICE = "en_US-lessac-medium";
const MAX_TEXT = 600;
const STEP_TIMEOUT_MS = 60000;
const SETUP_HINT = "Run scripts/setup-demo-tts.sh from the Teams II source folder once (it installs Piper and one English voice, about 60 MB), then open this dialog again. Without it the video has no voice.";
const ENGINES = ["auto", "piper", "espeak-ng", "command"];

/** A command template split into words (quotes group, no shell). Returns null when it is empty or a quote is open. */
function splitCommand(template) {
  const words = [];
  let cur = "";
  let quote = null;
  let any = false;
  for (const ch of String(template ?? "")) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      any = true;
    } else if (/\s/.test(ch)) {
      if (cur || any) words.push(cur);
      cur = "";
      any = false;
    } else cur += ch;
  }
  if (quote) return null;
  if (cur || any) words.push(cur);
  return words.length ? words : null;
}

/** The word list of a custom command with {text_file} and {out_wav} filled in. */
function fillCommand(words, textFile, outWav) {
  return words.map((w) => w.replaceAll("{text_file}", textFile).replaceAll("{out_wav}", outWav));
}

const realEnv = () => ({
  which: (name) => {
    for (const dir of String(process.env.PATH ?? "").split(path.delimiter)) {
      if (!dir) continue;
      const f = path.join(dir, name);
      try {
        fs.accessSync(f, fs.constants.X_OK);
        if (fs.statSync(f).isFile()) return f;
      } catch {
        // next
      }
    }
    return null;
  },
  exists: (f) => {
    try {
      return fs.statSync(f).isFile();
    } catch {
      return false;
    }
  },
  listVoices: (dir) => {
    try {
      return fs.readdirSync(dir).filter((n) => n.endsWith(".onnx")).sort();
    } catch {
      return [];
    }
  },
  hasPythonPiper: (python) =>
    new Promise((resolve) => {
      execFile(python, ["-c", "import piper"], { timeout: 4000 }, (error) => resolve(!error));
    }),
});

/** The voice file for a piper run: recorder.demo.tts.voice (a path, or a name in the voices folder), else the default voice, else any voice there. */
function resolveVoice(voice, env, voiceDir = VOICE_DIR) {
  const v = String(voice ?? "").trim();
  if (v) {
    const f = path.isAbsolute(v) ? v : path.join(voiceDir, v.endsWith(".onnx") ? v : `${v}.onnx`);
    return env.exists(f) ? f : null;
  }
  const names = env.listVoices(voiceDir);
  const pick = names.find((n) => n === `${DEFAULT_VOICE}.onnx`) ?? names[0];
  return pick ? path.join(voiceDir, pick) : null;
}

/**
 * Find a speech engine.
 * @param {{engine?: string, voice?: string, command?: string}} opts - recorder.demo.tts
 * @param {object} [env] - { which, exists, listVoices, hasPythonPiper } (tests)
 * @returns {Promise<{available: boolean, engine: string, voice: string, hint: string, spec: object|null}>}
 *   spec: { id, build(textFile, outWav) -> { cmd, args, stdinFile? } }
 */
async function detectEngine(opts = {}, env = realEnv(), { ttsDir = TTS_DIR } = {}) {
  const wanted = ENGINES.includes(opts.engine) ? opts.engine : "auto";
  const voiceDir = path.join(ttsDir, "voices");
  const tryPiper = async () => {
    const voice = resolveVoice(opts.voice, env, voiceDir);
    let launch = null;
    const bin = env.which("piper") ?? (env.exists(path.join(ttsDir, "venv", "bin", "piper")) ? path.join(ttsDir, "venv", "bin", "piper") : null);
    if (bin) launch = { cmd: bin, pre: [] };
    else {
      const python = env.exists(path.join(ttsDir, "venv", "bin", "python")) ? path.join(ttsDir, "venv", "bin", "python") : env.which("python3");
      if (python && (await env.hasPythonPiper(python))) launch = { cmd: python, pre: ["-m", "piper"] };
    }
    if (!launch) return { missing: "Piper is not installed." };
    if (!voice) return { missing: "Piper has no voice file." };
    return { available: true, engine: "piper", voice: path.basename(voice, ".onnx"), spec: { id: `piper:${path.basename(voice)}`, build: (textFile, outWav) => ({ cmd: launch.cmd, args: [...launch.pre, "--model", voice, "--output_file", outWav], stdinFile: textFile }) } };
  };
  const tryEspeak = () => {
    const bin = env.which("espeak-ng");
    if (!bin) return { missing: "espeak-ng is not installed." };
    const voice = String(opts.voice ?? "").trim();
    const v = /^[A-Za-z0-9_+-]{1,40}$/.test(voice) ? voice : "";
    return { available: true, engine: "espeak-ng", voice: v || "default", spec: { id: `espeak-ng:${v}`, build: (textFile, outWav) => ({ cmd: bin, args: ["-f", textFile, "-w", outWav, ...(v ? ["-v", v] : [])] }) } };
  };
  const tryCommand = () => {
    const words = splitCommand(opts.command);
    if (!words) return { missing: "recorder.demo.tts.command is not set." };
    if (!words.some((w) => w.includes("{text_file}")) || !words.some((w) => w.includes("{out_wav}"))) return { missing: "recorder.demo.tts.command needs {text_file} and {out_wav}." };
    return { available: true, engine: "command", voice: "", spec: { id: `command:${crypto.createHash("sha1").update(words.join("\0")).digest("hex").slice(0, 10)}`, build: (textFile, outWav) => { const [cmd, ...args] = fillCommand(words, textFile, outWav); return { cmd, args }; } } };
  };
  const order = wanted === "auto" ? ["piper", "espeak-ng", "command"] : [wanted];
  let last = "";
  for (const name of order) {
    const r = name === "piper" ? await tryPiper() : name === "espeak-ng" ? tryEspeak() : tryCommand();
    if (r.available) return { available: true, engine: r.engine, voice: r.voice, hint: "", spec: r.spec };
    last = r.missing;
  }
  return { available: false, engine: wanted === "auto" ? "" : wanted, voice: "", hint: `${wanted === "auto" ? "No speech engine was found." : last} ${SETUP_HINT}`, spec: null };
}

/** The length in seconds of a PCM WAV file (RIFF chunks walked), or null when it is not one. */
function wavSeconds(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 44 || buf.toString("latin1", 0, 4) !== "RIFF" || buf.toString("latin1", 8, 12) !== "WAVE") return null;
  let byteRate = 0;
  let pos = 12;
  while (pos + 8 <= buf.length) {
    const id = buf.toString("latin1", pos, pos + 4);
    let size = buf.readUInt32LE(pos + 4);
    if (id === "fmt " && pos + 20 <= buf.length) byteRate = buf.readUInt32LE(pos + 16);
    if (id === "data") {
      if (size === 0xffffffff || pos + 8 + size > buf.length) size = buf.length - pos - 8; // a streamed file does not know its length
      return byteRate > 0 ? size / byteRate : null;
    }
    pos += 8 + size + (size % 2);
  }
  return null;
}

/** Plain text for the engine: no markdown marks or links, one paragraph, at most 600 characters. */
function speakable(text) {
  return String(text ?? "").replaceAll(/\bhttps?:\/\/\S+/gi, " ").replaceAll(/[*_`#<>]+/g, " ").replaceAll(/\p{Cc}/gu, " ").replaceAll(/\s+/g, " ").trim().slice(0, MAX_TEXT);
}

/**
 * Speak `text` into a WAV file, or reuse the cached one (cache name = hash of engine and text).
 * @param {object} p
 * @param {string} p.text
 * @param {{id: string, build: Function}} p.spec - from detectEngine
 * @param {string} p.cacheDir
 * @param {AbortSignal} [p.signal]
 * @param {Set<object>} [p.children] - running children, so the caller can kill them
 * @param {number} [p.timeoutMs]
 * @returns {Promise<{wav: string, seconds: number}>}
 */
async function synthesize({ text, spec, cacheDir, signal, children = new Set(), timeoutMs = STEP_TIMEOUT_MS }) {
  const said = speakable(text);
  if (!said) throw new Error("nothing to say");
  const key = crypto.createHash("sha1").update(`${spec.id}\0${said}`).digest("hex");
  const wav = path.join(cacheDir, `${key}.wav`);
  const known = (() => {
    try {
      return wavSeconds(fs.readFileSync(wav));
    } catch {
      return null;
    }
  })();
  if (known) return { wav, seconds: known };
  fs.mkdirSync(cacheDir, { recursive: true });
  const textFile = path.join(cacheDir, `${key}.txt`);
  const part = path.join(cacheDir, `${key}.part.wav`);
  fs.writeFileSync(textFile, said, { mode: 0o600 });
  try {
    signal?.throwIfAborted();
    const { cmd, args, stdinFile } = spec.build(textFile, part);
    await new Promise((resolve, reject) => {
      const child = spawn(cmd, args, { stdio: [stdinFile ? "pipe" : "ignore", "ignore", "ignore"], shell: false });
      children.add(child);
      const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
      const onAbort = () => child.kill("SIGKILL");
      signal?.addEventListener("abort", onAbort, { once: true });
      if (stdinFile) {
        child.stdin.on("error", () => {});
        fs.createReadStream(stdinFile).pipe(child.stdin);
      }
      child.on("error", (e) => {
        cleanup();
        reject(e);
      });
      child.on("close", (code, sig) => {
        cleanup();
        if (signal?.aborted) reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
        else if (code === 0) resolve();
        else reject(new Error(sig ? "speech engine timed out" : `speech engine exited with code ${code}`));
      });
      function cleanup() {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        children.delete(child);
      }
    });
    const seconds = wavSeconds(fs.readFileSync(part));
    if (!seconds || seconds < 0.2) throw new Error("the speech engine made no usable audio");
    fs.renameSync(part, wav);
    return { wav, seconds };
  } finally {
    fs.rmSync(textFile, { force: true });
    fs.rmSync(part, { force: true });
  }
}

module.exports = { detectEngine, synthesize, wavSeconds, speakable, splitCommand, fillCommand, resolveVoice, TTS_DIR, VOICE_DIR, SETUP_HINT, MAX_TEXT };
