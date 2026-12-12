"use strict";
/* Turns untrusted email HTML into a safe, self-contained page for a sandboxed
   frame. Three separate layers protect the add-on:

   1. This cleaner rebuilds the email from an allow-list of tags and
      attributes. Scripts, forms, frames, embeds, SVG, event handlers,
      javascript: links and the like are removed. Remote images are removed
      unless the person asked to load them.
   2. The page gets its own security policy: no scripts, no fonts, no
      connections; images only from data: (or https: when loading images).
   3. The frame is sandboxed without allow-scripts and without
      allow-same-origin, so even a mistake in 1 and 2 cannot run code or
      reach the add-on.

   The source is parsed with DOMParser, which never runs scripts or loads
   anything. Nothing from the email is ever put into the add-on's own pages. */

/* global MC */
const Sanitize = {};

const ALLOWED_TAGS = new Set([
  "a", "abbr", "address", "article", "aside", "b", "bdi", "blockquote", "br", "caption", "center",
  "cite", "code", "col", "colgroup", "dd", "del", "details", "dfn", "div", "dl", "dt", "em",
  "figcaption", "figure", "font", "footer", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr",
  "i", "img", "ins", "kbd", "label", "li", "main", "mark", "nav", "ol", "p", "pre", "q", "s",
  "samp", "section", "small", "span", "strike", "strong", "sub", "summary", "sup", "table",
  "tbody", "td", "tfoot", "th", "thead", "tr", "tt", "u", "ul", "var", "wbr", "big", "time"
]);

/* Removed together with everything inside them. */
const DROP_TAGS = new Set([
  "script", "noscript", "iframe", "frame", "frameset", "object", "embed", "applet", "link", "meta",
  "base", "svg", "math", "template", "audio", "video", "source", "track", "canvas", "portal",
  "dialog", "form", "input", "button", "textarea", "select", "option", "optgroup", "datalist",
  "output", "head", "title", "xml", "plaintext", "xmp", "noembed", "noframes", "param", "picture",
  "map", "area", "slot", "style"
]);

const ALLOWED_ATTRS = new Set([
  "align", "valign", "width", "height", "bgcolor", "color", "face", "size", "border",
  "cellpadding", "cellspacing", "colspan", "rowspan", "nowrap", "alt", "title", "dir", "lang",
  "start", "type", "class", "span", "datetime", "cite", "open"
]);

const MAX_NODES = 20000;

/* CSS cleaning: the frame's policy already blocks every remote load. This also
   removes the old script-in-CSS tricks and, when images are blocked, url(). */
Sanitize.css = function (css, loadImages, counter) {
  /* Capped first, and only simple, bounded patterns below: a hostile email
     must not be able to freeze the popup. */
  let s = String(css || "").slice(0, 100000);
  s = s.replace(/\/\*[\s\S]{0,100000}?\*\//g, "");
  s = s.replace(/\\/g, "");
  /* A "<" could end the style block when the page is serialised again. */
  s = s.replace(/</g, "");
  s = s.replace(/@import[^;{}]{0,2000};?/gi, "");
  s = s.replace(/@font-face/gi, "@x-font-face");
  s = s.replace(/(-webkit-)?(expression|image-set|cross-fade|element|image|src|var)\s*\(/gi, "x(");
  s = s.replace(/-moz-binding|behavior\s*:/gi, "x:");
  s = s.replace(/--[\w-]{0,100}\s*:/g, "x-custom:");
  s = s.replace(/javascript\s*:/gi, "");
  s = s.replace(/position\s*:\s*(fixed|sticky)/gi, "position:static");
  s = s.replace(/url\s*\(\s*(['"]?)([^'"()\s]{0,4096})\1\s*\)/gi, (m, q, u) => {
    if (/^data:image\/(png|gif|jpe?g|webp);/i.test(u)) return m;
    if (loadImages && /^https:\/\//i.test(u)) return m;
    if (counter && /^https?:/i.test(u)) counter.blocked++;
    return "none";
  });
  /* Anything still shaped like url( was not a simple address: drop it. */
  s = s.replace(/url\s*\(/gi, "x(");
  /* With images blocked, no web address may remain anywhere in the CSS. */
  if (!loadImages) s = s.replace(/(['"])[^'"]{0,4096}?(https?:|\/\/)[^'"]{0,4096}\1/gi, "''");
  return s;
};

Sanitize.url = function (v, kinds) {
  const s = String(v || "").trim();
  try {
    const u = new URL(s);
    if (kinds.includes(u.protocol)) return u.href;
  } catch (e) { /* not a URL */ }
  return "";
};

/* Returns { doc: string for srcdoc, blocked: number of remote images held back }. */
Sanitize.html = function (html, options) {
  const loadImages = !!(options && options.loadImages);
  const src = new DOMParser().parseFromString(String(html || "").slice(0, 3 * 1024 * 1024), "text/html");
  const out = document.implementation.createHTMLDocument("");
  let blocked = 0;
  let count = 0;
  const styles = [];
  const counter = { blocked: 0 };
  let cssBudget = 300000;

  for (const st of src.querySelectorAll("style")) {
    if (cssBudget <= 0) break;
    const raw = st.textContent.slice(0, Math.min(100000, cssBudget));
    cssBudget -= raw.length;
    styles.push(Sanitize.css(raw, loadImages, counter));
  }

  function copy(node, parent, depth) {
    if (count++ > MAX_NODES || depth > 60) return;
    if (node.nodeType === 3) { parent.appendChild(out.createTextNode(node.nodeValue)); return; }
    if (node.nodeType !== 1) return;
    const tag = node.localName;
    if (DROP_TAGS.has(tag)) return;
    if (!ALLOWED_TAGS.has(tag)) {
      /* Unknown wrapper (body, html, custom tags): keep the content only. */
      for (const c of node.childNodes) copy(c, parent, depth + 1);
      return;
    }
    const el = out.createElement(tag);
    for (const a of node.attributes) {
      const name = a.name.toLowerCase();
      if (ALLOWED_ATTRS.has(name)) {
        if (name === "type" && tag !== "ol" && tag !== "ul" && tag !== "li") continue;
        el.setAttribute(name, a.value.slice(0, 500));
      } else if (name === "style") {
        if (cssBudget <= 0) continue;
        const raw = a.value.slice(0, 5000);
        cssBudget -= raw.length;
        el.setAttribute("style", Sanitize.css(raw, loadImages, counter));
      } else if (name === "background") {
        const u = Sanitize.url(a.value, ["https:", "http:"]);
        if (u && loadImages) el.setAttribute("background", u.replace(/^http:/, "https:"));
        else if (u) blocked++;
      }
    }
    if (tag === "a") {
      const href = Sanitize.url(node.getAttribute("href"), ["https:", "http:", "mailto:"]);
      if (href) {
        el.setAttribute("href", href);
        el.setAttribute("target", "_blank");
        el.setAttribute("rel", "noopener noreferrer");
        if (!el.getAttribute("title")) el.setAttribute("title", href.slice(0, 300));
      }
    } else if (tag === "img") {
      const raw = String(node.getAttribute("src") || "").trim();
      if (/^data:image\/(png|gif|jpe?g|webp);base64,[A-Za-z0-9+/=\s]+$/i.test(raw) && raw.length < 2 * 1024 * 1024) {
        el.setAttribute("src", raw);
      } else {
        const u = Sanitize.url(raw, ["https:", "http:"]);
        if (u && loadImages) {
          el.setAttribute("src", u.replace(/^http:/, "https:"));
          el.setAttribute("referrerpolicy", "no-referrer");
        } else {
          if (u) blocked++;
          el.setAttribute("data-blocked", "1");
        }
      }
      el.setAttribute("loading", "lazy");
    } else if (tag === "details") {
      el.removeAttribute("open");
    }
    parent.appendChild(el);
    for (const c of node.childNodes) copy(c, el, depth + 1);
  }

  for (const c of (src.body ? src.body.childNodes : [])) copy(c, out.body, 0);
  blocked += counter.blocked;

  const policy = "default-src 'none'; style-src 'unsafe-inline'; img-src data:" + (loadImages ? " https:" : "") +
    "; font-src 'none'; media-src 'none'; form-action 'none'; base-uri 'none'";
  const head = out.head;
  const meta = out.createElement("meta");
  meta.setAttribute("http-equiv", "Content-Security-Policy");
  meta.setAttribute("content", policy);
  head.prepend(meta);
  const charset = out.createElement("meta");
  charset.setAttribute("charset", "utf-8");
  head.prepend(charset);
  const ref = out.createElement("meta");
  ref.setAttribute("name", "referrer");
  ref.setAttribute("content", "no-referrer");
  head.append(ref);
  const dns = out.createElement("meta");
  dns.setAttribute("http-equiv", "x-dns-prefetch-control");
  dns.setAttribute("content", "off");
  head.append(dns);
  const base = out.createElement("style");
  base.textContent = Sanitize.BASE_CSS;
  head.append(base);
  for (const s of styles) {
    const st = out.createElement("style");
    st.textContent = s;
    head.append(st);
  }
  return { doc: "<!DOCTYPE html>" + out.documentElement.outerHTML, blocked };
};

Sanitize.BASE_CSS =
  ":root{color-scheme:light}" +
  "html,body{margin:0;padding:0;background:#fff;color:#1d1d1f}" +
  "body{padding:16px 20px 28px;font:14px/1.5 -apple-system,system-ui,'Segoe UI',sans-serif;overflow-wrap:anywhere}" +
  "img{max-width:100%;height:auto}" +
  "img[data-blocked]{display:inline-block;min-width:1px;min-height:1px;background:#f2f2f7}" +
  "table{max-width:100%}" +
  "pre{white-space:pre-wrap}" +
  "blockquote{margin:0 0 0 .6em;padding-left:.8em;border-left:2px solid #d1d1d6;color:#555}" +
  "a{color:#0a66d6}";

/* Plain text email: escape everything, keep line breaks, make web links clickable. */
Sanitize.text = function (text) {
  const out = document.implementation.createHTMLDocument("");
  const pre = out.createElement("div");
  pre.setAttribute("style", "white-space:pre-wrap");
  const s = String(text || "").slice(0, 1024 * 1024);
  const re = /\bhttps?:\/\/[^\s<>"')\]]+/gi;
  let last = 0;
  let m;
  while ((m = re.exec(s))) {
    pre.appendChild(out.createTextNode(s.slice(last, m.index)));
    const href = Sanitize.url(m[0], ["https:", "http:"]);
    if (href) {
      const a = out.createElement("a");
      a.setAttribute("href", href);
      a.setAttribute("target", "_blank");
      a.setAttribute("rel", "noopener noreferrer");
      a.textContent = m[0];
      pre.appendChild(a);
    } else {
      pre.appendChild(out.createTextNode(m[0]));
    }
    last = m.index + m[0].length;
  }
  pre.appendChild(out.createTextNode(s.slice(last)));
  out.body.appendChild(pre);
  return Sanitize.html(out.body.outerHTML, { loadImages: false });
};
