"use strict";

const fs = require("node:fs");
const path = require("node:path");

// `--<flag> status` is answered by the second launch (which exits at once) from a file the running
// instance keeps up to date: <dir>/plugin-cli-<flag>.txt, written from the plugins' ctx.cli.flag status().

const fileFor = (dir, name) => path.join(dir, `plugin-cli-${name}.txt`);

/** Write the status files for `statuses` ({flag: text}) and remove the ones that are no longer reported. */
function writeStatuses(dir, statuses, previous = new Set()) {
  const now = new Set(Object.keys(statuses));
  for (const name of now) {
    try {
      fs.writeFileSync(fileFor(dir, name), `${statuses[name]}\n`);
    } catch (error) {
      console.debug("[Plugins] Could not write a CLI status file:", error.message);
    }
  }
  for (const name of previous) if (!now.has(name)) fs.rmSync(fileFor(dir, name), { force: true });
  return now;
}

/** The text to print for a `--<flag> status` request in argv, or null when argv holds none. */
function answerStatus(argv, dir) {
  const list = Array.isArray(argv) ? argv.map(String) : [];
  const asked = [];
  list.forEach((arg, i) => {
    const m = /^--([a-z][a-z-]{1,30})(?:=(.*))?$/.exec(arg);
    if (m && (m[2] ?? list[i + 1]) === "status") asked.push(m[1]);
  });
  if (asked.length === 0) return null;
  for (const name of asked) {
    try {
      return fs.readFileSync(fileFor(dir, name), "utf8").trimEnd();
    } catch {
      // not reported by the running instance
    }
  }
  return "unknown (the running instance has no such status)";
}

module.exports = { writeStatuses, answerStatus };
