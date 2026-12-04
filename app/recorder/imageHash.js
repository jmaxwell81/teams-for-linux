"use strict";

/**
 * 64-bit average hash of an 8x8 BGRA bitmap (Electron's NativeImage.toBitmap
 * layout), as a BigInt. Used to skip a screenshot that is visually identical to
 * the previous one.
 */
function averageHash(bitmap, width = 8, height = 8) {
  const n = width * height;
  const lum = new Array(n);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const o = i * 4; // B, G, R, A
    lum[i] = 0.114 * bitmap[o] + 0.587 * bitmap[o + 1] + 0.299 * bitmap[o + 2];
    sum += lum[i];
  }
  const mean = sum / n;
  let hash = 0n;
  for (let i = 0; i < n; i++) hash = (hash << 1n) | (lum[i] > mean ? 1n : 0n);
  return hash;
}

function hammingDistance(a, b) {
  let x = a ^ b;
  let count = 0;
  while (x) {
    count += Number(x & 1n);
    x >>= 1n;
  }
  return count;
}

module.exports = { averageHash, hammingDistance };
