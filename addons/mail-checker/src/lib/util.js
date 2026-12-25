"use strict";
/* Shared helpers. Loaded by the background page, the popup and the options page. */

const MC = {};

MC.VERSION = "2.2.15";

MC.DEFAULT_OPTIONS = Object.freeze({
  /* checking */
  intervalMin: 5,
  /* toolbar */
  clickAction: "popup",          /* popup | gmail */
  badgeColor: "#d70022",
  badgeHideCount: false,
  badgeCountMode: "unread",      /* unread | new (arrived since the popup was last opened) */
  /* popup */
  theme: "system",               /* system | light | dark */
  clock: "auto",                 /* auto | 12 | 24 */
  perAccount: 10,                /* emails listed per account, 1..20 */
  markReadOnOpen: false,
  autoAdvance: "next",           /* next | list */
  alwaysLoadImages: false,
  senderFirstName: false,
  density: "comfortable",        /* comfortable | compact */
  popupView: "single",           /* single = one mailbox at a time | all = every account in one list */
  showSnippet: true,
  accountColors: {},             /* address -> one of MC.ACCOUNT_COLORS */
  /* notifications */
  notify: true,
  notifyContent: "full",         /* full | sender | private */
  notifyMax: 3,
  notifyOnStartup: false,
  notifyNotWhenGmailActive: false,
  sound: "chime",                /* none | chime | bell | soft | pop | custom */
  soundVolume: 0.6,
  voice: false,
  voiceName: "",
  voiceRate: 1,
  voicePitch: 1,
  voiceVolume: 1,
  voiceWhat: "sender_subject",   /* sender_subject | sender_subject_snippet */
  repeatMin: 0,                  /* 0 = off */
  /* do not disturb */
  dndMode: "all",                /* all = no notifications, sounds or voice; sound = notifications without sound or voice */
  dndScheduleOn: false,
  dndDays: [1, 2, 3, 4, 5, 6, 0],
  dndFrom: "22:00",
  dndTo: "07:00",
  /* Gmail */
  gmailEnabled: true,
  gmailMaxAccounts: 5,
  gmailIgnored: [],              /* addresses not to check */
  gmailLabels: {},               /* address -> ["inbox", "important", ...] */
  signatures: {},                /* address -> plain text signature (Google sign-in accounts) */
  apiClientId: "",
  /* ABV */
  abvExcludeSpam: true,
  abvExcludeTrash: true
});

MC.SOUNDS = Object.freeze(["none", "chime", "bell", "soft", "pop", "custom"]);
MC.LABEL_PRESETS = Object.freeze({
  inbox: "Inbox",
  primary: "Primary tab only",
  important: "Important",
  starred: "Starred"
});

/* Muted colours to tell accounts apart: a thin bar on each row and a dot in menus. */
MC.ACCOUNT_COLORS = Object.freeze(["#2f6fde", "#2e8540", "#d9730d", "#8a4bd6", "#0f8b8d", "#c4407a", "#8b6b4a", "#6b7280"]);
MC.COLOR_NAMES = Object.freeze({ "#2f6fde": "Blue", "#2e8540": "Green", "#d9730d": "Orange", "#8a4bd6": "Purple", "#0f8b8d": "Teal", "#c4407a": "Pink", "#8b6b4a": "Brown", "#6b7280": "Grey" });
/* Muted colours for sender initials, picked from the sender's address. */
MC.SENDER_COLORS = Object.freeze(["#5b7fc7", "#4f9a6b", "#c7794f", "#8f6bc7", "#4a9aa0", "#c25f86", "#8a7a5c", "#6f7f99", "#b0624d", "#5a8f3f"]);
MC.senderColor = function (key) {
  let h = 0;
  for (const ch of String(key || "")) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return MC.SENDER_COLORS[h % MC.SENDER_COLORS.length];
};
MC.initial = function (name) {
  const s = MC.cleanText(name || "", 80).replace(/[^\p{L}\p{N} ]/gu, "").trim();
  return (s[0] || "?").toUpperCase();
};

MC.accountColor = function (opts, email, index) {
  const c = opts && opts.accountColors && opts.accountColors[email];
  return c || MC.ACCOUNT_COLORS[Math.abs(index || 0) % MC.ACCOUNT_COLORS.length];
};

/* Snooze times offered in the popup. Returns a timestamp. */
MC.snoozeTime = function (choice, now) {
  const d = new Date(now || Date.now());
  const at8 = (x) => { x.setHours(8, 0, 0, 0); return x.getTime(); };
  switch (choice) {
    case "later": return d.getTime() + 3 * 3600000;
    case "tomorrow": d.setDate(d.getDate() + 1); return at8(d);
    case "weekend": { const add = (6 - d.getDay() + 7) % 7 || 7; d.setDate(d.getDate() + add); return at8(d); }
    case "nextweek": { const add = (8 - d.getDay()) % 7 || 7; d.setDate(d.getDate() + add); return at8(d); }
    default: return 0;
  }
};

/* "Show more" in the popup: emails added per press, and the most listed per account. */
MC.MORE_STEP = 25;
MC.MORE_MAX = 1000;

/* How many emails to list for an account now. */
MC.listWant = function (opts, accountId) {
  const n = Number(opts.listWant && opts.listWant[accountId]) || 0;
  return Math.min(MC.MORE_MAX, Math.max(opts.perAccount, n));
};

/* What the popup may leave out of a fresh list: snoozed emails (by id) and emails
   just read, archived or deleted here that Gmail's list still shows. The second
   kind is compared by key, so a new reply in the same conversation still shows. */
MC.isHidden = (opts, accountId, id) => !!(opts.hidden && opts.hidden.has(accountId + "|" + id));
MC.isGone = function (opts, accountId, m) {
  const g = opts.gone && opts.gone.get(accountId + "|" + m.id);
  return !!g && (!g.key || g.key === m.key);
};

MC.FETCH_TIMEOUT_MS = 20000;
MC.MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

/* Remove control characters and bidi overrides (used for spoofing), collapse
   whitespace and cap the length. Text is only ever set with textContent. */
MC.cleanText = function (value, maxLen) {
  if (typeof value !== "string") return "";
  const limit = maxLen || 200;
  let s = value
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, " ")
    .replace(/[​-‏‪-‮⁦-⁩﻿]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (s.length > limit) s = s.slice(0, limit - 1) + "…";
  return s;
};

/* Same, but keeps line breaks (used for plain-text signatures and drafts). */
MC.cleanMultiline = function (value, maxLen) {
  if (typeof value !== "string") return "";
  let s = value
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g, "")
    .replace(/[‪-‮⁦-⁩]/g, "");
  if (s.length > maxLen) s = s.slice(0, maxLen);
  return s;
};

MC.cleanEmail = function (value) {
  const s = MC.cleanText(value, 254).toLowerCase();
  return /^[^\s@<>"(),;:\\[\]]+@[^\s@<>"(),;:\\[\]]+\.[^\s@<>"(),;:\\[\]]+$/.test(s) ? s : "";
};

/* A Gmail label as the user types it. Letters, digits, spaces and a few
   separators only; anything else is refused. */
MC.cleanLabel = function (value) {
  const s = MC.cleanText(value, 100);
  if (MC.LABEL_PRESETS[s.toLowerCase()]) return s.toLowerCase();
  return /^[\p{L}\p{N} _./&+-]{1,100}$/u.test(s) && /[\p{L}\p{N}]/u.test(s) ? s : "";
};

/* Only allow links to the two mail sites. Anything else is dropped. */
MC.safeMailUrl = function (value) {
  try {
    const u = new URL(value);
    if (u.protocol !== "https:") return "";
    if (u.username || u.password || u.port) return "";
    if (u.hostname === "mail.google.com") return u.href;
    if (u.hostname === "abv.bg" || u.hostname.endsWith(".abv.bg")) return u.href;
  } catch (e) { /* invalid URL */ }
  return "";
};

/* Decode numeric HTML entities (&#1050;) as ABV sends folder names that way.
   No HTML parsing is involved. */
MC.decodeNumericEntities = function (s) {
  if (typeof s !== "string") return "";
  return s.replace(/&#(\d{1,7});/g, (m, d) => {
    const n = Number(d);
    return n > 0 && n <= 0x10FFFF ? String.fromCodePoint(n) : "";
  }).replace(/&#x([0-9a-f]{1,6});/gi, (m, h) => {
    const n = parseInt(h, 16);
    return n > 0 && n <= 0x10FFFF ? String.fromCodePoint(n) : "";
  });
};

/* Snippets from Google arrive with a few HTML entities. Decode them as plain
   text, without any HTML parsing. */
MC.decodeHtmlText = function (s) {
  const named = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
  return MC.decodeNumericEntities(String(s || "")).replace(/&([a-z]{2,6});/g, (m, n) => (n in named ? named[n] : m));
};

/* fetch with a timeout and a response size cap. The final URL must stay on
   the same host: a redirect to any other site is treated as a failure. */
MC.fetchText = async function (url, init) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), MC.FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, Object.assign({ cache: "no-store", signal: ctrl.signal }, init || {}));
    const finalHost = new URL(res.url || url).hostname;
    if (finalHost !== new URL(url).hostname) {
      return { status: 0, redirected: true, text: "" };
    }
    const len = Number(res.headers.get("content-length")) || 0;
    if (len > MC.MAX_RESPONSE_BYTES) throw new Error("Response too large");
    const buf = await res.arrayBuffer();
    if (buf.byteLength > MC.MAX_RESPONSE_BYTES) throw new Error("Response too large");
    return { status: res.status, redirected: false, text: new TextDecoder("utf-8").decode(buf) };
  } finally {
    clearTimeout(timer);
  }
};

const clampNum = (v, lo, hi, def) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : def;
};
const oneOf = (v, list, def) => (list.includes(v) ? v : def);
const hhmm = (v, def) => (typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : def);

/* Every stored option is checked and clamped here, so a damaged or imported
   settings file can never put unexpected values into the code. */
MC.normalizeOptions = function (raw) {
  const d = MC.DEFAULT_OPTIONS;
  const o = Object.assign({}, d, raw && typeof raw === "object" ? raw : {});
  const out = {
    intervalMin: clampNum(o.intervalMin, 1, 120, d.intervalMin),
    clickAction: oneOf(o.clickAction, ["popup", "gmail"], d.clickAction),
    badgeColor: /^#[0-9a-f]{6}$/i.test(o.badgeColor) ? o.badgeColor : d.badgeColor,
    badgeHideCount: o.badgeHideCount === true,
    badgeCountMode: oneOf(o.badgeCountMode, ["unread", "new"], d.badgeCountMode),
    theme: oneOf(o.theme, ["system", "light", "dark"], d.theme),
    clock: oneOf(String(o.clock), ["auto", "12", "24"], d.clock),
    perAccount: Math.round(clampNum(o.perAccount, 1, 20, d.perAccount)),
    markReadOnOpen: o.markReadOnOpen === true,
    autoAdvance: oneOf(o.autoAdvance, ["next", "list"], d.autoAdvance),
    alwaysLoadImages: o.alwaysLoadImages === true,
    senderFirstName: o.senderFirstName === true,
    density: oneOf(o.density, ["comfortable", "compact"], d.density),
    popupView: oneOf(o.popupView, ["single", "all"], d.popupView),
    showSnippet: o.showSnippet !== false,
    accountColors: {},
    notify: o.notify !== false,
    notifyContent: oneOf(o.notifyContent, ["full", "sender", "private"], d.notifyContent),
    notifyMax: Math.round(clampNum(o.notifyMax, 1, 10, d.notifyMax)),
    notifyOnStartup: o.notifyOnStartup === true,
    notifyNotWhenGmailActive: o.notifyNotWhenGmailActive === true,
    sound: oneOf(o.sound, MC.SOUNDS, d.sound),
    soundVolume: clampNum(o.soundVolume, 0, 1, d.soundVolume),
    voice: o.voice === true,
    voiceName: MC.cleanText(String(o.voiceName || ""), 120),
    voiceRate: clampNum(o.voiceRate, 0.5, 2, 1),
    voicePitch: clampNum(o.voicePitch, 0.5, 2, 1),
    voiceVolume: clampNum(o.voiceVolume, 0, 1, 1),
    voiceWhat: oneOf(o.voiceWhat, ["sender_subject", "sender_subject_snippet"], d.voiceWhat),
    repeatMin: oneOf(Number(o.repeatMin), [0, 1, 2, 5, 10, 15, 30, 60], 0),
    dndMode: oneOf(o.dndMode, ["all", "sound"], d.dndMode),
    dndScheduleOn: o.dndScheduleOn === true,
    dndDays: Array.isArray(o.dndDays) ? [...new Set(o.dndDays.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6))] : d.dndDays.slice(),
    dndFrom: hhmm(o.dndFrom, d.dndFrom),
    dndTo: hhmm(o.dndTo, d.dndTo),
    gmailEnabled: o.gmailEnabled !== false,
    gmailMaxAccounts: Math.round(clampNum(o.gmailMaxAccounts, 1, 10, d.gmailMaxAccounts)),
    gmailIgnored: Array.isArray(o.gmailIgnored) ? o.gmailIgnored.map(MC.cleanEmail).filter(Boolean).slice(0, 50) : [],
    gmailLabels: {},
    signatures: {},
    apiClientId: MC.cleanClientId(o.apiClientId),
    abvExcludeSpam: o.abvExcludeSpam !== false,
    abvExcludeTrash: o.abvExcludeTrash !== false
  };
  if (o.gmailLabels && typeof o.gmailLabels === "object") {
    for (const [k, v] of Object.entries(o.gmailLabels).slice(0, 50)) {
      const email = MC.cleanEmail(k);
      if (!email || !Array.isArray(v)) continue;
      const labels = [...new Set(v.map(MC.cleanLabel).filter(Boolean))].slice(0, 10);
      if (labels.length) out.gmailLabels[email] = labels;
    }
  }
  if (o.accountColors && typeof o.accountColors === "object") {
    for (const [k, v] of Object.entries(o.accountColors).slice(0, 50)) {
      const email = MC.cleanEmail(k);
      if (email && MC.ACCOUNT_COLORS.includes(v)) out.accountColors[email] = v;
    }
  }
  if (o.signatures && typeof o.signatures === "object") {
    for (const [k, v] of Object.entries(o.signatures).slice(0, 50)) {
      const email = MC.cleanEmail(k);
      if (email && typeof v === "string" && v.trim()) out.signatures[email] = MC.cleanMultiline(v, 2000);
    }
  }
  return out;
};

MC.cleanClientId = function (v) {
  const s = typeof v === "string" ? v.trim() : "";
  return /^[0-9]{6,30}-[a-z0-9]{10,64}\.apps\.googleusercontent\.com$/.test(s) ? s : "";
};

/* Firefox Sync carries ONLY the Google Client ID (key "syncClientId"), so another
   device needs just "Sign in with Google". Tokens, accounts and addresses never go there. */
MC.SYNC_KEY = "syncClientId";

MC.readSyncedClientId = async function () {
  try {
    const r = await browser.storage.sync.get(MC.SYNC_KEY);
    return MC.cleanClientId(r[MC.SYNC_KEY]);
  } catch (e) { return ""; }
};

MC.writeSyncedClientId = async function (id) {
  try {
    const v = MC.cleanClientId(id);
    if (v) await browser.storage.sync.set({ [MC.SYNC_KEY]: v });
    else await browser.storage.sync.remove(MC.SYNC_KEY);
  } catch (e) { /* Sync off or unavailable: the local copy still works. */ }
};

/* Copies a synced Client ID into local options when local has none. Returns true if copied. */
MC.adoptSyncedClientId = async function (synced) {
  const id = MC.cleanClientId(synced === undefined ? await MC.readSyncedClientId() : synced);
  if (!id) return false;
  const { options } = await browser.storage.local.get("options");
  const cur = MC.normalizeOptions(options);
  if (cur.apiClientId) return false;
  cur.apiClientId = id;
  await browser.storage.local.set({ options: cur, clientIdFromSync: true });
  return true;
};

/* Sends a Client ID saved before 2.2.9 up to Sync when Sync has none. Returns true if sent. */
MC.shareClientIdToSync = async function () {
  const { options } = await browser.storage.local.get("options");
  const id = MC.normalizeOptions(options).apiClientId;
  if (!id || (await MC.readSyncedClientId())) return false;
  await MC.writeSyncedClientId(id);
  return true;
};

MC.getOptions = async function () {
  const { options } = await browser.storage.local.get("options");
  const o = MC.normalizeOptions(options);
  if (!o.apiClientId && (await MC.adoptSyncedClientId())) return MC.getOptions();
  return o;
};

MC.setOptions = async function (patch) {
  const idChanged = patch && "apiClientId" in patch;
  /* Sync first, so clearing cannot be undone by re-adopting the old synced value. */
  if (idChanged) await MC.writeSyncedClientId(patch.apiClientId);
  const { options } = await browser.storage.local.get("options");
  await browser.storage.local.set({ options: MC.normalizeOptions(Object.assign(MC.normalizeOptions(options), patch)) });
  if (idChanged) await browser.storage.local.remove("clientIdFromSync");
};

MC.labelsFor = function (opts, email) {
  const l = opts.gmailLabels[email];
  return l && l.length ? l : ["inbox"];
};

MC.formatTime = function (iso, clock) {
  const t = typeof iso === "number" ? iso : Date.parse(iso);
  if (!t) return "";
  const d = new Date(t);
  const now = new Date();
  const hour12 = clock === "12" ? true : clock === "24" ? false : undefined;
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12 });
  }
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return "Yesterday";
  if (now - d < 6 * 86400000) return d.toLocaleDateString(undefined, { weekday: "long" });
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: d.getFullYear() === now.getFullYear() ? undefined : "numeric" });
};

MC.formatFullDate = function (iso, clock) {
  const t = typeof iso === "number" ? iso : Date.parse(iso);
  if (!t) return "";
  const hour12 = clock === "12" ? true : clock === "24" ? false : undefined;
  return new Date(t).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short", hour12 });
};

MC.firstName = function (name) {
  const s = MC.cleanText(name, 80);
  if (s.includes("@")) return s;
  return s.split(" ")[0] || s;
};

/* Is "Do not disturb" on right now? until: 0 = off, -1 = until turned off, else a timestamp. */
MC.dndActive = function (opts, until, now) {
  const t = now || new Date();
  if (until === -1 || (typeof until === "number" && until > t.getTime())) return true;
  if (!opts.dndScheduleOn) return false;
  const mins = (s) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3));
  const from = mins(opts.dndFrom);
  const to = mins(opts.dndTo);
  const cur = t.getHours() * 60 + t.getMinutes();
  if (from === to) return false;
  if (from < to) return opts.dndDays.includes(t.getDay()) && cur >= from && cur < to;
  /* Over midnight: the evening part belongs to today, the morning part to the day before. */
  if (cur >= from) return opts.dndDays.includes(t.getDay());
  if (cur < to) return opts.dndDays.includes((t.getDay() + 6) % 7);
  return false;
};


/* ---------- unsubscribe ---------- */

/* A web page we may open in a tab for the user: https only, no user name or
   password, no port, no local or numeric host, at most 2,000 characters. */
MC.safeWebUrl = function (value) {
  if (typeof value !== "string" || value.length > 2000) return "";
  try {
    const u = new URL(value.trim());
    if (u.protocol !== "https:") return "";
    if (u.username || u.password || u.port) return "";
    const h = u.hostname.toLowerCase();
    if (!h.includes(".") || h.endsWith(".") || h === "localhost" || /\.(localhost|local|internal|lan|home\.arpa)$/.test(h)) return "";
    if (/^[\d.]+$/.test(h) || h.startsWith("[")) return "";
    return u.href;
  } catch (e) { return ""; }
};

/* "mailto:list@x.com?subject=unsubscribe" -> { to, subject, body }, or null.
   Exactly one valid address; other fields (cc, bcc...) are ignored. */
MC.parseMailto = function (value) {
  if (typeof value !== "string" || value.length > 2000) return null;
  let u;
  try { u = new URL(value.trim()); } catch (e) { return null; }
  if (u.protocol !== "mailto:") return null;
  let to;
  try { to = decodeURIComponent(u.pathname); } catch (e) { return null; }
  if (/[,;]/.test(to)) return null;
  to = MC.cleanEmail(to);
  if (!to) return null;
  return {
    to,
    subject: MC.cleanText(u.searchParams.get("subject") || "", 200),
    body: MC.cleanText(u.searchParams.get("body") || "", 500)
  };
};

/* List-Unsubscribe (RFC 2369) and List-Unsubscribe-Post (RFC 8058) headers ->
   { https, mailto: { to, subject, body }, oneClick, source: "header" } or null.
   Only https: and mailto: targets are kept; anything else is dropped. */
MC.parseListUnsubscribe = function (header, postHeader) {
  if (typeof header !== "string" || !header) return null;
  const out = { https: "", mailto: null, oneClick: false, source: "header" };
  const targets = (header.slice(0, 8000).match(/<[^<>]{1,2000}>/g) || []).slice(0, 10);
  for (const t of targets) {
    const v = t.slice(1, -1).replace(/\s+/g, "");
    if (/^https:/i.test(v)) { if (!out.https) out.https = MC.safeWebUrl(v); }
    else if (/^mailto:/i.test(v)) { if (!out.mailto) out.mailto = MC.parseMailto(v); }
  }
  if (!out.https && !out.mailto) return null;
  out.oneClick = !!out.https && /List-Unsubscribe\s*=\s*One-Click/i.test(String(postHeader || ""));
  return out;
};

/* Gmail's printable page sends links through google.com/url?q=<real link>. */
MC.unwrapGoogleRedirect = function (href) {
  try {
    const u = new URL(href);
    if (u.protocol === "https:" && /^(www\.)?google\.[a-z.]{2,8}$/.test(u.hostname) && u.pathname === "/url") {
      return u.searchParams.get("q") || u.searchParams.get("url") || href;
    }
  } catch (e) { /* not a URL */ }
  return href;
};

/* Which way to unsubscribe, best first:
   "post"    the sender's own one-click address (RFC 8058): done without a page,
   "mail"    an unsubscribe email from your account (Google sign-in accounts),
   "web"     the sender's page in a new tab, to finish there,
   "compose" a filled-in email in Gmail, to send there. */
MC.unsubWay = function (mode, unsub) {
  if (!unsub) return "";
  if (unsub.oneClick && unsub.https && unsub.source === "header") return "post";
  if (unsub.mailto && mode === "api") return "mail";
  if (unsub.https) return "web";
  return unsub.mailto ? "compose" : "";
};

/* Words people see on an unsubscribe link, in English and Bulgarian. */
MC.UNSUB_TEXT = /unsubscribe|opt[\s-]?out|отпиш|отписв|откажете абонамента|прекратете абонамента/i;
MC.UNSUB_HREF = /unsubscribe|unsub\b|opt[-_]?out/i;

/* Fallback when an email has no List-Unsubscribe header: the last https link
   whose own text says "unsubscribe" (or, failing that, whose address does).
   doc is an inert parsed Document (DOMParser): nothing in it runs. */
MC.findUnsubscribeLink = function (doc) {
  if (!doc || typeof doc.querySelectorAll !== "function") return null;
  let byText = "";
  let byHref = "";
  const links = Array.from(doc.querySelectorAll("a[href]")).slice(0, 3000);
  for (const a of links) {
    const url = MC.safeWebUrl(MC.unwrapGoogleRedirect(a.getAttribute("href") || ""));
    if (!url) continue;
    const text = MC.cleanText(a.textContent || a.getAttribute("title") || "", 200);
    if (text.length <= 80 && MC.UNSUB_TEXT.test(text)) byText = url;
    else if (MC.UNSUB_HREF.test(new URL(url).pathname + new URL(url).search)) byHref = url;
  }
  const https = byText || byHref;
  return https ? { https, mailto: null, oneClick: false, source: "body" } : null;
};
