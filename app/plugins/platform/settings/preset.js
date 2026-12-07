"use strict";
// Teams II settings widget of the platform plugin (declared in its plugin.json settingsWidgets): the "Present as"
// preset picker above the user-agent fields. Its data (presets, preset) comes from settings/host.js.
(function () {
  const ui = window.teams2Ui;
  const widgets = window.teams2Widgets;
  const { el, setDraft, setDefault, refreshBar, rerender, allFields } = ui;
  const platform = ui.plugin("platform");

  // Picking a preset sets the user agent and the emulate toggle together; "Linux" resets both to their defaults.
  function choosePreset(id) {
    const data = platform.data();
    data.preset = id;
    const preset = data.presets.find((p) => p.id === id);
    if (id !== "custom") {
      for (const [path, value] of [["platform.chromeUserAgent", preset.ua], ["platform.emulateWindowsChromium", preset.emulate]]) {
        const field = allFields().find((f) => f.path === path);
        if (value === null) setDefault(field);
        else setDraft(field, value);
      }
    }
    refreshBar();
    rerender();
  }

  function presetRow(section) {
    const data = platform.data();
    const select = el("select", { id: "platform-preset" });
    for (const p of data.presets) select.append(el("option", { value: p.id, text: p.label }));
    select.value = data.preset;
    select.addEventListener("change", () => choosePreset(select.value));
    const restart = el("span", { class: "badge pending", text: "needs restart" });
    return el("div", { class: "field" }, el("div", { class: "row" }, el("label", { class: "name", htmlFor: "platform-preset", text: "Present as" }), select, restart), section.note ? el("p", { class: "note", text: section.note }) : null);
  }

  widgets.section("platform", {
    header: presetRow,
    // The custom fields only show for the "Custom" preset.
    groups: (section, groups) => (platform.data().preset === "custom" ? groups : []),
  });
})();
