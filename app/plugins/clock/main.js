"use strict";

// Main side of the Clock plugin: it owns the settings and a once-a-second tick; the page only draws.
exports.activate = (ctx) => {
  const panel = ctx.ui.panel({ title: "Clock", shortcut: "Ctrl+Alt+K", handle: true });
  const state = () => ({ now: Date.now(), format24h: ctx.config.get("format24h") !== false, showSeconds: ctx.config.get("showSeconds") === true });
  const badge = () => {
    const s = state();
    return new Date(s.now).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: !s.format24h }).replace(/\s?[AP]M/i, "");
  };
  ctx.handle("get-state", state);
  ctx.setInterval(() => {
    panel.send("state", state());
    ctx.ui.text("time", { text: badge(), show: ["tab"] });
  }, 1000);
  ctx.config.subscribe(() => panel.send("state", state()));
  ctx.ui.menuItem({ label: "Clock panel", click: () => panel.toggle() });
};
