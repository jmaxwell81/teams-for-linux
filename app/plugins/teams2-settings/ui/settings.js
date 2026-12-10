// Teams II settings page. Builds the form from the schema main sends (derived
// from app/config/options.js), keeps a draft of changed values only, and sends
// that draft to main, which validates it again before writing config.json.
"use strict";
/* global moveItem */
// teams2Widgets (registry.js) holds the widgets that plugins ship; see plugin.json settingsWidgets.

const api = window.teams2Settings;
const $ = (id) => document.getElementById(id);

let model = null; // { schema, values, pendingRestart, configFile, relaunchesOnSave }
let pristineData = "{}"; // the plugins' widget data as loaded, restored by Discard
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
  window.teams2Widgets.changed(field, value, window.teams2Ui); // plugin widgets that follow this field (e.g. a method switch)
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

// What a plugin's settings widget script gets (window.teams2Ui); `model` is read per use since a reload replaces it.
window.teams2Ui = {
  el, api, goto, rerender, fieldRow, moveItem, parseList, current, setDraft, track, banner, showError, refreshBar, allFields,
  get model() { return model; },
  setDefault(field) { draft[field.path] = null; },
  /** One plugin's side of the settings window: call its settings host, and read or edit its start-up data. */
  plugin: (id) => ({
    call: (name, payload) => api.widgetCall(id, name, payload),
    data: () => ((model.widgetData ??= {})[id] ??= {}),
  }),
};

// Load each plugin's widget scripts once, in order. A script may register only what plugin.json declared for it;
// one that fails to load leaves its fields on the plain widgets.
const loadedScripts = new Set();
async function loadWidgetScripts(scripts) {
  for (const item of scripts) {
    if (loadedScripts.has(item.src)) continue;
    loadedScripts.add(item.src);
    window.teams2Widgets.begin(item.entries);
    await new Promise((resolve) => {
      const node = el("script", { src: item.src });
      node.addEventListener("load", resolve);
      node.addEventListener("error", () => { console.error(`settings widget script of ${item.id} did not load`); resolve(); });
      document.head.append(node);
    });
    window.teams2Widgets.end();
  }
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

function parseList(text) {
  return text.split(",").map((x) => x.trim()).filter(Boolean);
}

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

// A saved screenshot region is chosen on a picture of the monitor (Choose region), not typed: shown as text here.
function regionWidget(field) {
  const r = current(field);
  const text = r && typeof r === "object" ? `${Math.round(r.width * 100)}% x ${Math.round(r.height * 100)}% of ${r.monitor === "teams" ? "the Teams monitor" : /^\d+$/.test(String(r.monitor)) ? `monitor ${r.monitor}` : r.monitor}` : "none chosen";
  return el("span", { class: "readonly", text });
}

function control(field) {
  const custom = window.teams2Widgets.lookupField(field);
  if (custom) return custom.render(field, window.teams2Ui);
  switch (field.widget) {
    case "toggle": return toggleWidget(field);
    case "select": return selectWidget(field);
    case "number": return numberWidget(field);
    case "days": return checksWidget(field, field.choices, true);
    case "multi": return checksWidget(field, field.choices, false);
    case "tags": return tagsWidget(field);
    case "color": return colorWidget(field);
    case "region": return regionWidget(field);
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
  const wide = window.teams2Widgets.lookupField(field)?.wide === true;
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

function goto(id) {
  if (id) document.getElementById(`s-${id}`)?.scrollIntoView({ block: "start" });
}

function allFields() {
  return [...model.schema, ...(model.pluginSections ?? [])].flatMap((s) => s.groups.flatMap((g) => g.fields));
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
  const hooks = window.teams2Widgets.lookupSection(section.id);
  const ui = window.teams2Ui;
  const header = hooks?.header?.(section, ui);
  if (header) card.append(header);
  for (const group of hooks?.groups ? hooks.groups(section, section.groups, ui) : section.groups) {
    const set = el("fieldset", {}, el("legend", { text: group.title }));
    for (const field of group.fields) set.append(fieldRow(field));
    const extra = group.extra ? window.teams2Widgets.lookupExtra(group.extra)?.(group, ui) : null;
    if (extra) set.append(extra);
    card.append(set);
  }
  const footer = hooks?.footer?.(section, ui);
  if (footer) card.append(footer);
  return card;
}

function rerender() {
  errorBoxes.clear();
  inputs.clear();
  const main = $("main");
  // plugins.js adds the Plugins card (installed plugins and their generated settings) after the core sections.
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
  pristineData = JSON.stringify(data.widgetData ?? {});
  model.widgetData = JSON.parse(pristineData);
  await loadWidgetScripts(data.widgets ?? []);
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
  model.widgetData = JSON.parse(pristineData);
  rerender();
  refreshBar();
  $("banner").className = "banner hidden";
});
api.onGoto(goto);
reload();
