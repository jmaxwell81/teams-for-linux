"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { createMcpServer } = require("./server");
const registry = require("./registry");

/**
 * Entry of the built-in MCP plugin: a local MCP server for AI agents. The tools are AppBus's (spec section 5) and are
 * served from the appbus plugin's api, plus the tools other plugins register in registry.js. Menu: Plugins > MCP server > Copy MCP token.
 */
let server = null;

/** The bearer token, created 0600 on first run. */
function loadToken(dir) {
  const file = path.join(dir, "mcp-token");
  try {
    const t = fs.readFileSync(file, "utf8").trim();
    if (/^[0-9a-f]{64}$/.test(t)) return t;
  } catch {
    // create below
  }
  const t = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(file, `${t}\n`, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  return t;
}

exports.activate = async (ctx) => {
  const cfg = () => ctx.core.config().mcp ?? {};
  const token = loadToken(ctx.storage.dir);
  const port = Number(cfg().port) || 47893;
  server = createMcpServer({
    token,
    port: () => port,
    getApi: () => ctx.core.api("appbus"),
    allowWrites: () => cfg().allowWrites !== false,
    // Tools other plugins registered (the recorder's), only while mcp.recorderTools is on and that plugin's own feature is enabled.
    getProviders: () => (cfg().recorderTools !== false ? registry.active().map((p) => (cfg().recorderWrites === true ? p : { ...p, tools: p.tools.filter((t) => !t.write) })) : []),
    version: require("../../../package.json").version,
  });
  await new Promise((resolve) => {
    server.once("error", (error) => {
      ctx.log.warn(`MCP server could not listen on 127.0.0.1:${port} (${error.code ?? "error"})`);
      server = null;
      resolve();
    });
    server.listen(port, "127.0.0.1", () => {
      ctx.log.info(`MCP server listening on 127.0.0.1:${port}`);
      resolve();
    });
  });
  ctx.ui.menuItem({
    label: "Copy MCP token",
    click: () => require("electron").clipboard.writeText(token),
  });
};

exports.deactivate = async () => {
  const s = server;
  server = null;
  if (s) await new Promise((resolve) => (s.closeAllConnections?.(), s.close(resolve)));
};
