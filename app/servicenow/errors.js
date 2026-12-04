"use strict";

/** The instance is missing or unusable; nothing to retry until the settings change. */
class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = "ConfigError";
  }
}

const DNS_PATTERN = /ERR_NAME_NOT_RESOLVED|ENOTFOUND|EAI_AGAIN/;
// Connection, TLS and timeout failures: no HTTP answer came back. Anything else that
// throws (a redirect Electron refuses to hand back, say) is not proof the host is down.
const NETWORK_PATTERN = /ERR_NAME_NOT_RESOLVED|ERR_NAME_RESOLUTION_FAILED|ERR_INTERNET_DISCONNECTED|ERR_NETWORK_CHANGED|ERR_ADDRESS_UNREACHABLE|ERR_CONNECTION_|ERR_TIMED_OUT|ERR_SSL_|ERR_CERT_|ERR_PROXY_|ERR_TUNNEL_|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|CERT_|TimeoutError|AbortError|aborted due to timeout/;

/** "ERR_NAME_NOT_RESOLVED: net::ERR_NAME_NOT_RESOLVED" style text, so a user can report the real cause. */
function describeError(error) {
  const message = String(error?.message ?? error ?? "unknown error");
  const code = error?.code ?? error?.cause?.code ?? error?.errno ?? (/net::(ERR_[A-Z_]+)/.exec(message)?.[1]) ?? error?.name;
  const cause = error?.cause?.message && error.cause.message !== message ? `; cause: ${error.cause.message}` : "";
  return code && !message.includes(String(code)) ? `${code}: ${message}${cause}` : `${message}${cause}`;
}

/** True when the error means no HTTP response was obtained (DNS, connect, TLS, timeout). */
function isNetworkFailure(error) {
  const text = `${error?.name ?? ""} ${error?.code ?? ""} ${error?.cause?.code ?? ""} ${error?.message ?? ""}`;
  return NETWORK_PATTERN.test(text);
}

/** Hostname only (never a path or query), "" when the instance is not a URL. */
function hostOf(instance) {
  try {
    return new URL(instance).hostname;
  } catch {
    return "";
  }
}

/** Why the instance setting cannot be used, or null when it can. */
function instanceProblem(raw, normalized) {
  if (normalized) return null;
  if (typeof raw !== "string" || raw.trim() === "") return "The ServiceNow instance is not set. Check the instance name in settings.";
  return "The ServiceNow instance is not a valid https address. Check the instance name in settings.";
}

/**
 * Map a failed poll to what the panel shows.
 *  - misconfigured: the setting is wrong (empty, not https, or the host does not resolve); the panel offers Open settings.
 *  - unreachable: a network problem that may pass; the panel offers Retry.
 * @returns {{status: "misconfigured"|"unreachable", error: string, host: string, dns: boolean, retry: boolean}}
 */
function classifyFailure(error, instance) {
  const host = hostOf(instance);
  if (error instanceof ConfigError) return { status: "misconfigured", error: error.message, host, dns: false, retry: false };
  if (DNS_PATTERN.test(String(error?.message ?? ""))) {
    const where = host ? `Could not find ${host}.` : "Could not find the ServiceNow host.";
    return { status: "misconfigured", error: `${where} Check the instance name in settings.`, host, dns: true, retry: true };
  }
  return { status: "unreachable", error: `ServiceNow is not reachable (${describeError(error)}). Retrying.`, host, dns: false, retry: true };
}

module.exports = { ConfigError, classifyFailure, describeError, hostOf, instanceProblem, isNetworkFailure, DNS_PATTERN };
