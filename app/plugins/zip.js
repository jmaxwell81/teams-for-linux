"use strict";

// A small, strict zip reader for installing plugins (node:zlib only, no dependency).
// Supports stored and deflated entries, no encryption, no zip64. Every entry name is checked
// before anything is written: absolute paths, "..", backslashes, drive letters, NUL and symlink
// entries are refused (zip-slip), and size, count and expansion ratio are capped.

const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");

const LIMITS = { totalBytes: 50 * 1024 * 1024, entries: 2000, entryBytes: 20 * 1024 * 1024, ratio: 200 };

class ZipError extends Error {
  constructor(message) {
    super(message);
    this.name = "ZipError";
  }
}

/** The safe relative form of an entry name, or throws. Directory entries end in "/". */
function safeName(name) {
  if (name === "" || name.includes("\0") || name.includes("\\") || name.startsWith("/") || /^[A-Za-z]:/.test(name)) throw new ZipError("unsafe path in archive");
  const parts = name.split("/");
  const dir = name.endsWith("/");
  if (dir) parts.pop();
  if (parts.length === 0 || parts.some((p) => p === ".." || p === "." || p === "")) throw new ZipError("unsafe path in archive");
  return { name: parts.join("/"), dir };
}

/** @returns {Array<{name: string, dir: boolean, data: () => Buffer}>} */
function readZip(buf, limits = LIMITS) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw new ZipError("not a zip file");
  if (buf.length > limits.totalBytes) throw new ZipError("archive is too large");
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ZipError("not a zip file");
  const count = buf.readUInt16LE(eocd + 10);
  let offset = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || offset === 0xffffffff) throw new ZipError("zip64 archives are not supported");
  if (count > limits.entries) throw new ZipError("too many files in archive");
  const entries = [];
  let declared = 0;
  const seen = new Set();
  for (let n = 0; n < count; n++) {
    if (offset + 46 > buf.length || buf.readUInt32LE(offset) !== 0x02014b50) throw new ZipError("damaged archive");
    const flags = buf.readUInt16LE(offset + 8);
    const method = buf.readUInt16LE(offset + 10);
    const csize = buf.readUInt32LE(offset + 20);
    const usize = buf.readUInt32LE(offset + 24);
    const nlen = buf.readUInt16LE(offset + 28);
    const xlen = buf.readUInt16LE(offset + 30);
    const clen = buf.readUInt16LE(offset + 32);
    const external = buf.readUInt32LE(offset + 38);
    const local = buf.readUInt32LE(offset + 42);
    const raw = buf.toString("utf8", offset + 46, offset + 46 + nlen);
    offset += 46 + nlen + xlen + clen;
    if (flags & 1) throw new ZipError("encrypted entries are not supported");
    const mode = external >>> 16;
    if ((mode & 0o170000) === 0o120000) throw new ZipError("symlinks are not allowed in archives");
    const { name, dir } = safeName(raw);
    if (seen.has(name.toLowerCase())) throw new ZipError("duplicate path in archive");
    seen.add(name.toLowerCase());
    if (!dir) {
      if (method !== 0 && method !== 8) throw new ZipError("unsupported compression");
      if (usize > limits.entryBytes) throw new ZipError("a file in the archive is too large");
      if (csize > 0 && usize / csize > limits.ratio) throw new ZipError("suspicious compression ratio");
      declared += usize;
      if (declared > limits.totalBytes) throw new ZipError("archive expands to too much data");
    }
    entries.push({
      name, dir,
      data: () => {
        if (local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50) throw new ZipError("damaged archive");
        const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
        const slice = buf.subarray(start, start + csize);
        if (slice.length !== csize) throw new ZipError("damaged archive");
        const out = method === 0 ? slice : zlib.inflateRawSync(slice, { maxOutputLength: Math.min(usize, limits.entryBytes) + 1 });
        if (out.length !== usize) throw new ZipError("damaged archive");
        return out;
      },
    });
  }
  return entries;
}

/** Extract into an existing empty directory. Never writes outside it. */
function extractZip(buf, destDir, limits = LIMITS) {
  const root = fs.realpathSync(destDir);
  const entries = readZip(buf, limits);
  for (const e of entries) {
    const target = path.join(root, ...e.name.split("/"));
    if (target !== root && !target.startsWith(root + path.sep)) throw new ZipError("unsafe path in archive");
    if (e.dir) {
      fs.mkdirSync(target, { recursive: true });
      continue;
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, e.data(), { mode: 0o644, flag: "wx" });
  }
  return entries.filter((e) => !e.dir).map((e) => e.name);
}

/** Build a zip (stored or deflated) from [{name, data}]; used by the pack script and tests. */
function writeZip(files) {
  const parts = [];
  const central = [];
  let offset = 0;
  const crcTable = writeZip.table ??= Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc32 = (b) => {
    let c = 0xffffffff;
    for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  for (const f of files) {
    const name = Buffer.from(f.name);
    const data = Buffer.from(f.data);
    const comp = zlib.deflateRawSync(data);
    const crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(name.length, 26);
    parts.push(lh, name, comp);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE((0o100644 << 16) >>> 0, 38); ch.writeUInt32LE(offset, 42);
    central.push(ch, name);
    offset += 30 + name.length + comp.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, end]);
}

module.exports = { readZip, extractZip, writeZip, safeName, ZipError, LIMITS };
