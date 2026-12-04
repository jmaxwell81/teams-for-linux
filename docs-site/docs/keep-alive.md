# Keep Alive

:::info Feature Status
Disabled by default. Turn it on with `keepAlive.enabled`.
:::

Teams marks you Away unless it sees pointer or keyboard activity inside its own page; working in another window does not count. Keep Alive sends two small mouse-move events into the Teams page every minute so you stay Available.

It uses `webContents.sendInputEvent` from the main process: the events are trusted input inside the page, in a corner of the window. **Your real mouse pointer never moves and the window never takes focus.** It does not use `powerSaveBlocker`; that keeps the screen awake and is a different thing. While a call is live the nudge is skipped (Teams already shows "In a call", and a moving pointer pops the call controls up). The call is detected by the [meeting recorder](meeting-recorder.md#following-the-call-not-a-window), so skipping during calls needs `recorder.enabled`.

```json title="Example Configuration"
{
  "keepAlive": {
    "enabled": true,
    "startOnLaunch": true,
    "nudgeIntervalSec": 60,
    "schedule": { "enabled": true, "days": [1, 2, 3, 4, 5], "startHour": 8, "endHour": 17 }
  }
}
```

| Option | Default | Description |
|--------|---------|-------------|
| `keepAlive.enabled` | `false` | Enable the feature and the tray submenu |
| `keepAlive.startOnLaunch` | `false` | Start with it on |
| `keepAlive.nudgeIntervalSec` | `60` | Seconds between nudges (minimum 5) |
| `keepAlive.schedule.enabled` | `false` | Only nudge in working hours when it was started at launch |
| `keepAlive.schedule.days` | `[1,2,3,4,5]` | 1 = Monday ... 7 = Sunday |
| `keepAlive.schedule.startHour` / `endHour` | `8` / `17` | Local hours; the end hour is exclusive |

## Controls

Tray or app menu: **Keep alive** with Toggle, On for 30 minutes, 1 hour, 2 hours. The label shows on or off.

Command line, sent to the running instance:

```bash
teams-for-linux --keep-alive on
teams-for-linux --keep-alive off
teams-for-linux --keep-alive toggle
teams-for-linux --keep-alive 45m      # on for 45 minutes, then it releases itself (90s, 45m, 2h)
teams-for-linux --keep-alive status   # prints: off | on | on (31m left)
```

Turning it on by hand always nudges, whatever the time. With `schedule.enabled` and `startOnLaunch`, it is on but only nudges inside the working hours; status says "waiting for working hours" outside them.
