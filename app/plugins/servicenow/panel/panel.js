"use strict";

// ServiceNow panel page. All DOM is built with textContent; the main process
// owns the data and the clipboard, and this page only names what to copy.
(function () {
  const api = window.snPanel;
  const $ = (id) => document.getElementById(id);
  const SVG_NS = "http://www.w3.org/2000/svg";

  let state = null;
  const open = new Set(); // filter ids that are expanded
  const openGroups = new Set(); // `${filterId}\0${groupKey}` of expanded groups
  const groupData = new Map(); // same key -> {tickets} | {error} | {loading: true}
  let lastUpdate = null;
  let toastTimer = null;

  function el(tag, className, text) {
    const e = document.createElement(tag);
    if (className) e.className = className;
    if (text != null) e.textContent = text;
    return e;
  }

  function age(ms) {
    if (!Number.isFinite(ms)) return "";
    const s = Math.max(0, Math.floor((Date.now() - ms) / 1000));
    if (s < 3600) return `${Math.max(1, Math.floor(s / 60))}m`;
    if (s < 86400) return `${Math.floor(s / 3600)}h`;
    return `${Math.floor(s / 86400)}d`;
  }

  function toast(message) {
    document.querySelectorAll(".toast").forEach((t) => t.remove());
    document.body.append(el("div", "toast", message));
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => document.querySelectorAll(".toast").forEach((t) => t.remove()), 1600);
  }

  function sparkline(history) {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("class", "spark");
    svg.setAttribute("viewBox", "0 0 60 16");
    svg.setAttribute("aria-hidden", "true");
    if (history.length > 1) {
      const min = Math.min(...history);
      const span = Math.max(...history) - min || 1;
      const step = 60 / (history.length - 1);
      const pts = history.map((v, i) => `${(i * step).toFixed(1)},${(15 - ((v - min) / span) * 14).toFixed(1)}`).join(" ");
      const line = document.createElementNS(SVG_NS, "polyline");
      line.setAttribute("points", pts);
      svg.append(line);
    }
    return svg;
  }

  async function act(fn, done) {
    const ok = await fn();
    toast(ok ? done : "Nothing to do");
  }

  function ticketRow(filterId, t) {
    const row = el("div", "ticket");
    row.tabIndex = 0;
    row.dataset.nav = "1";
    row.dataset.filter = filterId;
    row.dataset.number = t.number;
    const top = el("div", "t-top");
    top.append(el("span", "t-number", t.number), el("span", "t-age", age(t.openedMs)));
    row.append(top, el("div", "t-desc", t.description));
    const meta = el("div", "t-meta");
    for (const v of [t.state, t.assignee, t.priority]) if (v) meta.append(el("span", null, v));
    row.append(meta);
    const actions = el("div", "t-actions");
    const add = (label, title, fn) => {
      const b = el("button", "btn", label);
      b.type = "button";
      b.title = title;
      b.addEventListener("click", (e) => { e.stopPropagation(); fn(); });
      actions.append(b);
    };
    add("Copy", "Copy text and link (c)", () => act(() => api.copy("ticket", filterId, t.number), "Copied"));
    add("Markdown", "Copy as a Markdown link (m)", () => act(() => api.copy("markdown", filterId, t.number), "Copied as Markdown"));
    add("Insert", "Insert into the Teams message box, not sent (i)", () => act(() => api.insert("ticket", filterId, t.number), "Inserted"));
    add("Search", "Search for it in Teams (s)", () => act(() => api.searchTeams(t.number), "Searching in Teams"));
    add("Open", "Open in the browser (o)", () => api.open(t.url));
    row.append(actions);
    return row;
  }

  const gid = (filterId, key) => `${filterId}\0${key}`;

  function openLink(label, title, url) {
    const b = el("button", "btn open-all", label);
    b.type = "button";
    b.title = title;
    b.addEventListener("click", (e) => { e.stopPropagation(); api.open(url); });
    return b;
  }

  async function loadGroup(filterId, key) {
    const id = gid(filterId, key);
    if (!groupData.has(id)) groupData.set(id, { loading: true });
    const r = await api.groupTickets(filterId, key);
    groupData.set(id, r?.ok ? { tickets: r.tickets } : { error: r?.error || "Could not load" });
    render();
  }

  function toggleGroup(filterId, key) {
    const id = gid(filterId, key);
    if (openGroups.has(id)) openGroups.delete(id);
    else { openGroups.add(id); loadGroup(filterId, key); }
    render();
  }

  // A grouped queue lists its groups (value and count, biggest first); a group opens to its tickets.
  function groupRows(f) {
    const out = [];
    if (f.listUrl) {
      const bar = el("div", "tile-tools");
      bar.append(openLink("Open all", `Open the list of all ${f.count ?? ""} in ServiceNow`, f.listUrl));
      out.push(bar);
    }
    if (f.groups.length === 0 && !f.error) out.push(el("div", "empty", f.count === 0 ? "Nothing here." : "No data yet."));
    for (const g of f.groups) {
      const id = gid(f.id, g.key);
      const isOpen = openGroups.has(id);
      const wrap = el("div", "group-block");
      const row = el("div", "group-row");
      const head = el("button", "group-head");
      head.type = "button";
      head.dataset.nav = "1";
      head.setAttribute("aria-expanded", String(isOpen));
      head.append(el("span", "chev", isOpen ? "▾" : "▸"), el("span", "group-name", g.label), el("span", "group-count", String(g.count)));
      head.addEventListener("click", () => toggleGroup(f.id, g.key));
      row.append(head, openLink("Open all", `Open these ${g.count} in ServiceNow`, g.url));
      wrap.append(row);
      if (isOpen) {
        const data = groupData.get(id) ?? { loading: true };
        if (data.loading) wrap.append(el("div", "empty", "Loading..."));
        else if (data.error) wrap.append(el("div", "tile-error", data.error));
        else if (data.tickets.length === 0) wrap.append(el("div", "empty", "Nothing here."));
        else for (const t of data.tickets) wrap.append(ticketRow(f.id, t));
        if (!data.loading && !data.error && g.count > data.tickets.length) wrap.append(el("div", "empty", `Showing ${data.tickets.length} of ${g.count}. Use Open all for the rest.`));
      }
      out.push(wrap);
    }
    return out;
  }

  function tile(f) {
    const isOpen = open.has(f.id);
    const root = el("section", "tile");
    root.setAttribute("role", "listitem");
    root.dataset.open = String(isOpen);
    root.dataset.id = f.id;

    const head = el("button", "tile-head");
    head.type = "button";
    head.dataset.nav = "1";
    head.dataset.head = f.id;
    head.setAttribute("aria-expanded", String(isOpen));
    const badge = el("span", "badge", f.count == null ? "–" : String(f.count));
    badge.dataset.level = f.count == null ? "none" : f.level;
    const d = f.change.delta;
    const delta = el("span", "delta", d === 0 ? "" : d > 0 ? `+${d}` : String(d));
    delta.dataset.dir = f.change.direction;
    delta.title = "Change since the last poll";
    head.append(el("span", "chev", "▸"), el("span", "tile-name", f.name), sparkline(f.history), delta, badge);
    head.setAttribute("aria-label", `${f.name}, ${f.count == null ? "no data" : f.count}`);
    head.addEventListener("click", () => toggle(f.id));

    const body = el("div", "tile-body");
    const inner = el("div", "tile-inner");
    if (f.error) inner.append(el("div", "tile-error", f.error));
    const grouped = f.groupBy?.length > 0;
    const tools = el("div", "tile-tools");
    if (!grouped) for (const [label, kind, title] of [["Copy list", "list", "Copy every ticket (Shift+C)"], ["Copy table", "table", "Copy as a table"], ["Insert list", "insert-list", "Insert into the Teams message box"]]) {
      const b = el("button", "btn", label);
      b.type = "button";
      b.title = title;
      b.addEventListener("click", () => act(() => (kind === "insert-list" ? api.insert("list", f.id) : api.copy(kind, f.id)), "Done"));
      tools.append(b);
    }
    if (grouped) inner.append(...groupRows(f));
    else {
      inner.append(tools);
      if (f.tickets.length === 0 && !f.error) inner.append(el("div", "empty", f.count === 0 ? "Nothing here." : "No data yet."));
      for (const t of f.tickets) inner.append(ticketRow(f.id, t));
    }
    body.append(inner);
    root.append(head, body);
    return root;
  }

  function toggle(id) {
    if (open.has(id)) open.delete(id);
    else open.add(id);
    const t = document.querySelector(`.tile[data-id="${CSS.escape(id)}"]`);
    if (!t) return;
    t.dataset.open = String(open.has(id));
    t.querySelector(".tile-head").setAttribute("aria-expanded", String(open.has(id)));
  }

  function render() {
    if (!state) return;
    document.documentElement.dataset.theme = state.dark ? "dark" : "light";
    for (const [level, color] of Object.entries(state.colors ?? {})) document.documentElement.style.setProperty(`--${level}`, color);
    $("btn-pin").setAttribute("aria-pressed", String(state.pinned));
    $("btn-pin").title = state.pinned ? "Unpin the panel" : "Pin the panel";

    const banner = $("banner");
    const action = $("banner-action");
    banner.hidden = state.status === "ok";
    action.hidden = true;
    if (state.status === "signin") {
      // basic: the fix is in settings (username, password); browser and oauth: sign in again.
      const settingsFix = state.authMode === "basic";
      $("banner-text").textContent = state.error || "Sign in needed.";
      action.textContent = settingsFix ? "Open sign-in settings" : "Sign in";
      action.onclick = () => (settingsFix ? api.openSettings() : api.signIn());
      action.hidden = false;
    } else if (state.status === "misconfigured") {
      $("banner-text").textContent = state.error;
      action.textContent = "Open settings";
      action.onclick = () => api.openSettings();
      action.hidden = false;
    } else if (state.status === "unreachable") {
      $("banner-text").textContent = state.error;
      action.textContent = "Retry";
      action.onclick = () => api.refresh();
      action.hidden = false;
    } else if (state.status === "paused") {
      $("banner-text").textContent = "Paused while the computer is idle.";
      action.textContent = "Refresh";
      action.onclick = () => api.refresh();
      action.hidden = false;
    }
    $("btn-refresh").classList.toggle("spin", state.refreshing === true);
    $("status").textContent = state.refreshing ? "Refreshing..." : state.updatedAt ? `Updated ${new Date(state.updatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : "";

    const tiles = $("tiles");
    const focused = document.activeElement?.dataset?.head ?? null;
    tiles.replaceChildren(...state.filters.map(tile));
    if (focused) tiles.querySelector(`[data-head="${CSS.escape(focused)}"]`)?.focus();
    $("footer").textContent = (state.filters.length === 0 ? "No filters configured." : `${state.filters.length} filters`) + (state.authLabel ? ` · Sign-in: ${state.authLabel}` : "");
  }

  // ── Search across the configured filters ──────────────────────────────────
  let searchTimer = null;
  async function runSearch() {
    const q = $("search").value.trim();
    const box = $("results");
    $("tiles").hidden = q.length > 0;
    box.hidden = q.length === 0;
    if (!q) return;
    const hits = await api.search(q);
    box.replaceChildren();
    if (hits.length === 0) box.append(el("div", "empty", "No matches."));
    let group = null;
    for (const h of hits) {
      if (h.filterName !== group) {
        group = h.filterName;
        box.append(el("div", "group", group));
      }
      box.append(ticketRow(h.filterId, { number: h.number, description: h.description, state: h.state, assignee: "", priority: h.priority, openedMs: null, url: h.url }));
    }
  }

  // ── Keyboard ───────────────────────────────────────────────────────────────
  function navItems() {
    return [...document.querySelectorAll("[data-nav]")].filter((e) => e.offsetParent !== null && (e.classList.contains("tile-head") || e.closest(".tile")?.dataset.open === "true" || e.closest("#results")));
  }

  document.addEventListener("keydown", (e) => {
    const target = e.target;
    const typing = target instanceof HTMLInputElement;
    if (e.key === "/" && !typing) { e.preventDefault(); $("search").focus(); return; }
    if (e.key === "Escape") {
      if (typing && $("search").value) { $("search").value = ""; runSearch(); } else if (state && !state.pinned) api.hide();
      return;
    }
    if (typing) { if (e.key === "ArrowDown") { e.preventDefault(); navItems()[0]?.focus(); } return; }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const items = navItems();
      const i = items.indexOf(document.activeElement);
      const next = items[Math.max(0, Math.min(items.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)))];
      if (next) { e.preventDefault(); next.focus(); }
      return;
    }
    const head = target.closest?.(".tile-head");
    if (head && (e.key === "ArrowRight" || e.key === "ArrowLeft")) {
      const id = head.dataset.head;
      if ((e.key === "ArrowRight") !== open.has(id)) toggle(id);
      return;
    }
    if (head && e.key === "C" && e.shiftKey) { act(() => api.copy("table", head.dataset.head), "Table copied"); return; }
    const row = target.closest?.(".ticket");
    if (row && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const { filter, number } = row.dataset;
      if (e.key === "c") act(() => api.copy("ticket", filter, number), "Copied");
      else if (e.key === "m") act(() => api.copy("markdown", filter, number), "Copied as Markdown");
      else if (e.key === "i") act(() => api.insert("ticket", filter, number), "Inserted");
      else if (e.key === "s") act(() => api.searchTeams(number), "Searching in Teams");
      else if (e.key === "o") row.querySelector(".t-actions .btn:last-child")?.click();
    }
  });

  // ── Resize ────────────────────────────────────────────────────────────────
  const handle = $("resize");
  handle.addEventListener("pointerdown", (e) => {
    handle.setPointerCapture(e.pointerId);
    handle.classList.add("dragging");
    const startX = e.screenX;
    const startWidth = window.innerWidth;
    const move = (ev) => api.setWidth(startWidth + (startX - ev.screenX));
    const up = () => {
      handle.classList.remove("dragging");
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
  });

  $("search").addEventListener("input", () => { clearTimeout(searchTimer); searchTimer = setTimeout(runSearch, 150); });
  $("btn-refresh").addEventListener("click", () => api.refresh());
  $("btn-pin").addEventListener("click", () => api.setPinned(!state.pinned));
  $("btn-close").addEventListener("click", () => api.hide());

  api.onState((s) => {
    state = s;
    // A new poll: groups that are open are read again (the main process dropped its cache) and keep showing the old list meanwhile.
    if (s.updatedAt !== lastUpdate) {
      lastUpdate = s.updatedAt;
      for (const id of openGroups) { const [fid, key] = id.split("\0"); if (groupData.get(id)?.tickets) loadGroup(fid, key); }
    }
    render();
    if ($("search").value.trim()) runSearch();
  });
  api.getState().then((s) => { state = s; render(); });
})();
