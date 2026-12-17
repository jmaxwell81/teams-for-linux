"use strict";

const fs = require("node:fs");

// Summary templates: the instruction line and the markdown sections the model must fill in. Every template ends with an
// "Action Items" section (added when a user template leaves it out) so the action-item export always has something to read.
// `default` reproduces the format the summarizer always used.
const ACTION_LINE = "- [ ] [task] (Owner: [name, or Unassigned], due: [yyyy-mm-dd, only if a date was stated])";
const ACTION_SECTION = { title: "Action Items", line: ACTION_LINE };

const BUILTIN = [
  {
    id: "default",
    name: "Default",
    instruction: "",
    sections: [
      { title: "Summary", line: "- [2-4 bullets: what the meeting was about and what was concluded]" },
      { title: "Decisions", line: "- [decision]" },
      ACTION_SECTION,
      { title: "Open Questions", line: "- [question or follow-up]" },
    ],
  },
  {
    id: "standup",
    name: "Standup",
    instruction: "This is a short team standup: capture what each person did, what they plan next and what blocks them.",
    sections: [
      { title: "Summary", line: "- [1-2 bullets: overall status of the team]" },
      { title: "Updates", line: "- [Person]: [done] / [next]" },
      { title: "Blockers", line: "- [Person]: [what blocks them]" },
      ACTION_SECTION,
    ],
  },
  {
    id: "one-on-one",
    name: "1:1",
    instruction: "This is a one-to-one conversation: capture topics discussed, feedback given, and commitments each side made.",
    sections: [
      { title: "Summary", line: "- [2-4 bullets: topics discussed]" },
      { title: "Feedback and Concerns", line: "- [feedback, concern or request]" },
      ACTION_SECTION,
      { title: "Follow-ups for Next Time", line: "- [topic to revisit]" },
    ],
  },
  {
    id: "workshop",
    name: "Workshop or training",
    instruction: "This is a workshop or training session: capture what was taught, examples and tools shown, questions asked and what attendees should do afterwards.",
    sections: [
      { title: "Summary", line: "- [2-4 bullets: what the session covered]" },
      { title: "Key Points", line: "- [concept, step or tip taught]" },
      { title: "Questions and Answers", line: "- [question]: [answer given, or unanswered]" },
      ACTION_SECTION,
    ],
  },
  {
    id: "decision",
    name: "Decision meeting",
    instruction: "This meeting was held to reach decisions: for each, capture the options considered, the decision and who owns it.",
    sections: [
      { title: "Summary", line: "- [2-4 bullets: the questions put to the meeting]" },
      { title: "Decisions", line: "- [decision]: [reason, and options rejected]" },
      { title: "Risks and Concerns", line: "- [risk raised]" },
      ACTION_SECTION,
      { title: "Open Questions", line: "- [question or follow-up]" },
    ],
  },
];

const TAIL = `Be concise. Only include items explicitly mentioned. Write "Unassigned" when no owner was named, and leave out the due part when no date was stated. Write each due date as yyyy-mm-dd, working out words like "Friday" or "next week" from the meeting DATE above. If a section has nothing, write "- None".`;

/** Turn a user entry ({name, instruction, sections: ["Title" | {title, hint}]}) into a template, or null when unusable. */
function normalizeUserTemplate(raw) {
  const name = typeof raw?.name === "string" ? raw.name.trim().slice(0, 60) : "";
  if (!name || !Array.isArray(raw.sections)) return null;
  const sections = [];
  for (const s of raw.sections.slice(0, 12)) {
    const title = (typeof s === "string" ? s : s?.title ?? "").toString().replace(/[#\n\r]/g, "").trim().slice(0, 60);
    if (!title) continue;
    const hint = typeof s?.hint === "string" ? s.hint.replace(/[\n\r]/g, " ").trim().slice(0, 200) : "";
    const isAction = /^action items?$/i.test(title);
    sections.push(isAction ? ACTION_SECTION : { title, line: `- [${hint || title.toLowerCase()}]` });
  }
  if (sections.length === 0) return null;
  if (!sections.some((s) => s.title === "Action Items")) sections.push(ACTION_SECTION);
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "template";
  return {
    id: `custom-${slug}`,
    name,
    instruction: typeof raw.instruction === "string" ? raw.instruction.replace(/\s+/g, " ").trim().slice(0, 600) : "",
    sections,
    custom: true,
  };
}

/** User templates from a JSON file (an array). A missing or broken file gives none; bad entries are skipped. */
function loadUserTemplates(file) {
  if (!file) return [];
  try {
    const list = JSON.parse(fs.readFileSync(file, "utf8"));
    const seen = new Set(BUILTIN.map((t) => t.id));
    const out = [];
    for (const raw of Array.isArray(list) ? list : []) {
      const t = normalizeUserTemplate(raw);
      if (t && !seen.has(t.id)) {
        seen.add(t.id);
        out.push(t);
      }
    }
    return out;
  } catch {
    return [];
  }
}

/** Built-ins first, then the user's. */
const allTemplates = (userFile) => [...BUILTIN, ...loadUserTemplates(userFile)];

/** The template for an id; the default when the id is unknown (a deleted custom template). */
function getTemplate(id, userFile) {
  return allTemplates(userFile).find((t) => t.id === id) ?? BUILTIN[0];
}

/** The instruction paragraph a template adds to the opening of a prompt ("" for the default). */
const instructionOf = (template) => (template?.instruction ? `\n${template.instruction}` : "");

/** The "Respond in this exact markdown format" block, from the template's sections. */
function structureOf(template) {
  const t = template ?? BUILTIN[0];
  const sections = t.sections.map((s) => `## ${s.title}\n${s.line}`).join("\n\n");
  return `Respond in this exact markdown format:\n\n${sections}\n\n${TAIL}`;
}

/**
 * Pick a template from the meeting title and size. Title keywords win; a two-person meeting is a 1:1; otherwise the default.
 * @param {{title?: string, participants?: string[]}} meta
 */
function autoPickTemplate(meta) {
  const title = String(meta?.title ?? "").toLowerCase();
  if (/\b(stand-?up|daily|scrum|huddle)\b/.test(title)) return "standup";
  if (/\b(1[:\-\s]?1|one[\s-]on[\s-]one|1on1)\b/.test(title)) return "one-on-one";
  if (/\b(workshop|training|webinar|onboarding|lesson|class|bootcamp)\b/.test(title)) return "workshop";
  if (/\b(decision|steering|approval|go\/no-go|review board|prioriti[sz]ation)\b/.test(title)) return "decision";
  const n = Array.isArray(meta?.participants) ? meta.participants.length : 0;
  if (n === 2) return "one-on-one";
  return "default";
}

/** Templates as the viewer's dropdown needs them. */
const listForUi = (userFile) => allTemplates(userFile).map((t) => ({ id: t.id, name: t.name, custom: t.custom === true }));

module.exports = { BUILTIN, allTemplates, getTemplate, instructionOf, structureOf, autoPickTemplate, loadUserTemplates, normalizeUserTemplate, listForUi };
