const { spawn } = require("node:child_process");

/**
 * "New instance" (tray and app menu): start another copy of this app beside the running one. Only the Teams II
 * launcher knows how to give a copy its own profile, so the entry exists only when the launcher started this
 * process (it exports TEAMS_II_LAUNCHER); a stock install never shows it.
 */
const launcherPath = (env = process.env) => (typeof env.TEAMS_II_LAUNCHER === "string" && env.TEAMS_II_LAUNCHER.startsWith("/") ? env.TEAMS_II_LAUNCHER : null);

function openNewInstance({ env = process.env, spawnFn = spawn, cloneSession = false } = {}) {
  const launcher = launcherPath(env);
  if (!launcher) return false;
  const child = spawnFn(launcher, ["--instance", "new", ...(cloneSession ? ["--clone-session"] : [])], { detached: true, stdio: "ignore", env: { ...env, TEAMS_II_INSTANCE: "" } });
  child.on?.("error", (error) => console.warn("[Menus] Could not start a new instance:", error.code ?? error.message));
  child.unref?.();
  return true;
}

module.exports = { launcherPath, openNewInstance };
