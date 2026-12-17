# AppBus and MCP

AppBus lets Teams II and your other desktop apps (Outlook II, later ones) hand each other notifications and decide with local rules what to do with them. The `mcp` plugin gives an AI agent the same view and lets it edit those rules. The wire protocol, rule format and conformance vectors are in the [AppBus specification](development/appbus-spec.md).

## What happens by default

1. Every notification Teams raises (any `notifications.method`) becomes an event: `notification.message`, `notification.call`, `notification.calendar` or `notification.other`.
2. Your egress rules run on it. With no rule, it is forwarded to every connected app.
3. A notification that arrives from another app goes through your ingress rules. With no rule, it is shown as a desktop notification. Other event types (`calendar.event.current`, `recorder.*`) are never shown by the default; only a rule with `notify` shows them. The body starts with the sending app's name.

Nothing leaves the machine: nodes talk over a Unix socket in `$XDG_RUNTIME_DIR/appbus/` (a named pipe on Windows), only for your own OS user. There is no TCP listener and no broker. Notification text is never written to the log; the recent-event list the MCP tools read lives in memory only.

## Recorder events and calendar linking

With `recorder.publishToBus` on (the default), the meeting recorder publishes `recorder.recording.started`, `recorder.recording.ended`, `recorder.summary.ready` (with `actionItems` when the summary lists them) and `recorder.summary.failed`, so Outlook II and other apps can react. They carry titles, participant names and action items, never transcript text, and go only to apps on this machine. They raise no notification by default. To get a desktop notification when a summary is ready, enable the `recorder-summary-ready` rule in `appbus-rules.json` (new rules files contain it switched off; in an existing file, copy it from the [spec](development/appbus-spec.md), section 7). The recorder and AppBus talk through a small in-process emitter, so either can be off without affecting the other.

When Outlook II publishes `calendar.event.current`, a recording that starts during that event and whose Teams meeting name is empty, generic or starts with `Call with` is titled with the event's subject. A real meeting name always wins.

## Settings

```json title="Example Configuration"
{
  "appbus": {
    "enabled": true,
    "publishNotifications": true,
    "recentEvents": 500,
    "defaultIngress": "notify",
    "defaultEgress": "forward:*"
  },
  "mcp": { "enabled": true, "port": 47893, "allowWrites": true }
}
```

See [configuration](configuration-generated.md) for every field. `defaultIngress` and `defaultEgress` only seed `appbus-rules.json` when it is created. After that the file's own `defaults` apply. To stop sharing Teams notifications with other apps, set `appbus.publishNotifications` to `false` or add an egress rule that drops `notification.*`.

## Chat commands from Outlook II

Outlook II can ask Teams II to message a colleague with a `command.teams.chat` event, data `{ "to": "a@b.com", "text": "...", "url": "https://...", "send": false }`. Teams II opens the 1:1 chat through the Teams deep link (`/l/chat/0/0?users=...&message=...`) so the text lands in the compose box. With `send: true` it then clicks Send; otherwise you read the text and press Enter. A `url` is appended to the text on its own line.

The MCP tool `teams_message_user` uses the same code, so the same checks, limits and send step apply to both. It is off by default. Set `appbus.allowChatCommands` to `true` to accept it. Even then an event is dropped (and logged without its text) unless its origin is exactly `outlook-ii`, `to` is a valid email, `text` is 1 to 2000 characters, `url` starts with `https://`, and `send` is a boolean when present. At most 10 commands are accepted per hour, and the same recipient and text within 10 minutes is ignored. `command.*` events never raise a desktop notification by default. The Send button selector is a best guess that has not been checked against a live Teams client (`SEND_SELECTORS` in `app/plugins/appbus/chatCommand.js`); if it misses, the message stays in the compose box.

## The rules file

`appbus-rules.json` sits in the plugin data folder (`<userData>/plugin-data/appbus/`). Edit it by hand, from the MCP tools, or both. The file is watched, so a valid edit applies at once. A file that fails validation is ignored: the previous rules stay active and the Plugins menu shows a warning row. The error and its JSON pointers are in `bus_status`.

```json
{ "version": 12, "defaults": { "ingress": "notify", "egress": "forward:*" },
  "rules": [
    { "id": "mail-vip", "stage": "ingress", "priority": 10, "stop": true,
      "when": { "type": "notification.mail", "match": { "sender": { "regex": "(?i)boss@" } } },
      "then": [ { "set": { "urgency": "critical", "title": "VIP: {title}" } }, { "notify": {} } ] },
    { "id": "no-newsletters", "stage": "ingress", "priority": 20,
      "when": { "type": "notification.mail", "match": { "title": { "contains": "newsletter" } } },
      "then": [ { "drop": true } ] } ] }
```

Rules in short (the spec has the exact semantics):

| Part | Values |
|---|---|
| `stage` | `ingress` (events from other apps) or `egress` (events this app produces) |
| `when.type` | `notification.*`, `notification.mail`, `*.changed`, `*` |
| `when.origin` | an app name or `*` |
| `when.match` | `field: condition`; a condition is a string (equals, any case), `{contains}`, `{regex}` (a leading `(?i)` ignores case), `{in: [...]}` or `{not: condition}` |
| `then` | `set` (templates like `{title}`), `notify`, `forward` (egress only), `drop`, `tag` |
| `priority`, `stop` | ascending priority, default 100; `stop` ends evaluation after a matching rule |

Limits: 200 rules, 20 actions per rule, 64 KiB.

Version rule: every change must raise `version`. A hand edit that does not is refused (the old rules stay). The tools take `expected_version` and write `expected_version + 1`, so a human and an agent editing at the same time cannot overwrite each other. The last 20 versions are kept in `appbus-rules-history/` and can be restored with `rules_rollback`, which writes the old content as a new version.

## MCP for agents

The server speaks MCP Streamable HTTP (spec 2025-03-26) on `http://127.0.0.1:47893/mcp`. It answers only POST, rejects any request with an `Origin` header or a `Host` other than `127.0.0.1:<port>` or `localhost:<port>`, and caps bodies at 1 MB. Every request needs `Authorization: Bearer <token>`. The token is created on first start in `<userData>/plugin-data/mcp/mcp-token` (mode 0600); **Plugins > MCP server > Copy MCP token** puts it on the clipboard.

Claude Code:

```bash
claude mcp add --transport http teams-ii http://127.0.0.1:47893/mcp \
  --header "Authorization: Bearer $(cat ~/.config/teams-for-linux/plugin-data/mcp/mcp-token)"
```

(The data folder depends on your install, for example the Flatpak keeps it under `~/.var/app/`.)

| Tool | Use |
|---|---|
| `bus_status` | App, peers and whether each is connected, rules version and hash, last rules error, counters |
| `bus_recent_events` | `{ "limit": 20, "type": "notification.*", "origin": "outlook-ii", "since": 1796854218762 }` |
| `bus_publish` | `{ "type": "notification.message", "data": { "title": "Build done", "body": "main is green" } }`, through egress rules |
| `teams_message_user` | `{ "to": "a@b.com", "text": "Hi", "url": "https://...", "send": false }` opens a 1:1 chat and fills the compose box, sends only with `send: true`. Needs `mcp.allowWrites` and `appbus.allowChatCommands`. Returns `{ ok, sent, note }` |
| `rules_get` | The rules in force with `version` and `hash` |
| `rules_validate` | `{ "rules": {...} }` returns every error with a JSON pointer, changes nothing |
| `rules_test` | `{ "event": { "type": "notification.mail", "data": { "title": "Lunch", "sender": "boss@example.com" } }, "stage": "ingress" }` returns the resulting event and actions; add `rules` to test a draft |
| `rules_set` | `{ "rules": {...}, "expected_version": 12 }`; refused when invalid or stale |
| `rules_history`, `rules_rollback` | List the last 20 versions, restore one (`{ "version": 9 }`) |

A good agent loop for "mute newsletters": `rules_get`, write the new rule into the document, `rules_validate`, `rules_test` with a sample event, then `rules_set` with the `version` it read. A `stale` answer means someone else edited in between: read again and redo.

`mcp.allowWrites` (default on) controls `bus_publish`, `teams_message_user`, `rules_set` and `rules_rollback`. Off hides them from `tools/list` and refuses them. Rules are declarative (no code, no shell, no network except forwarding to local apps), and every change is in the history.

`teams_state`, an app-state tool, is not provided: Teams state is only collected inside the D-Bus control service, which is not available to plugins.

## Plugin API

The `appbus` plugin returns its API from `activate()`, so another built-in plugin with the `core` permission can call `ctx.core.api("appbus")`: `status()`, `recentEvents(filter)`, `publish({ type, data, corr })`, `rulesGet()`, `rulesValidate(doc)`, `rulesTest({ event, stage, rules })`, `rulesSet(doc, expectedVersion)`, `rulesHistory()`, `rulesRollback(version, expectedVersion)`. The MCP tools are a thin layer over it.

The app event `teams-notification-observed` `{ title, body, type, sender? }` is emitted once per Teams notification for every method (web, custom, electron). It is separate from `teams-notification`, which stays electron-only. Listeners must not log the text.

## Adding another app

Follow the spec, section 6, and make `app/plugins/appbus/appbus-vectors.json` pass in your implementation. The file is kept identical in every app.
