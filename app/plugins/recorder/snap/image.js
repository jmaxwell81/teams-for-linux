"use strict";

const MAX_IMAGE_BYTES = 25 * 1024 * 1024;

/** The image type from the first bytes (never from a file name): png, jpeg or webp, else null. */
function sniffImage(buf) {
  if (!buf || typeof buf.length !== "number" || buf.length < 12) return null;
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf.buffer, buf.byteOffset, buf.length);
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { type: "png", ext: "png" };
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { type: "jpeg", ext: "jpg" };
  if (b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") return { type: "webp", ext: "webp" };
  return null;
}

/** { ok: true, ext, type } for an image we accept, else { ok: false, error }. */
function checkImage(buf) {
  if (!buf || !buf.length) return { ok: false, error: "The image is empty." };
  if (buf.length > MAX_IMAGE_BYTES) return { ok: false, error: `The image is larger than ${MAX_IMAGE_BYTES / 1024 / 1024} MB.` };
  const info = sniffImage(buf);
  if (!info) return { ok: false, error: "Only PNG, JPEG and WebP images can be added." };
  return { ok: true, ...info };
}

module.exports = { sniffImage, checkImage, MAX_IMAGE_BYTES };
