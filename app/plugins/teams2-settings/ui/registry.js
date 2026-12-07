// Registry of settings widgets that built-in plugins ship for the Teams II settings window. A plugin lists
// renderer scripts in plugin.json (settingsWidgets: [{ path|widget|section|extra, script }]); each script, while it
// is being loaded, may register only what its entries declared. settings.js looks widgets up here and knows no
// plugin by name. Plain script in the settings window; also loadable from tests.
"use strict";

function createRegistry() {
  const fields = new Map(); // "path:<p>" or "widget:<name>" -> { render, wide }
  const sections = new Map(); // section id -> { header, footer, groups }
  const extras = new Map(); // group extra name -> render
  const changes = new Map(); // field path -> [callback]
  let declared = null; // Set of "kind:key" the script being loaded may register; null outside a load

  const need = (kind, key) => {
    if (declared === null || !declared.has(`${kind}:${key}`)) throw new Error(`settings widget ${kind} "${key}" is not declared in plugin.json`);
  };

  return {
    /** Start a script load: only these { kind, key } entries may be registered until end(). */
    begin(entries) {
      declared = new Set(entries.map((e) => `${e.kind}:${e.key}`));
    },
    end() {
      declared = null;
    },
    /** Draw the field at `path`. render(field, ui) returns a node; wide puts it under the label row. */
    field(path, render, { wide = false } = {}) {
      need("path", path);
      fields.set(`path:${path}`, { render, wide });
    },
    /** Draw every field whose schema widget is `name`. */
    widget(name, render, { wide = false } = {}) {
      need("widget", name);
      fields.set(`widget:${name}`, { render, wide });
    },
    /** Hooks of a section: header(section, ui) / footer(section, ui) return a node or null; groups(section, groups, ui) returns the groups to show. */
    section(id, hooks) {
      need("section", id);
      sections.set(id, hooks);
    },
    /** Draw the extra below a group whose schema says extra: <name>. render(group, ui) returns a node. */
    extra(name, render) {
      need("extra", name);
      extras.set(name, render);
    },
    /** Called with (field, value, ui) after the draft value of `path` changes. */
    onChange(path, callback) {
      need("path", path);
      changes.set(path, [...(changes.get(path) ?? []), callback]);
    },
    lookupField: (field) => fields.get(`path:${field.path}`) ?? fields.get(`widget:${field.widget}`) ?? null,
    lookupSection: (id) => sections.get(id) ?? null,
    lookupExtra: (name) => extras.get(name) ?? null,
    changed(field, value, ui) {
      for (const callback of changes.get(field.path) ?? []) callback(field, value, ui);
    },
  };
}

if (typeof module !== "undefined") module.exports = { createRegistry };
else window.teams2Widgets = createRegistry();
