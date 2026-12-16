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
const TIMEOUT_MS = 30000;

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
 * @param {(url: string, init: object) => Promise<Response>} fetchFn - session.fetch
 * @returns {Promise<Buffer|null>} the bytes, or null when refused, too large, empty or failed
 */
async function downloadFile(fetchFn, href, { maxBytes, timeoutMs = TIMEOUT_MS } = {}) {
  const signal = AbortSignal.timeout(timeoutMs);
  let url = href;
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    if (!isFileUrl(url)) return null;
    const res = await fetchFn(url, { credentials: "include", redirect: "manual", signal });
    if (res.status >= 300 && res.status < 400) {
      const next = res.headers.get("location");
      if (!next) return null;
      url = new URL(next, url).href;
      continue;
    }
    if (!res.ok || !res.body) return null;
    if ((Number(res.headers.get("content-length")) || 0) > maxBytes) {
      await res.body.cancel?.().catch?.(() => {});
      return null;
    }
    const chunks = [];
    let total = 0;
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(Buffer.from(value));
    }
    return total > 0 ? Buffer.concat(chunks, total) : null;
  }
  return null;
}

module.exports = { isFileUrl, downloadFile, MAX_HOPS };
