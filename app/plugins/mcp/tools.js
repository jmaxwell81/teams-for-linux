"use strict";

// The MCP tools (spec section 5). Names and arguments are identical in every app. Each handler calls the AppBus API.
// Other plugins add tools through registry.js (the recorder's, see recorder/mcpTools.js); they are passed in as `providers`.

const obj = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });

const TOOLS = [
  { name: "bus_status", write: false, description: "AppBus status of this app: app name, peers (connected or not), rules version, hash and last rule error, counters.", inputSchema: obj({}) },
  {
    name: "bus_recent_events",
    write: false,
    description: "Events this node saw lately, newest first (memory only). Filter by type pattern (notification.*), origin app and since (epoch ms).",
    inputSchema: obj({ limit: { type: "integer", minimum: 1, maximum: 500 }, type: { type: "string" }, origin: { type: "string" }, since: { type: "integer" } }),
  },
  {
    name: "bus_publish",
    write: true,
    description: "Publish an event as this app. It goes through the egress rules (they may show it here, forward it to peers or drop it).",
    inputSchema: obj({ type: { type: "string", description: "e.g. notification.message" }, data: { type: "object", description: "notification.* needs data.title" }, corr: { type: "string" } }, ["type", "data"]),
  },
  {
    name: "teams_message_user",
    write: true,
    description: "Open a 1:1 Teams chat with someone and put a message in the compose box; with send true also press Send. Needs appbus.allowChatCommands. Limited to 10 per hour; the same text to the same person within 10 minutes is refused. Returns { ok, sent, note }.",
    inputSchema: obj({ to: { type: "string", description: "email address" }, text: { type: "string", description: "plain text, up to 2000 characters" }, url: { type: "string", description: "optional https link, added on its own line" }, send: { type: "boolean", description: "default false: leave it in the compose box" } }, ["to", "text"]),
  },
  { name: "rules_get", write: false, description: "The rules in force with their version and hash.", inputSchema: obj({}) },
  { name: "rules_validate", write: false, description: "Validate a rules document. Returns every error with a JSON pointer. Changes nothing.", inputSchema: obj({ rules: { type: "object" } }, ["rules"]) },
  {
    name: "rules_test",
    write: false,
    description: "Run the evaluator on a sample event against the given rules, or the rules in force. Returns the resulting event and actions. Changes nothing.",
    inputSchema: obj({ event: { type: "object", description: "{ type, origin?, data }" }, stage: { type: "string", enum: ["ingress", "egress"] }, rules: { type: "object" } }, ["event"]),
  },
  {
    name: "rules_set",
    write: true,
    description: "Replace the rules. expected_version must be the version you read with rules_get; the new version is expected_version + 1. Refused when the document is invalid or the version is stale. The previous file stays in the history.",
    inputSchema: obj({ rules: { type: "object" }, expected_version: { type: "integer" } }, ["rules", "expected_version"]),
  },
  { name: "rules_history", write: false, description: "The last 20 versions of the rules file, newest first.", inputSchema: obj({}) },
  {
    name: "rules_rollback",
    write: true,
    description: "Restore a version from rules_history as a new version.",
    inputSchema: obj({ version: { type: "integer" }, expected_version: { type: "integer" } }, ["version"]),
  },
];

const HANDLERS = {
  bus_status: (api) => api.status(),
  bus_recent_events: (api, a) => ({ events: api.recentEvents(a) }),
  bus_publish: (api, a) => api.publish({ type: a.type, data: a.data, corr: a.corr }),
  teams_message_user: (api, a) => (api.messageUser ? api.messageUser({ to: a.to, text: a.text, url: a.url, send: a.send === true }) : { ok: false, message: "chat commands are not available" }),
  rules_get: (api) => api.rulesGet(),
  rules_validate: (api, a) => api.rulesValidate(a.rules),
  rules_test: (api, a) => api.rulesTest({ event: a.event, stage: a.stage, rules: a.rules }),
  rules_set: (api, a) => api.rulesSet(a.rules, a.expected_version),
  rules_history: (api) => ({ versions: api.rulesHistory() }),
  rules_rollback: (api, a) => api.rulesRollback(a.version, a.expected_version),
};

/** @param {object[]} [providers] - active tool providers from registry.js (the recorder's tools, ...) */
const visible = (allowWrites, providers = []) => [...TOOLS, ...providers.flatMap((p) => p.tools)].filter((t) => allowWrites || !t.write).map(({ write: _w, ...t }) => t);

/**
 * @returns {{ok: true, result: object} | {ok: false, message: string}} result is what the tool returns; a failure the
 *   agent can act on (stale version, invalid document) is still `ok` with `result.ok === false`.
 */
function callTool(api, allowWrites, name, args, providers = []) {
  const provider = providers.find((p) => p.tools.some((t) => t.name === name));
  if (provider) {
    if (provider.tools.find((t) => t.name === name).write && !allowWrites) return { ok: false, message: "writes are switched off (mcp.allowWrites)" };
    try {
      return { ok: true, result: provider.call(name, args) };
    } catch (error) {
      return { ok: false, message: error.message };
    }
  }
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) return { unknown: true };
  if (tool.write && !allowWrites) return { ok: false, message: "writes are switched off (mcp.allowWrites)" };
  if (!api) return { ok: false, message: "the appbus plugin is not running" };
  try {
    return { ok: true, result: HANDLERS[name](api, args && typeof args === "object" ? args : {}) };
  } catch (error) {
    return { ok: false, message: error.message };
  }
}

module.exports = { TOOLS, visible, callTool };
