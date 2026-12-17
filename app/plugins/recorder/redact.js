"use strict";

// Redaction for the Share pack (meetingPack.js): replaces emails, phone numbers, secrets, URL query strings and names from a
// list with labelled tokens like [email]. Pure: no file access. It runs only on the copy written into a pack, never on the
// recording. Every pattern is a bounded, single-pass one (no nested quantifiers, bounded repeats) and text is cut into
// pieces of at most MAX_LINE characters before matching, so a hostile 1 MB line cannot make it slow.

const MAX_LINE = 4000;
const MAX_NAMES = 200;
const MAX_NAME_CHARS = 80;
const MAX_SAMPLES = 8;
const KINDS = ["email", "phone", "secret", "url", "name"];
const TOKEN = { email: "[email]", phone: "[phone]", secret: "[secret]", url: "[query]", name: "[name]" };
const KIND_LABEL = { email: ["email", "emails"], phone: ["phone number", "phone numbers"], secret: ["secret", "secrets"], url: ["link query", "link queries"], name: ["name", "names"] };
const IS_TOKEN = /^\[(?:email|phone|secret|query|name)\]/;

// ── Patterns ─────────────────────────────────────────────────────────────────

const EMAIL_RE = /[\p{L}\p{N}._%+-]{1,64}@[\p{L}\p{N}-]{1,63}(?:\.[\p{L}\p{N}-]{1,63}){1,8}/gu;
// A candidate run of digits and phone punctuation; phoneOk() decides. The class has no letters, so runs stay short.
const PHONE_RE = /(?<![\p{L}\p{N}+])\+?[\d(][\d\s().-]{8,24}\d(?![\p{L}\p{N}])/gu;
const URL_RE = /\bhttps?:\/\/[^\s<>"')\]]{1,2000}/giu;

const SECRET_PATTERNS = [
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, // AWS access key id
  /\bgh[pousr]_[A-Za-z0-9]{30,255}\b/g, // GitHub tokens
  /\bgithub_pat_[A-Za-z0-9_]{20,255}\b/g,
  /\bglpat-[A-Za-z0-9_-]{16,100}\b/g, // GitLab
  /\bxox[abeprs]-[A-Za-z0-9-]{10,200}/g, // Slack
  /\bsk-[A-Za-z0-9_-]{16,200}/g, // OpenAI / Anthropic style
  /\bAIza[0-9A-Za-z_-]{30,60}\b/g, // Google API key
  /\b(?:sk|rk|pk)_(?:live|test)_[0-9A-Za-z]{16,100}\b/g, // Stripe
  /\beyJ[A-Za-z0-9_-]{5,2000}\.[A-Za-z0-9_-]{5,2000}\.[A-Za-z0-9_-]{0,2000}/g, // JWT
  /\bBearer\s{1,4}[A-Za-z0-9._~+/=-]{8,500}/gi,
];
const LABELLED_RE = /\b(password|passwd|pwd|passphrase|secret|token|api[_ -]?key|apikey|access[_ -]?key|client[_ -]?secret|private[_ -]?key)(\s{0,3}[:=]\s{0,3})(["'`]?)([^\s"'`,;]{3,200})/giu;
const SPOKEN_RE = /\b(password|passcode|passphrase)(\s{1,3}is\s{1,3})(["'`]?)([^\s"'`,;]{3,200})/giu;
const PLAIN_VALUE = /^(?:true|false|null|none|undefined|n\/a|required|empty|expired|missing|invalid|here|set)$/i;
const HEX_RE = /\b[0-9a-fA-F]{32,}\b/g;
const B64_RE = /[A-Za-z0-9+/_=-]{40,}/g;
const PEM_BEGIN = /-----BEGIN [A-Z ]{0,40}PRIVATE KEY(?: BLOCK)?-----/;

/** A long run of letters, digits and base64 punctuation is a secret only when it mixes upper case, lower case and digits (not a word, path or identifier). */
const mixed = (s) => /[a-z]/.test(s) && /[A-Z]/.test(s) && /\d/.test(s);

/** Phone numbers have 10 to 15 digits in short groups; dates, IP addresses, versions, ids and epoch times do not qualify. */
function phoneOk(m) {
  const digits = m.replaceAll(/\D/g, "");
  if (digits.length < 10 || digits.length > 15) return false;
  const plus = m.startsWith("+");
  const groups = m.split(/[^\d]+/).filter(Boolean);
  if (!plus && groups.length < 2) return false; // a bare run of digits is an id
  if (/\d{4}-\d{2}-\d{2}/.test(m) || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(m.trim())) return false;
  if (!/[\s()+-]/.test(m) && m.includes(".") && groups.some((g) => g.length > 4)) return false; // 3.14159265358979
  if (groups.some((g) => g.length > (plus ? 15 : 10))) return false;
  return true;
}

// ── Options ──────────────────────────────────────────────────────────────────

/**
 * Check the redaction request from the dialog. Booleans must be true; names are trimmed, deduplicated and bounded.
 * `extraNames` is recorder.pack.redactNames. Returns null when nothing is switched on.
 * @param {object} raw - { emails, phones, secrets, urls, names: string[], captions, noImages }
 * @param {string[]} [extraNames]
 */
function normalizeRedact(raw, extraNames = []) {
  const r = raw && typeof raw === "object" ? raw : {};
  const seen = new Set();
  const names = [];
  for (const n of [...(Array.isArray(r.names) ? r.names : []), ...(Array.isArray(extraNames) ? extraNames : [])]) {
    if (typeof n !== "string") continue;
    const t = n.replaceAll(/\s+/g, " ").trim().slice(0, MAX_NAME_CHARS);
    const key = t.toLocaleLowerCase();
    if (t.length < 2 || seen.has(key) || names.length >= MAX_NAMES) continue;
    seen.add(key);
    names.push(t);
  }
  const o = { emails: r.emails === true, phones: r.phones === true, secrets: r.secrets === true, urls: r.urls === true, names, captions: r.captions === true, noImages: r.noImages === true };
  return o.emails || o.phones || o.secrets || o.urls || o.names.length > 0 || o.captions || o.noImages ? o : null;
}

const escapeRe = (s) => s.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");

function nameRegex(names) {
  if (names.length === 0) return null;
  const alts = [...names].sort((a, b) => b.length - a.length).map((n) => n.split(" ").map(escapeRe).join("\\s{1,3}"));
  return new RegExp(`(?<![\\p{L}\\p{N}_])(?:${alts.join("|")})(?![\\p{L}\\p{N}_])`, "giu");
}

/** A partial view of a match for the preview: enough to recognise it, not enough to use it. */
function mask(kind, value) {
  const chars = Array.from(String(value));
  if (kind === "secret") return `${chars.slice(0, 2).join("")}${"*".repeat(Math.min(Math.max(chars.length - 2, 1), 10))}`;
  if (chars.length <= 4) return `${chars[0] ?? ""}${"*".repeat(Math.max(chars.length - 1, 1))}`;
  return `${chars[0]}${"*".repeat(Math.min(chars.length - 2, 10))}${chars[chars.length - 1]}`;
}

/** Split into pieces of at most MAX_LINE characters, preferably at a space. */
function pieces(line) {
  if (line.length <= MAX_LINE) return [line];
  const out = [];
  let rest = line;
  while (rest.length > MAX_LINE) {
    let cut = rest.lastIndexOf(" ", MAX_LINE);
    if (cut < MAX_LINE - 400) cut = MAX_LINE;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  out.push(rest);
  return out;
}

// ── Redactor ─────────────────────────────────────────────────────────────────

/**
 * @param {object} opts - from normalizeRedact
 * @returns {{text: (value: any) => string, stats: () => {counts: object, total: number, samples: {kind: string, text: string}[], summary: string}, options: object}}
 */
function createRedactor(opts) {
  const o = opts || {};
  const counts = Object.fromEntries(KINDS.map((k) => [k, 0]));
  const samples = [];
  const sampled = new Set();
  const nameRe = nameRegex(Array.isArray(o.names) ? o.names : []);
  const hit = (kind, value) => {
    counts[kind]++;
    const key = `${kind}:${value}`;
    if (samples.length < MAX_SAMPLES && !sampled.has(key)) {
      sampled.add(key);
      samples.push({ kind, text: mask(kind, value) });
    }
    return TOKEN[kind];
  };
  const sub = (kind, re, line, ok = () => true) => line.replace(re, (m, ...rest) => (IS_TOKEN.test(m) || !ok(m, rest) ? m : hit(kind, m)));

  const labelled = (re, line) =>
    line.replace(re, (m, label, sep, quote, value) => (IS_TOKEN.test(value) || PLAIN_VALUE.test(value) ? m : `${label}${sep}${quote}${hit("secret", value)}`));

  /** Private key blocks across lines: from the BEGIN line to the END line, or to the end of the text when it is cut off. */
  const pem = (s) => {
    let out = s;
    for (let guard = 0; guard < 50; guard++) {
      const m = PEM_BEGIN.exec(out);
      if (!m) break;
      const endAt = out.indexOf("-----END ", m.index + m[0].length);
      let stop = out.length;
      if (endAt >= 0) {
        const close = out.indexOf("-----", endAt + 9);
        stop = close >= 0 ? close + 5 : out.length;
      }
      out = out.slice(0, m.index) + hit("secret", "private key") + out.slice(stop);
    }
    return out;
  };

  const line = (l) => {
    let t = l;
    if (o.secrets) {
      for (const re of SECRET_PATTERNS) t = sub("secret", re, t);
      t = labelled(LABELLED_RE, t);
      t = labelled(SPOKEN_RE, t);
      t = sub("secret", HEX_RE, t, (m) => /\d/.test(m) && /[a-fA-F]/.test(m));
      t = sub("secret", B64_RE, t, (m) => mixed(m));
    }
    if (o.urls) {
      t = t.replace(URL_RE, (full) => {
        const m = full.replace(/[.,;:!]+$/, ""); // sentence punctuation after a link is not part of it
        const tail = full.slice(m.length);
        const q = m.search(/[?#]/);
        if (q < 0 || q === m.length - 1 || (m[q] === "#" && !m.includes("=", q))) return full;
        hit("url", m.slice(q));
        return `${m.slice(0, q)}${m[q]}${TOKEN.url}${tail}`;
      });
    }
    if (o.emails) t = sub("email", EMAIL_RE, t);
    if (o.phones) t = sub("phone", PHONE_RE, t, (m) => phoneOk(m));
    if (nameRe) t = t.replace(nameRe, (m, offset, whole) => (whole[offset - 1] === "[" && whole[offset + m.length] === "]" ? m : hit("name", m)));
    return t;
  };

  const text = (value) => {
    let s = typeof value === "string" ? value : String(value ?? "");
    if (!s) return s;
    if (o.secrets) s = pem(s);
    return s
      .split("\n")
      .map((l) => pieces(l).map(line).join(""))
      .join("\n");
  };

  const stats = () => {
    const total = KINDS.reduce((n, k) => n + counts[k], 0);
    const parts = KINDS.filter((k) => counts[k] > 0).map((k) => `${counts[k]} ${KIND_LABEL[k][counts[k] === 1 ? 0 : 1]}`);
    return { counts: { ...counts }, total, samples: samples.map((s) => ({ ...s })), summary: parts.length ? parts.join(", ") : "Nothing found" };
  };
  return { text, stats, options: o };
}

/**
 * The pack model with every text field redacted. Image captions are dropped when `captions` is set (text read from
 * screenshots never goes into a pack; captions are the only text that travels with an image). Returns a new model.
 * @param {object} model - from meetingPack.buildModel
 * @param {{text: Function, options: object}} rd
 */
function redactModel(model, rd) {
  const t = rd.text;
  return {
    ...model,
    title: t(model.title) || "Meeting recording",
    summary: t(model.summary),
    notes: t(model.notes),
    transcript: model.transcript.map((r) => ({ ...r, author: t(r.author), text: t(r.text) })),
    images: (rd.options.noImages ? [] : model.images).map((i) => ({ ...i, caption: rd.options.captions ? "" : t(i.caption) })),
  };
}

/** A file name made from redacted text: no path characters, and the brackets of a token turned into plain words. */
const redactFileName = (rd, name) => rd.text(String(name)).replaceAll(/[[\]]/g, "").replaceAll(/[\\/:*?"<>|\p{Cc}]/gu, "_").trim().slice(0, 120) || "recording";

module.exports = { normalizeRedact, createRedactor, redactModel, redactFileName, phoneOk, mask, KINDS, MAX_LINE };
