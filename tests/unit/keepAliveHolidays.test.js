const { describe, it } = require('node:test');
const assert = require('node:assert');
const { usHolidays, inSchedule } = require('../../app/plugins/keepalive/controller');

describe('keep-alive holidays', () => {
	it('knows the 2026 US federal holidays, observed days included', () => {
		const h = usHolidays(2026);
		for (const d of ['2026-01-01', '2026-01-19', '2026-02-16', '2026-05-25', '2026-06-19', '2026-07-03', '2026-09-07', '2026-10-12', '2026-11-11', '2026-11-26', '2026-12-25']) assert.ok(h.includes(d), d);
	});
	it('skips a holiday weekday and honours skipHolidays=false and custom days', () => {
		const xmas = new Date(2026, 11, 25, 10, 0);
		assert.strictEqual(inSchedule(xmas), false);
		assert.strictEqual(inSchedule(xmas, { skipHolidays: false }), true);
		assert.strictEqual(inSchedule(new Date(2026, 11, 24, 10, 0), { holidays: ['2026-12-24'] }), false);
		assert.strictEqual(inSchedule(new Date(2026, 11, 23, 10, 0)), true);
		assert.strictEqual(inSchedule(new Date(2026, 11, 26, 10, 0)), false); // Saturday
	});
});
