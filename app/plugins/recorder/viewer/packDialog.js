"use strict";

// "Share pack": the dialog that bundles the open recording into a Markdown folder and/or a PDF, and starts an email draft.
// Built with textContent only (the page's CSP allows no inline script). The page never names a path: it sends choices and
// file names of images the main process listed, and the main process checks every one again (meetingPack.js).
(function () {
  const { S, $, el, fns } = window.ViewerCommon;
  let overlay = null;
  let opener = null;
  let info = null;
  const picked = new Set();

  const row = (...kids) => {
    const d = el("div", "vd-row pk-row");
    d.append(...kids);
    return d;
  };
  const check = (label, checked) => {
    const l = el("label", "vd-check");
    const box = el("input");
    box.type = "checkbox";
    box.checked = checked;
    l.append(box, el("span", null, label));
    return { l, box };
  };

  /** "05:30" or "1:05:30" as milliseconds; "" is no limit (null); anything else is NaN. */
  function parseTime(value) {
    const v = String(value).trim();
    if (!v) return null;
    const m = /^(?:(\d{1,3}):)?(\d{1,3}):([0-5]?\d)$/.exec(v);
    return m ? ((Number(m[1] ?? 0) * 60 + Number(m[2])) * 60 + Number(m[3])) * 1000 : Number.NaN;
  }

  function build() {
    overlay = el("div", "vd-overlay");
    overlay.hidden = true;
    const box = el("div", "vd-box pk-box");
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-modal", "true");
    box.setAttribute("aria-label", "Share pack");
    box.tabIndex = -1;
    const head = el("div", "vd-head");
    head.append(el("h2", null, "Share pack"));
    const close = el("button", "vd-btn", "Close");
    close.type = "button";
    close.addEventListener("click", hide);
    head.append(close);
    const hint = el("p", "vd-hint", "Bundles this recording into a folder inside its own folder. Nothing is uploaded.");

    const parts = el("fieldset", "pk-set");
    parts.append(el("legend", null, "Include"));
    const summary = check("Summary and action items", true);
    const notes = check("Notes", true);
    const transcript = check("Transcript", true);
    const from = el("input");
    from.placeholder = "00:00";
    from.size = 8;
    from.setAttribute("aria-label", "Transcript from (mm:ss, empty for the start)");
    const to = el("input");
    to.placeholder = "end";
    to.size = 8;
    to.setAttribute("aria-label", "Transcript to (mm:ss, empty for the end)");
    const range = row(el("span", "vd-hint", "Only lines from"), from, el("span", "vd-hint", "to"), to);
    parts.append(summary.l, notes.l, transcript.l, range);

    const shotsSet = el("fieldset", "pk-set");
    shotsSet.append(el("legend", null, "Screenshots"));
    const bulk = row();
    const mk = (label, fn) => {
      const b = el("button", "vd-btn", label);
      b.type = "button";
      b.addEventListener("click", fn);
      return b;
    };
    const grid = el("div", "pk-grid");
    const noShots = el("p", "vd-hint", "This recording has no screenshots.");
    shotsSet.append(bulk, grid, noShots);

    const privacy = el("fieldset", "pk-set");
    privacy.append(el("legend", null, "Privacy"));
    const redactOn = check("Hide sensitive details", false);
    const redactKinds = el("div", "pk-redact");
    const emails = check("Email addresses", true);
    const phones = check("Phone numbers", true);
    const secrets = check("Secrets (keys, tokens, passwords, private keys)", true);
    const urls = check("Link query strings (the part after ?)", true);
    const captions = check("Screenshot captions and text read from screenshots", false);
    const noImages = check("Leave screenshots out", false);
    const names = el("textarea");
    names.rows = 2;
    names.placeholder = "Names or words to hide, separated by commas";
    names.setAttribute("aria-label", "Names or words to hide, separated by commas or new lines");
    names.maxLength = 4000;
    const preview = el("div", "vd-hint pk-preview");
    preview.setAttribute("role", "status");
    redactKinds.append(emails.l, phones.l, secrets.l, urls.l, names, captions.l, noImages.l, preview);
    privacy.append(redactOn.l, el("p", "vd-hint", "Applies to the copy in the pack only (summary, notes, transcript, speaker names, captions, the PDF and the email draft). The recording is not changed."), redactKinds);

    const format = el("select");
    for (const [v, t] of [["both", "Markdown folder and PDF"], ["markdown", "Markdown folder"], ["pdf", "PDF"]]) {
      const o = el("option", null, t);
      o.value = v;
      format.append(o);
    }
    const formatField = el("label", "vd-field");
    formatField.append(el("span", null, "Format"), format);

    const status = el("div", "vd-hint");
    status.setAttribute("role", "status");
    const err = el("div", "vd-err");
    err.setAttribute("role", "alert");
    err.hidden = true;
    const create = el("button", "vd-btn primary", "Create pack");
    create.type = "button";
    const open = el("button", "vd-btn", "Open folder");
    open.type = "button";
    const email = el("button", "vd-btn", "Email draft");
    email.type = "button";
    email.title = "Opens your mail program with the title as subject and the summary as text. Nothing is sent.";
    const buttons = row(create, open, email);

    box.append(head, hint, parts, shotsSet, privacy, formatField, buttons, status, err);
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
    const busy = async (btn, work) => {
      err.hidden = true;
      status.textContent = "";
      for (const b of [create, open, email]) b.disabled = true;
      try {
        await work();
      } catch {
        fail("That did not work. Try again.");
      } finally {
        for (const b of [create, open, email]) b.disabled = false;
      }
    };

    /** The "Hide sensitive details" choices as the main process expects them; undefined when it is off. */
    const redactReq = () =>
      redactOn.box.checked
        ? { emails: emails.box.checked, phones: phones.box.checked, secrets: secrets.box.checked, urls: urls.box.checked, captions: captions.box.checked, noImages: noImages.box.checked, names: names.value.split(/[,\n;]/).map((n) => n.trim()).filter(Boolean).slice(0, 200) }
        : undefined;
    const request = (fromMs, toMs) => ({ summary: summary.box.checked, notes: notes.box.checked, transcript: transcript.box.checked, fromMs, toMs, images: [...picked], format: format.value, redact: redactReq() });
    let previewed = null; // the request key the shown preview belongs to
    const syncCreate = () => {
      redactKinds.hidden = !redactOn.box.checked;
      create.textContent = !redactOn.box.checked ? "Create pack" : previewed ? "Save redacted pack" : "Preview what is hidden";
    };
    const stale = () => {
      previewed = null;
      preview.replaceChildren();
      syncCreate();
    };
    box.addEventListener("input", stale);
    box.addEventListener("change", stale);

    create.addEventListener("click", () =>
      busy(create, async () => {
        const fromMs = parseTime(from.value);
        const toMs = parseTime(to.value);
        if (Number.isNaN(fromMs) || Number.isNaN(toMs)) return fail("Write the time range as mm:ss, for example 05:30.");
        const req = request(fromMs, toMs);
        const key = JSON.stringify(req);
        if (req.redact && previewed !== key) {
          const pv = await window.recorderViewer.packRedactPreview(req);
          if (!pv?.ok) return fail(pv?.error || "The preview could not be made.");
          preview.replaceChildren(el("strong", null, pv.total > 0 ? `Will be hidden: ${pv.summary}.` : "Nothing sensitive was found with these settings."));
          for (const s of pv.samples ?? []) preview.append(el("div", null, `${s.kind}: ${s.text}`));
          if (pv.total > 0) preview.append(el("div", null, "Check the samples, then save. Change a setting to preview again."));
          previewed = key;
          syncCreate();
          return;
        }
        status.textContent = format.value === "markdown" ? "Creating..." : "Creating the PDF...";
        const res = await window.recorderViewer.packCreate(req);
        status.textContent = "";
        if (!res?.ok) return fail(res?.error || "The pack could not be created.");
        status.textContent = `Saved in the folder "${res.packName}" (${[res.hasMarkdown ? "pack.md" : "", res.hasPdf ? "PDF" : ""].filter(Boolean).join(" and ")}).`;
      }),
    );
    open.addEventListener("click", () =>
      busy(open, async () => {
        const res = await window.recorderViewer.packOpen();
        if (!res?.ok) fail(res?.error || "The folder could not be opened.");
      }),
    );
    email.addEventListener("click", () =>
      busy(email, async () => {
        const res = await window.recorderViewer.packEmail({ redact: redactReq() });
        if (!res?.ok) return fail(res?.error || "No email program could be opened.");
        status.textContent = res.truncated ? "Draft opened. The summary was shortened; the full pack is in the recording folder." : "Draft opened. Add the recipients and send it from your mail program.";
      }),
    );

    overlay.refs = { redactOn, names, stale, summary, notes, transcript, range, format, grid, noShots, bulk, mk, status, err, create, open };
  }

  function drawGrid() {
    const { grid, noShots, bulk, mk } = overlay.refs;
    grid.replaceChildren();
    bulk.replaceChildren();
    noShots.hidden = info.images.length > 0;
    bulk.hidden = info.images.length === 0;
    const sync = () => {
      for (const l of grid.children) l.querySelector("input").checked = picked.has(l.dataset.file);
    };
    const set = (pred) => () => {
      picked.clear();
      for (const i of info.images) if (pred(i)) picked.add(i.file);
      sync();
    };
    bulk.append(mk("All", set(() => true)), mk("None", set(() => false)), mk("Added by hand only", set((i) => i.kind === "manual")));
    for (const i of info.images) {
      const l = el("label", "pk-shot");
      l.dataset.file = i.file;
      const box = el("input");
      box.type = "checkbox";
      box.checked = picked.has(i.file);
      box.setAttribute("aria-label", `Screenshot at ${i.elapsed}${i.caption ? `, ${i.caption}` : ""}`);
      box.addEventListener("change", () => (box.checked ? picked.add(i.file) : picked.delete(i.file)));
      const img = el("img");
      img.src = i.url;
      img.alt = "";
      img.loading = "lazy";
      l.append(box, img, el("span", null, i.elapsed));
      grid.append(l);
    }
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
    overlay.hidden = false;
    info = await window.recorderViewer.packInfo().catch(() => null);
    if (!info?.ok) {
      r.err.textContent = info?.error || "The recording could not be read.";
      r.err.hidden = false;
      r.create.disabled = true;
      return;
    }
    r.create.disabled = false;
    r.summary.box.checked = info.hasSummary;
    r.summary.box.disabled = !info.hasSummary;
    r.notes.box.checked = info.hasNotes;
    r.notes.box.disabled = !info.hasNotes;
    r.transcript.box.checked = info.rows > 0;
    r.transcript.box.disabled = info.rows === 0;
    r.range.hidden = info.rows === 0;
    r.redactOn.box.checked = info.redactDefault === true;
    if (!r.names.value && Array.isArray(info.redactNames) && info.redactNames.length > 0) r.names.placeholder = "Also always hidden: the names in your settings";
    r.stale();
    r.format.value = ["markdown", "pdf", "both"].includes(info.defaultFormat) ? info.defaultFormat : "both";
    picked.clear();
    for (const i of info.images) if (i.kind === "manual") picked.add(i.file);
    drawGrid();
    r.create.focus();
  }

  fns.initPackDialog = () => {
    $("btn-pack").hidden = false;
    $("btn-pack").addEventListener("click", open);
    if (S.data.openPack) open();
  };
})();
