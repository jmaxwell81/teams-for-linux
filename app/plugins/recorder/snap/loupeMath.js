"use strict";

// The picker's pixel math, kept free of the DOM so a test can run it. Loaded by picker.html as a plain script (it sets
// window.loupeMath) and by geometry.js / tests through require.
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.loupeMath = factory();
})(typeof self !== "undefined" ? self : this, function () {
  const ZOOMS = [2, 3, 4, 6, 8, 12, 16];
  const DEFAULT_ZOOM = 4;
  const clamp = (n, lo, hi) => Math.min(Math.max(n, lo), hi);

  /** The picture's frame in the window: the largest rectangle of the image's aspect that fits, centred. */
  function fitFrame(win, imageSize) {
    const ratio = Math.min(win.width / imageSize.width, win.height / imageSize.height);
    const width = imageSize.width * ratio;
    const height = imageSize.height * ratio;
    return { left: (win.width - width) / 2, top: (win.height - height) / 2, width, height };
  }

  /** The image pixel under a window point (clamped onto the picture). */
  function pixelAt(point, frame, imageSize) {
    return {
      x: clamp(Math.floor(((point.x - frame.left) / frame.width) * imageSize.width), 0, imageSize.width - 1),
      y: clamp(Math.floor(((point.y - frame.top) / frame.height) * imageSize.height), 0, imageSize.height - 1),
    };
  }

  /** The window point at the centre of an image pixel. */
  function pixelCentre(pixel, frame, imageSize) {
    return { x: frame.left + ((pixel.x + 0.5) * frame.width) / imageSize.width, y: frame.top + ((pixel.y + 0.5) * frame.height) / imageSize.height };
  }

  /** Two corner pixels (both inclusive) -> the pixel rect they span. */
  function rectFromCorners(a, b) {
    const x = Math.min(a.x, b.x);
    const y = Math.min(a.y, b.y);
    return { x, y, width: Math.max(a.x, b.x) - x + 1, height: Math.max(a.y, b.y) - y + 1 };
  }

  /**
   * A pixel rect -> the selection the main process receives: window-frame DIP (viewport = the frame's size), which
   * selectionToPixels maps back to exactly this pixel rect.
   */
  function pixelRectToSelection(rect, frame, imageSize) {
    const kx = frame.width / imageSize.width;
    const ky = frame.height / imageSize.height;
    return { x: rect.x * kx, y: rect.y * ky, width: rect.width * kx, height: rect.height * ky, viewport: { width: frame.width, height: frame.height } };
  }

  /**
   * What to draw in the loupe: an odd number of image pixels centred on `pixel`, `zoom` canvas pixels each, clipped to the
   * image (the clipped part stays background). The cell of `pixel` is the centre one.
   */
  function loupeView(pixel, size, zoom, imageSize) {
    let n = Math.max(1, Math.floor(size / zoom));
    if (n % 2 === 0) n -= 1;
    const half = (n - 1) / 2;
    const x0 = pixel.x - half;
    const y0 = pixel.y - half;
    const sx = Math.max(0, x0);
    const sy = Math.max(0, y0);
    const ex = Math.min(imageSize.width, x0 + n);
    const ey = Math.min(imageSize.height, y0 + n);
    return { cells: n, canvas: n * zoom, centre: { x: half * zoom, y: half * zoom, size: zoom }, src: { x: sx, y: sy, width: Math.max(0, ex - sx), height: Math.max(0, ey - sy) }, dst: { x: (sx - x0) * zoom, y: (sy - y0) * zoom, width: Math.max(0, ex - sx) * zoom, height: Math.max(0, ey - sy) * zoom } };
  }

  /** Where the loupe box goes: beside the point, flipped to the other side near an edge, never on top of the point. */
  function loupePlacement(point, box, win, gap = 24) {
    const right = point.x + gap + box.width <= win.width;
    const below = point.y + gap + box.height <= win.height;
    const x = right ? point.x + gap : point.x - gap - box.width;
    const y = below ? point.y + gap : point.y - gap - box.height;
    return { x: clamp(x, 0, Math.max(0, win.width - box.width)), y: clamp(y, 0, Math.max(0, win.height - box.height)) };
  }

  const stepZoom = (zoom, dir) => {
    const i = ZOOMS.findIndex((z) => z >= zoom);
    return ZOOMS[clamp((i < 0 ? ZOOMS.length - 1 : i) + (dir > 0 ? 1 : -1), 0, ZOOMS.length - 1)];
  };

  /** Move a pixel by (dx, dy) image pixels, kept on the image. */
  const nudgePixel = (p, dx, dy, imageSize) => ({ x: clamp(p.x + dx, 0, imageSize.width - 1), y: clamp(p.y + dy, 0, imageSize.height - 1) });

  /** Slide a pixel rect by (dx, dy), kept on the image. */
  const shiftRect = (r, dx, dy, imageSize) => ({ ...r, x: clamp(r.x + dx, 0, imageSize.width - r.width), y: clamp(r.y + dy, 0, imageSize.height - r.height) });

  /** A rect of `width` x `height` image pixels centred on a pixel, slid back inside the image (shrunk when larger). */
  function centredRect(pixel, width, height, imageSize) {
    const w = Math.min(width, imageSize.width);
    const h = Math.min(height, imageSize.height);
    return { x: clamp(pixel.x - Math.floor(w / 2), 0, imageSize.width - w), y: clamp(pixel.y - Math.floor(h / 2), 0, imageSize.height - h), width: w, height: h };
  }

  return { ZOOMS, DEFAULT_ZOOM, fitFrame, pixelAt, pixelCentre, rectFromCorners, pixelRectToSelection, loupeView, loupePlacement, stepZoom, nudgePixel, shiftRect, centredRect };
});
