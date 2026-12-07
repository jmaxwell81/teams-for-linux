"use strict";

const { app, safeStorage, net, BrowserWindow } = require("electron");
const { SecretStore } = require("./secrets");
const { AuthService } = require("./authService");

let instance = null;

/**
 * The one set of encrypted ServiceNow credentials (basic password, OAuth secret and tokens), shared by the panel
 * and the settings window. Lives here, not in app/index.js, so core never names ServiceNow.
 */
function getAuthService() {
  instance ??= new AuthService({
    secrets: new SecretStore({ dir: app.getPath("userData"), safeStorage }),
    netFetch: (url, init) => net.fetch(url, init),
    BrowserWindow,
    partition: "persist:servicenow",
  });
  return instance;
}

module.exports = { getAuthService };
