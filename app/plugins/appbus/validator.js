"use strict";

// AppBus rules validator (spec section 4). Pure. Every problem is reported with a JSON pointer into the document.

const { compileRegex } = require("./evaluator");

const LIMITS = { rules: 200, actions: 20, fileBytes: 64 * 1024, regexChars: 200, templateChars: 1000, tagChars: 40 };
const APP_RE = /^[a-z][a-z0-9-]{1,31}$/;
const ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const TYPE_RE = /^(\*|[a-z0-9*]+(\.[a-z0-9*]+)*)$/;
const FIELD_RE = /^[A-Za-z0-9_.-]{1,40}$/;
const ACTIONS = ["set", "notify", "forward", "drop", "tag"];

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** Why a regex is outside the safe subset common to JS and Python re, or null. */
function regexProblem(source) {
  if (typeof source !== "string" || source === "") return "regex must be a non-empty string";
  if (source.length > LIMITS.regexChars) return `regex is longer than ${LIMITS.regexChars} characters`;
  const body = source.startsWith("(?i)") ? source.slice(4) : source;
  if (/\(\?<|\(\?P/.test(body)) return "named groups and lookbehind are not in the safe subset";
  if (/\(\?[a-zA-Z]/.test(body)) return "inline flags other than a leading (?i) are not supported";
  if (/\\[1-9kpP]/.test(body)) return "backreferences and \\p classes are not in the safe subset";
  if (/\([^()]*[+*][^()]*\)[+*{]/.test(body)) return "nested quantifiers are not allowed";
  return compileRegex(source) ? null : "regex does not compile";
}

function checkCondition(cond, at, err) {
  if (typeof cond === "string") return;
  if (!isObject(cond) || Object.keys(cond).length !== 1) return err(at, "condition must be a string or an object with exactly one of contains, regex, in, not");
  const [key] = Object.keys(cond);
  const v = cond[key];
  if (key === "contains") {
    if (typeof v !== "string") err(`${at}/contains`, "must be a string");
  } else if (key === "regex") {
    const problem = regexProblem(v);
    if (problem) err(`${at}/regex`, problem);
  } else if (key === "in") {
    if (!Array.isArray(v) || v.length === 0 || v.length > 100 || !v.every((s) => typeof s === "string")) err(`${at}/in`, "must be a list of 1 to 100 strings");
  } else if (key === "not") {
    checkCondition(v, `${at}/not`, err);
  } else err(`${at}/${key}`, "unknown condition");
}

function checkAction(action, at, stage, err) {
  const keys = isObject(action) ? Object.keys(action).filter((k) => ACTIONS.includes(k)) : [];
  if (keys.length !== 1 || Object.keys(action).length !== 1) return err(at, `action must have exactly one of ${ACTIONS.join(", ")}`);
  const v = action[keys[0]];
  switch (keys[0]) {
    case "set":
      if (!isObject(v) || Object.keys(v).length === 0) return err(`${at}/set`, "must be an object of field: template");
      for (const [field, template] of Object.entries(v)) {
        if (!FIELD_RE.test(field) || field === "tags") err(`${at}/set/${field}`, "bad field name (tags is set with the tag action)");
        else if (typeof template !== "string" || template.length > LIMITS.templateChars) err(`${at}/set/${field}`, `template must be a string up to ${LIMITS.templateChars} characters`);
      }
      break;
    case "notify":
      if (!isObject(v)) err(`${at}/notify`, "must be an object");
      break;
    case "forward":
      if (stage !== "egress") err(`${at}/forward`, "forward is only allowed in egress rules");
      else if (!isObject(v) || !Array.isArray(v.to) || v.to.length === 0 || v.to.length > 20 || !v.to.every((a) => a === "*" || APP_RE.test(a))) err(`${at}/forward/to`, "must be a list of app names or *");
      break;
    case "drop":
      if (v !== true) err(`${at}/drop`, "must be true");
      break;
    case "tag":
      if (typeof v !== "string" || v === "" || v.length > LIMITS.tagChars) err(`${at}/tag`, `must be a string of 1 to ${LIMITS.tagChars} characters`);
      break;
  }
}

function checkDefaults(d, err) {
  if (!isObject(d)) return err("/defaults", "must be an object");
  if (d.ingress !== undefined && !["notify", "drop"].includes(d.ingress)) err("/defaults/ingress", "must be notify or drop");
  if (d.egress !== undefined) {
    const e = d.egress;
    const ok = typeof e === "string" && (e === "drop" || e === "forward:*" || (e.startsWith("forward:") && e.slice(8).split(",").every((a) => APP_RE.test(a))));
    if (!ok) err("/defaults/egress", "must be drop, forward:* or forward:<app,..>");
  }
}

/**
 * @param {unknown} doc - a parsed rules document
 * @param {{bytes?: number}} [opts] - serialized size when known (the file size)
 * @returns {{ok: boolean, errors: {pointer: string, message: string}[]}}
 */
function validateRules(doc, { bytes } = {}) {
  const errors = [];
  const err = (pointer, message) => errors.push({ pointer: pointer || "/", message });
  if (!isObject(doc)) return { ok: false, errors: [{ pointer: "/", message: "rules document must be an object" }] };
  const size = bytes ?? Buffer.byteLength(JSON.stringify(doc));
  if (size > LIMITS.fileBytes) err("/", `rules file is larger than ${LIMITS.fileBytes / 1024} KiB`);
  if (!Number.isInteger(doc.version) || doc.version < 0) err("/version", "must be a non-negative integer");
  if (doc.defaults !== undefined) checkDefaults(doc.defaults, err);
  if (!Array.isArray(doc.rules)) err("/rules", "must be a list");
  else {
    if (doc.rules.length > LIMITS.rules) err("/rules", `at most ${LIMITS.rules} rules`);
    const ids = new Set();
    doc.rules.slice(0, LIMITS.rules + 1).forEach((rule, i) => {
      const at = `/rules/${i}`;
      if (!isObject(rule)) return err(at, "rule must be an object");
      if (typeof rule.id !== "string" || !ID_RE.test(rule.id)) err(`${at}/id`, "id is required (letters, digits, . _ -, up to 64)");
      else if (ids.has(rule.id)) err(`${at}/id`, "duplicate rule id");
      else ids.add(rule.id);
      if (rule.enabled !== undefined && typeof rule.enabled !== "boolean") err(`${at}/enabled`, "must be a boolean");
      if (rule.priority !== undefined && !(Number.isInteger(rule.priority) && Math.abs(rule.priority) <= 1000)) err(`${at}/priority`, "must be an integer from -1000 to 1000");
      if (rule.stop !== undefined && typeof rule.stop !== "boolean") err(`${at}/stop`, "must be a boolean");
      if (!["ingress", "egress"].includes(rule.stage)) err(`${at}/stage`, "must be ingress or egress");
      const w = rule.when;
      if (!isObject(w)) err(`${at}/when`, "must be an object");
      else {
        if (w.type !== undefined && !(typeof w.type === "string" && TYPE_RE.test(w.type))) err(`${at}/when/type`, "must be a dotted lowercase pattern");
        if (w.origin !== undefined && !(w.origin === "*" || (typeof w.origin === "string" && APP_RE.test(w.origin)))) err(`${at}/when/origin`, "must be an app name or *");
        if (w.match !== undefined) {
          if (!isObject(w.match)) err(`${at}/when/match`, "must be an object of field: condition");
          else for (const [field, cond] of Object.entries(w.match)) checkCondition(cond, `${at}/when/match/${field}`, err);
        }
      }
      if (!Array.isArray(rule.then) || rule.then.length === 0) err(`${at}/then`, "must be a non-empty list of actions");
      else if (rule.then.length > LIMITS.actions) err(`${at}/then`, `at most ${LIMITS.actions} actions per rule`);
      else rule.then.forEach((a, j) => checkAction(a, `${at}/then/${j}`, rule.stage, err));
    });
  }
  return { ok: errors.length === 0, errors };
}

module.exports = { validateRules, regexProblem, LIMITS, APP_RE };
