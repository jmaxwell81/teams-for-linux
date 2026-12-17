'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { excludedPixels, maskImage } = require('../../app/plugins/recorder/snap/geometry');

const bounds = { x: 0, y: 0, width: 1000, height: 500 };

test('excludedPixels: the panel on the right edge, scaled to the grab', () => {
	assert.deepStrictEqual(excludedPixels({ x: 700, y: 0, width: 300, height: 500 }, bounds, { width: 2000, height: 1000 }), { x: 1400, y: 0, width: 600, height: 1000 });
});

test('excludedPixels: clipped to the display, null when it is elsewhere', () => {
	assert.deepStrictEqual(excludedPixels({ x: 900, y: 0, width: 400, height: 100 }, bounds, { width: 1000, height: 500 }), { x: 900, y: 0, width: 100, height: 100 });
	assert.strictEqual(excludedPixels({ x: 1000, y: 0, width: 300, height: 500 }, bounds, { width: 1000, height: 500 }), null);
	assert.strictEqual(excludedPixels(null, bounds, { width: 10, height: 10 }), null);
});

test('maskImage paints only the rect', () => {
	const w = 4, h = 2;
	const src = Buffer.alloc(w * h * 4, 0xff);
	let made;
	const image = { getSize: () => ({ width: w, height: h }), toBitmap: () => src };
	const native = { createFromBitmap: (buf) => (made = buf) };
	maskImage(image, { x: 2, y: 0, width: 2, height: 1 }, native);
	assert.strictEqual(made[0], 0xff);
	assert.strictEqual(made[2 * 4], 0x2a);
	assert.strictEqual(made[(w + 2) * 4], 0xff);
	assert.strictEqual(src[2 * 4], 0xff, 'the grab itself is not changed');
});
