"use strict";

// Recording viewer, action items: the checklist in a recording's summary (tick off, owner and due badges, "Open only") and the
// Open items list across all recordings (library toolbar). Loaded by viewer.html after summary.js; state lives in actions.json
// in the main process. Builds DOM with textContent only.
(function () {
  const { $, el, fns } = window.ViewerCommon;
  let openOnly = false;
  let token = 0;

  const pad = (n) => String(n).padStart(2, "0");
  const todayIso = () => {
    const d = new Date();
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  };
  const dueLabel = (iso) => {
    const [y, m, d] = iso.split("-").map(Number);
    return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", year: y === new Date().getFullYear() ? undefined : "numeric" });
  };

  /** One action item row: checkbox, the task, owner and due badges. `onToggle(checked)` returns a promise of {ok}. */
  function itemRow(item, onToggle) {
    const li = el("li", "ai-item");
    const label = el("label", "ai-label");
    const box = el("input");
    box.type = "checkbox";
    box.checked = item.done === true;
    box.setAttribute("aria-label", `Done: ${item.task}`);
    const task = el("span", "ai-task", item.task);
    label.append(box, task);
    li.append(label);
    if (item.owner) li.append(el("span", "ai-badge ai-owner", item.owner));
    const showDue = item.due || item.dueText;
    if (showDue) {
      const overdue = Boolean(item.due) && item.due < todayIso() && !box.checked;
      const badge = el("span", `ai-badge ai-due${overdue ? " ai-overdue" : ""}`, `${overdue ? "Overdue " : "Due "}${item.due ? dueLabel(item.due) : item.dueText}`);
      badge.title = item.due ? item.due : "Date as written in the summary";
      li.append(badge);
    }
    const paint = () => {
      li.classList.toggle("ai-done", box.checked);
      if (item.due) li.querySelector(".ai-due")?.classList.toggle("ai-overdue", !box.checked && item.due < todayIso());
    };
    paint();
    box.addEventListener("change", async () => {
      const want = box.checked;
      box.disabled = true;
      const r = await onToggle(want).catch(() => ({ ok: false }));
      box.disabled = false;
      if (r?.ok) item.done = want;
      else box.checked = !want;
      paint();
      li.dispatchEvent(new CustomEvent("ai-changed", { bubbles: true }));
    });
    return li;
  }

  /** Fill `box` (in the summary) with the open recording's action items. */
  async function renderActionList(box) {
    const mine = ++token;
    const got = await window.recorderViewer.actionItems().catch(() => ({ ok: false }));
    if (mine !== token || !box.isConnected) return;
    box.replaceChildren();
    if (!got.ok || !got.items.length) {
      box.append(el("p", "ai-none", "None"));
      return;
    }
    const bar = el("div", "ai-bar");
    const filter = el("label", "ai-filter");
    const cb = el("input");
    cb.type = "checkbox";
    cb.checked = openOnly;
    filter.append(cb, document.createTextNode(" Open only"));
    const count = el("span", "ai-count");
    bar.append(filter, count);
    const list = el("ul", "ai-list");
    const rows = got.items.map((item) => ({ item, li: itemRow(item, (done) => window.recorderViewer.actionDone(item.id, done)) }));
    for (const r of rows) list.append(r.li);
    const sync = () => {
      let open = 0;
      for (const r of rows) {
        if (!r.item.done) open++;
        r.li.hidden = openOnly && r.item.done === true;
      }
      count.textContent = `${open} open of ${rows.length}`;
    };
    cb.addEventListener("change", () => {
      openOnly = cb.checked;
      sync();
    });
    list.addEventListener("ai-changed", sync);
    sync();
    box.append(bar, list);
  }

  // ── Open items across all recordings ──────────────────────────────────────
  async function showOpenItems() {
    $("empty").hidden = true;
    const view = $("open-items");
    view.hidden = false;
    const body = $("open-items-body");
    body.replaceChildren(el("div", "no-hits", "Loading…"));
    const got = await window.recorderViewer.openItems().catch(() => ({ ok: false }));
    body.replaceChildren();
    if (!got.ok) {
      body.append(el("div", "no-hits", "Could not read the action items."));
      return;
    }
    const { counts } = got;
    const total = el("div", "lib-note");
    const note = () => {
      const left = body.querySelectorAll(".ai-item:not(.ai-done)").length;
      total.textContent = left ? `${left} open action item${left === 1 ? "" : "s"}${counts.overdue ? `, ${counts.overdue} overdue` : ""}` : "Nothing is open.";
    };
    body.append(total);
    for (const group of got.groups) {
      if (!group.items.length) continue;
      const section = el("section", "ai-group");
      section.dataset.group = group.key;
      section.append(el("h3", "ai-group-title", `${group.label} (${group.items.length})`));
      const ul = el("ul", "ai-list");
      for (const item of group.items) {
        const li = itemRow(item, (done) => window.recorderViewer.actionDone(item.id, done, item.dir));
        const link = el("button", "ai-link", `${item.title}${item.recordedAt ? ` · ${new Date(item.recordedAt).toLocaleDateString()}` : ""}`);
        link.type = "button";
        link.title = "Open this recording at its summary";
        link.addEventListener("click", () => window.recorderViewer.open(item.dir, undefined, "summary"));
        li.append(link);
        ul.append(li);
      }
      section.append(ul);
      body.append(section);
    }
    if (!got.groups.some((g) => g.items.length)) body.append(el("div", "no-hits", "No open action items. Summaries with an Action Items section list theirs here."));
    if (!body.dataset.noteBound) {
      body.dataset.noteBound = "1"; // one listener for the life of the page, not one per time the list is opened
      body.addEventListener("ai-changed", () => body.__note?.());
    }
    body.__note = note;
    note();
  }

  function hideOpenItems() {
    $("open-items").hidden = true;
    $("empty").hidden = false;
    fns.reloadLibrary?.();
  }

  fns.renderActionList = renderActionList;
  fns.showOpenItems = showOpenItems;
  $("btn-open-items").addEventListener("click", showOpenItems);
  $("btn-open-items-back").addEventListener("click", hideOpenItems);
})();
