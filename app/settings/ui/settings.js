// Teams II settings page. Builds the form from the schema main sends (derived
// from app/config/options.js), keeps a draft of changed values only, and sends
// that draft to main, which validates it again before writing config.json.
"use strict";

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
  select.addEventListener("change", () => setDraft(field, field.choices[Number(select.value)]));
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

function filtersWidget(field) {
  const wrap = el("div", { class: "filters" });
  let rows = structuredClone(current(field) ?? []);
  const commit = () => setDraft(field, structuredClone(rows));
  const render = () => {
    wrap.replaceChildren();
    rows.forEach((row, i) => {
      const bind = (key, placeholder, cls) => {
        const input = el("input", { type: "text", class: cls ?? "", spellcheck: false, value: row[key] ?? "", placeholder });
        input.setAttribute("aria-label", `Filter ${i + 1} ${key}`);
        input.addEventListener("input", () => {
          row[key] = input.value;
          commit();
        });
        return input;
      };
      const remove = el("button", { text: "Remove", type: "button" });
      remove.addEventListener("click", () => {
        rows.splice(i, 1);
        commit();
        render();
      });
      wrap.append(el("div", { class: "filter" }, bind("name", "Name"), bind("table", "Table, e.g. incident"), remove, bind("query", "Encoded query, e.g. active=true^priority=1", "query")));
    });
    const add = el("button", { text: "Add filter", type: "button" });
    add.addEventListener("click", () => {
      rows.push({ name: "", table: "incident", query: "" });
      commit();
      render();
    });
    wrap.append(add);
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
  const wide = field.widget === "filters";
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

function allFields() {
  return model.schema.flatMap((s) => s.groups.flatMap((g) => g.fields));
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
  for (const group of section.groups) {
    if (section.preset && platformPreset !== "custom") break;
    const set = el("fieldset", {}, el("legend", { text: group.title }));
    for (const field of group.fields) set.append(fieldRow(field));
    card.append(set);
  }
  return card;
}

function rerender() {
  errorBoxes.clear();
  inputs.clear();
  const main = $("main");
  main.replaceChildren(...model.schema.map(sectionCard));
  const nav = $("nav");
  nav.replaceChildren(...model.schema.map((s) => el("a", { href: `#s-${s.id}`, text: s.title })));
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
  await reload();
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
reload();
