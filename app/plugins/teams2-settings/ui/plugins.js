// The Plugins card of Teams II settings: installed and built-in plugins, enable switch, permissions,
// install / update / remove, and each plugin's generated settings (the same field rows as the core sections).
// Loaded after settings.js; reaches its helpers through window.teams2Ui.
"use strict";

const pluginState = { status: "", offer: null }; // offer = a staged install waiting for the user's answer

// settings.js calls window.pluginsCard() while it renders. The helpers are read per call, since `model` is replaced on reload.
window.pluginsCard = () => {
  const { el, api, goto, rerender, fieldRow, model } = window.teams2Ui;

  function say(text, bad = false) {
    pluginState.status = text;
    pluginState.bad = bad;
  }

  async function refreshPlugins() {
    const data = await api.load();
    if (data && !data.error) {
      model.plugins = data.plugins;
      model.pluginSections = data.pluginSections;
      model.values = { ...model.values, ...data.values };
    }
    rerender();
  }

  function permissionList(lines) {
    const ul = el("ul", { class: "perms" });
    for (const p of lines) ul.append(el("li", { text: p.text }));
    if (lines.length === 0) ul.append(el("li", { text: "No special permissions." }));
    return ul;
  }

  // The install / update prompt. It always carries the trust statement.
  function offerCard(offer) {
    const m = offer.manifest;
    const card = el("div", { class: "offer", role: "dialog", "aria-label": "Install plugin" });
    card.append(
      el("h3", { text: `${offer.update ? "Update" : "Install"} ${m.name} ${m.version}` }),
      el("p", { class: "muted", text: `${m.author} | ${m.license} | ${m.id}${offer.previousVersion ? ` | replaces ${offer.previousVersion}` : ""}` }),
      el("p", { text: m.description }),
      el("p", { class: "note", text: offer.trust }),
      el("p", { class: "muted", text: offer.checksum === "verified" ? "Checksum verified." : "No checksum was provided, so the files could not be verified." }),
      el("p", { class: "name", text: "It asks for:" }),
      permissionList(offer.permissions),
    );
    if (offer.update && offer.newPermissions.length > 0) card.append(el("p", { class: "note", text: `New in this version: ${offer.newPermissions.join(", ")}` }));
    if (m.hasRenderer) card.append(el("p", { class: "note", text: "It also runs a script inside the Teams page." }));
    for (const w of offer.warnings ?? []) card.append(el("p", { class: "muted", text: w }));
    const allow = el("button", { class: "primary", type: "button", text: "Install and allow" });
    const later = el("button", { class: "secondary", type: "button", text: "Install, leave off" });
    const cancel = el("button", { class: "secondary", type: "button", text: "Cancel" });
    const finish = async (grant, enable) => {
      const r = await api.pluginsCommit(offer.token, grant, enable);
      pluginState.offer = null;
      say(r.ok ? `${m.name} installed${r.state === "active" ? " and running" : ""}.` : r.message ?? "Install failed.", !r.ok);
      await refreshPlugins();
    };
    allow.addEventListener("click", () => finish(true, true));
    later.addEventListener("click", () => finish(false, false));
    cancel.addEventListener("click", async () => {
      await api.pluginsCancel(offer.token);
      pluginState.offer = null;
      say("");
      rerender();
    });
    card.append(el("div", { class: "actions-row" }, allow, later, cancel));
    return card;
  }

  async function stageFrom(kind, value) {
    say("Checking...");
    rerender();
    const r = await api.pluginsStage(kind, value);
    if (r.canceled) say("");
    else if (!r.ok) say(r.message ?? "Could not use that source.", true);
    else {
      pluginState.offer = r;
      say("");
    }
    rerender();
  }

  function installRow() {
    const url = el("input", { type: "text", placeholder: "https://example.com/plugin.zip or a git https URL", "aria-label": "Plugin URL", size: 44 });
    const folder = el("button", { class: "secondary", type: "button", text: "From folder..." });
    const zip = el("button", { class: "secondary", type: "button", text: "From .zip..." });
    const fromUrl = el("button", { class: "secondary", type: "button", text: "From URL" });
    folder.addEventListener("click", () => stageFrom("folder"));
    zip.addEventListener("click", () => stageFrom("zip"));
    fromUrl.addEventListener("click", () => url.value.trim() && stageFrom("url", url.value.trim()));
    return el("div", { class: "actions-row" }, el("strong", { text: "Install:" }), folder, zip, url, fromUrl);
  }

  function stateBadge(p) {
    const text = { active: "running", disabled: "off", invalid: "invalid", error: "failed", "needs-approval": "needs approval" }[p.state] ?? p.state;
    return el("span", { class: `badge${p.state === "active" ? " live" : p.state === "invalid" || p.state === "error" ? " pending" : ""}`, text });
  }

  function pluginRow(p) {
    const row = el("div", { class: "plugin" });
    const head = el("div", { class: "row" }, el("strong", { text: `${p.name} ${p.version}` }), el("span", {}, stateBadge(p), document.createTextNode(` ${p.source}`)));
    row.append(head);
    if (p.description) row.append(el("p", { class: "help", text: p.description }));
    if (p.error) row.append(el("p", { class: "err", role: "alert", text: p.error }));
    if (p.permissions.length > 0) row.append(el("details", {}, el("summary", { text: `Permissions (${p.permissions.length})` }), permissionList(p.permissions)));
    const actions = el("div", { class: "actions-row" });
    if (p.state !== "invalid") {
      if (p.sectionId) {
        const open = el("button", { class: "link", type: "button", text: "Settings and on/off are in its own section" });
        open.addEventListener("click", () => goto(p.sectionId));
        actions.append(open);
      } else {
        const toggle = el("button", { class: p.enabled ? "secondary" : "primary", type: "button", text: p.enabled && p.state !== "needs-approval" ? "Disable" : "Enable" });
        toggle.addEventListener("click", async () => {
          const turningOn = !(p.enabled && p.state !== "needs-approval");
          if (turningOn && !p.builtin && (p.missing.length > 0 || p.state === "needs-approval")) {
            if (!window.confirm(`Allow ${p.name} to run?\n\nInstalling a plugin means running its code with your user's rights.\n\nIt asks for:\n${p.permissions.map((x) => `- ${x.text}`).join("\n") || "- nothing special"}`)) return;
          }
          const r = await api.pluginsSetEnabled(p.id, turningOn, true);
          say(r.ok ? "" : r.message ?? "Could not change that plugin.", !r.ok);
          await refreshPlugins();
        });
        actions.append(toggle);
      }
    }
    const reveal = el("button", { class: "link", type: "button", text: "Show folder" });
    reveal.addEventListener("click", () => api.pluginsReveal(p.id));
    actions.append(reveal);
    if (!p.builtin) {
      const update = el("button", { class: "link", type: "button", text: "Update from..." });
      update.addEventListener("click", () => stageFrom("folder"));
      const remove = el("button", { class: "link", type: "button", text: "Remove" });
      remove.addEventListener("click", async () => {
        if (!window.confirm(`Remove ${p.name}?`)) return;
        const keep = !window.confirm("Also delete its saved data and secrets?\n\nOK deletes them, Cancel keeps them.");
        const r = await api.pluginsRemove(p.id, keep);
        say(r.ok ? `${p.name} removed${keep ? " (data kept)" : ""}.` : r.message ?? "Could not remove it.", !r.ok);
        await refreshPlugins();
      });
      actions.append(update, remove);
    }
    row.append(actions);
    const section = (model.pluginSections ?? []).find((s) => s.id === `plugin-${p.id}`);
    const fields = section?.groups.flatMap((g) => g.fields) ?? [];
    if (fields.length > 0) {
      const set = el("fieldset", {}, el("legend", { text: "Settings" }));
      for (const f of fields) set.append(fieldRow(f));
      row.append(set);
    }
    return row;
  }

  // Called by rerender() in settings.js.
  function pluginsCard() {
    const plugins = model.plugins ?? [];
    const card = el("section", { class: "card", id: "s-plugins" }, el("header", {}, el("h2", { text: "Plugins" })));
    card.append(el("p", { class: "note", text: "Plugins add features to Teams II. A plugin's main code runs with your user's rights: install only plugins you have read or trust." }));
    card.append(installRow());
    if (pluginState.status) card.append(el("p", { class: pluginState.bad ? "err" : "muted", role: "status", text: pluginState.status }));
    if (pluginState.offer) card.append(offerCard(pluginState.offer));
    for (const p of plugins) card.append(pluginRow(p));
    return card;
  }
  return pluginsCard();
};
