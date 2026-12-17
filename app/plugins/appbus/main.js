"use strict";

const { AppBus } = require("./bus");
const { classifyNotification } = require("../reminders/scheduler");
const hub = require("./hub");
const { createChatCommandHandler } = require("./chatCommand");
const { navigateInPage } = require("../../mainAppWindow/deepLinkRouter");

// Written into a new appbus-rules.json. Off: turning it on (enabled: true) makes a finished meeting summary announced by
// another app's bus raise a desktop notification here; the default stays silent.
const SEED_RULES = [
  {
    id: "recorder-summary-ready",
    enabled: false,
    stage: "ingress",
    priority: 50,
    when: { type: "recorder.summary.ready", origin: "teams-ii" },
    then: [{ set: { title: "Meeting summary ready: {title}", body: "{summaryPath}" } }, { notify: {} }],
  },
];

/**
 * Entry of the built-in AppBus plugin (spec: docs-site/docs/development/appbus-spec.md). Starts the node and the rules
 * file, publishes Teams notifications (teams-notification-observed) through the egress rules, and returns the public
 * API the MCP plugin uses (see bus.js: status, recentEvents, publish, rulesGet, rulesValidate, rulesTest, rulesSet,
 * rulesHistory, rulesRollback).
 */
let bus = null;
let unsubscribe = null;

exports.activate = async (ctx) => {
  const core = ctx.core;
  const cfg = () => core.config().appbus ?? {};
  const version = require("../../../package.json").version;
  // Another Teams II instance (teams-ii --instance NAME) names itself appbus.appName so its socket does not take over this one's.
  const appName = /^teams-ii(-[a-z0-9-]{1,20})?$/.test(cfg().appName ?? "") ? cfg().appName : "teams-ii";
  if (cfg().appName && cfg().appName !== appName) ctx.log.warn("[appbus] appbus.appName is not a valid Teams II instance name; using teams-ii");
  const chat = createChatCommandHandler({
    allowed: () => cfg().allowChatCommands === true,
    getTeams: core.getTeams,
    log: ctx.log,
    // In-page route first (no reload); a full navigation when the SPA does not take it.
    open: async (url) => {
      const wc = core.getTeams();
      if (!wc || wc.isDestroyed()) return false;
      if (!(await navigateInPage(wc, url, core.config().url))) await wc.loadURL(url);
      return true;
    },
  });
  bus = new AppBus({
    app: appName,
    family: "teams-ii",
    version,
    dataDir: ctx.storage.dir,
    ringSize: cfg().recentEvents,
    defaults: { ingress: cfg().defaultIngress === "drop" ? "drop" : "notify", egress: typeof cfg().defaultEgress === "string" ? cfg().defaultEgress : "forward:*" },
    seedRules: SEED_RULES,
    notify: ({ title, body }) => ctx.ui.notify({ title, body }),
    onReceive: (event) => {
      hub.emit("event", event);
      chat.fromEvent(event); // only events that passed AppBus ingress reach here
    },
    log: ctx.log,
  });
  bus.messageUser = chat.send; // the MCP tool teams_message_user calls this: same gates, limits and send step
  await bus.start();
  core.appEvents.on("teams-notification-observed", (n) => {
    if (cfg().publishNotifications === false) return;
    bus.publishTeamsNotification(n, (m) => classifyNotification(m, core.config().reminders?.patterns));
  });
  // Plugins publish through the hub (the recorder: recorder.*); nothing here depends on them being loaded.
  const onPublish = (m) => {
    const res = bus.publish(m);
    if (!res.ok) ctx.log.warn("[appbus] hub publish refused", { message: res.message });
  };
  hub.on("publish", onPublish);
  unsubscribe = () => hub.off("publish", onPublish);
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
  unsubscribe?.();
  unsubscribe = null;
  await bus?.stop();
  bus = null;
};
