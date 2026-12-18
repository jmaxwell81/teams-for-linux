'use strict';

// The region picker's monitor switcher: the monitor list, the switch handler, the result following the switch, key handling.
const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { pickerMonitors, describeDisplays } = require('../../app/plugins/recorder/snap/displays');
const { openPicker, CHANNELS } = require('../../app/plugins/recorder/snap/pickerWindow');
const SnapTool = require('../../app/plugins/recorder/snap/tool');

const snapDir = path.join(__dirname, '../../app/plugins/recorder/snap');
const D = (id, label, x, w, h) => ({ id, label, scaleFactor: 1, bounds: { x, y: 0, width: w, height: h } });
const displays = [D(10, 'DP-3', 6486, 2845, 1600), D(11, 'DP-2', 3072, 3414, 1920), D(12, '', 0, 3072, 1728)];
const img = (tag, w = 100, h = 50) => ({ tag, getSize: () => ({ width: w, height: h }), toPNG: () => Buffer.from(tag), isEmpty: () => false, crop(rect) { return { tag: `${tag}-crop`, rect, toPNG: () => Buffer.from(`${tag}-crop`) }; } });
const wait = (ms = 5) => new Promise((r) => setTimeout(r, ms));

/** Electron stand-in: a BrowserWindow that logs hide/show, and an ipcMain whose handlers the test calls as the page. */
function fakeElectron(log) {
  const handlers = new Map();
  const sender = {};
  class BrowserWindow {
    constructor() { this.webContents = { ...sender, on() {}, setWindowOpenHandler() {} }; sender.self = this.webContents; this.destroyed = false; }
    on() {}
    once(_event, cb) { this.ready = cb; }
    loadFile() { setImmediate(() => this.ready()); return Promise.resolve(); }
    setAlwaysOnTop() {}
    show() { log.push('show'); }
    hide() { log.push('hide'); }
    focus() {}
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; log.push('destroy'); }
    getContentBounds() { return { width: 9999, height: 9999 }; }
  }
  const ipcMain = { handle: (c, fn) => handlers.set(c, fn), removeHandler: (c) => handlers.delete(c) };
  const call = (channel, ...args) => handlers.get(channel)({ sender: sender.self }, ...args);
  return { electron: { BrowserWindow, ipcMain }, handlers, call };
}

describe('pickerMonitors', () => {
  it('lists the monitors in getAllDisplays order with number, connector, size and the current one', () => {
    const list = pickerMonitors(displays, 11);
    assert.deepStrictEqual(list.map((m) => m.label), ['1 DP-3 2845x1600', '2 DP-2 3414x1920', '3 3072x1728']);
    assert.deepStrictEqual(list.map((m) => m.index), [1, 2, 3]);
    assert.deepStrictEqual(list.map((m) => m.current), [false, true, false]);
    assert.strictEqual(describeDisplays({ displays, primary: displays[0] })[1].value, '2', 'same order as the settings dropdowns');
    assert.deepStrictEqual(pickerMonitors(undefined, 1), []);
  });
});

describe('openPicker monitor switch', () => {
  const setup = (extra = {}) => {
    const log = [];
    const fake = fakeElectron(log);
    const first = { image: img('one'), display: displays[0] };
    const switchMonitor = async (index) => {
      log.push(`grab ${index}`);
      if (extra.fail) throw new Error('grab broke');
      return { image: img(`m${index}`, 200, 100), display: displays[index - 1], teams: null };
    };
    const picked = openPicker({ electron: fake.electron, display: displays[1], captureDisplay: first.display, image: first.image, presets: [], teams: null, placement: { env: {} }, sizePercent: 100, monitors: displays, switchMonitor, settleMs: 1, ...extra.opts });
    return { log, fake, picked };
  };
  const sel = { x: 1, y: 1, width: 10, height: 10, viewport: { width: 100, height: 50 } };

  it('sends the monitor list with the first picture and removes every channel on finish', async () => {
    const { fake, picked } = setup();
    await wait();
    assert.ok(CHANNELS.includes('plugin:recorder:local-snap-monitor'));
    for (const c of CHANNELS) assert.ok(fake.handlers.has(c), c);
    const init = await fake.call('plugin:recorder:local-snap-init');
    assert.deepStrictEqual(init.monitors.map((m) => m.current), [true, false, false]);
    assert.deepStrictEqual(init.displaySize, { width: 2845, height: 1600 });
    await fake.call('plugin:recorder:local-snap-done', null);
    assert.strictEqual(await picked, null);
    assert.strictEqual(fake.handlers.size, 0, 'all channels cleaned up');
  });

  it('hides the picker, grabs, then shows it again, and the picture, size and marker follow', async () => {
    const { log, fake, picked } = setup();
    await wait();
    log.length = 0;
    const answer = await fake.call('plugin:recorder:local-snap-monitor', 2);
    assert.deepStrictEqual(log, ['hide', 'grab 2', 'show'], 'the grab happens while the picker window is hidden');
    assert.ok(answer.ok);
    assert.deepStrictEqual(answer.imageSize, { width: 200, height: 100 });
    assert.deepStrictEqual(answer.displaySize, { width: 3414, height: 1920 });
    assert.deepStrictEqual(answer.monitors.map((m) => m.current), [false, true, false]);
    assert.strictEqual(answer.image, `data:image/png;base64,${Buffer.from('m2').toString('base64')}`);
    await fake.call('plugin:recorder:local-snap-done', sel);
    assert.strictEqual(fake.handlers.size, 0);
    const result = await picked;
    assert.strictEqual(result.image.tag, 'm2', 'the result is the picture showing at confirmation');
    assert.strictEqual(result.display.id, 11);
  });

  it('can switch away and back, and the result is the last monitor shown', async () => {
    const { fake, picked } = setup();
    await wait();
    await fake.call('plugin:recorder:local-snap-monitor', 3);
    await fake.call('plugin:recorder:local-snap-monitor', 1);
    await fake.call('plugin:recorder:local-snap-done', sel);
    const result = await picked;
    assert.strictEqual(result.display.id, 10);
    assert.strictEqual(result.image.tag, 'm1');
  });

  it('without a switch the result is the first picture', async () => {
    const { fake, picked } = setup();
    await wait();
    await fake.call('plugin:recorder:local-snap-done', sel);
    const result = await picked;
    assert.strictEqual(result.image.tag, 'one');
    assert.strictEqual(result.display.id, 10);
  });

  it('refuses an index out of range, not a number, and when there is no handler', async () => {
    const { log, fake, picked } = setup();
    await wait();
    log.length = 0;
    for (const bad of [0, 4, -1, 1.5, '2', null, undefined]) assert.deepStrictEqual(await fake.call('plugin:recorder:local-snap-monitor', bad), { ok: false, error: 'That monitor is not available.' }, String(bad));
    assert.deepStrictEqual(log, [], 'nothing hidden or grabbed');
    await fake.call('plugin:recorder:local-snap-done', null);
    await picked;
    const single = setup({ opts: { monitors: [displays[0]], switchMonitor: null } });
    await wait();
    assert.strictEqual((await single.fake.call('plugin:recorder:local-snap-init')).monitors.length, 0, 'no switcher for one monitor');
    assert.strictEqual((await single.fake.call('plugin:recorder:local-snap-monitor', 1)).ok, false);
    await single.fake.call('plugin:recorder:local-snap-done', null);
    await single.picked;
  });

  it('answers busy while a grab runs', async () => {
    const { fake, picked } = setup({ opts: { settleMs: 30 } });
    await wait();
    const first = fake.call('plugin:recorder:local-snap-monitor', 2);
    const second = await fake.call('plugin:recorder:local-snap-monitor', 3);
    assert.deepStrictEqual(second, { ok: false, error: 'Still capturing a monitor.' });
    assert.ok((await first).ok);
    await fake.call('plugin:recorder:local-snap-done', null);
    await picked;
  });

  it('keeps the old picture and reports the error when the grab fails, and shows the window again', async () => {
    const { log, fake, picked } = setup({ fail: true });
    await wait();
    log.length = 0;
    const answer = await fake.call('plugin:recorder:local-snap-monitor', 2);
    assert.deepStrictEqual(answer, { ok: false, error: 'grab broke' });
    assert.deepStrictEqual(log, ['hide', 'grab 2', 'show']);
    await fake.call('plugin:recorder:local-snap-done', sel);
    assert.strictEqual((await picked).image.tag, 'one');
  });
});

describe('SnapTool region with a switch', () => {
  const png = (id, w, h) => Buffer.from(JSON.stringify({ id, w, h }));
  function setup() {
    const log = [];
    const fake = fakeElectron(log);
    const nativeImage = { createFromBuffer: (buf) => { const { id, w, h } = JSON.parse(buf.toString()); return { ...img(id, w, h), tag: id }; } };
    const desktopCapturer = { getSources: async ({ thumbnailSize }) => displays.map((d) => ({ display_id: String(d.id), thumbnail: { isEmpty: () => false, toPNG: () => png(`d${d.id}`, thumbnailSize.width, thumbnailSize.height) } })) };
    const electron = { ...fake.electron, nativeImage, desktopCapturer, screen: { getAllDisplays: () => displays, getPrimaryDisplay: () => displays[2], getCursorScreenPoint: () => ({ x: 7000, y: 10 }), getDisplayNearestPoint: () => displays[0] } };
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'snapsw-'));
    const delivered = [];
    const tool = new SnapTool({ electron, getConfig: () => ({ captureMonitor: 'cursor', pickerMonitor: 'cursor', pickerSizePercent: 100, backend: 'electron' }), getTeams: () => null, getStageRect: () => null, getTeamsBounds: () => null, tmpDir, platform: 'darwin', env: {}, deliver: async (p) => { delivered.push(p); return { ok: true, recording: true, elapsed: '0:01' }; } });
    return { tool, fake, delivered, log };
  }
  const sel = { x: 0, y: 0, width: 50, height: 25, viewport: { width: 100, height: 50 } };

  it('starts on the monitor under the pointer and shows the picker on that same monitor', async () => {
    const { tool, fake } = setup();
    const run = tool.chooseRegion();
    await wait(20);
    const init = await fake.call('plugin:recorder:local-snap-init');
    assert.deepStrictEqual(init.monitors.map((m) => m.current), [true, false, false], 'cursor x 7000 is monitor 1');
    await fake.call('plugin:recorder:local-snap-done', null);
    await run;
  });

  it('chooseRegion builds the region from the monitor showing when confirmed', async () => {
    const { tool, fake } = setup();
    const run = tool.chooseRegion();
    await wait(20);
    const switched = await fake.call('plugin:recorder:local-snap-monitor', 2);
    assert.ok(switched.ok, switched.error);
    assert.deepStrictEqual(switched.imageSize, { width: 3414, height: 1920 });
    await fake.call('plugin:recorder:local-snap-done', sel);
    const result = await run;
    assert.strictEqual(result.region.monitor, '2', 'pinned to the number of the chosen monitor');
    assert.ok(Math.abs(result.region.width - 0.5) < 0.01);
  });

  it('capture() in region mode crops the switched picture', async () => {
    const { tool, fake, delivered } = setup();
    const run = tool.capture('region');
    await wait(20);
    await fake.call('plugin:recorder:local-snap-monitor', 3);
    await fake.call('plugin:recorder:local-snap-done', sel);
    assert.ok((await run).ok);
    assert.strictEqual(delivered[0].toString(), 'd12-crop', 'cut from monitor 3, not from the first grab');
  });

  it('a failed switch leaves the first monitor in the result', async () => {
    const { tool, fake, delivered } = setup();
    const run = tool.capture('region');
    await wait(20);
    const answer = await fake.call('plugin:recorder:local-snap-monitor', 9);
    assert.strictEqual(answer.ok, false);
    await fake.call('plugin:recorder:local-snap-done', sel);
    await run;
    assert.strictEqual(delivered[0].toString(), 'd10-crop');
  });
});

describe('picker page source', () => {
  const js = fs.readFileSync(path.join(snapDir, 'picker.js'), 'utf8');
  const html = fs.readFileSync(path.join(snapDir, 'picker.html'), 'utf8');
  it('handles Alt+digit, plain digit with no presets, Tab and Shift+Tab, and keeps the old keys', () => {
    assert.match(js, /Digit\(\[1-9\]\)/);
    assert.match(js, /e\.altKey \|\| init\.presets\.length === 0/);
    assert.match(js, /e\.key === "Tab"/);
    assert.match(js, /cycleMonitor\(e\.shiftKey \? -1 : 1\)/);
    for (const old of ['"Escape"', '"Enter"', 'ARROWS', '/^[1-9]$/.test(e.key)) choosePreset', 'selectTeams()', 'toggleLoupe()', 'selectFull()']) assert.ok(js.includes(old), old);
  });
  it('has the monitor group, hidden until there are two monitors, and the page can ask the main process', () => {
    assert.match(html, /id="monitors"[^>]*hidden/);
    assert.match(js, /holder\.hidden = list\.length < 2/);
    assert.match(js, /Capturing monitor \$\{index\}\.\.\./);
    assert.match(fs.readFileSync(path.join(snapDir, 'pickerPreload.js'), 'utf8'), /local-snap-monitor/);
  });
});
