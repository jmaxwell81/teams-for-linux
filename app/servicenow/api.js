"use strict";

const TIMEOUT_MS = 30000;

class UnauthenticatedError extends Error {
  constructor() {
    super("not signed in");
    this.name = "UnauthenticatedError";
  }
}

/**
 * Read-only ServiceNow Table API client. Every request goes through request(),
 * which only ever issues GET; a different method is a programming error that
 * throws before anything is sent. Authentication is whatever the injected
 * `fetchFn` carries: in the app, an Electron session whose cookies come from
 * a normal sign-in window (so SSO and MFA work). No password or token is
 * handled, stored or logged here.
 *
 * @param {object} o
 * @param {string} o.instance - https origin
 * @param {(url: string, init: {method: "GET", headers: object, signal: AbortSignal}) => Promise<Response>} o.fetchFn
 */
function createClient({ instance, fetchFn }) {
  async function request(url, method = "GET") {
    if (method !== "GET") throw new Error(`read-only client: ${method} is not allowed`);
    if (!url.startsWith(`${instance}/`)) throw new Error("request outside the configured instance");
    const res = await fetchFn(url, { method: "GET", headers: { Accept: "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    // A session that expired redirects to the login page (HTML) or answers 401/403.
    const type = res.headers?.get?.("content-type") ?? "";
    // A redirect that was not followed (3xx, or status 0 / "opaqueredirect" from a manual redirect) is the same
    // thing: ServiceNow sending an unauthenticated request to its sign-in page.
    const redirected = res.type === "opaqueredirect" || res.status === 0 || (res.status >= 300 && res.status < 400);
    if (res.status === 401 || res.status === 403 || redirected || (res.ok && !type.includes("json"))) throw new UnauthenticatedError();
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
      if (fields?.length) params.set("sysparm_fields", fields.join(","));
      return `${instance}/api/now/table/${encodeURIComponent(table)}?${params}`;
    },

    /** Cheap sign-in probe. */
    async checkSession() {
      await request(`${instance}/api/now/table/sys_user?sysparm_limit=1&sysparm_fields=sys_id`);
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
