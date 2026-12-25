"use strict";
/* ABV.bg, through the same service ABV's own phone app uses.

   Security:
   - The password is sent once, over HTTPS, to passport.abv.bg and is never
     stored. Only the refresh token is kept (storage.local); the short-lived
     access token lives in memory-only storage.session.
   - Every request goes to passport.abv.bg or apis.abv.bg only, without
     cookies, without a referrer, and a redirect anywhere is a failure.
   - Everything ABV sends back is treated as untrusted: fields are picked out
     by name, cleaned and capped, and only ever shown as plain text. */

/* global MC */
const Abv = {};

Abv.TOKEN_URL = "https://passport.abv.bg/sc/oauth/token";
Abv.CAPTCHA_URL = "https://passport.abv.bg/app/profiles/nativeclient/captcha";
Abv.API = "https://apis.abv.bg/mobile/sc/";
/* ABV's homepage. The webmail address depends on each account's server
   (see mailUrl below), so it is never hardcoded. */
Abv.INBOX_URL = "https://home.abv.bg/";

/* ABV's webmail runs on numbered servers (nm80.abv.bg and so on); each
   account lives on one of them. The bare nm.abv.bg does not open a mailbox
   (it only loads forever), so it is never used. */
Abv.isMailHost = (h) => typeof h === "string" && /^nm\d{1,3}\.abv\.bg$/.test(h);

/* "nm80", "nm80.abv.bg" or "https://nm80.abv.bg/Mail.html" to "nm80.abv.bg". */
Abv.cleanMailHost = function (v) {
  let s = typeof v === "string" ? v.trim().toLowerCase() : "";
  s = s.replace(/^https?:\/\//, "").replace(/[/?#].*$/, "");
  if (/^nm\d{1,3}$/.test(s)) s += ".abv.bg";
  return Abv.isMailHost(s) ? s : "";
};

/* Addresses inside ABV's webmail, as its own pages build them (read from the
   webmail's code, Dec 2026): a folder is "#inbox:fid/<folder>", one email is
   "#message:fid/<folder>:mid/<email id>", and an attachment downloads from
   "/email/dl?mid=..&fid=..&aid=..&an=<file name>" with the browser's own ABV
   session. No token is ever put in these. */
Abv.mailUrl = function (host, fid, mid) {
  if (!Abv.isMailHost(host)) return "";
  const base = "https://" + host + "/Mail.html";
  const f = Abv.cleanId(fid);
  const m = Abv.cleanId(mid);
  if (f && m && /^\d+$/.test(f) && /^\d+$/.test(m)) return base + "#message:fid/" + f + ":mid/" + m;
  if (f && /^\d+$/.test(f)) return base + "#inbox:fid/" + f;
  return base;
};

Abv.attachmentUrl = function (host, fid, mid, aid, name) {
  const f = Abv.cleanId(fid), m = Abv.cleanId(mid), a = Abv.cleanId(aid);
  if (!f || !m || !a || !Abv.isMailHost(host)) return "";
  const q = new URLSearchParams({ mid: m, fid: f, aid: a, an: String(name || "attachment").slice(0, 200) });
  return "https://" + host + "/email/dl?" + q.toString();
};
Abv.CLIENT = Object.freeze({ client_id: "abv-mobile-apps", os: "1", app_id: "59831030" });

/* Paths on apis.abv.bg/mobile/sc/. Only these are ever called. They all
   read; the one change the add-on can make is "mark as read", which ABV's app
   does by fetching an email with read=1, and only when you ask for it. The
   add-on never moves, deletes or sends mail. */
Abv.PATHS = Object.freeze({
  folders: "folders/get/all",
  list: "messages/get/list",
  bootstrap: "bootstrap",
  message: "message/get"
});

/* ---------- low level ---------- */

Abv.post = async function (url, params) {
  const body = new URLSearchParams(params);
  const res = await MC.fetchText(url, {
    method: "POST",
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body
  });
  let json = null;
  try { json = JSON.parse(res.text); } catch (e) { json = null; }
  return { status: res.status, json: json && typeof json === "object" ? json : {} };
};

/* One call to the mail service. Returns { expired } when the access token is
   no longer good, else { status, json, result }. */
Abv.call = async function (pathKey, accessToken, params) {
  const path = Abv.PATHS[pathKey];
  if (!path) throw new Error("Unknown ABV call");
  const r = await Abv.post(Abv.API + path, Object.assign({}, params || {}, { access_token: accessToken }));
  if (r.json.error === "invalid_token" || r.status === 401) return { expired: true };
  const result = r.json.result && typeof r.json.result === "object" ? r.json.result : null;
  return { status: r.status, json: r.json, result };
};

Abv.ok = function (r) {
  if (!r || r.expired || r.status < 200 || r.status >= 300) return false;
  const j = r.json || {};
  if (j.error || j.status === "error" || j.success === false || j.ok === false) return false;
  return true;
};

Abv.deviceId = async function () {
  let { abvDeviceId } = await browser.storage.local.get("abvDeviceId");
  if (typeof abvDeviceId !== "string" || !/^[0-9a-f-]{36}$/.test(abvDeviceId)) {
    abvDeviceId = crypto.randomUUID();
    await browser.storage.local.set({ abvDeviceId });
  }
  return abvDeviceId;
};

Abv.describeError = function (json) {
  if (json.username_locked === "true" || json.username_locked === true) {
    return "ABV locked this account after too many attempts. Sign in on abv.bg first.";
  }
  if (json.show_captcha === "true" || json.show_captcha === true) return "captcha";
  if (json.error === "unauthorized_user") return "Wrong ABV address or password.";
  if (json.error === "invalid_grant" || json.error === "invalid_token") return "ABV sign-in expired. Sign in again in Settings.";
  return "ABV did not accept the request" + (json.error ? " (" + MC.cleanText(String(json.error), 60) + ")." : ".");
};

/* ---------- sign-in ---------- */

/* Exchange the password for tokens. Returns { ok, refreshToken, accessToken, expiresAt } or { ok:false, error, captcha }. */
Abv.signIn = async function (email, password, captcha) {
  const device_id = await Abv.deviceId();
  const { json } = await Abv.post(Abv.TOKEN_URL, Object.assign({}, Abv.CLIENT, {
    grant_type: "nativeclient_password",
    device_id,
    username: email,
    password,
    captcha_challenge: captcha || ""
  }));
  if (typeof json.access_token === "string" && typeof json.refresh_token === "string") {
    return {
      ok: true,
      refreshToken: json.refresh_token,
      accessToken: json.access_token,
      expiresAt: Date.now() + (Number(json.expires_in) || 300) * 1000
    };
  }
  const err = Abv.describeError(json);
  return err === "captcha"
    ? { ok: false, captcha: true, error: "ABV asks for the code shown in the picture." }
    : { ok: false, captcha: false, error: err };
};

Abv.captchaImage = async function () {
  const device_id = await Abv.deviceId();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), MC.FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(Abv.CAPTCHA_URL, {
      method: "POST",
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      signal: ctrl.signal,
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ device_id, type_id: "1" })
    });
    const blob = await res.blob();
    if (!/^image\/(png|jpeg|gif|webp)$/.test(blob.type) || blob.size > 512 * 1024) return "";
    return await new Promise((resolve) => {
      const r = new FileReader();
      r.onload = () => resolve(typeof r.result === "string" && /^data:image\/(png|jpeg|gif|webp);base64,/.test(r.result) ? r.result : "");
      r.onerror = () => resolve("");
      r.readAsDataURL(blob);
    });
  } catch (e) {
    return "";
  } finally {
    clearTimeout(timer);
  }
};

Abv.refresh = async function (refreshToken) {
  const device_id = await Abv.deviceId();
  const { json } = await Abv.post(Abv.TOKEN_URL, Object.assign({}, Abv.CLIENT, {
    grant_type: "nativeclient_refresh_token",
    device_id,
    refresh_token: refreshToken,
    captcha_challenge: ""
  }));
  if (typeof json.access_token === "string") {
    return {
      ok: true,
      accessToken: json.access_token,
      refreshToken: typeof json.refresh_token === "string" ? json.refresh_token : refreshToken,
      expiresAt: Date.now() + (Number(json.expires_in) || 300) * 1000
    };
  }
  return { ok: false, error: Abv.describeError(json) };
};

/* ---------- reading ABV's answers ----------
   ABV does not publish its formats, so fields are looked up under the names
   its apps are known to use, with a few common alternatives. Nothing is
   trusted: ids must look like ids, text is cleaned, numbers are clamped. */

/* Field lookup: exact name first, then the same name in any letter case or
   with _ or - left out ("msg_id", "MsgId" and "msgid" all match "msgId"). */
const squash = (k) => String(k).toLowerCase().replace(/[_-]/g, "");
const pick = (o, names) => {
  if (!o || typeof o !== "object") return undefined;
  for (const n of names) if (o[n] !== undefined && o[n] !== null && o[n] !== "") return o[n];
  const keys = Object.keys(o);
  if (keys.length > 200) return undefined;
  const byName = new Map();
  for (const k of keys) if (!byName.has(squash(k))) byName.set(squash(k), k);
  for (const n of names) {
    const k = byName.get(squash(n));
    if (k !== undefined && o[k] !== undefined && o[k] !== null && o[k] !== "") return o[k];
  }
  return undefined;
};
const has = (o, names) => pick(o, names) !== undefined;

const truthy = (v) => v === true || v === 1 || v === "1" || v === "true" || v === "yes" || v === "y";
const falsy = (v) => v === false || v === 0 || v === "0" || v === "false" || v === "no" || v === "n";

/* Names ABV's apps (and mail services like it) use for these fields. */
Abv.F = Object.freeze({
  id: ["id", "msgid", "msgId", "mid", "messageId", "message_id", "uid", "mailId"],
  from: ["from", "sender", "fromAddress", "from_address", "fromEmail", "from_email", "senderEmail", "sender_email", "fromName", "from_name", "senderName", "sender_name"],
  subject: ["subject", "subj", "title", "topic"],
  snippet: ["preview", "snippet", "shortText", "short_text", "excerpt", "bodyPreview", "body_preview", "summary", "abstract", "intro", "previewText", "preview_text", "textPreview"],
  time: ["date", "receivedDate", "received_date", "received", "sentDate", "sent_date", "time", "timestamp", "ts", "created", "createdAt", "created_at", "datetime", "dateTime", "receivedAt", "sentAt", "unixtime", "msgdate", "dt"],
  isNew: ["new", "isNew", "is_new", "unread", "isUnread", "is_unread", "unseen", "isUnseen", "notRead"],
  seen: ["seen", "read", "isRead", "is_read", "isSeen", "is_seen", "readed", "opened"],
  flags: ["flags", "status", "state", "msgStatus", "msg_status", "statusId", "status_id"],
  starred: ["flagged", "flag", "isFlagged", "is_flagged", "starred", "isStarred", "important", "isImportant", "marked"],
  fid: ["fid", "folderId", "folder_id", "folder"],
  attach: ["hasAttachments", "has_attachments", "hasAttachment", "has_attachment", "attachments", "attach", "attached", "withAttachments"]
});

Abv.text = function (v, max) {
  return MC.cleanText(MC.decodeHtmlText(typeof v === "string" ? v : typeof v === "number" ? String(v) : ""), max || 200);
};

Abv.cleanId = function (v) {
  const s = typeof v === "number" ? String(Math.trunc(v)) : typeof v === "string" ? v.trim() : "";
  return /^[A-Za-z0-9_.:-]{1,64}$/.test(s) ? s : "";
};

/* "Name <a@b.bg>", { name, email }, { personal, address } or a list of those. */
Abv.parseAddress = function (v) {
  if (Array.isArray(v)) v = v[0];
  if (v && typeof v === "object") {
    const email = MC.cleanEmail(String(pick(v, ["email", "address", "mail", "addr"]) || ""));
    const name = Abv.text(pick(v, ["name", "personal", "displayName", "fullName"]), 120);
    return { name: name || email, email };
  }
  const s = Abv.text(v, 300);
  const m = /^(.*?)\s*<([^<>\s]+@[^<>\s]+)>\s*$/.exec(s);
  if (m) {
    const email = MC.cleanEmail(m[2]);
    const name = m[1].replace(/^"+|"+$/g, "").trim();
    return { name: name || email, email };
  }
  const email = MC.cleanEmail(s);
  return { name: s, email };
};

/* Seconds, milliseconds or a date string to milliseconds. */
Abv.parseTime = function (v) {
  if (typeof v === "string" && /^\d{9,13}$/.test(v.trim())) v = Number(v);
  if (typeof v === "number" && Number.isFinite(v) && v > 0) return v < 1e12 ? v * 1000 : v;
  if (typeof v === "string") {
    const t = Date.parse(v.replace(/^(\d{4}-\d\d-\d\d) (\d)/, "$1T$2"));
    return Number.isFinite(t) ? t : 0;
  }
  return 0;
};

/* Find the list of messages in an answer, wherever ABV put it: an array of
   objects that have an id and look like emails (a sender, a subject or a
   date). An object keyed by message id is accepted too. */
Abv.looksLikeMessage = function (x) {
  return !!x && typeof x === "object" && !Array.isArray(x) && has(x, Abv.F.id) &&
    (has(x, Abv.F.subject) || has(x, Abv.F.from) || (has(x, Abv.F.time) && (has(x, Abv.F.isNew) || has(x, Abv.F.seen) || has(x, Abv.F.flags))));
};

Abv.findMessageArray = function (json) {
  const asList = (v) => {
    if (Array.isArray(v)) return v.length && v.slice(0, 3).every(Abv.looksLikeMessage) ? v : null;
    if (v && typeof v === "object") {
      const vals = Object.values(v);
      if (vals.length && vals.length <= 1000 && vals.slice(0, 3).every(Abv.looksLikeMessage)) return vals;
    }
    return null;
  };
  const queue = [{ v: json, d: 0 }];
  let seen = 0;
  while (queue.length && seen < 600) {
    const { v, d } = queue.shift();
    seen++;
    const hit = asList(v);
    if (hit) return hit;
    if (!v || typeof v !== "object" || d >= 5) continue;
    const kids = Array.isArray(v) ? v.slice(0, 5) : Object.values(v).slice(0, 80);
    for (const k of kids) if (k && typeof k === "object") queue.push({ v: k, d: d + 1 });
  }
  return [];
};

/* An empty list that ABV clearly sent as a list (for example result.messages: []). */
Abv.hasEmptyList = function (json) {
  const r = json && json.result && typeof json.result === "object" ? json.result : json;
  if (!r || typeof r !== "object") return false;
  const v = pick(r, ["messages", "msgs", "items", "list", "mails", "emails", "data"]);
  return Array.isArray(v) && v.length === 0;
};

/* Unread or not, or null when ABV did not say in a way we know. */
Abv.unreadOf = function (raw) {
  const isNew = pick(raw, Abv.F.isNew);
  if (isNew !== undefined) { if (truthy(isNew)) return true; if (falsy(isNew)) return false; }
  const seen = pick(raw, Abv.F.seen);
  if (seen !== undefined) { if (truthy(seen)) return false; if (falsy(seen)) return true; }
  const f = pick(raw, Abv.F.flags);
  const words = Array.isArray(f) ? f.map((x) => String(x).toLowerCase()) :
    typeof f === "string" && /[a-z]/i.test(f) ? f.toLowerCase().split(/[\s,;|]+/) : null;
  if (words) {
    if (words.some((w) => /^\\?(new|unread|unseen|recent)$/.test(w))) return true;
    if (words.some((w) => /^\\?(seen|read)$/.test(w))) return false;
    return words.length ? true : null; /* a flag list without "seen" */
  }
  if (f && typeof f === "object") {
    const inner = Abv.unreadOf(f);
    if (inner !== null) return inner;
  }
  return null;
};

Abv.hasAttachment = function (raw) {
  const v = pick(raw, Abv.F.attach);
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === "number") return v > 0;
  return truthy(v);
};

Abv.normalizeMessage = function (raw, fid) {
  const id = Abv.cleanId(pick(raw, Abv.F.id));
  if (!id) return null;
  let fromRaw = pick(raw, ["from", "sender", "fromAddress", "from_address"]);
  if (fromRaw === undefined || (typeof fromRaw === "object" && !Array.isArray(fromRaw) && !has(fromRaw, ["email", "address", "mail", "addr", "name"]))) {
    const name = pick(raw, ["fromName", "from_name", "senderName", "sender_name", "fromPersonal"]);
    const email = pick(raw, ["fromEmail", "from_email", "senderEmail", "sender_email", "fromAddr", "from_addr"]);
    fromRaw = name || email ? { name: name || "", email: email || "" } : fromRaw;
  }
  const from = Abv.parseAddress(fromRaw || "");
  const unread = Abv.unreadOf(raw);
  const msgFid = Abv.cleanId(pick(raw, ["fid", "folderId", "folder_id"])) || fid || "";
  return {
    id,
    key: "abv:" + msgFid + ":" + id,
    fid: msgFid,
    from: from.name || from.email || "(unknown sender)",
    fromEmail: from.email,
    subject: Abv.text(pick(raw, Abv.F.subject), 300) || "(no subject)",
    snippet: Abv.text(pick(raw, Abv.F.snippet), 240),
    time: Abv.parseTime(pick(raw, Abv.F.time)),
    unread: unread === true,
    unreadKnown: unread !== null,
    attachment: Abv.hasAttachment(raw),
    starred: truthy(pick(raw, Abv.F.starred)),
    /* ABV's list rows carry status 0/1 without saying which is unread;
       unreadOnly works it out against ABV's unread count. */
    status: raw.status === 0 || raw.status === 1 ? raw.status : null
  };
};

/* Which status value means unread, worked out from the folder's unread
   count: a value seen on more rows than ABV counts unread can't be it. */
Abv.unreadStatus = function (messages, unreadCount) {
  const rows = messages.filter((m) => m.status === 0 || m.status === 1);
  if (!rows.length || rows.length !== messages.length) return null;
  const n = Math.max(0, unreadCount || 0);
  const c = [0, 1].map((v) => rows.filter((m) => m.status === v).length);
  const fits = [0, 1].filter((v) => c[v] <= n);
  if (fits.length === 1) return fits[0];
  const exact = fits.filter((v) => c[v] === n && n > 0);
  return exact.length === 1 ? exact[0] : null;
};

/* The unread emails of a list. When ABV's rows do not say which are unread,
   the newest ones are shown, as many as ABV counts unread in that folder
   (ABV lists newest first, like its website), and guessed is set. */
Abv.unreadOnly = function (messages, unreadCount, limit) {
  if (messages.some((m) => m.unreadKnown)) {
    return { messages: messages.filter((m) => m.unread).slice(0, limit), guessed: false };
  }
  const v = Abv.unreadStatus(messages, unreadCount);
  if (v !== null) {
    messages.forEach((m) => { m.unread = m.status === v; m.unreadKnown = true; });
    return { messages: messages.filter((m) => m.unread).slice(0, limit), guessed: false };
  }
  const sorted = messages.slice().sort((a, b) => (b.time || 0) - (a.time || 0));
  const n = Math.max(0, Math.min(unreadCount || 0, limit));
  return { messages: sorted.slice(0, n).map((m) => Object.assign(m, { unread: true })), guessed: true };
};

Abv.normalizeFolder = function (f) {
  return {
    id: Abv.cleanId(pick(f, ["id", "fid", "folderId"])),
    name: MC.cleanText(MC.decodeNumericEntities(String(pick(f, ["name", "title"]) || "")), 60),
    type: Abv.text(pick(f, ["type", "typeid", "typeId", "system", "systemName"]), 40).toLowerCase(),
    unread: Math.max(0, parseInt(pick(f, ["newItems", "newitems", "unread", "unreadCount", "new"]), 10) || 0),
    total: Math.max(0, parseInt(pick(f, ["items", "total", "count", "allItems"]), 10) || 0)
  };
};

/* Which folder plays which role. ABV names them in Bulgarian or English. */
Abv.ROLES = Object.freeze({
  inbox: /^(входящи|inbox)$/i,
  spam: /^(спам|spam|нежелана поща|junk)$/i,
  trash: /^(кошче|trash|изтрити|deleted)$/i,
  archive: /^(архив|archive)$/i,
  sent: /^(изпратени|sent)$/i,
  drafts: /^(чернови|drafts)$/i
});

Abv.roleOf = function (f) {
  for (const [role, re] of Object.entries(Abv.ROLES)) if (re.test(f.name) || f.type === role) return role;
  if (f.id === "10") return "inbox";
  return "";
};

/* ---------- mail ---------- */

Abv.folders = async function (accessToken) {
  const r = await Abv.call("folders", accessToken, { captcha_challenge: "" });
  if (r.expired) return { expired: true };
  const result = r.result || {};
  if (!Array.isArray(result.folders)) return { error: Abv.describeError(result.error ? result : r.json) };
  const folders = result.folders.slice(0, 200).map(Abv.normalizeFolder);
  folders.forEach((f) => { f.role = Abv.roleOf(f); });
  return { folders };
};

/* Newest messages of one folder. Tries the list call first, then the
   start-up call ABV's app makes, asking it for messages only (in both ways
   ABV's apps are seen to send it). Returns { messages } (maybe empty), or
   { messages: null, problem } when no call gave a list we can read. */
Abv.LIST_TRIES = (fid, limit, offset) => [
  ["list", { fid, limit: String(limit), offset: String(offset || 0), filter: "" }],
  ["bootstrap", { fid, messages: "1", messages_filter: "", folders: "0", settings: "0", contacts: "0", quotas: "0", foreign_profiles: "0", autoreply: "0", pushnotifications: "0" }],
  ["bootstrap", { fid, messages: "true", messages_filter: "", folders: "false", settings: "false", contacts: "false", quotas: "false", foreign_profiles: "false" }]
];

Abv.listMessages = async function (accessToken, fid, limit, offset) {
  let empty = null;
  let problem = "";
  /* Only the list call can start further down. */
  for (const [key, params] of Abv.LIST_TRIES(fid, limit, offset).slice(0, offset ? 1 : undefined)) {
    const r = await Abv.call(key, accessToken, params);
    if (r.expired) return { expired: true };
    if (!Abv.ok(r)) { problem = problem || "refused"; continue; }
    const arr = Abv.findMessageArray(r.json);
    if (arr.length) {
      const messages = arr.slice(0, 200).map((m) => Abv.normalizeMessage(m, fid)).filter(Boolean);
      if (messages.length) return { messages, rows: arr.length };
    }
    if (Abv.hasEmptyList(r.json)) { empty = empty || []; continue; }
    problem = "unknown-shape";
  }
  if (empty) return { messages: empty };
  return { messages: null, problem: problem || "unknown-shape" };
};

/* The newest unread emails of a folder. ABV lists read and unread mail together,
   so this reads page after page until it has `want` unread ones, has found all
   that ABV counts, or has read o.pages pages. It is not known for sure that ABV
   honours "offset": when a page brings nothing new, the list counts as ended.
   o: { count, want, pages, readIds, hidden } (hidden = snoozed ids)
   -> { messages, left, more, guessed, hiddenCount, readSeen, failed } or
      { messages: null } or { expired: true } */
Abv.PAGE = 50;
Abv.PAGES = 4;       /* read at most, unless "Show more" asks for older mail */
Abv.PAGES_MAX = 20;

Abv.unreadList = async function (accessToken, fid, o) {
  const rows = new Map();
  const readIds = new Set(o.readIds || []);
  const hidden = new Set(o.hidden || []);
  const maxPages = Math.min(Abv.PAGES_MAX, o.pages || Abv.PAGES);
  let offset = 0;
  let ended = false;
  let failed = false;
  let u = { messages: [], guessed: false };
  let page = 0;
  while (page < maxPages) {
    let l;
    try {
      l = await Abv.listMessages(accessToken, fid, Abv.PAGE, offset);
    } catch (e) {
      if (!page) throw e;
      failed = true;
      break;
    }
    if (l.expired) return { expired: true };
    if (!Array.isArray(l.messages)) {
      if (!page) return { messages: null };
      ended = true;
      break;
    }
    page++;
    const had = rows.size;
    for (const m of l.messages) if (!rows.has(m.id)) rows.set(m.id, m);
    if (rows.size === had) { ended = true; break; }
    offset += l.rows || l.messages.length;
    /* copies: unreadOnly writes on the rows, and must judge each longer list afresh */
    u = Abv.unreadOnly([...rows.values()].filter((m) => !readIds.has(m.id)).map((m) => Object.assign({}, m)), o.count, Infinity);
    if (u.guessed) {
      /* Too few rows to tell which status means unread. A longer list settles it,
         as soon as it holds more read emails than ABV counts unread. */
      if ([...rows.values()].every((m) => m.status === 0 || m.status === 1)) continue;
      break;
    }
    if (u.messages.length >= o.count) { ended = true; break; }
    if (u.messages.filter((m) => !hidden.has(m.id)).length > o.want) break;
  }
  const visible = u.messages.filter((m) => !hidden.has(m.id));
  const messages = visible.slice(0, o.want);
  const unlisted = Math.max(0, (o.count || 0) - u.messages.length);
  const full = o.want >= MC.MORE_MAX || (page >= Abv.PAGES_MAX && visible.length <= o.want);
  return {
    messages,
    left: visible.length - messages.length + unlisted,
    more: !u.guessed && !full && (visible.length > messages.length || (!ended && unlisted > 0)),
    guessed: u.guessed,
    hiddenCount: u.messages.length - visible.length,
    readSeen: [...rows.keys()].filter((id) => readIds.has(id)),
    failed
  };
};

/* One email, to read inside the popup. markRead=true also marks it as read
   on ABV (the way ABV's own app does it). Body HTML is returned raw: the
   popup cleans it with Sanitize and shows it in a sandboxed frame only. */
Abv.MAX_BODY = 1024 * 1024;

Abv.BODY_FIELDS = ["bodyhtml", "bodyHtml", "body_html", "html", "htmlBody", "html_body", "body", "bodytext", "bodyText", "body_text", "text", "textBody", "content"];

Abv.findMessageObject = function (json) {
  const strict = (o) => (has(o, Abv.F.subject) || has(o, Abv.BODY_FIELDS)) && has(o, Abv.F.id);
  const loose = (o) => has(o, Abv.BODY_FIELDS) && Object.keys(o).length > 1;
  for (const test of [strict, loose]) {
    const queue = [{ v: json, d: 0 }];
    let seen = 0;
    while (queue.length && seen < 200) {
      const { v, d } = queue.shift();
      seen++;
      if (v && typeof v === "object" && !Array.isArray(v) && test(v)) return v;
      if (!v || typeof v !== "object" || d >= 4) continue;
      const kids = Array.isArray(v) ? v.slice(0, 3) : Object.values(v).slice(0, 40);
      for (const k of kids) if (k && typeof k === "object") queue.push({ v: k, d: d + 1 });
    }
  }
  return null;
};

Abv.addressList = function (v) {
  const list = Array.isArray(v) ? v.slice(0, 50) : typeof v === "string" ? v.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).slice(0, 50) : v ? [v] : [];
  return list.map((x) => Abv.parseAddress(x)).filter((a) => a.email || a.name)
    .map((a) => (a.name && a.name !== a.email ? a.name : a.email)).join(", ").slice(0, 600);
};

Abv.normalizeDetail = function (raw, fid, knownId) {
  if (knownId && !Abv.cleanId(pick(raw, Abv.F.id))) raw = Object.assign({}, raw, { id: knownId });
  const base = Abv.normalizeMessage(raw, fid);
  if (!base) return null;
  const str = (names) => { const v = pick(raw, names); return typeof v === "string" ? v.slice(0, Abv.MAX_BODY) : ""; };
  const html = str(["bodyhtml", "bodyHtml", "body_html", "html", "htmlBody", "html_body", "contentHtml", "content_html"]) ||
    (/<[a-z][\s\S]*>/i.test(str(["body"])) ? str(["body"]) : "");
  const text = html ? "" : str(["bodytext", "bodyText", "body_text", "text", "textBody", "text_body", "plain", "content", "body"]);
  const atts = pick(raw, ["attachments", "files", "parts"]);
  return Object.assign(base, {
    to: Abv.addressList(pick(raw, ["to", "recipients", "toAddress"])),
    cc: Abv.addressList(pick(raw, ["cc", "ccAddress"])),
    html,
    text,
    attachments: Array.isArray(atts) ? atts.slice(0, 30).filter((a) => a && typeof a === "object").map((a) => ({
      name: Abv.text(pick(a, ["filename", "fileName", "name", "title"]), 120) || "attachment",
      size: Math.max(0, parseInt(pick(a, ["size", "length", "filesize"]), 10) || 0),
      /* ABV's message/get: attachments[].attachmentId (seen on a real account) */
      aid: Abv.cleanId(pick(a, ["attachmentId"]))
    })) : []
  });
};

Abv.getMessage = async function (accessToken, fid, id, markRead) {
  const r = await Abv.call("message", accessToken, { msgid: id, fid, bodyhtml: "1", read: markRead ? "1" : "0", typeid: "60" });
  if (r.expired) return { expired: true };
  if (!Abv.ok(r)) return { error: "ABV did not send this email." };
  const raw = Abv.findMessageObject(r.json);
  const detail = raw && Abv.normalizeDetail(raw, fid, id);
  if (!detail) return { error: "ABV sent this email in a form the add-on does not know." };
  if (!detail.id || detail.id !== id) detail.id = id;
  return { message: detail };
};

/* ---------- checking one account ---------- */

Abv.LIST_ERROR = "ABV sent the number of new emails, but not the emails in a form this add-on can read.";

/* Returns the account's state for the popup. Token changes come back in newTokens. */
Abv.check = async function (account, session, opts) {
  const base = {
    service: "abv",
    id: "abv:" + account.email,
    email: account.email,
    unread: 0,
    messages: [],
    folders: [],
    inboxFid: "",
    can: { list: false },
    inboxUrl: Abv.INBOX_URL,
    error: ""
  };

  let access = session && session.accessToken && session.expiresAt > Date.now() + 30000 ? session : null;
  let newTokens = null;

  for (let attempt = 0; attempt < 2; attempt++) {
    if (!access) {
      const r = await Abv.refresh(account.refreshToken);
      if (!r.ok) return Object.assign(base, { error: r.error, needsSignIn: true });
      access = r;
      newTokens = r;
    }
    const f = await Abv.folders(access.accessToken);
    if (f.expired) { access = null; continue; }
    if (f.error) return Object.assign(base, { error: f.error, newTokens });
    const counted = f.folders.filter((x) =>
      !(opts.abvExcludeSpam && x.role === "spam") && !(opts.abvExcludeTrash && x.role === "trash"));
    base.unread = counted.reduce((a, x) => a + x.unread, 0);
    base.folders = counted.filter((x) => x.unread > 0).map((x) => ({ id: x.id, name: x.name, unread: x.unread, role: x.role }));
    const inbox = f.folders.find((x) => x.role === "inbox");
    base.inboxFid = inbox && inbox.id ? inbox.id : "10";
    base.newTokens = newTokens;

    /* The newest unread emails of the Inbox. A failure here still leaves the
       counts, and says so in the popup instead of looking empty. */
    const inboxUnread = inbox ? inbox.unread : base.unread;
    try {
      const l = await Abv.unreadList(access.accessToken, base.inboxFid, {
        count: inboxUnread, want: opts.want || opts.perAccount, pages: opts.pages, readIds: opts.readIds, hidden: opts.hidden
      });
      if (l.expired) { access = null; continue; }
      if (Array.isArray(l.messages)) {
        base.can.list = true;
        /* Emails opened in the popup are read on ABV even before its list
           says so; never show them again as unread. */
        base.readIdsSeen = l.readSeen;
        base.messages = l.messages;
        base.unreadGuessed = l.guessed;
        base.left = l.left;    /* unread in the Inbox, not listed */
        base.more = l.more;    /* "Show more" can list some of them */
        base.unread = Math.max(base.messages.length, base.unread - l.hiddenCount);
        if (!base.messages.length && !l.more && inboxUnread - l.hiddenCount > 0) base.listError = Abv.LIST_ERROR;
      } else {
        base.listError = Abv.LIST_ERROR;
      }
    } catch (e) {
      base.listError = Abv.LIST_ERROR;
    }
    base.accessToken = access.accessToken;
    base.expiresAt = access.expiresAt;
    return base;
  }
  return Object.assign(base, { error: "ABV sign-in expired. Sign in again in Settings.", needsSignIn: true });
};

/* ---------- diagnostic info (Settings > Accounts) ----------
   Describes the SHAPE of ABV's answers so a wrong field name can be fixed
   exactly: key names, value types and array lengths. No values are kept:
   no subjects, addresses, text, ids or tokens. Key names that are not plain
   words (an address or an id used as a key) are replaced by "<key>". */
Abv.valueKind = function (v) {
  if (v === null) return "null";
  if (typeof v === "boolean") return "boolean";
  if (typeof v === "number") {
    if (v === 0 || v === 1) return "number 0/1";
    if (v > 1e11 && v < 1e14) return "number (time in ms?)";
    if (v > 1e8 && v < 1e11) return "number (time in s?)";
    return "number";
  }
  if (typeof v === "string") {
    const t = v.trim();
    if (!t) return "string (empty)";
    if (/^(0|1|true|false|yes|no|y|n)$/i.test(t)) return "string 0/1/true/false";
    if (/^\d+$/.test(t)) return "string (digits)";
    if (/^\d{4}-\d\d-\d\d/.test(t) || /^\d{1,2}[./]\d{1,2}[./]\d{2,4}/.test(t)) return "string (date)";
    if (/<[a-z][\s\S]*>/i.test(t)) return "string (html)";
    if (/@/.test(t)) return "string (has @)";
    return "string";
  }
  return typeof v;
};

Abv.shape = function (v, depth) {
  depth = depth || 0;
  if (Array.isArray(v)) {
    const out = { "[array]": v.length };
    if (v.length && depth < 7) {
      const items = v.slice(0, 3).map((x) => Abv.shape(x, depth + 1));
      out["[first item]"] = items[0];
      const more = items.slice(1).filter((x) => JSON.stringify(x) !== JSON.stringify(items[0]));
      if (more.length) out["[other items differ]"] = more;
    }
    return out;
  }
  if (v && typeof v === "object") {
    if (depth >= 7) return "object (deeper)";
    const out = {};
    let odd = 0;
    for (const k of Object.keys(v).slice(0, 120)) {
      if (/^[A-Za-z_][A-Za-z0-9_]{0,40}$/.test(k)) out[k] = Abv.shape(v[k], depth + 1);
      else if (odd++ === 0) out["<key>"] = Abv.shape(v[k], depth + 1);
    }
    if (odd > 1) out["<key> count"] = odd;
    return out;
  }
  return Abv.valueKind(v);
};

/* Runs the list calls and one email call (read=0, so nothing is marked as
   read) and returns only their shapes. */
Abv.diagnose = async function (accessToken) {
  const report = { addon: "ABV Checker " + (MC.VERSION || ""), note: "Structure only: key names, value types, list lengths. No email content." };
  const f = await Abv.call("folders", accessToken, { captcha_challenge: "" });
  if (f.expired) return { expired: true };
  report.folders = { http: f.status, shape: Abv.shape(f.json) };
  const fl = Array.isArray(f.result && f.result.folders) ? f.result.folders.map(Abv.normalizeFolder) : [];
  fl.forEach((x) => { x.role = Abv.roleOf(x); });
  const inbox = fl.find((x) => x.role === "inbox");
  const fid = inbox && inbox.id ? inbox.id : "10";
  report.inboxFound = !!inbox;
  report.inboxUnread = inbox ? inbox.unread : null;
  report.calls = [];
  let firstId = "";
  for (const [key, params] of Abv.LIST_TRIES(fid, 20)) {
    const r = await Abv.call(key, accessToken, params);
    if (r.expired) return { expired: true };
    const arr = Abv.findMessageArray(r.json);
    const rows = arr.map((m) => Abv.normalizeMessage(m, fid)).filter(Boolean);
    if (!firstId && rows.length) firstId = rows[0].id;
    report.calls.push({
      call: Abv.PATHS[key],
      sent: Object.keys(params).filter((k) => k !== "fid").map((k) => k + "=" + params[k]).join("&"),
      http: r.status,
      accepted: Abv.ok(r),
      rowsFound: rows.length,
      unreadFlagFound: rows.some((m) => m.unreadKnown),
      statusCounts: { "0": rows.filter((m) => m.status === 0).length, "1": rows.filter((m) => m.status === 1).length },
      unreadStatusWorkedOut: Abv.unreadStatus(rows, inbox ? inbox.unread : 0),
      shape: Abv.shape(r.json)
    });
  }
  if (firstId) {
    const m = await Abv.call("message", accessToken, { msgid: firstId, fid, bodyhtml: "1", read: "0", typeid: "60" });
    if (!m.expired) report.message = { http: m.status, accepted: Abv.ok(m), understood: !!Abv.findMessageObject(m.json), shape: Abv.shape(m.json) };
  }
  return { report };
};
