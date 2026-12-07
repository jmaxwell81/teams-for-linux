"use strict";

const { cleanGroupBy } = require("./groups");

const DEFAULT_FIELDS = ["number", "short_description", "state", "assigned_to", "priority", "opened_at"];
const DEFAULT_THRESHOLDS = { warn: 5, critical: 10 };
const MAX_FILTERS = 40;

const strings = (list) => (Array.isArray(list) ? list.filter((f) => typeof f === "string" && f !== "") : []);
const HEX = /^#[0-9a-f]{6}$/i;

/** Panel colours for ok / warn / critical from the monitor's green / yellow / red; unset or invalid ones are dropped. */
function cleanColors(colors) {
  const out = {};
  for (const [key, panel] of [["green", "ok"], ["yellow", "warn"], ["red", "critical"]]) {
    if (typeof colors?.[key] === "string" && HEX.test(colors[key])) out[panel] = colors[key];
  }
  return out;
}

const ALERT_WHEN = ["new", "atLeast", "any"];

/** A queue's tab alert: { when: "new" | "atLeast" | "any", at?: number, color?: "#rrggbb" }, or null. */
function cleanAlert(a) {
  if (!a || !ALERT_WHEN.includes(a.when)) return null;
  const out = { when: a.when, color: typeof a.color === "string" && HEX.test(a.color) ? a.color : "#d03a3a" };
  if (a.when === "atLeast") out.at = Math.max(1, Math.floor(Number(a.at)) || 1);
  return out;
}

/** https origin of the instance from "https://x.example.com", "x.example.com" or a full URL; null if unusable. */
function normalizeInstance(value) {
  if (typeof value !== "string" || value.trim() === "") return null;
  let text = value.trim();
  if (!/^[a-z]+:\/\//i.test(text)) text = `https://${text}`;
  try {
    const url = new URL(text);
    return url.protocol === "https:" && url.hostname ? url.origin : null;
  } catch {
    return null;
  }
}

/**
 * Validate what a person typed into the instance field. Accepts a full https
 * URL (any host) or a bare host that ends in .service-now.com, and normalises
 * to https://host. Anything else is an error with a message to show.
 * @returns {{instance: string} | {error: string}}
 */
function parseInstanceInput(value) {
  const text = typeof value === "string" ? value.trim() : "";
  if (text === "") return { error: "Enter the instance, e.g. https://yourcompany.service-now.com" };
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    if (!/^https:\/\//i.test(text)) return { error: "Use https://, ServiceNow only answers over https" };
    const origin = normalizeInstance(text);
    return origin ? { instance: origin } : { error: "That is not a valid address" };
  }
  const host = text.replace(/\/.*$/, "").toLowerCase();
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*\.service-now\.com$/.test(host)) {
    return { error: "A bare name must end in .service-now.com; for another domain type the full https:// address" };
  }
  return { instance: `https://${host}` };
}

/**
 * Table and encoded query from a ServiceNow list URL, in any of the forms the
 * ticket monitor kept: classic "/incident_list.do?...sysparm_query=...", JSONv2
 * ("incident_list.do?JSONv2&sysparm_query=...") and the next-experience
 * wrapper ("/now/nav/ui/classic/params/target/incident_list.do%3Fsysparm_query%3D...").
 * @returns {{table: string, query: string} | null}
 */
function parseListUrl(raw) {
  if (typeof raw !== "string") return null;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  let pathAndQuery = `${url.pathname}${url.search}`;
  const wrapped = /\/now\/nav\/ui\/classic\/params\/target\/(.+)$/.exec(pathAndQuery);
  if (wrapped) pathAndQuery = `/${decodeURIComponent(wrapped[1])}`;
  const m = /\/([a-z0-9_]+)_list\.do(?:\?(.*))?$/i.exec(pathAndQuery);
  if (!m) return null;
  const query = new URLSearchParams(m[2] ?? "").get("sysparm_query") ?? "";
  return { table: m[1], query };
}

const LINK_TYPES = ["count", "bookmark"];
const hostOfUrl = (value) => {
  try {
    return new URL(value).host.toLowerCase();
  } catch {
    return "";
  }
};

/**
 * Convert the ticket monitor's config file
 * ({settings: {domain, additionalFields, tableSpecificFields, refreshInterval}, queues: [...]})
 * into servicenow.* options. A queue is {id, name, url, jsonUri, link_type}: a ServiceNow list
 * address, the JSON address the monitor reads counts from, and "count" or "bookmark". Those five
 * keys are kept as they are on the filter; table and query are derived from jsonUri (or url) when
 * the filter runs, so editing the address changes what is polled. Bookmarks stay as filters of
 * link_type "bookmark" (links, never polled). A queue that cannot work is returned in skippedQueues
 * with the reason instead of being dropped silently.
 *
 * @param {object} monitor - parsed JSON
 * @param {{instance?: string}} [known] - the instance already configured; a queue pointing at another host is skipped
 * @returns {{instance: string|null, filters: object[], pollSec: number|null, skipped: number, skippedQueues: {name: string, reason: string}[]}}
 */
function importMonitorConfig(monitor, { instance: known } = {}) {
  const settings = monitor?.settings ?? {};
  const queues = Array.isArray(monitor?.queues) ? monitor.queues : [];
  let instance = normalizeInstance(settings.domain);
  const expectHost = hostOfUrl(normalizeInstance(known) ?? "");
  const filters = [];
  const skippedQueues = [];
  const skip = (q, reason) => skippedQueues.push({ name: String(q?.name ?? q?.id ?? "(unnamed)").slice(0, 80), reason });
  const str = (v) => (typeof v === "string" && v.trim() !== "" ? v.trim() : undefined);
  for (const q of queues.slice(0, MAX_FILTERS)) {
    if (!q || typeof q !== "object") {
      skip(q, "it is not a queue entry");
      continue;
    }
    const url = str(q.url);
    const jsonUri = str(q.jsonUri);
    const bookmark = q.link_type === "bookmark";
    if (!url && !jsonUri) {
      skip(q, "it has neither a url nor a jsonUri");
      continue;
    }
    const address = jsonUri ?? url;
    if (!/^https:\/\//i.test(address)) {
      skip(q, "its address is not an https:// address");
      continue;
    }
    if (expectHost && [url, jsonUri].some((u) => u && hostOfUrl(u) !== expectHost)) {
      skip(q, "its address points at another host than your instance");
      continue;
    }
    if (!bookmark && !parseListUrl(jsonUri) && !parseListUrl(url)) {
      skip(q, "neither its jsonUri nor its url is a ServiceNow list (*_list.do) with a table; set the table and query by hand");
      continue;
    }
    instance ??= normalizeInstance(new URL(address).origin);
    const filter = { name: String(q.name ?? q.id ?? parseListUrl(address)?.table ?? "queue").slice(0, 80) };
    for (const [key, value] of [["id", str(q.id)], ["url", url], ["jsonUri", jsonUri]]) if (value) filter[key] = value;
    filter.link_type = LINK_TYPES.includes(q.link_type) ? q.link_type : "count";
    if (q.enabled === false) filter.enabled = false;
    filters.push(filter);
  }
  for (const q of queues.slice(MAX_FILTERS)) skip(q, `over the limit of ${MAX_FILTERS} queues`);
  const minutes = Number(settings.refreshInterval);
  return { instance, filters, pollSec: Number.isFinite(minutes) && minutes > 0 ? Math.round(minutes * 60) : null, skipped: skippedQueues.length, skippedQueues };
}

/**
 * Merge imported queues into the filters already in config.json, by name (case-insensitive): new ones are
 * added, existing ones are left alone unless `overwrite`, which replaces the imported keys only.
 * @returns {{filters: object[], added: number, replaced: number, kept: number}}
 */
function mergeFilters(existing, incoming, overwrite = false) {
  const merged = structuredClone(Array.isArray(existing) ? existing : []);
  let added = 0, replaced = 0, kept = 0;
  for (const f of incoming) {
    const at = merged.findIndex((m) => String(m.name).toLowerCase() === String(f.name).toLowerCase());
    if (at < 0) { merged.push(f); added++; } else if (overwrite) { merged[at] = { ...merged[at], ...f }; replaced++; } else kept++;
  }
  return { filters: merged, added, replaced, kept };
}

/** The table and encoded query a filter runs: its own table/query when set, else read from jsonUri, else url. null for a bookmark or an unusable filter. */
function filterTarget(f) {
  if (!f || f.link_type === "bookmark") return null;
  if (typeof f.table === "string" && /^[a-z0-9_]+$/i.test(f.table)) return { table: f.table, query: String(f.query ?? "") };
  return parseListUrl(f.jsonUri) ?? parseListUrl(f.url);
}

/**
 * Resolve config.servicenow into what the poller uses, merging an imported
 * monitor config (explicit filters win by name). Invalid entries are dropped.
 */
function resolveConfig(raw, imported = null) {
  const cfg = raw ?? {};
  const instance = normalizeInstance(cfg.instance) ?? imported?.instance ?? null;
  const globalFields = Array.isArray(cfg.fields) && cfg.fields.length > 0 ? cfg.fields.filter((f) => typeof f === "string") : DEFAULT_FIELDS;
  const thresholds = { ...DEFAULT_THRESHOLDS, ...(cfg.thresholds ?? {}) };
  const extraFields = strings(cfg.additionalFields);
  const tableFields = cfg.tableFields && typeof cfg.tableFields === "object" ? cfg.tableFields : {};
  const usable = (list) => list.filter((f) => f && f.enabled !== false && filterTarget(f)).map((f) => ({ ...f, ...filterTarget(f) }));
  const byName = new Map();
  for (const f of [...usable(imported?.filters ?? []), ...usable(Array.isArray(cfg.filters) ? cfg.filters : [])]) byName.set(f.name ?? f.table, f);
  const filters = [...byName.values()].slice(0, MAX_FILTERS).map((f, i) => ({
    id: `f${i}`,
    name: String(f.name ?? f.table).slice(0, 80),
    table: f.table,
    query: String(f.query ?? ""),
    fields: [...new Set(Array.isArray(f.fields) && f.fields.length > 0 ? f.fields : [...globalFields, ...extraFields, ...strings(tableFields[f.table])])].filter((x) => /^[\w.]+$/.test(x)),
    thresholds: { ...thresholds, ...(f.thresholds ?? {}) },
    groupBy: cleanGroupBy(f.groupBy),
    badge: f.badge !== false,
    alert: cleanAlert(f.alert),
  }));
  const pollSec = Math.max(30, Number(cfg.pollSec) || imported?.pollSec || 300);
  return { instance, filters, pollSec, debug: cfg.debug === true, colors: cleanColors(cfg.colors), maxTickets: Math.min(100, Math.max(1, Number(cfg.maxTickets) || 25)) };
}

/**
 * The ticket monitor's config file as servicenow.* option changes, for the
 * settings window's Import button. Only the keys the monitor defines are read
 * (settings.domain, colors, additionalFields, tableSpecificFields,
 * refreshInterval, debug and the queues), so nothing else in the file, and no
 * credential, can reach the config. Filters carry id, name, url, jsonUri and link_type;
 * their fields come from additionalFields and tableFields. `knownInstance` is the
 * configured instance: the file's domain never replaces it (callers keep a non-empty
 * servicenow.instance). Queues that cannot
 * become filters come back in skippedQueues with the reason.
 * @returns {{changes: Record<string, unknown>, filters: object[], skipped: number, skippedQueues: {name: string, reason: string}[]}}
 */
function monitorToChanges(monitor, knownInstance) {
  const settings = monitor?.settings ?? {};
  const parsed = importMonitorConfig({ queues: monitor?.queues }, { instance: knownInstance });
  const changes = {};
  const domain = parseInstanceInput(settings.domain);
  if (domain.instance) changes["servicenow.instance"] = domain.instance;
  const minutes = Number(settings.refreshInterval);
  if (Number.isFinite(minutes) && minutes > 0) changes["servicenow.pollSec"] = Math.max(30, Math.round(minutes * 60));
  if (Array.isArray(settings.additionalFields)) changes["servicenow.additionalFields"] = strings(settings.additionalFields);
  if (settings.tableSpecificFields && typeof settings.tableSpecificFields === "object") {
    changes["servicenow.tableFields"] = Object.fromEntries(
      Object.entries(settings.tableSpecificFields).filter(([t]) => /^[a-z0-9_]+$/i.test(t)).map(([t, v]) => [t, strings(v)])
    );
  }
  for (const key of ["red", "yellow", "green"]) {
    const hex = settings.colors?.[key];
    if (typeof hex === "string" && HEX.test(hex)) changes[`servicenow.colors.${key}`] = hex.toLowerCase();
  }
  if (typeof settings.debug === "boolean") changes["servicenow.debug"] = settings.debug;
  const filters = parsed.filters;
  return { changes, filters, skipped: parsed.skipped, skippedQueues: parsed.skippedQueues };
}

/**
 * The ticket monitor's file format from current option values, so the two
 * apps stay interchangeable. No credentials: the monitor keeps those apart.
 * @param {{instance?: string, pollSec?: number, additionalFields?: string[], tableFields?: object, colors?: object, debug?: boolean, filters?: object[]}} v
 */
function exportMonitorConfig(v) {
  const origin = normalizeInstance(v.instance ?? "");
  const list = (table, query, json) => `${origin ?? "https://example.invalid"}/${table}_list.do?${json ? "JSONv2&displayvalue=true&" : ""}sysparm_query=${encodeURIComponent(query ?? "")}`;
  const queues = (v.filters ?? []).filter((f) => f?.table || f?.url || f?.jsonUri).map((f, i) => ({
    id: f.id ?? `q${String(i + 1).padStart(5, "0")}`,
    name: f.name ?? f.table,
    url: f.url ?? list(f.table ?? parseListUrl(f.jsonUri)?.table, f.query ?? parseListUrl(f.jsonUri)?.query, false),
    jsonUri: f.jsonUri ?? list(f.table ?? parseListUrl(f.url)?.table, f.query ?? parseListUrl(f.url)?.query, true),
    link_type: f.link_type ?? "count",
  }));
  return {
    settings: {
      domain: origin ? new URL(origin).hostname : "",
      colors: { red: v.colors?.red || "#ff0000", yellow: v.colors?.yellow || "#ffff00", green: v.colors?.green || "#00ff00" },
      additionalFields: strings(v.additionalFields),
      tableSpecificFields: v.tableFields ?? {},
      refreshInterval: Math.max(1, Math.round((Number(v.pollSec) || 300) / 60)),
      debug: v.debug === true,
    },
    queues,
  };
}

module.exports = {
  filterTarget,
  mergeFilters,
  LINK_TYPES,
  parseInstanceInput,
  monitorToChanges,
  exportMonitorConfig, normalizeInstance, parseListUrl, importMonitorConfig, resolveConfig, DEFAULT_FIELDS, DEFAULT_THRESHOLDS };
