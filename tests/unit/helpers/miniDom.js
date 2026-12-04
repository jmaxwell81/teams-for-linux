'use strict';

// A very small DOM for the recorder tests: just enough of Element and Document
// (querySelector[All], closest, getAttribute, textContent, sibling/parent
// links) to run the caption and chat extraction over REAL captured Teams HTML
// without jsdom. Selectors: comma lists of compounds made of an optional tag,
// #id, .class and [attr], [attr="v"], [attr^="v"], [attr*="v" i]. No combinators.

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const RAW = new Set(['script', 'style', 'noscript', 'template']);

const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ' };
const decode = (s) => s.replace(/&(amp|lt|gt|quot|nbsp|#39);/g, (m) => ENTITIES[m]);

class MiniElement {
	constructor(tagName, attrs, parent) {
		this.tagName = tagName;
		this.attrs = attrs;
		this.parentElement = parent;
		this.childNodes = []; // MiniElement | string
		this.hidden = false;
		this.isConnected = true;
	}
	get id() { return this.attrs.id || ''; }
	get className() { return this.attrs.class || ''; }
	get children() { return this.childNodes.filter((n) => typeof n !== 'string'); }
	get previousElementSibling() {
		if (!this.parentElement) return null;
		const sibs = this.parentElement.children;
		return sibs[sibs.indexOf(this) - 1] || null;
	}
	get textContent() {
		return this.childNodes.map((n) => (typeof n === 'string' ? n : n.textContent)).join('');
	}
	getAttribute(name) { return Object.hasOwn(this.attrs, name) ? this.attrs[name] : null; }
	querySelectorAll(sel) {
		const matchers = parseSelector(sel);
		const out = [];
		const walk = (node) => {
			for (const c of node.children) {
				if (matchers.some((m) => m(c))) out.push(c);
				walk(c);
			}
		};
		walk(this);
		return out;
	}
	querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
	closest(sel) {
		const matchers = parseSelector(sel);
		for (let n = this; n && n.tagName !== '#document'; n = n.parentElement) {
			if (matchers.some((m) => m(n))) return n;
		}
		return null;
	}
}

function parseSelector(sel) {
	return sel.split(/,(?![^[]*\])/).map((part) => compound(part.trim()));
}

function compound(src) {
	const tests = [];
	const re = /^([a-zA-Z][\w-]*)|#([\w-]+)|\.([\w-]+)|\[([\w:-]+)(?:([\^*$]?=)"([^"]*)"(\s+i)?)?\]/y;
	let m;
	re.lastIndex = 0;
	while (re.lastIndex < src.length && (m = re.exec(src))) {
		const [, tag, id, cls, attr, op, val, ci] = m;
		if (tag) tests.push((e) => e.tagName === tag.toLowerCase());
		else if (id) tests.push((e) => e.id === id);
		else if (cls) tests.push((e) => e.className.split(/\s+/).includes(cls));
		else {
			tests.push((e) => {
				const v = e.getAttribute(attr);
				if (v === null) return false;
				if (!op) return true;
				const a = ci ? v.toLowerCase() : v;
				const b = ci ? val.toLowerCase() : val;
				if (op === '=') return a === b;
				if (op === '^=') return a.startsWith(b);
				if (op === '$=') return a.endsWith(b);
				return a.includes(b);
			});
		}
	}
	if (re.lastIndex < src.length) throw new Error(`miniDom: unsupported selector "${src}"`);
	return (e) => tests.every((t) => t(e));
}

function parseAttrs(src) {
	const attrs = {};
	const re = /([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
	let m;
	while ((m = re.exec(src))) attrs[m[1].toLowerCase()] = decode(m[2] ?? m[3] ?? m[4] ?? '');
	return attrs;
}

/** Parse an HTML string into a document-like object. */
function parseHtml(html, { title = '' } = {}) {
	const root = new MiniElement('#document', {}, null);
	let cur = root;
	const re = /<!--[\s\S]*?-->|<!\w[^>]*>|<\/([a-zA-Z][\w:-]*)\s*>|<([a-zA-Z][\w:-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>|([^<]+|<)/g;
	let m;
	while ((m = re.exec(html))) {
		if (m[1]) {
			const name = m[1].toLowerCase();
			for (let n = cur; n && n !== root; n = n.parentElement) {
				if (n.tagName === name) { cur = n.parentElement; break; }
			}
		} else if (m[2]) {
			const name = m[2].toLowerCase();
			const selfClose = m[3].trimEnd().endsWith('/');
			const el = new MiniElement(name, parseAttrs(m[3]), cur);
			cur.childNodes.push(el);
			if (RAW.has(name)) {
				const end = html.toLowerCase().indexOf(`</${name}`, re.lastIndex);
				re.lastIndex = end < 0 ? html.length : html.indexOf('>', end) + 1;
			} else if (!VOID.has(name) && !selfClose) {
				cur = el;
			}
		} else if (m[4] !== undefined) {
			cur.childNodes.push(decode(m[4]));
		}
	}
	root.title = title;
	root.defaultView = null; // no layout: visibility checks fall back to "visible"
	return root;
}

module.exports = { parseHtml, MiniElement };
