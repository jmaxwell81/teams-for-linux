"use strict";
// Teams II settings widget of the servicenow plugin (declared in its plugin.json settingsWidgets). Registers through
// window.teams2Widgets; the page helpers come from window.teams2Ui.
(function () {
  const ui = window.teams2Ui;
  const widgets = window.teams2Widgets;
  const { el, current, setDraft, track, moveItem, parseList } = ui;

  const GROUP_SUGGESTIONS = ["business_service", "category", "subcategory", "assignment_group", "priority", "state", "cmdb_ci", "assigned_to", "caller_id", "location", "opened_by"];

  // One card per queue: a header row (drag handle, on/off, name, summary, move/duplicate/remove, expand) and,
  // when expanded, the queue's fields. The order of the cards is the order of servicenow.filters and of the panel's tiles.
  function filtersWidget(field) {
    const wrap = el("div", { class: "filters" });
    let rows = structuredClone(current(field) ?? []);
    const removed = []; // { row, at }: Undo until Save (a Save reloads the form)
    const expanded = new Set(); // row objects whose card is open
    let dragFrom = -1;
    const commit = () => setDraft(field, structuredClone(rows));
    const reorder = (from, to) => { rows = moveItem(rows, from, to); commit(); render(); };
    const datalist = el("datalist", { id: "sn-group-fields" });
    for (const name of GROUP_SUGGESTIONS) datalist.append(el("option", { value: name }));

    const button = (label, action, disabled = false, title = "") => {
      const b = el("button", { text: label, type: "button", disabled, title });
      b.addEventListener("click", action);
      return b;
    };

    const render = () => {
      wrap.replaceChildren(datalist);
      rows.forEach((row, i) => {
        const label = (key) => `Queue ${i + 1} ${key}`;
        const text = (key, placeholder) => {
          const input = el("input", { type: "text", spellcheck: false, value: row[key] ?? "", placeholder });
          input.setAttribute("aria-label", label(key));
          // Optional keys are removed when emptied; an empty query is legitimate (every row of the table).
          input.addEventListener("input", () => { if (input.value === "" && key !== "query") delete row[key]; else row[key] = input.value; commit(); updateSummary(); });
          return input;
        };
        const linkType = el("select");
        for (const t of ["count", "bookmark"]) linkType.append(el("option", { value: t, text: t === "count" ? "Count tickets" : "Bookmark (link only, not polled)" }));
        linkType.value = row.link_type ?? "count";
        linkType.setAttribute("aria-label", label("type"));
        linkType.addEventListener("change", () => { row.link_type = linkType.value; commit(); });
        const badge = el("input", { type: "checkbox", checked: row.badge !== false });
        badge.setAttribute("aria-label", label("in tab count"));
        badge.addEventListener("change", () => { if (badge.checked) delete row.badge; else row.badge = false; commit(); });
        const enabled = el("input", { type: "checkbox", checked: row.enabled !== false });
        enabled.setAttribute("aria-label", label("enabled"));
        enabled.addEventListener("change", () => { if (enabled.checked) delete row.enabled; else row.enabled = false; commit(); updateSummary(); });
        const fields = el("input", { type: "text", spellcheck: false, value: (row.fields ?? []).join(", "), placeholder: "Fields (empty = defaults)" });
        fields.setAttribute("aria-label", label("fields"));
        fields.addEventListener("input", () => { const list = parseList(fields.value); if (list.length) row.fields = list; else delete row.fields; commit(); });
        const level = (key, placeholder) => {
          const input = el("input", { type: "number", min: "0", step: "1", value: row.thresholds?.[key] ?? "", placeholder });
          input.setAttribute("aria-label", label(placeholder));
          input.addEventListener("input", () => {
            const t = { ...(row.thresholds ?? {}) };
            if (input.value === "") delete t[key]; else t[key] = Number(input.value);
            if (Object.keys(t).length) row.thresholds = t; else delete row.thresholds;
            commit();
          });
          return input;
        };

        // Tab alert: turn the edge tab a colour when this queue gets a new ticket, or holds at least N.
        const alertRow = () => {
          const a = row.alert ?? {};
          const when = el("select", {}, ...[["", "Tab alert: off"], ["new", "Tab alert: a new ticket arrives (until I open the panel)"], ["atLeast", "Tab alert: at least N tickets"], ["any", "Tab alert: any ticket"]].map(([v, t]) => el("option", { value: v, text: t })));
          when.value = a.when ?? "";
          when.setAttribute("aria-label", label("tab alert"));
          const at = el("input", { type: "number", min: "1", step: "1", value: a.at ?? "", placeholder: "N", hidden: a.when !== "atLeast" });
          const color = el("input", { type: "color", value: a.color ?? "#d03a3a", hidden: !a.when });
          const save = () => {
            if (!when.value) delete row.alert;
            else row.alert = { when: when.value, color: color.value, ...(when.value === "atLeast" ? { at: Number(at.value) || 1 } : {}) };
            at.hidden = when.value !== "atLeast"; color.hidden = !when.value;
            commit();
          };
          for (const n of [when, at, color]) n.addEventListener("change", save);
          return el("span", { class: "query" }, when, at, color);
        };

        // Group by: up to two fields; the queue then shows a counted list per value instead of its tickets.
        const groupBy = () => row.groupBy ?? [];
        const setGroupBy = (list) => { if (list.length) row.groupBy = list; else delete row.groupBy; commit(); render(); };
        const groupEditor = el("span", { class: "query groupby" }, el("span", { class: "gb-title", text: "Group by" }));
        groupBy().forEach((name, g) => {
          const input = el("input", { type: "text", spellcheck: false, value: name, placeholder: "field, e.g. business_service" });
          input.setAttribute("list", "sn-group-fields");
          input.setAttribute("aria-label", label(`group by ${g + 1}`));
          // Typing edits in place (no redraw, so focus stays); an emptied box is dropped when it loses focus.
          input.addEventListener("input", () => { row.groupBy = groupBy().map((x, k) => (k === g ? input.value.trim() : x)); commit(); updateSummary(); });
          input.addEventListener("change", () => setGroupBy(groupBy().filter((x) => x !== "")));
          groupEditor.append(input, button("Remove", () => setGroupBy(groupBy().filter((_, k) => k !== g)), false, "Remove this group-by field"));
        });
        if (groupBy().length < 2) groupEditor.append(button(groupBy().length ? "Add second" : "Add group by", () => setGroupBy([...groupBy(), ""]), false, "Group the tile's tickets by a field"));
        if (groupBy().length) groupEditor.append(button("None", () => setGroupBy([]), false, "Stop grouping: list the tickets again"));

        const summary = el("span", { class: "summary" });
        const updateSummary = () => {
          const g = (row.groupBy ?? []).filter(Boolean);
          const where = row.link_type === "bookmark" ? "bookmark" : row.table || "from address";
          summary.textContent = `${where} · ${g.length ? `${g.length} group-by: ${g.join(", ")}` : "no group-by"}${row.enabled === false ? " · off" : ""}`;
        };
        updateSummary();

        const open = expanded.has(row);
        const handle = el("span", { class: "drag", text: "⠿", title: "Drag to reorder", draggable: true });
        handle.setAttribute("aria-hidden", "true");
        const card = el("div", { class: "filter card" });
        handle.addEventListener("dragstart", (e) => { dragFrom = i; e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", String(i)); e.dataTransfer.setDragImage(card, 10, 10); });
        handle.addEventListener("dragend", () => { dragFrom = -1; card.classList.remove("over"); });
        card.addEventListener("dragover", (e) => { if (dragFrom >= 0) { e.preventDefault(); card.classList.add("over"); } });
        card.addEventListener("dragleave", () => card.classList.remove("over"));
        card.addEventListener("drop", (e) => { e.preventDefault(); const from = dragFrom; dragFrom = -1; if (from >= 0 && from !== i) reorder(from, i); });

        const name = text("name", "Name");
        const toggle = button(open ? "Hide" : "Edit", () => { if (open) expanded.delete(row); else expanded.add(row); render(); }, false, "Show or hide this queue's settings");
        toggle.setAttribute("aria-expanded", String(open));
        const duplicate = () => {
          const copy = structuredClone(row);
          delete copy.id;
          const taken = new Set(rows.map((r) => String(r.name).toLowerCase()));
          let n = 2, candidate = `${row.name} (copy)`;
          while (taken.has(candidate.toLowerCase())) candidate = `${row.name} (copy ${n++})`;
          copy.name = candidate;
          rows.splice(i + 1, 0, copy);
          expanded.add(copy);
          commit();
          render();
        };
        const remove = () => { removed.push({ row: rows.splice(i, 1)[0], at: i }); expanded.delete(row); commit(); render(); };
        const head = el("div", { class: "card-head" },
          handle,
          el("label", { class: "inline" }, enabled, document.createTextNode("On")),
          el("label", { class: "inline", title: "Count this queue in the number on the edge tab" }, badge, document.createTextNode("In tab count")),
          name, summary,
          el("span", { class: "actions" }, button("Up", () => reorder(i, i - 1), i === 0), button("Down", () => reorder(i, i + 1), i === rows.length - 1), button("Duplicate", duplicate), button("Remove", remove), toggle));
        card.append(head);
        if (open) {
          card.append(el("div", { class: "card-body" },
            text("table", "Table (optional when an address is set)"),
            el("span", { class: "query" }, text("url", "List address (url)")),
            el("span", { class: "query" }, text("jsonUri", "JSON address (jsonUri); the table and query are read from it")),
            el("span", { class: "query" }, linkType, text("id", "Id")),
            el("span", { class: "query" }, text("query", "Encoded query (optional when an address is set), e.g. active=true^priority=1")),
            groupEditor,
            alertRow(),
            el("span", { class: "query" }, fields),
            el("span", { class: "query levels" }, level("warn", "Yellow at"), level("critical", "Red at"))));
        }
        wrap.append(card);
      });
      const add = button("Add queue", () => { const row = { name: "", table: "incident", query: "" }; rows.push(row); expanded.add(row); commit(); render(); });
      wrap.append(add);
      if (removed.length > 0) {
        const last = removed.at(-1);
        const undo = el("button", { text: `Undo remove "${last.row.name || last.row.table}"${removed.length > 1 ? ` (${removed.length} removed)` : ""}`, type: "button" });
        undo.addEventListener("click", () => { const r = removed.pop(); rows.splice(Math.min(r.at, rows.length), 0, r.row); commit(); render(); });
        wrap.append(undo);
      }
    };
    render();
    track(field, wrap);
    return wrap;
  }

  widgets.widget("filters", filtersWidget, { wide: true });
})();
