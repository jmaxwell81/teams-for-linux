"use strict";

const { isJoinUrl, threadIdFromJoinUrl } = require("./meetingIdentity");
const { isTeamsHost } = require("../../helpers/teamsHosts");

// The Teams meeting link the user opened most recently (Outlook II's Join, the Join-meeting dialog, a clicked link), kept in memory only.
// A recording that starts soon after it takes the link's meeting chat thread id, so the meeting is known without a chat message.
// Never log the URL: its query may hold tokens.
const WINDOW_MS = 15 * 60 * 1000;

/** True for an https Teams-host /l/meetup-join/ link that carries a meeting chat thread id. */
function isTeamsJoinLink(url) {
  if (!isJoinUrl(url) || threadIdFromJoinUrl(url) === "") return false;
  try {
    const u = new URL(url);
    return isTeamsHost(u.hostname) && u.pathname.startsWith("/l/meetup-join/");
  } catch {
    return false;
  }
}

class JoinLinkMemory {
  #last = null;

  /** Remember a link; anything that is not a Teams join link is ignored. Returns whether it was kept. */
  note(url, at = Date.now()) {
    if (!isTeamsJoinLink(url)) return false;
    this.#last = { url, at };
    return true;
  }

  /** { url, threadId } of the link opened within the last 15 minutes before `now`, else null. */
  recent(now = Date.now()) {
    const l = this.#last;
    if (!l || now - l.at > WINDOW_MS || now < l.at) return null;
    return { url: l.url, threadId: threadIdFromJoinUrl(l.url) };
  }
}

module.exports = { JoinLinkMemory, isTeamsJoinLink, WINDOW_MS };
