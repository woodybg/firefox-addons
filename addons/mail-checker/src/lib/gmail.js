"use strict";
/* Gmail, "no setup" mode: works with the Google accounts already signed in
   to this Firefox profile. Nothing is stored.

   - Unread mail: Google's Atom feed, one per watched label.
   - Reading and actions (mark read, archive, delete, spam, star) use the same
     web requests the Gmail page itself makes. Google does not document these,
     so every action is checked afterwards and a failure is shown, never hidden.
   The two keys these requests need (ik and at) are read from the Gmail page
   and kept in memory-only storage for 30 minutes. */

/* global MC */
const Gmail = {};

Gmail.base = (i) => `https://mail.google.com/mail/u/${i}/`;
Gmail.inboxUrl = (i) => `https://mail.google.com/mail/u/${i}/#inbox`;
Gmail.threadUrl = (i, id) => `https://mail.google.com/mail/u/${i}/#all/${id}`;
Gmail.composeUrl = function (i, fields) {
  const u = new URL(Gmail.base(i));
  u.searchParams.set("view", "cm");
  u.searchParams.set("fs", "1");
  for (const k of ["to", "su", "body"]) if (fields && fields[k]) u.searchParams.set(k, fields[k]);
  return u.href;
};

Gmail.HEX_ID = /^[0-9a-f]{8,24}$/;

Gmail.labelPath = function (label) {
  switch (label) {
    case "inbox": return "";
    case "primary": return "^smartlabel_personal";
    case "important": return "important";
    case "starred": return "^t";
    default: return label.toLowerCase().replace(/[\s/]+/g, "-");
  }
};

Gmail.feedUrl = function (i, label) {
  const p = Gmail.labelPath(label || "inbox");
  return `https://mail.google.com/mail/u/${i}/feed/atom` + (p ? "/" + encodeURIComponent(p) : "");
};

/* The feed link carries message_id. We keep it only if it is plain hex. */
Gmail.idFromLink = function (feedHref) {
  try {
    const u = new URL(feedHref);
    if (u.hostname !== "mail.google.com") return "";
    const id = (u.searchParams.get("message_id") || "").toLowerCase();
    return Gmail.HEX_ID.test(id) ? id : "";
  } catch (e) {
    return "";
  }
};

Gmail.parseFeed = function (xmlText, index, label) {
  const doc = new DOMParser().parseFromString(xmlText, "application/xml");
  if (doc.getElementsByTagName("parsererror").length) return null;
  const root = doc.documentElement;
  if (!root || root.localName !== "feed") return null;

  const child = (el, name) => {
    for (const c of el.children) if (c.localName === name) return c;
    return null;
  };
  const text = (el, name) => {
    const c = el && child(el, name);
    return c ? c.textContent : "";
  };

  const title = text(root, "title");
  const match = /([^\s<>"]+@[^\s<>"]+)/.exec(title);
  const email = MC.cleanEmail(match ? match[1] : "");
  if (!email) return null;

  const full = parseInt(text(root, "fullcount"), 10);
  const messages = [];
  for (const entry of root.children) {
    if (entry.localName !== "entry") continue;
    const author = child(entry, "author");
    const linkEl = child(entry, "link");
    const id = Gmail.idFromLink(linkEl ? linkEl.getAttribute("href") : "");
    if (!id) continue;
    const fromEmail = MC.cleanEmail(text(author, "email"));
    messages.push({
      id,
      key: "w:" + id,
      from: MC.cleanText(text(author, "name"), 80) || fromEmail || "(unknown sender)",
      fromEmail,
      subject: MC.cleanText(text(entry, "title"), 200) || "(no subject)",
      snippet: MC.cleanText(text(entry, "summary"), 300),
      time: MC.cleanText(text(entry, "issued") || text(entry, "modified"), 40),
      url: Gmail.threadUrl(index, id),
      label: label || "inbox",
      starred: label === "starred"
    });
    if (messages.length >= 20) break;
  }
  return { email, full: Number.isFinite(full) && full >= 0 ? full : messages.length, messages };
};

Gmail.fetchFeed = async function (index, label) {
  const res = await MC.fetchText(Gmail.feedUrl(index, label), { credentials: "include", redirect: "follow" });
  if (res.status !== 200) return null;
  return Gmail.parseFeed(res.text, index, label);
};

/* One account slot (u/N), all of its watched labels merged. */
Gmail.checkSlot = async function (index, opts, knownEmail, labelsOverride) {
  const first = await Gmail.fetchFeed(index, "inbox");
  if (!first) return null;
  const email = first.email;
  if (knownEmail && knownEmail.has(email)) return { email, duplicate: true };
  const labels = labelsOverride && labelsOverride.length ? labelsOverride : MC.labelsFor(opts, email);
  const byId = new Map();
  let unread = 0;
  for (const label of labels) {
    let feed = label === "inbox" ? first : null;
    if (!feed) {
      try { feed = await Gmail.fetchFeed(index, label); } catch (e) { feed = null; }
    }
    if (!feed || feed.email !== email) continue;
    let dup = 0;
    for (const m of feed.messages) {
      if (byId.has(m.id)) { dup++; continue; }
      byId.set(m.id, m);
    }
    unread += Math.max(0, feed.full - dup);
  }
  const id = "gmail:" + email;
  const want = MC.listWant(opts, id);
  const all = [...byId.values()].filter((m) => !MC.isHidden(opts, id, m.id) && !MC.isGone(opts, id, m))
    .sort((a, b) => (Date.parse(b.time) || 0) - (Date.parse(a.time) || 0));
  unread = Math.max(all.length, unread - (byId.size - all.length));
  const messages = all.slice(0, want);
  return {
    service: "gmail",
    mode: "web",
    id,
    email,
    index,
    labels,
    unread,
    /* The feed stops at 20 emails per label and has no next page: past those, only Gmail can show the rest. */
    more: all.length > messages.length,
    messages,
    inboxUrl: Gmail.inboxUrl(index),
    error: ""
  };
};

/* address -> u/N slot seen in the last check (used to find profile photos) */
Gmail.lastSlots = {};

/* Walk u/0, u/1, ... until a slot fails or repeats an address. */
Gmail.checkAll = async function (opts, skipEmails) {
  const results = [];
  const seen = new Set();
  for (let i = 0; i < opts.gmailMaxAccounts; i++) {
    let acc;
    try { acc = await Gmail.checkSlot(i, opts, seen); } catch (e) { acc = null; }
    if (!acc || acc.duplicate) {
      if (i === 0 && !acc) results.push(Gmail.signedOut());
      break;
    }
    seen.add(acc.email);
    Gmail.lastSlots[acc.email] = i;
    if (opts.gmailIgnored.includes(acc.email) || (skipEmails && skipEmails.has(acc.email))) continue;
    results.push(acc);
  }
  return results;
};

Gmail.signedOut = () => ({
  service: "gmail",
  mode: "web",
  id: "gmail:signed-out",
  email: "Gmail",
  unread: 0,
  messages: [],
  inboxUrl: "https://mail.google.com/mail/",
  error: "Not signed in to Gmail in this Firefox profile."
});

/* ---------- keys for reading and actions ---------- */

Gmail.parseKeys = function (html) {
  if (typeof html !== "string") return null;
  let ik = "";
  let at = "";
  const g = /var GLOBALS=\[([\s\S]{0,4000}?)\]/.exec(html);
  if (g) {
    /* ik is the tenth entry of GLOBALS: a short hex string. */
    const parts = g[1].split(",");
    const cand = (parts[9] || "").replace(/"/g, "").trim();
    if (/^[0-9a-f]{6,16}$/.test(cand)) ik = cand;
  }
  if (!ik) {
    const m = /[?&"]ik[=":]+"?([0-9a-f]{6,16})\b/.exec(html);
    if (m) ik = m[1];
  }
  const a = /GM_ACTION_TOKEN\s*=\s*"([A-Za-z0-9_\-:.]{10,200})"/.exec(html) ||
    /[?&]at=([A-Za-z0-9_\-:.]{10,200})/.exec(html);
  if (a) at = a[1];
  /* Reading needs only ik; actions also need at. Gmail may drop either. */
  return ik ? { ik, at } : null;
};

/* The account's own profile photo, as shown in Gmail's top bar. Only a
   Google photo address is accepted; anything else gives "". Best effort:
   the popup falls back to a coloured initial. */
Gmail.PHOTO = /^https:\/\/lh3\.googleusercontent\.com\/(?:ogw|a)\/[A-Za-z0-9_-]{10,400}(?:=[A-Za-z0-9-]{1,40})?$/;
Gmail.parsePhoto = function (html) {
  if (typeof html !== "string") return "";
  const text = html.slice(0, 3000000).replace(/\\\//g, "/").replace(/\\u003d/gi, "=");
  const m = /https:\/\/lh3\.googleusercontent\.com\/(?:ogw|a)\/[A-Za-z0-9_-]{10,400}(?:=[A-Za-z0-9-]{1,40})?/.exec(text);
  if (!m) return "";
  const url = m[0].replace(/=[A-Za-z0-9-]*$/, "") + "=s96-c";
  return Gmail.PHOTO.test(url) ? url : "";
};

Gmail.getKeys = async function (index, force) {
  const store = (await browser.storage.session.get("gmailKeys")).gmailKeys || {};
  const k = store[index];
  if (!force && k && k.exp > Date.now()) return k;
  const res = await MC.fetchText(Gmail.base(index), { credentials: "include", redirect: "follow" });
  /* A trip to accounts.google.com means this Firefox profile is not signed in. */
  if (res.redirected || res.status === 401) throw new Error("signed-out");
  const keys = res.status === 200 ? Gmail.parseKeys(res.text) : null;
  if (!keys) throw new Error("no-key");
  store[index] = Object.assign(keys, { exp: Date.now() + 30 * 60000, photo: Gmail.parsePhoto(res.text) });
  await browser.storage.session.set({ gmailKeys: store });
  return store[index];
};

Gmail.ACTS = Object.freeze({
  read: "rd",
  unread: "ur",
  archive: "rc_^i",
  trash: "tr",
  spam: "sp",
  star: "st",
  unstar: "xst"
});

/* Gmail answers with 200 and a page that sends the browser to /spreauth
   (or a sign-in page) when it wants the session confirmed again. The action
   is then not done, so that answer must not count as success. */
Gmail.isReauth = (text) => typeof text === "string" &&
  /\/spreauth\b|accounts\.google\.com\/(?:v3\/)?(?:signin|ServiceLogin)/i.test(text.slice(0, 200000));

/* Result: { ok: true } or { ok: false, reason } where reason is
   "signed-out", "no-key" (Gmail's page had no action key) or "refused". */
Gmail.action = async function (index, ids, action) {
  const act = Gmail.ACTS[action];
  const list = (ids || []).filter((id) => Gmail.HEX_ID.test(id)).slice(0, 100);
  if (!act || !list.length) return { ok: false, reason: "refused" };
  for (let attempt = 0; attempt < 2; attempt++) {
    let keys;
    try { keys = await Gmail.getKeys(index, attempt > 0); } catch (e) {
      return { ok: false, reason: e && e.message === "signed-out" ? "signed-out" : "no-key" };
    }
    if (!keys.at) {
      if (attempt === 0) continue;
      return { ok: false, reason: "no-key" };
    }
    const u = new URL(Gmail.base(index));
    u.searchParams.set("ik", keys.ik);
    u.searchParams.set("at", keys.at);
    u.searchParams.set("view", "up");
    u.searchParams.set("act", act);
    u.searchParams.set("rt", "j");
    const body = new URLSearchParams();
    list.forEach((id) => body.append("t", id));
    let res;
    try {
      res = await MC.fetchText(u.href, {
        method: "POST",
        credentials: "include",
        redirect: "error",
        headers: { "Content-Type": "application/x-www-form-urlencoded;charset=utf-8" },
        body
      });
    } catch (e) {
      return { ok: false, reason: "refused" };
    }
    if (res.status === 200 && !Gmail.isReauth(res.text)) return { ok: true };
    if (res.status !== 200 && res.status !== 401 && res.status !== 403) return { ok: false, reason: "refused" };
  }
  return { ok: false, reason: "refused" };
};

/* Whole conversation as Gmail's own printable page. The HTML is returned to the
   popup, which cleans it and shows it in a sandboxed frame with no scripts. */
Gmail.readThread = async function (index, id) {
  if (!Gmail.HEX_ID.test(id)) return { ok: false };
  let keys;
  try { keys = await Gmail.getKeys(index); } catch (e) { return { ok: false, reason: e && e.message === "signed-out" ? "signed-out" : "no-key" }; }
  const u = new URL(Gmail.base(index));
  u.searchParams.set("ik", keys.ik);
  u.searchParams.set("view", "pt");
  u.searchParams.set("search", "all");
  u.searchParams.set("th", id);
  const res = await MC.fetchText(u.href, { credentials: "include", redirect: "follow" });
  if (res.redirected || res.status !== 200 || !/<html/i.test(res.text) || Gmail.isReauth(res.text)) return { ok: false, reason: "refused" };
  return { ok: true, kind: "printview", html: res.text };
};
