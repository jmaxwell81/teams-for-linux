'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert');
const filter = require('../../app/plugins/microphone/renderer/microphoneFilter');
const { compilePattern, selectFilterDevice, hasExplicitDevice, decide, applyDecision, describeDecision, DEFAULT_PATTERN } = filter.helpers;

const dev = (label, deviceId = label) => ({ kind: 'audioinput', label, deviceId });
const labels = ['Krisp Microphone', 'OpenKrisp Virtual Mic', 'NoiseTorch Microphone for Blue Yeti', 'rnnoise_source', 'Denoised Mic', 'Noise Cancelling Headset', 'Noise Suppression Mic'];

describe('default filtered-device pattern', () => {
	for (const label of labels) {
		it(`matches "${label}"`, () => assert.ok(DEFAULT_PATTERN.test(label)));
	}
	for (const label of ['Built-in Audio Analog Stereo', 'Blue Yeti', 'USB Headset', 'Monitor of Speakers']) {
		it(`does not match "${label}"`, () => assert.ok(!DEFAULT_PATTERN.test(label)));
	}
});

describe('selectFilterDevice', () => {
	it('picks the first matching audio input and ignores outputs and unlabeled devices', () => {
		const devices = [
			dev('Built-in Audio'),
			{ kind: 'audiooutput', label: 'NoiseTorch sink', deviceId: 'out' },
			dev('', 'blank'),
			dev('NoiseTorch Microphone', 'nt'),
			dev('Krisp Microphone', 'k'),
		];
		assert.strictEqual(selectFilterDevice(devices, DEFAULT_PATTERN).deviceId, 'nt');
	});

	it('returns null when nothing matches or input is junk', () => {
		assert.strictEqual(selectFilterDevice([dev('Built-in Audio')], DEFAULT_PATTERN), null);
		assert.strictEqual(selectFilterDevice(undefined, DEFAULT_PATTERN), null);
	});

	it('uses a custom pattern and falls back to the default for an invalid one', () => {
		assert.strictEqual(selectFilterDevice([dev('Blue Yeti', 'y')], compilePattern('yeti')).deviceId, 'y');
		assert.strictEqual(compilePattern('['), DEFAULT_PATTERN);
		assert.strictEqual(compilePattern(''), DEFAULT_PATTERN);
		assert.strictEqual(compilePattern(undefined), DEFAULT_PATTERN);
	});
});

describe('decide', () => {
	const withKrisp = [dev('Built-in'), dev('Krisp Microphone', 'k')];
	const plain = [dev('Built-in')];

	it('auto prefers the filtered device, else built-in only when unset', () => {
		const a = decide('auto', withKrisp, DEFAULT_PATTERN);
		assert.deepStrictEqual([a.mode, a.device.deviceId], ['device', 'k']);
		const b = decide('auto', plain, DEFAULT_PATTERN);
		assert.deepStrictEqual([b.mode, b.forceBuiltin], ['builtin', false]);
	});

	it('device falls back to forced built-in; builtin ignores devices; off does nothing', () => {
		assert.deepStrictEqual(decide('device', plain, DEFAULT_PATTERN), { mode: 'builtin', device: null, forceBuiltin: true });
		assert.strictEqual(decide('builtin', withKrisp, DEFAULT_PATTERN).mode, 'builtin');
		assert.strictEqual(decide('off', withKrisp, DEFAULT_PATTERN).mode, 'off');
	});
});

describe('applyDecision', () => {
	const krisp = decide('auto', [dev('Krisp Microphone', 'k')], DEFAULT_PATTERN);

	it('selects the device and turns the built-in processing off so audio is not filtered twice', () => {
		const out = applyDecision({}, krisp, 'auto');
		assert.deepStrictEqual(out, { deviceId: { exact: 'k' }, echoCancellation: false, noiseSuppression: false });
	});

	it('auto leaves a device the user picked in Teams alone; device mode overrides it', () => {
		assert.deepStrictEqual(applyDecision({ deviceId: { exact: 'mine' } }, krisp, 'auto'), { deviceId: { exact: 'mine' } });
		assert.strictEqual(applyDecision({ deviceId: { exact: 'mine' } }, decide('device', [dev('Krisp Microphone', 'k')], DEFAULT_PATTERN), 'device').deviceId.exact, 'k');
	});

	it('treats "default" as no explicit choice', () => {
		assert.ok(!hasExplicitDevice({ deviceId: 'default' }));
		assert.ok(!hasExplicitDevice({ deviceId: { exact: 'communications' } }));
		assert.ok(!hasExplicitDevice({}));
		assert.ok(hasExplicitDevice({ deviceId: { exact: 'abc' } }));
	});

	it('built-in: auto keeps what Teams asked for, builtin forces it on', () => {
		const auto = decide('auto', [], DEFAULT_PATTERN);
		assert.deepStrictEqual(applyDecision({}, auto, 'auto'), { noiseSuppression: true });
		assert.deepStrictEqual(applyDecision({ noiseSuppression: false }, auto, 'auto'), { noiseSuppression: false });
		assert.deepStrictEqual(applyDecision({ noiseSuppression: false }, decide('builtin', [], DEFAULT_PATTERN), 'builtin'), { noiseSuppression: true });
	});
});

describe('describeDecision', () => {
	it('names the device or the built-in filter', () => {
		assert.match(describeDecision(decide('auto', [dev('Krisp Microphone')], DEFAULT_PATTERN)), /Krisp Microphone/);
		assert.match(describeDecision(decide('auto', [], DEFAULT_PATTERN)), /built-in/);
		assert.strictEqual(describeDecision(decide('off', [], DEFAULT_PATTERN)), '');
	});
});
