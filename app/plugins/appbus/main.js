"use strict";

const { AppBus } = require("./bus");
const { classifyNotification } = require("../reminders/scheduler");

/**
 * Entry of the built-in AppBus plugin (spec: docs-site/docs/development/appbus-spec.md). Starts the node and the rules
 * file, publishes Teams notifications (teams-notification-observed) through the egress rules, and returns the public
 * API the MCP plugin uses (see bus.js: status, recentEvents, publish, rulesGet, rulesValidate, rulesTest, rulesSet,
 * rulesHistory, rulesRollback).
 */
let bus = null;

exports.activate = async (ctx) => {
  const core = ctx.core;
  const cfg = () => core.config().appbus ?? {};
  const version = require("../../../package.json").version;
  bus = new AppBus({
    app: "teams-ii",
    version,
    dataDir: ctx.storage.dir,
    ringSize: cfg().recentEvents,
    defaults: { ingress: cfg().defaultIngress === "drop" ? "drop" : "notify", egress: typeof cfg().defaultEgress === "string" ? cfg().defaultEgress : "forward:*" },
    notify: ({ title, body }) => ctx.ui.notify({ title, body }),
    log: ctx.log,
  });
  await bus.start();
  core.appEvents.on("teams-notification-observed", (n) => {
    if (cfg().publishNotifications === false) return;
    bus.publishTeamsNotification(n, (m) => classifyNotification(m, core.config().reminders?.patterns));
  });
  ctx.config.subscribe(() => bus.setRingSize(cfg().recentEvents));
  const report = () => {
    const status = bus.status();
    const live = status.peers.filter((p) => p.connected).length;
    ctx.ui.text("rules", { text: status.rules.error ? "AppBus rules file is invalid, previous rules stay active" : "", state: "warn", show: ["tray", "menu"] });
    ctx.ui.text("peers", { text: `AppBus: ${live} peer${live === 1 ? "" : "s"} connected`, state: live > 0 ? "ok" : "idle", show: ["menu"] });
  };
  ctx.setInterval(report, 5000);
  report();
  return bus;
};

exports.deactivate = async () => {
  await bus?.stop();
  bus = null;
};
