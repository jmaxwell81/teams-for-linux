---
title: AppBus specification (v1)
---

# AppBus specification (v1)

AppBus lets desktop apps (Teams II, Outlook II, and any later one) exchange events and decide, with local rules, what to do with each one. It is a wire protocol and a rule format, not a library, so an app in any language implements it in about 200 lines. Both apps must pass the shared conformance vectors in `appbus-vectors.json` (kept identical in both repos).

## 1. Topology

Brokerless mesh. Each app runs one **node**: a local socket server plus a client for every peer it finds. There is no central daemon, so no single point of failure and nothing to start first.

| OS | Node endpoint | Registry |
|---|---|---|
| Linux, macOS | Unix socket `$XDG_RUNTIME_DIR/appbus/<app>.sock` (fallback `~/.cache/appbus/`), dir mode `0700`, socket mode `0600` | the directory itself |
| Windows | named pipe `\\.\pipe\appbus-<app>-<username>` | `%LOCALAPPDATA%\appbus\<app>.json` listing the pipe |

`<app>` matches `^[a-z][a-z0-9-]{1,31}$` (`teams-ii`, `outlook-ii`). Trust is the OS user: the directory and socket permissions are the only access control, and every peer is the same user. A node never listens on TCP.

Discovery: a node lists the registry, connects to every other `<app>`, and rescans every 5 s (and on a failed send). A dead socket file is removed after a failed connect.

One connection per pair carries events both ways. A node dials only the apps whose name sorts after its own and accepts connections from any app, so a pair normally ends up with one connection. If both ends did dial (an implementation that dials everyone), the connection whose dialer sorts first is kept and the other is closed after `peer.hello`; duplicates that slip through are harmless because receivers drop repeated ids. A connection that has not sent `peer.hello` within 5 s is closed. A line longer than the cap closes the connection.

## 2. Framing and envelope

UTF-8 JSON, one object per line (`\n`), max 256 KiB per line. Unknown fields are ignored and unknown `type`s are delivered, so apps can add data without a version bump.

```json
{ "v": 1, "id": "01JF...", "ts": 1796854218762, "origin": "outlook-ii",
  "hops": ["outlook-ii"], "type": "notification.mail",
  "data": { }, "corr": null }
```

| Field | Rule |
|---|---|
| `v` | `1`. A node drops a line with a higher `v`. |
| `id` | ULID, unique per event. Receivers keep the last 2000 ids and drop repeats. |
| `ts` | epoch ms at the origin. |
| `origin` | the app that first produced the event. |
| `hops` | apps that have handled it, origin first. **A node never forwards an event whose `hops` already contains itself**, and appends itself before forwarding. This is the loop guard. |
| `type` | dotted, lowercase: `notification.<kind>`, `recorder.<noun>.<verb>`, `calendar.event.<name>`, `rules.changed`, `app.state`, `peer.hello`. |
| `data` | object, shape depends on `type`. |
| `corr` | id of the event this answers, or null. |

On connect each side sends `peer.hello` with `{ app, version, types: ["notification.*"] }` (Teams II sends `["notification.*", "calendar.event.*", "calendar.agenda", "command.teams.chat"]`). `types` is the subscription: a peer only receives events matching one of its patterns (`*` matches one segment, a trailing `.*` matches the rest).

## 3. Event types

### `notification.<kind>`

`kind` is one of `message`, `mail`, `calendar`, `call`, `other`. `data`:

| Field | Type | Notes |
|---|---|---|
| `title` | string, required | max 300 chars |
| `body` | string | max 4000 chars |
| `app` | string | same as `origin` for first-hand notifications |
| `sender` | string | when the app knows it |
| `urgency` | `low`, `normal`, `critical` | default `normal` |
| `ref` | string | opaque id valid inside the origin app (message id, thread id) |
| `url` | string | https only |
| `raw` | object | origin-specific extras, never interpreted by rules |

PII rule from Teams II applies: nodes must not write `title`, `body` or `sender` to logs. The event log kept for MCP (section 5) is memory-only by default.

### Events other than notifications

Only `notification.*` events are shown on the desktop by the default ingress action. For any other type the default is "accept silently": the event is recorded for MCP and handed to the app's own features, and it is shown only when a rule asks for `notify`. A rule's `drop` stops it reaching those features. An app lists the types it wants in its `peer.hello` `types`; Teams II sends `notification.*`, `calendar.event.*` and `calendar.agenda`, and an app that wants the recorder's events adds `recorder.*`.

### `recorder.*` (from Teams II)

Published by the meeting recorder when `recorder.publishToBus` is on (default) and AppBus runs. Egress rules apply as for any event. Payloads carry titles, participant names and action items, never transcript text. Folders are named by basename only.

| Type | `data` |
|---|---|
| `recorder.recording.started` | `{ title, startedAt, folder? }`, `startedAt` in epoch ms; `title` is empty when the meeting is not named yet; `folder` is present only when it already exists |
| `recorder.recording.ended` | `{ folder, title, startedAt, endedAt, participants: [name], rows }`, `rows` is the transcript row count; sent only when something was saved |
| `recorder.summary.ready` | `{ folder, title, summaryPath, actionItems? }`, `summaryPath` is the absolute path of `summary.md` on this machine; `actionItems` is `[{ owner, task, due }]` and is omitted when none could be parsed; `owner` and `due` are `""` when the summary named none |
| `recorder.summary.failed` | `{ folder, error }`, `error` is a short reason (max 200 chars); a summary the user cancelled does not send this |
| `recorder.pack.ready` | `{ folder, title, hasPdf }`, a meeting pack was created from the viewer's Share pack dialog (or the live panel's Share pack button). `folder` is the recording folder's name, not a path; the pack is the sub-folder `<folder> - pack` inside it (`pack.md` and `images/` when the Markdown format was chosen, and `<folder>.pdf` when `hasPdf` is true). Nothing is uploaded, and no transcript text is in the event |

### `calendar.agenda` (to Teams II)

Published by the app that owns the calendar (Outlook II, origin `outlook-ii`) at most every 15 minutes, whenever the agenda changed, and once shortly after start. A non-notification type: Teams II accepts it silently and never shows a desktop notification. `data` is JSON under 64 KB:

```json
{ "generatedAt": "2026-12-18T08:00:00+01:00", "windowDays": 7,
  "events": [ { "key": "0123456789abcdef", "subject": "Weekly sync", "start": "2026-12-18T10:00:00+01:00", "end": "2026-12-18T10:30:00+01:00",
                "allDay": false, "online": true, "joinUrl": "https://teams.microsoft.com/l/meetup-join/19%3ameeting_XXXX%40thread.v2/0?context=...",
                "organizer": "Ann", "location": "Room 4", "recurring": true, "attendees": ["Ann", "Bob"] } ] }
```

Rules (Teams II ignores what breaks them): `generatedAt`, `start` and `end` are ISO 8601 with an offset; `windowDays` an integer 1 to 60 (default 7); at most 150 events, sorted by start, one per occurrence; `key` is 16 lower-case hex characters (`sha1(subject + "|" + start + "|" + end)`, stable per occurrence); `subject` at most 200 characters, exactly as Outlook shows it; `joinUrl` optional, https only, at most 600 characters, no whitespace; `location` at most 120; `attendees` at most 50 display names. An event that breaks a rule is dropped; a bad envelope (over 64 KB, more than 150 events, bad `generatedAt`) is dropped whole, and one older than the agenda already held is ignored. Teams II keeps the latest valid agenda in memory and in `recorder-agenda.json`, never logs subjects, attendees or links, and uses it for the pre-meeting brief, the calendar identity in each recording's `meta.json` and the `recorder_agenda` MCP tool.

A Teams join link `https://teams.microsoft.com/l/meetup-join/19%3ameeting_XXXX%40thread.v2/0?...` decodes to the meeting chat thread id `19:meeting_XXXX@thread.v2`, which Teams II also records per recording (`meta.threads`): equality is the strongest link between an occurrence and a recording, and it is the same for every occurrence of a recurring meeting that reuses one link. `calendar.event.current` may add optional `key` (same formula) and `joinUrl` so it can be matched to the agenda.

### `calendar.event.current` (to Teams II)

Published by the app that owns the calendar (Outlook II) while an event is current or about to start. `data`: `{ subject, start, end, attendees }`, with `start` and `end` as epoch ms (an ISO 8601 string is also accepted) and `attendees` an array of display names. Send it again whenever the current event changes; a receiver keeps the last 20 and ignores events whose window has passed. Teams II uses it when a recording starts between 10 minutes before `start` and `end` and the Teams meeting name is empty, generic (`Meeting`, `Meet now`, ...) or starts with `Call with`: the subject becomes the recording title. A real meeting name always wins.

### `rules.changed`
`{ app, version, hash }`: informational, sent after a rule file reload.

## 4. Rules

One file per app, `appbus-rules.json`, in that app's data dir. Declarative only: **no code, no shell, no network except `forward`.** The file is watched and reloaded live; a file that fails validation is ignored and the previous rules stay active, with the error exposed in status.

```json
{ "version": 12, "defaults": { "ingress": "notify", "egress": "forward:*" },
  "rules": [
    { "id": "mail-vip", "enabled": true, "priority": 10, "stage": "ingress",
      "when": { "type": "notification.mail",
                "match": { "sender": { "regex": "(?i)boss@" } } },
      "then": [ { "set": { "urgency": "critical", "title": "VIP: {title}" } },
                { "notify": {} } ],
      "stop": true } ] }
```

- **`stage`**: `egress` runs on events this app produces, before it publishes. `ingress` runs on events received from peers.
- **`when`**: `type` (pattern as in section 2), `origin` (app name or `*`), and `match`: an object of `field: condition` where the field is a `data` key. Conditions: a plain string (equals, case-insensitive), `{ "contains": s }`, `{ "regex": s }`, `{ "in": [..] }`, `{ "not": cond }`. All listed fields must match. Regexes use the safe subset common to JS and Python `re`; `(?i)` is accepted as a leading flag. Matching text is capped at 4000 chars.
- **`then`** actions, run in order:
  - `{ "set": { field: template } }`: templates substitute `{field}` from `data` (missing is empty).
  - `{ "notify": {} }`: show on this machine's notification system (urgency from `data`).
  - `{ "forward": { "to": ["outlook-ii"] } }`: egress only; `*` means every peer.
  - `{ "drop": true }`: end processing, nothing further happens.
  - `{ "tag": "label" }`: adds to `data.tags` (visible to later rules and MCP).
- **Semantics pinned by the vectors**: a type pattern of `*` alone (or no `when.type`) matches every type; an inner `*` matches exactly one segment; a trailing `.*` needs at least one more segment. `contains` and `in` ignore case; `regex` is case-sensitive unless it starts with `(?i)`. A missing field reads as the empty string, a number as its text, an array field matches when any element does (`not` negates the whole). `priority` defaults to 100. Actions in the result: `notify` is listed once however many rules ask; `forward` is only valid in egress rules (the validator rejects it in ingress ones); `set` cannot write `tags`, use `tag`. `drop` ends processing and the result is `[{ "drop": true }]` alone, with the event as modified so far. `set` and `tag` change the returned event and are not listed in `actions`. Rules that only `set` or `tag` do not count as acting, so the default still applies.
- **`stop`**: when true, no lower-priority rule runs after this one matched. Rules run in ascending `priority`, then file order.
- **Defaults** apply when no rule acted: `ingress` is `notify` or `drop`; `egress` is `forward:*`, `forward:<app,..>` or `drop`.
- **Limits**: 200 rules, 20 actions per rule, 64 KiB file.
- **`version`**: integer, strictly increasing. A writer must send the version it read plus one. This is the optimistic lock that makes concurrent human and agent edits safe. A hand edit of the file that does not raise the version is refused like any invalid file. A rollback writes the old content as a new version (current plus one).

Rule evaluation is a pure function `evaluate(rules, stage, event) -> { event, actions }` so it is unit-testable and identical in every language. `actions` holds `{ "notify": {} }`, `{ "forward": { "to": [...] } }` or `{ "drop": true }`, and the default action when no rule acted.

### Conformance vectors

`appbus-vectors.json` (format 1, kept identical in every app) has four lists:

- `cases`: `{ name, rules, stage, event, expect: { actions, event } }`. `evaluate(rules, stage, event)` must deep-equal `expect`.
- `invalid`: `{ name, rules, pointers }`. The validator must report exactly those JSON pointers (any order).
- `valid`: `{ name, rules }`. The validator must report nothing.
- `transport`: `{ kind: "receive", self, seen, line | raw, padData?, expect: { result: "deliver" | "drop", reason? } }` (reasons: `oversize`, `invalid`, `version`, `loop`, `duplicate`; `padData: N` means add a string of N characters as `data.pad` before encoding); `{ kind: "send", self, event, peers, to, expect: { to, hops } }`; `{ kind: "subscribe", types, type, expect }`.

## 5. Agent access (MCP)

Each app exposes the same MCP tools, backed by the node in that app. Names are identical in every app so an agent can address any of them the same way.

| Tool | Effect |
|---|---|
| `bus_status` | app, version, peers (connected or not), rule file version and hash, last rule error, counters |
| `bus_recent_events` | last N events seen by this node (memory only, default cap 500), filter by `type`, `origin`, `since` |
| `bus_publish` | publish an event as this app (goes through egress rules) |
| `rules_get` | the current file and its `version`, `hash` |
| `rules_validate` | validate a rules document, return every error with a JSON pointer, change nothing |
| `rules_test` | run `evaluate` on a sample event against a given or current rule set, change nothing |
| `rules_set` | replace the file; requires `expected_version`; refused when validation fails or the version is stale; keeps the previous file in history |
| `rules_history` / `rules_rollback` | list the last 20 versions and restore one |

Transport: MCP Streamable HTTP, JSON-RPC over `POST /mcp` (protocol 2025-03-26, no sessions). Results are JSON text; a refused change (stale version, invalid document) comes back as a tool result with `isError: true` and the reason, so an agent can act on it. `rules_rollback` takes `{ version, expected_version? }` and writes the restored rules as a new version. An app may add tools of its own, for example Teams II's menu actions, but not rename these.

Safety: `rules_set` and `bus_publish` (and `rules_rollback`) can be switched off per app with the option `mcp.allowWrites` (default on, because rules are declarative and every change is in history and shown in the app). The MCP endpoint binds `127.0.0.1` only, needs a bearer token stored `0600`, rejects any request carrying an `Origin` header or a `Host` other than the loopback address and its port, and caps bodies at 1 MB, as Outlook II's `olmcp` does today. Teams II listens on port 47893 by default and also hides the write tools from `tools/list` when they are off.

## 6. Adding an app

1. Pick an `<app>` name and implement section 1 and 2 (about 150 lines).
2. Map the app's notifications to `notification.<kind>` events (section 3).
3. Load `appbus-rules.json` with the evaluator and pass the shared vectors.
4. Expose the section 5 tools through the app's existing MCP or tool registry.

No other app changes: peers find the new node by its socket.

## 7. Seeded rule and Outlook II follow-ups

A new Teams II `appbus-rules.json` starts with one disabled ingress rule, `recorder-summary-ready` (priority 50, `when.type` `recorder.summary.ready`, `when.origin` `teams-ii`, `then`: set `title` to `Meeting summary ready: {title}` and `body` to `{summaryPath}`, then `notify`). Setting `enabled` to `true` makes a finished summary raise a desktop notification in the app that holds the rule. The notification stays off by default. Existing rule files are not changed; add the rule by hand or with `rules_set`.

### Outlook II follow-ups

Outlook II has its own copy of this spec and vectors and is edited in its own repo. It needs:

1. Copy the updated `appbus-vectors.json` (three new `subscribe` entries and two new `cases` for `recorder.summary.ready`) and make its conformance tests pass.
2. Add `recorder.*` to the `types` in its `peer.hello` if it wants the recorder events. It has to be in the subscription, or Teams II will not send them.
3. For non-notification types, change the ingress default so it records and hands the event to features but never shows it (section 3, "Events other than notifications"). Notify only on a rule's `notify`.
4. Publish `calendar.event.current` `{ subject, start, end, attendees }` (epoch ms) for the event that is current or starts within 10 minutes, again when it changes, from its calendar reader.
5. Seed the same disabled `recorder-summary-ready` rule in a new rules file, and optionally react to `recorder.recording.ended` (for example to attach the notes to the calendar event) and `recorder.summary.ready` (`actionItems` can become tasks).
6. List the `recorder.*` and `calendar.event.*` types in its MCP `bus_recent_events` filter docs.
