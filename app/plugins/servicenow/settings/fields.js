"use strict";
// Teams II settings widget of the servicenow plugin (declared in its plugin.json settingsWidgets). Registers through
// window.teams2Widgets; the page helpers come from window.teams2Ui.
(function () {
  const ui = window.teams2Ui;
  const widgets = window.teams2Widgets;
  const { el, current, setDraft, track, parseList } = ui;
  const sn = ui.plugin("servicenow");

  function tableFieldsWidget(field) {
    const wrap = el("div", { class: "filters" });
    let rows = Object.entries(current(field) ?? {}).map(([table, fields]) => ({ table, fields: fields.join(", ") }));
    const commit = () => setDraft(field, Object.fromEntries(rows.filter((r) => r.table !== "").map((r) => [r.table, parseList(r.fields)])));
    const render = () => {
      wrap.replaceChildren();
      rows.forEach((row, i) => {
        const table = el("input", { type: "text", spellcheck: false, value: row.table, placeholder: "Table, e.g. incident" });
        table.setAttribute("aria-label", `Table ${i + 1}`);
        table.addEventListener("input", () => { row.table = table.value.trim(); commit(); });
        const fields = el("input", { type: "text", spellcheck: false, value: row.fields, placeholder: "caller_id, category" });
        fields.setAttribute("aria-label", `Fields for table ${i + 1}`);
        fields.addEventListener("input", () => { row.fields = fields.value; commit(); });
        const remove = el("button", { text: "Remove", type: "button" });
        remove.addEventListener("click", () => { rows.splice(i, 1); commit(); render(); });
        wrap.append(el("div", { class: "filter two" }, table, remove, fields));
      });
      const add = el("button", { text: "Add table", type: "button" });
      add.addEventListener("click", () => { rows.push({ table: "", fields: "" }); render(); });
      wrap.append(add);
    };
    render();
    track(field, wrap);
    return wrap;
  }

  function instanceWidget(field) {
    const input = el("input", { type: "text", spellcheck: false, value: current(field) ?? "", placeholder: "https://yourcompany.service-now.com" });
    input.addEventListener("input", () => setDraft(field, input.value));
    const result = el("p", { class: "help", role: "status" });
    const test = el("button", { text: "Test connection", type: "button" });
    test.addEventListener("click", async () => {
      test.disabled = true;
      result.textContent = "Testing...";
      const r = await sn.call("test-instance", input.value);
      result.textContent = r.message;
      result.className = r.ok ? "help ok" : "help bad";
      test.disabled = false;
    });
    track(field, input);
    return el("span", { class: "instance" }, input, test, result);
  }

  widgets.widget("tablefields", tableFieldsWidget, { wide: true });
  widgets.widget("instance", instanceWidget, { wide: true });
})();
