'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { KeepAliveController, inSchedule, formatRemaining, describeStatus, describeSavedStatus } = require('../../app/plugins/keepalive/controller');

// A fixed local time: Wednesday 2026-12-02 10:00.
const at = (day, hour, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();

function make(opts = {}) {
	let t = at(2, 10);
	const changes = [];
	const c = new KeepAliveController({ now: () => t, onChange: () => changes.push(c.status().on), ...opts });
	return { c, changes, advance: (ms) => { t += ms; }, set: (ms) => { t = ms; } };
}

describe('inSchedule', () => {
	const s = { days: [1, 2, 3, 4, 5], startHour: 8, endHour: 17 };
	it('is true on a weekday inside the hours and false outside them', () => {
		assert.ok(inSchedule(new Date(at(2, 10)), s));
		assert.ok(inSchedule(new Date(at(2, 8, 0)), s));
		assert.ok(!inSchedule(new Date(at(2, 17, 0)), s), 'endHour is exclusive');
		assert.ok(!inSchedule(new Date(at(2, 7, 59)), s));
		assert.ok(!inSchedule(new Date(at(5, 10)), s), 'Saturday');
		assert.ok(!inSchedule(new Date(at(6, 10)), s), 'Sunday is day 7');
		assert.ok(inSchedule(new Date(at(6, 10)), { ...s, days: [7] }));
	});
	it('defaults to the widget schedule', () => assert.ok(inSchedule(new Date(at(2, 12)))));
});

describe('KeepAliveController', () => {
	it('starts off; on, off and toggle behave like stay-awake', () => {
		const { c, changes } = make();
		assert.strictEqual(c.status().on, false);
		c.on();
		assert.strictEqual(c.shouldNudge(), true);
		c.toggle();
		assert.strictEqual(c.status().on, false);
		assert.strictEqual(c.shouldNudge(), false);
		c.toggle();
		assert.strictEqual(c.status().on, true);
		assert.deepStrictEqual(changes, [true, false, true]);
	});

	it('is idempotent: setting the state it already has changes nothing', () => {
		const { c, changes } = make();
		c.on(); c.on(); c.off(); c.off();
		assert.deepStrictEqual(changes, [true, false]);
	});

	it('a timed hold reports the time left and releases itself', () => {
		const { c, advance, changes } = make();
		c.holdFor(45 * 60000);
		assert.strictEqual(c.status().remainingMs, 45 * 60000);
		advance(30 * 60000);
		assert.strictEqual(describeStatus(c.status()), 'on (15m left)');
		assert.strictEqual(c.shouldNudge(), true);
		advance(15 * 60000);
		assert.strictEqual(c.shouldNudge(), false);
		assert.deepStrictEqual(c.status(), { on: false, remainingMs: null, scheduled: false, inSchedule: null });
		assert.deepStrictEqual(changes, [true, false]);
	});

	it('"on" after a timed hold makes it open-ended; off cancels the timer', () => {
		const { c, advance } = make();
		c.holdFor(60000);
		c.on();
		advance(10 * 60000);
		assert.strictEqual(c.status().on, true);
		assert.strictEqual(c.status().remainingMs, null);
		c.holdFor(60000);
		c.off();
		advance(10 * 60000);
		assert.strictEqual(c.status().on, false);
	});

	it('rejects a non-positive duration', () => assert.throws(() => make().c.holdFor(0), RangeError));

	it('startOnLaunch without a schedule nudges at any hour', () => {
		const { c, set } = make({ startOnLaunch: true });
		set(at(5, 23));
		assert.strictEqual(c.shouldNudge(), true);
	});

	it('startOnLaunch with a schedule only nudges in working hours, and says which', () => {
		const { c, set } = make({ startOnLaunch: true, schedule: { enabled: true, days: [1, 2, 3, 4, 5], startHour: 8, endHour: 17 } });
		assert.strictEqual(c.shouldNudge(), true);
		assert.strictEqual(describeStatus(c.status()), 'on (in working hours)');
		set(at(2, 20));
		assert.strictEqual(c.shouldNudge(), false);
		assert.strictEqual(c.status().on, true, 'still on, just waiting');
		assert.strictEqual(describeStatus(c.status()), 'on (waiting for working hours)');
	});

	it('turning it on by hand overrides the schedule', () => {
		const { c, set } = make({ startOnLaunch: true, schedule: { enabled: true } });
		set(at(5, 23));
		assert.strictEqual(c.shouldNudge(), false);
		c.on();
		assert.strictEqual(c.shouldNudge(), true);
	});
});

describe('status text', () => {
	it('formats the remaining time', () => {
		assert.strictEqual(formatRemaining(45 * 60000), '45m');
		assert.strictEqual(formatRemaining(90 * 60000), '1h30m');
		assert.strictEqual(formatRemaining(2 * 3600000), '2h');
		assert.strictEqual(formatRemaining(90000), '1m30s');
		assert.strictEqual(formatRemaining(30000), '30s');
		assert.strictEqual(formatRemaining(-5), '0s');
	});

	it('a saved status keeps counting down for a second process', () => {
		const saved = { on: true, remainingMs: 600000, scheduled: false, inSchedule: null, at: 1000 };
		assert.strictEqual(describeSavedStatus(saved, 1000 + 120000), 'on (8m left)');
		assert.strictEqual(describeSavedStatus(saved, 1000 + 700000), 'off');
		assert.strictEqual(describeSavedStatus({ on: false, remainingMs: null, at: 0 }, 5), 'off');
		assert.strictEqual(describeSavedStatus({ on: true, remainingMs: null, scheduled: false, at: 0 }, 5), 'on');
	});
});

// The main-process part: nudges go into the page as input events, never as cursor or focus changes.
const electronPath = require.resolve('electron');
const kaPath = require.resolve('../../app/plugins/keepalive');

describe('KeepAlive nudge', () => {
	let dir;
	let KeepAlive;
	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keepalive-'));
		require.cache[electronPath] = { id: electronPath, filename: electronPath, loaded: true, exports: {} };
		delete require.cache[kaPath];
		KeepAlive = require(kaPath);
	});
	afterEach(() => {
		delete require.cache[kaPath];
		delete require.cache[electronPath];
		fs.rmSync(dir, { recursive: true, force: true });
	});

	const fakePage = () => {
		const calls = [];
		return {
			calls,
			isDestroyed: () => false,
			getOwnerBrowserWindow: () => ({ getContentBounds: () => ({ width: 1000, height: 700 }) }),
			sendInputEvent: (e) => calls.push(['input', e]),
			focus: () => calls.push(['focus']),
		};
	};

	it('sends two mouseMove events a few pixels apart in a corner, and nothing else', () => {
		const page = fakePage();
		const ka = new KeepAlive({ config: { enabled: true }, getTarget: () => page, statusFile: path.join(dir, 's.json') });
		assert.strictEqual(ka.nudge(), true);
		assert.deepStrictEqual(page.calls, [
			['input', { type: 'mouseMove', x: 996, y: 696 }],
			['input', { type: 'mouseMove', x: 993, y: 693 }],
		]);
	});

	it('does nothing when there is no page', () => {
		const ka = new KeepAlive({ config: { enabled: true }, getTarget: () => null, statusFile: path.join(dir, 's.json') });
		assert.strictEqual(ka.nudge(), false);
	});

	it('handle() returns the status line, mirrors it to the status file, and is inert when disabled', () => {
		const file = path.join(dir, 's.json');
		const ka = new KeepAlive({ config: { enabled: true }, getTarget: () => null, statusFile: file });
		assert.strictEqual(ka.handle({ action: 'status' }), 'off');
		assert.match(ka.handle({ action: 'for', ms: 45 * 60000 }), /^on \((45|44)m left\)$/);
		const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
		assert.deepStrictEqual([saved.on, saved.remainingMs], [true, 45 * 60000]);
		assert.strictEqual(ka.handle({ action: 'off' }), 'off');
		const off = new KeepAlive({ config: { enabled: false }, getTarget: () => null, statusFile: file });
		assert.strictEqual(off.handle({ action: 'on' }), 'disabled');
	});

	it('never uses powerSaveBlocker', () => {
		const src = fs.readFileSync(path.join(__dirname, '..', '..', 'app', 'plugins', 'keepalive', 'index.js'), 'utf8');
		assert.doesNotMatch(src, /powerSaveBlocker\s*[.,}]/);
	});
});
