# Reminders

Teams' "meeting started", meeting reminder, incoming call and mention toasts are easy to lose behind other windows or after Do Not Disturb. With reminders on, the app shows the same alert again every minute until you deal with it. On by default, but only for two events.

```json title="Example Configuration"
{
  "reminders": {
    "enabled": true,
    "events": ["meetingStarted", "meetingReminder", "incomingCall"],
    "repeatEverySec": 60,
    "maxRepeats": 5,
    "urgency": "critical",
    "sound": true,
    "stopWhen": ["focus", "join", "end", "click"]
  }
}
```

| Option | Default | Description |
|--------|---------|-------------|
| `reminders.enabled` | `true` | Master switch |
| `reminders.events` | `["meetingStarted","meetingReminder"]` | Any of `meetingStarted`, `meetingReminder`, `incomingCall`, `mention` |
| `reminders.repeatEverySec` | `60` | Seconds between repeats; the first repeat comes that long after the original toast |
| `reminders.maxRepeats` | `5` | Most repeats per event; `0` turns repeating off |
| `reminders.urgency` | `"critical"` | `low`, `normal` or `critical`. Critical can get through Do Not Disturb where your desktop allows it |
| `reminders.sound` | `true` | Play the system notification sound on each repeat |
| `reminders.stopWhen` | all four | `focus` (the Teams window gets focus), `join` (you join a call), `end` (a call ends), `click` (the reminder is clicked or dismissed) |
| `reminders.patterns.meetingReminder` / `.mention` | English wording | Regular expressions matched against the title and text of Teams notifications |

Each repeat closes the previous one before showing the next, so they replace each other instead of stacking. **Silence reminders** appears under **Plugins > Reminders** in the tray and app menu while any are active; it stops them and ignores the same meeting until the next call ends.

## How each event is detected

- **meetingStarted**: the existing meeting-start detector (the "Meeting started" banner; it reads Teams' command stream, so it works in any language). It runs for reminders even when MQTT is off.
- **incomingCall**: the incoming-call event the app already tracks. The repeats stop when the call stops ringing.
- **meetingReminder** and **mention**: recognised from the wording of the notification Teams raises, using `reminders.patterns`. The defaults are English; add your language. This is the fragile one, because Teams can reword its notifications.

Notification text is shown again but never logged.
