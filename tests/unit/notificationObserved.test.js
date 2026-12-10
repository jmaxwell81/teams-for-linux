'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { registerNotificationObserved } = require('../../app/notifications/observed');

const preload = fs.readFileSync(path.join(__dirname, '../../app/browser/preload.js'), 'utf8');

// Unit tests have no DOM: the preload is checked as source text, the main side by behaviour.
describe('teams-notification-observed hook', () => {
  it('the preload reports every method once, before the method switch, and keeps the tray and MQTT modules', () => {
    assert.strictEqual(preload.split('reportNotificationObserved(options);').length - 1, 1);
    const report = preload.indexOf('reportNotificationObserved(options);');
    assert.ok(report > preload.indexOf('options.type = options.type'), 'reports the normalised options');
    assert.ok(report < preload.indexOf('if (method === "custom")'), 'reports before custom, web and electron diverge');
    assert.ok(report > preload.indexOf('profileFlags.disableNotifications'), 'disabled notifications are not reported');
    assert.match(preload, /ipcRenderer\.send\("teams-notification-observed"/);
    assert.match(preload, /name: "trayIconRenderer"[^}]*ipc: true/);
    assert.match(preload, /name: "mqttStatusMonitor"[^}]*ipc: true/);
  });

  it('the channel is on the ipc allowlist and the electron path still emits teams-notification once', () => {
    const validator = fs.readFileSync(path.join(__dirname, '../../app/security/ipcValidator.js'), 'utf8');
    assert.match(validator, /'teams-notification-observed'/);
    const service = fs.readFileSync(path.join(__dirname, '../../app/notifications/service.js'), 'utf8');
    assert.strictEqual(service.split('"teams-notification"').length - 1, 1);
    assert.ok(!service.includes('teams-notification-observed'), 'the service does not emit the observed event, so electron is not counted twice');
  });

  it('main emits one app event per report, with capped fields', () => {
    const ipcMain = new EventEmitter();
    const app = new EventEmitter();
    registerNotificationObserved({ ipcMain, app });
    const seen = [];
    const legacy = [];
    app.on('teams-notification-observed', (n) => seen.push(n));
    app.on('teams-notification', (n) => legacy.push(n));
    ipcMain.emit('teams-notification-observed', {}, { title: 'Ann', body: 'hi', type: 'new-message' });
    ipcMain.emit('teams-notification-observed', {}, { title: 't'.repeat(999), body: 'b'.repeat(9999), type: 'x', sender: 'Ann' });
    ipcMain.emit('teams-notification-observed', {}, null);
    ipcMain.emit('teams-notification-observed', {}, 'text');
    assert.deepStrictEqual(seen[0], { title: 'Ann', body: 'hi', type: 'new-message' });
    assert.deepStrictEqual([seen[1].title.length, seen[1].body.length, seen[1].sender], [300, 4000, 'Ann']);
    assert.strictEqual(seen.length, 2);
    assert.strictEqual(legacy.length, 0);
  });
});
