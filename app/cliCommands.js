"use strict";

/**
 * Commands sent to the RUNNING instance on the command line. A second launch
 * hands its argv to the first through Electron's single-instance lock
 * (`second-instance`), which is the channel the app already uses for deep
 * links; this parses that argv.
 *
 *   --plugin list | enable <id> | disable <id> | install <path-or-url> | remove <id>
 */

/** "90s" | "45m" | "2h" -> milliseconds, or null. At least 1 second, at most 24 hours. */
function parseDuration(text) {
  const m = /^(\d+(?:\.\d+)?)([smh])$/i.exec(String(text ?? "").trim());
  if (!m) return null;
  const ms = Number(m[1]) * { s: 1000, m: 60000, h: 3600000 }[m[2].toLowerCase()];
  return ms >= 1000 && ms <= 24 * 3600000 ? Math.round(ms) : null;
}

/** The value after `--name`, either `--name=value` or `--name value`. */
function flagValue(argv, name) {
  for (let i = 0; i < argv.length; i++) {
    const arg = String(argv[i]);
    if (arg === `--${name}`) return argv[i + 1] === undefined ? "" : String(argv[i + 1]);
    if (arg.startsWith(`--${name}=`)) return arg.slice(name.length + 3);
  }
  return null;
}

/**
 * The commands the app itself owns: only `--plugin`. Other flags (`--archive-chat`, `--keep-alive`) belong to
 * built-in plugins, which register them with ctx.cli.flag and read the value with flagValue.
 * @param {string[]} argv
 * @returns {Array<{type: "plugin", action: string, arg?: string}>}
 */
function parseCliCommands(argv) {
  const plugin = pluginCommand(Array.isArray(argv) ? argv : []);
  return plugin ? [plugin] : [];
}

const PLUGIN_ACTIONS = new Set(["list", "enable", "disable", "install", "remove"]);

/** `--plugin <action> [arg]`: the action and its one argument, or null. */
function pluginCommand(args) {
  const i = args.findIndex((a) => String(a) === "--plugin" || String(a).startsWith("--plugin="));
  if (i < 0) return null;
  const inline = String(args[i]).startsWith("--plugin=") ? String(args[i]).slice(9) : null;
  const action = inline ?? String(args[i + 1] ?? "");
  const arg = inline === null ? args[i + 2] : args[i + 1];
  if (!PLUGIN_ACTIONS.has(action)) return null;
  if (action === "list") return { type: "plugin", action };
  if (typeof arg !== "string" || arg === "" || arg.startsWith("--") || arg.length > 2048) return null;
  return { type: "plugin", action, arg };
}

module.exports = { pluginCommand, parseCliCommands, parseDuration, flagValue };
