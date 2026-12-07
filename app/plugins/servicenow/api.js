"use strict";

const { groupQuery, parseStats } = require("./groups");

const TIMEOUT_MS = 30000;

/**
 * The instance wants a sign-in. `reason`: "needed" (no session, or a redirect to the login page), "rejected" (HTTP
 * 401/403 for the credentials that were sent), "redirect" (sent to the login page despite them) or "missing" (nothing saved to send yet).
 */
class UnauthenticatedError extends Error {
  constructor({ reason = "needed", status = 0, message = "not signed in" } = {}) {
    super(message);
    this.name = "UnauthenticatedError";
    this.reason = reason;
    this.status = status;
  }
}

/**
 * Read-only ServiceNow Table API client. Every request goes through request(),
 * which only ever issues GET; a different method is a programming error that
 * throws before anything is sent. Authentication is whatever the injected
 * `fetchFn` carries: in the app, an Electron session whose cookies come from
 * a normal sign-in window (so SSO and MFA work). With an `auth` object (basic or
 * OAuth, see auth.js) its per-request headers are added; this file never stores
 * or logs them.
 *
 * @param {object} o
 * @param {string} o.instance - https origin
 * @param {(url: string, init: {method: "GET", headers: object, signal: AbortSignal}) => Promise<Response>} o.fetchFn
 * @param {{headers: () => Promise<object>, rejected: () => Promise<boolean>, strict: boolean}} [o.auth]
 */
function createClient({ instance, fetchFn, auth = null }) {
  async function request(url, method = "GET") {
    if (method !== "GET") throw new Error(`read-only client: ${method} is not allowed`);
    if (!url.startsWith(`${instance}/`)) throw new Error("request outside the configured instance");
    const send = async () => fetchFn(url, {
      method: "GET",
      // A refresh must reach ServiceNow, never a copy Chromium kept of the last answer.
      cache: "no-store",
      headers: { Accept: "application/json", ...(auth ? await auth.headers() : {}) },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      // Credentials ride in a header, so no cookies and no redirect (which could carry them somewhere else).
      ...(auth?.strict ? { credentials: "omit", redirect: "manual" } : {}),
    });
    let res = await send();
    // A rejected token may only have expired: refresh once and repeat the same GET.
    if (res.status === 401 && auth && (await auth.rejected())) res = await send();
    // A session that expired redirects to the login page (HTML) or answers 401/403.
    const type = res.headers?.get?.("content-type") ?? "";
    // A redirect that was not followed (3xx, or status 0 / "opaqueredirect" from a manual redirect) is the same
    // thing: ServiceNow sending an unauthenticated request to its sign-in page.
    const redirected = res.type === "opaqueredirect" || res.status === 0 || (res.status >= 300 && res.status < 400);
    // With a browser session ServiceNow answers an unauthenticated REST call 401; 403 is an ACL on the table
    // (a signed-in user who may not read it), which signing in again cannot fix.
    if (res.status === 403 && !auth?.strict) throw Object.assign(new Error("HTTP 403: signed in, but this account may not read that table"), { status: 403 });
    if (res.status === 401 || res.status === 403) throw new UnauthenticatedError({ reason: auth?.strict ? "rejected" : "needed", status: res.status });
    if (redirected || (res.ok && !type.includes("json"))) throw new UnauthenticatedError({ reason: auth?.strict ? "redirect" : "needed", status: res.status });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res;
  }

  return {
    /** Table API URL for a filter. */
    buildUrl({ table, query, fields, limit }) {
      const params = new URLSearchParams({
        sysparm_limit: String(limit),
        sysparm_display_value: "all",
        sysparm_exclude_reference_link: "true",
      });
      if (query) params.set("sysparm_query", query);
      // sys_id always rides along: the Open link and the copied link are built from it.
      if (fields?.length) params.set("sysparm_fields", [...new Set([...fields, "sys_id"])].join(","));
      return `${instance}/api/now/table/${encodeURIComponent(table)}?${params}`;
    },

    /** Stats API URL: the count per distinct value of the group-by fields (read-only aggregate). */
    buildStatsUrl({ table, query, groupBy }) {
      const params = new URLSearchParams({ sysparm_count: "true", sysparm_group_by: groupBy.join(","), sysparm_display_value: "all" });
      if (query) params.set("sysparm_query", query);
      return `${instance}/api/now/stats/${encodeURIComponent(table)}?${params}`;
    },

    /** @returns {Promise<{count: number, groups: object[]}>} every group with its real count; count is their sum */
    async fetchGroups(filter) {
      const res = await request(this.buildStatsUrl(filter));
      const groups = parseStats(await res.json(), filter.groupBy);
      return { count: groups.reduce((n, g) => n + g.count, 0), groups };
    },

    /** The first `limit` records of one group: the queue's own query narrowed to the group's values. */
    async fetchGroupRecords(filter, values, limit) {
      const res = await request(this.buildUrl({ table: filter.table, query: groupQuery(filter.query, values), fields: filter.fields, limit }));
      const body = await res.json();
      return Array.isArray(body?.result) ? body.result : [];
    },

    /** Cheap sign-in probe. */
    async checkSession() {
      try {
        await request(`${instance}/api/now/table/sys_user?sysparm_limit=1&sysparm_fields=sys_id`);
      } catch (error) {
        if (error.status !== 403) throw error; // no read on sys_user is common; the filters' own tables decide
      }
      return true;
    },

    /** @returns {Promise<{count: number, records: object[]}>} */
    async fetchFilter(filter, limit) {
      const url = this.buildUrl({ table: filter.table, query: filter.query, fields: filter.fields, limit });
      const res = await request(url);
      const body = await res.json();
      const records = Array.isArray(body?.result) ? body.result : [];
      const header = res.headers.get("x-total-count"); // null when absent: Number(null) would be 0
      const total = header === null || header === "" ? NaN : Number(header);
      return { count: Number.isFinite(total) && total >= 0 ? total : records.length, records };
    },

    request,
  };
}

module.exports = { createClient, UnauthenticatedError };
