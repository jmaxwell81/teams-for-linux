const fs = require("node:fs");
const path = require("node:path");
const { sanitizeFileName, writeFileAtomic } = require("./session");

const STAMP = /^\d{4}-\d{2}-\d{2}_\d{4}/;

function rewrite(file, edit) {
  try {
    writeFileAtomic(file, edit(fs.readFileSync(file, "utf8")));
  } catch {
    // the file is optional
  }
}

/**
 * Give a finished recording a new name: meta.json title, the title lines in
 * transcript.md and summary.md, and the folder (its date stamp stays).
 * @returns {{ok: true, folder: string, title: string} | {ok: false, error: string}}
 */
function renameRecording(folder, title) {
  const name = String(title ?? "").replaceAll(/\s+/g, " ").trim().slice(0, 200);
  const safe = sanitizeFileName(name);
  if (!safe) return { ok: false, error: "Enter a name." };
  try {
    const metaFile = path.join(folder, "meta.json");
    const meta = JSON.parse(fs.readFileSync(metaFile, "utf8"));
    if (meta.state === "recording") return { ok: false, error: "This recording is still in progress." };
    meta.title = name;
    writeFileAtomic(metaFile, JSON.stringify(meta, null, 2));
    rewrite(path.join(folder, "transcript.md"), (t) => t.replace(/^\| \*\*Meeting\*\* \|.*\|$/m, `| **Meeting** | ${name.replaceAll("|", "\\|")} |`));
    rewrite(path.join(folder, "summary.md"), (t) => (t.startsWith("# ") ? t.replace(/^# .*/, `# ${name}`) : `# ${name}\n\n${t}`));

    const base = path.dirname(folder);
    const stamp = path.basename(folder).match(STAMP)?.[0] ?? "";
    const wanted = [stamp, safe].filter(Boolean).join(" ");
    let target = path.join(base, wanted);
    if (target !== folder) {
      for (let n = 2; fs.existsSync(target); n++) target = path.join(base, `${wanted} (${n})`);
      fs.renameSync(folder, target);
    }
    return { ok: true, folder: target, title: name };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

module.exports = { renameRecording };
