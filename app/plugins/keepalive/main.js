"use strict";

const KeepAlive = require("./index");
const { parseDuration } = require("../../cliCommands");
const { textState } = require("./controller");

/**
 * Entry of the built-in Keep-alive plugin. Menu: Plugins > Keep-alive. Command line: --keep-alive
 * on|off|toggle|status|<45m|2h|90s>. It skips nudging while the recorder plugin says a call is live
 * (core.api, the value that plugin's activate() returned).
 */
let keepAlive = null;

exports.activate = (ctx) => {
  const core = ctx.core;
  keepAlive = new KeepAlive({
    config: core.config().keepAlive,
    getTarget: () => core.getWindow()?.webContents ?? null,
    isCallActive: () => core.api("recorder")?.isInCall?.() === true,
    statusFile: core.stateFile("keep-alive-status.json"),
    onChange: () => {
      ctx.ui.refreshMenu();
      report();
    },
  });
  // The schedule opens and closes between changes, so the text is also refreshed once a minute.
  const report = () => ctx.ui.text("status", textState(keepAlive.rawStatus()));
  keepAlive.initialize();
  if (keepAlive.isEnabled()) {
    report();
    ctx.setInterval(report, 60000);
  }

  const hold = (minutes) => ({ label: `On for ${minutes === 60 ? "1 hour" : minutes === 120 ? "2 hours" : `${minutes} minutes`}`, click: () => keepAlive.handle({ action: "for", ms: minutes * 60000 }) });
  ctx.ui.menuItem({ label: () => (keepAlive.isOn() ? "Keep alive: on" : "Keep alive: off"), type: "checkbox", checked: () => keepAlive.isOn(), click: () => keepAlive.handle({ action: "toggle" }) });
  for (const minutes of [30, 60, 120]) ctx.ui.menuItem(hold(minutes));

  ctx.cli.flag(
    "keep-alive",
    (value) => {
      let command = null;
      if (["on", "off", "toggle", "status"].includes(value)) command = { action: value };
      else if (value === "") command = { action: "toggle" };
      else {
        const ms = parseDuration(value);
        if (ms !== null) command = { action: "for", ms };
      }
      if (command) ctx.log.info(`--keep-alive: ${keepAlive.handle(command)}`);
    },
    { status: () => keepAlive.status() },
  );

  ctx.config.subscribe(() => keepAlive.reconfigure());
  return { isOn: () => keepAlive.isOn() };
};

exports.deactivate = () => {
  keepAlive?.dispose();
  keepAlive = null;
};
