"use strict";

const { parseInstanceInput } = require("./config");
const { hostOf, describeError, isNetworkFailure, DNS_PATTERN } = require("./errors");

const TIMEOUT_MS = 10000;

/**
 * Settings window "Test connection": one unauthenticated GET to the table API
 * of the instance, to see whether the host exists and answers. ANY HTTP
 * answer counts as reachable, including a redirect to a sign-in page (302) and
 * the status 0 / "opaqueredirect" response a manual redirect gives under
 * Electron's net.fetch. Only DNS, connection, TLS and timeout errors fail, and
 * they carry the real error text. No cookie, header or credential is sent.
 *
 * @param {string} input - what is in the instance field
 * @param {(url: string, init: object) => Promise<{status: number, type?: string}>} fetchFn
 * @returns {Promise<{ok: boolean, host: string, message: string}>}
 */
async function probeInstance(input, fetchFn) {
  const parsed = parseInstanceInput(input);
  if (parsed.error) return { ok: false, host: "", message: parsed.error };
  const host = hostOf(parsed.instance);
  const url = `${parsed.instance}/api/now/table/sys_user?sysparm_limit=1&sysparm_fields=sys_id`;
  const attempt = (redirect) => fetchFn(url, { method: "GET", headers: { Accept: "application/json" }, credentials: "omit", redirect, signal: AbortSignal.timeout(TIMEOUT_MS) });
  try {
    let res;
    try {
      res = await attempt("manual");
    } catch (error) {
      // Not a network failure: the manual redirect itself may have been refused. Follow it, with no credentials.
      if (isNetworkFailure(error)) throw error;
      res = await attempt("follow");
    }
    return { ok: true, host, message: describeAnswer(host, res) };
  } catch (error) {
    const detail = describeError(error);
    if (DNS_PATTERN.test(detail)) return { ok: false, host, message: `Could not find ${host} (${detail}). Check the instance name in settings.` };
    return { ok: false, host, message: `Could not reach ${host}: ${detail}` };
  }
}

function describeAnswer(host, res) {
  const status = Number(res?.status ?? 0);
  if (res?.type === "opaqueredirect" || status === 0 || (status >= 300 && status < 400)) return `${host} is reachable; it redirects to sign-in${status ? ` (HTTP ${status})` : ""}.`;
  if (status === 401 || status === 403) return `${host} is reachable and asks for a sign-in (HTTP ${status}). That is expected.`;
  if (status >= 200 && status < 300) return `${host} is reachable (HTTP ${status}).`;
  return `${host} is reachable but answered HTTP ${status}. Check that this is the right instance.`;
}

module.exports = { probeInstance };
