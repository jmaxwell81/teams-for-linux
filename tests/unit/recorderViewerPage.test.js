'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

// The viewer is a plain browser page and unit tests have no DOM, so this
// asserts on the page source: the CSP lock and the click-to-play wiring.
const dir = path.join(__dirname, '..', '..', 'app', 'plugins', 'recorder', 'viewer');
const html = fs.readFileSync(path.join(dir, 'viewer.html'), 'utf8');
// The page script is split by feature (viewer.js, player.js, ...): assert on all of them together.
const js = fs.readdirSync(dir).filter((f) => f.endsWith('.js') && f !== 'viewerPreload.js').map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');

describe('viewer page', () => {
	it('is locked down: no network, no remote scripts, no inline script', () => {
		const csp = html.match(/Content-Security-Policy" content="([^"]+)"/)[1];
		assert.match(csp, /default-src 'none'/);
		assert.match(csp, /script-src 'self'(;|$)/);
		assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval|https?:|connect-src/);
		assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)/i);
		assert.doesNotMatch(html, /src="https?:/i);
	});

	it('never writes recording text with innerHTML', () => {
		assert.doesNotMatch(js, /innerHTML|insertAdjacentHTML|document\.write/);
	});

	it('clicking a transcript line seeks the audio and playback highlights the current line', () => {
		assert.match(js, /audio\.currentTime = T\.audioSeconds\(entry\.timestamp, S\.data\.meta\.audioOffsetMs\)/);
		assert.match(js, /audio\.play\(\)/);
		assert.match(js, /addEventListener\("timeupdate", \(\) => syncTo\(audioMs\(\)\)\)/);
		assert.match(js, /\$\("transcript-list"\)\.addEventListener\("click"/);
	});

	it('the audio element exists and stays hidden until audio.webm is present', () => {
		assert.match(html, /<audio id="audio"[^>]*\bhidden\b/);
		assert.match(js, /if \(S\.data\.audioUrl\)/);
	});
});
