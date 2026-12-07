"use strict";

const Reminders = require("./index");

/** Entry of the built-in Reminders plugin. Menu: Plugins > Reminders > Silence reminders (shown while one is repeating). */
let reminders = null;

exports.activate = (ctx) => {
  const core = ctx.core;
  reminders = new Reminders({
    config: core.config().reminders,
    getWindow: core.getWindow,
    onChange: () => {
      ctx.ui.refreshMenu();
      report();
    },
  });
  const report = () => ctx.ui.text("repeating", { text: reminders.hasActive() ? "Reminder repeating (silence it from this menu)" : "", state: "warn" });
  reminders.initialize();
  ctx.ui.menuItem({ label: "Silence reminders", visible: () => reminders.hasActive(), click: () => reminders.silence() });
  ctx.config.subscribe(() => reminders.reconfigure());
};

exports.deactivate = () => {
  reminders?.dispose();
  reminders = null;
};
