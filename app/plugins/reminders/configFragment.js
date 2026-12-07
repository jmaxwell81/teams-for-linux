"use strict";

// Config this built-in plugin owns: option definitions merged into app/config/options.js and the Teams II settings
// sections, field limits and live-apply paths merged into app/plugins/teams2-settings/schema.js (see app/plugins/builtinConfig.js).
module.exports = {
  "order": 30,
  "options": {
    "reminders": {
      "default": {
        "enabled": true,
        "events": [
          "meetingStarted",
          "meetingReminder"
        ],
        "repeatEverySec": 60,
        "maxRepeats": 5,
        "urgency": "critical",
        "sound": true,
        "stopWhen": [
          "focus",
          "join",
          "end",
          "click"
        ],
        "patterns": {
          "meetingReminder": [
            "starts in",
            "starting in",
            "is starting",
            "meeting reminder"
          ],
          "mention": [
            "mentioned you"
          ]
        },
        "statusText": {
          "tray": true,
          "menu": true,
          "tab": true
        }
      },
      "describe": "Repeat reminders for Teams toasts that are easy to miss (meeting started, meeting reminder, incoming call, mention). Each repeat replaces the previous one. Silence them for the current meeting from the tray menu.",
      "type": "object",
      "fields": {
        "enabled": {
          "type": "boolean",
          "describe": "Enable repeat reminders. Only the listed events produce any."
        },
        "events": {
          "type": "array",
          "describe": "Which events repeat: meetingStarted, meetingReminder, incomingCall, mention. Default meetingStarted and meetingReminder."
        },
        "repeatEverySec": {
          "type": "number",
          "describe": "Seconds between repeats. Default 60."
        },
        "maxRepeats": {
          "type": "number",
          "describe": "Most repeats per event. Default 5; 0 turns repeating off."
        },
        "urgency": {
          "type": "string",
          "choices": [
            "low",
            "normal",
            "critical"
          ],
          "describe": "Notification urgency. critical (default) can get through Do Not Disturb where the desktop allows it."
        },
        "sound": {
          "type": "boolean",
          "describe": "Play the system notification sound on each repeat. Default true."
        },
        "stopWhen": {
          "type": "array",
          "describe": "What ends the repeats: focus (the Teams window gets focus), join (you join a call), end (a call ends), click (the reminder is clicked or dismissed). Default all four."
        },
        "patterns.meetingReminder": {
          "type": "array",
          "describe": "Case-insensitive regular expressions that mark a Teams notification as a meeting reminder (English by default; add your language)."
        },
        "patterns.mention": {
          "type": "array",
          "describe": "Case-insensitive regular expressions that mark a Teams notification as a mention."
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
        "id": "reminders",
        "title": "Reminders",
        "toggle": "reminders.enabled",
        "groups": [
          {
            "title": "What and how often",
            "fields": [
              "reminders.events",
              "reminders.repeatEverySec",
              "reminders.maxRepeats"
            ]
          },
          {
            "title": "How they look",
            "fields": [
              "reminders.urgency",
              "reminders.sound"
            ]
          },
          {
            "title": "Status text",
            "fields": [
              "reminders.statusText.tray",
              "reminders.statusText.menu",
              "reminders.statusText.tab"
            ]
          }
        ]
      }
    ],
    "limits": {
      "reminders.events": {
        "widget": "multi",
        "choices": [
          "meetingStarted",
          "meetingReminder",
          "incomingCall",
          "mention"
        ]
      },
      "reminders.repeatEverySec": {
        "min": 1,
        "max": 3600,
        "integer": true
      },
      "reminders.maxRepeats": {
        "min": 0,
        "max": 100,
        "integer": true
      }
    },
    "livePaths": [
      "reminders.enabled",
      "reminders.urgency",
      "reminders.sound"
    ]
  }
};
