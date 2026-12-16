"use strict";

// Downloading a file a chat message links to, with the Teams session's own sign-in. The address comes from the Teams page, so
// anyone who can post in a chat chose it: only Microsoft file hosts over https are fetched, every redirect hop is checked again,
// the size is counted on the bytes actually received, and a download has a time limit.

const FILE_HOST_SUFFIXES = [
  "sharepoint.com",
  "sharepoint.us",
  "sharepoint-df.com",
  "onedrive.com",
  "office.com",
  "office365.com",
  "office.net",
  "microsoft.com",
  "teams.cloud.microsoft",
  "teams.live.com",
  "cloud.microsoft",
];
const MAX_HOPS = 5;
const IDLE_MS = 30000; // no bytes for this long ends the download
const TOTAL_MS = 300000; // and no download runs longer than this

/** True for an https address on one of the Microsoft hosts that serve Teams and SharePoint files. */
function isFileUrl(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" || u.username || u.password) return false;
    const host = u.hostname.toLowerCase();
    return FILE_HOST_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`));
  } catch {
    return false;
  }
}

/**
 * Download with Electron's net module in manual-redirect mode (session.fetch cannot report a redirect), so each hop is checked
 * against the allowed hosts before it is followed.
 * @param {(url: string) => object} makeRequest - returns a net ClientRequest for the URL, in the Teams session, redirect "manual"
 * @returns {Promise<Buffer|null>} the bytes, or null when refused, too large, empty or failed
 */
function downloadFile(makeRequest, href, { maxBytes, idleMs = IDLE_MS, totalMs = TOTAL_MS } = {}) {
  return new Promise((resolve) => {
    if (!isFileUrl(href)) return resolve(null);
    let request = null;
    let idle = null;
    let hops = 0;
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(idle);
      clearTimeout(total);
      if (value === null) {
        try {
          request?.abort();
        } catch {
          // already over
        }
      }
      resolve(value);
    };
    const total = setTimeout(() => finish(null), totalMs);
    const bump = () => {
      clearTimeout(idle);
      idle = setTimeout(() => finish(null), idleMs);
    };
    const go = (url) => {
      request = makeRequest(url);
      bump();
      request.on("redirect", (_status, _method, to) => {
        if (++hops > MAX_HOPS || !isFileUrl(to)) return finish(null);
        bump();
        request.followRedirect();
      });
      request.on("response", (res) => {
        if (res.statusCode < 200 || res.statusCode >= 300) return finish(null);
        const declared = Number(res.headers?.["content-length"]) || 0;
        if (declared > maxBytes) return finish(null);
        const chunks = [];
        let received = 0;
        res.on("data", (chunk) => {
          received += chunk.length;
          if (received > maxBytes) return finish(null);
          chunks.push(chunk);
          bump();
        });
        res.on("end", () => finish(received > 0 ? Buffer.concat(chunks, received) : null));
        res.on("error", () => finish(null));
        res.on("aborted", () => finish(null));
      });
      request.on("error", () => finish(null));
      request.end();
    };
    try {
      go(href);
    } catch {
      finish(null);
    }
  });
}

module.exports = { isFileUrl, downloadFile, MAX_HOPS };
