"use strict";

const DEFAULT_FIELDS = ["number", "short_description", "state", "assigned_to", "priority", "opened_at"];
const DEFAULT_THRESHOLDS = { warn: 5, critical: 10 };
const MAX_FILTERS = 40;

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
  const own = (Array.isArray(cfg.filters) ? cfg.filters : []).filter((f) => f && typeof f.table === "string" && /^[a-z0-9_]+$/i.test(f.table));
  const byName = new Map();
  for (const f of [...(imported?.filters ?? []), ...own]) byName.set(f.name ?? f.table, f);
  const filters = [...byName.values()].slice(0, MAX_FILTERS).map((f, i) => ({
    id: `f${i}`,
    name: String(f.name ?? f.table).slice(0, 80),
    table: f.table,
    query: String(f.query ?? ""),
    fields: [...new Set(Array.isArray(f.fields) && f.fields.length > 0 ? f.fields : globalFields)].filter((x) => /^[\w.]+$/.test(x)),
    thresholds: { ...thresholds, ...(f.thresholds ?? {}) },
  }));
  const pollSec = Math.max(30, Number(cfg.pollSec) || imported?.pollSec || 300);
  return { instance, filters, pollSec, maxTickets: Math.min(100, Math.max(1, Number(cfg.maxTickets) || 25)) };
}

module.exports = { normalizeInstance, parseListUrl, importMonitorConfig, resolveConfig, DEFAULT_FIELDS, DEFAULT_THRESHOLDS };
