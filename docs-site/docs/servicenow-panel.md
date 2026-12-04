# ServiceNow Panel

:::info Feature Status
Disabled by default. Turn it on with `servicenow.enabled`.
:::

A side panel docked on the right edge of the Teams window. Each of your ServiceNow filters is a tile with a live count, a colour that follows your thresholds, the change since the last poll with a small sparkline, and, when you expand it, the ticket list: number, short description, state, assignee, priority and age.

It is **read-only**: the panel only makes GET requests, and a test asserts nothing else can be sent. It never creates, changes or closes a ticket.

## Sign-in and secrets

Choose **Sign in** in the panel. A normal window opens on your instance, so single sign-on and multi-factor prompts work as they do in a browser. The cookies stay in their own session partition and the panel reuses them for its API calls. **No password or token is stored by this app, written to `config.json`, or logged.**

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
    "panel": { "shortcut": "CommandOrControl+Alt+S" }
  }
}
```

| Option | Default | Description |
|--------|---------|-------------|
| `servicenow.enabled` | `false` | Enable the panel |
| `servicenow.instance` | none | `https://<name>.service-now.com` (https only) |
| `servicenow.filters` | `[]` | `{ name, table, query, fields?, thresholds? }`. `query` is an encoded query |
| `servicenow.fields` | number, short_description, state, assigned_to, priority, opened_at | Fields for filters that set none. Dot-walked fields such as `caller.name` work |
| `servicenow.pollSec` | `300` | Seconds between polls (minimum 30) |
| `servicenow.maxTickets` | `25` | Tickets listed per filter (1-100); the count is always the real total |
| `servicenow.thresholds` | `{ warn: 5, critical: 10 }` | Counts at which a tile turns amber and red; a filter can override them |
| `servicenow.importFile` | none | Path to a ServiceNow ticket monitor config file (see below) |
| `servicenow.panel.shortcut` | none | Global shortcut that shows or hides the panel |
| `servicenow.panel.reserveSpace` | `true` | When pinned, shrink Teams by the panel's width instead of covering it |

## Importing the ticket monitor's config

Point `servicenow.importFile` at the existing `servicenow-ticket-monitor-config.json`. Its queues become filters: the table and encoded query are read from each queue's list URL (classic, JSONv2 and next-experience forms), `additionalFields` and `tableSpecificFields` become each filter's fields, `refreshInterval` (minutes) becomes `pollSec`, and the instance comes from `settings.domain`. Bookmark queues and queues without a list URL are skipped, and its colours are not imported (the panel follows the theme). A filter in `servicenow.filters` with the same name wins over the imported one. The file is read, never changed, and none of it is copied into the app's config.

## Pin, show, hide

- **Pinned** (the pin button, or **Pin ServiceNow panel** in the tray menu): always visible, across Teams navigation and meetings. The width and the pinned state are remembered.
- **Unpinned**: shown from the tray or app menu item **ServiceNow panel**, or the global shortcut, and hidden again when it loses focus or you press Escape.
- Drag the panel's left edge to resize it.

## Copy, insert and search

On every ticket: **Copy** (plain text `INC0000001 - short description (state, priority) <url>`, plus a rich link), **Markdown** (a Markdown link), **Insert** (puts the text into the Teams message box you were typing in, without sending it), **Search** (opens Teams' own search with the number pasted in, not submitted), **Open** (the ticket in your browser). On every tile: **Copy list**, **Copy table** (Markdown/tab-separated for spreadsheets) and **Insert list**.

The search box at the top finds ticket numbers and descriptions across every filter.

Keyboard: `/` search, arrows move, Enter or Right/Left expand a tile; on a ticket `c` copy, `m` Markdown, `i` insert, `s` search in Teams, `o` open; `Shift+C` on a tile copies its table; Escape closes.

## Behaviour when things go wrong

- Not signed in (or the session expired): the panel says so and offers **Sign in**.
- Instance unreachable: a clear message, and the polling slows down (up to 15 minutes) until it answers.
- The computer is idle or locked: polling pauses, and resumes when you are back.
- One filter with a bad query shows its own error and does not affect the others.
