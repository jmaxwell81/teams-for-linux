const { shell } = require("electron");
const buildProfilesMenu = require("./profilesMenu");
const buildThemesMenu = require("./themesMenu");
const themeIcon = require("./themeIcon");

// "Teams II": the settings window and quick toggles that reflect the running
// state. A toggle goes through the same validate, write and live-apply path as
// the window, so tray and window cannot disagree.
function buildTeamsIIMenu(Menus) {
  const toggle = (label, dotted) => ({
    label,
    type: "checkbox",
    checked: Menus.getSetting(dotted) === true,
    click: () => Menus.toggleSetting(dotted),
  });
  // ServiceNow, the recorder and every other plugin live under Plugins (buildPluginsMenu), not here.
  return {
    label: "Teams II",
    submenu: [
      { label: "Teams II settings...", click: () => Menus.showTeamsIISettings() },
      { type: "separator" },
      toggle("Keep-alive", "keepAlive.enabled"),
      toggle("Reminders", "reminders.enabled"),
    ],
  };
}

// Plugins > ServiceNow, Plugins > Meeting recorder, Plugins > <any other plugin>: each plugin's own
// switches and actions in one submenu, the same on the app menu and the tray.
function buildPluginsMenu(Menus) {
  const toggle = (label, dotted) => ({ label, type: "checkbox", checked: Menus.getSetting(dotted) === true, click: () => Menus.toggleSetting(dotted) });
  const serviceNow = {
    label: "ServiceNow",
    submenu: Menus.isServiceNowReady()
      ? [
          { label: "Show panel", click: () => Menus.showServiceNow() },
          { label: "Panel visible", type: "checkbox", checked: Menus.isServiceNowVisible(), click: () => Menus.toggleServiceNow() },
          { label: "Pin panel", type: "checkbox", checked: Menus.isServiceNowPinned(), click: () => Menus.pinServiceNow() },
          { type: "separator" },
          { label: "ServiceNow settings...", click: () => Menus.showTeamsIISettings("servicenow") },
        ]
      : [
          { label: "Off (enable in settings)", enabled: false },
          { label: "ServiceNow settings...", click: () => Menus.showTeamsIISettings("servicenow") },
        ],
  };
  const recorderOn = Menus.configGroup.startupConfig.recorder?.enabled === true;
  const recorder = {
    label: "Meeting recorder",
    submenu: [
      toggle("Enabled", "recorder.enabled"),
      ...(recorderOn
        ? [
            { type: "separator" },
            { label: Menus.getRecorderMenuLabel(), click: () => Menus.toggleRecorder() },
            ...(Menus.isRecorderLiveReady() ? [{ label: "Live transcript panel", type: "checkbox", checked: Menus.isRecorderLiveVisible(), click: () => Menus.toggleRecorderLive() }] : []),
            { label: "Meeting recordings...", click: () => Menus.showRecordings() },
            Menus.recorderManager?.isArchiving()
              ? { label: "Cancel chat archive", click: () => Menus.cancelChatArchive() }
              : {
                  label: "Archive this chat",
                  submenu: [
                    { label: "Today", click: () => Menus.archiveChat("today") },
                    { label: "This week", click: () => Menus.archiveChat("week") },
                    { label: "All", click: () => Menus.archiveChat("all") },
                  ],
                },
          ]
        : []),
      { type: "separator" },
      { label: "Recorder settings...", click: () => Menus.showTeamsIISettings("recorder") },
    ],
  };
  const others = Menus.pluginMenuGroups().map(({ name, items }) => ({ label: name, submenu: items }));
  return { label: "Plugins", submenu: [serviceNow, recorder, ...others] };
}

exports = module.exports = (Menus) => ({
  // The label KDE's global menu shows beside the window: a second instance (Teams II) must not read as stock Teams.
  label: Menus.configGroup.startupConfig.appTitle || "Teams for Linux",
  submenu: [
    {
      label: "Open",
      accelerator: "ctrl+O",
      click: () => Menus.open(),
    },
    {
      label: "Join Meeting",
      accelerator: "ctrl+J",
      click: () => Menus.joinMeeting(),
    },
    {
      label: "Return to Teams",
      click: () => Menus.returnToTeams(),
    },
    ...(Menus.configGroup.startupConfig.quickChat?.enabled
      ? [
          {
            label: "Quick Chat",
            accelerator: Menus.configGroup.startupConfig.quickChat?.shortcut || undefined,
            click: () => Menus.showQuickChat(),
          },
        ]
      : []),
    buildTeamsIIMenu(Menus),
    buildPluginsMenu(Menus),
    ...(Menus.configGroup.startupConfig.reminders?.enabled && Menus.hasActiveReminders()
      ? [{ label: "Silence reminders", click: () => Menus.silenceReminders() }]
      : []),
    ...(Menus.configGroup.startupConfig.keepAlive?.enabled && Menus.isKeepAliveEnabled()
      ? [
          {
            label: Menus.isKeepAliveOn() ? "Keep alive: on" : "Keep alive: off",
            submenu: [
              { label: "Toggle", type: "checkbox", checked: Menus.isKeepAliveOn(), click: () => Menus.keepAliveCommand({ action: "toggle" }) },
              { label: "On for 30 minutes", click: () => Menus.keepAliveCommand({ action: "for", ms: 30 * 60000 }) },
              { label: "On for 1 hour", click: () => Menus.keepAliveCommand({ action: "for", ms: 60 * 60000 }) },
              { label: "On for 2 hours", click: () => Menus.keepAliveCommand({ action: "for", ms: 120 * 60000 }) },
            ],
          },
        ]
      : []),
    {
      label: "Refresh",
      accelerator: "ctrl+R",
      click: () => Menus.reload(),
    },
    ...(process.env.APPIMAGE
      ? [
          {
            label: "Check for Updates",
            click: () => Menus.checkForUpdates(),
          },
        ]
      : []),
    {
      label: "Hide",
      accelerator: "ctrl+H",
      click: () => Menus.hide(),
    },
    {
      label: "Debug",
      submenu: [
        {
          label: "Open DevTools",
          accelerator: "ctrl+D",
          click: () => Menus.debug(),
        },
        {
          label: "Open GPU Info",
          click: () => Menus.showGpuInfo(),
        },
      ],
    },
    {
      type: "separator",
    },
    getSettingsMenu(Menus),
    getAppIconMenu(Menus),
    getPreferencesMenu(),
    getNotificationsMenu(Menus),
    ...(Menus.configGroup.startupConfig.multiAccount?.enabled
      ? [buildProfilesMenu(Menus)].filter(Boolean)
      : []),
    {
      type: "separator",
    },
    {
      label: "About",
      click: () => Menus.about(),
    },
    getHelpMenu(Menus),
    ...(Menus.configGroup.startupConfig.media?.video?.menuEnabled
      ? [
          {
            type: "separator",
          },
          getVideoMenu(Menus),
        ]
      : []),
    {
      type: "separator",
    },
    {
      label: "Quit (Clear Storage)",
      click: () => Menus.quit(true),
    },
    {
      label: "Quit",
      accelerator: "ctrl+Q",
      click: () => Menus.quit(),
    },
  ],
});

function getSettingsMenu(Menus) {
  return {
    label: "Settings",
    submenu: [
      buildThemesMenu(Menus),
      { type: "separator" },
      {
        label: "Save",
        click: () => Menus.saveSettings(),
      },
      {
        label: "Restore",
        click: () => Menus.restoreSettings(),
      },
      {
        type: "separator",
      },
      // The startup warning names the deprecated options; this turns that into
      // something the user can act on in one click (ADR-025, #2913).
      //
      // Caught rather than left to float: app/index.js exits the process on any
      // non-network unhandled rejection, so a failing dialog here would take
      // the app down. The reason is not logged, since it can carry local paths.
      {
        label: "Show Updated Config…",
        click: () =>
          Menus.showMigratedConfig().catch(() =>
            console.error("[Config] Could not show the updated config", {
              failed: true,
            }),
          ),
      },
      // Most config options are restart-only, so the file is the interface.
      // Its directory differs per packaging format (deb, snap, flatpak,
      // source), which is not something anyone should have to look up.
      {
        label: "Open config file",
        click: () => Menus.openConfigFile(),
      },
      {
        label: "Open config folder",
        click: () => Menus.openConfigFolder(),
      },
    ],
  };
}

function getAppIconMenu(Menus) {
  const hasCustomIcon = !!Menus.configGroup.startupConfig.appIcon?.trim();
  return {
    label: "App Icon",
    submenu: [
      {
        label: "Choose App Icon…",
        click: () => Menus.chooseAppIcon(),
      },
      {
        label: "Also use it for the taskbar and launcher",
        type: "checkbox",
        visible: themeIcon.supported(),
        enabled: hasCustomIcon,
        checked:
          hasCustomIcon &&
          themeIcon.installed({ windowClass: Menus.configGroup.startupConfig.class }),
        click: () => Menus.toggleThemeIcon(),
      },
      {
        label: "Reset to default",
        enabled: hasCustomIcon,
        click: () => Menus.resetAppIcon(),
      },
    ],
  };
}

function getPreferencesMenu() {
  return {
    label: "Zoom",
    submenu: [
      { role: "resetZoom" },
      { role: "zoomIn" },
      { role: "zoomOut" },
      { role: "togglefullscreen" },
    ],
  };
}

function getNotificationsMenu(Menus) {
  return {
    label: "Notifications",
    submenu: [
      {
        label: "Disable All Notifications",
        type: "checkbox",
        checked: Menus.configGroup.startupConfig.disableNotifications,
        click: () => Menus.toggleDisableNotifications(),
      },
      {
        label: "Disable Notifications Sound",
        type: "checkbox",
        checked: Menus.configGroup.startupConfig.disableNotificationSound,
        click: () => Menus.toggleDisableNotificationSound(),
      },
      {
        label: "Disable Sound when Not Available (e.g: busy, in a call)",
        type: "checkbox",
        checked:
          Menus.configGroup.startupConfig
            .disableNotificationSoundIfNotAvailable,
        click: () => Menus.toggleDisableNotificationSoundIfNotAvailable(),
      },
      {
        label: "Disables Window Flash on New Notifications",
        type: "checkbox",
        checked: Menus.configGroup.startupConfig.disableNotificationWindowFlash,
        click: () => Menus.toggleDisableNotificationWindowFlash(),
      },
      {
        label: "Disable Badge Count",
        type: "checkbox",
        checked: Menus.configGroup.startupConfig.disableBadgeCount,
        click: () => Menus.toggleDisableBadgeCount(),
      },
      {
        label: "Urgency",
        submenu: [
          {
            label: "Low",
            type: "checkbox",
            checked:
              Menus.configGroup.startupConfig.defaultNotificationUrgency ===
              "low",
            click: () => Menus.setNotificationUrgency("low"),
          },
          {
            label: "Normal",
            type: "checkbox",
            checked:
              Menus.configGroup.startupConfig.defaultNotificationUrgency ===
              "normal",
            click: () => Menus.setNotificationUrgency("normal"),
          },
          {
            label: "Critical",
            type: "checkbox",
            checked:
              Menus.configGroup.startupConfig.defaultNotificationUrgency ===
              "critical",
            click: () => Menus.setNotificationUrgency("critical"),
          },
        ],
      },
    ],
  };
}

function getHelpMenu(Menus) {
  return {
    label: "Help",
    submenu: [
      {
        label: "Teams for Linux Documentation",
        click: () => Menus.showDocumentation(),
      },
      {
        type: "separator",
      },
      {
        label: "Online Documentation",
        click: () =>
          shell.openExternal("https://support.office.com/en-us/teams"),
      },
      {
        label: "Github Project",
        click: () =>
          shell.openExternal(
            "https://github.com/IsmaelMartinez/teams-for-linux"
          ),
      },
      {
        label: "Microsoft Teams Support",
        click: () =>
          shell.openExternal(
            "https://answers.microsoft.com/en-us/msteams/forum"
          ),
      },
    ],
  };
}

function getVideoMenu(Menus) {
  return {
    label: "Video",
    submenu: [
      {
        label: "Force enable PiP mode for shared screen",
        click: () => {
          Menus.forcePip();
        },
      },
      {
        label: "Force toggle controls for all video elements",
        click: () => {
          Menus.forceVideoControls();
        },
      },
    ],
  };
}
