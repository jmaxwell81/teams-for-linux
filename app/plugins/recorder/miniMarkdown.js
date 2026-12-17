"use strict";

// Renders the markdown a model writes (headings, bullets, numbered lists, quotes, code, **bold**, *italic*, `code`, [text](url)) into DOM.
// Browser pages load it as window.MiniMarkdown (after linkify.js); tests require it. Built with text nodes only, never HTML.
(function (root) {
  const INLINE_RE = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|__([^_\n]+)__|\*([^*\s][^*\n]*?)\*|\[([^\]\n]{1,200})\]\((https?:\/\/[^\s)]{1,2048})\)/g;
  const MAX_CHARS = 200000;

  /** The inline parts of one line as [{ text, kind?, href? }]; kind is code | strong | em | link. Plain text is split for bare addresses by the renderer. */
  function inline(text) {
    const parts = [];
    let last = 0;
    for (const m of String(text).matchAll(INLINE_RE)) {
      if (m.index > last) parts.push({ text: text.slice(last, m.index) });
      if (m[1] !== undefined) parts.push({ text: m[1], kind: "code" });
      else if (m[2] !== undefined || m[3] !== undefined) parts.push({ text: m[2] ?? m[3], kind: "strong" });
      else if (m[4] !== undefined) parts.push({ text: m[4], kind: "em" });
      else parts.push({ text: m[5], kind: "link", href: m[6] });
      last = m.index + m[0].length;
    }
    if (last < text.length) parts.push({ text: text.slice(last) });
    return parts;
  }

  function fillInline(node, text, doc) {
    for (const p of inline(text)) {
      if (!p.kind) {
        const span = doc.createElement("span");
        root.Linkify ? root.Linkify.fill(span, p.text, doc) : (span.textContent = p.text);
        node.append(...span.childNodes);
        continue;
      }
      const tag = { code: "code", strong: "strong", em: "em", link: "a" }[p.kind];
      const el = doc.createElement(tag);
      el.textContent = p.text;
      if (p.kind === "link") {
        el.href = p.href;
        el.target = "_blank";
        el.rel = "noopener noreferrer";
        el.className = "autolink";
        el.addEventListener("click", (e) => e.stopPropagation());
      }
      node.append(el);
    }
  }

  /** Put `markdown` into `node` as paragraphs, headings, lists, quotes and code blocks. */
  function render(node, markdown, doc = root.document) {
    node.replaceChildren();
    let list = null;
    let para = null;
    let code = null;
    const flush = () => {
      list = null;
      para = null;
    };
    for (const raw of String(markdown ?? "").slice(0, MAX_CHARS).split(/\r?\n/)) {
      if (/^\s*```/.test(raw)) {
        if (code) code = null;
        else {
          flush();
          code = node.appendChild(doc.createElement("pre")).appendChild(doc.createElement("code"));
        }
        continue;
      }
      if (code) {
        code.append(doc.createTextNode(code.childNodes.length ? `\n${raw}` : raw));
        continue;
      }
      const line = raw.trimEnd();
      let m;
      if (!line.trim()) flush();
      else if ((m = /^\s{0,3}(#{1,6})\s+(.*)$/.exec(line))) {
        flush();
        const h = node.appendChild(doc.createElement(`h${Math.min(m[1].length + 2, 6)}`));
        fillInline(h, m[2], doc);
      } else if ((m = /^\s*([-*+•]|\d+[.)])\s+(.*)$/.exec(line))) {
        const tag = /\d/.test(m[1]) ? "ol" : "ul";
        if (!list || list.tagName.toLowerCase() !== tag) {
          para = null;
          list = node.appendChild(doc.createElement(tag));
        }
        fillInline(list.appendChild(doc.createElement("li")), m[2], doc);
      } else if ((m = /^\s*>\s?(.*)$/.exec(line))) {
        flush();
        fillInline(node.appendChild(doc.createElement("blockquote")), m[1], doc);
      } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
        flush();
        node.append(doc.createElement("hr"));
      } else {
        list = null;
        if (!para) para = node.appendChild(doc.createElement("p"));
        else para.append(doc.createElement("br"));
        fillInline(para, line.trim(), doc);
      }
    }
    return node;
  }

  const api = { render, inline };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.MiniMarkdown = api;
})(typeof window === "undefined" ? globalThis : window);
