"use strict";

const fs = require("node:fs");
const crypto = require("node:crypto");
const { writeFileAtomic } = require("./session");

// The recorder vocabulary ("Names & terms"): replacement rules {from, to, wholeWord, caseSensitive} and plain known-good
// terms {term}. Applied to captions and speech-to-text as they are recorded (session.js), offered after an inline edit
// (suggestFromEdit), and listed in the summary prompt. Stored as one small JSON file in the app data folder
// (recorder-vocabulary.json), next to the recorder's other state files, so it is shared by every recording.

const MAX_ENTRIES = 2000;
const MAX_FIELD = 200;
const MIN_FUZZY_LEN = 5;
const MAX_DIFF_TOKENS = 400;
const MAX_HUNK_WORDS = 3;
const MAX_SUGGESTIONS = 3;
const NOTE_MAX_CHARS = 3000;

const WORD = /\p{L}[\p{L}\p{M}]*/gu;
const escapeRegExp = (s) => s.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
const clip = (s) => String(s ?? "").replaceAll(/\p{Cc}/gu, " ").replaceAll(/\s+/g, " ").trim().slice(0, MAX_FIELD);
const newId = () => crypto.randomBytes(5).toString("hex");

/** A clean entry (with an id) from user input, or null when it is unusable. */
function normalizeEntry(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = typeof raw.id === "string" && /^[\w-]{1,40}$/.test(raw.id) ? raw.id : newId();
  if (typeof raw.term === "string" && raw.from === undefined) {
    const term = clip(raw.term);
    return term ? { id, kind: "term", term } : null;
  }
  const from = clip(raw.from);
  const to = clip(raw.to);
  if (!from || from === to) return null;
  return { id, kind: "rule", from, to, wholeWord: raw.wholeWord !== false, caseSensitive: raw.caseSensitive === true };
}

/** One bulk-add line: "wrong => right" is a rule, anything else a term. */
function parseLine(line) {
  const i = String(line).indexOf("=>");
  if (i < 0) return normalizeEntry({ term: line });
  return normalizeEntry({ from: line.slice(0, i), to: line.slice(i + 2) });
}

function ruleRegExp(rule) {
  const body = escapeRegExp(rule.from);
  const source = rule.wholeWord ? String.raw`(?<![\p{L}\p{N}_])${body}(?![\p{L}\p{N}_])` : body;
  return new RegExp(source, rule.caseSensitive ? "gu" : "giu");
}

/** True when a and b are exactly one insertion, deletion or substitution apart. */
function oneEditApart(a, b) {
  if (Math.abs(a.length - b.length) > 1 || a === b) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1);
  const [long, short] = a.length > b.length ? [a, b] : [b, a];
  return long.slice(i + 1) === short.slice(i);
}

/** Words of the saved terms that are long enough to fix a near-miss against. */
function fuzzyTargets(terms) {
  const words = new Set();
  for (const t of terms) for (const w of t.match(WORD) ?? []) words.add(w);
  return [...words];
}

/**
 * Fix a near-miss of a saved name or term, only when it is very safe: the word has 5+ letters, is exactly one edit away
 * from a known word, starts with the same letter, is not just a plural of it, and a name written with a capital is only
 * matched by a capitalised word. A word that is itself a saved word, or that two different saved words could claim, stays.
 */
function fuzzyFix(text, terms) {
  const targets = fuzzyTargets(terms);
  const known = new Set(targets.map((w) => w.toLowerCase()));
  const long = targets.filter((w) => w.length >= MIN_FUZZY_LEN);
  if (long.length === 0) return text;
  return text.replaceAll(WORD, (w) => {
    const lw = w.toLowerCase();
    if (w.length < MIN_FUZZY_LEN || known.has(lw)) return w;
    const found = new Set();
    for (const t of long) {
      const lt = t.toLowerCase();
      if (lt[0] !== lw[0] || !oneEditApart(lw, lt) || lw === `${lt}s` || lt === `${lw}s`) continue;
      if (t[0] !== lt[0] && w[0] === lw[0]) continue; // "Smith" is a name: do not turn a lower-case word into it
      found.add(t);
    }
    if (found.size !== 1) return w;
    const [fix] = found;
    return w === w.toUpperCase() ? fix.toUpperCase() : fix;
  });
}

/**
 * Apply the vocabulary to a caption or speech-to-text line.
 * @param {string} text
 * @param {{rules?: object[], terms?: string[]}} vocab
 * @returns {{text: string, changed: boolean}}
 */
function applyVocabulary(text, vocab) {
  let out = String(text ?? "");
  for (const rule of vocab?.rules ?? []) out = out.replace(ruleRegExp(rule), () => rule.to);
  if (vocab?.terms?.length) out = fuzzyFix(out, vocab.terms);
  return { text: out, changed: out !== text };
}

/**
 * The word-level difference between a row before and after the user's edit, as offers to save: [{from, to}].
 * Only a replaced run of at most 3 words counts (not an insertion or a deletion), at most 3 such runs, so a rewritten
 * sentence offers nothing. Case and inner punctuation count; punctuation around a word does not.
 * @returns {{from: string, to: string}[]}
 */
function suggestFromEdit(before, after) {
  const core = (w) => w.replaceAll(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
  const split = (s) => String(s ?? "").split(/\s+/).map(core).filter(Boolean);
  const a = split(before);
  const b = split(after);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const x = a.slice(head, a.length - tail);
  const y = b.slice(head, b.length - tail);
  if (x.length > MAX_DIFF_TOKENS || y.length > MAX_DIFF_TOKENS) return [];
  // Longest common subsequence of the changed middle, then the runs between the matches.
  const lcs = Array.from({ length: x.length + 1 }, () => new Array(y.length + 1).fill(0));
  for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) lcs[i][j] = x[i] === y[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  const hunks = [];
  let i = 0;
  let j = 0;
  let cur = { from: [], to: [] };
  const close = () => {
    if (cur.from.length || cur.to.length) hunks.push(cur);
    cur = { from: [], to: [] };
  };
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) {
      close();
      i++;
      j++;
    } else if (j >= y.length || (i < x.length && lcs[i + 1][j] >= lcs[i][j + 1])) cur.from.push(x[i++]);
    else cur.to.push(y[j++]);
  }
  close();
  if (hunks.length === 0 || hunks.length > MAX_SUGGESTIONS) return [];
  const ok = (h) => h.from.length > 0 && h.to.length > 0 && h.from.length <= MAX_HUNK_WORDS && h.to.length <= MAX_HUNK_WORDS;
  return hunks.filter(ok).map((h) => ({ from: h.from.join(" "), to: h.to.join(" ") })).filter((s) => s.from !== s.to);
}

/** The saved list, read and written as one JSON file. A missing or damaged file is an empty list. */
class VocabularyStore {
  #file;
  #entries = null;

  constructor({ file = null } = {}) {
    this.#file = file;
  }

  #load() {
    if (this.#entries) return this.#entries;
    this.#entries = [];
    if (!this.#file) return this.#entries;
    try {
      const data = JSON.parse(fs.readFileSync(this.#file, "utf8"));
      this.#entries = (Array.isArray(data?.entries) ? data.entries : []).map(normalizeEntry).filter(Boolean).slice(0, MAX_ENTRIES);
    } catch {
      // first use, or a damaged file: start empty
    }
    return this.#entries;
  }

  #save() {
    if (!this.#file) return;
    writeFileAtomic(this.#file, JSON.stringify({ version: 1, entries: this.#entries }, null, 2));
  }

  list() {
    return this.#load().map((e) => ({ ...e }));
  }

  /** What applyVocabulary reads. */
  snapshot() {
    const entries = this.#load();
    return { rules: entries.filter((e) => e.kind === "rule"), terms: entries.filter((e) => e.kind === "term").map((e) => e.term) };
  }

  apply(text) {
    return applyVocabulary(text, this.snapshot());
  }

  /** Add (or, for the same wrong word or the same term, update) one entry. @returns {{ok: boolean, error?: string, entry?: object}} */
  add(raw) {
    const entry = normalizeEntry({ ...raw, id: undefined });
    if (!entry) return { ok: false, error: "Enter a word or phrase (and, for a replacement, a different word to use instead)." };
    const entries = this.#load();
    const same = entries.find((e) => e.kind === entry.kind && (e.kind === "term" ? e.term.toLowerCase() === entry.term.toLowerCase() : e.from.toLowerCase() === entry.from.toLowerCase()));
    if (same) {
      Object.assign(same, { ...entry, id: same.id });
      this.#save();
      return { ok: true, entry: { ...same } };
    }
    if (entries.length >= MAX_ENTRIES) return { ok: false, error: `The list is full (${MAX_ENTRIES} entries).` };
    entries.push(entry);
    this.#save();
    return { ok: true, entry: { ...entry } };
  }

  update(id, raw) {
    const entries = this.#load();
    const at = entries.findIndex((e) => e.id === id);
    if (at < 0) return { ok: false, error: "That entry no longer exists." };
    const entry = normalizeEntry({ ...raw, id });
    if (!entry) return { ok: false, error: "Enter a word or phrase (and, for a replacement, a different word to use instead)." };
    entries[at] = entry;
    this.#save();
    return { ok: true, entry: { ...entry } };
  }

  remove(id) {
    const entries = this.#load();
    const at = entries.findIndex((e) => e.id === id);
    if (at < 0) return { ok: false, error: "That entry no longer exists." };
    entries.splice(at, 1);
    this.#save();
    return { ok: true };
  }

  /** One entry per line: "wrong => right" or a term. @returns {{ok: true, added: number, skipped: number}} */
  bulkAdd(text) {
    let added = 0;
    let skipped = 0;
    for (const line of String(text ?? "").split(/\r?\n/).slice(0, MAX_ENTRIES)) {
      if (!line.trim()) continue;
      const entry = parseLine(line);
      if (entry && this.add(entry).ok) added++;
      else skipped++;
    }
    return { ok: true, added, skipped };
  }

  /** True when a suggestion is already covered by a saved rule (same wrong text) or term. */
  has({ from, to }) {
    return this.#load().some((e) => (e.kind === "rule" ? e.from.toLowerCase() === from.toLowerCase() : e.term.toLowerCase() === to.toLowerCase()));
  }

  /** The block put before every summary prompt: the right spellings and the corrections already applied. Empty when the list is. */
  promptNote() {
    const { rules, terms } = this.snapshot();
    const lines = [];
    const spellings = [...new Set([...terms, ...rules.map((r) => r.to).filter(Boolean)])];
    if (spellings.length) lines.push(`Known names and terms (use exactly these spellings): ${spellings.join(", ")}.`);
    if (rules.length) lines.push(`The transcript may still contain these mistakes; read each as the second form: ${rules.map((r) => `"${r.from}" = "${r.to}"`).join("; ")}.`);
    return lines.join("\n").slice(0, NOTE_MAX_CHARS);
  }
}

module.exports = { VocabularyStore, applyVocabulary, suggestFromEdit, normalizeEntry, parseLine, fuzzyFix, MAX_ENTRIES };
