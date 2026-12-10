# Plugins

:::info Feature Status
Teams II fork feature. Plugins are managed in **Teams II settings > Plugins** or with `--plugin`. Nothing from a third-party plugin runs until you enable it and accept its permissions.
:::

A plugin is a folder that adds a feature to Teams II: a docked side panel, a tray entry, a settings section, a small DOM tool in the Teams page. The ServiceNow panel is the reference plugin (`app/plugins/servicenow/`). `app/plugins/clock/` is a second, tiny one.

## Read this first: what a plugin can do

- **A plugin's `main` code is trusted code.** It runs inside the Teams II main process with your user's rights. The permission model below limits what the plugin can do *through the API it is handed* (`ctx`), but a plugin that calls `require("node:child_process")` itself is not stopped. Isolating it in a `utilityProcess` was considered and left out (see [Why not a utilityProcess](#why-not-a-utilityprocess)). Installing a plugin means running its code. The install prompt says so, and you should only install plugins whose source you have read or whose author you trust.
- **A plugin's UI page is sandboxed.** It runs in its own `WebContentsView` with context isolation, no Node, a strict CSP and a preload that exposes only `window.plugin`. A plugin that ships *only* a `ui` page (no `main`) is therefore genuinely limited to the permissions you grant.
- **A plugin's `renderer` tool runs inside the Teams page.** It sees what the Teams page sees (messages, tokens held by the page). It needs the `renderer.inject` permission and the install prompt calls that out.
- **Built-in plugins** (shipped in `app/plugins/`) are part of the app and are granted what they declare.

## Contract at a glance

1. A plugin is a folder with a `plugin.json` at its root. Nothing else is read before the manifest validates.
2. `apiVersion` is an integer. This app supports `1`. A plugin with another value is listed with an error and never loaded.
3. `id` is `^[a-z][a-z0-9-]{1,31}$`, unique across built-in and user plugins. A user plugin cannot reuse a built-in id.
4. Entry points are relative paths inside the folder: `main` (main process), `ui` (panel page), `renderer` (page tool). All optional.
5. `permissions[]` names what the plugin needs. They are shown at install and enable, stored as granted in `plugins.<id>.granted`, and enforced at the `ctx` layer. A new permission in an update asks again.
6. `options` declares settings in the same shape as `app/config/options.js` leaf fields. They live under `plugins.<id>.*` and get a generated section in Teams II settings.
7. `main` exports `activate(ctx)` and optionally `deactivate()`. A throw in either is caught, logged and shown on that plugin only.
8. UI pages talk to their own `main` over `window.plugin.invoke(name, payload)`, carried on the channel `plugin:<id>:<name>`, which passes through the existing IPC allow-list and a sender check.
9. Built-in plugin locations: `app/plugins/<id>/`. User plugins: `<userData>/plugins/<id>/` (`~/.config/teams-ii/plugins/<id>/` here).
10. A built-in plugin may declare `configNamespace` to keep its keys outside `plugins.*` (ServiceNow keeps `servicenow.*`, the recorder `recorder.*`, keep-alive `keepAlive.*`, reminders `reminders.*`).
11. The permissions `cli` and `core` are refused in the manifest of any plugin that is not built in.

## plugin.json

```json
{
  "id": "clock",
  "name": "Clock",
  "version": "1.0.0",
  "apiVersion": 1,
  "description": "A docked clock panel.",
  "author": "Your Name",
  "license": "MIT",
  "main": "main.js",
  "ui": "panel.html",
  "renderer": null,
  "permissions": ["ui.panel", "ui.tray", "storage"],
  "network": [],
  "networkPost": [],
  "options": {
    "format24h": { "type": "boolean", "default": true, "describe": "Show 24-hour time.", "applyMode": "live" }
  }
}
```

| Field | Rules |
|---|---|
| `id`, `name`, `version`, `apiVersion`, `description` | required. `version` is `x.y.z`. `name` up to 60 characters, `description` up to 300. |
| `author`, `license` | required text (the license is shown at install). |
| `main`, `ui`, `renderer` | relative POSIX path, no `..`, no leading `/`, no backslash, must be a file inside the folder (symlinks that leave the folder are refused). `main` and `renderer` end in `.js`, `ui` in `.html`. |
| `permissions` | subset of the list below. Unknown names fail validation. |
| `network` | exact `https` hostnames (no wildcards, no ports, no IP literals). Needed when `permissions` has `network`. |
| `networkPost` | `[{ "host", "reason" }]`. The host must also be in `network`. `reason` (10 to 200 characters) is shown to the user. |
| `options` | map of key to `{type, default, describe, choices?, applyMode?, ui?}`. `type` is `boolean`, `number`, `string`; `choices` is a list of values of that type. `applyMode` is `live` or `restart` (default `restart`). `ui` may carry `min`, `max`, `integer`, `label`, `note`, and `widget` (one of `toggle`, `number`, `select`, `text`, `url`, `shortcut`, `color`). The keys `enabled` and `granted` are reserved. |
| `configNamespace` | built-in plugins only. A dotted config root such as `servicenow`. Its options are defined in `options.js`, not in the manifest, and `enabled` is `<namespace>.enabled`. A user plugin that sets it fails validation. |

Unknown top-level keys are ignored with a warning, so newer manifests degrade.

## Permissions

| Permission | Grants | Enforced where |
|---|---|---|
| `network` | `ctx.http.get` to the hosts in `network` | `ctx.http` (one function checks scheme, host, method) |
| `network` + `networkPost` | `ctx.http.post` to the hosts listed there only | same |
| `secrets` | `ctx.secrets.get/set/delete`, namespaced per plugin | `ctx.secrets` |
| `storage` | `ctx.storage.dir`: a folder of its own, `<userData>/plugin-data/<id>/` (use `node:fs` inside it) | `ctx.storage` |
| `notifications` | `ctx.ui.notify` | `ctx.ui` |
| `ui.panel` | `ctx.ui.panel(...)`: the docked side panel and its edge handle and badge | `ctx.ui` |
| `ui.tray` | `ctx.ui.menuItem(...)` under Plugins > your name (app menu and tray), `ctx.ui.statusLine(...)`, `ctx.ui.refreshMenu()` | `ctx.ui` |
| `state.read` | `ctx.state.read(pluginId, key)`: the state another plugin reported (reporting your own needs no permission) | `ctx.state` |
| `ui.contextMenu` | `ctx.ui.contextMenuItem(...)`: an entry in the right-click menu of the Teams page | `ctx.ui` |
| `cli` | `ctx.cli.flag(...)`: your own command-line flag. **Built-in plugins only.** | manifest validation, `ctx` |
| `core` | `ctx.core`: the window, the config object, settings save, main-process IPC, other plugins' api. **Built-in plugins only.** | manifest validation, `ctx` |
| `teams.paste` | `ctx.teams.paste(text)`: put text in the compose box, never send | `ctx.teams` |
| `teams.search` | `ctx.teams.search(text)`: open Teams search with text, never submit | `ctx.teams` |
| `teams.focus` | `ctx.teams.focus()` | `ctx.teams` |
| `renderer.inject` | load the `renderer` entry into the Teams page | the loader |

`ctx.log`, `ctx.config` and `ctx.ui.settingsSection` need no permission.

A denied call throws a `PermissionError` naming the permission, and the denial is logged (`[plugin:<id>] denied <call>`). The plugin keeps running; its caller decides what to do with the error.

**Grants.** Required permissions are turned into tokens: `network`, `network:api.example.com`, `networkPost:api.example.com`, `secrets`, and so on. `plugins.<id>.granted` is the list of tokens the user accepted. A plugin is activated only when every required token is granted. An update that adds a token (a new host, a new permission) leaves the plugin disabled with state "needs approval" until the user accepts again. Removing a permission needs no prompt.

**Config.** Only Teams II settings and the plugin manager write `plugins.<id>.granted`. A plugin cannot read or write it, and the settings form never offers it as a field.

## Lifecycle

1. **Discover.** On start the loader lists `app/plugins/*` and `<userData>/plugins/*`. A folder without `plugin.json`, or a symlink, is skipped.
2. **Validate.** Manifest checks run on parsed JSON only. A plugin that fails is recorded with its errors and *nothing from it is `require`d or loaded*.
3. **Decide.** A plugin is activated when it is enabled (`plugins.<id>.enabled`, or `<namespace>.enabled` for an alias) and fully granted (built-ins count as granted). `plugins.safeMode: true` skips all user plugins.
4. **Activate.** In discovery order (built-ins first, then user plugins sorted by id) the loader builds a `ctx` and calls `activate(ctx)`. The call is awaited with a 10 second limit. If it throws or times out the plugin is marked `error`, everything it registered through `ctx` is torn down, and the next plugin starts normally.
5. **Run.** Config changes under the plugin's namespace call the `ctx.config.subscribe` callbacks. Disabling a plugin in settings deactivates it at once; enabling activates it at once.
6. **Deactivate.** `deactivate()` is called (errors caught) in reverse order on quit and on disable. Then the loader disposes what `ctx` handed out: panel views, menu items, shortcuts, IPC handlers, timers created with `ctx.setInterval`.

## ctx (handed to `main`)

```js
exports.activate = async (ctx) => {
  ctx.id, ctx.manifest, ctx.log.info("...");              // ctx.log: debug|info|warn|error, prefixed [plugin:<id>]
  ctx.config.get("format24h");                            // reads plugins.<id>.format24h (or <namespace>.<key>)
  ctx.config.subscribe((changedKeys) => {});              // returns an unsubscribe function
  ctx.storage.dir;                                        // <userData>/plugin-data/<id>/, created on first use
  await ctx.secrets.set("token", "...");                  // safeStorage; refuses when the backend is basic_text
  const res = await ctx.http.get("https://api.example.com/x");   // { status, ok, headers, text(), json() }
  ctx.handle("get-state", async (payload) => ({}));       // answers window.plugin.invoke("get-state") from this plugin's UI only
  const panel = ctx.ui.panel({ title, shortcut, handle: true });  // docked panel; see below
  ctx.ui.menuItem({ label, click });                      // Plugins > <name>; see "Menu items" below
  ctx.ui.contextMenuItem({ label, click, visible });      // right-click menu of the Teams page (ui.contextMenu)
  ctx.ui.refreshMenu();                                   // rebuild the app and tray menus now
  ctx.ui.text("rec", { text: "Recording", state: "critical" });  // generic status text; see "Status text and states" below
  ctx.ui.statusLine("Recording", "rec");                  // thin wrapper: a tray tooltip line with no state; "" removes it
  ctx.ui.settingsSection({ title });                      // settings section from manifest.options (automatic; only needed to rename)
  ctx.ui.notify({ title, body });                         // the app's notification path
  ctx.ui.badge("3");                                      // text on the panel's edge handle
  await ctx.teams.paste("text");                          // never sends
  ctx.setInterval(fn, ms);                                // cleared on deactivate
};
```

- **`ctx.secrets`** is a thin wrapper over the same safeStorage logic as `app/plugins/servicenow/secrets.js`: it refuses to store anything when `getSelectedStorageBackend()` is `basic_text` or encryption is unavailable. Files live in `<userData>/plugin-secrets/<id>/<name>.enc` (a folder per plugin, so ids and names cannot collide into one file). Names match `^[A-Za-z0-9_-]{1,40}$`.
- **`ctx.http`** has one choke point, `checkRequest(manifest, granted, url, method)` in `app/plugins/http.js`, called before every request. It requires: the `network` grant, an `https:` URL, no credentials in the URL, port 443 or none, a host that is exactly one of the granted hosts, method `GET`, or `POST` only for a granted `networkPost` host. Redirects are followed manually and each hop is checked again. Response bodies are capped at 5 MB. The transport is `net.fetch` (the app's network stack, so proxy settings apply).
- **`ctx.ui.panel(opts)`** returns `{show, hide, toggle, setPinned, isVisible, send(event, data), setBadge(text)}`. It reuses `app/plugins/panelHost.js`, the pin, width, edge handle, shortcut and space-reservation behaviour that the ServiceNow panel used to carry itself. The shortcut is a default; the user can change it (`plugins.<id>.shortcut`, generated). A shortcut that another Teams II feature holds is skipped with a warning, same as ServiceNow.
- **`ctx.teams`** acts only on the Teams page's `webContents`. `paste` puts text on the clipboard, pastes, and restores the clipboard; it does not press Enter. `search` opens Teams search with the text pasted, not submitted.

## Status text and states

A plugin can show a short text and say what state it is in. Both are optional and need no manifest key (the tray and menu rows need `ui.tray`).

```js
ctx.state.define({ syncing: { label: "Syncing", color: "#3b82f6" } });   // your own state; built in: ok, info, warn, critical, idle, off
ctx.state.set("sync", "ok", { text: "Up to date" });                      // report a state; get(key), onChange(fn)
ctx.ui.text("tickets", { text: "12 tickets", short: "12", state: "warn", show: ["tray", "menu", "tab"] });
ctx.ui.text("tickets", { text: "" });                                      // removes it
const other = ctx.state.read("recorder", "status");                       // { state, text } or null; needs the state.read permission
```

`ctx.ui.text(key, { text, short?, state?, color?, show? })` is one entry that the app draws in up to three places:

- `tray`: a line in the tray tooltip, the state glyph then the text.
- `menu`: a read-only row at the top of Plugins > <your name>.
- `tab`: the edge handle of your panel shows `short` (or `text`), first 4 characters, in the state's colour (or `color`, `#rrggbb`). Only an entry that lists `tab` drives the tab, so a plugin picks which text does. Panels you did not create with `ctx.ui.panel` can follow with `ctx.ui.onTab(fn)`.

`show` defaults to `["tray", "menu"]`. A user can switch each place off with a `statusText` option (`{ tray, menu, tab }`, all on by default); the built-in plugins have it in their settings section, and a plugin of your own can declare an option of that name. Text is stripped of HTML and cut to 200 characters, state names match `^[a-z][a-z0-9_-]{0,31}$`, a plugin may define up to 16, and colours must be `#rrggbb`. A state's text and name are what other plugins read; the glyph and colour are only for drawing.

## Menu items

Everything a plugin puts in the app menu or the tray lives in one submenu, **Plugins > <plugin name>**. The app has no per-plugin menu code: `appMenu.buildPluginsMenu` renders whatever `PluginManager.menuGroups()` returns.

```js
ctx.ui.menuItem({
  type: "checkbox",                      // "normal" (default) | "checkbox" | "separator"
  label: () => (rec.on ? "Stop" : "Start"),   // text, or a function read each time the menu is built
  checked: () => rec.on,                 // boolean or function (checkbox only)
  enabled: true,                         // boolean or function
  visible: () => rec.ready,              // boolean or function; false leaves the entry out
  click: () => rec.toggle(),             // required unless there is a submenu
  // submenu: [ ...same items, up to 3 levels and 30 per level... ],
});
```

Any other key (`accelerator`, `role`, `icon`, ...) is refused with an error, labels are cut at 80 characters, and a function that throws falls back to a default and logs a warning. `ctx.ui.refreshMenu()` (and every `menuItem` add or remove) rebuilds the menus; call it whenever state that a label or `checked` function reads changes. `ctx.ui.contextMenuItem` takes the same item shape for the right-click menu; use `visible` to show it only when it applies.

A **built-in** plugin also gets two generic entries from the framework, after its own: an **Enabled** switch and **<name> settings...**. A switched-off built-in plugin shows only those two, so it can be turned back on from the menu.

## Command-line flags (built-in plugins)

`ctx.cli.flag(name, handler, { status })` (permission `cli`) handles `--<name> <value>` or `--<name>=<value>` on the running instance's command line or a second launch's. `status()` text is mirrored to `<userData>/plugin-cli-<name>.txt` so `--<name> status` can be answered by the second launch, which exits at once. The app itself only parses `--plugin`.

## Built-in only: config fragments, page-side tools, always-on

Three more `plugin.json` keys exist for built-in plugins (user plugins are refused them):

- `config`: a module (for example `configFragment.js`) exporting `{ order?, options?, extend?, settings? }`.
  `options` adds top-level option definitions (the shape of `app/config/options.js`, nested groups included) and `extend`
  adds nested keys to an existing core option (`{ media: { default, fields } }`). `settings` carries `sections`, `limits`
  (per-field widget, range, label) and `livePaths` for the Teams II settings window. `app/plugins/builtinConfig.js` merges
  all fragments into `options.js` and `settings/schema.js`, so no core file names a feature's options. Config paths keep
  their names (`recorder.*`, `keepAlive.*`, `media.microphone.*`).
- `rendererTools`: page-side modules (`["renderer/tool.js"]`) loaded by the Teams page preload. A tool exports
  `init(config, ipc)`; `ipc` has `send`, `invoke`, `on`, `removeListener` and accepts only `plugin:<id>:*` channels.
  A tool may export `phase = "early"` to run before the app's own tools (it then sits under their `getUserMedia` wrappers).
- `alwaysOn`: no `enabled` switch; the plugin is part of the app's config (platform presets, microphone).

## IPC channels of plugins

Any channel named `plugin:<id>:<name>` (lowercase, digits, dashes) is allowed by `app/security/ipcValidator.js` while plugin
`<id>` is active; nothing is listed per feature. A `<name>` that starts with `local-` is callable only from the app's own
local pages (never a Teams page). Handlers still check their sender. The page-side tool list is fetched over the fixed
channel `plugin-renderer:tools`, answered only to the Teams window.

Not yet generic: a plugin cannot add widgets to the Teams II settings window. The ServiceNow queue cards, the filters
editor, sign-in buttons and the platform preset picker are rendered by `app/plugins/teams2-settings/ui/settings.js` by widget name.

## Built-in features that are plugins

| Plugin id | Name | Namespace | Menu (Plugins >) | Flags |
|---|---|---|---|---|
| `recorder` | Meeting recorder | `recorder.*` | Start/Stop recording, Live transcript panel, Meeting recordings..., Archive this chat or Cancel chat archive | `--archive-chat today\|week\|all` |
| `servicenow` | ServiceNow panel | `servicenow.*` | Show panel, Panel visible, Pin panel | none |
| `keepalive` | Keep-alive | `keepAlive.*` | On/off switch, On for 30 minutes, 1 hour, 2 hours | `--keep-alive on\|off\|toggle\|status\|45m` |
| `reminders` | Reminders | `reminders.*` | Silence reminders (while one is repeating) | none |
| `appbus` | AppBus | `appbus.*` | status rows only (peers, invalid rules) | none |
| `mcp` | MCP server | `mcp.*` | Copy MCP token | none |
| `clock` | Clock | `plugins.clock.*` | Clock panel | none |

Their config keys did not change, so an existing `config.json` works as is. Switching `<namespace>.enabled` in settings or from the Enabled entry activates or deactivates the plugin at once: the recorder removes its shortcut, IPC handlers, panels, timers and tray lines, keep-alive stops its timer, reminders removes its listeners. A built-in plugin that declares `core` gets `ctx.core` with the live config root, the window and Teams getters, `stateFile(name)`, `openSettings(section)`, `saveSettings(changes)`, `reservedShortcuts()` and `claimShortcuts(fn)`, `api(pluginId)` (what another plugin's `activate()` returned), `ipc.on/handle` and `appEvents.on` (all removed on deactivate). The channel names of `ctx.core.ipc` must also be in the static allow-list in `app/security/ipcValidator.js`.

The recorder's renderer half (`app/browser/tools/captionRecorder.js`, `chatArchiver.js`, `chatSaveButton.js`, `audioRecorder.js`) is loaded into the Teams page by `app/browser/preload.js` and talks to the plugin over the `recorder:*` channels. While the plugin is off nothing listens on them and the tools stay inert: the caption and audio tools check `recorder.enabled`, and the Save chat button greys itself out.

## UI pages and `window.plugin`

The `ui` file is served from a per-plugin session over a private scheme, `plugin://<id>/<file>`, by a protocol handler that:

- resolves the path inside the plugin folder only (no `..`, no symlink escape, regular files only),
- adds the header `Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
- and the session cancels every request that is not `plugin://<id>/...`.

So a panel page cannot load remote scripts, cannot call out with `fetch`, and cannot navigate away. Inline script and style are not allowed. The view uses `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`.

The preload (`app/plugins/ui/preload.js`) exposes only:

```js
window.plugin = {
  id,                                     // string
  invoke(name, payload) -> Promise,       // to the plugin's main side, channel plugin:<id>:<name>
  on(event, fn) / off(event, fn),         // events sent with panel.send(event, data)
  theme,                                  // { dark, accent, fg, bg } at load; the "theme" event fires on change
  panel: { hide(), setPinned(bool), setWidth(px) },
};
```

`name` must match `^[a-z][a-z0-9-]{0,40}$`. Payloads are JSON-cloned and run through the existing `sanitizePayload`. A plugin with no `main` has nothing to invoke, so its page is display only.

**IPC allow-list.** `ctx.handle(name)` registers `plugin:<id>:<name>` in `allowedChannels` (through `registerPluginChannel` in `app/security/ipcValidator.js`) and on `ipcMain.handle`. `ipcSecurity.js` already checks every handler against that list. The handler additionally requires `event.sender` to be the web contents of that plugin's own panel, so plugin A's page cannot call plugin B's handlers even by guessing the channel. Channels are removed from the list on deactivate. The built-in ServiceNow plugin keeps its older fixed `servicenow:*` channels, which are already in the static list.

## Options and settings

`options` entries are turned into settings fields by `app/plugins/teams2-settings/schema.js` (`describeField` accepts them as `plugins.<id>.<key>`), so the form, validation, defaults and "live / restart" behaviour are the ones the rest of Teams II settings use. Each plugin gets a card in the Plugins tab, and its enable switch is `plugins.<id>.enabled`. Values are written to `config.json` through the same atomic `saveChanges`. No plugin option is a secret; use `ctx.secrets`.

`config.json` shape:

```json
{ "plugins": { "safeMode": false, "clock": { "enabled": true, "format24h": true, "granted": ["ui.panel", "ui.tray", "storage"] } } }
```

## Installing, updating, removing

From **Teams II settings > Plugins**: Install from folder, from a `.zip`, or from a URL. From the command line (no prompt, so installs land *disabled*):

```
teams-for-linux --plugin list
teams-for-linux --plugin install <folder | .zip | https://... | git https://...>
teams-for-linux --plugin enable <id>      # only if every permission is already granted
teams-for-linux --plugin disable <id>
teams-for-linux --plugin remove <id>
```

Sources:

- **Folder**: copied (regular files only; symlinks refused) after the manifest validates.
- **.zip**: read by `app/plugins/zip.js`, a small reader over `node:zlib`. Entries with absolute paths, `..`, backslashes, drive letters, symlink attributes or encryption are refused; total size (50 MB), entry count (2000) and per-entry expansion ratio are capped; the manifest may sit at the archive root or in a single top-level folder. Nothing is executed.
- **URL**: `https://` only. A URL ending in `.zip` is downloaded with `net.fetch` (size cap 50 MB) and treated as a zip. Any other URL, or one prefixed with `git `, is cloned with `git clone --depth 1 --no-tags -c core.hooksPath=/dev/null -c protocol.allow=never -c protocol.https.allow=always -- <url> <tempdir>` through `execFile` (an argument array, never a shell string, so the URL cannot be interpolated into a command). The `.git` folder is deleted before validation. No script or hook from the repository runs.
- **Checksum**: a zip may sit beside `<name>.zip.sha256` (or carry `plugin.sha256` at its root in `sha256sum` format listing the other files). If one is present, a mismatch refuses the install. A missing checksum is allowed and noted in the prompt.

An install is staged in a temp folder, validated, and only then moved to `<userData>/plugins/<id>/`. If that id is already installed, it is an **update** (the old folder is kept until the move succeeds, and it is the same prompt with a "new permissions" list). **Remove** deletes the folder and the `plugins.<id>` block of `config.json`, and asks whether to keep the plugin's data (`<userData>/plugin-data/<id>/`) and secrets or delete them.

### Packaging a plugin

```
node scripts/plugin-pack.js <folder> [out.zip]
```

Validates the manifest with the app's own validator, zips the files (skipping `.git`, `node_modules`), and writes `<out>.zip.sha256`.

## Security notes

- Validation is data-only: the manifest is parsed as JSON and every path is resolved with `realpath` and checked to stay inside the plugin folder before anything is `require`d.
- `main` is `require`d from the plugin folder with Node's normal loader. See the trust statement at the top.
- A plugin cannot widen its own permissions: grants live in `config.json`, written only by the settings window and the manager.
- CLI arguments reach the app through the single-instance channel, which any local process can use. For that reason the CLI cannot grant permissions or enable a plugin that is not already fully granted.
- Logs never carry option values, secrets or URLs with query strings (`[plugin:<id>]` lines name the call and the permission only).
- `plugins.safeMode: true` starts the app without any user plugin, as a recovery switch for a plugin that misbehaves.

### Why not a utilityProcess

A `utilityProcess` would stop a plugin from reaching Electron and Node APIs only if it also ran without `require("node:*")`, which Electron cannot do (the utility process is a normal Node process). The permission system would then be advisory in both places, and a process boundary adds a message bridge for every `ctx` call, a crash-restart story, and a second place `ctx.ui` must be proxied from. It cannot be tested without launching the app, which was out of scope here. The honest model is therefore: third-party `main` code is trusted. The boundary that *is* enforced is the UI page. If a stronger sandbox is needed later, the `ctx` surface is deliberately small and serialisable so that a utilityProcess bridge can implement the same interface.

## Authoring guide

Copy-paste example: a plugin with a docked panel that shows the time, remembers whether it is 24-hour, and adds a tray entry. Put these four files in `~/.config/teams-ii/plugins/hello-clock/` and enable it under Teams II settings > Plugins.

`plugin.json`

```json
{
  "id": "hello-clock",
  "name": "Hello clock",
  "version": "1.0.0",
  "apiVersion": 1,
  "description": "A docked clock.",
  "author": "You",
  "license": "MIT",
  "main": "main.js",
  "ui": "panel.html",
  "permissions": ["ui.panel", "ui.tray"],
  "options": {
    "format24h": { "type": "boolean", "default": true, "describe": "Show 24-hour time.", "applyMode": "live" }
  }
}
```

`main.js`

```js
exports.activate = (ctx) => {
  const panel = ctx.ui.panel({ title: "Hello clock", shortcut: "Ctrl+Alt+H", handle: true });
  const state = () => ({ now: Date.now(), format24h: ctx.config.get("format24h") !== false });
  ctx.handle("get-state", state);
  ctx.setInterval(() => { panel.send("state", state()); panel.setBadge(new Date().toTimeString().slice(0, 5)); }, 1000);
  ctx.config.subscribe(() => panel.send("state", state()));
  ctx.ui.menuItem({ label: "Hello clock", click: () => panel.toggle() });
};
```

`panel.html`

```html
<!doctype html>
<meta charset="utf-8">
<link rel="stylesheet" href="panel.css">
<h1 id="t">--:--</h1>
<script src="panel.js"></script>
```

`panel.js` (and a `panel.css` of your choosing)

```js
const show = (s) => {
  document.getElementById("t").textContent = new Date(s.now).toLocaleTimeString([], { hour12: !s.format24h });
};
window.plugin.on("state", show);
window.plugin.invoke("get-state").then(show);
```

Rules of thumb: keep `main` small, put work behind `ctx` calls so a denied permission fails loudly, never put a secret in `options`, give every `network` host a reason you could defend to a reviewer, and test with `node --test` by calling `activate` with a fake ctx (see the clock test in `tests/unit/pluginManager.test.js`).

## The ServiceNow plugin

`app/plugins/servicenow/` is the reference plugin: its `plugin.json` sets `"configNamespace": "servicenow"`, so `servicenow.enabled` is its switch and every `servicenow.*` key, the settings section, the migration (`servicenow.importFile` to `servicenow.filters`), the auth modes, the default shortcut, the edge handle and the tray entries keep their names and defaults. No config edit is needed.

What moved onto the framework:

- the docked panel, pin, width, edge handle, shortcut and space reservation: now `app/plugins/panelHost.js`, shared with every plugin;
- paste into the compose box and Teams search: now `app/plugins/teamsBridge.js` (the same code behind `ctx.teams`);
- activation, deactivation (it unregisters its IPC channels and stops polling), the menu entries and the `servicenow.panel.*` live reconfigure.

What stayed ServiceNow's own, on purpose:

- `guard.js` and the request path. The panel signs in with the instance's session cookies or OAuth, which `ctx.http` (cookie-less, hosts fixed in the manifest) cannot do, and the instance host is user data, not a manifest constant. Its guard is the same kind of choke point (https, the configured origin only, GET plus the one OAuth token POST) and has its own tests.
- `secrets.js` and `authService.js`: existing encrypted files (`servicenow-*.enc`) that users already have; moving them to `plugin-secrets/` would lose stored passwords.
- Its fixed `servicenow:*` IPC channels, which are in the static allow-list, and its own page and preload (`window.snPanel`). It does not use `window.plugin` or the `plugin://` protocol. It is a shipped file, loaded by `loadFile`, and a test pins its CSP.
- The bespoke settings widgets (filters editor, sign-in panel) in `app/plugins/teams2-settings/`, and the option definitions in `app/config/options.js`.
- The built-in plugin receives `ctx.core` (permission `core`: config file path, the window getters, `openSettings`). User plugins never do. Its credentials service now lives in `app/plugins/servicenow/authFactory.js`, shared with the settings window.

## Where the code is

| Part | File |
|---|---|
| Manifest validation, permission tokens | `app/plugins/manifest.js`, `app/plugins/permissions.js` |
| Loader and lifecycle | `app/plugins/manager.js` |
| `ctx` and its enforcement | `app/plugins/context.js`, `http.js`, `secrets.js`, `errors.js` |
| Panel host (pin, handle, shortcut) | `app/plugins/panelHost.js`, `app/plugins/handle.js` |
| Plugin page: preload, `plugin://` protocol and CSP, generic handle | `app/plugins/ui/` |
| Install, zip, checksum, remove | `app/plugins/service.js`, `installer.js`, `zip.js`, `scripts/plugin-pack.js` |
| Wiring to Electron | `app/plugins/index.js` |
| Plugins tab and its IPC | `app/plugins/teams2-settings/ui/plugins.js`, `app/plugins/teams2-settings/pluginsIpc.js`, `pluginSections` in `app/plugins/teams2-settings/schema.js` |
| IPC allow-list | `registerPluginChannel` in `app/security/ipcValidator.js` |
| CLI | `app/cliCommands.js`, `app/index.js` |
| Menu items and validation | `app/plugins/menu.js` |
| CLI status mirror | `app/plugins/cliStatus.js` |
| Reference plugins | `app/plugins/servicenow/`, `app/plugins/clock/`, `app/plugins/recorder/`, `app/plugins/keepalive/`, `app/plugins/reminders/` |
| Tests | `tests/unit/plugin*.test.js` |

## Not verified in a running app

Unit tests cover validation, permissions, install, lifecycle, config and the pure parts of the protocol handler. These need a real Electron session and have not been exercised: the `plugin://` protocol and its request filter, the panel docking and edge handle of a third-party plugin, the Plugins tab rendering, renderer injection into Teams, and `--plugin list` through a second launch.
