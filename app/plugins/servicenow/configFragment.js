"use strict";

// Config this built-in plugin owns: option definitions merged into app/config/options.js and the Teams II settings
// sections, field limits and live-apply paths merged into app/plugins/teams2-settings/schema.js (see app/plugins/builtinConfig.js).
module.exports = {
  "order": 40,
  "options": {
    "servicenow": {
      "default": {
        "enabled": false,
        "instance": "",
        "importFile": "",
        "importMigrated": false,
        "filters": [],
        "fields": [
          "number",
          "short_description",
          "state",
          "assigned_to",
          "priority",
          "opened_at"
        ],
        "pollSec": 300,
        "maxTickets": 25,
        "thresholds": {
          "warn": 5,
          "critical": 10
        },
        "additionalFields": [],
        "tableFields": {},
        "colors": {
          "red": "",
          "yellow": "",
          "green": ""
        },
        "debug": false,
        "auth": {
          "mode": "browser",
          "username": "",
          "oauth": {
            "clientId": "",
            "scope": "useraccount"
          }
        },
        "panel": {
          "shortcut": "Ctrl+Alt+S",
          "reserveSpace": true,
          "handle": true,
          "openOnHover": false
        },
        "statusText": {
          "tray": true,
          "menu": true,
          "tab": true
        }
      },
      "describe": "ServiceNow side panel docked in the Teams window: one tile per filter with a live count and ticket list. Read-only (GET requests only). You sign in through a normal window, so SSO and MFA work; no password or token is stored.",
      "type": "object",
      "fields": {
        "enabled": {
          "type": "boolean",
          "describe": "Enable the ServiceNow panel. Off by default."
        },
        "instance": {
          "type": "string",
          "describe": "Your instance, e.g. https://example.service-now.com (https only)."
        },
        "importFile": {
          "type": "string",
          "describe": "Path to a ServiceNow ticket monitor config file (servicenow-ticket-monitor-config.json). If servicenow.filters is empty, its queues are copied into servicenow.filters once at startup; after that the file is only used by the settings window's Import button, which merges by name."
        },
        "importMigrated": {
          "type": "boolean",
          "describe": "Set by the app once the queues of importFile were copied into filters (a one-time move). After that the file is only read by the settings window's Import button."
        },
        "filters": {
          "type": "array",
          "describe": "Queues, shown in this order: [{ name, table, query, enabled?, fields?, thresholds?, groupBy? }] (enabled: false keeps a queue in the file but not in the panel; badge: false leaves it out of the number on the edge tab, default true; alert: { when: 'new' | 'atLeast' | 'any', at?, color? } turns the edge tab that colour on a new ticket, or at N or more, or on any ticket; 'new' stays on until the panel is opened) where query is an encoded query such as active=true^priority=1 and table is e.g. incident. groupBy is up to two field names (e.g. business_service, category; any table, dot-walked names allowed): the tile then lists a counted group per distinct value (from the read-only Stats API, so counts cover every ticket, not just maxTickets) and a group opens to its tickets on click; each group and the tile also has Open all, which opens the ServiceNow list view of it."
        },
        "fields": {
          "type": "array",
          "describe": "Fields requested for every filter, unless a filter sets its own."
        },
        "pollSec": {
          "type": "number",
          "describe": "Seconds between polls (minimum 30). Polling pauses while the system is idle."
        },
        "maxTickets": {
          "type": "number",
          "describe": "Most tickets listed per filter (1-100). The count is the real total."
        },
        "thresholds.warn": {
          "type": "number",
          "describe": "Count at which a tile turns amber."
        },
        "thresholds.critical": {
          "type": "number",
          "describe": "Count at which a tile turns red."
        },
        "additionalFields": {
          "type": "array",
          "describe": "Extra fields requested for every filter, on top of fields. The Ticket Monitor's additionalFields."
        },
        "tableFields": {
          "type": "object",
          "describe": "Extra fields per table, e.g. { \"incident\": [\"caller_id\"] }, added to filters of that table that set no fields of their own. The Ticket Monitor's tableSpecificFields."
        },
        "colors.red": {
          "type": "string",
          "describe": "Tile colour at or above thresholds.critical, as #rrggbb. Empty uses the theme colour."
        },
        "colors.yellow": {
          "type": "string",
          "describe": "Tile colour at or above thresholds.warn, as #rrggbb. Empty uses the theme colour."
        },
        "colors.green": {
          "type": "string",
          "describe": "Tile colour below thresholds.warn, as #rrggbb. Empty uses the theme colour."
        },
        "debug": {
          "type": "boolean",
          "describe": "Log each poll (filter id, count and timing, never names, queries or tickets)."
        },
        "auth.mode": {
          "type": "string",
          "choices": [
            "browser",
            "basic",
            "oauth"
          ],
          "describe": "How the panel signs in. browser (default): a normal sign-in window whose session cookies are used, so SSO and MFA work. basic: a username and password sent as a Basic header; only for accounts without SSO or MFA. oauth: OAuth 2.0 authorization code with PKCE against an Application Registry entry you create; works with SSO and MFA. Passwords, client secrets and tokens are never written to config.json; they are stored encrypted with the system keyring."
        },
        "auth.username": {
          "type": "string",
          "describe": "Username for basic mode. The password is entered in the settings window and stored encrypted, never here."
        },
        "auth.oauth.clientId": {
          "type": "string",
          "describe": "Client ID of the Application Registry entry (oauth mode). The client secret, if the entry has one, is entered in the settings window and stored encrypted."
        },
        "auth.oauth.scope": {
          "type": "string",
          "describe": "OAuth scope requested (oauth mode). Default useraccount."
        },
        "panel.shortcut": {
          "type": "string",
          "describe": "Global shortcut that shows or hides the panel. Default Ctrl+Alt+S; empty turns it off. It is skipped (and logged) when another Teams II shortcut or another application already uses it."
        },
        "panel.handle": {
          "type": "boolean",
          "describe": "Show a slim tab on the right edge of the Teams window while the panel is closed. It shows the total count in the worst tile colour and opens the panel on click. Default on."
        },
        "panel.openOnHover": {
          "type": "boolean",
          "describe": "Also open the panel when the pointer rests on the edge handle. Default off."
        },
        "panel.reserveSpace": {
          "type": "boolean",
          "describe": "When pinned, shrink the Teams page by the panel's width instead of covering it. Turn off if Teams' layout misbehaves."
        },
        "statusText.tray": {
          "type": "boolean",
          "describe": "Show this plugin's status text (state glyph and text) in the tray tooltip. Default on."
        },
        "statusText.menu": {
          "type": "boolean",
          "describe": "Show this plugin's status text (state glyph and text) in a row under Plugins > this plugin. Default on."
        },
        "statusText.tab": {
          "type": "boolean",
          "describe": "Show this plugin's status text (state glyph and text) in the panel's edge tab (only when it shows the plugin's text). Default on."
        }
      },
      "applyMode": "restart"
    }
  },
  "settings": {
    "sections": [
      {
        "id": "servicenow",
        "title": "Plugin: ServiceNow",
        "toggle": "servicenow.enabled",
        "groups": [
          {
            "title": "Connection",
            "fields": [
              "servicenow.instance",
              "servicenow.importFile",
              "servicenow.pollSec",
              "servicenow.maxTickets"
            ]
          },
          {
            "title": "Sign-in",
            "fields": [
              "servicenow.auth.mode",
              "servicenow.auth.username",
              "servicenow.auth.oauth.clientId",
              "servicenow.auth.oauth.scope"
            ],
            "extra": "auth"
          },
          {
            "title": "Fields requested",
            "fields": [
              "servicenow.additionalFields",
              "servicenow.tableFields"
            ]
          },
          {
            "title": "Tile colours",
            "fields": [
              "servicenow.thresholds.warn",
              "servicenow.thresholds.critical",
              "servicenow.colors.green",
              "servicenow.colors.yellow",
              "servicenow.colors.red"
            ]
          },
          {
            "title": "Panel",
            "fields": [
              "servicenow.panel.shortcut",
              "servicenow.panel.handle",
              "servicenow.panel.openOnHover",
              "servicenow.panel.reserveSpace",
              "servicenow.debug"
            ]
          },
          {
            "title": "Filters",
            "fields": [
              "servicenow.filters"
            ]
          },
          {
            "title": "Status text",
            "fields": [
              "servicenow.statusText.tray",
              "servicenow.statusText.menu",
              "servicenow.statusText.tab"
            ]
          }
        ]
      }
    ],
    "limits": {
      "servicenow.instance": {
        "widget": "instance",
        "allowEmpty": true,
        "note": "An https:// address, or a bare name ending in .service-now.com. Saved as https://host."
      },
      "servicenow.additionalFields": {
        "widget": "tags",
        "label": "Extra fields (all tables)"
      },
      "servicenow.tableFields": {
        "widget": "tablefields",
        "label": "Extra fields per table"
      },
      "servicenow.colors.red": {
        "widget": "color",
        "allowEmpty": true,
        "label": "Red colour"
      },
      "servicenow.colors.yellow": {
        "widget": "color",
        "allowEmpty": true,
        "label": "Yellow colour"
      },
      "servicenow.colors.green": {
        "widget": "color",
        "allowEmpty": true,
        "label": "Green colour"
      },
      "servicenow.debug": {
        "label": "Debug logging"
      },
      "servicenow.importFile": {
        "widget": "path"
      },
      "servicenow.pollSec": {
        "min": 30,
        "max": 86400,
        "integer": true,
        "label": "Refresh interval (seconds)"
      },
      "servicenow.maxTickets": {
        "min": 1,
        "max": 100,
        "integer": true
      },
      "servicenow.thresholds.warn": {
        "min": 0,
        "max": 100000,
        "integer": true,
        "label": "Yellow at (tickets)"
      },
      "servicenow.thresholds.critical": {
        "min": 0,
        "max": 100000,
        "integer": true,
        "label": "Red at (tickets)"
      },
      "servicenow.filters": {
        "widget": "filters"
      },
      "servicenow.panel.shortcut": {
        "widget": "shortcut",
        "allowEmpty": true,
        "note": "Default Ctrl+Alt+S, restart to apply. Empty turns it off. Left alone when another Teams II shortcut or another application uses it."
      },
      "servicenow.auth.mode": {
        "widget": "select",
        "label": "Sign-in method",
        "choiceLabels": [
          "Browser sign-in (SSO, MFA)",
          "Basic (username and password)",
          "OAuth 2.0 (SSO, MFA)"
        ]
      },
      "servicenow.auth.username": {
        "widget": "text",
        "allowEmpty": true,
        "noColon": true,
        "label": "Username (basic)"
      },
      "servicenow.auth.oauth.clientId": {
        "widget": "text",
        "allowEmpty": true,
        "label": "Client ID (OAuth)"
      },
      "servicenow.auth.oauth.scope": {
        "widget": "text",
        "allowEmpty": true,
        "label": "Scope (OAuth)"
      },
      "servicenow.panel.handle": {
        "label": "Edge handle"
      },
      "servicenow.panel.openOnHover": {
        "label": "Open the panel on hover"
      }
    },
    "livePaths": [
      "servicenow.enabled",
      "servicenow.panel.handle",
      "servicenow.panel.openOnHover"
    ]
  }
};
