"use strict";

/**
 * The single choke point for every request the ServiceNow panel sends. Whatever
 * a caller builds, nothing leaves unless it is:
 *  - https, to the configured instance's own origin (so a Basic header or a
 *    token can never be sent to another host), and
 *  - a GET, with ONE named exception: the OAuth token endpoint.
 */
const TOKEN_POST_ALLOWANCE = { method: "POST", path: "/oauth_token.do" };

function guardedFetch(instance, fetchFn) {
  const origin = new URL(instance).origin;
  if (!origin.startsWith("https://")) throw new Error("the instance must be https");
  return (url, init = {}) => {
    const target = new URL(url);
    if (target.origin !== origin) throw new Error("request outside the configured instance");
    const method = init.method ?? "GET";
    const isToken = method === TOKEN_POST_ALLOWANCE.method && target.pathname === TOKEN_POST_ALLOWANCE.path;
    if (method !== "GET" && !isToken) throw new Error(`read-only client: ${method} is not allowed`);
    return fetchFn(url, init);
  };
}

module.exports = { guardedFetch, TOKEN_POST_ALLOWANCE };
