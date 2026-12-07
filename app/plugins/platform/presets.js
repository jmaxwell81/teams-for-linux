// Platform / user agent presets for the settings window. A preset sets
// platform.chromeUserAgent and platform.emulateWindowsChromium together. The
// Chrome version is passed in (process.versions.chrome in the app) so the
// string tracks the bundled Chromium instead of going stale. Pure, unit tested.

const UA_KEY = "platform.chromeUserAgent";
const EMULATE_KEY = "platform.emulateWindowsChromium";

function windowsChrome(version) {
  return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${version} Safari/537.36`;
}

// Edge reports only the major version in Edg/, as the real browser does.
function windowsEdge(version) {
  return `${windowsChrome(version)} Edg/${String(version).split(".")[0]}.0.0.0`;
}

/** Linux (default) clears both keys, so the option defaults apply again. */
function platformPresets(version) {
  return [
    { id: "linux", label: "Linux (default)", ua: null, emulate: null },
    { id: "windows-chrome", label: "Windows (Chrome)", ua: windowsChrome(version), emulate: true },
    { id: "windows-edge", label: "Windows (Edge)", ua: windowsEdge(version), emulate: true },
    { id: "custom", label: "Custom", ua: undefined, emulate: undefined },
  ];
}

/** The config changes a preset stands for; null removes a key. Custom changes nothing. */
function presetToChanges(id, version) {
  const preset = platformPresets(version).find((p) => p.id === id);
  if (!preset || preset.id === "custom") return {};
  return { [UA_KEY]: preset.ua, [EMULATE_KEY]: preset.emulate };
}

/**
 * Which preset the current values amount to. Exact match only: a Windows UA
 * with an older fixed Chrome version is "custom", so picking the preset
 * replaces it.
 */
function detectPreset({ ua, emulate, defaultUa }, version) {
  const on = emulate === true;
  if (!on && (ua === undefined || ua === null || ua === "" || ua === defaultUa)) return "linux";
  if (on && ua === windowsChrome(version)) return "windows-chrome";
  if (on && ua === windowsEdge(version)) return "windows-edge";
  return "custom";
}

module.exports = { UA_KEY, EMULATE_KEY, platformPresets, presetToChanges, detectPreset };
