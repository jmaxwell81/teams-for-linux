# Meeting Recorder

:::info Feature Status
Disabled by default. Turn it on with `recorder.enabled`.
:::

The meeting recorder saves what is said in a Teams meeting to a folder on your machine. It reads the Live Captions Teams already shows, so **Live Captions must be turned on in the meeting**. Optionally it also saves screenshots of the Teams window. Everything stays local: the recorder makes no network requests of its own.

It is a port of the Teams Meeting Documenter Chrome extension.

## Quick start

```json title="~/.config/teams-for-linux/config.json"
{
  "recorder": {
    "enabled": true,
    "screenshots": true,
    "shortcut": "CommandOrControl+Alt+R"
  }
}
```

1. Restart Teams for Linux and join a meeting.
2. Turn on Live Captions (**More** > **Language and speech** > **Turn on live captions**).
3. Choose **Start meeting recording** from the app menu or the tray menu, or press the shortcut.
4. Choose **Stop meeting recording** (or leave the meeting if `autoStartOnMeeting` is on). The viewer opens.

While recording, the tray tooltip shows "Recording meeting".

## Configuration

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `recorder.enabled` | `boolean` | `false` | Enable the recorder and its menu items |
| `recorder.saveDir` | `string` | `"~/Documents/Teams Recordings"` | Where recordings are written |
| `recorder.screenshots` | `boolean` | `false` | Save a screenshot every `screenshotIntervalSec` seconds |
| `recorder.screenshotIntervalSec` | `number` | `5` | Seconds between screenshots (minimum 1) |
| `recorder.autoStartOnMeeting` | `boolean` | `false` | Start when a call is detected; stop when it ends |
| `recorder.shortcut` | `string` | none | Global shortcut that starts or stops recording |

All options need a restart. See the [configuration reference](configuration.md#meeting-recorder).

## What gets written

```text
~/Documents/Teams Recordings/2026-12-04_0930 Weekly Sync/
  transcript.md        timestamped Markdown, rewritten every 2 seconds while recording
  meta.json            title, times, participants, screenshot list, the transcript as data
  screenshots/0001.jpg 960 px wide JPEGs (when recorder.screenshots is on)
```

`transcript.md` looks like this:

```markdown
**[02:05]** **Ryan, Susy:** And pull. You know something from current state...
**[02:19]** 💬 **Lee, Kim:** Link is in the chat
```

Files are replaced atomically, so a crash or power loss costs at most the last two seconds. `meta.json` has `"state": "recording"` until a clean stop sets it to `"complete"`.

Teams re-sends each caption many times as words appear and again when it finalizes the punctuation. The recorder folds those into one line per utterance while you record, and runs a second cleanup pass over consecutive lines from the same speaker when you stop. Meeting chat messages are saved as lines marked with a speech bubble.

## The viewer

Stopping a recording opens the viewer. You can open it at any time from **Meeting Recordings** in the app menu.

- the transcript, with a search box for the current recording
- a screenshot timeline: scrubber, previous/next, and play. Clicking a transcript line jumps to the nearest screenshot
- **Search all recordings** greps `transcript.md` in every folder under `recorder.saveDir`. Clicking a hit opens that recording at that line

The viewer is a local page with no network access (Content Security Policy `default-src 'none'`), running sandboxed with context isolation.

## Limits

- Live Captions have to be on. With them off the recorder captures nothing (it says so in the log after 12 seconds).
- Teams changes its markup without notice. Selectors have fallbacks, but a Teams update can still break capture. The caption selectors live in `app/browser/tools/captionRecorder.js`.
- Screenshots of a minimised or hidden window are skipped.
- Teams pop-out windows are separate windows and are not read.

## Privacy

Recordings can contain what everyone in the meeting said, written down. Follow your organisation's rules and tell participants. Transcripts, screenshots and audio are stored unencrypted in `recorder.saveDir`.
