"use strict";

// "Follow-up": the dialog that shows a ready-to-send recap of the open recording (email or chat style) with Copy and, for the
// chat style, Insert in open chat (types into the Teams compose box, never sends). The draft is shown in a textarea and built
// with textContent only (the page's CSP allows no inline script); nothing from the recording is ever set as HTML.
(function () {
  const { S, $, el, fns } = window.ViewerCommon;
  let overlay = null;
  let opener = null;
  let info = null;
  let seq = 0;

  function build() {
    overlay = el("div", "vd-overlay");
    overlay.hidden = true;
    const box = el("div", "vd-box fu-box");
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-modal", "true");
    box.setAttribute("aria-label", "Follow-up");
    box.tabIndex = -1;
    const head = el("div", "vd-head");
    head.append(el("h2", null, "Follow-up"));
    const close = el("button", "vd-btn", "Close");
    close.type = "button";
    close.addEventListener("click", hide);
    head.append(close);
    const hint = el("p", "vd-hint", "A recap built from the summary, decisions and action items. Nothing is sent: copy it, or put the chat version in the open Teams chat.");

    const style = el("select");
    for (const [v, t] of [["email", "Email"], ["chat", "Chat (short, with bullets)"]]) {
      const o = el("option", null, t);
      o.value = v;
      style.append(o);
    }
    const styleField = el("label", "vd-field");
    styleField.append(el("span", null, "Style"), style);
    const polishLabel = el("label", "vd-check");
    const polish = el("input");
    polish.type = "checkbox";
    polishLabel.append(polish, el("span", null, "Polish with model"));
    polishLabel.title = "Asks the summary model to reword the tone. Owners, dates and action items are kept; if one changes, the plain draft is used.";

    const text = el("textarea", "fu-text");
    text.setAttribute("aria-label", "Follow-up draft");
    text.rows = 14;
    const status = el("div", "vd-hint");
    status.setAttribute("role", "status");
    const err = el("div", "vd-err");
    err.setAttribute("role", "alert");
    err.hidden = true;
    const copy = el("button", "vd-btn primary", "Copy");
    copy.type = "button";
    const insert = el("button", "vd-btn", "Insert in open chat");
    insert.type = "button";
    insert.title = "Types the text into the message box of the chat open in Teams. You press Enter to send it.";
    const row = el("div", "vd-row");
    row.append(copy, insert);

    box.append(head, hint, styleField, polishLabel, text, row, status, err);
    overlay.append(box);
    overlay.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        hide();
      }
    });
    overlay.addEventListener("mousedown", (e) => {
      if (e.target === overlay) hide();
    });
    document.body.append(overlay);

    const fail = (message) => {
      err.textContent = message;
      err.hidden = false;
    };
    const refresh = async () => {
      const mine = ++seq;
      err.hidden = true;
      status.textContent = polish.checked ? "Asking the model..." : "";
      for (const b of [copy, insert]) b.disabled = true;
      const res = await window.recorderViewer.followUpBuild(style.value, polish.checked).catch(() => null);
      if (mine !== seq) return; // a newer choice is already being built
      status.textContent = "";
      if (!res?.ok) {
        text.value = "";
        return fail(res?.error || "The follow-up could not be built.");
      }
      text.value = res.text;
      status.textContent = res.note || (res.polished ? "Reworded by the model; every action item is unchanged." : res.empty ? "This summary has no sections or action items to recap." : "");
      copy.disabled = false;
      insert.disabled = !info.canInsert || style.value !== "chat";
    };
    style.addEventListener("change", refresh);
    polish.addEventListener("change", refresh);
    copy.addEventListener("click", async () => {
      err.hidden = true;
      const res = await window.recorderViewer.followUpCopy(text.value).catch(() => null);
      if (res?.ok) status.textContent = "Copied.";
      else fail("It could not be copied. Select the text and press Ctrl+C.");
    });
    insert.addEventListener("click", async () => {
      err.hidden = true;
      status.textContent = "";
      const res = await window.recorderViewer.followUpInsert(text.value).catch(() => null);
      if (res?.ok) status.textContent = "Inserted in the open chat. Read it and press Enter to send.";
      else fail(res?.error || "The text could not be put in the chat. Copy it instead.");
    });
    overlay.refs = { style, polish, polishLabel, text, status, err, copy, insert };
  }

  function hide() {
    if (!overlay) return;
    overlay.hidden = true;
    opener?.focus?.();
  }

  async function open() {
    opener = document.activeElement;
    if (!overlay) build();
    const r = overlay.refs;
    r.err.hidden = true;
    r.status.textContent = "";
    r.text.value = "";
    overlay.hidden = false;
    info = await window.recorderViewer.followUpInfo().catch(() => null);
    if (!info?.ok) {
      r.err.textContent = info?.error || "The recording could not be read.";
      r.err.hidden = false;
      return;
    }
    r.polishLabel.hidden = !info.canPolish;
    r.polish.checked = false;
    r.insert.hidden = !info.canInsert;
    r.style.dispatchEvent(new Event("change"));
    r.style.focus();
  }

  fns.initFollowUpDialog = () => {
    const btn = $("btn-followup");
    btn.hidden = false;
    btn.addEventListener("click", open);
    if (S.data.openFollow) open();
  };
})();
