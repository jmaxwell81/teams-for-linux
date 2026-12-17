"use strict";

/**
 * A process-wide registry that decouples the MCP plugin from the plugins whose tools it serves, in the style of
 * appbus/hub.js: a plugin (the recorder) registers a provider while it is active and removes it on deactivate; the MCP
 * server asks for the active providers on every request. Neither plugin requires the other to be loaded or started first.
 *
 * A provider is { id, enabled(): boolean, tools: [{ name, write, description, inputSchema }], call(name, args): object }.
 * `call` returns the tool result and may throw; `enabled` is checked per request, so a provider hides itself while its
 * own feature is switched off.
 */
const providers = new Map();

/** @returns {() => void} removes the provider again */
function register(provider) {
  providers.set(provider.id, provider);
  return () => {
    if (providers.get(provider.id) === provider) providers.delete(provider.id);
  };
}

/** The providers that are registered and currently enabled. */
function active() {
  return [...providers.values()].filter((p) => {
    try {
      return p.enabled();
    } catch {
      return false;
    }
  });
}

module.exports = { register, active };
