"use strict";

const { PermissionError } = require("./errors");

const MAX_BODY = 5 * 1024 * 1024;
const MAX_REDIRECTS = 3;

/**
 * The one choke point for plugin network access. Every request, and every redirect hop, passes here.
 * Requires an https URL with no credentials and no odd port, whose host is exactly a granted host,
 * and GET unless the host is granted for POST.
 * @param {{network?: string[], networkPost?: Array<{host: string}>}} manifest
 * @param {string[]} granted grant tokens
 * @returns {URL} the parsed target
 */
function checkRequest(manifest, granted, url, method = "GET") {
  const have = new Set(granted);
  let target;
  try {
    target = new URL(url);
  } catch {
    throw new PermissionError("network", "not a valid URL");
  }
  if (target.protocol !== "https:") throw new PermissionError("network", "only https is allowed");
  if (target.username || target.password) throw new PermissionError("network", "credentials in the URL are not allowed");
  if (target.port && target.port !== "443") throw new PermissionError("network", "only port 443 is allowed");
  const host = target.hostname.toLowerCase();
  if (!have.has("network") || !have.has(`network:${host}`) || !(manifest.network ?? []).includes(host)) {
    throw new PermissionError(`network:${host}`, "host is not granted");
  }
  const m = String(method).toUpperCase();
  if (m === "POST") {
    if (!have.has(`networkPost:${host}`) || !(manifest.networkPost ?? []).some((p) => p.host === host)) throw new PermissionError(`networkPost:${host}`, "POST is not granted for this host");
  } else if (m !== "GET") {
    throw new PermissionError("network", `${m} is not allowed`);
  }
  return target;
}

/**
 * @param {object} o
 * @param {(url: string, init: object) => Promise<Response>} o.fetchImpl - net.fetch
 * @param {() => string[]} o.granted - read at call time, so a revoke applies at once
 */
function createHttp({ manifest, granted, fetchImpl, onDenied = () => {} }) {
  async function request(method, url, init = {}) {
    let current = url;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      let target;
      try {
        target = checkRequest(manifest, granted(), current, method);
      } catch (error) {
        onDenied(`http.${method.toLowerCase()}`, error);
        throw error;
      }
      const res = await fetchImpl(target.href, { method, headers: init.headers, body: method === "POST" ? init.body : undefined, redirect: "manual", credentials: "omit" });
      if ([301, 302, 303, 307, 308].includes(res.status)) {
        const next = res.headers.get("location");
        if (!next) break;
        current = new URL(next, target).href;
        continue;
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > MAX_BODY) throw new Error("response is larger than 5 MB");
      return { status: res.status, ok: res.ok, headers: Object.fromEntries(res.headers.entries()), text: () => buf.toString("utf8"), json: () => JSON.parse(buf.toString("utf8")) };
    }
    throw new Error("too many redirects");
  }
  return { get: (url, init) => request("GET", url, init), post: (url, body, init = {}) => request("POST", url, { ...init, body }) };
}

module.exports = { checkRequest, createHttp, MAX_BODY };
