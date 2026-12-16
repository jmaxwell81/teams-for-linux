"use strict";

// Turns the web addresses in a line of transcript text into links. Browser pages load it as window.Linkify; tests require it.
// DOM is built with text nodes and href only, never HTML. Only http and https addresses become links.
(function (root) {
  const URL_RE = /https?:\/\/[^\s<>"')\]]+/g;

  /** The text as [{ text } | { text, href }] parts; trailing punctuation stays outside the link. */
  function split(text) {
    const parts = [];
    let last = 0;
    for (const m of String(text).matchAll(URL_RE)) {
      let url = m[0].slice(0, 2048); // a bounded address; the rest is plain text
      let end = url.length;
      while (end > 0 && ".,;:!?".includes(url[end - 1])) end--; // linear, unlike a trailing-run regex
      url = url.slice(0, end);
      if (m.index > last) parts.push({ text: text.slice(last, m.index) });
      parts.push({ text: url, href: url });
      last = m.index + url.length;
    }
    if (last < text.length) parts.push({ text: text.slice(last) });
    return parts;
  }

  /** Put `text` into `node`, with its addresses as links (they open in the system browser, see the window's open handler). */
  function fill(node, text, doc = root.document) {
    node.replaceChildren();
    for (const p of split(String(text ?? ""))) {
      if (!p.href) {
        node.append(doc.createTextNode(p.text));
        continue;
      }
      const a = doc.createElement("a");
      a.href = p.href;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.className = "autolink";
      a.textContent = p.text;
      a.addEventListener("click", (e) => e.stopPropagation()); // a click on a link is not a click to edit the line
      node.append(a);
    }
    return node;
  }

  const api = { split, fill };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.Linkify = api;
})(typeof window === "undefined" ? globalThis : window);
