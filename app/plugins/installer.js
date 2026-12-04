"use strict";

// Staging, checksum verification, install, update and removal of user plugins. Pure Node: the
// network (net.fetch) and git (execFile) are passed in, so tests run against temp folders with stubs.
// Nothing here runs plugin code or any script from a plugin or a repository.

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { readManifest } = require("./manifest");
const { extractZip, ZipError, LIMITS } = require("./zip");

class InstallError extends Error {
  constructor(message) {
    super(message);
    this.name = "InstallError";
  }
}

const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

/** Parse a `sha256sum` file: Map of relative path -> hex digest. */
function parseChecksums(textContent) {
  const sums = new Map();
  for (const line of textContent.split(/\r?\n/)) {
    if (line.trim() === "" || line.startsWith("#")) continue;
    const m = /^([0-9a-fA-F]{64}) [ *](.+)$/.exec(line);
    if (!m) throw new InstallError("the checksum file is malformed");
    sums.set(m[2].replace(/^\.\//, ""), m[1].toLowerCase());
  }
  return sums;
}

/** Verify a plugin folder against its own plugin.sha256 (when present). @returns {"verified"|"absent"} */
function verifyFolderChecksums(dir) {
  const file = path.join(dir, "plugin.sha256");
  if (!fs.existsSync(file)) return "absent";
  const sums = parseChecksums(fs.readFileSync(file, "utf8"));
  const files = listFiles(dir).filter((f) => f !== "plugin.sha256");
  for (const f of files) {
    if (!sums.has(f)) throw new InstallError(`checksum file does not list ${f}`);
    if (sha256(fs.readFileSync(path.join(dir, f))) !== sums.get(f)) throw new InstallError(`checksum mismatch for ${f}`);
  }
  for (const f of sums.keys()) if (!files.includes(f)) throw new InstallError(`checksum file lists a missing file: ${f}`);
  return "verified";
}

function listFiles(dir, base = "") {
  const out = [];
  for (const e of fs.readdirSync(path.join(dir, base), { withFileTypes: true })) {
    const rel = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...listFiles(dir, rel));
    else if (e.isFile()) out.push(rel);
  }
  return out.sort();
}

/** Copy a folder: regular files and directories only, capped, skipping .git. */
function copyFolder(src, dest) {
  let count = 0;
  let bytes = 0;
  const walk = (from, to) => {
    fs.mkdirSync(to, { recursive: true });
    for (const e of fs.readdirSync(from, { withFileTypes: true })) {
      if (e.name === ".git") continue;
      const a = path.join(from, e.name);
      const b = path.join(to, e.name);
      const st = fs.lstatSync(a);
      if (st.isSymbolicLink()) throw new InstallError("the plugin contains a symlink, which is not allowed");
      if (st.isDirectory()) walk(a, b);
      else if (st.isFile()) {
        if (++count > LIMITS.entries) throw new InstallError("the plugin has too many files");
        bytes += st.size;
        if (bytes > LIMITS.totalBytes) throw new InstallError("the plugin is larger than 50 MB");
        fs.copyFileSync(a, b, fs.constants.COPYFILE_EXCL);
      } else throw new InstallError("the plugin contains a special file");
    }
  };
  walk(src, dest);
}

/** The folder inside `dir` that holds plugin.json: the root, or its only subfolder. */
function findRoot(dir) {
  if (fs.existsSync(path.join(dir, "plugin.json"))) return dir;
  const subs = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory());
  if (subs.length === 1 && fs.existsSync(path.join(dir, subs[0].name, "plugin.json"))) return path.join(dir, subs[0].name);
  throw new InstallError("plugin.json was not found at the top of the source");
}

function httpsUrl(value) {
  let u;
  try {
    u = new URL(value);
  } catch {
    return null;
  }
  return u.protocol === "https:" && u.hostname && !u.username && !u.password ? u : null;
}

async function download(fetchImpl, url, maxBytes) {
  const res = await fetchImpl(url, { redirect: "follow", credentials: "omit" });
  if (!res.ok) throw new InstallError(`download failed (HTTP ${res.status})`);
  const length = Number(res.headers.get("content-length"));
  if (Number.isFinite(length) && length > maxBytes) throw new InstallError("the download is larger than 50 MB");
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > maxBytes) throw new InstallError("the download is larger than 50 MB");
  return buf;
}

function zipChecksumFor(zipBuf, sumText, zipName) {
  const sums = parseChecksums(sumText);
  const expected = sums.size === 1 ? [...sums.values()][0] : sums.get(zipName);
  if (!expected) throw new InstallError("the checksum file does not name this archive");
  if (sha256(zipBuf) !== expected) throw new InstallError("checksum mismatch: the archive does not match its .sha256 file");
}

/**
 * Stage a plugin from a folder, a .zip, an https .zip, or a git https URL into a new folder under
 * `stageRoot`, validate it, and return what the install prompt needs. Nothing is installed yet.
 * @param {string} source
 * @param {object} deps
 * @param {string} deps.stageRoot - must be on the same filesystem as the plugins folder
 * @param {(url: string, init?: object) => Promise<Response>} deps.fetchImpl
 * @param {(file: string, args: string[], opts: object, cb: Function) => void} deps.execFile
 * @param {Set<string>} deps.builtinIds
 * @param {(id: string) => object|null} deps.installed - manifest of an already installed user plugin
 */
async function stagePlugin(source, deps) {
  fs.mkdirSync(deps.stageRoot, { recursive: true, mode: 0o700 });
  const work = fs.mkdtempSync(path.join(deps.stageRoot, "stage-"));
  const cleanup = () => fs.rmSync(work, { recursive: true, force: true });
  try {
    const dest = path.join(work, "plugin");
    let checksum = "absent";
    const input = String(source ?? "").trim();
    const asGit = input.startsWith("git ");
    const url = httpsUrl(asGit ? input.slice(4).trim() : input);
    if (url && !asGit && url.pathname.toLowerCase().endsWith(".zip")) {
      const buf = await download(deps.fetchImpl, url.href, LIMITS.totalBytes);
      try {
        zipChecksumFor(buf, (await download(deps.fetchImpl, `${url.href}.sha256`, 4096)).toString("utf8"), path.posix.basename(url.pathname));
        checksum = "verified";
      } catch (error) {
        if (error instanceof InstallError && !/HTTP 4\d\d/.test(error.message)) throw error;
      }
      fs.mkdirSync(dest);
      extractZip(buf, dest);
    } else if (url || asGit) {
      if (!url) throw new InstallError("a git source must be an https:// URL");
      await new Promise((resolve, reject) => {
        deps.execFile("git", ["-c", "core.hooksPath=/dev/null", "-c", "protocol.allow=never", "-c", "protocol.https.allow=always", "clone", "--depth", "1", "--no-tags", "--", url.href, dest],
          { timeout: 120000, env: { PATH: process.env.PATH, HOME: process.env.HOME, GIT_TERMINAL_PROMPT: "0", GIT_ALLOW_PROTOCOL: "https" }, maxBuffer: 1024 * 1024 },
          (error) => (error ? reject(new InstallError("git clone failed")) : resolve()));
      });
      fs.rmSync(path.join(dest, ".git"), { recursive: true, force: true });
    } else {
      const src = path.resolve(input);
      let st;
      try {
        st = fs.lstatSync(src);
      } catch {
        throw new InstallError("that path does not exist");
      }
      if (st.isSymbolicLink()) throw new InstallError("symlinks are not allowed as a source");
      if (st.isDirectory()) copyFolder(src, dest);
      else if (st.isFile() && src.toLowerCase().endsWith(".zip")) {
        if (st.size > LIMITS.totalBytes) throw new InstallError("the archive is larger than 50 MB");
        const buf = fs.readFileSync(src);
        if (fs.existsSync(`${src}.sha256`)) {
          zipChecksumFor(buf, fs.readFileSync(`${src}.sha256`, "utf8"), path.basename(src));
          checksum = "verified";
        }
        fs.mkdirSync(dest);
        extractZip(buf, dest);
      } else throw new InstallError("the source must be a folder, a .zip, or an https URL");
    }
    const root = findRoot(dest);
    if (verifyFolderChecksums(root) === "verified") checksum = "verified";
    const result = readManifest(root, { builtin: false });
    if (!result.ok) throw new InstallError(`invalid plugin: ${result.errors.join("; ")}`);
    const { manifest } = result;
    if (deps.builtinIds.has(manifest.id)) throw new InstallError(`"${manifest.id}" is the id of a built-in plugin`);
    const previous = deps.installed(manifest.id);
    return { ok: true, dir: root, work, manifest, warnings: result.warnings, checksum, update: Boolean(previous), previous, cleanup };
  } catch (error) {
    cleanup();
    if (error instanceof InstallError || error instanceof ZipError) return { ok: false, message: error.message };
    return { ok: false, message: `install failed: ${error.message}` };
  }
}

/** Move a staged plugin to <pluginsDir>/<id>. An existing copy is kept until the new one is in place. */
function commitStaged(staged, pluginsDir) {
  const id = staged.manifest.id;
  const target = path.join(pluginsDir, id);
  fs.mkdirSync(pluginsDir, { recursive: true });
  const old = path.join(staged.work, "previous");
  const had = fs.existsSync(target);
  if (had) fs.renameSync(target, old);
  try {
    fs.renameSync(staged.dir, target);
  } catch (error) {
    if (had) fs.renameSync(old, target);
    throw error;
  }
  staged.cleanup();
  return target;
}

/** Delete an installed user plugin's folder. */
function removeFolder(pluginsDir, id) {
  if (!/^[a-z][a-z0-9-]{1,31}$/.test(id)) throw new InstallError("bad plugin id");
  fs.rmSync(path.join(pluginsDir, id), { recursive: true, force: true });
}

module.exports = { InstallError, stagePlugin, commitStaged, removeFolder, verifyFolderChecksums, parseChecksums, copyFolder, listFiles, sha256 };
