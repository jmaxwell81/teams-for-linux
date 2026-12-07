"use strict";

// Main-side half of the platform settings widget (plugin.json settingsHost): the presets and which one the saved
// values amount to. The Chrome version is read here so the preset strings track the bundled Chromium.
const { platformPresets, detectPreset, UA_KEY, EMULATE_KEY } = require("../presets");

function load({ values, index }) {
  const version = process.versions.chrome;
  return {
    presets: platformPresets(version),
    preset: detectPreset({ ua: values[UA_KEY], emulate: values[EMULATE_KEY], defaultUa: index.get(UA_KEY)?.default }, version),
  };
}

module.exports = { load, handlers: {} };
