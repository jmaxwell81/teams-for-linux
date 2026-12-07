"use strict";
// Teams II settings widget of the servicenow plugin (declared in its plugin.json settingsWidgets). Registers through
// window.teams2Widgets; the page helpers come from window.teams2Ui.
(function () {
  const ui = window.teams2Ui;
  const widgets = window.teams2Widgets;
  const { el, current, rerender, allFields } = ui;
  const sn = ui.plugin("servicenow");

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
        const r = await sn.call("secret-set", { name, value: input.value });
        input.value = "";
        say(r);
        if (r.status) refresh(r.status);
      });
      const clear = el("button", { type: "button", text: "Clear", disabled: !status[savedKey] });
      clear.addEventListener("click", async () => { const r = await sn.call("secret-clear", name); say(r); if (r.status) refresh(r.status); });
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
        signIn.addEventListener("click", async () => { signIn.disabled = true; say({ ok: true, message: "Waiting for the sign-in window..." }); const r = await sn.call("oauth-signin"); say(r); if (r.status) draw(r.status); signIn.disabled = false; });
        const signOut = el("button", { type: "button", text: "Sign out", disabled: !status.signedIn });
        signOut.addEventListener("click", async () => { const r = await sn.call("oauth-signout"); say(r); if (r.status) draw(r.status); });
        box.append(el("div", { class: "actions-row" }, el("span", { class: "muted", text: status.signedIn ? "Signed in." : "Not signed in." }), signIn, signOut));
      }
      const test = el("button", { type: "button", text: "Test sign-in" });
      test.addEventListener("click", async () => { test.disabled = true; say({ ok: true, message: "Testing..." }); say(await sn.call("test-auth")); test.disabled = false; });
      box.append(el("div", { class: "actions-row" }, test), result);
      note("Sign in and Test sign-in use the saved settings: press Save first after changing the instance, method or client ID.");
    };
    sn.call("auth-status").then((status) => { if (status?.ok) draw(status); else box.append(el("p", { class: "err", text: "Credentials are not available." })); });
    return box;
  }

  widgets.extra("auth", authPanel);
  // Choosing another sign-in method shows that method's fields.
  widgets.onChange("servicenow.auth.mode", () => rerender());
})();
