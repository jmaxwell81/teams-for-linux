"use strict";

class PermissionError extends Error {
  constructor(permission, detail = "") {
    super(`permission denied: ${permission}${detail ? ` (${detail})` : ""}`);
    this.name = "PermissionError";
    this.permission = permission;
  }
}

module.exports = { PermissionError };
