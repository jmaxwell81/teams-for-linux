"use strict";

// AppBus rule evaluator (spec: docs-site/docs/development/appbus-spec.md, section 4). Pure: no I/O, no Electron, no clock.
// evaluate(rules, stage, event) -> { event, actions }. The shared conformance vectors (appbus-vectors.json) pin its behaviour.

const MAX_MATCH_CHARS = 4000;
const DEFAULT_PRIORITY = 100;
const DEFAULT_INGRESS = "notify";
const DEFAULT_EGRESS = "forward:*";

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** Event type pattern: "*" alone matches anything, a trailing ".*" matches one or more further segments, an inner "*" matches one segment. */
function matchType(pattern, type) {
  if (typeof pattern !== "string" || typeof type !== "string") return false;
  if (pattern === "*") return true;
  const p = pattern.split(".");
  const t = type.split(".");
  const open = p.length > 1 && p[p.length - 1] === "*";
  if (open ? t.length < p.length : t.length !== p.length) return false;
  const n = open ? p.length - 1 : p.length;
  for (let i = 0; i < n; i++) if (p[i] !== "*" && p[i] !== t[i]) return false;
  return true;
}

/** Text a condition is tested against: missing is "", arrays are tested element by element, text is capped. */
const toText = (v) => (v === undefined || v === null ? "" : String(isObject(v) ? JSON.stringify(v) : v)).slice(0, MAX_MATCH_CHARS);

/** Compile the regex subset: an optional leading (?i) flag, then a pattern common to JS and Python re. Returns null when it does not compile. */
function compileRegex(source) {
  let flags = "";
  let body = String(source);
  if (body.startsWith("(?i)")) {
    flags = "i";
    body = body.slice(4);
  }
  try {
    return new RegExp(body, flags);
  } catch {
    return null;
  }
}

function conditionMatches(cond, value) {
  if (Array.isArray(value) && !(isObject(cond) && "not" in cond)) return value.some((v) => conditionMatches(cond, v));
  if (isObject(cond) && "not" in cond) return !conditionMatches(cond.not, value);
  const text = toText(value);
  if (typeof cond === "string") return text.toLowerCase() === cond.toLowerCase();
  if (!isObject(cond)) return false;
  if ("contains" in cond) return text.toLowerCase().includes(String(cond.contains).toLowerCase());
  if ("regex" in cond) return compileRegex(cond.regex)?.test(text) === true;
  if ("in" in cond) return Array.isArray(cond.in) && cond.in.some((s) => text.toLowerCase() === String(s).toLowerCase());
  return false;
}

function whenMatches(when, event) {
  const w = isObject(when) ? when : {};
  if (!matchType(w.type ?? "*", event.type)) return false;
  const origin = w.origin ?? "*";
  if (origin !== "*" && origin !== event.origin) return false;
  for (const [field, cond] of Object.entries(isObject(w.match) ? w.match : {})) {
    if (!conditionMatches(cond, event.data?.[field])) return false;
  }
  return true;
}

/** "{field}" from data; a missing field is empty. */
const render = (template, data) => String(template).replace(/\{([A-Za-z0-9_.-]+)\}/g, (_m, key) => toText(data[key]));

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function defaultAction(stage, defaults) {
  const d = typeof defaults?.[stage] === "string" ? defaults[stage] : stage === "ingress" ? DEFAULT_INGRESS : DEFAULT_EGRESS;
  if (d === "drop") return { drop: true };
  if (stage === "ingress") return d === "notify" ? { notify: {} } : { drop: true };
  if (d.startsWith("forward:")) return { forward: { to: d.slice(8).split(",").map((s) => s.trim()).filter(Boolean) } };
  return { drop: true };
}

/**
 * @param {{rules?: object[], defaults?: object}} rules - a rules document
 * @param {"ingress"|"egress"} stage
 * @param {object} event - envelope { type, origin, data, ... }; never modified
 * @returns {{event: object, actions: object[]}} the event after set/tag, and the actions to run: { notify: {} },
 *   { forward: { to: [...] } }, { drop: true }. set and tag are applied to the event, not listed.
 */
function evaluate(rules, stage, event) {
  const doc = isObject(rules) ? rules : {};
  const out = { ...event, data: { ...(isObject(event?.data) ? event.data : {}) } };
  if (Array.isArray(out.data.tags)) out.data.tags = [...out.data.tags];
  const list = (Array.isArray(doc.rules) ? doc.rules : [])
    .map((rule, index) => ({ rule, index }))
    .filter(({ rule }) => isObject(rule) && rule.enabled !== false && rule.stage === stage)
    .sort((a, b) => (a.rule.priority ?? DEFAULT_PRIORITY) - (b.rule.priority ?? DEFAULT_PRIORITY) || a.index - b.index);
  let actions = [];
  for (const { rule } of list) {
    if (!whenMatches(rule.when, out)) continue;
    for (const action of Array.isArray(rule.then) ? rule.then : []) {
      if (!isObject(action)) continue;
      if (action.drop === true) return { event: out, actions: [{ drop: true }] };
      if (isObject(action.set)) {
        for (const [field, template] of Object.entries(action.set)) out.data[field] = render(template, out.data);
      } else if (typeof action.tag === "string") {
        const tags = Array.isArray(out.data.tags) ? out.data.tags : [];
        if (!tags.includes(action.tag)) tags.push(action.tag);
        out.data.tags = tags;
      } else if (isObject(action.notify)) {
        if (!actions.some((a) => a.notify)) actions.push({ notify: {} });
      } else if (isObject(action.forward) && stage === "egress") {
        const to = Array.isArray(action.forward.to) ? action.forward.to.map(String) : ["*"];
        const next = { forward: { to } };
        if (!actions.some((a) => same(a, next))) actions.push(next);
      }
    }
    if (rule.stop === true) break;
  }
  if (actions.length === 0) actions = [defaultAction(stage, doc.defaults)];
  return { event: out, actions };
}

module.exports = { evaluate, matchType, compileRegex, render, MAX_MATCH_CHARS, DEFAULT_PRIORITY };
