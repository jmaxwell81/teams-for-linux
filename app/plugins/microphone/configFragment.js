"use strict";

// Config this built-in plugin owns: option definitions merged into app/config/options.js and the Teams II settings
// sections, field limits and live-apply paths merged into app/plugins/teams2-settings/schema.js (see app/plugins/builtinConfig.js).
module.exports = {
  "order": 60,
  "extend": {
    "media": {
      "default": {
        "microphone": {
          "noiseSuppression": "auto"
        }
      },
      "fields": {
        "microphone.noiseSuppression": {
          "type": "string",
          "choices": [
            "auto",
            "device",
            "builtin",
            "off"
          ],
          "describe": "How Teams' microphone is noise-filtered: auto (default) uses a system-level filtered input such as OpenKrisp, NoiseTorch or an RNNoise PipeWire filter if one is present and otherwise Chromium's built-in suppression, device forces the filtered input, builtin forces Chromium's suppression, off does nothing. A microphone you picked in Teams is respected in auto mode."
        },
        "microphone.preferredDevicePattern": {
          "type": "string",
          "describe": "Case-insensitive regular expression matched against audio input labels to find the filtered microphone. Unset uses openkrisp|krisp|noisetorch|rnnoise|denois|nois.*(cancel|suppress)."
        }
      }
    }
  },
  "settings": {
    "sections": [
      {
        "id": "microphone",
        "title": "Microphone noise suppression",
        "groups": [
          {
            "title": "Noise suppression",
            "fields": [
              "media.microphone.noiseSuppression",
              "media.microphone.preferredDevicePattern"
            ]
          }
        ]
      }
    ],
    "limits": {
      "media.microphone.preferredDevicePattern": {
        "widget": "regex"
      }
    },
    "livePaths": []
  }
};
