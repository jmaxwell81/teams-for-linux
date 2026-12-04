"use strict";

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

/**
 * Convert the ticket monitor's config file
 * ({settings: {domain, additionalFields, tableSpecificFields, refreshInterval}, queues: [...]})
 * into servicenow.* options. Bookmark queues and queues without a usable list
 * URL are skipped; nothing in the file is kept except what maps to an option.
 * Colours are not imported (the panel follows the theme).
 *
 * @param {object} monitor - parsed JSON
 * @returns {{instance: string|null, filters: object[], pollSec: number|null, skipped: number}}
 */
function importMonitorConfig(monitor) {
  const settings = monitor?.settings ?? {};
  const queues = Array.isArray(monitor?.queues) ? monitor.queues : [];
  const extra = Array.isArray(settings.additionalFields) ? settings.additionalFields.filter((f) => typeof f === "string") : [];
  const perTable = settings.tableSpecificFields && typeof settings.tableSpecificFields === "object" ? settings.tableSpecificFields : {};

  let instance = normalizeInstance(settings.domain);
  const filters = [];
  let skipped = 0;
  for (const q of queues.slice(0, MAX_FILTERS)) {
    const parsed = parseListUrl(q?.jsonUri) ?? parseListUrl(q?.url);
    if (!parsed || q?.link_type === "bookmark") {
      skipped++;
      continue;
    }
    instance ??= normalizeInstance(new URL(q.jsonUri || q.url).origin);
    const tableFields = Array.isArray(perTable[parsed.table]) ? perTable[parsed.table].filter((f) => typeof f === "string") : [];
    filters.push({
      name: String(q.name ?? q.id ?? parsed.table).slice(0, 80),
      table: parsed.table,
      query: parsed.query,
      fields: [...new Set([...DEFAULT_FIELDS, ...extra, ...tableFields])],
    });
  }
  const minutes = Number(settings.refreshInterval);
  return { instance, filters, pollSec: Number.isFinite(minutes) && minutes > 0 ? Math.round(minutes * 60) : null, skipped };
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
  const own = (Array.isArray(cfg.filters) ? cfg.filters : []).filter((f) => f && f.enabled !== false && typeof f.table === "string" && /^[a-z0-9_]+$/i.test(f.table));
  const byName = new Map();
  for (const f of [...(imported?.filters ?? []), ...own]) byName.set(f.name ?? f.table, f);
  const filters = [...byName.values()].slice(0, MAX_FILTERS).map((f, i) => ({
    id: `f${i}`,
    name: String(f.name ?? f.table).slice(0, 80),
    table: f.table,
    query: String(f.query ?? ""),
    fields: [...new Set(Array.isArray(f.fields) && f.fields.length > 0 ? f.fields : [...globalFields, ...extraFields, ...strings(tableFields[f.table])])].filter((x) => /^[\w.]+$/.test(x)),
    thresholds: { ...thresholds, ...(f.thresholds ?? {}) },
  }));
  const pollSec = Math.max(30, Number(cfg.pollSec) || imported?.pollSec || 300);
  return { instance, filters, pollSec, debug: cfg.debug === true, colors: cleanColors(cfg.colors), maxTickets: Math.min(100, Math.max(1, Number(cfg.maxTickets) || 25)) };
}

/**
 * The ticket monitor's config file as servicenow.* option changes, for the
 * settings window's Import button. Only the keys the monitor defines are read
 * (settings.domain, colors, additionalFields, tableSpecificFields,
 * refreshInterval, debug and the queues), so nothing else in the file, and no
 * credential, can reach the config. Filters carry name, table and query only;
 * their fields come from additionalFields and tableFields.
 * @returns {{changes: Record<string, unknown>, filters: object[], skipped: number}}
 */
function monitorToChanges(monitor) {
  const settings = monitor?.settings ?? {};
  const parsed = importMonitorConfig({ queues: monitor?.queues });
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
  return { changes, filters: parsed.filters.map(({ name, table, query }) => ({ name, table, query })), skipped: parsed.skipped };
}

/**
 * The ticket monitor's file format from current option values, so the two
 * apps stay interchangeable. No credentials: the monitor keeps those apart.
 * @param {{instance?: string, pollSec?: number, additionalFields?: string[], tableFields?: object, colors?: object, debug?: boolean, filters?: object[]}} v
 */
function exportMonitorConfig(v) {
  const origin = normalizeInstance(v.instance ?? "");
  const list = (table, query, json) => `${origin ?? "https://example.invalid"}/${table}_list.do?${json ? "JSONv2&displayvalue=true&" : ""}sysparm_query=${encodeURIComponent(query ?? "")}`;
  const queues = (v.filters ?? []).filter((f) => f?.table).map((f, i) => ({
    id: `q${String(i + 1).padStart(5, "0")}`,
    name: f.name ?? f.table,
    url: list(f.table, f.query, false),
    jsonUri: list(f.table, f.query, true),
    link_type: "count",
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
  parseInstanceInput,
  monitorToChanges,
  exportMonitorConfig, normalizeInstance, parseListUrl, importMonitorConfig, resolveConfig, DEFAULT_FIELDS, DEFAULT_THRESHOLDS };
