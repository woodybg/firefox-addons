"use strict";
/* global MC, Gmail, GApi, Abv, Sound */

const ALARM = "mail-check";
const REMIND = "mail-remind";
const DND_END = "dnd-end";
const SNOOZE = "snooze-wake";
let checking = null;

/* ---------- storage ---------- */

async function getAbvAccounts() {
  const { abvAccounts } = await browser.storage.local.get("abvAccounts");
  return Array.isArray(abvAccounts) ? abvAccounts.filter((a) => a && MC.cleanEmail(a.email) && typeof a.refreshToken === "string") : [];
}

async function setAbvAccounts(list) {
  await browser.storage.local.set({ abvAccounts: list.map((a) => ({ email: a.email, refreshToken: a.refreshToken })) });
}

async function sessionGet(key, fallback) {
  const r = await browser.storage.session.get(key);
  const v = r[key];
  return v && typeof v === "object" ? v : fallback;
}

async function getDndUntil() {
  const { dndUntil } = await browser.storage.local.get("dndUntil");
  return typeof dndUntil === "number" ? dndUntil : 0;
}

async function dndNow(opts) {
  return MC.dndActive(opts, await getDndUntil());
}

/* ---------- checking ---------- */

async function checkAccount(opts, acc, ctx) {
  if (acc.service === "abv") {
    let r;
    try {
      r = await Abv.check(acc.stored, ctx.sessions[acc.email], opts);
    } catch (e) {
      r = { service: "abv", id: "abv:" + acc.email, email: acc.email, unread: 0, messages: [], folders: [], inboxUrl: Abv.INBOX_URL, error: "Could not reach ABV." };
    }
    if (r.newTokens) {
      ctx.sessions[acc.email] = { accessToken: r.newTokens.accessToken, expiresAt: r.newTokens.expiresAt };
      if (r.newTokens.refreshToken !== acc.stored.refreshToken) { acc.stored.refreshToken = r.newTokens.refreshToken; ctx.tokensChanged = true; }
    }
    delete r.newTokens;
    return r;
  }
  return null;
}

/* ---------- how much is listed, and refilling ----------
   Each account lists the newest few unread emails. When some leave the list
   (read, archived, deleted, snoozed) the next ones are fetched, and "Show more"
   makes the list longer for as long as the popup stays open. */

const REFILL_MS = 700;
const GONE_MS = 2 * 60000;
const gone = new Map();        /* "account|email" -> { key, at }: taken off the list here a moment ago */
const refillTimers = new Map();
const changeCount = new Map(); /* account id -> counter of changes a running fetch may have missed */

/* Edits of the stored list one after another, each on the latest version. */
let stateQueue = Promise.resolve();
function withState(fn) {
  const run = stateQueue.then(async () => fn(await getState()));
  stateQueue = run.catch(() => {});
  return run;
}

function noteChange(accountId) {
  changeCount.set(accountId, (changeCount.get(accountId) || 0) + 1);
}

function noteGone(acc, ids) {
  for (const id of ids) {
    const m = (acc.messages || []).find((x) => x.id === id);
    gone.set(acc.id + "|" + id, { key: m ? m.key : "", at: Date.now() });
  }
}

/* The options plus what the list should leave out, reuse and how long it should be. */
async function listOpts(opts) {
  for (const [k, g] of gone) if (g.at < Date.now() - GONE_MS) gone.delete(k);
  const now = Date.now();
  const state = await getState();
  const known = {};
  for (const a of (state && state.accounts) || []) if (a.mode === "api") known[a.id] = new Map((a.messages || []).map((m) => [m.id, m]));
  return Object.assign({}, opts, {
    listWant: popupOpen() ? await sessionGet("listWant", {}) : {},
    hidden: new Set((await getSnoozed()).filter((s) => s.until > now).map((s) => s.accountId + "|" + s.id)),
    gone,
    known
  });
}

/* Last look before a fetched list is stored: things may have changed while it was on its way. */
async function dropGone(accounts) {
  for (const acc of accounts) {
    if (acc.service !== "gmail" || !Array.isArray(acc.messages)) continue;
    const before = acc.messages.length;
    acc.messages = acc.messages.filter((m) => !MC.isGone({ gone }, acc.id, m));
    acc.unread = Math.max(0, (acc.unread || 0) - (before - acc.messages.length));
  }
  await hideSnoozed(accounts);
}

async function fetchList(opts, acc, labels) {
  const r = acc.mode === "api" ? await GApi.check(opts, acc.email, labels)
    : await Gmail.checkSlot(acc.index, opts, null, labels);
  return r && r.email === acc.email ? r : null;
}

/* Fetches one Gmail account again and stores it. No notifications or sounds. */
async function refreshAccount(accountId, want) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const { acc } = await findAccount(accountId);
    if (!acc || acc.service !== "gmail" || acc.error) return { ok: false, error: "Account not available." };
    const seenChange = changeCount.get(accountId);
    let fresh = null;
    const opts = await listOpts(await MC.getOptions());
    if (want) opts.listWant = { [accountId]: want };
    try { fresh = await fetchList(opts, acc); } catch (e) { /* reported below */ }
    if (!fresh || fresh.error) return { ok: false, error: (fresh && fresh.error) || "Could not reach Gmail." };
    const stored = await withState(async (state) => {
      const i = state ? state.accounts.findIndex((a) => a.id === accountId) : -1;
      if (i < 0 || changeCount.get(accountId) !== seenChange) return false;
      if (state.accounts[i].photo) fresh.photo = state.accounts[i].photo;
      await dropGone([fresh]);
      state.accounts[i] = fresh;
      await noteOlder(fresh);
      await saveState(state);
      return true;
    });
    if (stored) return { ok: true, failed: fresh.failed || 0 };
  }
  return { ok: false, error: "Your mail changed meanwhile." };
}

/* Several emails read quickly make one fetch. */
function refillSoon(acc) {
  if (!acc || acc.service !== "gmail" || !(acc.unread > acc.messages.length)) return;
  clearTimeout(refillTimers.get(acc.id));
  refillTimers.set(acc.id, setTimeout(() => {
    refillTimers.delete(acc.id);
    refreshAccount(acc.id).catch(() => {});
  }, REFILL_MS));
}

async function setListWant(accountId, n) {
  const w = await sessionGet("listWant", {});
  if (n) w[accountId] = n; else delete w[accountId];
  await browser.storage.session.set({ listWant: w });
}

async function showMore(accountId) {
  const { acc } = await findAccount(accountId);
  if (!acc || acc.service !== "gmail" || acc.error) return { ok: false, error: "Account not available." };
  const before = (await sessionGet("listWant", {}))[accountId];
  const want = Math.min(MC.MORE_MAX, acc.messages.length + MC.MORE_STEP);
  await setListWant(accountId, want);
  const r = await refreshAccount(accountId, want);
  if (!r.ok) { await setListWant(accountId, before); return r; }
  return r.failed ? { ok: false, error: "Some emails did not load." } : r;
}

/* A newly opened popup starts with the usual number of emails again. */
async function popupOpened() {
  if (popupViews() > 1) return true;
  await browser.storage.session.set({ listWant: {} });
  const { perAccount } = await MC.getOptions();
  await withState(async (state) => {
    if (!state) return;
    let cut = false;
    for (const a of state.accounts) {
      if (a.service !== "gmail" || !((a.messages || []).length > perAccount)) continue;
      a.messages = a.messages.slice(0, perAccount);
      a.more = true;
      a.capped = false;
      cut = true;
    }
    if (cut) await saveState(state);
  });
  return true;
}

async function checkAll() {
  if (checking) return checking;
  checking = (async () => {
    const opts = await listOpts(await MC.getOptions());
    const accounts = [];

    if (opts.gmailEnabled) {
      const apiEmails = (await GApi.getAccounts()).filter((e) => !opts.gmailIgnored.includes(e));
      for (const email of apiEmails) accounts.push(await GApi.check(opts, email));
      try {
        const web = await Gmail.checkAll(opts, new Set(apiEmails));
        /* With Google sign-in accounts present, a signed-out web session is not an error. */
        accounts.push(...web.filter((a) => !(apiEmails.length && a.id === "gmail:signed-out")));
      } catch (e) {
        if (!apiEmails.length) accounts.push(Object.assign(Gmail.signedOut(), { error: "Could not reach Gmail." }));
      }
    }

    const abvList = await getAbvAccounts();
    const ctx = { sessions: await sessionGet("abvSessions", {}), tokensChanged: false };
    for (const stored of abvList) {
      accounts.push(await checkAccount(opts, { service: "abv", email: stored.email, stored }, ctx));
    }
    /* Accounts may have been added or removed while we were waiting on the
       network: merge into what is stored now instead of writing the old list back. */
    const nowList = await getAbvAccounts();
    const nowEmails = new Set(nowList.map((a) => a.email));
    const sessionsNow = await sessionGet("abvSessions", {});
    for (const [email, s] of Object.entries(ctx.sessions)) if (nowEmails.has(email)) sessionsNow[email] = s;
    await browser.storage.session.set({ abvSessions: sessionsNow });
    if (ctx.tokensChanged) {
      const fresh = new Map(abvList.map((a) => [a.email, a.refreshToken]));
      await setAbvAccounts(nowList.map((a) => (fresh.has(a.email) ? { email: a.email, refreshToken: fresh.get(a.email) } : a)));
    }
    const stillThere = (acc) => acc.service !== "abv" || nowEmails.has(acc.email);
    for (let i = accounts.length - 1; i >= 0; i--) if (!stillThere(accounts[i])) accounts.splice(i, 1);

    const photos = await sessionGet("photos", {});
    for (const a of accounts) if (photos[a.email]) a.photo = photos[a.email];
    const state = await withState(async (prev) => {
      await dropGone(accounts);
      const next = { checkedAt: Date.now(), accounts };
      await browser.storage.session.set({ state: next });
      await notifyNew(prev, next, opts);
      await updateBadge(next, opts);
      return next;
    });
    findPhotos();
    return state;
  })();
  try { return await checking; } finally { checking = null; }
}

async function getState() {
  return sessionGet("state", null);
}

async function saveState(state) {
  await browser.storage.session.set({ state });
  await updateBadge(state, await MC.getOptions());
}

/* ---------- badge ---------- */

async function newCount(state) {
  const ack = await sessionGet("ack", { keys: [], abv: {} });
  const keys = new Set(ack.keys || []);
  let n = 0;
  for (const a of state.accounts) {
    if (a.error) continue;
    if (a.service === "gmail") {
      const unseen = (a.messages || []).filter((m) => !keys.has(m.key)).length;
      /* Mail beyond the listed ones counts as new only if the total grew. */
      n += unseen;
    } else {
      n += Math.max(0, (a.unread || 0) - ((ack.abv || {})[a.id] || 0));
    }
  }
  return n;
}

async function updateBadge(state, opts) {
  if (!state) return;
  const total = state.accounts.reduce((a, x) => a + (x.error ? 0 : x.unread || 0), 0);
  const hasError = state.accounts.some((x) => x.error);
  const dnd = await dndNow(opts);
  const shown = opts.badgeCountMode === "new" ? await newCount(state) : total;
  let text = "";
  if (shown > 0) text = opts.badgeHideCount ? " " : shown > 999 ? "999+" : String(shown);
  if (!text && hasError) text = "!";
  await browser.action.setBadgeText({ text });
  await browser.action.setBadgeBackgroundColor({ color: dnd ? "#8e8e93" : shown > 0 ? opts.badgeColor : "#737373" });
  if (browser.action.setBadgeTextColor) await browser.action.setBadgeTextColor({ color: "#ffffff" });
  const lines = state.accounts.map((x) => `${x.email}: ${x.error ? x.error : x.unread + " unread"}`);
  if (dnd) lines.push("Do not disturb is on");
  await browser.action.setTitle({ title: lines.length ? "Mail Checker\n" + lines.join("\n") : "Mail Checker: no accounts" });
}

/* ---------- notifications ----------
   New Gmail mail is tracked by message key; ABV by unread count. Seen keys
   live in memory-only storage and hold ids only, never sender or subject. */

async function gmailTabActive() {
  try {
    const tabs = await browser.tabs.query({ active: true, lastFocusedWindow: true, url: "https://mail.google.com/*" });
    if (!tabs.length) return false;
    if (!browser.windows) return true;
    const win = await browser.windows.get(tabs[0].windowId);
    return !!win.focused;
  } catch (e) {
    return false;
  }
}

function notifText(opts, acc, m) {
  const from = opts.senderFirstName ? MC.firstName(m.from) : m.from;
  if (opts.notifyContent === "private") return { title: "New email", message: acc.email };
  if (opts.notifyContent === "sender") return { title: from, message: acc.email };
  return { title: from, message: m.subject + (m.snippet ? "\n" + m.snippet : "") + "\n" + acc.email };
}

/* Older mail that moves up into the list is not new mail. An email counts as new
   when it arrived after the newest one listed so far (with a little slack for
   mail that Gmail delivers out of order). */
const NEW_SLACK_MS = 2 * 60000;
const timeOf = (m) => Date.parse(m.time) || 0;
const newestOf = (acc) => Math.max(0, ...(acc.messages || []).map(timeOf));

/* Remembers mail that is listed for the first time but is not new, so that neither
   a notification nor the "new emails" number on the icon ever counts it. */
async function noteOlder(acc) {
  const top = (await sessionGet("seenTop", {}))[acc.id];
  const seen = await sessionGet("seen", {});
  if (!top || !Array.isArray(seen[acc.id])) return;
  const known = new Set(seen[acc.id]);
  const older = (acc.messages || []).filter((m) => !known.has(m.key) && timeOf(m) && timeOf(m) <= top).map((m) => m.key);
  if (!older.length) return;
  seen[acc.id] = [...known, ...older].slice(-2000);
  const ack = await sessionGet("ack", { keys: [], abv: {} });
  ack.keys = [...(ack.keys || []), ...older].slice(-5000);
  await browser.storage.session.set({ seen, ack });
}

async function notifyNew(prev, state, opts) {
  for (const acc of state.accounts) if (acc.service === "gmail" && !acc.error) await noteOlder(acc);
  const seenTop = await sessionGet("seenTop", {});
  const seen = await sessionGet("seen", {});
  const startup = !prev;
  const before = new Map(((prev && prev.accounts) || []).map((a) => [a.id, a.unread || 0]));
  const toShow = [];
  const toSpeak = [];

  for (const acc of state.accounts) {
    if (acc.error) continue;
    if (acc.service === "gmail") {
      const keys = (acc.messages || []).map((m) => m.key);
      const known = Array.isArray(seen[acc.id]) ? new Set(seen[acc.id]) : null;
      const since = (seenTop[acc.id] || 0) - NEW_SLACK_MS;
      const fresh = known ? (acc.messages || []).filter((m) => !known.has(m.key) && !(timeOf(m) && timeOf(m) < since))
        : opts.notifyOnStartup && startup ? (acc.messages || []).slice() : [];
      fresh.slice(0, opts.notifyMax).forEach((m) => {
        toShow.push(Object.assign({ url: m.url, accountId: acc.id, msgId: m.id }, notifText(opts, acc, m)));
        toSpeak.push(m);
      });
      if (fresh.length > opts.notifyMax) {
        toShow.push({
          url: acc.inboxUrl,
          title: `${fresh.length - opts.notifyMax} more new emails`,
          message: acc.email
        });
      }
      seen[acc.id] = [...new Set([...(known || []), ...keys])].slice(-2000);
      seenTop[acc.id] = Math.max(seenTop[acc.id] || 0, newestOf(acc));
    } else if (acc.service === "abv") {
      const had = before.has(acc.id) ? before.get(acc.id) : startup && opts.notifyOnStartup ? 0 : null;
      if (had === null) continue;
      const diff = acc.unread - had;
      if (diff > 0) {
        toShow.push({
          url: acc.inboxUrl,
          title: `${diff} new email${diff === 1 ? "" : "s"} in ABV`,
          message: opts.notifyContent === "private" ? "New email" : `${acc.email}\n${acc.unread} unread`
        });
        toSpeak.push({ from: "ABV", subject: `${diff} new email${diff === 1 ? "" : "s"}` });
      }
    }
  }
  await browser.storage.session.set({ seen, seenTop });
  if (!toShow.length) return;

  const dnd = await dndNow(opts);
  if (dnd && opts.dndMode === "all") return;
  if (opts.notifyNotWhenGmailActive && await gmailTabActive()) return;

  if (opts.notify) for (const n of toShow) await showNotification(n);
  if (!dnd) {
    Sound.play(opts);
    if (opts.voice) Sound.speak(opts, toSpeak.slice(0, 3).map((m) => spokenLine(opts, m)).join(". "));
  }
}

function spokenLine(opts, m) {
  const from = opts.senderFirstName ? MC.firstName(m.from) : m.from;
  if (opts.notifyContent === "private") return "New email";
  let s = "New email from " + from;
  if (opts.notifyContent === "full") {
    s += ". " + m.subject;
    if (opts.voiceWhat === "sender_subject_snippet" && m.snippet) s += ". " + m.snippet;
  }
  return s;
}

async function showNotification(n) {
  const targets = await sessionGet("notifTargets", {});
  const id = "mc-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
  targets[id] = n.url;
  await browser.notifications.create(id, {
    type: "basic",
    iconUrl: browser.runtime.getURL("icons/icon-96.png"),
    title: MC.cleanText(n.title, 100),
    message: String(n.message).split("\n").map((l) => MC.cleanText(l, 200)).filter(Boolean).join("\n")
  });
  const keys = Object.keys(targets);
  for (const k of keys.slice(0, Math.max(0, keys.length - 40))) delete targets[k];
  await browser.storage.session.set({ notifTargets: targets });
}

browser.notifications.onClicked.addListener(async (id) => {
  const targets = await sessionGet("notifTargets", {});
  const url = targets[id];
  await browser.notifications.clear(id);
  if (url) await openMail(url);
});

/* Reminder while unread mail is waiting. */
async function remind() {
  const opts = await MC.getOptions();
  const state = await getState();
  if (!state || !opts.repeatMin) return;
  const total = state.accounts.reduce((a, x) => a + (x.error ? 0 : x.unread || 0), 0);
  if (!total) return;
  const dnd = await dndNow(opts);
  if (dnd && opts.dndMode === "all") return;
  if (opts.notify) await showNotification({ url: firstInbox(state), title: `${total} unread email${total === 1 ? "" : "s"}`, message: "Reminder" });
  if (!dnd) Sound.play(opts);
}

function firstInbox(state) {
  const acc = (state && state.accounts || []).find((a) => !a.error && a.unread > 0) ||
    (state && state.accounts || []).find((a) => !a.error);
  return acc ? acc.inboxUrl : "https://mail.google.com/mail/";
}

/* ---------- opening mail: reuse an open tab of the same account ---------- */

async function openMail(rawUrl, background) {
  const url = MC.safeMailUrl(rawUrl);
  if (!url) return false;
  const u = new URL(url);
  let patterns;
  let navigate = true;
  if (u.hostname === "mail.google.com") {
    const m = /^\/mail\/u\/(\d{1,2})\//.exec(u.pathname);
    const au = u.searchParams.get("authuser");
    patterns = m ? [`https://mail.google.com/mail/u/${m[1]}/*`] : au ? [] : ["https://mail.google.com/mail/*"];
    if (u.searchParams.get("view") === "cm") patterns = [];
  } else {
    patterns = ["https://home.abv.bg/*", "https://nm.abv.bg/*"];
    navigate = false;
  }
  let tabs = [];
  if (patterns.length) {
    try { tabs = await browser.tabs.query({ url: patterns }); } catch (e) { tabs = []; }
  }
  if (tabs.length) {
    const tab = tabs.find((t) => t.active) || tabs[0];
    await browser.tabs.update(tab.id, navigate && tab.url !== url ? { url, active: !background } : { active: !background });
    if (!background && browser.windows) await browser.windows.update(tab.windowId, { focused: true });
  } else {
    await browser.tabs.create({ url, active: !background });
  }
  return true;
}

/* ---------- actions on email ---------- */

const REMOVES = new Set(["read", "archive", "trash", "spam"]);

async function findAccount(id) {
  const state = await getState();
  const acc = state && state.accounts.find((a) => a.id === id);
  return { state, acc };
}

/* Undo actions put an email back. Only the Gmail API documents them, so
   no-setup accounts can undo "mark as read" and stars only. */
const UNDO_ACTIONS = new Set(["inbox", "untrash", "unspam"]);

/* Why a no-setup action failed, in words. openGmail lets the popup offer
   to do it in Gmail instead. */
const WEB_FAIL = Object.freeze({
  "signed-out": "You're signed out of Gmail in Firefox. Sign in to Gmail, then try again.",
  "no-key": "Gmail no longer hands its action key to add-ons. Turn on Google sign-in in Settings to do this here.",
  refused: "Gmail refused this without Google sign-in. Turn it on in Settings to do this here."
});
function webFail(reason) {
  return { ok: false, error: WEB_FAIL[reason] || WEB_FAIL.refused, openGmail: true };
}

async function doAction(accountId, ids, action, label) {
  if (!["read", "unread", "archive", "trash", "spam", "star", "unstar", "inbox", "untrash", "unspam"].includes(action)) return { ok: false, error: "Unknown action." };
  const opts = await MC.getOptions();
  const { acc } = await findAccount(accountId);
  if (!acc || acc.service !== "gmail" || acc.error) return { ok: false, error: "Account not available." };
  if (UNDO_ACTIONS.has(action) && acc.mode !== "api") return { ok: false, error: "Undo needs Google sign-in for this account." };
  const viewLabel = MC.cleanLabel(label || "");
  const list = (Array.isArray(ids) ? ids : []).filter((x) => typeof x === "string").slice(0, 100);
  let r;
  try {
    r = acc.mode === "api" ? await GApi.action(opts, acc.email, list, action) : await Gmail.action(acc.index, list, action);
  } catch (e) {
    if (e instanceof GApi.NeedsSignIn) return { ok: false, error: "Google sign-in needed." };
    return acc.mode === "api" ? { ok: false, error: "Gmail did not accept that." } : webFail("refused");
  }
  if (!r.ok) return acc.mode === "api" ? { ok: false, error: "Gmail did not accept that." } : webFail(r.reason);

  if (acc.mode === "web" && REMOVES.has(action)) {
    /* Gmail does not document these requests, so confirm they worked. */
    const ok = await verifyGone(opts, acc, list, viewLabel);
    if (!ok) return webFail("refused");
  }

  const set = new Set(list);
  if (REMOVES.has(action)) noteGone(acc, list);
  else {
    if (UNDO_ACTIONS.has(action) || action === "unread") for (const id of list) gone.delete(accountId + "|" + id);
    noteChange(accountId);
  }
  /* The list may have been refilled while Gmail was answering, so change the latest one. */
  await withState(async (now) => {
    const cur = now && now.accounts.find((a) => a.id === accountId);
    if (!cur || !Array.isArray(cur.messages)) return;
    if (REMOVES.has(action)) {
      const before = cur.messages.length;
      cur.messages = cur.messages.filter((m) => !set.has(m.id));
      cur.unread = Math.max(0, cur.unread - (before - cur.messages.length));
      if (cur.messages.length < before) refillSoon(cur);
    } else if (action === "star" || action === "unstar") {
      cur.messages.forEach((m) => { if (set.has(m.id)) m.starred = action === "star"; });
    }
    await saveState(now);
  });
  if (UNDO_ACTIONS.has(action) || action === "unread") idle().then(checkAll);
  return { ok: true };
}

async function verifyGone(opts, acc, ids, label) {
  opts = Object.assign({}, opts, { listWant: { [acc.id]: MC.MORE_MAX } });  /* look at the whole feed */
  for (const wait of [700, 2000]) {
    await new Promise((res) => setTimeout(res, wait));
    try {
      const fresh = await Gmail.checkSlot(acc.index, opts, null, label ? [label] : null);
      if (fresh && fresh.email === acc.email) {
        const still = new Set(fresh.messages.map((m) => m.id));
        if (!ids.some((id) => still.has(id))) return true;
      }
    } catch (e) { /* try again */ }
  }
  return false;
}

async function readThread(accountId, id) {
  const opts = await MC.getOptions();
  const { acc } = await findAccount(accountId);
  if (!acc || acc.service !== "gmail") return { ok: false, error: "Account not available." };
  try {
    const r = acc.mode === "api" ? await GApi.readThread(opts, acc.email, id) : await Gmail.readThread(acc.index, id);
    if (!r.ok) {
      return { ok: false, error: r.reason === "signed-out" ? WEB_FAIL["signed-out"] : "Gmail would not show this email here. Open it in Gmail instead." };
    }
    return r;
  } catch (e) {
    return { ok: false, error: e instanceof GApi.NeedsSignIn ? "Google sign-in needed." : "Could not load this email here." };
  }
}

/* ---------- unsubscribe ----------
   The popup names the way (see MC.unsubWay); every target is checked again
   here, the popup's word is not trusted.
   "web" and "compose" open a tab at once: the person finishes there.
   "post" and "mail" cannot be taken back once sent, so they wait a few seconds
   for Undo. The wait runs here, so closing the popup neither loses the request
   nor sends it twice. */

const UNSUB_WAIT_MS = 6000;
const UNSUB_MAX = 300;
const unsubPending = new Map(); /* key -> { key, mid, accountId, name, until, timer, result, finish } */

const unsubKey = (accountId, mid) => accountId + "|" + mid;

/* Emails already unsubscribed from: only account, email number and time. */
async function getUnsubDone() {
  const { unsubDone } = await browser.storage.local.get("unsubDone");
  return Array.isArray(unsubDone) ? unsubDone.filter((x) => x && typeof x.accountId === "string" && typeof x.mid === "string") : [];
}

async function unsubState() {
  return {
    done: (await getUnsubDone()).map((x) => unsubKey(x.accountId, x.mid)),
    pending: [...unsubPending.values()].map((p) => ({ key: p.key, name: p.name, until: p.until }))
  };
}

function checkedMailto(v) {
  const m = v && typeof v === "object" ? v : {};
  return MC.parseMailto("mailto:" + encodeURIComponent(String(m.to || "")) +
    "?subject=" + encodeURIComponent(String(m.subject || "")) +
    "&body=" + encodeURIComponent(String(m.body || "")));
}

async function unsubscribe(msg) {
  const accountId = str(msg.accountId);
  const how = str(msg.how, 10);
  const { acc } = await findAccount(accountId);
  if (!acc || acc.service !== "gmail") return { ok: false, error: "Account not available." };
  const t = msg.target && typeof msg.target === "object" ? msg.target : {};
  const url = MC.safeWebUrl(typeof t.https === "string" ? t.https : "");
  const mail = checkedMailto(t.mailto);

  if (how === "web") {
    if (!url) return { ok: false, error: "That unsubscribe link is not safe to open." };
    await browser.tabs.create({ url, active: false });
    return { ok: true, how };
  }
  if (how === "compose" && acc.mode === "web") {
    if (!mail) return { ok: false, error: "That unsubscribe address is not valid." };
    await openMail(Gmail.composeUrl(acc.index, { to: mail.to, su: mail.subject || "Unsubscribe", body: mail.body || "Unsubscribe" }), false);
    return { ok: true, how };
  }
  if (how !== "post" && how !== "mail") return { ok: false, error: "Unknown way to unsubscribe." };
  if (acc.mode !== "api") return { ok: false, error: "This needs Google sign-in for this account." };
  if (how === "post" && !url) return { ok: false, error: "That unsubscribe link is not safe to open." };
  if (how === "mail" && !mail) return { ok: false, error: "That unsubscribe address is not valid." };
  const mid = str(msg.mid, 40);
  if (!GApi.ID.test(mid)) return { ok: false, error: "Unknown email." };

  const key = unsubKey(accountId, mid);
  if ((await getUnsubDone()).some((x) => unsubKey(x.accountId, x.mid) === key)) return { ok: true, done: true, key };
  /* No await between this check and the set below: a double press can't start two. */
  const running = unsubPending.get(key);
  if (running) return { ok: true, key, until: running.until };
  const p = { key, mid, accountId, name: MC.cleanText(str(msg.name, 200), 80), until: Date.now() + UNSUB_WAIT_MS };
  p.result = new Promise((resolve) => { p.finish = resolve; });
  p.timer = setTimeout(async () => {
    p.timer = 0;
    let r;
    try { r = await unsubSend(acc, how, url, mail); } catch (e) { r = { ok: false, error: "Could not unsubscribe." }; }
    if (r.ok) await rememberUnsub(accountId, mid);
    unsubPending.delete(key);
    p.finish(r);
    if (!r.ok && !popupOpen()) {
      await showNotification({ url: acc.inboxUrl, title: "Not unsubscribed" + (p.name ? " from " + p.name : ""), message: r.error }).catch(() => {});
    }
  }, UNSUB_WAIT_MS);
  unsubPending.set(key, p);
  return { ok: true, key, until: p.until };
}

function unsubResult(key) {
  const p = unsubPending.get(key);
  return p ? p.result : Promise.resolve(null);
}

/* Undo works until the moment the request goes out. */
function unsubUndo(key) {
  const p = unsubPending.get(key);
  if (!p || !p.timer) return { ok: false };
  clearTimeout(p.timer);
  unsubPending.delete(key);
  p.finish({ ok: false, cancelled: true });
  return { ok: true };
}

async function rememberUnsub(accountId, mid) {
  const list = await getUnsubDone();
  list.push({ accountId, mid, at: Date.now() });
  await browser.storage.local.set({ unsubDone: list.slice(-UNSUB_MAX) });
}

function popupViews() {
  try {
    return browser.extension.getViews().filter((w) => w.location.pathname === "/popup.html").length;
  } catch (e) { return 0; }
}
const popupOpen = () => popupViews() > 0;

async function unsubSend(acc, how, url, mail) {
  if (how === "post" && await postUnsubscribe(url)) return { ok: true, how };
  if (mail) {
    try {
      await GApi.send(await MC.getOptions(), acc.email, { to: mail.to, subject: mail.subject || "Unsubscribe", body: mail.body || "Unsubscribe" });
      return { ok: true, how: "mail" };
    } catch (e) {
      return { ok: false, page: !!url, error: e instanceof GApi.NeedsSignIn ? "Google sign-in needed." : "Gmail did not send the unsubscribe email." };
    }
  }
  return { ok: false, page: true, error: "The sender's server did not answer." };
}

/* RFC 8058 one-click: a fixed text sent to the https address the sender put
   in the email's List-Unsubscribe header. This is the only request the add-on
   makes to anyone but Google and ABV, and only after a press. It carries no
   cookies, no referrer and no add-on id (Firefox sends "Origin: null").
   "no-cors" needs no extra permission and also means the answer can't be read:
   true = the server was reached, not that it agreed. A redirect to plain http
   is stopped by the add-on's security policy. */
async function postUnsubscribe(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), MC.FETCH_TIMEOUT_MS);
  try {
    await fetch(url, {
      method: "POST",
      mode: "no-cors",
      credentials: "omit",
      cache: "no-store",
      redirect: "follow",
      referrerPolicy: "no-referrer",
      signal: ctrl.signal,
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "List-Unsubscribe=One-Click"
    });
    return true;
  } catch (e) {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function sendMail(accountId, draft) {
  const opts = await MC.getOptions();
  const { acc } = await findAccount(accountId);
  if (!acc || acc.mode !== "api") return { ok: false, error: "Sending from the popup needs Google sign-in for this account." };
  if (!draft || typeof draft !== "object") return { ok: false, error: "Nothing to send." };
  const clean = {
    to: MC.cleanText(String(draft.to || ""), 4000),
    cc: MC.cleanText(String(draft.cc || ""), 4000),
    subject: MC.cleanText(String(draft.subject || ""), 300),
    body: MC.cleanMultiline(String(draft.body || ""), 200000),
    threadId: typeof draft.threadId === "string" ? draft.threadId : "",
    inReplyTo: MC.cleanText(String(draft.inReplyTo || ""), 300),
    references: MC.cleanText(String(draft.references || ""), 2000)
  };
  try {
    await GApi.send(opts, acc.email, clean);
  } catch (e) {
    return { ok: false, error: e instanceof GApi.NeedsSignIn ? "Google sign-in needed." : MC.cleanText(String(e.message || "Could not send."), 160) };
  }
  if (draft.thenAction && clean.threadId && ["archive", "trash"].includes(draft.thenAction)) {
    await doAction(accountId, [clean.threadId], draft.thenAction);
  }
  return { ok: true };
}

async function markAllRead(accountId) {
  const opts = await MC.getOptions();
  const { acc } = await findAccount(accountId);
  if (!acc || acc.service !== "gmail" || acc.error) return { ok: false, error: "Account not available." };
  try {
    if (acc.mode === "api") {
      await GApi.markAllRead(opts, acc.email);
    } else {
      const ids = acc.messages.map((m) => m.id);
      const r = await Gmail.action(acc.index, ids, "read");
      if (!r.ok) return webFail(r.reason);
      /* Gmail does not document this request, so confirm it worked. */
      if (ids.length && !(await verifyGone(opts, acc, ids, ""))) return webFail("refused");
    }
  } catch (e) {
    if (e instanceof GApi.NeedsSignIn) return { ok: false, error: "Google sign-in needed." };
    return acc.mode === "api" ? { ok: false, error: "Gmail did not accept that." } : webFail("refused");
  }
  noteGone(acc, acc.messages.map((m) => m.id));
  noteChange(accountId);
  await withState(async (state) => {
    const cur = state && state.accounts.find((a) => a.id === accountId);
    if (!cur) return;
    cur.unread = cur.mode === "api" ? 0 : Math.max(0, cur.unread - acc.messages.length);
    cur.messages = [];
    cur.more = false;
    await saveState(state);
  });
  idle().then(checkAll);
  return { ok: true };
}

/* ---------- do not disturb ---------- */

async function setDnd(minutes) {
  let until = 0;
  if (minutes === -1) until = -1;
  else if (minutes === "tomorrow") {
    const t = new Date();
    t.setDate(t.getDate() + 1);
    t.setHours(8, 0, 0, 0);
    until = t.getTime();
  } else if (typeof minutes === "number" && minutes > 0 && minutes <= 7 * 24 * 60) {
    until = Date.now() + minutes * 60000;
  }
  await browser.storage.local.set({ dndUntil: until });
  await browser.alarms.clear(DND_END);
  if (until > 0) browser.alarms.create(DND_END, { when: until + 1000 });
  const state = await getState();
  await updateBadge(state, await MC.getOptions());
  return { ok: true, until };
}

/* ---------- toolbar click, menus, keyboard ---------- */

async function applyClickAction(opts) {
  await browser.action.setPopup({ popup: opts.clickAction === "gmail" ? "" : "popup.html" });
}

browser.action.onClicked.addListener(async () => {
  /* Only fires when the toolbar button is set to open Gmail. */
  await openMail(firstInbox(await getState()));
  checkAll();
});

function buildMenus() {
  if (!browser.menus) return;
  browser.menus.removeAll().then(() => {
    const c = ["action"];
    browser.menus.create({ id: "check", title: "Check now", contexts: c });
    browser.menus.create({ id: "dnd", title: "Do not disturb", contexts: c });
    browser.menus.create({ id: "dnd-30", parentId: "dnd", title: "For 30 minutes", contexts: c });
    browser.menus.create({ id: "dnd-60", parentId: "dnd", title: "For 1 hour", contexts: c });
    browser.menus.create({ id: "dnd-120", parentId: "dnd", title: "For 2 hours", contexts: c });
    browser.menus.create({ id: "dnd-tomorrow", parentId: "dnd", title: "Until tomorrow, 8:00", contexts: c });
    browser.menus.create({ id: "dnd-forever", parentId: "dnd", title: "Until I turn it off", contexts: c });
    browser.menus.create({ id: "dnd-off", parentId: "dnd", title: "Turn off", contexts: c });
    browser.menus.create({ id: "open-gmail", title: "Open Gmail", contexts: c });
    browser.menus.create({ id: "compose", title: "Write an email in Gmail", contexts: c });
  });
}

if (browser.menus) browser.menus.onClicked.addListener(async (info) => {
  switch (info.menuItemId) {
    case "check": checkAll(); break;
    case "dnd-30": setDnd(30); break;
    case "dnd-60": setDnd(60); break;
    case "dnd-120": setDnd(120); break;
    case "dnd-tomorrow": setDnd("tomorrow"); break;
    case "dnd-forever": setDnd(-1); break;
    case "dnd-off": setDnd(0); break;
    case "open-gmail": openMail(firstInbox(await getState())); break;
    case "compose": openMail(Gmail.composeUrl(0)); break;
    default: break;
  }
});

if (browser.commands) browser.commands.onCommand.addListener(async (name) => {
  if (name === "check-now") checkAll();
  else if (name === "open-gmail") openMail(firstInbox(await getState()));
  else if (name === "toggle-dnd") {
    const opts = await MC.getOptions();
    setDnd(await dndNow(opts) ? 0 : -1);
  }
});

/* ---------- scheduling ---------- */

async function schedule() {
  const opts = await MC.getOptions();
  await browser.alarms.clear(ALARM);
  browser.alarms.create(ALARM, { delayInMinutes: opts.intervalMin, periodInMinutes: opts.intervalMin });
  await browser.alarms.clear(REMIND);
  if (opts.repeatMin) browser.alarms.create(REMIND, { delayInMinutes: opts.repeatMin, periodInMinutes: opts.repeatMin });
  await applyClickAction(opts);
}

browser.alarms.onAlarm.addListener(async (a) => {
  if (a.name === ALARM) checkAll();
  else if (a.name === REMIND) remind();
  else if (a.name === SNOOZE) wakeSnoozed();
  else if (a.name === DND_END) {
    if ((await getDndUntil()) > 0 && (await getDndUntil()) <= Date.now()) await browser.storage.local.set({ dndUntil: 0 });
    updateBadge(await getState(), await MC.getOptions());
  }
});

async function start() {
  buildMenus();
  MC.shareClientIdToSync().catch(() => {});
  await schedule();
  await scheduleSnooze();
  checkAll();
}
browser.runtime.onInstalled.addListener(start);
browser.runtime.onStartup.addListener(start);
browser.storage.onChanged.addListener((changes, area) => {
  if (area === "sync") {
    if (changes[MC.SYNC_KEY]) MC.adoptSyncedClientId(changes[MC.SYNC_KEY].newValue).catch(() => {});
    return;
  }
  if (area !== "local" || !changes.options) return;
  schedule();
  /* Only re-check mail when a setting that changes what is checked moved. */
  const a = changes.options.oldValue || {};
  const b = changes.options.newValue || {};
  const keys = ["gmailEnabled", "gmailMaxAccounts", "gmailIgnored", "gmailLabels", "perAccount", "abvExcludeSpam", "abvExcludeTrash", "apiClientId"];
  if (keys.some((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]))) checkAll();
  else getState().then(async (st) => updateBadge(st, await MC.getOptions()));
});

/* ---------- messages from our own pages only ---------- */

function fromOwnPage(sender) {
  return sender && sender.id === browser.runtime.id &&
    typeof sender.url === "string" && sender.url.startsWith(browser.runtime.getURL(""));
}

const str = (v, max) => (typeof v === "string" ? v.slice(0, max || 500) : "");

browser.runtime.onMessage.addListener((msg, sender) => {
  if (!fromOwnPage(sender) || !msg || typeof msg.type !== "string") return undefined;
  switch (msg.type) {
    case "check": return checkAll();
    case "getState": return getState();
    case "open": return openMail(str(msg.url, 2000), msg.background === true);
    case "action": return doAction(str(msg.accountId), msg.ids, str(msg.action, 20), str(msg.label, 100));
    case "addGoogleAccount": return openGoogleAddAccount();
    case "view": return viewLabel(str(msg.accountId), str(msg.label, 100), Number(msg.want));
    case "more": return showMore(str(msg.accountId));
    case "opened": return popupOpened();
    case "snooze": return snooze(str(msg.accountId), str(msg.id, 40), Number(msg.until));
    case "unsnooze": return unsnooze(str(msg.accountId), str(msg.id, 40));
    case "snoozed": return snoozedList();
    case "read": return readThread(str(msg.accountId), str(msg.id, 40));
    case "send": return sendMail(str(msg.accountId), msg.draft);
    case "unsubscribe": return unsubscribe(msg);
    case "unsubState": return unsubState();
    case "unsubResult": return unsubResult(str(msg.key));
    case "unsubUndo": return Promise.resolve(unsubUndo(str(msg.key)));
    case "markAllRead": return markAllRead(str(msg.accountId));
    case "ack": return ackSeen();
    case "dnd": return setDnd(msg.minutes === "tomorrow" ? "tomorrow" : Number(msg.minutes));
    case "dndState": return dndState();
    case "speak": return MC.getOptions().then((o) => { Sound.speak(o, str(msg.text, 20000)); return true; });
    case "stopSpeaking": Sound.stop(); return Promise.resolve(true);
    case "testSound": return MC.getOptions().then((o) => Sound.play(Object.assign(o, { sound: MC.SOUNDS.includes(msg.sound) ? msg.sound : o.sound }), true));
    case "abvList": return getAbvAccounts().then((l) => l.map((a) => a.email));
    case "abvCaptcha": return Abv.captchaImage();
    case "abvSignIn": return abvSignIn(msg);
    case "abvRemove": return abvRemove(MC.cleanEmail(msg.email));
    case "apiList": return GApi.getAccounts();
    case "apiRedirect": return Promise.resolve(browser.identity ? GApi.redirectUrl() : "");
    case "apiAdd": return apiAdd();
    case "apiReconnect": return apiReconnect(MC.cleanEmail(msg.email));
    case "apiSignInFromPopup": return apiSignInFromPopup(MC.cleanEmail(msg.email), !!msg.quiet);
    case "apiRemove": return idle().then(() => GApi.removeAccount(MC.cleanEmail(msg.email))).then(() => { checkAll(); return { ok: true }; });
    default: return undefined;
  }
});

async function ackSeen() {
  const state = await getState();
  if (!state) return true;
  const keys = [];
  const abv = {};
  for (const a of state.accounts) {
    (a.messages || []).forEach((m) => keys.push(m.key));
    if (a.service === "abv") abv[a.id] = a.unread || 0;
  }
  await browser.storage.session.set({ ack: { keys: keys.slice(-5000), abv } });
  await updateBadge(state, await MC.getOptions());
  return true;
}

async function dndState() {
  const opts = await MC.getOptions();
  const until = await getDndUntil();
  return { active: MC.dndActive(opts, until), until, scheduled: opts.dndScheduleOn };
}

async function apiAdd() {
  const opts = await MC.getOptions();
  try {
    const email = await GApi.addAccount(opts.apiClientId);
    idle().then(checkAll);  /* a check already running does not know this account */
    return { ok: true, email };
  } catch (e) {
    return { ok: false, error: MC.cleanText(String(e && e.message || "Sign-in was cancelled."), 200) };
  }
}

async function apiReconnect(email) {
  const opts = await MC.getOptions();
  try {
    await GApi.reconnect(opts.apiClientId, email);
    checkAll();
    return { ok: true };
  } catch (e) {
    return { ok: false, error: MC.cleanText(String(e && e.message || "Sign-in was cancelled."), 200) };
  }
}

/* The popup's "Sign in with Google" button. The popup usually closes when Google's
   window opens, so a failure is also shown as a notification (not for the sidebar,
   which stays open and shows it itself, and not when the person closed the window). */
async function apiSignInFromPopup(email, quiet) {
  if (!email || !(await GApi.getAccounts()).includes(email)) return { ok: false, error: "This account is not set up for Google sign-in." };
  const opts = await MC.getOptions();
  if (!MC.cleanClientId(opts.apiClientId)) return { ok: false, needsSettings: true };
  const r = await apiReconnect(email);
  if (!r.ok && !quiet && !/cancel|denied|closed/i.test(r.error || "")) {
    try {
      await browser.notifications.create("mc-signin-" + Date.now().toString(36), {
        type: "basic",
        iconUrl: browser.runtime.getURL("icons/icon-96.png"),
        title: MC.cleanText("Google sign-in did not finish for " + email, 100),
        message: MC.cleanText(r.error || "Try Sign in with Google again.", 200)
      });
    } catch (e) { /* notifications may be blocked */ }
  }
  return r;
}

async function idle() {
  if (checking) { try { await checking; } catch (e) { /* ignore */ } }
}

async function abvSignIn(msg) {
  await idle();
  const email = MC.cleanEmail(msg.email);
  const password = typeof msg.password === "string" ? msg.password : "";
  const captcha = typeof msg.captcha === "string" ? msg.captcha.slice(0, 32) : "";
  if (!email || !password || password.length > 256) return { ok: false, error: "Enter your full ABV address and password." };
  const r = await Abv.signIn(email, password, captcha);
  if (!r.ok) return { ok: false, error: r.error, captcha: !!r.captcha };
  const list = (await getAbvAccounts()).filter((a) => a.email !== email);
  list.push({ email, refreshToken: r.refreshToken });
  await setAbvAccounts(list);
  const sessions = await sessionGet("abvSessions", {});
  sessions[email] = { accessToken: r.accessToken, expiresAt: r.expiresAt };
  await browser.storage.session.set({ abvSessions: sessions });
  checkAll();
  return { ok: true, email };
}

async function abvRemove(email) {
  await idle();
  const list = (await getAbvAccounts()).filter((a) => a.email !== email);
  await setAbvAccounts(list);
  const sessions = await sessionGet("abvSessions", {});
  delete sessions[email];
  await browser.storage.session.set({ abvSessions: sessions });
  await checkAll();
  return { ok: true };
}

/* ---------- one label on demand (the popup's label switcher) ---------- */

async function viewLabel(accountId, rawLabel, want) {
  const label = MC.cleanLabel(rawLabel);
  if (!label) return { ok: false, error: "Unknown label." };
  const opts = await listOpts(await MC.getOptions());
  const { acc } = await findAccount(accountId);
  if (!acc || acc.service !== "gmail" || acc.error) return { ok: false, error: "Account not available." };
  opts.listWant = Number.isFinite(want) ? { [accountId]: want } : {};
  try {
    const r = await fetchList(opts, acc, [label]);
    if (!r) return { ok: false, error: "Could not load that label." };
    if (r.error) return { ok: false, error: r.error };
    await dropGone([r]);
    return { ok: true, account: r };
  } catch (e) {
    return { ok: false, error: "Could not load that label." };
  }
}

/* ---------- snooze ----------
   Snooze is kept in this add-on: the email is hidden from the popup and the
   count until the chosen time, then it comes back with a notification. Gmail
   itself is not changed. Only account, thread id and time are stored on disk;
   sender and subject are kept in memory for the Snoozed list. */

const SNOOZE_MAX = 200;

async function getSnoozed() {
  const { snoozed } = await browser.storage.local.get("snoozed");
  return Array.isArray(snoozed) ? snoozed.filter((s) => s && typeof s.accountId === "string" &&
    typeof s.id === "string" && Number.isFinite(s.until)) : [];
}

async function hideSnoozed(accounts) {
  const list = await getSnoozed();
  if (!list.length) return;
  const now = Date.now();
  const hidden = new Set(list.filter((s) => s.until > now).map((s) => s.accountId + "|" + s.id));
  for (const acc of accounts) {
    if (acc.service !== "gmail" || !Array.isArray(acc.messages)) continue;
    const before = acc.messages.length;
    acc.messages = acc.messages.filter((m) => !hidden.has(acc.id + "|" + m.id));
    acc.unread = Math.max(0, (acc.unread || 0) - (before - acc.messages.length));
  }
}

async function scheduleSnooze() {
  await browser.alarms.clear(SNOOZE);
  const list = await getSnoozed();
  if (!list.length) return;
  const next = Math.min(...list.map((s) => s.until));
  browser.alarms.create(SNOOZE, { when: Math.max(Date.now() + 1000, next) });
}

async function snooze(accountId, id, until) {
  if (!/^[0-9a-f]{8,24}$/.test(id)) return { ok: false, error: "Unknown email." };
  if (!Number.isFinite(until) || until < Date.now() + 60000 || until > Date.now() + 366 * 86400000) return { ok: false, error: "Pick a time in the future." };
  const { acc } = await findAccount(accountId);
  if (!acc || acc.service !== "gmail") return { ok: false, error: "Account not available." };
  const list = (await getSnoozed()).filter((s) => !(s.accountId === accountId && s.id === id));
  list.push({ accountId, id, until: Math.round(until) });
  list.sort((a, b) => a.until - b.until);
  await browser.storage.local.set({ snoozed: list.slice(0, SNOOZE_MAX) });
  const m = (acc.messages || []).find((x) => x.id === id);
  if (m) {
    const info = await sessionGet("snoozeInfo", {});
    info[accountId + "|" + id] = { from: m.from, subject: m.subject, snippet: m.snippet, time: m.time, url: m.url };
    await browser.storage.session.set({ snoozeInfo: info });
  }
  await withState(async (state) => {
    if (!state) return;
    await hideSnoozed(state.accounts);
    await saveState(state);
    refillSoon(state.accounts.find((a) => a.id === accountId));
  });
  await scheduleSnooze();
  return { ok: true };
}

async function unsnooze(accountId, id) {
  const list = await getSnoozed();
  const rest = list.filter((s) => !(s.accountId === accountId && s.id === id));
  await browser.storage.local.set({ snoozed: rest });
  await scheduleSnooze();
  noteChange(accountId);
  await idle();
  await checkAll();
  return { ok: true };
}

async function snoozedList() {
  const list = await getSnoozed();
  const info = await sessionGet("snoozeInfo", {});
  const state = await getState();
  const emails = new Map(((state && state.accounts) || []).map((a) => [a.id, a.email]));
  return list.map((s) => Object.assign({ accountId: s.accountId, id: s.id, until: s.until, email: emails.get(s.accountId) || "" },
    info[s.accountId + "|" + s.id] || {}));
}

async function wakeSnoozed() {
  const list = await getSnoozed();
  const now = Date.now();
  const due = list.filter((s) => s.until <= now);
  await browser.storage.local.set({ snoozed: list.filter((s) => s.until > now) });
  await scheduleSnooze();
  if (!due.length) return;
  const state = await checkAll();
  const opts = await MC.getOptions();
  const dnd = await dndNow(opts);
  if (dnd && opts.dndMode === "all") return;
  for (const s of due.slice(0, opts.notifyMax)) {
    const acc = state.accounts.find((a) => a.id === s.accountId);
    const m = acc && (acc.messages || []).find((x) => x.id === s.id);
    if (!m || !opts.notify) continue;
    const t = notifText(opts, acc, m);
    await showNotification(Object.assign({ url: m.url, accountId: acc.id, msgId: m.id }, t, { title: "Back from snooze: " + t.title }));
  }
}

/* ---------- account photos (best effort, once per Firefox session) ---------- */

let findingPhotos = false;
async function findPhotos() {
  if (findingPhotos) return;
  findingPhotos = true;
  try {
    const photos = await sessionGet("photos", {});
    let changed = false;
    for (const [email, index] of Object.entries(Gmail.lastSlots)) {
      if (email in photos) continue;
      let photo = "";
      try { photo = (await Gmail.getKeys(index)).photo || ""; } catch (e) { photo = ""; }
      photos[email] = Gmail.PHOTO.test(photo) ? photo : "";
      changed = true;
    }
    if (!changed) return;
    await browser.storage.session.set({ photos });
    await withState(async (state) => {
      if (!state) return;
      for (const a of state.accounts) if (photos[a.email]) a.photo = photos[a.email];
      await browser.storage.session.set({ state });
    });
  } finally {
    findingPhotos = false;
  }
}

/* Google's own "add another account" page, then back to Gmail. A fixed address. */
async function openGoogleAddAccount() {
  await browser.tabs.create({ url: "https://accounts.google.com/AddSession?continue=" + encodeURIComponent("https://mail.google.com/mail/") + "&service=mail" });
  return true;
}
