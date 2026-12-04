"use strict";

/** The instance is missing or unusable; nothing to retry until the settings change. */
class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = "ConfigError";
  }
}

const DNS_PATTERN = /ERR_NAME_NOT_RESOLVED|ENOTFOUND|EAI_AGAIN/;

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
  return { status: "unreachable", error: `ServiceNow is not reachable (${error?.message ?? "unknown error"}). Retrying.`, host, dns: false, retry: true };
}

module.exports = { ConfigError, classifyFailure, hostOf, instanceProblem, DNS_PATTERN };
