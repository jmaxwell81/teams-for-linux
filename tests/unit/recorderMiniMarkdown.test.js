'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { inline } = require('../../app/plugins/recorder/miniMarkdown');

test('inline: bold, italic, code and links; HTML stays text', () => {
	const p = inline('A **bold** and *it* `c` [x](https://a.example/p) <b>no</b> [1]');
	assert.deepStrictEqual(p.filter((x) => x.kind).map((x) => x.kind), ['strong', 'em', 'code', 'link']);
	assert.strictEqual(p.find((x) => x.kind === 'link').href, 'https://a.example/p');
	assert.ok(p.some((x) => x.text.includes('<b>no</b> [1]')));
});

test('inline: non-http links are not links', () => {
	assert.ok(inline('[x](javascript:alert(1))').every((x) => !x.kind));
});
