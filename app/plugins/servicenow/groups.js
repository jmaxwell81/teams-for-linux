"use strict";

// Pure helpers for "group by" queues: URLs and queries built from a queue's own query plus the values of one
// group, and the parsed reply of the read-only Stats API. No I/O here.

const GROUP_FIELD = /^[a-z0-9_.]{1,80}$/i;
const MAX_GROUP_FIELDS = 2;
const MAX_GROUPS = 200;
const KEY_SEP = "\u001f";

/** One or two distinct field names from a list or a comma separated string; anything else is dropped. */
function cleanGroupBy(value) {
  const list = typeof value === "string" ? value.split(",") : Array.isArray(value) ? value : [];
  const names = list.filter((x) => typeof x === "string").map((x) => x.trim()).filter((x) => GROUP_FIELD.test(x));
  return [...new Set(names)].slice(0, MAX_GROUP_FIELDS);
}

/** `field=value` in encoded-query syntax: "^" inside a value is doubled, an empty value is ISEMPTY. */
function condition(field, value) {
  return value === "" ? `${field}ISEMPTY` : `${field}=${String(value).replaceAll("^", "^^")}`;
}

/**
 * The queue's encoded query narrowed to one group. `values` is [{field, value}], the raw values (sys_id for a
 * reference). A query with "^NQ" (OR-ed blocks) gets the condition in every block.
 */
function groupQuery(query, values) {
  const extra = values.map((v) => condition(v.field, v.value)).join("^");
  const blocks = String(query ?? "").replace(/\^EQ$/, "").split("^NQ");
  return blocks.map((b) => [b.replace(/\^+$/, ""), extra].filter(Boolean).join("^")).join("^NQ");
}

/** The ServiceNow list view (classic UI) of a queue, or of one group of it when `values` is given. */
function groupListUrl(instance, table, query, values = []) {
  return `${instance}/${table}_list.do?sysparm_query=${encodeURIComponent(groupQuery(query, values))}`;
}

const groupKey = (values) => values.map((v) => v.value).join(KEY_SEP);

/**
 * Stats API reply (sysparm_count=true, sysparm_group_by=a,b, display_value=all) as groups, biggest first:
 * [{key, label, count, values: [{field, value, display}]}]. Rows without a usable count are skipped.
 * @param {object} body - parsed JSON
 * @param {string[]} fields - the requested group-by fields, in order
 */
function parseStats(body, fields) {
  const rows = Array.isArray(body?.result) ? body.result : [];
  const groups = [];
  for (const row of rows) {
    const count = Number(row?.stats?.count);
    if (!Number.isFinite(count) || count < 0) continue;
    const by = Array.isArray(row.groupby_fields) ? row.groupby_fields : [];
    const values = fields.map((field, i) => {
      const g = by.find((x) => x?.field === field) ?? by[i] ?? {};
      const raw = g.value ?? g.display_value ?? "";
      return { field, value: String(raw), display: String(g.display_value ?? raw) };
    });
    groups.push({ key: groupKey(values), label: values.map((v) => v.display || "(empty)").join(" / "), count, values });
  }
  groups.sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  return groups.slice(0, MAX_GROUPS);
}

module.exports = { GROUP_FIELD, MAX_GROUP_FIELDS, cleanGroupBy, condition, groupQuery, groupListUrl, groupKey, parseStats };
