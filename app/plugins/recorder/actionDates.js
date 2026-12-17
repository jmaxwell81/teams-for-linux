"use strict";

/**
 * Dates in action item text. Everything resolves against the RECORDING's date (`ref`), never today, and anything
 * ambiguous gives "" because a wrong due date is worse than none. Working dates are UTC midnights built from the local
 * calendar date, so there is no daylight-saving drift when adding days.
 */

const DAY = 86400000;
const MONTH_NAMES = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const WEEKDAY_NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const NUMBER_WORDS = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12 };

const MONTH = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
const WEEKDAY = "(mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)";
const ORD = "(?:st|nd|rd|th)?";

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const YMD_SLASH_RE = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/;
const NUMERIC_RE = /^(\d{1,2})([/.])(\d{1,2})(?:\2(\d{2}|\d{4}))?$/;
const MONTH_DAY_RE = new RegExp(`^${MONTH}\\s+(\\d{1,2})${ORD}(?:,?\\s+(\\d{4}))?$`);
const DAY_MONTH_RE = new RegExp(`^(\\d{1,2})${ORD}\\s+(?:of\\s+)?${MONTH}(?:,?\\s+(\\d{4}))?$`);
const WEEKDAY_RE = new RegExp(`^(?:(this|next|coming)\\s+)?${WEEKDAY}$`);
const IN_RE = /^in\s+(\d{1,3}|a|an|one|two|three|four|five|six|seven|eight|nine|ten|twelve)\s+(day|week)s?$/;

const pad = (n) => String(n).padStart(2, "0");
const toIso = (t) => {
  const d = new Date(t);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
};

/** UTC midnight of a real calendar date, or null (Feb 30, month 13, ...). */
function makeDay(y, m, d) {
  if (!Number.isInteger(y) || y < 2000 || y > 2100 || m < 0 || m > 11 || d < 1 || d > 31) return null;
  const t = Date.UTC(y, m, d);
  const back = new Date(t);
  return back.getUTCFullYear() === y && back.getUTCMonth() === m && back.getUTCDate() === d ? t : null;
}

/** The recording's calendar day (local time) as a UTC midnight, or null when `ref` is not a usable date. */
function refDay(ref) {
  if (ref == null || ref === "") return null;
  const plain = typeof ref === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(ref.trim()) : null;
  if (plain) return makeDay(Number(plain[1]), Number(plain[2]) - 1, Number(plain[3])); // a date without a time is that calendar day, not UTC midnight shifted
  const d = ref instanceof Date ? ref : new Date(ref);
  return Number.isNaN(d.getTime()) ? null : makeDay(d.getFullYear(), d.getMonth(), d.getDate());
}

/**
 * A date without a year: this year's; when that is more than a month before the recording, next year's, but only if it is
 * within about eight months (a meeting in December that says "Jan 5" means next January; "Nov 1" could mean anything).
 */
function withoutYear(base, month, day) {
  const y = new Date(base).getUTCFullYear();
  const t = makeDay(y, month, day);
  if (t === null || t >= base - 31 * DAY) return t;
  const next = makeDay(y + 1, month, day);
  return next !== null && next - base <= 240 * DAY ? next : null;
}

const monthIndex = (name) => MONTH_NAMES.indexOf(name.slice(0, 3));
const weekdayIndex = (name) => WEEKDAY_NAMES.indexOf(name.slice(0, 3));
const weekdayOf = (t) => new Date(t).getUTCDay();
const mondayOf = (t) => t - ((weekdayOf(t) + 6) % 7) * DAY;
const lastOfMonth = (base, plus = 0) => {
  const d = new Date(base);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1 + plus, 0);
};

/** Friday of the week of `t`, but only for a Monday to Friday `t` (a weekend "this week" is unclear). */
const fridayOfWeek = (t) => (weekdayOf(t) >= 1 && weekdayOf(t) <= 5 ? mondayOf(t) + 4 * DAY : null);

/**
 * One date expression to an ISO date (yyyy-mm-dd), or "" when it is not a date or not certain.
 * @param {string} expr - "2026-12-20", "Dec 20", "20th December 2026", "Friday", "next Friday", "tomorrow", "end of month", "in 2 weeks"...
 * @param {Date|string|number|null} ref - when the recording was made; relative dates and dates without a year need it
 * @returns {string}
 */
function parseDate(expr, ref) {
  const s = String(expr ?? "")
    .toLowerCase()
    .replaceAll(/[.,;!]+$/g, "")
    .replace(/^(?:the|on|by|due)\s+/, "")
    .replaceAll(/\s+/g, " ")
    .trim();
  if (!s || s.length > 40) return "";
  const base = refDay(ref);
  let m;
  if ((m = ISO_RE.exec(s))) {
    const t = makeDay(+m[1], +m[2] - 1, +m[3]);
    return t === null ? "" : toIso(t);
  }
  if ((m = YMD_SLASH_RE.exec(s))) {
    const t = makeDay(+m[1], +m[2] - 1, +m[3]);
    return t === null ? "" : toIso(t);
  }
  if ((m = NUMERIC_RE.exec(s))) return numericDate(+m[1], +m[3], m[4], m[2], base);
  if ((m = MONTH_DAY_RE.exec(s))) return explicit(monthIndex(m[1]), +m[2], m[3], base);
  if ((m = DAY_MONTH_RE.exec(s))) return explicit(monthIndex(m[2]), +m[1], m[3], base);
  if (base === null) return "";
  return relative(s, base);
}

function explicit(month, day, year, base) {
  const t = year ? makeDay(+year, month, day) : base === null ? null : withoutYear(base, month, day);
  return t === null ? "" : toIso(t);
}

// 12/20, 20/12, 12/20/2026, 20.12.2026: only when day and month cannot be swapped (one of them is above 12).
function numericDate(a, b, year, sep, base) {
  let month;
  let day;
  if (a > 12 && b <= 12) [day, month] = [a, b];
  else if (b > 12 && a <= 12 && sep === "/") [month, day] = [a, b];
  else return "";
  if (sep === "." && !year) return ""; // 20.12 is too easily a version or a price
  let y = year ? +year : null;
  if (y !== null && y < 100) y += 2000;
  return explicit(month - 1, day, y === null ? null : String(y), base);
}

function relative(s, base) {
  let m;
  if (/^(today|tonight|eod|end of (?:the )?day|cob|close of business)$/.test(s)) return toIso(base);
  if (s === "tomorrow") return toIso(base + DAY);
  if (s === "day after tomorrow") return toIso(base + 2 * DAY);
  if ((m = WEEKDAY_RE.exec(s))) {
    const want = weekdayIndex(m[2]);
    if (m[1] === "next") return toIso(mondayOf(base) + 7 * DAY + ((want + 6) % 7) * DAY);
    const delta = (want - weekdayOf(base) + 7) % 7;
    if (delta === 0) return ""; // "by Friday" said on a Friday: this one or the next, unclear
    return toIso(base + delta * DAY);
  }
  if (s === "next week" || s === "end of next week") return toIso(mondayOf(base) + 7 * DAY + 4 * DAY);
  if (s === "this week" || s === "end of week" || s === "end of the week" || s === "eow") {
    const fri = fridayOfWeek(base);
    return fri === null ? "" : toIso(fri);
  }
  if (s === "end of month" || s === "end of the month" || s === "eom") return toIso(lastOfMonth(base));
  if (s === "end of next month") return toIso(lastOfMonth(base, 1));
  if (s === "end of year" || s === "end of the year" || s === "eoy") return toIso(Date.UTC(new Date(base).getUTCFullYear(), 11, 31));
  if (s === "end of quarter" || s === "end of the quarter" || s === "eoq") {
    const d = new Date(base);
    return toIso(Date.UTC(d.getUTCFullYear(), Math.floor(d.getUTCMonth() / 3) * 3 + 3, 0));
  }
  if ((m = IN_RE.exec(s))) {
    const n = /^\d/.test(m[1]) ? +m[1] : NUMBER_WORDS[m[1]];
    return n >= 1 && n <= 366 ? toIso(base + n * DAY * (m[2] === "week" ? 7 : 1)) : "";
  }
  return "";
}

// What may follow "by" / "due" in running text. Bare words (no lead) are only the relative phrases that cannot be anything else.
const DATE_EXPR = [
  "\\d{4}-\\d{2}-\\d{2}",
  "\\d{4}/\\d{1,2}/\\d{1,2}",
  "\\d{1,2}[/.]\\d{1,2}[/.]\\d{2,4}",
  "\\d{1,2}/\\d{1,2}",
  `${MONTH}\\s+\\d{1,2}${ORD}(?:,?\\s+\\d{4})?`,
  `\\d{1,2}${ORD}\\s+(?:of\\s+)?${MONTH}(?:,?\\s+\\d{4})?`,
  `(?:(?:this|next|coming)\\s+)?${WEEKDAY}`,
  "today|tonight|tomorrow|day after tomorrow|eod|cob|close of business",
  "end of (?:the |next )?(?:day|week|month|year|quarter)|eo[wmyq]",
  "next week|this week",
  "in (?:\\d{1,3}|a|an|one|two|three|four|five|six|seven|eight|nine|ten|twelve) (?:day|week)s?",
].join("|");
const LEAD = "(?:by|due(?:\\s+(?:on|by))?|before|no\\s+later\\s+than)\\s+(?:the\\s+)?";
const LEADED_RE = new RegExp(`\\b${LEAD}(${DATE_EXPR})(?![\\w/])`, "gi");
const BARE_RE = /\b(tomorrow|eod|cob|next week|this week|end of (?:the |next )?(?:week|month|year|quarter)|eo[wmyq]|in (?:\d{1,3}|a|an|one|two|three|four|five|six|seven|eight|nine|ten|twelve) (?:day|week)s?)(?![\w/'’])/gi; // not before an apostrophe: "tomorrow's launch" is not a deadline

/**
 * The due date written in a sentence, as { date, phrase } ("Send the deck by Friday"), or null when there is none or the
 * text names two different dates.
 * @param {string} text
 * @param {Date|string|number|null} ref
 */
function findDue(text, ref) {
  const s = String(text ?? "");
  const found = new Map();
  for (const re of [LEADED_RE, BARE_RE]) {
    for (const m of s.matchAll(re)) {
      const date = parseDate(m[1], ref);
      if (date && !found.has(date)) found.set(date, m[0]);
    }
  }
  if (found.size !== 1) return null;
  const [date, phrase] = [...found][0];
  return { date, phrase };
}

module.exports = { parseDate, findDue, refDay };
