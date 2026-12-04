#!/usr/bin/env node
"use strict";

// Pack a plugin folder into a distributable zip with a checksum.
//   node scripts/plugin-pack.js <folder> [out.zip]
// Validates plugin.json with the app's own validator, zips the files (skipping .git and node_modules),
// and writes <out>.zip.sha256 in sha256sum format.

const fs = require("node:fs");
const path = require("node:path");
const { readManifest } = require("../app/plugins/manifest");
const { writeZip } = require("../app/plugins/zip");
const { sha256 } = require("../app/plugins/installer");

function pack(folder, out) {
  const dir = path.resolve(folder);
  const result = readManifest(dir, { builtin: false });
  if (!result.ok) throw new Error(`invalid plugin:\n  ${result.errors.join("\n  ")}`);
  const files = [];
  const walk = (base) => {
    for (const e of fs.readdirSync(path.join(dir, base), { withFileTypes: true })) {
      if ([".git", "node_modules", "plugin.sha256"].includes(e.name) || e.name.endsWith(".zip")) continue;
      const rel = base ? `${base}/${e.name}` : e.name;
      if (e.isDirectory()) walk(rel);
      else if (e.isFile()) files.push({ name: rel, data: fs.readFileSync(path.join(dir, rel)) });
      else throw new Error(`${rel}: only regular files can be packed`);
    }
  };
  walk("");
  const lines = files.map((f) => `${sha256(f.data)}  ${f.name}`).sort((a, b) => a.slice(66).localeCompare(b.slice(66)));
  files.push({ name: "plugin.sha256", data: `${lines.join("\n")}\n` });
  const zipPath = path.resolve(out ?? `${result.manifest.id}-${result.manifest.version}.zip`);
  const zip = writeZip(files);
  fs.writeFileSync(zipPath, zip);
  fs.writeFileSync(`${zipPath}.sha256`, `${sha256(zip)}  ${path.basename(zipPath)}\n`);
  return { zipPath, files: files.length, id: result.manifest.id, version: result.manifest.version };
}

if (require.main === module) {
  if (!process.argv[2]) {
    console.error("usage: node scripts/plugin-pack.js <folder> [out.zip]");
    process.exit(2);
  }
  try {
    const r = pack(process.argv[2], process.argv[3]);
    console.log(`packed ${r.id}@${r.version}: ${r.files} files -> ${r.zipPath} (+ .sha256)`);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}

module.exports = { pack };
