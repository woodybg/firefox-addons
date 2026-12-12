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
Abv.INBOX_URL = "https://home.abv.bg/";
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

const pick = (o, names) => {
  if (!o || typeof o !== "object") return undefined;
  for (const n of names) if (o[n] !== undefined && o[n] !== null && o[n] !== "") return o[n];
  return undefined;
};

const truthy = (v) => v === true || v === 1 || v === "1" || v === "true" || v === "yes";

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

/* Find the list of messages in an answer, wherever ABV put it. */
Abv.findMessageArray = function (json) {
  const looksLikeMsgs = (a) => Array.isArray(a) && a.length > 0 && a.slice(0, 3).every((x) => x && typeof x === "object" &&
    ("subject" in x || "from" in x || "sender" in x) && (pick(x, ["id", "msgid", "msgId", "mid", "messageId"]) !== undefined));
  const queue = [{ v: json, d: 0 }];
  let seen = 0;
  while (queue.length && seen < 400) {
    const { v, d } = queue.shift();
    seen++;
    if (looksLikeMsgs(v)) return v;
    if (!v || typeof v !== "object" || d >= 4) continue;
    const kids = Array.isArray(v) ? v.slice(0, 5) : Object.values(v).slice(0, 60);
    for (const k of kids) if (k && typeof k === "object") queue.push({ v: k, d: d + 1 });
  }
  return [];
};

Abv.normalizeMessage = function (raw, fid) {
  const id = Abv.cleanId(pick(raw, ["id", "msgid", "msgId", "mid", "messageId"]));
  if (!id) return null;
  const from = Abv.parseAddress(pick(raw, ["from", "sender", "fromAddress"]) ||
    (raw.fromName || raw.fromEmail ? { name: raw.fromName, email: raw.fromEmail } : ""));
  const seen = pick(raw, ["seen", "read", "isRead"]);
  const isNew = pick(raw, ["new", "isNew", "unread", "isUnread", "unseen"]);
  const unread = isNew !== undefined ? truthy(isNew) : seen !== undefined ? !truthy(seen) : false;
  const msgFid = Abv.cleanId(pick(raw, ["fid", "folderId", "folder_id"])) || fid || "";
  return {
    id,
    key: "abv:" + msgFid + ":" + id,
    fid: msgFid,
    from: from.name || from.email || "(unknown sender)",
    fromEmail: from.email,
    subject: Abv.text(pick(raw, ["subject", "title"]), 300) || "(no subject)",
    snippet: Abv.text(pick(raw, ["preview", "snippet", "shortText", "short_text", "excerpt", "bodyPreview"]), 240),
    time: Abv.parseTime(pick(raw, ["date", "receivedDate", "received", "sentDate", "time", "timestamp", "created"])),
    unread,
    starred: truthy(pick(raw, ["flagged", "flag", "isFlagged", "starred", "important"]))
  };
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
   start-up call ABV's app makes, asking it for messages only. */
Abv.listMessages = async function (accessToken, fid, limit) {
  const tries = [
    ["list", { fid, limit: String(limit), offset: "0", filter: "" }],
    ["bootstrap", { fid, messages: "1", messages_filter: "", folders: "0", settings: "0", contacts: "0", quotas: "0", foreign_profiles: "0", autoreply: "0", pushnotifications: "0" }]
  ];
  for (const [key, params] of tries) {
    const r = await Abv.call(key, accessToken, params);
    if (r.expired) return { expired: true };
    if (!Abv.ok(r)) continue;
    const arr = Abv.findMessageArray(r.json);
    if (!arr.length && !(r.result && Array.isArray(r.result.messages))) continue;
    return { messages: arr.slice(0, 200).map((m) => Abv.normalizeMessage(m, fid)).filter(Boolean) };
  }
  return { messages: null };
};

/* One email, to read inside the popup. markRead=true also marks it as read
   on ABV (the way ABV's own app does it). Body HTML is returned raw: the
   popup cleans it with Sanitize and shows it in a sandboxed frame only. */
Abv.MAX_BODY = 1024 * 1024;

Abv.findMessageObject = function (json) {
  const isMsg = (o) => o && typeof o === "object" && !Array.isArray(o) &&
    ("subject" in o || "bodyhtml" in o || "body" in o || "bodytext" in o) &&
    pick(o, ["id", "msgid", "msgId", "mid", "messageId"]) !== undefined;
  const queue = [{ v: json, d: 0 }];
  let seen = 0;
  while (queue.length && seen < 200) {
    const { v, d } = queue.shift();
    seen++;
    if (isMsg(v)) return v;
    if (!v || typeof v !== "object" || d >= 3 || Array.isArray(v)) continue;
    for (const k of Object.values(v).slice(0, 40)) if (k && typeof k === "object") queue.push({ v: k, d: d + 1 });
  }
  return null;
};

Abv.addressList = function (v) {
  const list = Array.isArray(v) ? v.slice(0, 50) : typeof v === "string" ? v.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).slice(0, 50) : v ? [v] : [];
  return list.map((x) => Abv.parseAddress(x)).filter((a) => a.email || a.name)
    .map((a) => (a.name && a.name !== a.email ? a.name : a.email)).join(", ").slice(0, 600);
};

Abv.normalizeDetail = function (raw, fid) {
  const base = Abv.normalizeMessage(raw, fid);
  if (!base) return null;
  const str = (names) => { const v = pick(raw, names); return typeof v === "string" ? v.slice(0, Abv.MAX_BODY) : ""; };
  const html = str(["bodyhtml", "bodyHtml", "body_html", "html", "htmlBody"]) ||
    (/<[a-z][\s\S]*>/i.test(str(["body"])) ? str(["body"]) : "");
  const text = html ? "" : str(["bodytext", "bodyText", "body_text", "text", "textBody", "plain", "body"]);
  const atts = pick(raw, ["attachments", "files", "parts"]);
  return Object.assign(base, {
    to: Abv.addressList(pick(raw, ["to", "recipients", "toAddress"])),
    cc: Abv.addressList(pick(raw, ["cc", "ccAddress"])),
    html,
    text,
    attachments: Array.isArray(atts) ? atts.slice(0, 30).filter((a) => a && typeof a === "object").map((a) => ({
      name: Abv.text(pick(a, ["filename", "fileName", "name", "title"]), 120) || "attachment",
      size: Math.max(0, parseInt(pick(a, ["size", "length", "filesize"]), 10) || 0)
    })) : []
  });
};

Abv.getMessage = async function (accessToken, fid, id, markRead) {
  const r = await Abv.call("message", accessToken, { msgid: id, fid, bodyhtml: "1", read: markRead ? "1" : "0", typeid: "60" });
  if (r.expired) return { expired: true };
  if (!Abv.ok(r)) return { error: "ABV did not send this email." };
  const raw = Abv.findMessageObject(r.json);
  const detail = raw && Abv.normalizeDetail(raw, fid);
  if (!detail) return { error: "ABV sent this email in a form the add-on does not know." };
  if (!detail.id || detail.id !== id) detail.id = id;
  return { message: detail };
};

/* ---------- checking one account ---------- */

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

    /* The newest unread emails of the Inbox. A failure here still leaves the counts. */
    try {
      const l = await Abv.listMessages(access.accessToken, base.inboxFid, 50);
      if (l.expired) { access = null; continue; }
      if (Array.isArray(l.messages)) {
        base.can.list = true;
        base.messages = l.messages.filter((m) => m.unread).slice(0, opts.perAccount);
      }
    } catch (e) { /* counts only */ }
    base.accessToken = access.accessToken;
    base.expiresAt = access.expiresAt;
    return base;
  }
  return Object.assign(base, { error: "ABV sign-in expired. Sign in again in Settings.", needsSignIn: true });
};
