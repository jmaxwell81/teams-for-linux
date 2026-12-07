"use strict";

/**
 * Microphone Filter Browser Tool (media.microphone.noiseSuppression)
 *
 * Picks the best noise-suppressed microphone for Teams' getUserMedia calls.
 *
 * Linux has no official Krisp app, and Krisp is closed source, so nothing of
 * the kind ships here. The practical equivalent is a system-level filtered
 * virtual microphone that appears as an ordinary audio input: OpenKrisp,
 * NoiseTorch, or a PipeWire filter-chain with RNNoise. This tool only picks
 * that device when it exists, and otherwise falls back to Chromium's own
 * noiseSuppression constraint.
 *
 * Modes (config `media.microphone.noiseSuppression`):
 *   "auto"    (default) a filtered device if one is present, else built-in
 *             suppression if Teams did not ask for anything specific
 *   "device"  force the filtered device; built-in suppression if none exists
 *   "builtin" force Chromium's noiseSuppression constraint on
 *   "off"     do nothing
 *
 * On a filtered device echoCancellation and noiseSuppression are turned off so
 * the audio is not filtered twice. A device Teams selected explicitly (an
 * exact, non-default deviceId) is left alone in "auto" mode, and is not
 * re-selected on devicechange when media.preventDeviceSwitching is on.
 *
 * Config precedence: a noiseSuppression value the user set under
 * media.microphone.overrideConstraints wins, because that tool wraps this one.
 *
 * The chosen device and mode are logged and sent to the main process, which
 * shows them in the tray tooltip.
 */

const { setConstraint } = require("../../../browser/tools/_micConstraintHelpers");

const LOG = "[MICROPHONE_FILTER]";
const MODES = new Set(["auto", "device", "builtin", "off"]);
const DEFAULT_PATTERN = /openkrisp|krisp|noisetorch|rnnoise|denois|nois.*(cancel|suppress)/i;

/** A RegExp from the user's pattern string; the default when unset or invalid. */
function compilePattern(source) {
  if (typeof source !== "string" || source.trim() === "") return DEFAULT_PATTERN;
  try {
    return new RegExp(source, "i");
  } catch {
    console.warn(`${LOG} Ignoring invalid media.microphone.preferredDevicePattern`);
    return DEFAULT_PATTERN;
  }
}

/** First audio input whose label matches, or null. Pure. */
function selectFilterDevice(devices, pattern) {
  for (const d of Array.isArray(devices) ? devices : []) {
    if (d?.kind === "audioinput" && typeof d.label === "string" && d.label && pattern.test(d.label)) return d;
  }
  return null;
}

/** True when constraints name a specific device (not "default" / "communications"). */
function hasExplicitDevice(audio) {
  const id = audio?.deviceId;
  const value = id && typeof id === "object" ? (id.exact ?? id.ideal) : id;
  const first = Array.isArray(value) ? value[0] : value;
  return typeof first === "string" && first !== "" && first !== "default" && first !== "communications";
}

/**
 * Decide what to do for one getUserMedia call. Pure.
 * @returns {{ mode: "device"|"builtin"|"off", device: object|null, forceBuiltin: boolean }}
 */
function decide(mode, devices, pattern) {
  if (mode === "off") return { mode: "off", device: null, forceBuiltin: false };
  if (mode === "builtin") return { mode: "builtin", device: null, forceBuiltin: true };
  const device = selectFilterDevice(devices, pattern);
  if (device) return { mode: "device", device, forceBuiltin: false };
  // "device" with nothing found degrades to the built-in filter; "auto" only
  // adds it when Teams did not decide itself.
  return { mode: "builtin", device: null, forceBuiltin: mode === "device" };
}

/** Write the decision into an audio constraints object (mutates, returns it). */
function applyDecision(audio, decision, mode) {
  if (decision.mode === "device") {
    const explicit = hasExplicitDevice(audio);
    if (mode === "device" || !explicit) {
      setConstraint(audio, "deviceId", { exact: decision.device.deviceId });
    } else {
      return audio; // the user picked a device in Teams; "auto" respects that
    }
    setConstraint(audio, "echoCancellation", false);
    setConstraint(audio, "noiseSuppression", false);
  } else if (decision.mode === "builtin") {
    if (decision.forceBuiltin || !("noiseSuppression" in audio)) {
      setConstraint(audio, "noiseSuppression", true);
    }
  }
  return audio;
}

/** One line for the log and the tray tooltip. */
function describeDecision(decision) {
  if (decision.mode === "device") return `Microphone: ${decision.device.label} (filtered device)`;
  if (decision.mode === "builtin") return "Microphone: built-in noise suppression";
  return "";
}

class MicrophoneFilter {
  #mode = "auto";
  #pattern = DEFAULT_PATTERN;
  #ipc = null;
  #lastLine = null;
  #unlocked = false;

  init(config, ipcRenderer) {
    const requested = config?.media?.microphone?.noiseSuppression ?? "auto";
    this.#mode = MODES.has(requested) ? requested : "auto";
    if (this.#mode === "off") {
      console.debug(`${LOG} Disabled`);
      return;
    }
    if (!navigator?.mediaDevices?.getUserMedia) return;
    this.#pattern = compilePattern(config?.media?.microphone?.preferredDevicePattern);
    this.#ipc = ipcRenderer;

    const original = navigator.mediaDevices.getUserMedia;
    const self = this;
    navigator.mediaDevices.getUserMedia = function getUserMedia(constraints) {
      if (!constraints?.audio) return original.call(this, constraints);
      return self.#prepare(original, this, constraints).then(
        (prepared) => original.call(this, prepared),
        () => original.call(this, constraints), // never block the call on our account
      );
    };

    // Re-evaluate when devices come and go, unless the user froze device switching.
    if (!config?.media?.preventDeviceSwitching) {
      navigator.mediaDevices.addEventListener?.("devicechange", () => {
        this.#evaluate(original, navigator.mediaDevices).catch(() => {});
      });
    }
    this.#evaluate(original, navigator.mediaDevices).catch(() => {});
    console.info(`${LOG} Active (mode: ${this.#mode})`);
  }

  // Device labels are empty until the page has used the microphone once; open
  // and close it once so the first call can already see them.
  async #listDevices(original, mediaDevices) {
    let devices = await mediaDevices.enumerateDevices();
    const inputs = devices.filter((d) => d.kind === "audioinput");
    if (!this.#unlocked && inputs.length > 0 && inputs.every((d) => !d.label)) {
      this.#unlocked = true;
      try {
        const probe = await original.call(mediaDevices, { audio: true });
        for (const t of probe.getTracks()) t.stop();
        devices = await mediaDevices.enumerateDevices();
      } catch {
        // permission refused: no labels, so no device match, built-in fallback
      }
    }
    return devices;
  }

  async #evaluate(original, mediaDevices) {
    const decision = decide(this.#mode, await this.#listDevices(original, mediaDevices), this.#pattern);
    this.#report(decision);
    return decision;
  }

  async #prepare(original, mediaDevices, constraints) {
    const decision = await this.#evaluate(original, mediaDevices);
    const audio = constraints.audio === true ? {} : { ...constraints.audio };
    return { ...constraints, audio: applyDecision(audio, decision, this.#mode) };
  }

  #report(decision) {
    const line = describeDecision(decision);
    if (line === this.#lastLine) return;
    this.#lastLine = line;
    console.info(`${LOG} ${line || "no change"} (mode: ${this.#mode})`);
    try {
      this.#ipc?.send("plugin:microphone:status", { mode: decision.mode, device: decision.device?.label ?? "" });
    } catch {
      // tooltip is cosmetic
    }
  }
}

module.exports = new MicrophoneFilter();
module.exports.helpers = { compilePattern, selectFilterDevice, hasExplicitDevice, decide, applyDecision, describeDecision, DEFAULT_PATTERN };
module.exports.phase = "early"; // runs before the app's own tools: overrideMicConstraints wraps getUserMedia after it
