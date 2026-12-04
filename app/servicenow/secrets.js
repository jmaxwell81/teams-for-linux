"use strict";

const fs = require("node:fs");
const path = require("node:path");

// The only names a secret can have. Each is one encrypted file under the directory given.
const NAMES = new Set(["password", "clientSecret", "oauthTokens"]);

class SecretStoreError extends Error {
  constructor(message) {
    super(message);
    this.name = "SecretStoreError";
  }
}

/**
 * Credentials for the ServiceNow panel, encrypted with Electron's safeStorage
 * and kept in their own files (mode 600), never in config.json. Refuses to
 * store anything when there is no real keyring: on Linux safeStorage falls back
 * to a hard-coded key ("basic_text") when no keyring is running, which is
 * plaintext in all but name.
 *
 * Nothing here logs a value, and the only way to read one back is get(), used
 * in main-process code that builds a request.
 */
class SecretStore {
  #dir;
  #safe;
  #fs;

  /**
   * @param {object} o
   * @param {string} o.dir - folder for the files (the app's userData folder)
   * @param {{isEncryptionAvailable: Function, encryptString: Function, decryptString: Function, getSelectedStorageBackend?: Function}} o.safeStorage
   */
  constructor({ dir, safeStorage, fsImpl = fs }) {
    this.#dir = dir;
    this.#safe = safeStorage;
    this.#fs = fsImpl;
  }

  /** @returns {{ok: boolean, backend: string, message: string}} whether secrets can be stored right now */
  status() {
    const available = (() => {
      try {
        return this.#safe.isEncryptionAvailable() === true;
      } catch {
        return false;
      }
    })();
    const backend = typeof this.#safe.getSelectedStorageBackend === "function" ? String(this.#safe.getSelectedStorageBackend()) : "os";
    if (!available) {
      return { ok: false, backend, message: "No system keyring is available to encrypt secrets. Unlock or install a keyring (KWallet or libsecret / GNOME Keyring), restart the app and try again. Nothing was stored." };
    }
    if (backend === "basic_text") {
      return { ok: false, backend, message: "No system keyring is running, so secrets would be stored in plain text. Unlock or install a keyring (KWallet or libsecret / GNOME Keyring), restart the app and try again. Nothing was stored." };
    }
    return { ok: true, backend, message: "" };
  }

  #file(name) {
    if (!NAMES.has(name)) throw new SecretStoreError("unknown secret");
    return path.join(this.#dir, `servicenow-${name}.enc`);
  }

  has(name) {
    return this.#fs.existsSync(this.#file(name));
  }

  /** Encrypt and write. Throws SecretStoreError (with a message fit to show) when it cannot be stored safely. */
  set(name, value) {
    const file = this.#file(name);
    if (typeof value !== "string" || value === "") throw new SecretStoreError("The value is empty.");
    const status = this.status();
    if (!status.ok) throw new SecretStoreError(status.message);
    this.#fs.mkdirSync(this.#dir, { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    this.#fs.writeFileSync(temp, this.#safe.encryptString(value), { mode: 0o600 });
    this.#fs.chmodSync(temp, 0o600);
    this.#fs.renameSync(temp, file);
  }

  /** The decrypted value, or null when there is none or it cannot be decrypted (keyring locked, file damaged). */
  get(name) {
    const file = this.#file(name);
    try {
      if (!this.status().ok) return null;
      return this.#safe.decryptString(this.#fs.readFileSync(file));
    } catch {
      return null;
    }
  }

  delete(name) {
    this.#fs.rmSync(this.#file(name), { force: true });
  }
}

module.exports = { SecretStore, SecretStoreError, NAMES };
