"use strict";

/**
 * Commands sent to the RUNNING instance on the command line. A second launch
 * hands its argv to the first through Electron's single-instance lock
 * (`second-instance`), which is the channel the app already uses for deep
 * links; this parses that argv.
 *
 *   --archive-chat today|week|all
 *   --keep-alive on|off|toggle|status|<duration>     (45m, 2h, 90s)
 *   --plugin list | enable <id> | disable <id> | install <path-or-url> | remove <id>
 */

const ARCHIVE_RANGES = new Set(["today", "week", "all"]);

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
 * @param {string[]} argv
 * @returns {Array<{type: "archive-chat", range: string} | {type: "keep-alive", action: "on"|"off"|"toggle"|"status"|"for", ms?: number}>}
 */
function parseCliCommands(argv) {
  const commands = [];
  const args = Array.isArray(argv) ? argv : [];

  const range = flagValue(args, "archive-chat");
  if (range !== null && ARCHIVE_RANGES.has(range)) commands.push({ type: "archive-chat", range });

  const keep = flagValue(args, "keep-alive");
  if (keep !== null) {
    if (["on", "off", "toggle", "status"].includes(keep)) commands.push({ type: "keep-alive", action: keep });
    else if (keep === "") commands.push({ type: "keep-alive", action: "toggle" });
    else {
      const ms = parseDuration(keep);
      if (ms !== null) commands.push({ type: "keep-alive", action: "for", ms });
    }
  }

  const plugin = pluginCommand(args);
  if (plugin) commands.push(plugin);
  return commands;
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
