"use strict";

// Recording-list housekeeping: stars, disk use, the retention prune notice and "Clean up names". Loaded before viewer.js, which
// calls window.viewerMaint.decorateRow() for each row and refresh() after the list is drawn. Talks only to window.recorderMaint.
(() => {
  const el = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const size = (bytes) => {
    const n = Number(bytes) || 0;
    if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
    if (n >= 1e6) return `${(n / 1e6).toFixed(1)} MB`;
    return `${Math.max(1, Math.round(n / 1e3))} kB`;
  };
  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

  /** A star button and the folder size on one list row. */
  function decorateRow(item, r) {
    const head = item.querySelector(".lib-head");
    const sub = item.querySelector(".lib-sub-line");
    if (sub && r.bytes) sub.append(document.createTextNode(`${sub.textContent ? " · " : ""}${size(r.bytes)}`));
    if (!head) return;
    const star = el("button", "lib-star");
    star.type = "button";
    const paint = (on) => {
      star.textContent = on ? "★" : "☆";
      star.setAttribute("aria-pressed", String(on));
      star.title = on ? "Starred: kept when old recordings are pruned. Click to unstar." : "Star to keep this recording when old recordings are pruned";
      star.setAttribute("aria-label", star.title);
    };
    let on = r.starred === true;
    paint(on);
    star.addEventListener("click", async (e) => {
      e.stopPropagation();
      const res = await window.recorderMaint.star(r.dir, !on).catch(() => ({ ok: false }));
      if (res.ok) {
        on = res.starred;
        r.starred = on;
        paint(on);
      }
    });
    star.addEventListener("keydown", (e) => e.stopPropagation()); // Enter on the star must not open the recording
    head.insertBefore(star, head.querySelector(".lib-date"));
  }

  let namesBox = null;

  async function showNames(box, out) {
    const items = await window.recorderMaint.namesPreview().catch(() => []);
    box.replaceChildren();
    box.hidden = false;
    if (!items.length) {
      box.append(el("div", "maint-line", "Every title already starts with a letter. Nothing to rename."));
      return;
    }
    box.append(el("div", "maint-line", `${plural(items.length, "recording")} would be renamed. Untick any you want to leave.`));
    const rows = [];
    for (const i of items) {
      const row = el("label", "maint-name");
      const cb = el("input");
      cb.type = "checkbox";
      cb.checked = true;
      row.append(cb, el("span", "maint-from", i.from || i.folder), document.createTextNode(" → "), el("span", "maint-to", i.to));
      box.append(row);
      rows.push([cb, i.dir]);
    }
    const apply = el("button", "btn", "Rename selected");
    apply.type = "button";
    apply.addEventListener("click", async () => {
      apply.disabled = true;
      const res = await window.recorderMaint.namesApply(rows.filter(([cb]) => cb.checked).map(([, dir]) => dir)).catch(() => ({ ok: false }));
      if (res.canceled) {
        apply.disabled = false;
        return;
      }
      out.textContent = res.ok ? `Renamed ${plural(res.renamed, "recording")}${res.failed ? `, ${res.failed} failed` : ""}.` : "Rename failed.";
      box.hidden = true;
      window.viewerMaint.reload?.();
    });
    box.append(apply);
  }

  /** The bar above the list: disk use, the prune notice with its button, and Clean up names. */
  async function refresh() {
    const bar = document.getElementById("maint");
    if (!bar || !window.recorderMaint) return;
    const prior = bar.querySelector(".maint-out")?.textContent ?? "";
    const status = await window.recorderMaint.status().catch(() => null);
    bar.replaceChildren();
    if (!status) return;
    const { usage, retention } = status;
    const row = el("div", "maint-row");
    row.append(el("span", "maint-line", `${plural(usage.count, "recording")} on disk, ${size(usage.bytes)}`));
    const out = el("span", "maint-out", prior);
    out.setAttribute("role", "status");
    const names = el("button", "btn", "Clean up names…");
    names.type = "button";
    namesBox = el("div", "maint-names");
    namesBox.hidden = true;
    names.addEventListener("click", () => (namesBox.hidden ? showNames(namesBox, out) : (namesBox.hidden = true)));
    row.append(names, out);
    bar.append(row);
    if (retention.days > 0 && retention.count > 0) {
      const line = el("div", "maint-row maint-prune");
      const what = retention.scope === "folder" ? "deleted" : "stripped of their audio and screenshots";
      line.append(el("span", "maint-line", `${plural(retention.count, "recording")} older than ${plural(retention.days, "day")} would be pruned (${size(retention.bytes)}, ${what}).`));
      const prune = el("button", "btn", "Prune now");
      prune.type = "button";
      prune.addEventListener("click", async () => {
        prune.disabled = true;
        const res = await window.recorderMaint.prune().catch(() => ({ ok: false }));
        if (res.canceled) {
          prune.disabled = false;
          return;
        }
        out.textContent = res.ok ? `Pruned ${plural(res.pruned, "recording")}, ${size(res.bytes)} freed.` : "Prune failed.";
        window.viewerMaint.reload?.();
      });
      line.append(prune);
      bar.append(line);
    }
    bar.append(namesBox);
  }

  window.viewerMaint = { decorateRow, refresh, reload: null };
})();
