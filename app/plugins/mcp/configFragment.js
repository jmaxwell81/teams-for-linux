"use strict";

// Config this built-in plugin owns: option definitions merged into app/config/options.js and the Teams II settings
// sections, field limits and live-apply paths merged into app/plugins/teams2-settings/schema.js (see app/plugins/builtinConfig.js).
module.exports = {
  "order": 41,
  "options": {
    "mcp": {
      "default": {
        "enabled": true,
        "port": 47893,
        "allowWrites": true
      },
      "describe": "MCP server for AI agents (Streamable HTTP on 127.0.0.1, bearer token in the plugin's data folder, file mcp-token). Gives agents the AppBus tools: status, recent events, publish, and reading, testing and editing the rules.",
      "type": "object",
      "fields": {
        "enabled": {
          "type": "boolean",
          "describe": "Run the MCP server. It listens on 127.0.0.1 only and every request needs the bearer token."
        },
        "port": {
          "type": "number",
          "describe": "TCP port on 127.0.0.1. Default 47893."
        },
        "allowWrites": {
          "type": "boolean",
          "describe": "Let agents publish events (bus_publish) and change the rules (rules_set, rules_rollback). Default on: rules are declarative and every change is kept in the rules history. Off leaves the read-only tools."
        }
      },
      "applyMode": "restart"
    }
  },
  "settings": {
    "sections": [
      {
        "id": "mcp",
        "title": "MCP server",
        "toggle": "mcp.enabled",
        "groups": [
          {
            "title": "Access",
            "fields": [
              "mcp.port",
              "mcp.allowWrites"
            ]
          }
        ]
      }
    ],
    "limits": {
      "mcp.port": {
        "min": 1024,
        "max": 65535,
        "integer": true
      }
    },
    "livePaths": [
      "mcp.allowWrites"
    ]
  }
};
