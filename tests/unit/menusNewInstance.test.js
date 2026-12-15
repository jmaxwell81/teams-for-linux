'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert');
const { launcherPath, openNewInstance } = require('../../app/menus/newInstance');

describe('New instance menu entry', () => {
	it('is offered only when the Teams II launcher started this process', () => {
		assert.strictEqual(launcherPath({}), null);
		assert.strictEqual(launcherPath({ TEAMS_II_LAUNCHER: 'teams-ii' }), null);
		assert.strictEqual(launcherPath({ TEAMS_II_LAUNCHER: '/home/u/.local/bin/teams-ii' }), '/home/u/.local/bin/teams-ii');
	});
	it('runs the launcher with --instance new, detached, and does nothing without it', () => {
		const calls = [];
		const spawnFn = (cmd, args, opts) => {
			calls.push({ cmd, args, opts });
			return { on() {}, unref() { calls.push('unref'); } };
		};
		assert.strictEqual(openNewInstance({ env: {}, spawnFn }), false);
		assert.strictEqual(calls.length, 0);
		assert.strictEqual(openNewInstance({ env: { TEAMS_II_LAUNCHER: '/x/teams-ii', TEAMS_II_INSTANCE: 'work' }, spawnFn }), true);
		assert.deepStrictEqual(calls[0].args, ['--instance', 'new']);
		assert.strictEqual(calls[0].opts.detached, true);
		assert.strictEqual(calls[0].opts.env.TEAMS_II_INSTANCE, '');
		assert.strictEqual(calls[1], 'unref');
		openNewInstance({ env: { TEAMS_II_LAUNCHER: '/x/teams-ii' }, spawnFn, cloneSession: true });
		assert.deepStrictEqual(calls[2].args, ['--instance', 'new', '--clone-session']);
	});
});
