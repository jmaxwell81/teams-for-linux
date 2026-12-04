"use strict";

const fs = require("node:fs");
const path = require("node:path");

const SCHEME = "plugin";
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8" };

/**
 * Map a plugin:// request to a file inside `root`, or null. Refuses other hosts, "..", encoded
 * separators, NUL, symlinks that leave the folder, and anything that is not a regular file.
 */
function resolvePluginFile(root, expectedId, requestUrl) {
  let u;
  try {
    u = new URL(requestUrl);
  } catch {
    return null;
  }
  if (u.protocol !== `${SCHEME}:` || u.hostname !== expectedId) return null;
  let rel;
  try {
    rel = decodeURIComponent(u.pathname);
  } catch {
    return null;
  }
  if (rel.includes("\0") || rel.includes("\\") || rel.split("/").some((p) => p === "..")) return null;
  try {
    const realRoot = fs.realpathSync(root);
    const real = fs.realpathSync(path.join(realRoot, rel));
    if (!real.startsWith(realRoot + path.sep) || !fs.statSync(real).isFile()) return null;
    return real;
  } catch {
    return null;
  }
}

/** Response parts for a resolved file. */
function fileResponse(file) {
  return { body: fs.readFileSync(file), headers: { "content-type": TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream", "content-security-policy": CSP, "x-content-type-options": "nosniff", "cache-control": "no-store" } };
}

/**
 * Serve a plugin folder to its own session and cancel everything else that session tries to load.
 * @param {Electron.Session} ses - a dedicated, non-persistent session for this plugin
 */
function serveFolder(ses, id, root) {
  ses.protocol.handle(SCHEME, (request) => {
    const file = resolvePluginFile(root, id, request.url);
    if (!file) return new Response("not found", { status: 404 });
    const { body, headers } = fileResponse(file);
    return new Response(body, { headers });
  });
  ses.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !details.url.startsWith(`${SCHEME}://${id}/`) && !details.url.startsWith("devtools:") }));
}

module.exports = { SCHEME, CSP, resolvePluginFile, fileResponse, serveFolder };
