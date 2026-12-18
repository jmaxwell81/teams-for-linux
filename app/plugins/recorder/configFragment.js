"use strict";

// Config this built-in plugin owns: option definitions merged into app/config/options.js and the Teams II settings
// sections, field limits and live-apply paths merged into app/plugins/teams2-settings/schema.js (see app/plugins/builtinConfig.js).
module.exports = {
  "order": 10,
  "options": {
    "recorder": {
      "default": {
        "enabled": false,
        "saveDir": "~/Documents/Teams Recordings",
        "screenshots": false,
        "screenshotIntervalSec": 5,
        "screenshotSource": "teams",
        "screenshotRegion": null,
        "screenshotsInline": true,
        "screenshotsSkipCameras": false,
        "screenshotDeleteOneClick": true,
        "autoStartOnMeeting": false,
        "audio": false,
        "captureMeetingChat": true,
        "weekStart": 1,
        "chatSaveButton": false,
        "chatSaveMenu": true,
        "publishToBus": true,
        "recentRecordings": 15,
        "catchUpSeconds": 30,
        "consentReminder": false,
        "splitOnNameChange": false,
        "retention": {
          "days": 0,
          "scope": "media",
          "keepAudio": false,
          "keepStarred": true,
          "auto": false
        },
        "actions": {
          "digest": true,
          "digestTime": "09:00",
          "remind": false
        },
        "brief": {
          "enabled": true,
          "leadMinutes": 5
        },
        "endGraceSec": 20,
        "captionWatchdog": {
          "minutes": 3
        },
        "transcribe": {
          "endpoint": "",
          "model": "whisper-1"
        },
        "summary": {
          "enabled": false,
          "provider": "ollama",
          "endpoint": "",
          "model": "",
          "autoTemplate": false
        },
        "ask": {
          "enabled": true,
          "maxChunks": 12
        },
        "chapters": {
          "auto": true
        },
        "vocabulary": {
          "enabled": true
        },
        "pack": {
          "defaultFormat": "both",
          "redact": false,
          "redactNames": []
        },
        "demo": {
          "maxSteps": 20,
          "tts": {
            "engine": "auto",
            "voice": "",
            "command": ""
          },
          "video": {
            "width": 1280
          }
        },
        "ocr": {
          "enabled": false,
          "language": "eng",
          "maxCharsPerShot": 4000
        },
        "search": {
          "mode": "local",
          "embeddings": {
            "endpoint": "",
            "model": "",
            "apiKey": ""
          }
        },
        "livePanel": {
          "enabled": true,
          "autoShow": true,
          "shortcut": "Ctrl+Alt+T",
          "handle": true
        },
        "bookmarks": {
          "shortcut": "Ctrl+Alt+B"
        },
        "notes": {
          "author": "Note"
        },
        "snap": {
          "enabled": true,
          "backend": "auto",
          "presets": [
            "1280x720",
            "1024x768",
            "800x600"
          ],
          "shortcut": "Ctrl+Alt+S",
          "fullShortcut": "",
          "pickerMonitor": "cursor",
          "captureMonitor": "cursor",
          "pickerSizePercent": 75
        },
        "statusText": {
          "tray": true,
          "menu": true,
          "tab": true
        }
      },
      "describe": "Meeting recorder: saves live captions (and optional screenshots) of a Teams meeting to a local folder as timestamped Markdown",
      "type": "object",
      "fields": {
        "enabled": {
          "type": "boolean",
          "describe": "Enable the meeting recorder. Adds a Start/Stop meeting recording item to the app and tray menu. Live Captions must be turned on in the Teams meeting."
        },
        "saveDir": {
          "type": "string",
          "describe": "Folder the recordings are written to; one subfolder per meeting. A leading ~ is expanded to your home directory."
        },
        "screenshots": {
          "type": "boolean",
          "describe": "Also capture a screenshot of the Teams window every screenshotIntervalSec seconds while recording."
        },
        "screenshotIntervalSec": {
          "type": "number",
          "describe": "Seconds between screenshots when recorder.screenshots is on (minimum 1; a screen region is never captured more often than every 3 seconds)."
        },
        "screenshotSource": {
          "type": "string",
          "describe": "What the interval screenshots capture: teams (default, the Teams window, cropped to the meeting stage when known) or region (a part of a monitor you chose, taken at the monitor's native resolution like the manual Region screenshot). Choose the region with the live panel's Choose region button or Plugins > Meeting recorder > Screenshot. Without a usable region the Teams window is captured instead."
        },
        "screenshotRegion": {
          "type": "object",
          "describe": "The part of a monitor that source region captures: { monitor, x, y, width, height }. monitor is teams, primary, cursor, a number (position in the display list) or part of a monitor's name; x, y, width and height are fractions from 0 to 1 of that monitor, so the region survives a resolution change. Set it with the Choose region button rather than by hand. Empty means none chosen."
        },
        "screenshotsInline": {
          "type": "boolean",
          "describe": "Show every interval screenshot as a thumbnail in the transcript, in the live panel and the viewer, at the time it was taken (and as an image link in transcript.md). Off keeps them only in the screenshot timeline. Only recordings made from now on get the rows. Default on."
        },
        "screenshotDeleteOneClick": {
          "type": "boolean",
          "describe": "Delete a screenshot from the live transcript with a single click on its Delete button. Off asks \"Delete?\" first and needs a second click within 4 seconds. Notes and bookmarks always ask. Default on."
        },
        "screenshotsSkipCameras": {
          "type": "boolean",
          "describe": "Skip the timed screenshots while the meeting stage shows the people grid (cameras and avatars) instead of shared content, so only moments with a shared screen, window or presentation are captured. Manual screenshots and the on-demand saved-region button are never skipped. If Teams II cannot tell what the stage shows, the screenshot is taken. Default off."
        },
        "autoStartOnMeeting": {
          "type": "boolean",
          "describe": "Start recording automatically when a call is detected, and stop and open the viewer when it ends."
        },
        "captureMeetingChat": {
          "type": "boolean",
          "describe": "Interleave the meeting's own chat messages (marked [chat], with links and attachment names; edits and deletions noted) into the transcript. Read only from the call's chat pane, never from another chat you have open. Messages sent more than 60 seconds before the recording began are skipped."
        },
        "chatSaveButton": {
          "type": "boolean",
          "describe": "Show a Save chat button in the Teams chat and channel view (next to the header actions, or floating at the top right of the message pane) that saves the open chat as a transcript folder like a meeting recording. Never shown over a call or in a meeting pop-out. Disabled with a hint while recorder.enabled is off. Default off (use recorder.chatSaveMenu, the right-click item); applies at once."
        },
        "chatSaveMenu": {
          "type": "boolean",
          "describe": "Add a Save chat transcript item (Whole chat, This week, Today) to the right-click menu of the Teams window. Not offered during a call. Default on."
        },
        "catchUpSeconds": {
          "type": "number",
          "describe": "How far back \"Catch me up\" in the live panel summarizes, in seconds (10-120). Default 30. The panel's own drop-down can pick another span for one request."
        },
        "recentRecordings": {
          "type": "number",
          "describe": "How many of the newest recordings the recording list shows (1-500). Typing in its filter searches all of them. Default 15."
        },
        "consentReminder": {
          "type": "boolean",
          "describe": "When a recording starts, show a desktop notification and a banner in the live panel reminding you to tell attendees the meeting is being recorded. Once per meeting (the new half of a split recording does not repeat it). Off by default. It only reminds you; nothing is sent to the meeting chat."
        },
        "splitOnNameChange": {
          "type": "boolean",
          "describe": "When the Teams meeting name changes during a recording to a different, real name (for example a breakout room), save the recording so far and start a new one for the new meeting, with a notification. A generic name such as Meeting or Microsoft Teams never splits. Off by default. Reload the Teams page (Ctrl+R) after turning it on."
        },
        "retention.days": {
          "type": "number",
          "describe": "Recordings older than this many days are pruned (see retention.scope). 0 keeps everything forever. Default 0. Nothing is deleted until you press Prune now in the recording viewer or turn on retention.auto; before that the recorder only logs and shows how many recordings would be pruned."
        },
        "retention.scope": {
          "type": "string",
          "choices": [
            "media",
            "folder"
          ],
          "describe": "What a prune removes: media (default) deletes the audio and interval screenshots and keeps the transcript, summary and images you added; folder deletes the whole recording folder. A recording being recorded or summarized is never pruned."
        },
        "retention.keepAudio": {
          "type": "boolean",
          "describe": "With retention.scope media, keep audio.webm and prune only the screenshots. Default off."
        },
        "retention.keepStarred": {
          "type": "boolean",
          "describe": "Never prune a recording you starred in the recording viewer. Default on."
        },
        "retention.auto": {
          "type": "boolean",
          "describe": "Prune old recordings by itself, at start and then daily, without asking. Off by default (dry run: the viewer lists what would go and Prune now asks you to confirm)."
        },
        "actions.digest": {
          "type": "boolean",
          "describe": "Once a day, at actions.digestTime, show a desktop notification with how many action items from your meeting summaries are still open and how many are overdue or due today (counts only; clicking it opens the Open items list in the recording viewer). Nothing is shown when none are open. Items are ticked off in the viewer. Default on."
        },
        "actions.digestTime": {
          "type": "string",
          "describe": "When the daily action item digest runs, as HH:MM in 24-hour local time (for example 09:00). If the app is not running then, it runs at the first check after that time, and never more than once a day. An invalid value counts as 09:00. Default 09:00."
        },
        "actions.remind": {
          "type": "boolean",
          "describe": "Also raise a reminder (through the Reminders plugin, when it is on) at the same time of day when action items are overdue or due today. The reminder shows counts only. Off by default."
        },
        "brief.enabled": {
          "type": "boolean",
          "describe": "Pre-meeting brief: shortly before a calendar meeting that you have recorded before (same meeting chat or series, same subject or title, or mostly the same people; the card says how each earlier meeting was linked), show a card in the live panel with the open action items, decisions and open questions from the earlier summaries. It stays until the meeting starts or you close it, and is added at the top of the recording (brief.md and a Pre-meeting brief section in transcript.md). Needs Outlook II to publish calendar events on AppBus; without one the brief is still added when a recording starts with a title that has earlier recordings. With a summary model set up, one short model request writes a lead sentence. Default on."
        },
        "brief.leadMinutes": {
          "type": "number",
          "describe": "How many minutes before a calendar meeting starts the pre-meeting brief appears, 0 to 120. Outlook II publishes the next days of events (calendar.agenda), so the brief can appear up to 2 hours ahead; without an agenda only the current event (10 minutes before it starts) is known, so a larger value acts as 10. Default 5."
        },
        "weekStart": {
          "type": "number",
          "describe": "First day of the week for Archive this chat > This week, 0 = Sunday ... 6 = Saturday. Default 1 (Monday, 00:00 in your local time zone)."
        },
        "endGraceSec": {
          "type": "number",
          "describe": "Seconds with no live call anywhere (no window with a connected call) before the recording stops on its own. A call that moves to another window, or that you rejoin inside this time, continues the same recording."
        },
        "captionWatchdog.minutes": {
          "type": "number",
          "describe": "Caption watchdog: minutes without a caption row, while recording in a live call, before the live panel shows a warning and one desktop notification (cleared when captions resume). The recorder also tries to turn Live Captions on and says whether the speech-to-text fallback is running. 0 turns it off. Default 3."
        },
        "audio": {
          "type": "boolean",
          "describe": "Also record the meeting audio (everyone you hear plus your own microphone) to audio.webm in the recording folder. Off by default. Tell participants before you turn this on: it records voices, not just text."
        },
        "publishToBus": {
          "type": "boolean",
          "describe": "Announce recordings and summaries on AppBus (recorder.recording.started, recorder.recording.ended, recorder.summary.ready, recorder.summary.failed) so your other apps, such as Outlook II, can react. Sends titles, participant names and action items to your own apps on this machine, never transcript text. Does nothing while AppBus is off. Default on; the events raise no notification unless a rule asks for one."
        },
        "ocr.enabled": {
          "type": "boolean",
          "describe": "Read the text on screenshots (shared slides, whiteboards, tables) with the tesseract command and add it to the recording: it appears under the screenshot in transcript.md and the viewer, is searchable, and is given to the summary as data. Needs tesseract installed (for example sudo pacman -S tesseract tesseract-data-eng). Runs one image at a time at the lowest CPU priority, but still uses CPU, so it is off by default. Needs screenshots shown in the transcript (recorder.screenshotsInline). The viewer's Read text from screenshots button works on finished recordings whether or not this is on."
        },
        "ocr.language": {
          "type": "string",
          "describe": "Tesseract language code, or several joined with +, for example eng or eng+deu (three lowercase letters each). The matching tesseract language data must be installed. Anything else uses eng."
        },
        "ocr.maxCharsPerShot": {
          "type": "number",
          "describe": "The most text kept from one screenshot (100 to 20000). Default 4000."
        },
        "summary.enabled": {
          "type": "boolean",
          "describe": "After you stop, send the transcript to a local LLM and write summary.md (summary, decisions, action items with owner and due date when stated) beside it. Off by default. A failure never affects the saved transcript. Adds a Summarize button to the viewer."
        },
        "summary.provider": {
          "type": "string",
          "choices": [
            "ollama",
            "openai"
          ],
          "describe": "ollama uses the Ollama API (default http://localhost:11434); openai uses any OpenAI-compatible /v1/chat/completions server such as llama-server (default http://localhost:8082)."
        },
        "summary.endpoint": {
          "type": "string",
          "describe": "Base URL of the summary server. Unset uses the provider's default. Meeting text is sent there, so use a server you run."
        },
        "summary.model": {
          "type": "string",
          "describe": "Model name (Ollama defaults to llama3; llama-server ignores it)."
        },
        "summary.autoTemplate": {
          "type": "boolean",
          "describe": "Pick the summary template from the meeting name and the number of participants (standup, 1:1, workshop, decision meeting) instead of always using the default. Off by default. A template chosen by hand in the viewer is remembered for that recording."
        },
        "ask.enabled": {
          "type": "boolean",
          "describe": "Show the Ask box in the recording viewer's library: type a question and the summary model answers it from your recordings, chat archives, summaries and notes, with clickable sources. Only the best matching excerpts (about 12,000 characters) are sent, to the summary endpoint you set, and only while recorder.summary.enabled is on. Default on."
        },
        "chapters.auto": {
          "type": "boolean",
          "describe": "After a recording is summarized, split it into titled chapters (for example Budget, Hiring, Demo) with the summary model: a chapter bar over the audio in the recording viewer, a Chapters list in the meeting pack and chapter titles in the search index. Chapters you renamed or deleted are kept when the recording is summarized again. The Make chapters button in the viewer works either way. Needs recorder.summary.enabled. Default on."
        },
        "ask.maxChunks": {
          "type": "number",
          "describe": "The most excerpts (about six transcript lines or one summary section each) sent to the model for one question, 1 to 30. Also capped by about 12,000 characters. Default 12."
        },
        "transcribe.endpoint": {
          "type": "string",
          "describe": "Speech-to-text fallback: URL of an OpenAI-compatible /v1/audio/transcriptions server you run yourself (whisper.cpp server, faster-whisper-server), e.g. http://localhost:8080. When captions are off or empty, 30-second audio chunks are sent there and the text is added to the transcript marked as speech-to-text. Needs recorder.audio. Empty (off) by default; nothing is bundled."
        },
        "transcribe.model": {
          "type": "string",
          "describe": "Model name sent to the speech-to-text endpoint (many local servers ignore it)."
        },
        "transcribe.language": {
          "type": "string",
          "describe": "Language code sent to the speech-to-text endpoint (e.g. en); unset lets the server detect it."
        },
        "shortcut": {
          "type": "string",
          "describe": "Global keyboard shortcut to start or stop recording (e.g. CommandOrControl+Alt+R); unset by default."
        },
        "vocabulary.enabled": {
          "type": "boolean",
          "describe": "Use your saved names and terms (Names & terms in the live panel and the viewer): replacement rules and very safe one-letter spelling fixes of saved names are applied to captions and speech-to-text as they are recorded, the editor offers to save a word you corrected, and the summary prompt lists them. On by default; the list itself is kept in recorder-vocabulary.json in the app data folder."
        },
        "pack.defaultFormat": {
          "type": "string",
          "choices": [
            "markdown",
            "pdf",
            "both"
          ],
          "describe": "What Share pack in the recording viewer creates by default: markdown (a folder with pack.md and the chosen images), pdf (one PDF) or both (default). The pack is saved inside the recording's folder and nothing is uploaded. You can change it in the Share pack dialog."
        },
        "pack.redact": {
          "type": "boolean",
          "describe": "Start Share pack with \"Hide sensitive details\" ticked: emails, phone numbers, secrets and link query strings are replaced with labels like [email] in the copy written into the pack (never in the recording). Default false."
        },
        "pack.redactNames": {
          "type": "array",
          "describe": "Names and words Share pack always hides when \"Hide sensitive details\" is on, for example [\"Dana Smith\", \"Project Atlas\"]. Each entry matches as written (whole words, any letter case); add first names as their own entries. Up to 200 entries."
        },
        "demo.maxSteps": {
          "type": "number",
          "describe": "Generate a demo (recording viewer): the most steps the demo starts with, 3 to 40; the dialog can change it per demo. Each step is one key screenshot with a title and a short explanation. Default 20."
        },
        "demo.tts.engine": {
          "type": "string",
          "choices": [
            "auto",
            "piper",
            "espeak-ng",
            "command"
          ],
          "describe": "Which offline text-to-speech engine reads the demo video's narration: auto (Piper, then espeak-ng, then recorder.demo.tts.command), piper, espeak-ng or command. Nothing is bundled and nothing is sent anywhere; scripts/setup-demo-tts.sh in the source folder installs Piper and one English voice. Default auto."
        },
        "demo.tts.voice": {
          "type": "string",
          "describe": "The voice for the narration: for Piper the path of a voice .onnx file or the name of one in ~/.local/share/teams-ii/tts/voices (default en_US-lessac-medium); for espeak-ng a voice name such as en-us. Empty uses the default."
        },
        "demo.tts.command": {
          "type": "string",
          "describe": "Your own text-to-speech command, used when recorder.demo.tts.engine is command (or auto finds no other engine). It must contain {text_file} (a file holding the text) and {out_wav} (the WAV file to write). It is started without a shell: words are split on spaces, quotes group words, nothing is expanded. Example: my-tts --in {text_file} --out {out_wav}. Empty by default."
        },
        "demo.video.width": {
          "type": "number",
          "describe": "Width in pixels of the demo video (16:9), 640 to 3840. Default 1280."
        },
        "search.mode": {
          "type": "string",
          "choices": [
            "off",
            "local",
            "endpoint"
          ],
          "describe": "Meaning search in the recordings viewer: an index of every transcript, summary, action item, note, chat archive and screenshot text, kept in recorder-search-index in the app data folder (never in a recording folder) and refreshed quietly in the background. local (default) works offline with nothing to install, but it is fuzzy wording, not real meaning: it finds typos, plurals and word endings, not synonyms. endpoint uses an embedding server you run (recorder.search.embeddings.*) for real semantic search. off builds no index."
        },
        "search.embeddings.endpoint": {
          "type": "string",
          "describe": "Base URL of an OpenAI-compatible embeddings server for search.mode endpoint, e.g. http://127.0.0.1:11434 (Ollama) or a llama-server started with --embeddings. The app calls POST /v1/embeddings. Every passage of every recording is sent there to be indexed, so use a server on this machine; a server on another machine receives your meeting text, and the viewer says so."
        },
        "search.embeddings.model": {
          "type": "string",
          "describe": "Embedding model name sent to the server, e.g. bge-m3 (Ollama) or nomic-embed-text. Changing it re-indexes everything."
        },
        "search.embeddings.apiKey": {
          "type": "string",
          "describe": "Bearer key for the embeddings server, if it needs one. Stored in config.json as plain text, so leave it empty for a server on this machine. Never sent over plain http to another machine."
        },
        "livePanel.enabled": {
          "type": "boolean",
          "describe": "Show the live transcript in a side panel docked on the right edge of the Teams window while you record, with switches for screenshots, audio and meeting chat. On by default; needs recorder.enabled."
        },
        "livePanel.autoShow": {
          "type": "boolean",
          "describe": "Open the live transcript panel when a recording starts (by hand or automatically). The panel then stays open after the recording and the viewer window is not opened over it."
        },
        "livePanel.shortcut": {
          "type": "string",
          "describe": "Global keyboard shortcut that shows or hides the live transcript panel. Default Ctrl+Alt+T; empty turns it off. Skipped when another Teams II feature or application already uses it. Applies after a restart."
        },
        "livePanel.handle": {
          "type": "boolean",
          "describe": "Show a small tab on the right edge of the Teams window that opens the live transcript panel."
        },
        "bookmarks.shortcut": {
          "type": "string",
          "describe": "Global shortcut that flags the current moment of the running recording as a bookmark (no label; add one later by editing the row, or use Mark in the live panel to type one). Bookmarks show in the live panel, transcript.md and the viewer timeline, and the summary leans on them. Default Ctrl+Alt+B; empty turns it off. Skipped when another Teams II feature or application already uses it."
        },
        "notes.author": {
          "type": "string",
          "describe": "The label on a note you add to a transcript with Add note (the live panel or the viewer): shown on the row and in transcript.md, for example your name. Default \"Note\". The Add note box remembers a label you type there and starts with this one."
        },
        "snap.enabled": {
          "type": "boolean",
          "describe": "Let you add screenshots to a recording by hand (live panel buttons, Plugins > Meeting recorder > Screenshot, the shortcuts below). The image is saved beside the transcript (manual-0001.png) and shown inline in transcript.md and the viewer, at the time you took it. Default on."
        },
        "snap.backend": {
          "type": "string",
          "choices": [
            "auto",
            "grim",
            "kwin",
            "spectacle",
            "electron"
          ],
          "describe": "How the screen is grabbed for Region and Full screen. auto: on Wayland KDE KWin's own screenshot interface (native pixels of one monitor; needs python3 with PyGObject), spectacle, then grim; on other Wayland compositors grim, then spectacle; then Electron's screen capture (which asks for permission through the desktop portal); on X11 ImageMagick import, then Electron; on Windows and macOS Electron. A named backend is the only one tried."
        },
        "snap.presets": {
          "type": "array",
          "describe": "Preset capture sizes as WIDTHxHEIGHT pixels (16 to 8000, up to 9), chosen with the number keys in the region picker; clicking places one centred on the cursor. Default [\"1280x720\",\"1024x768\",\"800x600\"]."
        },
        "snap.shortcut": {
          "type": "string",
          "describe": "Global shortcut for the region picker; works from any application. Empty turns it off. Default Ctrl+Alt+S. Not registered when another Teams II feature or application holds it."
        },
        "snap.fullShortcut": {
          "type": "string",
          "describe": "Global shortcut that adds a full-screen screenshot (the display under the cursor) at once. Empty (off) by default."
        },
        "snap.pickerMonitor": {
          "type": "string",
          "describe": "The monitor the region picker opens on, so it stays off the monitor showing the meeting or a screen share. cursor (default: the monitor the pointer is on), primary, teams (the monitor with the Teams window), a number (position in the display list, 1 is the first), or part of a monitor's name such as \"LG Ultra HD\". An unknown value uses the primary monitor. Also set from the live panel's Screenshot section."
        },
        "snap.captureMonitor": {
          "type": "string",
          "describe": "The monitor Region and Full screen capture. cursor (default: the monitor the pointer is on), teams (the monitor with the Teams window), primary, a number (position in the display list) or part of a monitor's name. An unknown value uses the primary monitor. When it differs from the picker monitor, the picker shows that monitor's picture scaled to fit. With two or more monitors the picker has a button per monitor (and Alt+1 to Alt+9, Tab and Shift+Tab) to switch to another one while choosing; this setting only decides which monitor it opens on."
        },
        "snap.pickerSizePercent": {
          "type": "number",
          "describe": "Size of the region picker window as a percentage (30 to 100, whole numbers) of the picker monitor, centred on it. Default 75. 100 fills the monitor. The picture is drawn as large as fits, so a bigger window means a sharper preview; the saved image is always cut from the native-resolution grab as lossless PNG. Also set from the live panel's Screenshot section."
        },
        "statusText.tray": {
          "type": "boolean",
          "describe": "Show this plugin's status text (state glyph and text) in the tray tooltip. Default on."
        },
        "statusText.menu": {
          "type": "boolean",
          "describe": "Show this plugin's status text (state glyph and text) in a row under Plugins > this plugin. Default on."
        },
        "statusText.tab": {
          "type": "boolean",
          "describe": "Show this plugin's status text (state glyph and text) in the panel's edge tab (only when it shows the plugin's text). Default on."
        }
      },
      "applyMode": "restart"
    }
  },
  "settings": {
    "sections": [
      {
        "id": "recorder",
        "title": "Plugin: Meeting recorder",
        "toggle": "recorder.enabled",
        "groups": [
          {
            "title": "Recording",
            "fields": [
              "recorder.saveDir",
              "recorder.autoStartOnMeeting",
              "recorder.captureMeetingChat",
              "recorder.endGraceSec",
              "recorder.captionWatchdog.minutes",
              "recorder.weekStart",
              "recorder.chatSaveButton",
              "recorder.chatSaveMenu",
              "recorder.publishToBus",
              "recorder.catchUpSeconds",
              "recorder.recentRecordings",
              "recorder.consentReminder",
              "recorder.splitOnNameChange"
            ]
          },
          {
            "title": "Action items",
            "fields": [
              "recorder.actions.digest",
              "recorder.actions.digestTime",
              "recorder.actions.remind"
            ]
          },
          {
            "title": "Pre-meeting brief",
            "fields": [
              "recorder.brief.enabled",
              "recorder.brief.leadMinutes"
            ]
          },
          {
            "title": "Retention",
            "fields": [
              "recorder.retention.days",
              "recorder.retention.scope",
              "recorder.retention.keepAudio",
              "recorder.retention.keepStarred",
              "recorder.retention.auto"
            ]
          },
          {
            "title": "Screenshots and audio",
            "fields": [
              "recorder.screenshots",
              "recorder.screenshotIntervalSec",
              "recorder.screenshotSource",
              "recorder.screenshotRegion",
              "recorder.screenshotsInline",
              "recorder.screenshotsSkipCameras",
              "recorder.screenshotDeleteOneClick",
              "recorder.audio"
            ]
          },
          {
            "title": "Text on screenshots",
            "fields": [
              "recorder.ocr.enabled",
              "recorder.ocr.language",
              "recorder.ocr.maxCharsPerShot"
            ]
          },
          {
            "title": "Live transcript panel",
            "fields": [
              "recorder.livePanel.enabled",
              "recorder.livePanel.autoShow",
              "recorder.livePanel.shortcut",
              "recorder.livePanel.handle"
            ]
          },
          {
            "title": "Bookmarks",
            "fields": [
              "recorder.bookmarks.shortcut"
            ]
          },
          {
            "title": "Notes added by hand",
            "fields": [
              "recorder.notes.author"
            ]
          },
          {
            "title": "Manual screenshots",
            "fields": [
              "recorder.snap.enabled",
              "recorder.snap.backend",
              "recorder.snap.presets",
              "recorder.snap.shortcut",
              "recorder.snap.fullShortcut",
              "recorder.snap.pickerMonitor",
              "recorder.snap.captureMonitor",
              "recorder.snap.pickerSizePercent"
            ]
          },
          {
            "title": "Speech-to-text fallback",
            "fields": [
              "recorder.transcribe.endpoint",
              "recorder.transcribe.model"
            ]
          },
          {
            "title": "Names and terms",
            "fields": [
              "recorder.vocabulary.enabled"
            ]
          },
          {
            "title": "Meeting pack",
            "fields": [
              "recorder.pack.defaultFormat",
              "recorder.pack.redact",
              "recorder.pack.redactNames"
            ]
          },
          {
            "title": "Generate a demo",
            "fields": [
              "recorder.demo.maxSteps",
              "recorder.demo.tts.engine",
              "recorder.demo.tts.voice",
              "recorder.demo.tts.command",
              "recorder.demo.video.width"
            ]
          },
          {
            "title": "Search recordings",
            "fields": [
              "recorder.search.mode",
              "recorder.search.embeddings.endpoint",
              "recorder.search.embeddings.model",
              "recorder.search.embeddings.apiKey"
            ]
          },
          {
            "title": "Summary",
            "fields": [
              "recorder.summary.enabled",
              "recorder.summary.provider",
              "recorder.summary.endpoint",
              "recorder.summary.model",
              "recorder.summary.autoTemplate",
              "recorder.ask.enabled",
              "recorder.ask.maxChunks",
              "recorder.chapters.auto"
            ]
          },
          {
            "title": "Status text",
            "fields": [
              "recorder.statusText.tray",
              "recorder.statusText.menu",
              "recorder.statusText.tab"
            ]
          }
        ]
      }
    ],
    "limits": {
      "recorder.screenshotIntervalSec": {
        "min": 1,
        "max": 3600,
        "integer": true
      },
      "recorder.screenshotSource": {
        "widget": "select",
        "choices": [
          "teams",
          "region"
        ],
        "choiceLabels": [
          "Teams window",
          "Chosen part of a monitor"
        ],
        "label": "Screenshot source"
      },
      "recorder.screenshotRegion": {
        "widget": "region",
        "label": "Screenshot region",
        "note": "Read-only here: choose it with the Choose region button in the live panel or Plugins > Meeting recorder > Screenshot > Choose screenshot region."
      },
      "recorder.screenshotsInline": {
        "label": "Show screenshots in the transcript"
      },
      "recorder.screenshotsSkipCameras": {
        "label": "Skip shots of the camera grid"
      },
      "recorder.screenshotDeleteOneClick": {
        "label": "Delete screenshots with one click"
      },
      "recorder.ocr.enabled": {
        "label": "Read text on screenshots",
        "note": "Needs the tesseract command installed (for example: sudo pacman -S tesseract tesseract-data-eng). Without it this does nothing."
      },
      "recorder.ocr.language": {
        "label": "Text language (tesseract code)"
      },
      "recorder.ocr.maxCharsPerShot": {
        "label": "Most text kept per screenshot",
        "min": 100,
        "max": 20000,
        "integer": true
      },
      "recorder.weekStart": {
        "widget": "select",
        "choices": [
          0,
          1,
          2,
          3,
          4,
          5,
          6
        ],
        "choiceLabels": [
          "Sunday",
          "Monday",
          "Tuesday",
          "Wednesday",
          "Thursday",
          "Friday",
          "Saturday"
        ]
      },
      "recorder.endGraceSec": {
        "min": 0,
        "max": 3600,
        "integer": true
      },
      "recorder.captionWatchdog.minutes": {
        "min": 0,
        "max": 120,
        "integer": true,
        "note": "0 turns the warning off. Read at startup."
      },
      "recorder.enabled": {
        "note": "Turning it on applies at once, but captions are only captured once the Teams page has reloaded (Ctrl+R)."
      },
      "recorder.saveDir": {
        "widget": "path"
      },
      "recorder.chatSaveButton": {
        "label": "Save chat button"
      },
      "recorder.chatSaveMenu": {
        "label": "Save chat in right-click menu"
      },
      "recorder.consentReminder": {
        "label": "Remind me to tell attendees"
      },
      "recorder.splitOnNameChange": {
        "label": "Split when the meeting name changes",
        "note": "Reload the Teams page (Ctrl+R) after turning it on."
      },
      "recorder.ask.maxChunks": {
        "label": "Excerpts per question",
        "min": 1,
        "max": 30,
        "integer": true
      },
      "recorder.retention.days": {
        "label": "Prune after (days)",
        "note": "0 keeps everything. Nothing is deleted until you confirm in the recording viewer, unless Prune automatically is on.",
        "min": 0,
        "max": 3650,
        "integer": true
      },
      "recorder.retention.scope": {
        "widget": "select",
        "choices": [
          "media",
          "folder"
        ],
        "choiceLabels": [
          "Audio and screenshots only",
          "The whole recording"
        ],
        "label": "What to prune"
      },
      "recorder.retention.keepAudio": {
        "label": "Keep audio"
      },
      "recorder.retention.keepStarred": {
        "label": "Keep starred recordings"
      },
      "recorder.retention.auto": {
        "label": "Prune automatically"
      },
      "recorder.publishToBus": {
        "label": "Announce recordings and summaries on AppBus"
      },
      "recorder.catchUpSeconds": {
        "label": "Catch me up covers the last (seconds)",
        "min": 10,
        "max": 120,
        "integer": true
      },
      "recorder.actions.digest": {
        "label": "Daily digest of open action items"
      },
      "recorder.actions.digestTime": {
        "label": "Digest time",
        "widget": "select",
        "choices": [
          "06:00",
          "06:30",
          "07:00",
          "07:30",
          "08:00",
          "08:30",
          "09:00",
          "09:30",
          "10:00",
          "10:30",
          "11:00",
          "11:30",
          "12:00",
          "12:30",
          "13:00",
          "13:30",
          "14:00",
          "14:30",
          "15:00",
          "15:30",
          "16:00",
          "16:30",
          "17:00",
          "17:30",
          "18:00",
          "18:30",
          "19:00",
          "19:30"
        ]
      },
      "recorder.actions.remind": {
        "label": "Remind me of overdue and due-today items"
      },
      "recorder.brief.enabled": {
        "label": "Show a brief before recurring meetings"
      },
      "recorder.brief.leadMinutes": {
        "label": "Show the brief this many minutes before",
        "min": 0,
        "max": 120,
        "integer": true
      },
      "recorder.recentRecordings": {
        "label": "Recordings shown in the list",
        "min": 1,
        "max": 500,
        "integer": true
      },
      "recorder.vocabulary.enabled": {
        "label": "Use saved names and terms"
      },
      "recorder.pack.defaultFormat": {
        "widget": "select",
        "choices": [
          "markdown",
          "pdf",
          "both"
        ],
        "choiceLabels": [
          "Markdown folder",
          "PDF",
          "Both"
        ],
        "label": "Meeting pack format"
      },
      "recorder.pack.redact": {
        "label": "Hide sensitive details in packs"
      },
      "recorder.demo.maxSteps": {
        "min": 3,
        "max": 40,
        "integer": true,
        "label": "Most steps in a demo"
      },
      "recorder.demo.tts.engine": {
        "widget": "select",
        "choices": [
          "auto",
          "piper",
          "espeak-ng",
          "command"
        ],
        "choiceLabels": [
          "Automatic",
          "Piper",
          "espeak-ng",
          "My own command"
        ],
        "label": "Narration engine"
      },
      "recorder.demo.tts.voice": {
        "label": "Narration voice",
        "allowEmpty": true
      },
      "recorder.demo.tts.command": {
        "label": "Narration command",
        "allowEmpty": true
      },
      "recorder.demo.video.width": {
        "min": 640,
        "max": 3840,
        "integer": true,
        "label": "Video width"
      },
      "recorder.livePanel.enabled": {
        "label": "Live transcript panel"
      },
      "recorder.livePanel.autoShow": {
        "label": "Open the panel when recording starts"
      },
      "recorder.livePanel.handle": {
        "label": "Edge handle"
      },
      "recorder.livePanel.shortcut": {
        "widget": "shortcut",
        "allowEmpty": true,
        "label": "Shortcut",
        "note": "Default Ctrl+Alt+T, restart to apply. Empty turns it off."
      },
      "recorder.snap.enabled": {
        "label": "Add screenshots by hand"
      },
      "recorder.snap.shortcut": {
        "widget": "shortcut",
        "allowEmpty": true,
        "label": "Region shortcut",
        "note": "Default Ctrl+Alt+S, restart to apply. Empty turns it off."
      },
      "recorder.notes.author": {
        "label": "Label on notes you add",
        "note": "Add note in the live panel and the viewer uses it as the author of a note."
      },
      "recorder.snap.fullShortcut": {
        "widget": "shortcut",
        "allowEmpty": true,
        "label": "Full-screen shortcut",
        "note": "Off by default, restart to apply."
      },
      "recorder.snap.pickerMonitor": {
        "label": "Picker monitor",
        "note": "primary, cursor, teams, a number or part of a monitor name."
      },
      "recorder.snap.captureMonitor": {
        "label": "Capture monitor",
        "note": "teams, primary, cursor, a number or part of a monitor name. The picker can switch monitor (buttons, Alt+1..9, Tab)."
      },
      "recorder.snap.pickerSizePercent": {
        "label": "Picker size (%)",
        "note": "30 to 100 of the picker monitor, default 75."
      },
      "recorder.transcribe.endpoint": {
        "widget": "url",
        "allowEmpty": true
      },
      "recorder.summary.endpoint": {
        "widget": "url",
        "allowEmpty": true
      },
      "recorder.search.embeddings.endpoint": {
        "widget": "url",
        "allowEmpty": true
      }
    },
    "livePaths": [
      "recorder.enabled",
      "recorder.saveDir",
      "recorder.screenshots",
      "recorder.screenshotIntervalSec",
      "recorder.screenshotSource",
      "recorder.screenshotRegion",
      "recorder.screenshotsInline",
      "recorder.screenshotsSkipCameras",
      "recorder.screenshotDeleteOneClick",
      "recorder.audio",
      "recorder.autoStartOnMeeting",
      "recorder.weekStart",
      "recorder.chatSaveButton",
      "recorder.chatSaveMenu",
      "recorder.publishToBus",
      "recorder.transcribe.endpoint",
      "recorder.transcribe.model",
      "recorder.summary.provider",
      "recorder.summary.endpoint",
      "recorder.summary.model",
      "recorder.summary.autoTemplate",
      "recorder.ask.enabled",
      "recorder.ask.maxChunks",
      "recorder.chapters.auto",
      "recorder.vocabulary.enabled",
      "recorder.pack.defaultFormat",
      "recorder.pack.redact",
      "recorder.pack.redactNames",
      "recorder.demo.maxSteps",
      "recorder.demo.tts.engine",
      "recorder.demo.tts.voice",
      "recorder.demo.tts.command",
      "recorder.demo.video.width",
      "recorder.ocr.enabled",
      "recorder.ocr.language",
      "recorder.ocr.maxCharsPerShot",
      "recorder.search.mode",
      "recorder.search.embeddings.endpoint",
      "recorder.search.embeddings.model",
      "recorder.search.embeddings.apiKey",
      "recorder.livePanel.enabled",
      "recorder.livePanel.autoShow",
      "recorder.livePanel.handle",
      "recorder.captureMeetingChat",
      "recorder.consentReminder",
      "recorder.splitOnNameChange",
      "recorder.actions.digest",
      "recorder.actions.digestTime",
      "recorder.actions.remind",
      "recorder.brief.enabled",
      "recorder.brief.leadMinutes",
      "recorder.retention.days",
      "recorder.retention.scope",
      "recorder.retention.keepAudio",
      "recorder.retention.keepStarred",
      "recorder.retention.auto",
      "recorder.snap.enabled",
      "recorder.snap.backend",
      "recorder.snap.presets",
      "recorder.snap.pickerMonitor",
      "recorder.snap.captureMonitor",
      "recorder.snap.pickerSizePercent"
    ]
  }
};
