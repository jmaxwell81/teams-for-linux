// Teams II settings page. Builds the form from the schema main sends (derived
// from app/config/options.js), keeps a draft of changed values only, and sends
// that draft to main, which validates it again before writing config.json.
"use strict";
/* global moveItem */

const api = window.teams2Settings;
const $ = (id) => document.getElementById(id);

let model = null; // { schema, values, pendingRestart, configFile, relaunchesOnSave }
let platformPreset = "linux"; // UI state of the platform preset dropdown
let draft = {}; // path -> new value (null = back to the default)
const errorBoxes = new Map(); // path -> element
const inputs = new Map(); // path -> element(s) to flag as invalid

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = v;
    else if (k in node) node[k] = v;
    else node.setAttribute(k, v);
  }
  for (const c of children) if (c) node.append(c);
  return node;
}

const current = (field) => (Object.hasOwn(draft, field.path) ? (draft[field.path] === null ? field.default ?? null : draft[field.path]) : model.values[field.path]);

function setDraft(field, value) {
  const saved = model.values[field.path];
  if (value !== null && JSON.stringify(value) === JSON.stringify(saved)) delete draft[field.path];
  else draft[field.path] = value;
  clearError(field.path);
  refreshBar();
}

function clearError(path) {
  const box = errorBoxes.get(path);
  if (box) box.textContent = "";
  for (const i of inputs.get(path) ?? []) i.classList.remove("invalid");
}

function showError(path, message) {
  const box = errorBoxes.get(path);
  if (box) box.textContent = message;
  for (const i of inputs.get(path) ?? []) i.classList.add("invalid");
}

function track(field, ...nodes) {
  inputs.set(field.path, nodes);
}

// ---- widgets -------------------------------------------------------------

function toggleWidget(field) {
  const box = el("input", { type: "checkbox", checked: current(field) === true });
  box.setAttribute("aria-label", field.label);
  box.addEventListener("change", () => setDraft(field, box.checked));
  return el("span", { class: "switch" }, box, el("span", { class: "track" }));
}

function selectWidget(field) {
  const select = el("select");
  field.choices.forEach((choice, i) => {
    select.append(el("option", { value: String(i), text: field.choiceLabels?.[i] ?? String(choice) }));
  });
  select.value = String(Math.max(0, field.choices.indexOf(current(field))));
  select.addEventListener("change", () => {
    setDraft(field, field.choices[Number(select.value)]);
    if (field.path === "servicenow.auth.mode") rerender(); // shows the fields of the chosen method
  });
  track(field, select);
  return select;
}

function numberWidget(field) {
  const input = el("input", { type: "number", step: field.integer ? "1" : "any" });
  if (field.min !== undefined) input.min = String(field.min);
  if (field.max !== undefined) input.max = String(field.max);
  input.value = current(field) ?? "";
  input.addEventListener("input", () => setDraft(field, input.value === "" ? "" : Number(input.value)));
  track(field, input);
  return input;
}

function textWidget(field) {
  const input = el("input", { type: "text", spellcheck: false, value: current(field) ?? "" });
  input.addEventListener("input", () => setDraft(field, input.value));
  track(field, input);
  return input;
}

function checksWidget(field, items, isDays) {
  const selected = new Set(current(field) ?? []);
  const wrap = el("div", { class: "checks", role: "group", "aria-label": field.label });
  const boxes = items.map((item) => {
    const value = isDays ? item.value : item;
    const box = el("input", { type: "checkbox", checked: selected.has(value) });
    box.addEventListener("change", () => {
      const chosen = items.filter((_, i) => boxes[i].checked).map((it) => (isDays ? it.value : it));
      setDraft(field, chosen);
    });
    wrap.append(el("label", {}, box, document.createTextNode(isDays ? item.label : item)));
    return box;
  });
  track(field, wrap);
  return wrap;
}

const parseList = (text) => text.split(",").map((x) => x.trim()).filter(Boolean);

function tagsWidget(field) {
  const input = el("input", { type: "text", spellcheck: false, value: (current(field) ?? []).join(", "), placeholder: "caller_id, category" });
  input.addEventListener("input", () => setDraft(field, parseList(input.value)));
  track(field, input);
  return input;
}

function colorWidget(field) {
  const input = el("input", { type: "text", spellcheck: false, value: current(field) ?? "", placeholder: "#rrggbb, empty = theme" });
  input.addEventListener("input", () => setDraft(field, input.value.trim()));
  track(field, input);
  return input;
}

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
    const r = await api.testInstance(input.value);
    result.textContent = r.message;
    result.className = r.ok ? "help ok" : "help bad";
    test.disabled = false;
  });
  track(field, input);
  return el("span", { class: "instance" }, input, test, result);
}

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

function control(field) {
  switch (field.widget) {
    case "toggle": return toggleWidget(field);
    case "select": return selectWidget(field);
    case "number": return numberWidget(field);
    case "days": return checksWidget(field, field.choices, true);
    case "multi": return checksWidget(field, field.choices, false);
    case "filters": return filtersWidget(field);
    case "tags": return tagsWidget(field);
    case "tablefields": return tableFieldsWidget(field);
    case "color": return colorWidget(field);
    case "instance": return instanceWidget(field);
    default: return textWidget(field);
  }
}

// ---- layout --------------------------------------------------------------

function badge(field) {
  if (field.apply === "live") return el("span", { class: "badge live", text: "applies now", title: "Takes effect as soon as you save" });
  const pending = model.pendingRestart.includes(field.path);
  return el("span", { class: pending ? "badge pending" : "badge", text: pending ? "restart pending" : "needs restart", title: "Read at startup; takes effect after a restart" });
}

function fieldRow(field) {
  const id = `f-${field.path}`;
  const widget = control(field);
  const wide = ["filters", "tablefields", "instance"].includes(field.widget);
  const name = el("label", { class: "name", text: field.label, htmlFor: id });
  widget.id = id;
  const reset = el("button", { class: "link", type: "button", text: "Default", title: `Reset to ${JSON.stringify(field.default ?? "")}` });
  reset.addEventListener("click", () => {
    draft[field.path] = null;
    refreshBar();
    rerender();
  });
  const row = el("div", { class: "row" }, name, wide ? null : widget, el("span", {}, badge(field), field.default === undefined ? null : reset));
  const err = el("p", { class: "err", role: "alert" });
  errorBoxes.set(field.path, err);
  return el("div", { class: "field" }, row, wide ? widget : null, el("p", { class: "help", text: field.describe }), field.note ? el("p", { class: "note", text: field.note }) : null, err);
}

function monitorActions() {
  const msg = el("span", { class: "muted", role: "status" });
  const overwrite = el("input", { type: "checkbox" });
  const imp = el("button", { type: "button", text: "Import from Ticket Monitor config..." });
  imp.addEventListener("click", async () => {
    const filtersField = allFields().find((f) => f.path === "servicenow.filters");
    const r = await api.importMonitor({ current: current(filtersField) ?? [], overwrite: overwrite.checked });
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
    model.skippedQueues = r.skippedQueues ?? [];
    refreshBar();
    rerender();
    const note = hadInstance ? " The instance was left as it is." : "";
    banner(`Import: ${r.added} added, ${r.replaced} overwritten, ${r.kept} left as they are, ${r.skipped} not importable (listed under Filters).${note} Review, then Save.`);
  });
  const exp = el("button", { type: "button", text: "Export Ticket Monitor config..." });
  exp.addEventListener("click", async () => {
    const values = Object.fromEntries(allFields().filter((f) => f.path.startsWith("servicenow.")).map((f) => [f.path, current(f)]));
    const r = await api.exportMonitor(values);
    if (r.canceled) return;
    msg.textContent = r.message ?? "";
    for (const [path, message] of Object.entries(r.errors ?? {})) showError(path, message);
  });
  const skipped = el("div", { class: "skipped" });
  const queues = model.skippedQueues ?? [];
  if (queues.length > 0) {
    skipped.append(el("p", { class: "note", text: `${queues.length} queue${queues.length === 1 ? " was" : "s were"} not imported:` }));
    for (const q of queues) {
      const fix = el("button", { type: "button", text: "Add as filter" });
      fix.addEventListener("click", () => {
        const f = allFields().find((x) => x.path === "servicenow.filters");
        setDraft(f, [...(current(f) ?? []), { name: q.name, table: "incident", query: "" }]);
        model.skippedQueues = queues.filter((x) => x !== q);
        refreshBar();
        rerender();
      });
      skipped.append(el("p", { class: "help skipped-item", text: `${q.name}: ${q.reason}. ` }, fix));
    }
  }
  return el("div", { class: "actions-row" }, imp, el("label", { class: "inline" }, overwrite, document.createTextNode("Overwrite queues with the same name")), exp, msg, skipped);
}

function goto(id) {
  if (id) document.getElementById(`s-${id}`)?.scrollIntoView({ block: "start" });
}

function allFields() {
  return [...model.schema, ...(model.pluginSections ?? [])].flatMap((s) => s.groups.flatMap((g) => g.fields));
}

// Picking a preset sets the user agent and the emulate toggle together; "Linux" resets both to their defaults.
function choosePreset(id) {
  platformPreset = id;
  const preset = model.presets.find((p) => p.id === id);
  if (id !== "custom") {
    for (const [path, value] of [["platform.chromeUserAgent", preset.ua], ["platform.emulateWindowsChromium", preset.emulate]]) {
      const field = allFields().find((f) => f.path === path);
      if (value === null) draft[path] = null;
      else setDraft(field, value);
    }
  }
  refreshBar();
  rerender();
}

function presetRow(section) {
  const select = el("select", { id: "platform-preset" });
  for (const p of model.presets) select.append(el("option", { value: p.id, text: p.label }));
  select.value = platformPreset;
  select.addEventListener("change", () => choosePreset(select.value));
  const restart = el("span", { class: "badge pending", text: "needs restart" });
  return el("div", { class: "field" }, el("div", { class: "row" }, el("label", { class: "name", htmlFor: "platform-preset", text: "Present as" }), select, restart), section.note ? el("p", { class: "note", text: section.note }) : null);
}

// Basic and OAuth credentials. Secrets are write-only: typed here, sent once to the main process, then the field is
// emptied and only "saved" and a Clear button remain. They are never part of the draft or the config file.
function authPanel() {
  const modeField = allFields().find((f) => f.path === "servicenow.auth.mode");
  const mode = current(modeField);
  const box = el("div", { class: "auth" });
  if (mode === "browser") {
    box.append(el("p", { class: "help", text: "Sign-in happens in the panel's own window (the Sign in button on the panel). Nothing is stored here." }));
    return box;
  }
  const result = el("p", { class: "help", role: "status" });
  const say = (r) => { result.textContent = r.message ?? ""; result.className = r.ok ? "help ok" : "help bad"; };
  const note = (text) => box.append(el("p", { class: "help", text }));
  const secretRow = (label, name, savedKey, status, refresh) => {
    const input = el("input", { type: "password", autocomplete: "off", spellcheck: false, placeholder: status[savedKey] ? "saved (type to replace)" : "" });
    input.setAttribute("aria-label", label);
    const save = el("button", { type: "button", text: "Save" });
    save.addEventListener("click", async () => {
      if (input.value === "") return;
      const r = await api.setSecret(name, input.value);
      input.value = "";
      say(r);
      if (r.status) refresh(r.status);
    });
    const clear = el("button", { type: "button", text: "Clear", disabled: !status[savedKey] });
    clear.addEventListener("click", async () => { const r = await api.clearSecret(name); say(r); if (r.status) refresh(r.status); });
    return el("div", { class: "secret-row" }, el("label", { text: `${label}${status[savedKey] ? " (saved)" : ""}` }), input, save, clear);
  };
  const draw = (status) => {
    box.replaceChildren();
    if (!status.storage.ok) box.append(el("p", { class: "err", text: status.storage.message }));
    if (mode === "basic") {
      note("Basic sends the username and password with every request. SSO and MFA accounts usually cannot use it; use OAuth or browser sign-in for those. The password is stored encrypted by the system keyring, never in config.json.");
      box.append(secretRow("Password", "password", "passwordSaved", status, draw));
    } else {
      note("Create an Application Registry entry in ServiceNow (see the docs) and register this redirect URI. Nothing listens on it; the sign-in window catches it.");
      const uri = el("input", { type: "text", readOnly: true, value: status.redirectUri });
      uri.setAttribute("aria-label", "Redirect URI");
      const copy = el("button", { type: "button", text: "Copy" });
      copy.addEventListener("click", () => { uri.select(); navigator.clipboard?.writeText(status.redirectUri).catch(() => {}); });
      box.append(el("div", { class: "secret-row" }, el("label", { text: "Redirect URI" }), uri, copy));
      box.append(secretRow("Client secret (optional)", "clientSecret", "clientSecretSaved", status, draw));
      const signIn = el("button", { type: "button", text: "Sign in" });
      signIn.addEventListener("click", async () => { signIn.disabled = true; say({ ok: true, message: "Waiting for the sign-in window..." }); const r = await api.oauthSignIn(); say(r); if (r.status) draw(r.status); signIn.disabled = false; });
      const signOut = el("button", { type: "button", text: "Sign out", disabled: !status.signedIn });
      signOut.addEventListener("click", async () => { const r = await api.oauthSignOut(); say(r); if (r.status) draw(r.status); });
      box.append(el("div", { class: "actions-row" }, el("span", { class: "muted", text: status.signedIn ? "Signed in." : "Not signed in." }), signIn, signOut));
    }
    const test = el("button", { type: "button", text: "Test sign-in" });
    test.addEventListener("click", async () => { test.disabled = true; say({ ok: true, message: "Testing..." }); say(await api.testAuth()); test.disabled = false; });
    box.append(el("div", { class: "actions-row" }, test), result);
    note("Sign in and Test sign-in use the saved settings: press Save first after changing the instance, method or client ID.");
  };
  api.authStatus().then((status) => { if (status?.ok) draw(status); else box.append(el("p", { class: "err", text: "Credentials are not available." })); });
  return box;
}

function sectionCard(section) {
  const card = el("section", { class: "card", id: `s-${section.id}` });
  const head = el("header", {}, el("h2", { text: section.title }));
  if (section.toggle) {
    const wrap = el("span", {}, document.createTextNode(`${section.toggle.label} `), toggleWidget(section.toggle), badge(section.toggle));
    errorBoxes.set(section.toggle.path, el("span"));
    head.append(wrap);
  }
  card.append(head);
  if (section.toggle?.note) card.append(el("p", { class: "note", text: section.toggle.note }));
  if (section.preset) card.append(presetRow(section));
  if (section.id === "servicenow") card.append(monitorActions());
  for (const group of section.groups) {
    if (section.preset && platformPreset !== "custom") break;
    const set = el("fieldset", {}, el("legend", { text: group.title }));
    for (const field of group.fields) set.append(fieldRow(field));
    if (group.extra === "auth") set.append(authPanel());
    card.append(set);
  }
  return card;
}

function rerender() {
  errorBoxes.clear();
  inputs.clear();
  const main = $("main");
  // plugins.js adds the Plugins card (installed plugins and their generated settings) after the core sections.
  window.teams2Ui = { el, api, goto, rerender, fieldRow, model };
  const plugins = typeof window.pluginsCard === "function" ? window.pluginsCard() : null;
  main.replaceChildren(...model.schema.map(sectionCard), ...(plugins ? [plugins] : []));
  const nav = $("nav");
  nav.replaceChildren(...model.schema.map((s) => el("a", { href: `#s-${s.id}`, text: s.title })), ...(plugins ? [el("a", { href: "#s-plugins", text: "Plugins" })] : []));
  $("file-note").textContent = `Saved to ${model.configFile}. Other keys in the file are left alone.` +
    (model.relaunchesOnSave ? " watchConfigFile is on, so the app relaunches after every save." : "");
}

function refreshBar() {
  const n = Object.keys(draft).length;
  $("save").disabled = n === 0;
  $("discard").disabled = n === 0;
  $("dirty").textContent = n === 0 ? "" : `${n} unsaved change${n === 1 ? "" : "s"}`;
}

function banner(text, { error = false, restart = false } = {}) {
  const box = $("banner");
  box.className = error ? "banner error" : "banner";
  box.replaceChildren(document.createTextNode(text));
  if (restart) {
    const button = el("button", { text: "Restart now", type: "button", class: "primary" });
    button.addEventListener("click", () => api.restart());
    box.append(button);
  }
}

async function reload() {
  const data = await api.load();
  if (!data || data.error) {
    banner(data?.error ?? "Could not read the settings.", { error: true });
    return false;
  }
  model = data;
  platformPreset = data.preset;
  draft = {};
  rerender();
  refreshBar();
  goto(data.section);
  return true;
}

async function save() {
  const result = await api.save(draft);
  if (!result.ok) {
    for (const [path, message] of Object.entries(result.errors)) {
      if (path === "") banner(message, { error: true });
      else showError(path, message);
    }
    const first = document.querySelector(".invalid");
    first?.scrollIntoView({ block: "center" });
    if (!result.errors[""]) banner("Some values need fixing; nothing was saved.", { error: true });
    return;
  }
  const parts = [];
  if (result.live.length) parts.push(`${result.live.length} applied now`);
  if (result.restart.length) parts.push(`${result.restart.length} need a restart`);
  const text = parts.length ? `Saved: ${parts.join(", ")}.` : "Nothing changed.";
  const relaunching = result.relaunching ? " The app is relaunching because watchConfigFile is on." : "";
  await api.onGoto(goto);
reload();
  banner(text + relaunching, { restart: model.pendingRestart.length > 0 });
}

$("save").addEventListener("click", save);
$("discard").addEventListener("click", () => {
  draft = {};
  platformPreset = model.preset;
  rerender();
  refreshBar();
  $("banner").className = "banner hidden";
});
api.onGoto(goto);
reload();
