"use strict";

const crypto = require("node:crypto");
const { TOKEN_POST_ALLOWANCE } = require("./guard");

// The redirect URI to register in the Application Registry. Nothing listens on it: the sign-in window
// catches the navigation before it is sent (see oauthWindow.js), so the port is only a name.
const REDIRECT_URI = "http://127.0.0.1:47865/callback";
const DEFAULT_SCOPE = "useraccount";
const EXPIRY_MARGIN_MS = 60 * 1000;
const TIMEOUT_MS = 30000;

const b64url = (buf) => buf.toString("base64url");

/** PKCE verifier and S256 challenge. */
function pkcePair(random = crypto.randomBytes) {
  const verifier = b64url(random(48));
  return { verifier, challenge: b64url(crypto.createHash("sha256").update(verifier).digest()) };
}

function buildAuthUrl({ instance, clientId, redirectUri = REDIRECT_URI, scope = DEFAULT_SCOPE, state, challenge }) {
  const params = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    scope,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  return `${instance}/oauth_auth.do?${params}`;
}

/** Reads the code from the redirect the sign-in window caught. */
function parseCallback(url, expectedState, redirectUri = REDIRECT_URI) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return { error: "bad redirect" };
  }
  const base = new URL(redirectUri);
  if (u.origin !== base.origin || u.pathname !== base.pathname) return null; // not the callback
  const error = u.searchParams.get("error");
  if (error) return { error: `${error}${u.searchParams.get("error_description") ? `: ${u.searchParams.get("error_description")}` : ""}` };
  if (u.searchParams.get("state") !== expectedState) return { error: "state mismatch; the sign-in was not started here" };
  const code = u.searchParams.get("code");
  return code ? { code } : { error: "no code in the redirect" };
}

class OAuthError extends Error {
  constructor(message, { status = 0, rejected = false } = {}) {
    super(message);
    this.name = "OAuthError";
    this.status = status;
    this.rejected = rejected; // the server refused the grant (invalid_grant / 400 / 401): sign in again
  }
}

/**
 * The one POST this app sends (TOKEN_POST_ALLOWANCE): a form to the instance's token endpoint.
 * @returns {Promise<{access: string, refresh: string|null, expiresAt: number}>}
 */
async function tokenRequest({ fetchFn, instance, form, now = Date.now }) {
  const res = await fetchFn(`${instance}${TOKEN_POST_ALLOWANCE.path}`, {
    method: TOKEN_POST_ALLOWANCE.method,
    headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form).toString(),
    credentials: "omit",
    redirect: "manual",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const body = await res.json().catch(() => null);
  if (res.status !== 200 || !body?.access_token) {
    const why = body?.error_description ?? body?.error ?? `HTTP ${res.status}`;
    throw new OAuthError(`The token request failed (${why})`, { status: res.status, rejected: [400, 401, 403].includes(res.status) });
  }
  const seconds = Number(body.expires_in);
  return {
    access: body.access_token,
    refresh: typeof body.refresh_token === "string" ? body.refresh_token : null,
    expiresAt: now() + (Number.isFinite(seconds) ? seconds : 1800) * 1000,
  };
}

const withSecret = (form, clientSecret) => (clientSecret ? { ...form, client_secret: clientSecret } : form);

function exchangeCode({ fetchFn, instance, clientId, clientSecret, code, verifier, redirectUri = REDIRECT_URI, now }) {
  return tokenRequest({
    fetchFn, instance, now,
    form: withSecret({ grant_type: "authorization_code", client_id: clientId, code, redirect_uri: redirectUri, code_verifier: verifier }, clientSecret),
  });
}

function refreshTokens({ fetchFn, instance, clientId, clientSecret, refreshToken, now }) {
  return tokenRequest({
    fetchFn, instance, now,
    form: withSecret({ grant_type: "refresh_token", client_id: clientId, refresh_token: refreshToken }, clientSecret),
  });
}

module.exports = { REDIRECT_URI, DEFAULT_SCOPE, EXPIRY_MARGIN_MS, OAuthError, pkcePair, buildAuthUrl, parseCallback, exchangeCode, refreshTokens };
