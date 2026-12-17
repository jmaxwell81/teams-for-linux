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
        "allowWrites": true,
        "recorderTools": true,
        "recorderWrites": false
      },
      "describe": "MCP server for AI agents (Streamable HTTP on 127.0.0.1, bearer token in the plugin's data folder, file mcp-token). Gives agents the AppBus tools: status, recent events, publish, and reading, testing and editing the rules, and (while the meeting recorder is on) tools to list, read and search recordings, summarize them and edit the recorder's names and terms.",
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
          "describe": "Let agents publish events (bus_publish) and change the rules (rules_set, rules_rollback). Default on: rules are declarative and every change is kept in the rules history. Off leaves the read-only tools. Also covers the recorder tools that write (recorder_summarize, recorder_add_vocabulary)."
        },
        "recorderWrites": {
          "type": "boolean",
          "describe": "Let agents use the recorder tools that change things (recorder_summarize, recorder_add_vocabulary). Default off: meeting text is written by other people, and an agent that reads it could be talked into adding a replacement rule that rewrites every later caption. Needs mcp.allowWrites and mcp.recorderTools too."
        },
        "recorderTools": {
          "type": "boolean",
          "describe": "Give agents the meeting recorder tools (recorder_list_recordings, recorder_get_recording, recorder_get_summary, recorder_get_notes, recorder_search, recorder_summarize, recorder_list_vocabulary, recorder_add_vocabulary). They also need recorder.enabled. Recordings are addressed by folder name only. Default on."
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
              "mcp.allowWrites",
              "mcp.recorderTools",
              "mcp.recorderWrites"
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
      "mcp.allowWrites",
      "mcp.recorderTools",
      "mcp.recorderWrites"
    ]
  }
};
