"use strict";

const { shell } = require("electron");

/** A recorder page never navigates away or opens windows; a web link in it opens in the system browser instead. */
function guardNavigation(wc) {
  const openWeb = (url) => {
    if (/^https?:\/\//i.test(String(url))) shell.openExternal(String(url)).catch(() => {});
  };
  wc.on("will-navigate", (e, url) => {
    e.preventDefault();
    openWeb(url);
  });
  wc.setWindowOpenHandler(({ url }) => {
    openWeb(url);
    return { action: "deny" };
  });
}

module.exports = { guardNavigation };
