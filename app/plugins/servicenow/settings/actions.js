"use strict";
// Teams II settings widget of the servicenow plugin (declared in its plugin.json settingsWidgets). Registers through
// window.teams2Widgets; the page helpers come from window.teams2Ui.
(function () {
  const ui = window.teams2Ui;
  const widgets = window.teams2Widgets;
  const { el, current, setDraft, banner, showError, refreshBar, rerender, allFields } = ui;
  const sn = ui.plugin("servicenow");

  function monitorActions() {
    const msg = el("span", { class: "muted", role: "status" });
    const overwrite = el("input", { type: "checkbox" });
    const imp = el("button", { type: "button", text: "Import from Ticket Monitor config..." });
    imp.addEventListener("click", async () => {
      const filtersField = allFields().find((f) => f.path === "servicenow.filters");
      const r = await sn.call("import-monitor", { current: current(filtersField) ?? [], overwrite: overwrite.checked });
      if (r.canceled) return;
      if (!r.ok) { msg.textContent = r.message; return; }
      const fields = allFields();
      const hadInstance = Boolean(current(fields.find((f) => f.path === "servicenow.instance")));
      for (const [path, value] of Object.entries(r.changes)) {
        const target = fields.find((f) => f.path === path);
        // The file's domain can be a placeholder: it never replaces an instance that is already set.
        if (path === "servicenow.instance" && current(target)) continue;
        setDraft(target, value);
      }
      setDraft(filtersField, r.filters);
      sn.data().skippedQueues = r.skippedQueues ?? [];
      refreshBar();
      rerender();
      const note = hadInstance ? " The instance was left as it is." : "";
      banner(`Import: ${r.added} added, ${r.replaced} overwritten, ${r.kept} left as they are, ${r.skipped} not importable (listed under Filters).${note} Review, then Save.`);
    });
    const exp = el("button", { type: "button", text: "Export Ticket Monitor config..." });
    exp.addEventListener("click", async () => {
      const values = Object.fromEntries(allFields().filter((f) => f.path.startsWith("servicenow.")).map((f) => [f.path, current(f)]));
      const r = await sn.call("export-monitor", values);
      if (r.canceled) return;
      msg.textContent = r.message ?? "";
      for (const [path, message] of Object.entries(r.errors ?? {})) showError(path, message);
    });
    const skipped = el("div", { class: "skipped" });
    const queues = sn.data().skippedQueues ?? [];
    if (queues.length > 0) {
      skipped.append(el("p", { class: "note", text: `${queues.length} queue${queues.length === 1 ? " was" : "s were"} not imported:` }));
      for (const q of queues) {
        const fix = el("button", { type: "button", text: "Add as filter" });
        fix.addEventListener("click", () => {
          const f = allFields().find((x) => x.path === "servicenow.filters");
          setDraft(f, [...(current(f) ?? []), { name: q.name, table: "incident", query: "" }]);
          sn.data().skippedQueues = queues.filter((x) => x !== q);
          refreshBar();
          rerender();
        });
        skipped.append(el("p", { class: "help skipped-item", text: `${q.name}: ${q.reason}. ` }, fix));
      }
    }
    return el("div", { class: "actions-row" }, imp, el("label", { class: "inline" }, overwrite, document.createTextNode("Overwrite queues with the same name")), exp, msg, skipped);
  }

  widgets.section("servicenow", { header: monitorActions });
})();
