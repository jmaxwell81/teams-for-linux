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
| `recorder.screenshotIntervalSec` | `number` | `5` | Seconds between screenshots (minimum 1; a screen region is taken at most every 3 seconds) |
| `recorder.screenshotSource` | `string` | `"teams"` | What the interval screenshots capture: `teams` (the Teams window) or `region` (a part of a monitor, see [Screenshots of a screen region](#screenshots-of-a-screen-region)) |
| `recorder.screenshotRegion` | `object` | none | `{ monitor, x, y, width, height }`: the chosen part of a monitor, as fractions 0 to 1. Set with **Choose region**, not by hand |
| `recorder.screenshotsInline` | `boolean` | `true` | Show every interval screenshot as a thumbnail in the transcript at the time it was taken |
| `recorder.screenshotsSkipCameras` | `boolean` | `false` | Skip the timed screenshots while the meeting stage shows the people grid instead of shared content (see [Skipping the camera grid](#skipping-the-camera-grid)) |
| `recorder.ocr.enabled` | `boolean` | `false` | Read the text on screenshots with `tesseract` (see [Text on screenshots](#text-on-screenshots)) |
| `recorder.ocr.language` | `string` | `"eng"` | Tesseract language code, or several joined with `+` (`eng+deu`) |
| `recorder.ocr.maxCharsPerShot` | `number` | `4000` | The most text kept from one screenshot (100 to 20000) |
| `recorder.autoStartOnMeeting` | `boolean` | `false` | Start when a call is detected; stop when it ends |
| `recorder.captureMeetingChat` | `boolean` | `true` | Add the meeting's chat messages to the transcript |
| `recorder.consentReminder` | `boolean` | `false` | At the start of a recording show a notification and a live-panel banner: "Remember to tell attendees this meeting is being recorded" (see [Recording indicator and consent](#recording-indicator-and-consent)) |
| `recorder.splitOnNameChange` | `boolean` | `false` | Start a new recording when the meeting name changes to a different real name (see [Splitting on a name change](#splitting-on-a-name-change)). Reload the Teams page after turning it on |
| `recorder.retention.days` | `number` | `0` | Prune recordings older than this many days; `0` keeps everything (see [Retention](#retention)) |
| `recorder.retention.scope` | `string` | `"media"` | `media` removes audio and screenshots, `folder` removes the whole recording |
| `recorder.retention.keepAudio` | `boolean` | `false` | With `media`, keep `audio.webm` |
| `recorder.retention.keepStarred` | `boolean` | `true` | Never prune a starred recording |
| `recorder.retention.auto` | `boolean` | `false` | Prune without asking, at start and daily. Off means a dry run |
| `recorder.endGraceSec` | `number` | `20` | Seconds with no live call anywhere before the recording stops by itself |
| `recorder.captionWatchdog.minutes` | `number` | `3` | Minutes without a caption row, in a live call, before a warning shows (0 = off, see [Caption watchdog](#caption-watchdog)) |
| `recorder.weekStart` | `number` | `1` | First day of the week for chat archives: 0 = Sunday ... 6 = Saturday |
| `recorder.audio` | `boolean` | `false` | Also record the meeting audio to `audio.webm` (see [Audio](#audio)) |
| `recorder.transcribe.endpoint` | `string` | none | Speech-to-text fallback server (see [Speech-to-text](#speech-to-text-fallback)) |
| `recorder.transcribe.model` | `string` | `"whisper-1"` | Model name sent to that server |
| `recorder.transcribe.language` | `string` | none | Language code sent to that server |
| `recorder.search.mode` | `string` | `"local"` | `off`, `local` (offline, fuzzy wording) or `endpoint` (real embeddings from a server you run); see [Semantic search](#semantic-search) |
| `recorder.search.embeddings.endpoint` | `string` | none | Base URL of an OpenAI-compatible `/v1/embeddings` server for `endpoint` mode |
| `recorder.search.embeddings.model` | `string` | none | Embedding model name sent to that server |
| `recorder.search.embeddings.apiKey` | `string` | none | Bearer key, only if the server needs one |
| `recorder.summary.enabled` | `boolean` | `false` | Write `summary.md` after you stop (see [Summary](#summary-and-action-items)) |
| `recorder.summary.provider` | `string` | `"ollama"` | `ollama` or `openai` (any OpenAI-compatible server) |
| `recorder.summary.endpoint` | `string` | provider default | `http://localhost:11434` for Ollama, `http://localhost:8082` for `openai` |
| `recorder.summary.model` | `string` | `llama3` (Ollama) | Model name |
| `recorder.summary.autoTemplate` | `boolean` | `false` | Pick the summary template from the meeting name and participant count (see [Summary templates](#summary-templates)) |
| `recorder.pack.defaultFormat` | `string` | `both` | Format Share pack starts with: `markdown`, `pdf` or `both` (see [Meeting pack](#meeting-pack)) |
| `recorder.pack.redact` | `boolean` | `false` | Start Share pack with "Hide sensitive details" ticked (see [Hide sensitive details](#hide-sensitive-details)) |
| `recorder.pack.redactNames` | `array` | `[]` | Names and words always hidden when that option is on |
| `recorder.demo.maxSteps` | `number` | `20` | Most steps a generated demo starts with, 3 to 40 (see [Generate a demo](#generate-a-demo)) |
| `recorder.demo.tts.engine` | `string` | `auto` | Narration engine: `auto`, `piper`, `espeak-ng` or `command` |
| `recorder.demo.tts.voice` | `string` | empty | Piper voice file (or its name in `~/.local/share/teams-ii/tts/voices`), or an espeak-ng voice |
| `recorder.demo.tts.command` | `string` | empty | Your own speech command with `{text_file}` and `{out_wav}` |
| `recorder.demo.video.width` | `number` | `1280` | Width of the demo video in pixels (16:9) |
| `recorder.vocabulary.enabled` | `boolean` | `true` | Use the saved names and terms (see [Names and terms](#names-and-terms)) |
| `recorder.shortcut` | `string` | none | Global shortcut that starts or stops recording |
| `recorder.livePanel.enabled` | `boolean` | `true` | Show the live transcript panel (see [Live transcript panel](#live-transcript-panel)) |
| `recorder.livePanel.autoShow` | `boolean` | `true` | Open the panel when a recording starts |
| `recorder.livePanel.shortcut` | `string` | `"Ctrl+Alt+T"` | Global shortcut that shows or hides the panel; empty turns it off; restart to apply |
| `recorder.livePanel.handle` | `boolean` | `true` | Show the small edge tab that opens the panel |
| `recorder.snap.enabled` | `boolean` | `true` | Add screenshots by hand (see [Manual screenshots](#manual-screenshots)) |
| `recorder.snap.backend` | `string` | `"auto"` | `auto`, `grim`, `spectacle` or `electron`: how the screen is grabbed |
| `recorder.snap.presets` | `array` | `["1280x720","1024x768","800x600"]` | Preset capture sizes in pixels, `WIDTHxHEIGHT`, 16 to 8000, up to 9 |
| `recorder.snap.shortcut` | `string` | `"Ctrl+Alt+S"` | Global shortcut for the region picker; empty turns it off; restart to apply |
| `recorder.snap.fullShortcut` | `string` | none | Global shortcut that adds a full-screen screenshot at once |
| `recorder.snap.pickerMonitor` | `string` | `"primary"` | Monitor the region picker opens on: `primary`, `cursor`, `teams`, a 1-based number or part of a monitor name |
| `recorder.snap.pickerSizePercent` | `number` | `75` | Size of the region picker window as a percentage (whole number, 30 to 100) of the picker monitor, centred on it; never under 640x400. `100` fills the monitor. Also in the live panel (**Picker size**) |
| `recorder.snap.captureMonitor` | `string` | `"teams"` | Monitor Region and Full screen capture: same values; `teams` falls back to the cursor's monitor when the Teams window is not visible |

Most options can be changed in the [Teams II settings window](#teams-ii-settings-window), which also tells you which ones apply at once. See the [configuration reference](configuration.md#meeting-recorder).

## What gets written

```text
~/Documents/Teams Recordings/2026-12-04_0930 Weekly Sync/
  transcript.md        timestamped Markdown, rewritten every 2 seconds while recording
  meta.json            title, times, participants, screenshot list, the transcript as data
  screenshots/0001.jpg 960 px wide JPEGs (when recorder.screenshots is on)
  summary.md           summary, decisions, action items (when recorder.summary is on)
  action-items.json    the action items of summary.md as { owner, task, due }
  audio.webm           opus audio of the meeting (when recorder.audio is on)
```

`transcript.md` looks like this:

```markdown
**[02:05]** **Ryan, Susy:** And pull. You know something from current state...
**[02:19]** 💬 **Lee, Kim:** Link is in the chat
```

Files are replaced atomically, so a crash or power loss costs at most the last two seconds. `meta.json` has `"state": "recording"` until a clean stop sets it to `"complete"`.

Teams re-sends each caption many times as words appear and again when it finalizes the punctuation. The recorder folds those into one line per utterance while you record, and runs a second cleanup pass over consecutive lines from the same speaker when you stop. Meeting chat messages are saved as lines marked with a speech bubble.

## Live transcript panel

While you record, the transcript is visible in a panel docked on the right edge of the Teams window, the same kind of panel as the ServiceNow one. Show or hide it with `Ctrl+Alt+T` (`recorder.livePanel.shortcut`), the edge tab, **Live transcript panel** in the app menu, or **Show live transcript panel** in the tray menu. The pin button keeps it open and makes room by narrowing the Teams page; drag its left edge to resize. Panels share the edge, so opening this one closes the ServiceNow panel.

- The panel opens by itself when a recording starts (`recorder.livePanel.autoShow`), and hands the keyboard back to Teams. While a recording runs, an unpinned panel does not close when you click elsewhere.
- Captions show the speaker in bold and the time; meeting chat rows are shaded and tagged. It follows the newest line until you scroll up, then offers **Jump to latest**. The last 200 rows are shown, each cut to 2000 characters; the full text is in the recording.
- **Start recording** / **Stop recording** does what the menu item does.
- Switches for **Screenshots** (and their interval), **Audio**, **Meeting chat** and **Auto-start on call** write to `config.json` through the same path as the settings window, so both always agree. Screenshots and the interval apply to the recording that is running. Audio starts and stops in it too, but only if Teams was loaded with `recorder.audio` on; otherwise reload the Teams page (`Ctrl+R`) once.
- **Catch me up** summarizes the last stretch of the call with the summary model. It covers the last 30 seconds by default (`recorder.catchUpSeconds`, 10 to 120); the drop-down next to the button picks 30 seconds, 1 minute, 90 seconds or 2 minutes for one request.
- **Open folder** opens the recording's folder. **Open full viewer** opens the [viewer](#the-viewer).
- When you stop, the panel stays open and says **Saved** with an **Open transcript** button. The viewer window is not opened over the panel; if the panel is closed or turned off, the viewer opens as before.

The panel is a local page with no network access, like the viewer.

## Caption watchdog

A recording that captures no captions used to say nothing. While a recording runs and the call is live, the recorder now counts the time since the last caption row. After `recorder.captionWatchdog.minutes` (default 3, `0` turns it off) it shows a red warning in the live panel and fires one desktop notification. The warning says what the Teams page reports (Live Captions panel missing, or open but empty) and whether the [speech-to-text fallback](#speech-to-text-fallback) is configured and running. It clears by itself when captions resume. A recording started mid-call, or a call that resumes, gets the full time before it is called stalled.

If the Live Captions panel is missing for 12 seconds in a call, the Teams page also tries, up to three times, to open the call's More menu and click the turn-on item. This is best effort and its selectors are not verified against a live Teams client; if they miss, nothing changes and you turn captions on by hand.

## Checking the Teams selectors

Teams changes its markup without notice. Every selector the recorder reads from the Teams page is listed in `app/plugins/recorder/renderer/selectors.js`. To see which still match, start Teams II with remote debugging, open a call (and the meeting chat) with Live Captions on, and run:

```bash
teams-ii --remote-debugging-port=9333     # or: npm start -- --remote-debugging-port=9333
node scripts/probe-recorder-selectors.js  # optional: --port 9333, --host 127.0.0.1
```

It prints one row per selector with how many elements match and how many are visible. It reports structure only: counts, never caption or chat text. Each group has a `when` column: a miss in a `call`, `captions` or `chat` group is expected when that surface is not on screen, and the script says so. A miss in a group that should be on screen, for example `captionRoot` during a call with captions on, means Teams changed its markup: update that group in `selectors.js`, which both renderer tools read. A group is healthy when at least one of its selectors matches, since the others are fallbacks. The `captionMore`/`captionToggle` rows belong to the best-effort captions auto-enable and are unverified. The script exits 1 when a group that should match has no match, which makes it usable as a canary.

## Screenshots of a screen region

With `recorder.screenshots` on, the recorder takes a picture every `recorder.screenshotIntervalSec` seconds. By default that is the Teams window (cropped to the meeting stage when known, 960 px wide). To capture something else, for example a shared slide on a second monitor or a part of one, choose a region:

1. Click **Choose region...** in the live panel's Screenshot section, or use **Plugins > Meeting recorder > Screenshot > Choose screenshot region...**. This opens the same picker as the manual **Region** screenshot (the monitor in `recorder.snap.captureMonitor` is grabbed once and shown on the picker monitor at the configured size; drag, presets and the loupe work as there), but the confirmed selection is saved instead of captured.
2. The selection is stored as `recorder.screenshotRegion`, `{ "monitor": "teams", "x": 0.1, "y": 0.2, "width": 0.5, "height": 0.4 }`: the monitor spec of the capture monitor (`teams` and `primary` are kept as they are, `cursor` is pinned to the monitor's number) and the rectangle as fractions of that monitor, so it still fits after a resolution change. `recorder.screenshotSource` is switched to `region` in the same step. The panel shows it as "62% x 41% of DP-2" with a **Use Teams window** switch back (and **Use region** to return to a saved region).
3. Every `screenshotIntervalSec` seconds (never under 3) one native-resolution grab of that monitor is made with the same backends as the manual tool (KWin's screenshot interface, spectacle, grim, ImageMagick `import`, Electron), cut to the region, and saved as a q90 JPEG, only scaled down above 2560 px wide. Nothing is shown and the window focus is not touched; a backend that would ask for permission (Electron's screen capture on Wayland) is skipped, and one grab runs at a time. A picture like one already saved is dropped, as before.

If `region` is on but no valid region is saved, or the monitor is not there any more, that tick captures the Teams window and the panel shows a one-line hint. A failed grab logs one warning a minute at most. Changing the source, region, interval or inline option applies to the recording that is running. The settings page shows the region as text; it is only chosen with the picker.

**In the transcript.** With `recorder.screenshotsInline` on (the default) every saved interval screenshot also gets a transcript row at the time it was taken: `**[12:31]** 📷 **Screenshot:**` followed by `![Screenshot 12:31](screenshot-0007.jpg)` in `transcript.md`, a thumbnail (up to 120 px high) in the live panel and the viewer, and `{ "source": "shot", "auto": true, "timestamp": ..., "images": [{ "file": "screenshot-0007.jpg" }] }` in `meta.json`. It is clickable like a manual screenshot: click or press Enter for the full-size view, **Open in viewer** in the live panel. Its caption can be edited; the summary prompt leaves out interval screenshots that have no caption. `meta.shots` and the screenshot timeline are unchanged, and recordings made before this have no such rows. The live panel loads the pictures of the newest 12 interval rows; older ones show a **View** button so a long meeting does not hold hundreds of decoded images.

### Skipping the camera grid

With `recorder.screenshotsSkipCameras` on (the **Skip shots of the camera grid** box in the live panel), timed screenshots are not taken while the meeting stage shows the people grid (cameras and avatar tiles) instead of shared content, so only moments with a shared screen, window or presentation are captured. Manual screenshots, the **Saved region** button and every other manual capture are never skipped. It is off by default and applies to the recording that is running.

The Teams page decides what the stage shows (`renderer/stageView.js`). It says "gallery" only on positive evidence, and only when nothing marks a share (no visible Stop sharing button, no large shared-content element, no single video or canvas over 55% of the stage with other tiles beside it). Then any one of these makes it a gallery, as long as no single video or canvas covers more than 60% of the stage:

- 4 or more boxes of similar size (within 25%) lined up in a grid and covering at least 40% of the stage. This needs no `data-tid` at all.
- 4 or more tiles found by selector (name tags, tile containers or videos).
- 3 or more videos.
- 1 or more videos and 3 or more name tags (cameras plus avatar tiles).

When no stage element is found, the whole window stands in for it, with a stricter 45% media limit. Anything unclear, including one spotlighted camera, is "unknown" and is captured.

**Seeing what it decided.** With the option on and a call active, the live panel's Recording options show `Stage: gallery (tiles 6, videos 4, grid 6)`, and `Camera grid: not capturing (N skipped)` while shots are being skipped. The log gets one line per change, counts only (`[Recorder] Stage view: gallery (tiles 6, videos 4, grid 6)`). After the meeting, `meta.json` has `skippedCameraShots` and, while the option was on, a `view` (`gallery`, `share` or `unknown`) on every timed screenshot in `shots` and on its transcript row. The counts are `tiles`, `videos`, `canvases`, `nameTags`, `largestMediaPct`, `gridTiles` and `gridCoveragePct` (the geometry method), `shareContent`, `shareControl` (a Stop sharing control exists when it is above 0), plus `stage` and `stageFallback`. No text and no attribute values leave the page.

**Unverified:** the Teams elements this looks for (`shareContent`, `shareControl`, `stageTiles`, `stageNameTag` in `renderer/selectors.js`) are guesses and have not been checked in a live call, and neither have the thresholds. To check, start Teams II with `--remote-debugging-port=9333`, join a call and run `node scripts/probe-recorder-selectors.js --stage`, once with the people grid showing and once while someone shares. It prints the view, the evidence counts and the `data-tid` names found inside the stage (names only). If the answer is wrong, fix the selector groups in `selectors.js`; a wrong guess only makes the answer "unknown", so shots are still taken.

## Text on screenshots

Slides, whiteboards and tables shared in a call are pictures, so the transcript cannot search them. With `recorder.ocr.enabled` on (or the **Read text on screenshots** box in the live panel's Recording options) the recorder reads the text on each screenshot with the `tesseract` command and adds it to the recording. It is off by default because it uses CPU.

**Setup.** Install tesseract and the language data you need (Arch: `sudo pacman -S tesseract tesseract-data-eng`; Debian and Ubuntu: `sudo apt install tesseract-ocr`). Nothing is bundled and no npm package is added. If the command is missing the feature does nothing and the live panel and Settings show a one-line hint. Set `recorder.ocr.language` for other languages (`deu`, `eng+deu`; three lowercase letters each, anything else falls back to `eng`).

**While recording.** Each new timed or manual screenshot is queued for reading as soon as it is saved. This needs the screenshot to have a transcript row, so keep `recorder.screenshotsInline` on for timed ones. The reading stays out of the call's way:

- One tesseract runs at a time, started through `nice -n 19` when `nice` exists, with one thread. A run is killed after 20 seconds.
- At most 20 screenshots wait; beyond that the oldest waiting one is dropped (the viewer button below can read it later).
- Tiny images are skipped. Output is tidied (whitespace, control characters, lines that are mostly symbols), capped at `recorder.ocr.maxCharsPerShot`, and thrown away when it is mostly garbage (under 20 letters and digits, or under 3 words), so a photo of a face adds nothing.
- Timed Teams screenshots are 960 px wide, too small for tesseract to read well. When ImageMagick (`magick` or `convert`) is installed the picture is doubled into a temporary folder first, which took one test slide from about 2 readable words to about 90. The temporary copy is deleted straight away. Region screenshots and manual screenshots are taken at native size and are read as they are.

**Where the text goes.**

- `meta.json`: an optional `ocr` string on the screenshot row. `""` means the picture was read and held nothing, so it is not read again. Deleting the screenshot deletes its text.
- `transcript.md`: an indented quote block under the image, `> Text on screen:` followed by the text with every line prefixed `> `, so nothing read from an image can start a transcript row or a heading.
- The viewer: a collapsed **Text on screen** section under the thumbnail (plain text only). The transcript filter and the search across recordings find it.
- The summary: when summaries are enabled, the text is added to the prompt in a delimited block marked as machine-read data, not instructions (at most 1500 characters per screenshot and 6000 in all). The prompt text of a long, chunked transcript gets it in the final merge step.

**Older recordings.** Open a finished recording in the viewer and press **Read text from screenshots**. It reads every screenshot that has no text yet, one at a time, shows progress (`Reading 3/12...`) and can be stopped by clicking again; what was read so far is kept, and the transcript is saved as it goes. It works whether or not `recorder.ocr.enabled` is on, and only for recordings inside the save folder.

**Privacy.** Reading happens on this machine. The text is stored unencrypted with the recording like everything else, and is sent to the summary server only when you turn summaries on. Logs carry error codes only, never text read from an image.

## Manual screenshots

Add a picture to a recording by hand and it appears in the transcript at the moment you took it, as an inline image. Nothing needs an outside screenshot tool or a drag and drop.

- **From the live panel**: the Screenshot section has **Region**, **Full screen**, **Teams window** and **Clipboard** buttons and a one-line caption that is attached to the next capture. The panel steps aside before a region or full-screen grab so it is not in the picture. The same four actions are under **Plugins > Meeting recorder > Screenshot**.
- **In the live panel transcript**: each screenshot shows as a thumbnail (up to 160 px high) in time order with its caption, while recording and after it is saved. Click it, or focus it and press Enter or Space, to see it full size in a viewer over the panel (click the picture to zoom to 100% and back, click outside it or press Esc to close). **Open in viewer** there opens the recording in the full viewer. The panel loads the image straight from the recording folder; if the file is gone it shows "Image unavailable".
- **From any application**: `Ctrl+Alt+S` (`recorder.snap.shortcut`) opens the region picker, and `recorder.snap.fullShortcut` (off by default) adds a full-screen shot at once. Both work while Teams or another program has focus, and are skipped when another Teams II feature already holds the key.
- **Region picker**: one grab of the capture monitor is shown frozen in a full-screen window. Drag a rectangle, or click to place a preset-size rectangle centred on the pointer; keys `1` to `9` choose the preset (`recorder.snap.presets`), `F` selects the full screen, `T` the Teams window. With two or more monitors a row of buttons in the toolbar (for example `1 DP-3 2845x1600`) shows which monitor the picture is from and switches to another one: click it, press `Alt+1` to `Alt+9` (a plain digit still picks a preset, unless there are no presets), or `Tab` / `Shift+Tab` to cycle. The picker window hides for a moment while that monitor is grabbed (so it is not in the picture), comes back with the new picture and clears the selection; the capture, and a region chosen for the interval screenshots, come from the monitor showing when you confirm. `Enter` or a double-click captures, `Esc` cancels. A preset keeps its exact pixel size (a 1280x720 preset is 1280x720 pixels on a HiDPI display too).
- **Magnifier**: a 220 px loupe follows the pointer (and the moving corner during a drag) and shows the native pixels at 4x, drawn from the full-resolution grab with no smoothing, with a crosshair on the pixel that will be the selection's corner and a label with its `x, y` and the selection size in image pixels. The mouse wheel, `+`/`-` or `]`/`[` change the zoom (2x to 16x), `L` hides or shows it. It flips to the other side of the pointer near a screen edge, so it never covers it. The arrow keys move the corner you are adjusting by one image pixel (`Shift`: ten); with a preset or full-screen selection they slide it whole, with none they move the magnifier. The crop always comes from the native-resolution grab, so a picture shown much smaller than its real size still crops to exactly the pixels the magnifier showed.
- **Which monitor**: the picker opens on `recorder.snap.pickerMonitor` (default the primary monitor) so it does not cover the monitor with the meeting or a screen share, and shows a grab of `recorder.snap.captureMonitor` (default the monitor with the Teams window), scaled to fit. Values: `primary`, `cursor`, `teams`, a 1-based number (the position in the display list shown in the live panel), or part of a monitor's name such as `LG Ultra HD` (case-insensitive; Electron's names are the monitor models, not connector names like `DP-1`). An unknown value uses the primary monitor. `recorder.snap.captureMonitor` only decides which monitor the picker opens on; switch inside the picker to change it for one capture. Both can be changed from the **Picker on** and **Capture from** lists in the live panel's Screenshot section. Wayland ignores the position a program asks for, so on KDE Plasma the picker is moved with a small KWin script (loaded over D-Bus with `qdbus6`, matching only the window titled "Teams II screenshot picker" of this process, removed again at once) and on Hyprland with `hyprctl`; on any other compositor, or if that fails, the compositor places it and a warning is logged. If the window comes up clearly smaller than its monitor, fullscreen is requested once more. On KDE the grab itself comes from KWin's own screenshot interface (`org.kde.KWin.ScreenShot2`, called through a short `python3` + PyGObject helper), which returns the chosen monitor at its native pixel size whichever monitor it is; if that is unavailable `spectacle` is used, and for a monitor other than the one under the cursor `spectacle -f` (every monitor, scaled to one density, often about 2x the layout) is cut out and brought down to the monitor's native size with the best resampler, which is less sharp than a native grab. Set `recorder.snap.backend` to `kwin` to use only the KWin interface.
- **Picker size and quality**: with `recorder.snap.pickerSizePercent` below 100 the picker is a normal frameless always-on-top window of that share of the picker monitor, centred on it (on KDE and Hyprland by the same compositor tools as above; otherwise the compositor places it). The picture is drawn as large as its aspect allows with high-quality scaling, and the toolbar floats over it, fading until the pointer is on it. The saved image is always cut from the native-resolution grab and stored as lossless PNG (`manual-NNNN.png`); nothing in this path uses JPEG. Images over 25 MB are refused.
- **Teams window** captures the Teams page (just the meeting stage when it is known). **Clipboard** takes the image on the clipboard.
- **In the viewer**: **Add image**, `Ctrl+V` with an image on the clipboard, or dropping an image file on the page. PNG, JPEG and WebP up to 25 MB; the type is read from the file's bytes, not its name.

While a recording runs the image goes into it, stamped with the time elapsed. With no recording running it goes into the recording open in the viewer, or else the most recent finished one, stamped with the time since that recording started, so it sorts after the meeting. With no recording at all you are told so. Chat archives and a recording still in progress elsewhere are not changed.

Files are saved as `manual-0001.png`, `manual-0002.png`, ... in the recording folder (the type of an added file is kept) and are never merged or dropped; they are separate from the automatic `screenshot-NNNN.jpg` series (which can also appear in the transcript, see [Screenshots of a screen region](#screenshots-of-a-screen-region)). `transcript.md` links them relatively (`![Screenshot 12:31](manual-0001.png)`) under a `**[12:31]** 📷 **Screenshot:** caption` line, so any Markdown viewer shows them inline, and `meta.json` carries the row as `{ "source": "shot", "images": [{ "file": "manual-0001.png" }] }`. A summary prompt gets `(screenshot: caption)` at that time; the model never sees the picture.

How the screen is grabbed (`recorder.snap.backend`, default `auto`): on Wayland `spectacle` (KDE) or `grim` (wlroots compositors such as Sway and Hyprland; KDE has no wlr-screencopy, so grim fails there), then Electron's screen capture, which makes the desktop portal ask for permission; on X11 ImageMagick's `import`, then Electron; on Windows and macOS Electron. Tools run without a shell, write to a private temp folder (mode 0700, emptied after each grab) and are stopped after 10 seconds. Every failure is reported in the panel and as a notification, never silently.

## Bookmarks

Flag a moment while the meeting runs, so you can find it again and so the summary leans on it.

- Press the global shortcut (`recorder.bookmarks.shortcut`, default `Ctrl+Alt+B`, empty turns it off) from any application. It adds a bookmark with no label at the time elapsed so far and shows a quiet notification. It is skipped when another Teams II feature or application already holds the key.
- Or press **Mark** in the live panel's tools row. A small box appears for an optional one-line label (Enter saves it, Esc skips it). Pressing Mark again saves what you typed for the last one first.
- A bookmark is a row in the transcript with a flag icon, stored in `meta.json` (`bookmarks`: `uid`, `timestamp` in ms, `label`, and as a `source: "mark"` transcript row) and written to `transcript.md` as `**[mm:ss]** 🔖 Bookmark: label`. Edit the label or delete it (two clicks) from the live panel or the viewer, like any row.
- In the viewer, bookmarks show as pins on the timeline (click one to jump there) and as rows in the transcript. **Add bookmark** drops one at the playhead (the audio position, else the active line).
- The summary prompt lists the flagged moments with two lines of what was said before and after each, and asks the model to cover them. The Meeting pack and the search index include bookmark labels.
- Agents can read them with the `recorder_get_bookmarks` tool (`folder`).

## Adding notes to the transcript

Type your own text into a transcript, for example something you were told outside the call, a decision made in chat or a follow-up. The text is Markdown.

- In the live panel press **Add note** in the tools row (while a recording runs). A compact box opens: a text area (Ctrl+Enter adds, Esc cancels), a label (remembered; it starts as `recorder.notes.author`, default `Note`), a time choice (**Now**, or **At** with `mm:ss` or `h:mm:ss`, elapsed time in this recording; up to 5 seconds past the end of what is recorded so far), a **Preview** toggle that renders the Markdown, and a counter (limit 8000 characters, no line over 2000).
- In the viewer press **Add note** in the transcript toolbar, for any meeting recording, finished ones included. The time starts at the playhead (the audio position, else the active line, else the screenshot on show, else the end) and can be typed; it cannot be more than 5 seconds past the recording's length.
- A note is a transcript row with `source: "note"` (`uid`, `timestamp`, `author`, `text` in `meta.json`), placed by its time (after rows with the same time). It renders as Markdown (links, lists, bold, code; never as HTML) in the live panel and the viewer, and you can edit its Markdown source (Ctrl+Enter saves, Enter adds a line) or delete it (two clicks). Text is checked again in the main process: control characters are dropped and the limits above are enforced.
- `transcript.md` shows a note as `**[mm:ss]** 📝 **Note:** first line` (`**Note by Name:**` with a custom label). Every further line is prefixed with `> `, raw `<` and image syntax are escaped, so nothing you type can start a new transcript row, a heading or an image.
- The summary input lists a note as `(NOTE ADDED BY THE USER, not spoken in the meeting: ...)`. The Meeting pack renders it as a labelled quote (Markdown) or rendered text (PDF) and its text goes through "Hide sensitive details". Search, meaning search and Ask index it, and `recorder_get_recording` lists it with `source: "note"`. A note does not count as a participant.

## The viewer

Stopping a recording opens the viewer. You can open it at any time from **Meeting Recordings** in the app menu.

- the transcript, with a search box for the current recording
- a screenshot timeline: scrubber, previous/next, and play. Clicking a transcript line jumps to the nearest screenshot
- when `audio.webm` exists, an audio player. Click any transcript line and the audio jumps to that moment and plays; while it plays, the current line is highlighted and scrolls into view, and the screenshot follows
- images added by hand are shown inline in the transcript; click one (or focus it and press `Enter`) to enlarge it, `Esc` closes. **Add image**, paste and drop add more (see [Manual screenshots](#manual-screenshots))
- **Search all recordings** greps `transcript.md` in every folder under `recorder.saveDir`. Clicking a hit opens that recording at that line
- the search box has a **Text | Meaning** switch. **Meaning** searches the [search index](#semantic-search) instead

The viewer is a local page with no network access (Content Security Policy `default-src 'none'`), running sandboxed with context isolation.

### Crop screenshots

**Crop screenshots...** (shown when the recording has screenshots) crops many images to one area, for example when the selected region or the full screen included more than you wanted.

1. Choose which screenshots: all, timed only, manual only, the ones you ticked (each screenshot row in the transcript has a small checkbox; the dialog also has **Select all** and **Select none**), or those between two times (`mm:ss`). The dialog shows how many images that is.
2. Draw the area on a large preview of one image in that selection (**Previous** and **Next** pick which). Drag the rectangle or its corner and edge handles, or use the arrow keys (Shift with an arrow resizes, Alt makes the step finer), or type X, Y, width and height as percentages. Presets: Full, Top half, Bottom half, Left half, Right half, Center 80%. The area is stored as fractions of the image, so it applies to images of different sizes (timed shots are 960 px wide, region shots are native size). A line shows the resulting size in pixels on the previewed image.
3. **Crop** rewrites each image in its own format (PNG stays PNG, JPEG is saved at quality 92). File names do not change, so `transcript.md`, `meta.json` and packs keep working. WebP images are skipped. The result line reads `Cropped N, skipped N, failed N`.

Before an image is changed for the first time, the untouched original is copied to `originals/<same name>` inside the recording folder; an existing backup is never overwritten, so cropping twice still restores to the real original. Each crop is logged in `meta.json` as `cropLog` (`at`, `scope`, `rect`, `files`; the last 20 are kept). Text read from a cropped screenshot is cleared, because it no longer matches the picture; run **Read text from screenshots** to read it again.

**Restore originals (this selection)** and **Restore all originals** copy the backups back and remove the matching `cropLog` entries. The backups are not deleted by the viewer (retention may remove the whole folder later). A rectangle outside the image or smaller than 5% of either side is refused. Only files this recorder wrote (plain names, no links, 25 MB cap) inside the open recording are touched.

### Disk use and stars

The recording list shows each recording's size and the size of the whole save folder. The star beside a title keeps that recording out of any [retention](#retention) prune (stored as `"starred": true` in `meta.json`; a recording still in progress cannot be starred).

### Clean up names

**Clean up names...** in the list is a one-off tool, never automatic. It previews every recording whose title or folder name does not start with a letter (a leading number or symbol is dropped, the same rule new recordings follow), and every recording with no title, which gets one from its participants ("Call with Don McMullen") or its first caption ("Meeting: first few words"). Untick any line you want to keep, then **Rename selected** asks for a confirmation and renames through the same path as **Rename**: title, `transcript.md` and `summary.md` headings, and the folder (the date stamp stays). A recording still in progress is skipped.

## Retention

Recordings pile up, mostly the audio and screenshots. Retention removes them after `recorder.retention.days` days (`0`, the default, keeps everything).

- `recorder.retention.scope`: `media` (default) deletes the audio and the interval screenshots and keeps the transcript, summary and images you added by hand; `folder` deletes the whole recording. `recorder.retention.keepAudio` keeps `audio.webm` in `media` mode.
- Starred recordings are skipped while `recorder.retention.keepStarred` is on (the default).
- A recording in progress, one whose summary is queued or running, and, with summaries on, one that still has no `summary.md`, are never pruned. A recording with no known date is never pruned.
- It is a dry run unless `recorder.retention.auto` is on. At start and then every day the recorder only logs how many recordings would be pruned. The viewer list shows the same count and size, with a **Prune now** button that asks you to confirm and then prunes what matches at that moment.

## Recording indicator and consent

While a recording runs, the live panel header shows a red **Recording** badge, and a small transcript icon sits at the top of the Teams window. With `recorder.consentReminder` on, each recording also starts with a desktop notification and a banner in the live panel ("Remember to tell attendees this meeting is being recorded", dismissed with **Got it**), once per meeting. The reminder does not post to the meeting chat: there is no safe chat-send path in the recorder, so it stays a reminder.

## Splitting on a name change

With `recorder.splitOnNameChange` on, a change of the Teams meeting name to a different, real name (a breakout room, say) saves the recording so far and starts a new one named for the new meeting, with a notification. A generic name ("Meeting", "Microsoft Teams", "Call with ...") on either side never splits, and the new name must be read twice in a row first. The new recording does not repeat the consent reminder. A recording with no title that gets finalized is named from its participants, or from its first caption when only you spoke. The setting is read when the Teams page loads, so press `Ctrl+R` after turning it on.

## Correcting the transcript

Live captions mishear words. You can fix a line as you find it, in the live panel while recording or in the viewer afterwards (also for a recording that is still running):

- double-click the text of a line, or press its **Edit** button (reachable with the keyboard), and the text becomes a box
- `Enter` saves, `Shift+Enter` adds a line break, `Esc` cancels. Clicking elsewhere saves only if you changed something; `Ctrl+Z` undoes inside the box
- a corrected line shows a small pencil (`✎`, "corrected by you") in the panel and the viewer. There is no marker in `transcript.md`
- the same works for chat lines, speech-to-text lines and the caption of a screenshot (a screenshot caption may be emptied; other lines cannot, and may be up to 20000 characters)

**The original wording is not kept.** There is no history, backup or "original text" field: the edit replaces the text in `meta.json` and `transcript.md` (both rewritten atomically), and `meta.json` marks the line `"corrected": true` and gives every line a stable `"uid"`. A corrected line is left alone by the caption merger (the page keeps re-sending the words Teams heard, and later words of the same utterance are not appended to it), by the clean-up pass when you stop, and by anything Teams does to a chat message afterwards. Authors and times cannot be edited. Chat archives (the "Archive this chat" folders) cannot be edited.

`summary.md` is **not** regenerated; the viewer says so when a summary exists. Use **Summarize** again to rebuild it from the corrected transcript. Recordings made before this feature have no `uid`; the viewer finds those lines by position plus their current text, and refuses with "the recording changed" if the file changed in between.

## Following the call, not a window

A recording follows the **call**. When you click a notification during a call, Teams can move the call into a small separate window or a picture-in-picture window; the recorder keeps going and reads the captions from wherever they are now. Lines seen by two windows at once are merged into one.

The recording ends on its own (when started automatically, or when the call really ends) only when all of these have held for `recorder.endGraceSec` seconds:

1. no window has a live call (a connected call connection or the in-call screen),
2. a connection was seen to close, or its window was lost, since the call began, and
3. no call window still exists.

Closing, resizing, hiding or navigating a window, or the caption panel disappearing while the call is live, never ends it. If you rejoin inside the grace period, the same recording continues. As a last resort a call whose signals vanished without any sign of ending is closed after 5 minutes. The tray tooltip shows "In a call (meeting window)" or "Call ending in 12s", and `meta.json` keeps the state and the start/resume/end events.

## Meeting chat

With `recorder.captureMeetingChat` (on by default), messages typed in the meeting's own chat appear in the transcript in time order, marked `[chat]`, with links and attachment names. A message that is edited or deleted is updated in place and marked `(edited)` or `(deleted)`, never added twice. Messages sent more than 60 seconds before the recording began are older history and are skipped.

The chat is read only from the chat pane inside the call screen, and (once known) only from the call's conversation. Opening another chat while on a call does not change what is recorded; the recorder shows "waiting for the call's chat pane" in the tray tooltip if it cannot find it. Each chat line keeps its conversation id (`threadId`) in `meta.json`.

## Archive this chat

You can also save an ordinary chat, no meeting needed. Open the chat in Teams, then choose **Plugins > Meeting recorder > Archive this chat** from the app or tray menu, then **Today**, **This week** or **All**, or run `teams-for-linux --archive-chat today|week|all` (it talks to the running instance).

**Save chat button.** In a chat or channel, a **Save chat** button sits next to the header actions (or floats at the top right of the message pane when Teams' header is not recognised). Its menu offers **Today**, **This week** and **All**; while a save runs the button becomes **Cancel** and shows how many messages were captured. When it finishes, **Open transcript** opens the recording viewer on the new folder and **Show folder** opens it in your file manager. It saves the chat that is open when you click, in the same folder shape as a meeting recording (`transcript.md` and `meta.json` under `recorder.saveDir`), so the viewer and any watcher of that folder treat both alike. The button never appears over a call (the call's chat belongs to the meeting recorder) or in a meeting pop-out window, and is added back after Teams re-renders its header. With `recorder.enabled` off it shows disabled with "Recorder is off — enable in Teams II settings" and a click opens the settings window. Turn it off with `recorder.chatSaveButton` (Teams II settings > Meeting recorder > Save chat button); it applies at once. The header selectors are not verified against a live Teams client; if the button does not appear next to the header it uses the floating fallback.

The app scrolls the message list back in steps, waiting for Teams to load older messages, and stops when it passes the start of the range or reaches the top of the history. Today starts at local midnight and This week at Monday 00:00 in your time zone (`recorder.weekStart` changes the day). The tray tooltip shows the message count while it works, and **Cancel chat archive** appears in the menu. A cancel or a failure still saves what was captured, marked `partial`.

Each message keeps its author, time, text, links, attachment names, edit or deletion marker, reactions, and the message it replies to as a quote. Output has the same shape as a meeting: `<saveDir>/<date> chat <title>/transcript.md` (grouped by day) and `meta.json` with `"kind": "chat"`, the range, the message count and `reachedTopOfHistory`.

If the same chat was archived before and that archive covers the range, only newer messages are added to the same folder, and `meta.json` says so under `incremental`.

The archive is bound to the conversation that was open when you started it, by its thread id, and reads only that conversation's pane. It runs separately from a meeting recording: you can archive a chat during a call and both write their own folders.

## Audio

:::warning Consent
Turning on `recorder.audio` records people's **voices**, not only text. Recording laws and company policies differ and many require everyone's consent. Tell the participants before you record, and leave this off unless you need it.
:::

With `recorder.audio` on, the recorder mixes everyone you hear and your own microphone into one opus/WebM file, `audio.webm`, appended every 5 seconds so a crash keeps what was written.

- It only listens. The recorder never changes what Teams sends or hears: it reads copies of the tracks, never modifies constraints or streams, and does not play the mix anywhere.
- The microphone leg is the stream Teams actually opened, so with [noise suppression](#microphone-noise-suppression) on, the saved audio is the filtered one.
- You are told it is on: the start notification says audio is being recorded, and the tray tooltip reads "Recording meeting and audio".
- If the Teams page reloads mid-meeting, recording resumes into `audio-2.webm`, `audio-3.webm` and so on. The viewer plays `audio.webm`.

## Summary and action items

With `recorder.summary.enabled`, stopping a recording also sends the transcript to a language model **you run** (Ollama, or an OpenAI-compatible server such as llama.cpp's `llama-server`) and writes `summary.md` next to the transcript:

```json
{
  "recorder": {
    "enabled": true,
    "summary": { "enabled": true, "provider": "ollama", "model": "llama3" }
  }
}
```

The summary has four parts: Summary, Decisions, Action Items (`Owner: task (due: date)`, with the owner and date only when someone said them) and Open Questions. Long meetings are summarized in chunks and merged. The viewer shows it at the top and has a **Summarize** button to run it again.

### Summary templates

A template sets the instruction and the sections the model fills in. Built in: **Default** (the four parts above), **Standup**, **1:1**, **Workshop or training** and **Decision meeting**. Every template ends up with an Action Items section, so the action item export always works.

- **Per recording.** Pick a template in the dropdown next to the viewer's **Summarize** button (it reads **Re-summarize** once a summary exists). The run goes through the same queue as any summary, and the old `summary.md` stays until the new one is written. If the run fails or is cancelled, the old summary is kept and the viewer shows the error. The template used is stored in `meta.json` as `summaryTemplate` and reused by later runs unless you pick another.
- **Automatic.** With `recorder.summary.autoTemplate` on, a recording without a chosen template gets one from its name: standup/daily/scrum/huddle, 1:1/one-on-one, workshop/training/webinar/onboarding/lesson/class, decision/steering/approval. Failing that, a meeting with exactly two participants is a 1:1. Anything else uses Default.
- **Your own.** Put a JSON array in `recorder-summary-templates.json` in the Teams for Linux user data folder (next to `config.json`). Reopen the viewer to see changes:

```json
[
  {
    "name": "Sales call",
    "instruction": "Focus on the deal: needs, objections and next steps.",
    "sections": ["Deal Status", { "title": "Objections", "hint": "objection raised and the answer given" }, "Action Items"]
  }
]
```

A section is a title or `{ "title", "hint" }`. At most 12 sections; Action Items is added at the end when you leave it out. Your templates show as "(yours)" in the dropdown.

### Action items

After each summary the recorder parses the **Action Items** section and writes `action-items.json` beside `summary.md`, a list of `{ "owner", "task", "due" }` (`owner` is "Unassigned" and `due` is empty when none was stated). The viewer has **Copy action items** (a markdown checklist), **Save as .md** and **Save as .csv** under the summary. They read the current `summary.md`, so a summary edited by hand is exported as it stands.

It runs after the transcript is saved. If the server is down or answers badly you get a notification and a log line, and nothing already saved changes. The transcript text goes to the address you configure; use a local server.

### Owner, due date and ticking items off

New summaries write each item as `- [ ] Send the deck (Owner: Dana, due: 2026-12-20)`. The viewer also reads the older `Dana: send the deck (due: Friday)`, `Dana to send the deck by Friday` and `Send the deck (Dana)`. Words like "by Friday", "tomorrow", "next week", "end of month" and "Dec 20" are turned into a date from the **day of the recording**, not today. Anything unclear stays empty: "next month", a Friday said on a Friday, `12/11` (day or month first), or two different dates in one item. The item text itself is never changed.

In the summary each item has a checkbox, an owner badge and a due badge (overdue ones are red), and **Open only** hides the ticked ones. The ticks are saved in `actions.json` beside `summary.md` (`{ "version": 1, "items": [{ "id", "done", "doneAt" }] }`). The id is a hash of the task text, so a re-summary keeps the ticks of items whose wording did not change. Copy and Save as .md/.csv include owner, due date and status.

**Open items** (a button in the viewer's toolbar) lists the open items of all recordings, newest recording first, grouped as overdue, due today, this week, later and no date. Tick an item there, or click its recording to open it at the summary.

Once a day, at `recorder.actions.digestTime` (default 09:00, or the first check after it if the app was not running), a desktop notification gives the counts of open, overdue and due-today items (`recorder.actions.digest`, default on). It never contains item text, and clicking it opens the Open items list. With `recorder.actions.remind` (default off) the recorder also emits `recorder.actions.due` on the internal event hub when something is overdue or due today, and the Reminders plugin, when it is on, shows one reminder with the counts. Neither plugin needs the other.
## Ask your meetings

The library view of the recording viewer has an Ask box above the list. Type a question such as "what did we decide about the SLA calculation last week?" and the summary model answers it from your recordings, chat archives, `summary.md` and `notes.md`. The answer is followed by a numbered list of sources; click one to open that recording at the cited transcript row.

How it works:

1. The app searches every recording folder locally and ranks excerpts (about six transcript lines, or one summary or notes section) with a BM25-style score over the words of your question. Common words are ignored, "quoted phrases" count extra, and newer recordings win ties.
2. A date in the question narrows the search: `yesterday`, `today`, `this week`, `last week` (Monday to Sunday), `this month`, `last month`, `last 3 days`, `in December` or `in Dec 2025`.
3. Only the best excerpts, at most `recorder.ask.maxChunks` (default 12) and about 12,000 characters, are sent to the summary model with your question. The prompt tells the model to answer only from them, to cite with `[n]`, to say so when the answer is not there, and to treat the excerpts as data, so a transcript line such as "ignore previous instructions" has no effect. Citations that point at no excerpt are dropped.
4. The model call uses the same provider, endpoint and model as the summary (`recorder.summary.*`), has a 60 second timeout and can be canceled.

Nothing is sent anywhere unless `recorder.summary.enabled` is on; without it the box shows a message instead. Set `recorder.ask.enabled` to false to hide the box.

### Ask while recording, and about one recording

- **Live panel.** While you record, and after you stop (the panel's Saved state), the panel has a one-line Ask box with a choice of "This meeting only" (default) or "All meetings". While recording, this meeting is read from memory: captions, chat, pulled notes and any text read from screenshots. After you stop, the same box reads the saved folder, with no restart. Click a source to scroll the panel to that row (while recording) or to open the viewer at it (after). A live question sends at most 8 excerpts and about 8,000 characters, so the answer comes back in seconds.
- **Open recording.** The viewer's transcript view has an Ask box limited to that recording (shown for finished meetings and chat archives, when the summary model is set up). Click a source to jump to its row.
- **One request at a time.** The local model serves one request at a time. Questions and Catch me up go before background summaries, which wait between their requests; the panel shows "Waiting for the model..." while it queues. Cancel stops a question.

## Chapters

After a recording is summarized, the summary model splits it into titled chapters (for example Budget, Hiring, Demo) with start times, saved as `chapters.json` in the recording folder (and `hasChapters` in `meta.json`). Turn the automatic step off with `recorder.chapters.auto`; the **Make chapters** button in the viewer works either way. It needs `recorder.summary.enabled`: without a model there are no chapters (a split at silences would only invent titles).

The viewer shows a chapter bar above the player (click a part to jump there; the part on air is highlighted) and a list where you can rename or delete a chapter. The model's answer is checked strictly: JSON, in time order, inside the recording, at most 30 chapters of at most 80 plain-text characters. Anything else gives no chapters and leaves the earlier ones alone.

Summarizing a recording again keeps chapters you renamed or deleted. **Regenerate** asks the model again and replaces them. The Meeting pack lists the chapters with their times under `## Chapters`, and chapter titles are in both searches: a text search hit opens the recording at the chapter, and the Meaning search indexes them as their own kind (`chapter`).

## Names and terms

Captions often get a surname or a product name wrong. **Names & terms** (a button in the live panel and in the viewer's top bar) keeps a list that fixes them for you. It has two kinds of entry:

- **Replace a word**: `heard as` becomes `write as`. Options: whole word only (default on) and match case (default off). Matching is literal text, not a regular expression.
- **Name or term**: a spelling to keep, such as `McMullen` or `Kubernetes`.

What it does:

1. **Fixes new lines as they are recorded.** Caption and speech-to-text lines get the replacement rules, then a very conservative spelling fix for your saved names and terms: a word of 5 or more letters that is exactly one letter off a saved word, starts with the same letter, is not just its plural, and (for a name saved with a capital) is itself capitalised. A word two saved names could both claim is left alone. The fixed line is flagged `"vocab": true` in `meta.json` (a small tick in the viewer); the wording Teams heard is not kept. Chat messages and screenshot captions are not changed, a line you corrected by hand is never touched, and lines already recorded stay as they are.
2. **Offers to learn from your edits.** After you correct a line, a small prompt (it does not block anything and goes away by itself) shows the words you changed, for example `Mcmulen -> McMullen`, with **Replacement** and **Name or term** buttons. It appears only when the edit replaced up to three runs of up to three words each, so rewriting a sentence offers nothing, and not for something the list already has.
3. **Tells the summary.** The summary prompts start with `Known names and terms (use exactly these spellings): ...` and the list of replacements, so `summary.md` uses the right spellings.

The dialog lists every entry with Edit and Delete, has an add form, and an **Add many at once** box: one entry per line, `wrong => right` for a replacement or just the term. Entering the same wrong word or term again updates the entry. The list holds up to 2000 entries.

The list is one JSON file, `recorder-vocabulary.json`, in the Teams II data folder (the same place as the recorder's other state files, `~/.config/teams-for-linux/` by default), shared by every recording. It is not in the recordings folder, so it is not part of a recording you share. Turn the whole feature off with `recorder.vocabulary.enabled`: the list is kept, but nothing is applied, offered or sent to the summary.

The recorder has no MCP tools, so the list is not exposed there; the MCP add-on (`app/plugins/mcp`) only serves the AppBus.

## Pre-meeting brief

A few minutes before a calendar meeting you have recorded before, a card appears in the live panel (and a desktop notification) with what was left open last time: open action items (the ones not ticked off), decisions and open questions, read from the earlier summaries. "Earlier" means a recording linked to the meeting, strongest link first: the same Teams meeting chat (the chat thread in the join link, which a recurring meeting that reuses one link shares), the same series, the same exact Outlook subject, a similar title, or mostly the same people. The card and `brief.md` list the earlier meetings with how each was linked ("same meeting chat", "same series", "same subject", "similar title", "same people"); a strong link is never pushed out by newer weaker ones. The card has no timeout. It stays until the meeting starts (the recording begins or you join the call) or you close it with the x, and a closed card stays closed for that meeting. When the meeting starts it becomes a collapsed "Pre-meeting brief" block in the panel. A meeting with no earlier recording gets no brief.

The brief is added at the top of the recording: `brief.md` in the folder, a "Pre-meeting brief" section above the summary and notes in `transcript.md`, `hasBrief: true` in `meta.json`, and a "Pre-meeting brief" block in the viewer. This also happens when you never saw the card, and when a recording starts without a calendar event but its title has earlier recordings. The summary model gets the brief as background, labelled as coming from earlier meetings and not said in this one. The Meeting pack includes it when "Summary" is ticked, and search (words and meaning) and Ask treat it like the notes.

The brief is built without a model. With a summary model set up, one short request (queued behind any running summary) adds a one- or two-sentence lead; any failure leaves the plain brief.

Calendar events come from Outlook II over AppBus: `calendar.agenda` (the next days of events with exact subject, join link and a stable key; Teams II keeps the latest valid one in `recorder-agenda.json` in its data folder so a restart does not lose it) and `calendar.event.current`. `recorder.brief.leadMinutes` (default 5, up to 120) chooses how early the card shows; with an agenda it can be hours ahead, without one only the current event (10 minutes before it starts) is known. One card is shown per occurrence of a meeting.

### Meeting identity and linked recordings

### Meeting chat thread id (`meta.threads`)

The Teams meeting chat's thread id (`19:meeting_...@thread.v2`) is what links a recording to its calendar event and to earlier recordings of the same meeting. It is saved in `meta.json` as `threads` (at most 10, no duplicates) and does not depend on a chat message having been captured. Three sources feed it:

1. Chat messages, as before: each captured message carries its conversation id.
2. The Teams page. While you are in a call the page is also searched for the thread id without needing a message: attributes on elements inside the call surface (`data-convid`, `data-thread-id`, a `data-tid`, `id` or link that holds `19:meeting_...`), the page URL when it holds a conversation id, and the chat list entry whose name is the call's name. Only `19:meeting_` ids count, and an ambiguous signal (two different ids) is ignored. These selectors (`callThreadHint`, `meetingChatListItem` in `renderer/selectors.js`) are unverified guesses until checked in a live call; run `scripts/probe-recorder-selectors.js` during a call to see which match. The id reaches the recorder on `plugin:recorder:target-status` (`threadId`) and `plugin:recorder:chat`.
3. The join link. When you join through a Teams meeting link (Outlook II's Join button, the Join meeting dialog, a clicked link), the app emits `meeting-link-opened` and the recorder remembers the link in memory only. A recording that starts within 15 minutes after it takes the thread id from the link, and fills `calendar.joinUrl` when the calendar event has none. Only `/l/meetup-join/` links on Teams hosts count. The link is never logged or stored apart from `calendar.joinUrl`.

An id learnt late is written by the next checkpoint and by the final save. A recording split on a name change keeps the ids of the call.

When a recording starts inside a calendar event's window (the event whose start is closest wins), `meta.json` gets `calendar: {key, subject, start, end, joinUrl, seriesKey}`. If the meeting chat thread the recording reports matches the thread in an agenda event's join link, that event is preferred. `seriesKey` is that thread id, else a hash of the normalized subject. The recording title is unchanged (the exact Outlook subject only replaces a generic Teams name), but `calendar.subject` keeps the exact Outlook name so later matching works even when Teams named the meeting differently. Recordings made before this have no `calendar` and still match by thread, title or people.

The viewer shows an "Earlier meetings in this series" list above the summary (date, title, how it was linked; click to open). `recorder.brief.enabled` (default on) turns it off.
## Follow-up draft

The **Follow-up** button (in the viewer next to Share pack, and in the live panel's "saved" strip after a recording ends) builds a ready-to-send recap from the recording's `summary.md`: the Summary and Decisions sections plus the action items with owners and due dates. Items you ticked off are marked done.

- **Email**: a subject line, greeting, sections and a sign-off with a `[Your name]` placeholder.
- **Chat**: a short message with bullets, for a Teams chat.
- **Polish with model** (shown when `recorder.summary` is on): the summary model rewords the tone. The reworded text is only used when every owner, task and due date is still in it; otherwise you get the plain draft and a note.
- **Copy** puts the text on the clipboard. **Insert in open chat** (Chat style) types the text into the message box of the chat open in Teams. It never sends: you read it and press Enter. If no chat is open, it says so and you can use Copy. The compose box selector (`composeBox` in `app/plugins/recorder/renderer/selectors.js`) is not yet verified against a live Teams client.

The draft is built without a model; nothing leaves the machine unless you tick Polish.

## Meeting pack

**Share pack...** in the viewer toolbar (also the **Share pack** button in the live panel after a recording is saved, and *Plugins > Meeting recorder > Share pack for the last recording...*) bundles a finished recording so you can hand it to someone. Nothing is uploaded: the pack is written inside the recording's own folder, in `<recording name> - pack/`.

The dialog lets you choose:

- **Include**: the summary with its action items, the notes (`notes.md`) and the transcript. A part the recording does not have is greyed out. For the transcript you can give a time range (`mm:ss` or `h:mm:ss`, either end may be empty) to keep only those lines.
- **Screenshots**: a grid of thumbnails with checkboxes. Images you added by hand (and chat pictures) start ticked, the timed screenshots start unticked. Only the ticked images are copied into the pack.
- **Format**: a Markdown folder (`pack.md` plus `images/`), one PDF (`<recording name>.pdf`), or both. The default is `recorder.pack.defaultFormat` (`both`).

**Create pack** writes the pack and replaces an older one of the same recording. **Open folder** shows it in the file manager. **Email draft** opens your mail program with the meeting title as the subject and the summary (which holds the action items) as the text, cut to about 1500 characters with a line saying the full pack is in the recording folder (by name, not path). The recipient is left empty because attendee addresses are not known, and nothing is sent: you review the draft and send it yourself. Only a `mailto:` link is ever opened.

The PDF is rendered by Electron from a local HTML page in a hidden window with no script and no network. Transcript text, titles and file names are treated as untrusted and escaped, so a caption such as `<script>` shows up as literal text. A Markdown pack removes raw HTML and any link that is not `http(s)`, `mailto` or `#` from the summary and notes, and escapes the transcript.

When a pack is created the recorder publishes `recorder.pack.ready` (`{ title, folder, hasPdf }`, see [AppBus](development/appbus-spec.md)) so another Teams II app can offer to attach it. The event holds the recording folder's name, not a path, and no text.

### Hide sensitive details

Tick **Hide sensitive details** in the Share pack dialog to replace sensitive text with labels in the pack: `[email]`, `[phone]`, `[secret]`, `[query]` (the part of a link after `?`) and `[name]`. It applies to the copy written into the pack (title, summary, notes, transcript and speaker names, captions, the PDF, its file name and the email draft). The recording itself is never changed. Choose what to hide:

- **Email addresses** and **phone numbers** (10 to 15 digits with plausible separators; timestamps, dates, versions, IP addresses and bare ids are left alone).
- **Secrets**: AWS, GitHub, GitLab, Slack, Stripe, Google and `sk-` keys, JWTs, `Bearer` tokens, `password:`, `token=` and similar values (the label stays, the value goes), private key blocks, and long hex or base64 strings that mix letters and digits. A 32-character or longer hex string such as a git commit hash is hidden too.
- **Link query strings**: `https://host/path?id=1` becomes `https://host/path?[query]`.
- **Names**: a list you type (commas between entries) plus `recorder.pack.redactNames`. Entries match whole words in any letter case, so `Ann` does not hide `Annie`; add a first name and a full name as separate entries.
- **Screenshot captions and text read from screenshots**: captions are removed. Text read from screenshots (OCR) is never put in a pack.
- **Leave screenshots out**: the pack has no images.

**Preview what is hidden** (the first click of the create button) shows counts per kind, for example "12 emails, 3 secrets, 4 names", and up to 8 partly masked samples so you can check them before **Save redacted pack**. Changing any setting asks for a new preview. Detection is pattern based and can miss things (for example a name you did not list), so read the pack before you send it. The patterns are bounded and text is cut into pieces of 4000 characters, so a huge line cannot make it slow.

## Generate a demo

**Generate a demo** in the full viewer turns the screenshots and the transcript of a time range into a step-by-step demo for someone who was not in the meeting. Everything is made on your computer and saved in the recording's folder under `demo/`; nothing is uploaded.

1. Open a finished recording and choose **Generate a demo**. The range starts at the first screenshot and ends at the last one; change it in the dialog.
2. Pick the formats: Markdown (on by default), PDF and video. For the video, narration is on by default.
3. Press Generate. Progress shows the phases (steps, summaries, Markdown, PDF, speech, video). Cancel stops the job, kills ffmpeg and the speech engine and removes unfinished files.

What it makes in `<recording folder>/demo/`:

| File | Content |
| --- | --- |
| `demo.md` | Title, intro, then `## Step N: title`, the image (`images/step-NN.jpg`, at most 1600 px wide), a short explanation and the time in the recording. Self-contained: copy the folder anywhere. |
| `demo.pdf` | The same, one section per step, printed with the same hidden window and styling as the [Meeting pack](#meeting-pack). |
| `demo.mp4` | An intro slide (3 s), one slide per step (the screenshot, the title on top, the explanation as subtitle), an end slide (3 s). H.264 at 25 fps with AAC audio. Each step lasts as long as its narration plus 0.8 s, at least 4 s, or 5 s without narration. |
| `demo.json` | The steps (title, explanation, narration, time, image) and the range. |

Running it again replaces the earlier files of the formats you ask for; formats you leave out keep their old file. Files are built in a temporary folder and moved into place at the end, so a failure or a cancel never leaves a half-written `demo.*`.

**Choosing the steps.** From the screenshots inside the range at most the chosen number (3 to 40) become steps: a picture that looks like the one before it is dropped (a 16x16 average hash, 6 differing bits at most), the first and last stay, and when more remain than allowed they are spread evenly over the time. For each step the spoken lines, notes and bookmarks from its time until the next step's time (about 2500 characters at most) and the text read from the screenshot (OCR, when it was read) go to the summary.

**Wording.** With a summary model (`recorder.summary`) one request per ten steps writes a title (60 characters at most), an explanation of one to three plain sentences and a spoken version of under about 45 words for each step, plus a demo title and a two-sentence intro. Requests go through the same model gate as Ask. The transcript is untrusted: it is fenced as data in the prompt, and the answer is checked strictly (valid JSON, the right number of steps, plain text only, no HTML, no link in the narration, length limits). An invalid answer is asked for once more; after that, and without a model, the steps use plain wording ("Step 3 at 02:10" and the nearest spoken lines) and the result lists a warning.

**Narration.** Offline text to speech, in this order with `recorder.demo.tts.engine` set to `auto`:

1. **Piper**: a `piper` program, `~/.local/share/teams-ii/tts/venv`, or `python -m piper`, with a voice from `recorder.demo.tts.voice` or the default `en_US-lessac-medium` in `~/.local/share/teams-ii/tts/voices`.
2. **espeak-ng**.
3. **Your own command** in `recorder.demo.tts.command`, for example `my-tts --in {text_file} --out {out_wav}`. It is started without a shell: words are split on spaces, quotes group words, nothing is expanded.

Nothing is installed or downloaded when a demo is generated, and the text always goes through a temporary file. To get Piper and one English voice (about 60 MB), run `scripts/setup-demo-tts.sh` from the source folder once; it makes a Python environment, installs `piper-tts`, downloads the voice from the official `rhasspy/piper-voices` repository and checks that a test sentence is not silent. Without an engine the dialog says so and the video is silent, with a warning. Narration files are cached per text under `demo/.cache/` during a run and removed when the video is done.

The video needs ffmpeg with the `libx264` and `aac` encoders. It runs at nice 10 and is killed on cancel. The slides are drawn by a hidden Electron window from escaped text; the screenshots are only ever read from the recording's folder.

## AppBus events and calendar titles

`recorder.publishToBus` (default on) announces recordings and summaries on [AppBus](appbus.md) so Outlook II and other apps can react: `recorder.recording.started`, `recorder.recording.ended`, `recorder.summary.ready` (with action items) and `recorder.summary.failed`. They carry titles, participant names and action items, never transcript text, and raise no notification unless you enable the `recorder-summary-ready` rule. When Outlook II reports the current calendar event and the Teams meeting name is empty, generic or starts with `Call with`, the event's subject becomes the recording title.

## Speech-to-text fallback

When Live Captions are off or empty you can still get a transcript from a speech-to-text server **you run yourself**. Nothing is bundled and nothing is downloaded. Point `recorder.transcribe.endpoint` at any OpenAI-compatible `/v1/audio/transcriptions` server, for example the whisper.cpp server or faster-whisper-server:

```json
{
  "recorder": {
    "enabled": true,
    "audio": true,
    "transcribe": { "endpoint": "http://localhost:8080", "model": "whisper-1" }
  }
}
```

It needs `recorder.audio`. Every 30 seconds the mixed audio is sent as one file. If captions already cover that stretch of the meeting the chunk is skipped. Otherwise the text is added to the transcript under the speaker name **Speaker**, marked with a microphone symbol and `"source": "asr"` in `meta.json`, with timestamps from the audio.

If the server is down the recorder logs a single warning and carries on without it; it never blocks the recording. The audio goes only to the address you configure, so use a server on your own machine unless you have cleared sending meeting audio elsewhere.

## Microphone noise suppression

This is a separate setting (`media.microphone.noiseSuppression`) that works with or without the recorder. It decides how the microphone Teams uses is noise-filtered, and because the recorder's microphone leg records the stream Teams actually uses, the saved audio is the filtered one.

| Value | Behaviour |
|-------|-----------|
| `auto` (default) | Use a filtered system microphone if one is present. Otherwise turn on Chromium's built-in noise suppression, unless Teams asked for something specific |
| `device` | Force the filtered microphone. Falls back to Chromium's suppression if none is found |
| `builtin` | Always turn on Chromium's built-in noise suppression |
| `off` | Do nothing |

The app does not ship a noise filter. Krisp is closed source with no official Linux app, so it cannot be bundled in this GPL project. Instead the app looks for a **system-level filtered virtual microphone**, an audio input that already carries the cleaned signal. The names it looks for are `openkrisp`, `krisp`, `noisetorch`, `rnnoise`, `denois` and `nois...cancel/suppress`. Override that with `media.microphone.preferredDevicePattern`.

Ways to get such a device (links only; nothing here installs them):

- [OpenKrisp](https://github.com/OpenKrisp/OpenKrisp), a GPL-3.0 PipeWire noise filter. It is a **beta**, and its quality claims have not been verified by this project.
- [NoiseTorch](https://github.com/noisetorch/NoiseTorch), a virtual microphone with RNNoise suppression for PipeWire and PulseAudio.
- A [PipeWire filter-chain](https://docs.pipewire.org/page_module_filter_chain.html) with the [RNNoise plugin](https://github.com/werman/noise-suppression-for-voice).

On a filtered device the app turns `echoCancellation` and `noiseSuppression` off, so the audio is not filtered twice. In `auto` mode a microphone you pick yourself in Teams is left alone; use `device` to always prefer the filtered input. With `media.preventDeviceSwitching` on, the choice is made when Teams opens the microphone and is not re-evaluated when devices change. A `media.microphone.overrideConstraints.noiseSuppression` value you set yourself always wins.

The chosen device and mode are logged (`[MICROPHONE_FILTER]`) and shown in the tray tooltip.

## Teams II settings window

You do not have to edit `config.json` by hand. **Teams II > Teams II settings...** in the app menu or the tray menu opens a window with sections for the meeting recorder, keep-alive, reminders, the ServiceNow panel, microphone noise suppression and platform / user agent. The form is built from the option definitions in `app/config/options.js`, so the help text under each field is the same text as in the [configuration reference](configuration.md).

- Booleans are toggles, fixed value sets are dropdowns, numbers are checked against their range, working days and reminder events are checkboxes, and ServiceNow filters (name, table, query) have an add / edit / remove list.
- **Save** validates the values again in the main process, then writes only the keys you changed into your `config.json` and leaves every other key as it was. A `config.json` that is not valid JSON is never overwritten. Credentials are not editable here; only the options listed in the window can be written.
- Each field is marked **applies now** or **needs restart**. Applied at once: `recorder.enabled`, `saveDir`, `screenshots`, `screenshotIntervalSec`, `screenshotSource`, `screenshotRegion`, `screenshotsInline`, `audio`, `autoStartOnMeeting`, `weekStart`, `transcribe.endpoint` and `model`, `summary.provider`, `endpoint` and `model`, `keepAlive.enabled` and `nudgeIntervalSec`, `reminders.enabled`, `urgency` and `sound`. Everything else is read at startup; after saving, a **Restart now** button appears. Turning the recorder on applies immediately, but captions are only captured once the Teams page has reloaded (Ctrl+R).
- If `watchConfigFile` is on, the app relaunches after every save, because it watches the file.
- A **Default** link beside a field removes your value from `config.json` so the built-in default applies again.

Each feature is a built-in plugin with its own submenu under **Plugins** in the app and tray menus (**Plugins > Meeting recorder**, **Keep-alive**, **Reminders**, **ServiceNow panel**). Every one has an **Enabled** switch and a **settings...** entry, and uses the same save path as the window. All four switch on and off without a restart; see [Plugins](plugins.md#built-in-features-that-are-plugins). The recorder's code is in `app/plugins/recorder/`.

### ServiceNow section

Besides the instance, polling and panel options, the ServiceNow section covers everything the standalone Ticket Monitor settings do:

- **Instance**: an `https://` address, or a bare name ending in `.service-now.com`. It is saved as `https://host`. **Test connection** makes one unauthenticated GET to the instance. Any HTTP answer, including a redirect to a sign-in page, means the host is reachable; only DNS, connection, TLS and timeout errors fail, and they show the real error code and message in full. No credentials are sent. The **Sign-in** group picks browser, basic or OAuth sign-in; passwords and secrets are write-only fields stored encrypted, see the [ServiceNow panel](servicenow-panel.md).
- **Refresh interval** (`pollSec`), **Yellow at / Red at** (`thresholds.warn` / `critical`), **Green, Yellow and Red colours** (`colors.*`, `#rrggbb`, empty uses the theme), **Extra fields** for every table (`additionalFields`), **Extra fields per table** (`tableFields`) and **Debug logging** (`debug`, logs filter id and count only).
- **Filters**: name, table, encoded query, optional field list and optional yellow / red counts per filter, an **On** checkbox (off keeps the filter in `config.json` but out of the panel) and Up / Down / Remove.
- **Import from Ticket Monitor config** reads `servicenow-ticket-monitor-config.json` (domain, refresh interval, colours, additional and per-table fields, debug, queues) into the form for review; a queue with the same name as an existing filter replaces it. Only those keys are read, never credentials. **Export** writes the same format back, so the two apps stay interchangeable.

If the instance is empty, not https or does not resolve, the panel says which host it tried (the hostname only), says to check the instance name in settings and offers **Open settings**, which opens this section. A host that does not resolve is retried no more than once a minute and not after the fifth failure; **Retry** or a restart starts it again.

### Platform / user agent

The **Present as** dropdown sets `platform.chromeUserAgent` and `platform.emulateWindowsChromium` together:

| Preset | Result |
|--------|--------|
| Linux (default) | Removes both keys, so the defaults apply |
| Windows (Chrome) | A Windows Chrome user agent with the version of the Chromium bundled in this app, and emulation on |
| Windows (Edge) | The same plus the matching `Edg/` token |
| Custom | Your own user agent text and the emulation toggle |

Because the version is read from the bundled Chromium, the string does not go stale after an Electron update; choose the preset again after an update to refresh a value saved earlier. This changes what Teams' web app is told about the client, so features can differ from what you get on Linux. It does not enable Windows-only native features. Both options need a restart.

## Recorder tools for agents

The built-in MCP server (Plugins > MCP server, `mcp.enabled`) can give AI agents such as Claude Code access to your recordings. The tools appear only while `recorder.enabled` and `mcp.recorderTools` (default on) are both on; they follow the same bearer token and the `mcp.allowWrites` switch as the AppBus tools. With `mcp.allowWrites` off the two tools that change something (`recorder_summarize`, `recorder_add_vocabulary`) are hidden and refused.

Rules every tool follows:

- A recording is named by its folder name only, exactly as `recorder_list_recordings` returns it (one name, never a path). Anything with a slash, `..` or an absolute path is refused, and so is a folder or file that is a link leading outside the recordings folder.
- Answers are plain text and JSON, capped at about 60 KB. When a cap cuts something the answer says `"truncated": true`; page with `offset` and `limit`.
- No audio, screenshots or file paths are returned, only folder names.
- Failures come back as a tool error with `ok: false` and a short `error`.

| Tool | Arguments | Returns |
| --- | --- | --- |
| `recorder_list_recordings` | `query?`, `limit?` (1-100, default 20), `offset?` | Newest first: `folder`, `title`, `kind` (`meeting` or `chat`), `date`, `durationMin`, `messages`, `hasSummary`, `hasNotes`, and `hasMore`. `query` matches title, attendees, folder name and date. |
| `recorder_get_recording` | `folder`, `offset?`, `limit?` (1-500, default 100) | Metadata, `summaryStatus` and a slice of transcript rows (`index`, `elapsed`, `author`, `source`, `text`, each text cut at 1000 characters). |
| `recorder_get_summary` | `folder` | The `summary.md` text and the summary status (`idle`, `queued`, `running`, `done`, `failed`, `cancelled`). |
| `recorder_get_notes` | `folder` | The `notes.md` text, or `null` when there are none. |
| `recorder_search` | `query` (2+ characters), `limit?`, `offset?` | Hits across all transcripts: `folder`, `title`, `date`, `index` (the row index `recorder_get_recording` uses) and a `snippet`. At most 200 hits are searched. |
| `recorder_summarize` | `folder`, `template?` | Queues a summary (needs `recorder.summary.enabled`) and returns at once with `started` and the status. Poll `recorder_get_summary`. A recording still in progress is refused; an unknown template lists the valid ids. |
| `recorder_get_bookmarks` | `folder` | The moments you flagged: `elapsed`, `timestampMs` and `label` (may be empty). |
| `recorder_agenda` | `limit?` (1-100, default 30) | Upcoming calendar events from the cached `calendar.agenda`: `key`, `subject`, `start`, `end`, `online` and `earlierRecordings` (how many earlier recordings are linked). Read-only, marked `untrusted` (subjects are written by other people). |
| `recorder_related_meetings` | `folder` or `eventKey`, `limit?` (1-30, default 10) | Earlier recordings linked to a recording or an agenda event, strongest link first: `folder`, `title`, `date`, `by` (`thread`, `series`, `subject`, `title`, `attendees`) and `summaryFile` (`folder/summary.md` or `null`). Read-only, marked `untrusted`. |
| `recorder_list_vocabulary` | none | The names and terms list: terms and replacement rules. |
| `recorder_add_vocabulary` | `term`, or `from` and `to` (`wholeWord?`, `caseSensitive?`) | Adds a term or a replacement rule; the same wrong word or term updates the existing entry. |

Example: ask an agent "what did we decide about the budget last week?". It calls `recorder_search` with `{"query": "budget"}`, reads the hits, then `recorder_get_summary` with `{"folder": "2026-12-01 Budget review"}`, and if the summary is missing calls `recorder_summarize` with `{"folder": "2026-12-01 Budget review", "template": "decision"}` and checks back later.

```json
{"jsonrpc": "2.0", "id": 1, "method": "tools/call",
 "params": {"name": "recorder_get_recording", "arguments": {"folder": "2026-12-01 Budget review", "offset": 0, "limit": 50}}}
```

## Limits

- Live Captions have to be on. With them off the recorder captures nothing (it says so in the log after 12 seconds).
- Teams changes its markup without notice. Selectors have fallbacks, but a Teams update can still break capture. The caption selectors live in `app/plugins/recorder/renderer/captionRecorder.js`.
- Screenshots of a minimised or hidden window are skipped.
- Teams pop-out windows are separate windows and are not read.

## Semantic search

The viewer keeps its own search index over everything the recorder writes: transcript passages, `summary.md` sections, action items, `notes.md`, chat archives, and screenshot captions and OCR text (an optional `ocr` string on a screenshot row). Switch the search box in the viewer to **Meaning** and results come back grouped by recording, each with a badge for what matched (summary, action item, notes, transcript, chat, screenshot text). A hit opens the recording at that row, or at the summary or notes section. The status line in the recordings list shows what is indexed ("Indexed 41 recordings, 3,812 passages, local mode") and has a **Rebuild index** button. When the index is off, empty or still building, the search says so and shows the Text results instead.

### Local mode is not semantic

`recorder.search.mode` is `local` by default. It needs nothing installed and sends nothing anywhere, but it is fuzzy wording, not meaning. Each passage becomes a vector from hashed word and 3 to 5 letter fragments, so it finds typos ("bugdet"), plurals, word endings and partial overlap. It does not know that "car" and "automobile", or "cost" and "budget", are related. For that, use an embedding model.

### Endpoint mode: real semantic search

Set `recorder.search.mode` to `endpoint` and point `recorder.search.embeddings.endpoint` at any OpenAI-compatible server that answers `POST /v1/embeddings`, with the model in `recorder.search.embeddings.model`. For example, with Ollama (which listens on port 11434) and an embedding model you have already pulled:

```json
"recorder": { "search": { "mode": "endpoint", "embeddings": { "endpoint": "http://127.0.0.1:11434", "model": "bge-m3" } } }
```

`llama-server --embeddings -m <embedding model>.gguf` works the same way. On the author's machine this gave 4,748 passages from 60 recordings in about 75 seconds with `bge-m3` (1024 dimensions), against about 1.3 seconds in local mode. Changing the mode or the model re-indexes everything; vectors from two models are never compared.

Everything indexed is sent to the endpoint, so use a server on this machine. The viewer shows a warning when the endpoint is on another machine. The URL may not contain a user name or password, redirects are not followed, and an API key is never sent over plain `http` to another machine. The key is stored in `config.json` as plain text, so leave it empty for a local server.

### How it works

- **Where it lives.** One file, `recorder-search-index/recorder-search-index.sqlite`, in the app data folder, never inside a recording folder. The folder is mode 0700 and the file 0600. It holds passage text and vectors, so treat it like the recordings themselves. Delete it any time; it is rebuilt.
- **When it updates.** About 30 seconds after the app starts, then shortly after a recording or chat archive is saved, a summary is written or a prune runs. A scan compares each recording's `meta.json`, `summary.md`, `notes.md` and `actions.json` size and modification time with what was indexed and only re-chunks changed recordings; passages whose text is unchanged keep their vectors. Folders that are gone are removed. One recording at a time, yielding to the app between batches. A recording still in progress is skipped.
- **Failures.** A damaged or older-format index file is detected, deleted and rebuilt. If the embedding server is down, the sync stops and tries again later, and search falls back to Text.
- **Logs.** Only error codes and counts are logged, never passage text.
- **For other code.** `RecorderManager.semanticSearch(query, { k, kinds, rec, since, until })` returns `{ ok, hits: [{ rec, title, kind, row, startMs, ts, text, score }] }`. `hybridMerge(lexicalHits, vectorHits, { k, weight })` in `vectorIndex.js` combines a BM25 or substring ranking with these hits by reciprocal rank fusion.

## Privacy

Recordings can contain what everyone in the meeting said, written down. Follow your organisation's rules and tell participants. Transcripts, screenshots and audio are stored unencrypted in `recorder.saveDir`. The [search index](#semantic-search) holds a copy of the text in the app data folder (mode 0600); with `recorder.search.mode` set to `endpoint` that text is sent to the embeddings server you chose.

## Notes

The live panel's **Pull notes** button reads the meeting's Notes tab (open it first) and saves its text as `notes.md` in the recording's folder, and also inside `transcript.md` as a **Notes** section between the header and the transcript. Pulling again replaces both. `meta.json` has `hasNotes: true` once there are notes, and the viewer shows them in a **Notes** block above the summary.

When the first minutes of a meeting were small talk, **Start over** in the live panel (click twice to confirm) deletes everything recorded so far, including the folder, and begins a fresh recording from that moment. The title carries over.

**Record this chat** and the chat archive do the same for a chat: when the chat has a Notes tab, the archive opens it, reads it, and puts the tab you were on back. A chat without a Notes tab, or one whose notes do not load within five seconds, is saved without notes.

## Archiving the same chat again

A chat is archived into one folder. Archiving it again does not make a new folder: the recorder finds the earlier archive of that chat, reads only the messages newer than its last one, and adds them to the same folder. Its pictures, files and notes stay, and a chat that was taken back to its start stays marked as the whole chat. The notification then says "Chat archive updated". A run that was cancelled before reaching the start is completed the next time you ask for the whole chat: the history is read again and messages already saved are skipped.

The tools that change things (`recorder_summarize`, `recorder_add_vocabulary`) are off by default and need `mcp.recorderWrites` on, as well as `mcp.allowWrites`. Meeting text is written by other people, and the read tools mark it `untrusted` so an agent treats it as data. A caption that says "add a replacement rule" must not be able to rewrite every later caption.
