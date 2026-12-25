"use strict";
/* Gmail, "Google sign-in" mode: the official Gmail API.

   - Sign-in uses Firefox's own sign-in window (identity.launchWebAuthFlow)
     with Google's OAuth for browser apps. No client secret exists or is needed.
   - One permission is asked for: gmail.modify (read, label, archive, move to
     Trash, send). It cannot delete mail permanently.
   - The access key Google returns lasts one hour and is kept in memory-only
     storage. Nothing that grants mail access is written to disk: after a
     restart Firefox asks Google again silently, or the popup shows "Sign in".
   - Only the address and the Client ID you created are saved. */

/* global MC */
const GApi = {};

GApi.AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
GApi.API = "https://gmail.googleapis.com/gmail/v1/users/me/";
GApi.SCOPE = "https://www.googleapis.com/auth/gmail.modify";
GApi.ID = /^[0-9a-f]{8,24}$/;

GApi.redirectUrl = () => browser.identity.getRedirectURL();

GApi.getAccounts = async function () {
  const { apiAccounts } = await browser.storage.local.get("apiAccounts");
  return Array.isArray(apiAccounts) ? apiAccounts.map(MC.cleanEmail).filter(Boolean) : [];
};

GApi.setAccounts = async function (list) {
  await browser.storage.local.set({ apiAccounts: [...new Set(list.map(MC.cleanEmail).filter(Boolean))] });
};

async function tokens() {
  const { apiTokens } = await browser.storage.session.get("apiTokens");
  return apiTokens && typeof apiTokens === "object" ? apiTokens : {};
}

async function saveToken(email, token, expiresIn) {
  const t = await tokens();
  t[email] = { token, exp: Date.now() + Math.max(60, Math.min(3600, expiresIn)) * 1000 };
  await browser.storage.session.set({ apiTokens: t });
}

GApi.forget = async function (email) {
  const t = await tokens();
  const old = t[email];
  delete t[email];
  await browser.storage.session.set({ apiTokens: t });
  return old ? old.token : "";
};

function randomState() {
  const b = new Uint8Array(24);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

/* Runs Google's sign-in. interactive=false only succeeds when Google can answer
   without showing anything (already signed in and already allowed). */
GApi.authorize = async function (clientId, interactive, loginHint) {
  if (!MC.cleanClientId(clientId)) throw new Error("Enter a valid Google Client ID in Settings first.");
  const state = randomState();
  const redirect = GApi.redirectUrl();
  const u = new URL(GApi.AUTH_URL);
  u.searchParams.set("client_id", clientId);
  u.searchParams.set("response_type", "token");
  u.searchParams.set("redirect_uri", redirect);
  u.searchParams.set("scope", GApi.SCOPE);
  u.searchParams.set("state", state);
  u.searchParams.set("include_granted_scopes", "false");
  if (loginHint) u.searchParams.set("login_hint", loginHint);
  u.searchParams.set("prompt", interactive ? "select_account" : "none");
  const back = await browser.identity.launchWebAuthFlow({ url: u.href, interactive: !!interactive });
  const r = new URL(back);
  if (r.origin !== new URL(redirect).origin) throw new Error("Unexpected sign-in answer.");
  const p = new URLSearchParams(r.hash.replace(/^#/, ""));
  if (p.get("state") !== state) throw new Error("Sign-in answer did not match. Try again.");
  if (p.get("error")) {
    const err = new Error("Google said: " + MC.cleanText(p.get("error"), 60));
    err.googleError = p.get("error");
    throw err;
  }
  const token = p.get("access_token") || "";
  const scopes = (p.get("scope") || "").split(" ");
  if (!/^[A-Za-z0-9._\-~+/]{20,4096}=*$/.test(token)) throw new Error("Google did not return a key.");
  if (!scopes.includes(GApi.SCOPE)) throw new Error("Mail access was not allowed. Tick the Gmail box on Google's page.");
  return { token, expiresIn: Number(p.get("expires_in")) || 3600 };
};

/* Interactive: used only from the Settings page button. */
GApi.addAccount = async function (clientId) {
  const { token, expiresIn } = await GApi.authorize(clientId, true, "");
  const prof = await GApi.raw(token, "profile");
  const email = MC.cleanEmail(prof && prof.emailAddress);
  if (!email) throw new Error("Could not read the account address.");
  await saveToken(email, token, expiresIn);
  const list = await GApi.getAccounts();
  if (!list.includes(email)) list.push(email);
  await GApi.setAccounts(list);
  return email;
};

GApi.reconnect = async function (clientId, email) {
  const { token, expiresIn } = await GApi.authorize(clientId, true, email);
  const prof = await GApi.raw(token, "profile");
  if (MC.cleanEmail(prof && prof.emailAddress) !== email) throw new Error("You picked a different Google account. Pick " + email + " to sign it in again.");
  await saveToken(email, token, expiresIn);
};

GApi.removeAccount = async function (email) {
  const token = await GApi.forget(email);
  await GApi.setAccounts((await GApi.getAccounts()).filter((e) => e !== email));
  /* Tell Google to cancel this key too. */
  if (token) {
    try {
      await fetch("https://oauth2.googleapis.com/revoke", {
        method: "POST",
        credentials: "omit",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token })
      });
    } catch (e) { /* the key expires within an hour anyway */ }
  }
};

const TEMPORARY = ["temporarily_unavailable", "server_error"];

/* Asks Google for a new key without showing anything. When there is no connection
   Firefox reports the same "Requires user interaction" as when a sign-in is really
   needed, so without an answer from Google itself we check that Google can be
   reached. If it cannot, that is a connection problem, not a lost sign-in. */
async function silentKey(clientId, email) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await GApi.authorize(clientId, false, email);
    } catch (e) {
      if (TEMPORARY.includes(e && e.googleError)) throw new Error("Google is not answering right now.");
      if ((e && e.googleError) || attempt) return null;
      try {
        await GApi.raw("connection-check", "profile");
      } catch (probe) {
        if (!(probe instanceof NeedsSignIn)) throw new Error("Could not reach Google.");
      }
      /* Google is reachable (it refused the dummy key). The connection may have
         come back a moment ago, so ask once more. */
    }
  }
}

/* "" = a sign-in is needed. Throws when Google could not be reached. */
GApi.token = async function (clientId, email) {
  const t = (await tokens())[email];
  if (t && t.exp > Date.now() + 60000) return t.token;
  if (!MC.cleanClientId(clientId)) return "";
  const r = await silentKey(clientId, email);
  if (!r) return "";
  /* Google could answer for a different signed-in account: check whose key it is. */
  let prof;
  try {
    prof = await GApi.raw(r.token, "profile");
  } catch (e) {
    if (e instanceof NeedsSignIn) return "";
    throw e;
  }
  if (MC.cleanEmail(prof && prof.emailAddress) !== email) return "";
  /* The account may have been removed while we were asking. */
  if (!(await GApi.getAccounts()).includes(email)) return "";
  await saveToken(email, r.token, r.expiresIn);
  return r.token;
};

class NeedsSignIn extends Error {}
GApi.NeedsSignIn = NeedsSignIn;

GApi.raw = async function (token, path, init) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), MC.FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(GApi.API + path, Object.assign({
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      referrerPolicy: "no-referrer",
      signal: ctrl.signal
    }, init || {}, {
      headers: Object.assign({ Authorization: "Bearer " + token }, (init && init.headers) || {})
    }));
    if (res.status === 401) throw new NeedsSignIn("expired");
    if (res.status === 204) return {};
    const len = Number(res.headers.get("content-length")) || 0;
    if (len > MC.MAX_RESPONSE_BYTES * 4) throw new Error("Response too large");
    const buf = await res.arrayBuffer();
    if (buf.byteLength > MC.MAX_RESPONSE_BYTES * 4) throw new Error("Response too large");
    let json;
    try { json = JSON.parse(new TextDecoder("utf-8").decode(buf)); } catch (e) { json = {}; }
    if (!res.ok) throw new Error("Gmail said: " + MC.cleanText(String((json.error && json.error.message) || res.status), 120));
    return json;
  } finally {
    clearTimeout(timer);
  }
};

GApi.call = async function (opts, email, path, init) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const token = await GApi.token(opts.apiClientId, email);
    if (!token) throw new NeedsSignIn("sign in");
    try {
      return await GApi.raw(token, path, init);
    } catch (e) {
      if (!(e instanceof NeedsSignIn)) throw e;
      await GApi.forget(email);
    }
  }
  throw new NeedsSignIn("sign in");
};

GApi.query = function (label) {
  switch (label) {
    case "inbox": return "in:inbox";
    case "primary": return "in:inbox category:primary";
    case "important": return "is:important";
    case "starred": return "is:starred";
    default: return 'label:"' + label.replace(/"/g, "") + '"';
  }
};

const header = (msg, name) => {
  const hs = (msg.payload && msg.payload.headers) || [];
  const h = hs.find((x) => x && typeof x.name === "string" && x.name.toLowerCase() === name.toLowerCase());
  return h && typeof h.value === "string" ? h.value : "";
};
GApi.header = header;

/* "Name <a@b.c>" -> { name, email } */
GApi.parseAddress = function (v) {
  const s = MC.cleanText(v, 300);
  const m = /^(.*?)<([^<>]+)>\s*$/.exec(s);
  if (m) {
    const email = MC.cleanEmail(m[2]);
    const name = MC.cleanText(m[1].trim().replace(/^"|"$/g, ""), 80);
    return { name: name || email, email };
  }
  const email = MC.cleanEmail(s);
  return { name: email || s, email };
};

const inSpam = (msg) => Array.isArray(msg.labelIds) && msg.labelIds.includes("SPAM");

/* How to leave the list an email came from: the newest message of the thread
   whose sender offers it, with that message's id (mid), or null. Never for
   mail in Spam: answering a spammer only confirms the address. */
GApi.threadUnsub = function (messages) {
  if (messages.some(inSpam)) return null;
  for (const m of messages.slice().reverse()) {
    if (!GApi.ID.test(m.id)) continue;
    const u = MC.parseListUnsubscribe(header(m, "List-Unsubscribe"), header(m, "List-Unsubscribe-Post"));
    if (u) return Object.assign(u, { mid: m.id });
  }
  return null;
};

/* Runs fn over items, a few at a time, so a long list does not hit Gmail's rate limit. */
async function inTurns(items, size, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]); }
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
  return out;
}

/* The newest `count` conversations matching q. more = Gmail has others after them.
   Always read from the top: a saved page mark would skip emails once some of the
   earlier ones are read and leave the list. */
async function listThreads(opts, email, q, count) {
  const byId = new Map();
  let estimate = 0;
  let pageToken = "";
  do {
    const r = await GApi.call(opts, email, "threads?maxResults=" + Math.min(500, count - byId.size) + "&q=" + encodeURIComponent(q) +
      (pageToken ? "&pageToken=" + encodeURIComponent(pageToken) : ""));
    if (!pageToken) estimate = Number(r.resultSizeEstimate) || 0;
    for (const t of Array.isArray(r.threads) ? r.threads : []) if (t && GApi.ID.test(t.id)) byId.set(t.id, t);
    const next = typeof r.nextPageToken === "string" ? r.nextPageToken : "";
    if (next === pageToken) break;
    pageToken = next;
  } while (pageToken && byId.size < count);
  return { threads: [...byId.values()], more: !!pageToken, estimate };
}

/* opts.listWant, hidden, gone and known are set by the background page (listOpts). */
GApi.check = async function (opts, email, labelsOverride) {
  const base = {
    service: "gmail",
    mode: "api",
    id: "gmail:" + email,
    email,
    unread: 0,
    approx: false,         /* unread is Gmail's own estimate, not a count */
    more: false,           /* "Show more" can list others */
    capped: false,         /* there are others, but the list is as long as it gets */
    messages: [],
    labels: labelsOverride && labelsOverride.length ? labelsOverride : MC.labelsFor(opts, email),
    inboxUrl: `https://mail.google.com/mail/?authuser=${encodeURIComponent(email)}#inbox`,
    error: ""
  };
  try {
    const q = "is:unread (" + base.labels.map(GApi.query).join(" OR ") + ")";
    const want = MC.listWant(opts, base.id);
    const mine = (keys) => [...(keys || [])].filter((k) => k.startsWith(base.id + "|")).length;
    const goneCount = mine(opts.gone && opts.gone.keys());
    const list = await listThreads(opts, email, q, want + goneCount + mine(opts.hidden));
    const shown = list.threads.filter((t) => !MC.isHidden(opts, base.id, t.id));
    let total;
    if (!list.more) {
      total = list.threads.length;
    } else if (base.labels.length === 1 && base.labels[0] === "inbox") {
      const inbox = await GApi.call(opts, email, "labels/INBOX");
      total = Math.max(0, Number(inbox.threadsUnread) || 0);
    } else {
      total = list.estimate;
      base.approx = true;
    }
    /* A conversation that has not changed since the last check is not fetched again. */
    const known = (opts.known && opts.known[base.id]) || new Map();
    const same = (t) => {
      const m = known.get(t.id);
      return m && m.hist && m.hist === String(t.historyId || "") ? m : null;
    };
    const stale = goneCount ? shown.filter((t) => opts.gone.has(base.id + "|" + t.id)).length : 0;
    const threads = shown.slice(0, want + stale);
    const metas = await inTurns(threads, 10, (t) => same(t) || GApi.call(opts, email,
      "threads/" + t.id + "?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date" +
      "&metadataHeaders=List-Unsubscribe&metadataHeaders=List-Unsubscribe-Post").catch(() => null));
    let failed = 0;
    metas.forEach((th, i) => {
      if (th && th.key) { base.messages.push(th); return; }
      if (!th || !Array.isArray(th.messages) || !th.messages.length) {
        const old = known.get(threads[i].id);
        if (old) base.messages.push(old); else failed++;
        return;
      }
      const unreadMsgs = th.messages.filter((m) => Array.isArray(m.labelIds) && m.labelIds.includes("UNREAD"));
      const last = unreadMsgs[unreadMsgs.length - 1] || th.messages[th.messages.length - 1];
      const from = GApi.parseAddress(header(last, "From"));
      const internal = Number(last.internalDate) || Date.parse(header(last, "Date")) || 0;
      base.messages.push({
        id: th.id,
        hist: String(threads[i].historyId || ""),
        key: "a:" + last.id,
        from: from.name || "(unknown sender)",
        fromEmail: from.email,
        subject: MC.cleanText(header(last, "Subject"), 200) || "(no subject)",
        snippet: MC.cleanText(MC.decodeHtmlText(last.snippet || ""), 300),
        time: internal ? new Date(internal).toISOString() : "",
        url: `https://mail.google.com/mail/?authuser=${encodeURIComponent(email)}#all/${th.id}`,
        starred: th.messages.some((m) => Array.isArray(m.labelIds) && m.labelIds.includes("STARRED")),
        count: th.messages.length,
        unsub: GApi.threadUnsub(th.messages)
      });
    });
    const before = base.messages.length;
    base.messages = base.messages.filter((m) => !MC.isGone(opts, base.id, m));
    const left = list.more || failed > 0 || shown.length > threads.length || base.messages.length > want;
    total -= (list.threads.length - shown.length) + (before - base.messages.length);
    base.messages = base.messages.slice(0, want);
    base.unread = Math.max(total, base.messages.length + (left ? 1 : 0));
    base.failed = failed;
    base.capped = left && want >= MC.MORE_MAX;
    base.more = left && !base.capped;
  } catch (e) {
    if (e instanceof NeedsSignIn) return Object.assign(base, { error: "Google sign-in needed.", needsSignIn: true });
    return Object.assign(base, { error: e && e.message && e.message.startsWith("Gmail said") ? e.message : "Could not reach Gmail." });
  }
  return base;
};

/* ---------- reading ---------- */

function b64urlToBytes(s) {
  const clean = String(s || "").replace(/-/g, "+").replace(/_/g, "/").replace(/[^A-Za-z0-9+/=]/g, "");
  const bin = atob(clean + "===".slice((clean.length + 3) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function decodePart(part) {
  const bytes = b64urlToBytes(part.body && part.body.data);
  const ct = header({ payload: part }, "Content-Type");
  const cs = (/charset="?([A-Za-z0-9_\-:.]+)"?/i.exec(ct) || [])[1] || "utf-8";
  try { return new TextDecoder(cs.toLowerCase()).decode(bytes); } catch (e) { return new TextDecoder("utf-8").decode(bytes); }
}

/* Find the best body: HTML if there is one, else plain text. Attachments are listed by name only. */
function walk(part, acc, depth) {
  if (!part || depth > 12) return;
  const mime = String(part.mimeType || "").toLowerCase();
  const isAttachment = part.filename && part.filename.length > 0;
  if (isAttachment) {
    acc.attachments.push({ name: MC.cleanText(part.filename, 120), size: Number(part.body && part.body.size) || 0 });
  } else if (mime === "text/html" && part.body && part.body.data && !acc.html) {
    acc.html = decodePart(part);
  } else if (mime === "text/plain" && part.body && part.body.data && !acc.text) {
    acc.text = decodePart(part);
  }
  if (Array.isArray(part.parts)) part.parts.slice(0, 100).forEach((p) => walk(p, acc, depth + 1));
}

GApi.readThread = async function (opts, email, id) {
  if (!GApi.ID.test(id)) return { ok: false };
  const th = await GApi.call(opts, email, "threads/" + id + "?format=full");
  const messages = (th.messages || []).slice(-25).map((m) => {
    const acc = { html: "", text: "", attachments: [] };
    walk(m.payload, acc, 0);
    const from = GApi.parseAddress(header(m, "From"));
    return {
      id: GApi.ID.test(m.id) ? m.id : "",
      from: from.name,
      fromEmail: from.email,
      to: GApi.parseRecipients(header(m, "To")).join(", "),
      cc: GApi.parseRecipients(header(m, "Cc")).join(", "),
      replyTo: MC.cleanText(header(m, "Reply-To"), 300),
      subject: MC.cleanText(header(m, "Subject"), 300),
      messageId: MC.cleanText(header(m, "Message-ID"), 300),
      references: MC.cleanText(header(m, "References"), 4000),
      time: Number(m.internalDate) ? new Date(Number(m.internalDate)).toISOString() : "",
      unread: Array.isArray(m.labelIds) && m.labelIds.includes("UNREAD"),
      spam: inSpam(m),
      unsub: MC.parseListUnsubscribe(header(m, "List-Unsubscribe"), header(m, "List-Unsubscribe-Post")),
      html: acc.html.slice(0, 2 * 1024 * 1024),
      text: acc.text.slice(0, 1024 * 1024),
      attachments: acc.attachments.slice(0, 50)
    };
  });
  return { ok: true, kind: "api", messages };
};

/* ---------- actions ---------- */

GApi.action = async function (opts, email, ids, action) {
  const list = (ids || []).filter((id) => GApi.ID.test(id)).slice(0, 100);
  if (!list.length) return { ok: false };
  const mod = {
    read: { removeLabelIds: ["UNREAD"] },
    unread: { addLabelIds: ["UNREAD"] },
    archive: { removeLabelIds: ["INBOX"] },
    spam: { addLabelIds: ["SPAM"], removeLabelIds: ["INBOX"] },
    star: { addLabelIds: ["STARRED"] },
    unstar: { removeLabelIds: ["STARRED"] },
    /* used by Undo */
    inbox: { addLabelIds: ["INBOX"] },
    unspam: { addLabelIds: ["INBOX"], removeLabelIds: ["SPAM"] }
  }[action];
  for (const id of list) {
    if (action === "trash" || action === "untrash") {
      await GApi.call(opts, email, "threads/" + id + "/" + action, { method: "POST" });
    } else if (mod) {
      await GApi.call(opts, email, "threads/" + id + "/modify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(mod)
      });
    } else {
      return { ok: false };
    }
  }
  return { ok: true };
};

/* Mark every unread email in the watched labels as read (up to 1,000). */
GApi.markAllRead = async function (opts, email) {
  const q = "is:unread (" + MC.labelsFor(opts, email).map(GApi.query).join(" OR ") + ")";
  let pageToken = "";
  for (let page = 0; page < 2; page++) {
    const r = await GApi.call(opts, email, "messages?maxResults=500&q=" + encodeURIComponent(q) +
      (pageToken ? "&pageToken=" + encodeURIComponent(pageToken) : ""));
    const ids = (r.messages || []).map((m) => m && m.id).filter((id) => GApi.ID.test(id));
    if (!ids.length) break;
    await GApi.call(opts, email, "messages/batchModify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids, removeLabelIds: ["UNREAD"] })
    });
    pageToken = typeof r.nextPageToken === "string" ? r.nextPageToken : "";
    if (!pageToken) break;
  }
  return { ok: true };
};

/* ---------- sending ---------- */

/* Header values may never contain line breaks: that is how header injection works. */
const oneLine = (s, max) => String(s || "").replace(/[\r\n\u0000-\u001F\u007F]+/g, " ").trim().slice(0, max);

/* RFC 2047: split into encoded words of at most 75 characters, never cutting
   a character in half, folded onto continuation lines. */
function encodeWord(s) {
  if (/^[\x20-\x7E]*$/.test(s) && !s.includes("=?") && s.length < 900) return s;
  const words = [];
  let chunk = "";
  const flush = () => {
    if (!chunk) return;
    let bin = "";
    new TextEncoder().encode(chunk).forEach((b) => { bin += String.fromCharCode(b); });
    words.push("=?UTF-8?B?" + btoa(bin) + "?=");
    chunk = "";
  };
  for (const ch of s) {
    if (new TextEncoder().encode(chunk + ch).length > 45) flush();
    chunk += ch;
  }
  flush();
  return words.join("\r\n ");
}

function foldIds(s) {
  return s.split(/\s+/).filter(Boolean).slice(-30).join("\r\n ");
}

function b64(s) {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  bytes.forEach((b) => { bin += String.fromCharCode(b); });
  return btoa(bin).replace(/.{1,76}/g, "$&\r\n");
}

function b64url(s) {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  bytes.forEach((b) => { bin += String.fromCharCode(b); });
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/* Accepts "a@b.c, Name <d@e.f>" and returns only well-formed addresses. */
GApi.parseRecipients = function (v) {
  const out = [];
  /* Split on commas outside quotes, so "Lee, Kim" <k@x.com> stays one address. */
  const pieces = String(v || "").slice(0, 20000).match(/(?:"[^"]*"|[^,;])+/g) || [];
  for (const piece of pieces) {
    const a = GApi.parseAddress(piece);
    if (a.email) out.push(a.email);
  }
  return [...new Set(out)].slice(0, 100);
};

GApi.buildMessage = function (m) {
  const to = GApi.parseRecipients(m.to);
  const cc = GApi.parseRecipients(m.cc);
  if (!to.length) throw new Error("Add at least one valid address in To.");
  const lines = [
    "From: " + m.from,
    "To: " + to.join(", "),
    cc.length ? "Cc: " + cc.join(", ") : "",
    "Subject: " + encodeWord(oneLine(m.subject, 300)),
    m.inReplyTo ? "In-Reply-To: " + oneLine(m.inReplyTo, 300) : "",
    m.references ? "References: " + foldIds(oneLine(m.references, 4000)) : "",
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64"
  ].filter(Boolean);
  return lines.join("\r\n") + "\r\n\r\n" + b64(MC.cleanMultiline(m.body, 200000).replace(/\n/g, "\r\n"));
};

GApi.send = async function (opts, email, draft) {
  const raw = GApi.buildMessage(Object.assign({}, draft, { from: email }));
  const body = { raw: b64url(raw) };
  if (draft.threadId && GApi.ID.test(draft.threadId)) body.threadId = draft.threadId;
  await GApi.call(opts, email, "messages/send", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  return { ok: true };
};
