"use strict";

// Streamable HTTP MCP endpoint (spec 2025-03-26): JSON-RPC over POST /mcp, JSON responses, no sessions, no SSE.
// 127.0.0.1 only, bearer token, no Origin header allowed (a browser page cannot reach it), 1 MB body cap.

const http = require("node:http");
const crypto = require("node:crypto");
const { visible, callTool } = require("./tools");

const PROTOCOL_VERSION = "2025-03-26";
const MAX_BODY = 1024 * 1024;

const digest = (s) => crypto.createHash("sha256").update(s).digest();

/**
 * @param {object} o
 * @param {string} o.token
 * @param {() => number} o.port - the port in use (Host check)
 * @param {() => object|null} o.getApi - the appbus plugin's api
 * @param {() => boolean} o.allowWrites
 * @param {() => object[]} [o.getProviders] - extra tool providers in force right now (registry.active())
 * @param {string} o.version
 */
function createMcpServer({ token, port, getApi, allowWrites, version, getProviders = () => [] }) {
  const rpc = (id, payload) => ({ jsonrpc: "2.0", id, ...payload });
  const err = (id, code, message) => rpc(id, { error: { code, message } });

  async function dispatch(msg) {
    if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return err(msg?.id ?? null, -32600, "invalid request");
    const { id, method, params } = msg;
    if (id === undefined || id === null) return null; // a notification (initialized, cancelled): nothing to answer
    switch (method) {
      case "initialize":
        return rpc(id, { result: { protocolVersion: PROTOCOL_VERSION, capabilities: { tools: { listChanged: false } }, serverInfo: { name: "teams-ii-appbus", version } } });
      case "ping":
        return rpc(id, { result: {} });
      case "tools/list":
        return rpc(id, { result: { tools: visible(allowWrites(), getProviders()) } });
      case "tools/call": {
        const res = callTool(getApi(), allowWrites(), params?.name, params?.arguments, getProviders());
        if (res.unknown) return err(id, -32602, `unknown tool: ${String(params?.name).slice(0, 60)}`);
        const body = res.ok ? await res.result : { ok: false, message: res.message };
        const failed = !res.ok || body?.ok === false;
        return rpc(id, { result: { content: [{ type: "text", text: JSON.stringify(body) }], isError: failed } });
      }
      default:
        return err(id, -32601, "method not found");
    }
  }

  const send = (res, status, body, headers = {}) => {
    res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers });
    res.end(body === undefined ? undefined : JSON.stringify(body));
  };

  return http.createServer((req, res) => {
    const p = port();
    if (req.headers.host !== `127.0.0.1:${p}` && req.headers.host !== `localhost:${p}`) return send(res, 403, { error: "bad Host" });
    if (req.headers.origin !== undefined) return send(res, 403, { error: "Origin not allowed" });
    let pathname;
    try {
      pathname = new URL(req.url, "http://x").pathname;
    } catch {
      return send(res, 400, { error: "bad request" }); // a malformed target must not throw out of the request handler
    }
    if (pathname !== "/mcp") return send(res, 404, { error: "not found" });
    const auth = String(req.headers.authorization ?? "");
    if (!auth.startsWith("Bearer ") || !crypto.timingSafeEqual(digest(auth.slice(7)), digest(token))) return send(res, 401, { error: "missing or wrong bearer token" }, { "WWW-Authenticate": "Bearer" });
    if (req.method !== "POST") return send(res, 405, { error: "POST only" }, { Allow: "POST" });
    const chunks = [];
    let size = 0;
    let over = false;
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        over = true;
        send(res, 413, { error: "body larger than 1 MB" }, { Connection: "close" });
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", async () => {
      if (over) return;
      let msg;
      try {
        msg = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        return send(res, 400, err(null, -32700, "parse error"));
      }
      const out = Array.isArray(msg) ? (await Promise.all(msg.map(dispatch))).filter(Boolean) : await dispatch(msg);
      if (out === null || (Array.isArray(out) && out.length === 0)) return send(res, 202);
      send(res, 200, out);
    });
  });
}

module.exports = { createMcpServer, PROTOCOL_VERSION, MAX_BODY };
