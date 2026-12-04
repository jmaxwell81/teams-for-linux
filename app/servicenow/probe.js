"use strict";

const { parseInstanceInput } = require("./config");
const { hostOf, classifyFailure } = require("./errors");

/**
 * Settings window "Test connection": one unauthenticated GET to the table API
 * of the instance, to see whether the host exists and answers. A 401 or 403
 * means it is reachable and wants a sign-in, which is the good outcome here.
 * No cookie, header or credential is sent.
 *
 * @param {string} input - what is in the instance field
 * @param {(url: string, init: object) => Promise<{status: number}>} fetchFn
 * @returns {Promise<{ok: boolean, host: string, message: string}>}
 */
async function probeInstance(input, fetchFn) {
  const parsed = parseInstanceInput(input);
  if (parsed.error) return { ok: false, host: "", message: parsed.error };
  const host = hostOf(parsed.instance);
  try {
    const res = await fetchFn(`${parsed.instance}/api/now/table/sys_user?sysparm_limit=1&sysparm_fields=sys_id`, {
      method: "GET",
      headers: { Accept: "application/json" },
      credentials: "omit",
      redirect: "manual",
      signal: AbortSignal.timeout(10000),
    });
    if (res.status === 401 || res.status === 403) return { ok: true, host, message: `${host} is reachable and asks for a sign-in. That is expected.` };
    if (res.status >= 200 && res.status < 400) return { ok: true, host, message: `${host} is reachable.` };
    return { ok: false, host, message: `${host} answered with HTTP ${res.status}. Check the instance name.` };
  } catch (error) {
    const failure = classifyFailure(error, parsed.instance);
    return { ok: false, host, message: failure.status === "misconfigured" ? failure.error : `Could not reach ${host} (${error?.message ?? "error"}).` };
  }
}

module.exports = { probeInstance };
