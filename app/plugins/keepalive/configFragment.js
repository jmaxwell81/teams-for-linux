"use strict";

// Config this built-in plugin owns: option definitions merged into app/config/options.js and the Teams II settings
// sections, field limits and live-apply paths merged into app/plugins/teams2-settings/schema.js (see app/plugins/builtinConfig.js).
module.exports = {
  "order": 20,
  "options": {
    "keepAlive": {
      "default": {
        "enabled": true,
        "startOnLaunch": true,
        "nudgeIntervalSec": 60,
        "schedule": {
          "enabled": true,
          "days": [
            1,
            2,
            3,
            4,
            5
          ],
          "startHour": 8,
          "endHour": 17,
          "skipHolidays": true
        },
        "statusText": {
          "tray": true,
          "menu": true,
          "tab": true
        }
      },
      "describe": "Keep-alive: stops Teams from showing you as Away by sending trusted mouse-move events into the Teams page (never the real cursor, never focus). Control it from the tray menu or with teams-for-linux --keep-alive on|off|toggle|status|45m.",
      "type": "object",
      "fields": {
        "enabled": {
          "type": "boolean",
          "describe": "Enable keep-alive and its tray submenu. Off by default."
        },
        "startOnLaunch": {
          "type": "boolean",
          "describe": "Start with keep-alive on. With schedule.enabled it only nudges inside the working hours."
        },
        "nudgeIntervalSec": {
          "type": "number",
          "describe": "Seconds between nudges (minimum 5). Default 60."
        },
        "schedule.enabled": {
          "type": "boolean",
          "describe": "Limit a launch-time keep-alive to the working hours below (the toggle still shows on outside them). Turning it on by hand always nudges."
        },
        "schedule.days": {
          "type": "array",
          "describe": "Working days, 1 = Monday ... 7 = Sunday. Default [1,2,3,4,5]."
        },
        "schedule.startHour": {
          "type": "number",
          "describe": "Hour the working day starts, 0-23 local time. Default 8."
        },
        "schedule.endHour": {
          "type": "number",
          "describe": "Hour the working day ends (exclusive), 0-24 local time. Default 17."
        },
        "schedule.skipHolidays": {
          "type": "boolean",
          "describe": "Do not nudge on US federal holidays (a Saturday holiday is observed on the Friday, a Sunday one on the Monday). Default on."
        },
        "schedule.holidays": {
          "type": "array",
          "describe": "Extra days off as YYYY-MM-DD strings, e.g. [\"2026-12-24\"]. Edit config.json."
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
        "id": "keepAlive",
        "title": "Keep-alive",
        "toggle": "keepAlive.enabled",
        "groups": [
          {
            "title": "Behaviour",
            "fields": [
              "keepAlive.startOnLaunch",
              "keepAlive.nudgeIntervalSec"
            ]
          },
          {
            "title": "Working hours",
            "fields": [
              "keepAlive.schedule.enabled",
              "keepAlive.schedule.days",
              "keepAlive.schedule.startHour",
              "keepAlive.schedule.endHour",
              "keepAlive.schedule.skipHolidays"
            ]
          },
          {
            "title": "Status text",
            "fields": [
              "keepAlive.statusText.tray",
              "keepAlive.statusText.menu",
              "keepAlive.statusText.tab"
            ]
          }
        ]
      }
    ],
    "limits": {
      "keepAlive.nudgeIntervalSec": {
        "min": 5,
        "max": 3600,
        "integer": true
      },
      "keepAlive.schedule.days": {
        "widget": "days",
        "choices": [
          {
            "value": 1,
            "label": "Mon"
          },
          {
            "value": 2,
            "label": "Tue"
          },
          {
            "value": 3,
            "label": "Wed"
          },
          {
            "value": 4,
            "label": "Thu"
          },
          {
            "value": 5,
            "label": "Fri"
          },
          {
            "value": 6,
            "label": "Sat"
          },
          {
            "value": 7,
            "label": "Sun"
          }
        ]
      },
      "keepAlive.schedule.startHour": {
        "min": 0,
        "max": 23,
        "integer": true
      },
      "keepAlive.schedule.endHour": {
        "min": 0,
        "max": 24,
        "integer": true
      }
    },
    "livePaths": [
      "keepAlive.enabled",
      "keepAlive.nudgeIntervalSec"
    ]
  }
};
