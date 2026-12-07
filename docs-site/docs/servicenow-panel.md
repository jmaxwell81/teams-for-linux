# ServiceNow Panel

:::info Feature Status
Disabled by default. Turn it on with `servicenow.enabled`.
:::

The ServiceNow panel is the built-in reference [plugin](plugins.md#the-servicenow-plugin); its `servicenow.*` settings are unchanged.

A side panel docked on the right edge of the Teams window. Each of your ServiceNow filters is a tile with a live count, a colour that follows your thresholds, the change since the last poll with a small sparkline, and, when you expand it, the ticket list: number, short description, state, assignee, priority and age.

It is **read-only**: the panel only makes GET requests, and a test asserts nothing else can be sent. It never creates, changes or closes a ticket.

## Sign-in and secrets

`servicenow.auth.mode` picks how the panel signs in. Change it in **Teams II settings > ServiceNow panel > Sign-in**. The panel footer shows the active method, and the banner says **Sign in needed** or **Credentials rejected (HTTP 401)** with a button to the right place (the panel's Sign in for browser and OAuth, the settings window for basic).

| Mode | What it does | Use it when |
|------|--------------|-------------|
| `browser` (default) | **Sign in** in the panel opens a normal window on your instance. Session cookies stay in their own partition and are reused for API calls | Almost always. SSO and MFA work as in a browser |
| `oauth` | OAuth 2.0 authorization code with PKCE against an Application Registry entry you create. Tokens are stored encrypted and refreshed automatically | SSO or MFA accounts that should not depend on a browser session |
| `basic` | Sends `Authorization: Basic ...` built in memory for each request | Local ServiceNow accounts without SSO or MFA. SSO and MFA accounts usually cannot use it |

**Where secrets live.** The basic password, the OAuth client secret and the OAuth tokens are encrypted with Electron's `safeStorage` (the system keyring: KWallet or libsecret / GNOME Keyring) and written to `servicenow-*.enc` files in the app's user data folder with mode 600. They are never written to `config.json`, never sent through the settings window's load reply, and never logged. The form shows only "saved" and a **Clear** button after you save a secret. If no real keyring is available (Electron reports the `basic_text` backend, or encryption is unavailable) the app refuses to store anything and tells you to unlock or install a keyring, then restart. Nothing is stored in plain text as a fallback.

**Requests.** Every request is HTTPS to your instance's own host and a GET. The one exception is the OAuth token endpoint (`/oauth_token.do`), which is a POST to the same host. This is enforced in one place (`app/plugins/servicenow/guard.js`) and covered by tests. With basic or OAuth the app sends no cookies and does not follow redirects, so a credential cannot be carried to another host.

### Basic

Set the method to basic, type the username, save it, then type the password in the password field and press **Save**. **Test sign-in** makes one authenticated GET with the saved settings (save the form first). A 401 says "Credentials rejected (HTTP 401)"; a redirect to a login page means the instance wants SSO, so use OAuth or browser sign-in.

### OAuth: create the Application Registry entry

1. In ServiceNow open **System OAuth > Application Registry** and choose **New**.
2. Choose **Create an OAuth API endpoint for external clients**.
3. Give it a name, for example `Teams II panel`.
4. Set **Redirect URL** to exactly the value shown (read-only, with a Copy button) in the settings window: `http://127.0.0.1:47865/callback`. Nothing listens on that address; the sign-in window catches the redirect before it is sent.
5. Turn on **PKCE** if the form offers it (it is required on newer releases for public clients), and leave the client secret empty if you want a public client. If your instance requires a secret, enter it in the settings window; it is stored encrypted.
6. Scope: the default is `useraccount`. Add the scopes your instance requires for read access to the Table API if it limits them; set the same text in **Scope (OAuth)**.
7. Save the entry and copy its **Client ID** into **Client ID (OAuth)** in the settings window. Save the form.
8. Press **Sign in**. A window opens on your instance, so SSO and MFA work. After you approve, the window closes and the tokens are stored. **Sign out** deletes them. **Test sign-in** checks that a request works.

Access tokens are refreshed before they expire and once more after a 401. If the refresh token is refused, the panel asks you to sign in again.

## Configuration

Use placeholder names like these; put your own instance in your own `config.json`.

```json title="config.json"
{
  "servicenow": {
    "enabled": true,
    "instance": "https://example.service-now.com",
    "pollSec": 300,
    "thresholds": { "warn": 5, "critical": 10 },
    "filters": [
      { "name": "My open incidents", "table": "incident", "query": "active=true^assigned_to=javascript:gs.getUserID()", "fields": ["number", "short_description", "state", "assigned_to", "priority", "opened_at", "caller.name"] },
      { "name": "Critical queue", "table": "incident", "query": "active=true^priority=1", "thresholds": { "warn": 1, "critical": 3 } }
    ],
    "panel": { "shortcut": "Ctrl+Alt+S", "handle": true }
  }
}
```

| Option | Default | Description |
|--------|---------|-------------|
| `servicenow.enabled` | `false` | Enable the panel |
| `servicenow.instance` | none | `https://<name>.service-now.com` (https only) |
| `servicenow.filters` | `[]` | `{ name, table, query, fields?, thresholds?, groupBy? }`. `query` is an encoded query |
| `servicenow.fields` | number, short_description, state, assigned_to, priority, opened_at | Fields for filters that set none. Dot-walked fields such as `caller.name` work |
| `servicenow.pollSec` | `300` | Seconds between polls (minimum 30) |
| `servicenow.maxTickets` | `25` | Tickets listed per filter (1-100); the count is always the real total |
| `servicenow.thresholds` | `{ warn: 5, critical: 10 }` | Counts at which a tile turns amber and red; a filter can override them |
| `servicenow.importFile` | none | Path to a ServiceNow ticket monitor config file (see below) |
| `servicenow.auth.mode` | `browser` | `browser`, `basic` or `oauth` (see Sign-in and secrets) |
| `servicenow.auth.username` | none | Basic username |
| `servicenow.auth.oauth.clientId` / `.scope` | none / `useraccount` | OAuth client ID and scope |
| `servicenow.panel.shortcut` | `Ctrl+Alt+S` | Global shortcut that shows or hides the panel. Empty turns it off; it is skipped and logged when another Teams II feature or another application already uses it |
| `servicenow.panel.handle` | `true` | Edge handle on the right of the Teams window while the panel is closed. Applies at once |
| `servicenow.panel.openOnHover` | `false` | Also open the panel when the pointer rests on the handle. Applies at once |
| `servicenow.panel.reserveSpace` | `true` | When pinned, shrink Teams by the panel's width instead of covering it |

## Filters and the ticket monitor's config

Filters live in `servicenow.filters` in your Teams II `config.json`, which is the single source of truth. Each can carry `id`, `name`, `url`, `jsonUri` and `link_type` (the ticket monitor's queue keys) or an explicit `table` and `query`. What is polled comes from `table` and `query` when set, otherwise from `jsonUri`, otherwise from `url` (classic, JSONv2 and next-experience forms). `link_type: "bookmark"` keeps a link in the list without polling it. The settings window shows each queue as one compact card (drag handle, On/Off, name, a summary with its table and group-bys). Drag the handle or press Up/Down to reorder: the order is the order of `servicenow.filters` and of the tiles. **Edit** opens the card (table, addresses, query, fields, thresholds, group by), **Duplicate** copies it, and **Remove** can be undone until you press Save.

## Group by

Set `groupBy` on a queue (up to two field names, e.g. `["business_service"]` or `["business_service", "category"]`; any table) and its tile stops listing tickets. Expanded, it shows one row per distinct value, such as `Payroll - 12`, biggest first, with an **Open all** link per row and one on the tile. With two fields each row is one combination (`Payroll / Network`). Click a row to see its tickets (the same rows as an ungrouped tile, up to `maxTickets`); that is a second request, made when you open the row and read again after each poll while it stays open.

Counts come from the read-only Stats API (`GET /api/now/stats/<table>?sysparm_group_by=...&sysparm_count=true`), so they cover every ticket, not just the first `maxTickets`. The tile count is the sum of its groups. **Open all** opens `<instance>/<table>_list.do?sysparm_query=<queue query>^<field>=<value>` in the browser, using the stored value (the sys_id for a reference field). The Stats API needs read access to the table, like the Table API. Grouped queues are not covered by the panel search or Copy list.

If `servicenow.importFile` is set and `servicenow.filters` is empty, the queues are copied into `servicenow.filters` once at startup (with a log line), together with the file's refresh interval, colours, extra fields, per-table fields and debug flag where your config has no value of its own, and the file is not read at runtime again. The file's `settings.domain` never replaces an instance that is already set. After that, `importFile` is only the path the **Import from Ticket Monitor config** button opens. Import merges by name: new queues are added and existing ones are left alone unless you tick **Overwrite queues with the same name**. A queue that cannot be used is listed under Filters with its reason (no url or jsonUri, not https, another host than your instance, not a `*_list.do` list, over the 40 queue limit), with an **Add as filter** button to fix it by hand. The file is read, never changed.

## Pin, show, hide

While the panel is closed an **edge handle** (a slim tab on the right of the Teams window, "SN" until the first poll) shows the total count in the worst tile colour, or `!` when a sign-in is needed. Click it to open the panel unpinned; it never appears in meeting pop-out or picture-in-picture windows. `Ctrl+Alt+S` toggles the panel from the keyboard, and **Plugins > ServiceNow panel > Show panel** is on the tray icon's menu (a left click on the tray icon is unchanged). Turn the handle off with `servicenow.panel.handle`.

- **Pinned** (the pin button, or **Plugins > ServiceNow panel > Pin panel**): always visible, across Teams navigation and meetings. The width and the pinned state are remembered.
- **Unpinned**: shown from the tray or app menu item **Plugins > ServiceNow panel > Show panel**, or the global shortcut, and hidden again when it loses focus or you press Escape.
- Drag the panel's left edge to resize it.

## Copy, insert and search

On every ticket: **Copy** (plain text `INC0000001 - short description (state, priority) <url>`, plus a rich link), **Markdown** (a Markdown link), **Insert** (puts the text into the Teams message box you were typing in, without sending it), **Search** (opens Teams' own search with the number pasted in, not submitted), **Open** (the ticket in your browser). On every tile: **Copy list**, **Copy table** (Markdown/tab-separated for spreadsheets) and **Insert list**.

The search box at the top finds ticket numbers and descriptions across every filter.

Keyboard: `/` search, arrows move, Enter or Right/Left expand a tile; on a ticket `c` copy, `m` Markdown, `i` insert, `s` search in Teams, `o` open; `Shift+C` on a tile copies its table; Escape closes.

## Behaviour when things go wrong

- Not signed in (or the session expired, or a redirect to the login page): the panel says **Sign in needed** and offers **Sign in**; with basic it offers **Open sign-in settings**. Rejected credentials say **Credentials rejected (HTTP 401)**. A redirect to a login page is never reported as the instance being down.
- Instance unreachable: a clear message, and the polling slows down (up to 15 minutes) until it answers.
- The computer is idle or locked: polling pauses, and resumes when you are back.
- One filter with a bad query shows its own error and does not affect the others.
