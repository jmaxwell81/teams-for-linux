"use strict";

const { UnauthenticatedError } = require("./api");
const { DEFAULT_SCOPE, EXPIRY_MARGIN_MS, REDIRECT_URI, OAuthError, pkcePair, buildAuthUrl, exchangeCode, refreshTokens } = require("./oauth");
const crypto = require("node:crypto");

const MODES = ["browser", "basic", "oauth"];
const MODE_LABEL = { browser: "browser sign-in", basic: "basic (user and password)", oauth: "OAuth 2.0" };

/** The auth settings from config.servicenow, with defaults and no secrets (those live in SecretStore). */
function authSettings(servicenow) {
  const a = servicenow?.auth ?? {};
  const mode = MODES.includes(a.mode) ? a.mode : "browser";
  return {
    mode,
    username: typeof a.username === "string" ? a.username : "",
    clientId: typeof a.oauth?.clientId === "string" ? a.oauth.clientId : "",
    scope: typeof a.oauth?.scope === "string" && a.oauth.scope.trim() !== "" ? a.oauth.scope.trim() : DEFAULT_SCOPE,
  };
}

/**
 * Per-request credentials for the ServiceNow client. The Authorization value is
 * built in memory for each request and never kept, logged or returned.
 *
 * browser: no headers (session cookies do the work). basic and oauth: strict,
 * i.e. the caller sends no cookies and does not follow redirects.
 *
 * @param {object} o
 * @param {string} o.instance
 * @param {ReturnType<authSettings>} o.settings
 * @param {import("./secrets").SecretStore} o.secrets
 * @param {Function} o.fetchFn - guarded fetch (guard.js)
 * @param {() => number} [o.now]
 */
function createAuth({ instance, settings, secrets, fetchFn, now = Date.now }) {
  const { mode } = settings;
  let refreshing = null;

  const missing = (what) => new UnauthenticatedError({ reason: "missing", message: what });

  function loadTokens() {
    try {
      const t = JSON.parse(secrets.get("oauthTokens") ?? "null");
      return t && typeof t.access === "string" ? t : null;
    } catch {
      return null;
    }
  }

  async function refresh() {
    const tokens = loadTokens();
    if (!tokens?.refresh) {
      secrets.delete("oauthTokens");
      return false;
    }
    try {
      const next = await refreshTokens({
        fetchFn, instance, now,
        clientId: settings.clientId,
        clientSecret: secrets.get("clientSecret"),
        refreshToken: tokens.refresh,
      });
      secrets.set("oauthTokens", JSON.stringify({ ...next, refresh: next.refresh ?? tokens.refresh }));
      return true;
    } catch (error) {
      if (error instanceof OAuthError && error.rejected) {
        secrets.delete("oauthTokens"); // the grant is dead; signing in again is the only way
        return false;
      }
      throw error; // a network failure: keep the tokens, report it as unreachable
    }
  }

  const refreshOnce = () => (refreshing ??= refresh().finally(() => { refreshing = null; }));

  return {
    mode,
    /** Cookies are not sent and redirects are not followed when a credential is attached. */
    strict: mode !== "browser",

    /** Headers for one request; throws UnauthenticatedError("missing") when nothing is saved yet. */
    async headers() {
      if (mode === "basic") {
        const password = secrets.get("password");
        if (!settings.username || !password) throw missing("No username or password is saved.");
        return { Authorization: `Basic ${Buffer.from(`${settings.username}:${password}`, "utf8").toString("base64")}` };
      }
      if (mode === "oauth") {
        let tokens = loadTokens();
        if (!tokens) throw missing("Not signed in with OAuth.");
        if (tokens.expiresAt - EXPIRY_MARGIN_MS <= now()) {
          if (!(await refreshOnce())) throw missing("The OAuth sign-in expired.");
          tokens = loadTokens();
        }
        return { Authorization: `Bearer ${tokens.access}` };
      }
      return {};
    },

    /** After a 401: try once to get a fresh token. True when the request is worth repeating. */
    async rejected() {
      return mode === "oauth" ? refreshOnce() : false;
    },
  };
}

/**
 * Run the authorization-code + PKCE flow in the sign-in window and store the
 * tokens encrypted. Never returns a token.
 * @returns {Promise<{ok: boolean, message: string}>}
 */
async function oauthSignIn({ instance, settings, secrets, fetchFn, openWindow, now = Date.now }) {
  if (!settings.clientId) return { ok: false, message: "Enter the client ID first and save the settings." };
  const status = secrets.status();
  if (!status.ok) return { ok: false, message: status.message };
  const { verifier, challenge } = pkcePair();
  const state = crypto.randomBytes(16).toString("base64url");
  const url = buildAuthUrl({ instance, clientId: settings.clientId, scope: settings.scope, state, challenge });
  const result = await openWindow({ url, state });
  if (result.error) return { ok: false, message: `Sign-in did not finish: ${result.error}.` };
  try {
    const tokens = await exchangeCode({
      fetchFn, instance, now,
      clientId: settings.clientId,
      clientSecret: secrets.get("clientSecret"),
      code: result.code,
      verifier,
      redirectUri: REDIRECT_URI,
    });
    secrets.set("oauthTokens", JSON.stringify(tokens));
    return { ok: true, message: tokens.refresh ? "Signed in." : "Signed in, but the server gave no refresh token, so you will have to sign in again when this one expires." };
  } catch (error) {
    return { ok: false, message: error.message };
  }
}

module.exports = { MODES, MODE_LABEL, authSettings, createAuth, oauthSignIn };
