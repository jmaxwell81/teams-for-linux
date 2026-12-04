"use strict";

const fs = require("node:fs");
const path = require("node:path");

const NAME_RE = /^[A-Za-z0-9_-]{1,40}$/;

/**
 * Per-plugin secrets, encrypted with safeStorage in `plugin-secrets/<id>/<name>.enc` (mode 600).
 * Refuses to store anything when there is no real keyring (basic_text), like the ServiceNow store.
 * The id is fixed at construction, so a plugin cannot name another plugin's file.
 */
function createSecrets({ dir, id, safeStorage, fsImpl = fs }) {
  const file = (name) => {
    if (typeof name !== "string" || !NAME_RE.test(name)) throw new Error("bad secret name");
    return path.join(dir, "plugin-secrets", id, `${name}.enc`);
  };
  const status = () => {
    let available;
    try {
      available = safeStorage.isEncryptionAvailable() === true;
    } catch {
      available = false;
    }
    const backend = typeof safeStorage.getSelectedStorageBackend === "function" ? String(safeStorage.getSelectedStorageBackend()) : "os";
    return { ok: available && backend !== "basic_text", backend };
  };
  return {
    status,
    has: (name) => fsImpl.existsSync(file(name)),
    set(name, value) {
      const target = file(name);
      if (typeof value !== "string" || value === "") throw new Error("the value is empty");
      if (!status().ok) throw new Error("no system keyring is available; nothing was stored");
      fsImpl.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
      const temp = `${target}.${process.pid}.tmp`;
      fsImpl.writeFileSync(temp, safeStorage.encryptString(value), { mode: 0o600 });
      fsImpl.chmodSync(temp, 0o600);
      fsImpl.renameSync(temp, target);
    },
    get(name) {
      const target = file(name);
      try {
        return status().ok ? safeStorage.decryptString(fsImpl.readFileSync(target)) : null;
      } catch {
        return null;
      }
    },
    delete: (name) => fsImpl.rmSync(file(name), { force: true }),
    /** Remove every secret of this plugin (used by Remove without "keep data"). */
    deleteAll: () => fsImpl.rmSync(path.join(dir, "plugin-secrets", id), { recursive: true, force: true }),
  };
}

module.exports = { createSecrets };
