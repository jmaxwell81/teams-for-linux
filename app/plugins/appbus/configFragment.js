"use strict";

// Config this built-in plugin owns: option definitions merged into app/config/options.js and the Teams II settings
// sections, field limits and live-apply paths merged into app/plugins/teams2-settings/schema.js (see app/plugins/builtinConfig.js).
module.exports = {
  "order": 40,
  "options": {
    "appbus": {
      "default": {
        "enabled": true,
        "appName": "teams-ii",
        "publishNotifications": true,
        "recentEvents": 500,
        "defaultIngress": "notify",
        "defaultEgress": "forward:*",
        "allowChatCommands": false
      },
      "describe": "AppBus: exchange notifications and events with other desktop apps of yours (Outlook II, ...) over a local socket mesh, filtered by the rules in appbus-rules.json. Notifications from another app are shown on the desktop unless a rule says otherwise.",
      "type": "object",
      "fields": {
        "enabled": {
          "type": "boolean",
          "describe": "Run the AppBus node. Local sockets only, never TCP."
        },
        "appName": {
          "type": "string",
          "describe": "This instance's name on the bus: teams-ii, or teams-ii-NAME for a second instance started with teams-ii --instance NAME (that launcher sets it). Instances of Teams II do not talk to each other over the bus. Applies after a restart."
        },
        "publishNotifications": {
          "type": "boolean",
          "describe": "Publish each Teams notification to the other apps as notification.message, call, calendar or other, through your egress rules. Default on."
        },
        "recentEvents": {
          "type": "number",
          "describe": "How many recent events the MCP tool bus_recent_events can see. Kept in memory only, never logged. Default 500; 0 keeps none."
        },
        "defaultIngress": {
          "type": "string",
          "choices": [
            "notify",
            "drop"
          ],
          "describe": "What happens to an event from another app when no rule acts: notify (show it on the desktop, the default) or drop. Only used when the rules file is first created; edit defaults.ingress in appbus-rules.json afterwards."
        },
        "defaultEgress": {
          "type": "string",
          "describe": "What happens to your own events when no rule acts: forward:* (every peer, the default), forward:<app,app> or drop. Only used when the rules file is first created."
        },
        "allowChatCommands": {
          "type": "boolean",
          "describe": "Let Outlook II open a chat and fill (or send) a message through a command.teams.chat event. Off by default. Max 10 per hour, duplicates ignored."
        }
      },
      "applyMode": "restart"
    }
  },
  "settings": {
    "sections": [
      {
        "id": "appbus",
        "title": "AppBus",
        "toggle": "appbus.enabled",
        "groups": [
          {
            "title": "Sharing",
            "fields": [
              "appbus.publishNotifications",
              "appbus.recentEvents",
              "appbus.allowChatCommands"
            ]
          }
        ]
      }
    ],
    "limits": {
      "appbus.recentEvents": {
        "min": 0,
        "max": 5000,
        "integer": true
      }
    },
    "livePaths": [
      "appbus.recentEvents",
      "appbus.allowChatCommands"
    ]
  }
};
