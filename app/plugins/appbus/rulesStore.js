"use strict";

// The rules file of this app: appbus-rules.json in the plugin's data dir, validated, versioned, watched, with history.
// An invalid file never replaces the rules in force: the previous rules stay and the error is exposed.

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { validateRules, LIMITS } = require("./validator");

const FILE = "appbus-rules.json";
const HISTORY_DIR = "appbus-rules-history";
const HISTORY_KEEP = 20;
const DEBOUNCE_MS = 150;

const hashOf = (text) => crypto.createHash("sha256").update(text).digest("hex").slice(0, 16);
const serialize = (doc) => `${JSON.stringify(doc, null, 2)}\n`;

class RulesStore {
  #dir;
  #file;
  #hist;
  #doc;
  #text = "";
  #error = null;
  #watcher = null;
  #timer = null;
  #onChange;
  #defaults;
  #seed;

  /**
   * @param {object} o
   * @param {string} o.dir - the plugin data dir
   * @param {{ingress: string, egress: string}} o.defaults - written into a new file
   * @param {object[]} [o.seedRules] - rules written into a new file
   * @param {(info: {version: number, hash: string}) => void} [o.onChange] - rules in force changed
   */
  constructor({ dir, defaults, seedRules = [], onChange = () => {} }) {
    this.#seed = seedRules;
    this.#dir = dir;
    this.#file = path.join(dir, FILE);
    this.#hist = path.join(dir, HISTORY_DIR);
    this.#defaults = defaults;
    this.#onChange = onChange;
    this.#doc = { version: 0, defaults, rules: [] };
  }

  get file() {
    return this.#file;
  }

  /** Read the file (creating it when missing) and start watching it. */
  start() {
    fs.mkdirSync(this.#dir, { recursive: true, mode: 0o700 });
    if (!fs.existsSync(this.#file)) this.#write({ version: 1, defaults: this.#defaults, rules: this.#seed });
    this.reload();
    try {
      this.#watcher = fs.watch(this.#dir, (_event, name) => {
        if (name === FILE) this.#debounce();
      });
      this.#watcher.on("error", () => {});
    } catch {
      // no watch support: edits apply on restart or through the MCP tools
    }
  }

  stop() {
    clearTimeout(this.#timer);
    this.#watcher?.close();
    this.#watcher = null;
  }

  #debounce() {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.reload(), DEBOUNCE_MS);
    this.#timer.unref?.();
  }

  #write(doc) {
    const text = serialize(doc);
    const tmp = `${this.#file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, text, { mode: 0o600 });
    fs.renameSync(tmp, this.#file);
    return text;
  }

  #archive(doc, text) {
    if (!(doc.version > 0)) return;
    fs.mkdirSync(this.#hist, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(this.#hist, `v${String(doc.version).padStart(8, "0")}.json`), text, { mode: 0o600 });
    const files = fs.readdirSync(this.#hist).filter((f) => /^v\d{8}\.json$/.test(f)).sort();
    for (const f of files.slice(0, Math.max(0, files.length - HISTORY_KEEP))) fs.rmSync(path.join(this.#hist, f), { force: true });
  }

  /** Re-read the file. A file that fails validation, or whose content changed without a higher version, is ignored. */
  reload() {
    let text;
    try {
      text = fs.readFileSync(this.#file, "utf8");
    } catch (error) {
      this.#error = { at: Date.now(), errors: [{ pointer: "/", message: `cannot read the rules file (${error.code ?? "error"})` }] };
      return false;
    }
    if (text === this.#text) {
      this.#error = null;
      return true;
    }
    const fail = (errors) => {
      this.#error = { at: Date.now(), errors };
      return false;
    };
    if (Buffer.byteLength(text) > LIMITS.fileBytes) return fail([{ pointer: "/", message: "rules file is larger than 64 KiB" }]);
    let doc;
    try {
      doc = JSON.parse(text);
    } catch (error) {
      return fail([{ pointer: "/", message: `not valid JSON: ${error.message.slice(0, 120)}` }]);
    }
    const v = validateRules(doc, { bytes: Buffer.byteLength(text) });
    if (!v.ok) return fail(v.errors);
    if (this.#doc.version > 0 && doc.version <= this.#doc.version) return fail([{ pointer: "/version", message: `must be higher than the version in force (${this.#doc.version})` }]);
    const previous = this.#text ? { doc: this.#doc, text: this.#text } : null;
    this.#doc = doc;
    this.#text = text;
    this.#error = null;
    try {
      if (previous) this.#archive(previous.doc, previous.text);
      this.#archive(doc, text);
    } catch {
      // history is best effort
    }
    this.#onChange({ version: doc.version, hash: hashOf(text) });
    return true;
  }

  /** The rules in force. */
  get doc() {
    return this.#doc;
  }

  /** { doc, version, hash, error } where error is { at, errors } while the file on disk is invalid. */
  get() {
    return { doc: this.#doc, version: this.#doc.version, hash: hashOf(this.#text || serialize(this.#doc)), error: this.#error };
  }

  /**
   * Replace the rules. `expectedVersion` must be the version in force; the new document gets expectedVersion + 1.
   * @returns {{ok: true, version: number, hash: string} | {ok: false, code: "stale"|"invalid", message: string, errors?: object[], current?: number}}
   */
  set(doc, expectedVersion) {
    if (expectedVersion !== this.#doc.version) return { ok: false, code: "stale", message: `expected_version ${expectedVersion} is not the current version ${this.#doc.version}; read the rules again`, current: this.#doc.version };
    const next = { ...(doc && typeof doc === "object" ? doc : {}), version: expectedVersion + 1 };
    if (doc?.version !== undefined && doc.version !== expectedVersion + 1) return { ok: false, code: "invalid", message: "version must be expected_version + 1 (or omitted)", errors: [{ pointer: "/version", message: "must be expected_version + 1" }] };
    const text = serialize(next);
    const v = validateRules(next, { bytes: Buffer.byteLength(text) });
    if (!v.ok) return { ok: false, code: "invalid", message: "the rules document is invalid", errors: v.errors };
    this.#commit(next);
    return { ok: true, version: next.version, hash: hashOf(this.#text) };
  }

  #commit(next) {
    const previous = { doc: this.#doc, text: serialize(this.#doc) };
    const text = this.#write(next);
    this.#archive(previous.doc, previous.text);
    this.#archive(next, text);
    this.#doc = next;
    this.#text = text;
    this.#error = null;
    this.#onChange({ version: next.version, hash: hashOf(text) });
  }

  /** The versions kept: [{ version, hash, rules, bytes }] newest first. */
  history() {
    let files;
    try {
      files = fs.readdirSync(this.#hist).filter((f) => /^v\d{8}\.json$/.test(f)).sort().reverse();
    } catch {
      return [];
    }
    return files.flatMap((f) => {
      try {
        const text = fs.readFileSync(path.join(this.#hist, f), "utf8");
        const doc = JSON.parse(text);
        return [{ version: doc.version, hash: hashOf(text), rules: Array.isArray(doc.rules) ? doc.rules.length : 0, bytes: Buffer.byteLength(text) }];
      } catch {
        return [];
      }
    });
  }

  /** Restore a kept version as a new version (current + 1). */
  rollback(version, expectedVersion = this.#doc.version) {
    const f = path.join(this.#hist, `v${String(version).padStart(8, "0")}.json`);
    let old;
    try {
      old = JSON.parse(fs.readFileSync(f, "utf8"));
    } catch {
      return { ok: false, code: "unknown", message: `version ${version} is not in the history` };
    }
    return this.set({ ...old, version: undefined }, expectedVersion);
  }
}

module.exports = { RulesStore, FILE, HISTORY_DIR, HISTORY_KEEP, hashOf };
