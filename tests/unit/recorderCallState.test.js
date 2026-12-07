'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert');
const { CallTracker, describeCall } = require('../../app/plugins/recorder/callState');

function setup(graceMs = 20000) {
	let t = 1_000_000;
	const events = [];
	const tracker = new CallTracker({ now: () => t, graceMs, onEvent: (e) => events.push(e) });
	const advance = (ms) => { t += ms; tracker.tick(); };
	return { tracker, events, advance };
}
const live = (extra = {}) => ({ kind: 'main', inCall: true, connected: 1, ...extra });
// Advance in 10s steps with the given windows heartbeating, as real renderers do.
function hold(ctx, ms, beats) {
	for (let left = ms; left > 0; left -= 10000) {
		ctx.advance(Math.min(10000, left));
		for (const [id, state] of beats) ctx.tracker.report(id, state);
	}
}

describe('CallTracker', () => {
	it('starts on the first active signal from any window', () => {
		const { tracker, events } = setup();
		assert.strictEqual(tracker.state, 'idle');
		tracker.report(1, live());
		assert.deepStrictEqual(events, ['started']);
		assert.strictEqual(tracker.state, 'in-call');
	});

	it('window swap during a live connection: the call moves to a pop-out and never ends', () => {
		const { tracker, events, advance } = setup();
		tracker.report(1, live());
		// the call UI moves to a new small window; the main window stops showing it
		tracker.report(2, live({ kind: 'window' }));
		tracker.report(1, { kind: 'main', inCall: false, connected: 0 });
		hold({ tracker, advance }, 120000, [[2, live({ kind: 'window' })]]);
		assert.deepStrictEqual(events, ['started']);
		assert.strictEqual(tracker.state, 'in-call');
		assert.strictEqual(tracker.describe().window, 'meeting window');
	});

	it('notification click: main window loses the call before the pop-out reports; the gap is covered by the grace period', () => {
		const { tracker, events, advance } = setup();
		tracker.report(1, live());
		tracker.report(1, { kind: 'main', inCall: false, connected: 0 }); // looks like an end
		assert.strictEqual(tracker.state, 'ending');
		advance(8000);
		tracker.report(2, live({ kind: 'window' }));
		assert.strictEqual(tracker.state, 'in-call');
		assert.deepStrictEqual(events, ['started', 'resumed']);
		advance(120000);
		assert.ok(!events.includes('ended'));
	});

	it('a genuine hang-up ends the call exactly once, only after the grace period', () => {
		const { tracker, events, advance } = setup();
		tracker.report(1, live());
		tracker.report(1, { kind: 'main', inCall: false, connected: 0, closed: true });
		assert.strictEqual(tracker.state, 'ending');
		advance(19000);
		assert.deepStrictEqual(events, ['started']);
		assert.strictEqual(tracker.describe().endingInSec, 1);
		advance(2000);
		assert.deepStrictEqual(events, ['started', 'ended']);
		advance(600000);
		assert.deepStrictEqual(events, ['started', 'ended'], 'finalised exactly once');
		assert.strictEqual(tracker.state, 'idle');
	});

	it('rejoin inside the grace period continues the same call', () => {
		const { tracker, events, advance } = setup();
		tracker.report(1, live());
		tracker.report(1, { kind: 'main', inCall: false, connected: 0, closed: true });
		advance(10000);
		tracker.report(1, live());
		hold({ tracker, advance }, 60000, [[1, live()]]);
		assert.deepStrictEqual(events, ['started', 'resumed']);
	});

	it('a rejoin after the grace period is a new call', () => {
		const { tracker, events, advance } = setup();
		tracker.report(1, live());
		tracker.report(1, { kind: 'main', inCall: false, connected: 0, closed: true });
		advance(25000);
		tracker.report(1, live());
		assert.deepStrictEqual(events, ['started', 'ended', 'started']);
	});

	it('the crash of one webContents does not end a call another still carries', () => {
		const { tracker, events, advance } = setup();
		tracker.report(1, live());
		tracker.report(2, live({ kind: 'window' }));
		tracker.senderGone(1);
		hold({ tracker, advance }, 60000, [[2, live({ kind: 'window' })]]);
		assert.deepStrictEqual(events, ['started']);
		assert.strictEqual(tracker.state, 'in-call');
	});

	it('the crash of the only webContents ends the call after the grace period (a dead connection is end evidence)', () => {
		const { tracker, events, advance } = setup();
		tracker.report(1, live());
		tracker.senderGone(1);
		advance(21000);
		assert.deepStrictEqual(events, ['started', 'ended']);
	});

	it('does not end while a call window still exists, even without any live signal', () => {
		const { tracker, events, advance } = setup();
		tracker.report(1, live());
		tracker.report(2, live({ kind: 'window' }));
		tracker.report(1, { kind: 'main', inCall: false, connected: 0, closed: true });
		tracker.report(2, { kind: 'window', inCall: false, connected: 0, closed: true });
		advance(120000); // window hidden or minimised, still alive
		assert.deepStrictEqual(events, ['started']);
		tracker.senderGone(2); // now the window is gone
		advance(21000);
		assert.deepStrictEqual(events, ['started', 'ended']);
	});

	it('without end evidence the call stays "ending" (a navigation is not a hang-up) until the limbo cap', () => {
		const { tracker, events, advance } = setup();
		tracker.report(1, live());
		tracker.report(1, { kind: 'main', inCall: false, connected: 0 });
		advance(21000);
		// connected went 1 -> 0 which counts as a closed connection, so use a destroyed-less variant:
		const b = setup();
		b.tracker.report(1, { kind: 'main', inCall: true, connected: 0 });
		b.tracker.report(1, { kind: 'main', inCall: false, connected: 0 });
		b.advance(120000);
		assert.deepStrictEqual(b.events, ['started']);
		assert.strictEqual(b.tracker.state, 'ending');
		b.advance(5 * 60 * 1000);
		assert.deepStrictEqual(b.events, ['started', 'ended']);
		assert.ok(events.length >= 1);
	});

	it('ends after 45s when every window keeps reporting "no call", even with a lingering pop-out and no close event', () => {
		const ctx = setup();
		ctx.tracker.report(1, { kind: 'main', inCall: true, connected: 0 });
		ctx.tracker.report(2, { kind: 'window', inCall: true, connected: 0 });
		const idle = [[1, { kind: 'main', inCall: false, connected: 0 }], [2, { kind: 'window', inCall: false, connected: 0 }]];
		for (const [id, state] of idle) ctx.tracker.report(id, state);
		hold(ctx, 30000, idle);
		assert.deepStrictEqual(ctx.events, ['started']);
		hold(ctx, 30000, idle);
		assert.deepStrictEqual(ctx.events, ['started', 'ended']);
	});

	it('a stale heartbeat stops counting as a live signal', () => {
		const { tracker, events, advance } = setup();
		tracker.report(1, live());
		advance(16000); // renderer went silent without closing or crashing
		assert.strictEqual(tracker.state, 'ending');
		advance(21000);
		assert.deepStrictEqual(events, ['started']); // no evidence: still waiting
	});
});

describe('describeCall', () => {
	it('words the tray line', () => {
		assert.strictEqual(describeCall({ state: 'idle' }), '');
		assert.strictEqual(describeCall({ state: 'ending', endingInSec: 12 }), 'Call ending in 12s');
		assert.strictEqual(describeCall({ state: 'in-call', window: 'meeting window' }), 'In a call (meeting window)');
	});
});
