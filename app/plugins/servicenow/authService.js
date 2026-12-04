"use strict";

const { normalizeInstance } = require("./config");
const { guardedFetch } = require("./guard");
const { createClient, UnauthenticatedError } = require("./api");
const { authSettings, createAuth, oauthSignIn, MODE_LABEL } = require("./auth");
const { signInWindow } = require("./oauthWindow");
const { REDIRECT_URI, DEFAULT_SCOPE } = require("./oauth");
const { SecretStoreError } = require("./secrets");
const { classifyFailure } = require("./errors");

// The two secrets the settings window may write. The OAuth tokens are only ever written by the sign-in flow.
const WRITABLE = new Set(["password", "clientSecret"]);

/**
 * Everything the panel and the settings window share about ServiceNow
 * credentials: the encrypted store, the request auth object, the OAuth sign-in
 * window and the "Test sign-in" check. Replies carry yes/no and messages only,
 * never a password, secret or token.
 */
class AuthService {
  #secrets;
  #netFetch;
  #BrowserWindow;
  #partition;
  #now;
  #signingIn = false;

  /**
   * @param {object} o
   * @param {import("./secrets").SecretStore} o.secrets
   * @param {(url: string, init: object) => Promise<Response>} o.netFetch - credential-free network fetch (net.fetch)
   * @param {Function} o.BrowserWindow
   * @param {string} o.partition - session partition of the sign-in windows
   */
  constructor({ secrets, netFetch, BrowserWindow, partition, now = Date.now }) {
    this.#secrets = secrets;
    this.#netFetch = netFetch;
    this.#BrowserWindow = BrowserWindow;
    this.#partition = partition;
    this.#now = now;
  }

  /** fetch for one instance: guarded, so a credential only ever goes to that host. */
  fetchFor(instance, baseFetch = this.#netFetch) {
    return guardedFetch(instance, baseFetch);
  }

  /** Request auth for the poller (basic or OAuth headers; none in browser mode). */
  createAuth(servicenow, instance) {
    const settings = authSettings(servicenow);
    return createAuth({ instance, settings, secrets: this.#secrets, fetchFn: this.fetchFor(instance), now: this.#now });
  }

  /** What the settings form shows. Booleans and text only. */
  status(servicenow) {
    const settings = authSettings(servicenow);
    return {
      mode: settings.mode,
      modeLabel: MODE_LABEL[settings.mode],
      storage: this.#secrets.status(),
      passwordSaved: this.#secrets.has("password"),
      clientSecretSaved: this.#secrets.has("clientSecret"),
      signedIn: this.#secrets.has("oauthTokens"),
      redirectUri: REDIRECT_URI,
      defaultScope: DEFAULT_SCOPE,
    };
  }

  setSecret(name, value) {
    if (!WRITABLE.has(name)) return { ok: false, message: "unknown secret" };
    try {
      this.#secrets.set(name, value);
      return { ok: true, message: "Saved (encrypted)." };
    } catch (error) {
      return { ok: false, message: error instanceof SecretStoreError ? error.message : "Could not store the secret." };
    }
  }

  clearSecret(name) {
    if (!WRITABLE.has(name)) return { ok: false, message: "unknown secret" };
    this.#secrets.delete(name);
    return { ok: true, message: "Cleared." };
  }

  signOut() {
    this.#secrets.delete("oauthTokens");
    return { ok: true, message: "Signed out." };
  }

  /** OAuth code flow with PKCE in a dedicated window. */
  async signIn(servicenow) {
    const instance = normalizeInstance(servicenow?.instance);
    const settings = authSettings(servicenow);
    if (!instance) return { ok: false, message: "Save a valid instance first." };
    if (settings.mode !== "oauth") return { ok: false, message: "Set the sign-in method to OAuth and save first." };
    if (this.#signingIn) return { ok: false, message: "A sign-in window is already open." };
    this.#signingIn = true;
    try {
      return await oauthSignIn({
        instance, settings, secrets: this.#secrets, now: this.#now,
        fetchFn: this.fetchFor(instance),
        openWindow: ({ url, state }) => signInWindow({ BrowserWindow: this.#BrowserWindow, partition: this.#partition, url, state }),
      });
    } finally {
      this.#signingIn = false;
    }
  }

  /** "Test sign-in": one authenticated GET to the table API with the saved settings. */
  async test(servicenow) {
    const instance = normalizeInstance(servicenow?.instance);
    const settings = authSettings(servicenow);
    if (!instance) return { ok: false, message: "Save a valid instance first." };
    if (settings.mode === "browser") return { ok: false, message: "Browser sign-in is tested from the panel: open it and use Sign in." };
    const auth = this.createAuth(servicenow, instance);
    const client = createClient({ instance, fetchFn: this.fetchFor(instance), auth });
    try {
      await client.checkSession();
      return { ok: true, message: `Signed in to ${new URL(instance).hostname} with ${MODE_LABEL[settings.mode]}.` };
    } catch (error) {
      if (error instanceof UnauthenticatedError) {
        if (error.reason === "rejected") return { ok: false, message: `Credentials rejected (HTTP ${error.status || 401}).` };
        if (error.reason === "redirect") return { ok: false, message: "The instance redirected to its sign-in page, so it did not accept these credentials. SSO and MFA accounts usually need OAuth or browser sign-in." };
        return { ok: false, message: error.message === "not signed in" ? "Sign in needed." : `Sign in needed. ${error.message}` };
      }
      return { ok: false, message: classifyFailure(error, instance).error };
    }
  }
}

module.exports = { AuthService };
