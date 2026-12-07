"use strict";

// Config this built-in plugin owns: option definitions merged into app/config/options.js and the Teams II settings
// sections, field limits and live-apply paths merged into app/plugins/teams2-settings/schema.js (see app/plugins/builtinConfig.js).
module.exports = {
  "order": 50,
  "settings": {
    "sections": [
      {
        "id": "platform",
        "title": "Platform / user agent",
        "preset": true,
        "note": "Changes what Teams' web app is told about the client, so features can differ. It does not enable Windows-only native features.",
        "groups": [
          {
            "title": "Custom values",
            "fields": [
              "platform.chromeUserAgent",
              "platform.emulateWindowsChromium"
            ]
          }
        ]
      }
    ],
    "limits": {
      "platform.chromeUserAgent": {
        "widget": "text",
        "allowEmpty": false,
        "label": "User agent"
      },
      "platform.emulateWindowsChromium": {
        "label": "Report a Windows platform to the page"
      }
    },
    "livePaths": []
  }
};
