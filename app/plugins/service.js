"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { stagePlugin, commitStaged, removeFolder } = require("./installer");
const { requiredTokens, describeTokens } = require("./permissions");
const { createSecrets } = require("./secrets");

const TRUST_NOTE = "Installing a plugin means running its code. Its main-process code has your user's full rights; the permissions below limit only what it can do through the plugin API. Install plugins you have read or trust.";
const STAGE_TTL_MS = 10 * 60 * 1000;

/**
 * Install, update, enable and remove plugins; shared by the settings window and the CLI.
 * Staging and committing are separate so the user sees the permissions in between.
 */
class PluginService {
  #manager;
  #deps;
  #staged = new Map();

  /**
   * @param {PluginManager} manager
   * @param {object} deps
   * @param {string} deps.stageRoot
   * @param {Function} deps.fetchImpl
   * @param {Function} deps.execFile
   * @param {string} deps.dataDir - userData
   * @param {object} deps.safeStorage
   * @param {(changes: object) => void} deps.persist
   */
  constructor(manager, deps) {
    this.#manager = manager;
    this.#deps = deps;
  }

  get manager() {
    return this.#manager;
  }

  /** Validate a source and hold it for confirmation. Nothing is installed or run. */
  async stage(source) {
    this.#sweep();
    const staged = await stagePlugin(source, {
      stageRoot: this.#deps.stageRoot,
      fetchImpl: this.#deps.fetchImpl,
      execFile: this.#deps.execFile,
      builtinIds: this.#manager.builtinIds,
      installed: (id) => {
        const rec = this.#manager.get(id);
        return rec && !rec.builtin ? rec.manifest : null;
      },
    });
    if (!staged.ok) return staged;
    const token = crypto.randomBytes(16).toString("hex");
    this.#staged.set(token, { staged, at: Date.now() });
    const m = staged.manifest;
    return {
      ok: true, token, update: staged.update, checksum: staged.checksum, warnings: staged.warnings, trust: TRUST_NOTE,
      manifest: { id: m.id, name: m.name, version: m.version, author: m.author, license: m.license, description: m.description, hasMain: Boolean(m.main), hasRenderer: Boolean(m.renderer) },
      previousVersion: staged.previous?.version ?? null,
      permissions: describeTokens(m),
      newPermissions: staged.previous ? requiredTokens(m).filter((t) => !requiredTokens(staged.previous).includes(t)) : requiredTokens(m),
    };
  }

  cancel(token) {
    this.#staged.get(token)?.staged.cleanup();
    this.#staged.delete(token);
    return { ok: true };
  }

  #sweep() {
    for (const [token, { at, staged }] of this.#staged) {
      if (Date.now() - at > STAGE_TTL_MS) {
        staged.cleanup();
        this.#staged.delete(token);
      }
    }
  }

  /**
   * Install what was staged. `grant` records the permissions the user just saw; `enable` turns it on.
   * Without `grant` the plugin is installed disabled (the CLI path).
   */
  async commit(token, { grant = false, enable = false } = {}) {
    const entry = this.#staged.get(token);
    if (!entry) return { ok: false, message: "that install expired; start again" };
    this.#staged.delete(token);
    const { staged } = entry;
    const id = staged.manifest.id;
    try {
      if (staged.update) await this.#manager.deactivate(id);
      commitStaged(staged, this.#manager.userDir);
    } catch (error) {
      staged.cleanup();
      return { ok: false, message: `install failed: ${error.message}` };
    }
    this.#manager.discover();
    const changes = {};
    if (grant) changes[`plugins.${id}.granted`] = requiredTokens(staged.manifest);
    if (Object.keys(changes).length > 0) this.#deps.persist(changes);
    const wasEnabled = this.#manager.isEnabled(this.#manager.get(id));
    if (enable && grant) return { id, ...(await this.#manager.setEnabled(id, true, { grant: true })) };
    if (staged.update && wasEnabled) await this.#manager.activate(id);
    return { ok: true, id, state: this.#manager.get(id)?.state };
  }

  async remove(id, { keepData = true } = {}) {
    const rec = this.#manager.get(id);
    if (!rec || rec.builtin) return { ok: false, message: "only installed user plugins can be removed" };
    await this.#manager.deactivate(id);
    try {
      removeFolder(this.#manager.userDir, id);
    } catch (error) {
      return { ok: false, message: error.message };
    }
    this.#deps.persist({ [`plugins.${id}`]: null });
    if (!keepData) {
      fs.rmSync(path.join(this.#deps.dataDir, "plugin-data", id), { recursive: true, force: true });
      createSecrets({ dir: this.#deps.dataDir, id, safeStorage: this.#deps.safeStorage }).deleteAll();
    }
    this.#manager.discover();
    return { ok: true };
  }

  /** `--plugin <action> [arg]` from the command line. No prompt exists there, so it can never grant a permission. */
  async cli({ action, arg }) {
    const m = this.#manager;
    if (action === "list") {
      return m.list().map((p) => `${p.id}\t${p.version}\t${p.source}\t${p.state}${p.error ? ` (${p.error})` : ""}`).join("\n") || "no plugins";
    }
    if (action === "install") {
      const staged = await this.stage(arg);
      if (!staged.ok) return `install refused: ${staged.message}`;
      const r = await this.commit(staged.token, { grant: false, enable: false });
      return r.ok ? `installed ${staged.manifest.id} ${staged.manifest.version} (disabled; approve its permissions in Teams II settings > Plugins to enable it)` : r.message;
    }
    if (!/^[a-z][a-z0-9-]{1,31}$/.test(String(arg ?? ""))) return `--plugin ${action} needs a plugin id`;
    if (action === "enable" || action === "disable") {
      const r = await m.setEnabled(arg, action === "enable", { grant: false });
      return r.ok ? `${arg}: ${r.state}` : `${arg}: ${r.message}`;
    }
    if (action === "remove") {
      const r = await this.remove(arg, { keepData: true });
      return r.ok ? `${arg}: removed (data kept)` : r.message;
    }
    return `unknown plugin command: ${action}`;
  }
}

module.exports = { PluginService, TRUST_NOTE };
