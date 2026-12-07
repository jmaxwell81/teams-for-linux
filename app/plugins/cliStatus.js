"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { flagValue } = require("../cliCommands");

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

/** The text to print for `--<flag> status` in argv, "unknown" when the running instance has no such status, or null when argv holds no status request. */
function answerStatus(argv, dir) {
  let names = [];
  try {
    names = fs.readdirSync(dir).map((f) => /^plugin-cli-([a-z-]+)\.txt$/.exec(f)?.[1]).filter(Boolean);
  } catch {
    // no directory yet
  }
  for (const name of names) {
    if (flagValue(argv, name) === "status") return fs.readFileSync(fileFor(dir, name), "utf8").trimEnd();
  }
  return null;
}

module.exports = { writeStatuses, answerStatus };
