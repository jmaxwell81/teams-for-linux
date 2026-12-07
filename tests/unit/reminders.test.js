'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { ReminderScheduler, classifyNotification } = require('../../app/plugins/reminders/scheduler');

function make(opts = {}) {
	let t = 0;
	const s = new ReminderScheduler({ now: () => t, repeatEverySec: 60, maxRepeats: 3, ...opts });
	return { s, advance: (sec) => { t += sec * 1000; return s.tick(); } };
}
const info = { event: 'meetingStarted', title: 'Meeting started', body: '' };

describe('ReminderScheduler', () => {
	it('repeats every interval, at most maxRepeats times, then stops', () => {
		const { s, advance } = make();
		assert.ok(s.start('a', info));
		assert.deepStrictEqual(advance(59), []);
		assert.deepStrictEqual(advance(1).map((r) => [r.key, r.repeat, r.last]), [['a', 1, false]]);
		assert.deepStrictEqual(advance(60).map((r) => r.repeat), [2]);
		assert.deepStrictEqual(advance(60).map((r) => [r.repeat, r.last]), [[3, true]]);
		assert.deepStrictEqual(advance(600), []);
		assert.strictEqual(s.activeCount, 0);
	});

	it('does not restart a reminder Teams re-emits while it is active', () => {
		const { s, advance } = make();
		s.start('a', info);
		advance(30);
		assert.strictEqual(s.start('a', info), false);
		assert.deepStrictEqual(advance(30).map((r) => r.repeat), [1], 'the original clock kept running');
	});

	it('each configured stop condition ends the reminders; unconfigured ones do not', () => {
		for (const kind of ['focus', 'join', 'end', 'click']) {
			const { s, advance } = make();
			s.start('a', info);
			assert.deepStrictEqual(s.signal(kind), ['a']);
			assert.deepStrictEqual(advance(120), [], kind);
		}
		const { s } = make({ stopWhen: ['join'] });
		s.start('a', info);
		assert.deepStrictEqual(s.signal('focus'), []);
		assert.strictEqual(s.activeCount, 1);
		assert.deepStrictEqual(s.signal('join'), ['a']);
	});

	it('silence stops what is active and ignores the same meeting until reset', () => {
		const { s, advance } = make();
		s.start('a', info);
		assert.deepStrictEqual(s.silence(), ['a']);
		assert.strictEqual(s.start('a', info), false);
		assert.deepStrictEqual(advance(300), []);
		s.resetSilence();
		assert.strictEqual(s.start('a', info), true);
	});

	it('cancels by key or event type (the call stopped ringing)', () => {
		const { s } = make();
		s.start('call', { ...info, event: 'incomingCall' });
		s.start('m', info);
		s.cancelEvent('incomingCall');
		assert.strictEqual(s.activeCount, 1);
		assert.ok(s.cancel('m'));
		assert.ok(!s.cancel('m'));
	});

	it('tracks several reminders independently', () => {
		const { s, advance } = make();
		s.start('a', info);
		advance(30);
		s.start('b', { ...info, event: 'mention' });
		assert.deepStrictEqual(advance(30).map((r) => r.key), ['a']);
		assert.deepStrictEqual(advance(30).map((r) => r.key), ['b']);
	});

	it('maxRepeats 0 turns it off', () => {
		const { s } = make({ maxRepeats: 0 });
		assert.strictEqual(s.start('a', info), false);
	});
});

describe('classifyNotification', () => {
	const patterns = { meetingReminder: ['starts in', 'meeting reminder'], mention: ['mentioned you'] };
	it('recognises meeting reminders and mentions by configured wording, case-insensitively', () => {
		assert.strictEqual(classifyNotification({ title: 'Weekly sync', body: 'Starts in 5 minutes' }, patterns), 'meetingReminder');
		assert.strictEqual(classifyNotification({ title: 'Kim mentioned you', body: '' }, patterns), 'mention');
		assert.strictEqual(classifyNotification({ title: 'Hello', body: 'lunch?' }, patterns), null);
	});
	it('ignores an invalid pattern and missing patterns', () => {
		assert.strictEqual(classifyNotification({ title: 'x' }, { mention: ['['] }), null);
		assert.strictEqual(classifyNotification({ title: 'x' }, undefined), null);
	});
});

describe('wiring (source-level: the manager needs Electron)', () => {
	const src = fs.readFileSync(path.join(__dirname, '..', '..', 'app', 'plugins', 'reminders', 'index.js'), 'utf8');
	it('replaces the previous toast before showing the next, defaults to critical urgency, and never logs text', () => {
		assert.match(src, /this\.#close\(key\); \/\/ replace, never stack/);
		assert.match(src, /"critical"/);
		assert.doesNotMatch(src, /console\.(log|info|debug|warn)\([^)]*(title|body)/);
	});
	it('the meeting-start detector runs for reminders even without MQTT', () => {
		const det = fs.readFileSync(path.join(__dirname, '..', '..', 'app', 'browser', 'tools', 'meetingStartDetector.js'), 'utf8');
		assert.match(det, /remindersWant/);
	});
});
