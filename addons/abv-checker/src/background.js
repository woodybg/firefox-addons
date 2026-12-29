"use strict";
/* global MC, Abv, Sound */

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

/* ---------- how much is listed ----------
   Each account lists its newest few unread emails. "Show more" makes the list
   longer for as long as the popup stays open. listWant: account id -> { want, pages } */

function popupViews() {
  try {
    return browser.extension.getViews().filter((w) => w.location.pathname === "/popup.html").length;
  } catch (e) { return 0; }
}

async function hiddenIds(accountId) {
  const now = Date.now();
  return (await getSnoozed()).filter((s) => s.accountId === accountId && s.until > now).map((s) => s.id);
}

async function showMore(accountId) {
  const { acc, stored } = await findAccount(accountId);
  if (!acc || acc.error || !Array.isArray(acc.messages)) return { ok: false, error: "Account not available." };
  await idle();
  const inbox = (acc.folders || []).find((f) => f.id === acc.inboxFid);
  const want = Math.min(MC.MORE_MAX, acc.messages.length + MC.MORE_STEP);
  const readIds = async () => (await sessionGet("abvReadIds", {}))[acc.email] || [];
  const ask = { count: inbox ? inbox.unread : 0, want, pages: Abv.PAGES_MAX, readIds: await readIds(), hidden: await hiddenIds(accountId) };
  let res;
  try {
    res = await withAccess(stored, (token) => Abv.unreadList(token, acc.inboxFid, ask));
  } catch (e) {
    res = null;
  }
  if (!res || res.error || !Array.isArray(res.messages)) return { ok: false, error: (res && res.error) || "Could not reach ABV." };
  const state = await getState();
  const cur = state && state.accounts.find((a) => a.id === accountId);
  if (!cur || cur.error) return { ok: false, error: "Account not available." };
  if (res.failed && res.messages.length <= cur.messages.length) return { ok: false, error: "Could not reach ABV." };
  const read = new Set(await readIds());
  cur.messages = res.messages.filter((m) => !read.has(m.id));
  cur.left = res.left;
  cur.more = res.more;
  await noteOlder(cur);
  await saveState(state);
  const w = await sessionGet("listWant", {});
  w[accountId] = { want, pages: Abv.PAGES_MAX };
  await browser.storage.session.set({ listWant: w });
  return res.failed ? { ok: false, error: "Some emails did not load." } : { ok: true };
}

/* A newly opened popup starts with the usual number of emails again. */
async function popupOpened() {
  if (popupViews() > 1) return true;
  await browser.storage.session.set({ listWant: {} });
  const { perAccount } = await MC.getOptions();
  const state = await getState();
  let cut = false;
  for (const a of (state && state.accounts) || []) {
    const extra = (a.messages || []).length - perAccount;
    if (!(extra > 0)) continue;
    a.messages = a.messages.slice(0, perAccount);
    a.left = (a.left || 0) + extra;
    a.more = true;
    cut = true;
  }
  if (cut) await saveState(state);
  return true;
}

/* ---------- checking ---------- */

async function checkAccount(opts, acc, ctx) {
  if (acc.service === "abv") {
    let r;
    try {
      r = await Abv.check(acc.stored, ctx.sessions[acc.email], Object.assign({}, opts, { readIds: (ctx.readIds || {})[acc.email] || [], hidden: await hiddenIds("abv:" + acc.email) }, (ctx.listWant || {})["abv:" + acc.email]));
    } catch (e) {
      r = { service: "abv", id: "abv:" + acc.email, email: acc.email, unread: 0, messages: [], folders: [], can: {}, inboxUrl: Abv.INBOX_URL, error: "Could not reach ABV." };
    }
    if (r.accessToken) ctx.sessions[acc.email] = { accessToken: r.accessToken, expiresAt: r.expiresAt };
    if (r.newTokens && r.newTokens.refreshToken !== acc.stored.refreshToken) {
      acc.stored.refreshToken = r.newTokens.refreshToken;
      ctx.tokensChanged = true;
    }
    /* Opened emails are remembered only while ABV still lists them. */
    if (ctx.readIds && Array.isArray(r.readIdsSeen)) ctx.readIds[acc.email] = r.readIdsSeen;
    delete r.readIdsSeen;
    /* Tokens never go into the state the popup reads. */
    delete r.newTokens;
    delete r.accessToken;
    delete r.expiresAt;
    return r;
  }
  return null;
}

async function checkAll() {
  if (checking) return checking;
  checking = (async () => {
    const opts = await MC.getOptions();
    const accounts = [];

    const abvList = await getAbvAccounts();
    const readBefore = await sessionGet("abvReadIds", {});
    const ctx = { sessions: await sessionGet("abvSessions", {}), tokensChanged: false, readIds: Object.assign({}, readBefore), listWant: popupViews() ? await sessionGet("listWant", {}) : {} };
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
    /* Keep ids opened while this check was running. */
    const readNow = await sessionGet("abvReadIds", {});
    for (const [email, ids] of Object.entries(readNow)) {
      const added = (ids || []).filter((id) => !(readBefore[email] || []).includes(id));
      if (!added.length) continue;
      ctx.readIds[email] = [...new Set([...(ctx.readIds[email] || []), ...added])];
      /* ...and don't list them again: they were still unread when this check asked. */
      const a = accounts.find((x) => x.email === email && Array.isArray(x.messages));
      if (a) for (const id of added) dropMessage(a, id);
    }
    for (const email of Object.keys(ctx.readIds)) if (!nowEmails.has(email)) delete ctx.readIds[email];
    await browser.storage.session.set({ abvReadIds: ctx.readIds });
    if (ctx.tokensChanged) {
      const fresh = new Map(abvList.map((a) => [a.email, a.refreshToken]));
      await setAbvAccounts(nowList.map((a) => (fresh.has(a.email) ? { email: a.email, refreshToken: fresh.get(a.email) } : a)));
    }
    const stillThere = (acc) => nowEmails.has(acc.email);
    for (let i = accounts.length - 1; i >= 0; i--) if (!stillThere(accounts[i])) accounts.splice(i, 1);

    await hideSnoozed(accounts);
    const prev = await sessionGet("state", null);
    const state = { checkedAt: Date.now(), accounts };
    await browser.storage.session.set({ state });
    await notifyNew(prev, state, opts);
    await updateBadge(state, opts);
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
  const ack = await sessionGet("ack", { keys: [], counts: {} });
  const keys = new Set(ack.keys || []);
  let n = 0;
  for (const a of state.accounts) {
    if (a.error) continue;
    if (a.can && a.can.list) n += (a.messages || []).filter((m) => !keys.has(m.key)).length;
    else n += Math.max(0, (a.unread || 0) - ((ack.counts || {})[a.id] || 0));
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
  await browser.action.setTitle({ title: lines.length ? "ABV Checker\n" + lines.join("\n") : "ABV Checker: no accounts" });
}

/* ---------- notifications ----------
   New mail is tracked by message key when ABV gives the list of emails, and
   by unread count when it does not. Seen keys live in memory-only storage and
   hold ids only, never sender or subject. */

async function abvTabActive() {
  try {
    const tabs = await browser.tabs.query({ active: true, lastFocusedWindow: true, url: ["https://*.abv.bg/*"] });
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
   mail that arrives out of order). */
const NEW_SLACK_MS = 2 * 60000;
const newestOf = (acc) => Math.max(0, ...(acc.messages || []).map((m) => Number(m.time) || 0));

/* Remembers mail that is listed for the first time but is not new, so that neither
   a notification nor the "new emails" number on the icon ever counts it. */
async function noteOlder(acc) {
  const top = (await sessionGet("seenTop", {}))[acc.id];
  const seen = await sessionGet("seen", {});
  if (!top || !Array.isArray(seen[acc.id])) return;
  const known = new Set(seen[acc.id]);
  const older = (acc.messages || []).filter((m) => !known.has(m.key) && m.time && m.time <= top).map((m) => m.key);
  if (!older.length) return;
  seen[acc.id] = [...known, ...older].slice(-2000);
  const ack = await sessionGet("ack", { keys: [], counts: {} });
  ack.keys = [...(ack.keys || []), ...older].slice(-5000);
  await browser.storage.session.set({ seen, ack });
}

async function notifyNew(prev, state, opts) {
  for (const acc of state.accounts) if (acc.can && acc.can.list && !acc.error) await noteOlder(acc);
  const seenTop = await sessionGet("seenTop", {});
  const seen = await sessionGet("seen", {});
  const startup = !prev;
  const before = new Map(((prev && prev.accounts) || []).map((a) => [a.id, a.unread || 0]));
  const toShow = [];
  const toSpeak = [];

  for (const acc of state.accounts) {
    if (acc.error) continue;
    if (acc.can && acc.can.list) {
      const keys = (acc.messages || []).map((m) => m.key);
      const known = Array.isArray(seen[acc.id]) ? new Set(seen[acc.id]) : null;
      const since = (seenTop[acc.id] || 0) - NEW_SLACK_MS;
      const fresh = known ? (acc.messages || []).filter((m) => !known.has(m.key) && !(m.time && m.time < since))
        : opts.notifyOnStartup && startup ? (acc.messages || []).slice() : [];
      fresh.slice(0, opts.notifyMax).forEach((m) => {
        toShow.push(Object.assign({ email: acc.email }, notifText(opts, acc, m)));
        toSpeak.push(m);
      });
      if (fresh.length > opts.notifyMax) {
        toShow.push({ email: acc.email, title: `${fresh.length - opts.notifyMax} more new emails`, message: acc.email });
      }
      seen[acc.id] = [...new Set([...(known || []), ...keys])].slice(-2000);
      seenTop[acc.id] = Math.max(seenTop[acc.id] || 0, newestOf(acc));
    } else {
      const had = before.has(acc.id) ? before.get(acc.id) : startup && opts.notifyOnStartup ? 0 : null;
      if (had === null) continue;
      const diff = acc.unread - had;
      if (diff > 0) {
        toShow.push({
          email: acc.email,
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
  if (opts.notifyNotWhenSiteActive && await abvTabActive()) return;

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
  const id = "abv-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
  targets[id] = n.email || "";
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

/* Clicking a notification opens that account on abv.bg. */
browser.notifications.onClicked.addListener(async (id) => {
  const targets = await sessionGet("notifTargets", {});
  const email = targets[id];
  await browser.notifications.clear(id);
  await openAccount(typeof email === "string" ? email : await firstAccountWithMail());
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
  if (opts.notify) await showNotification({ title: `${total} unread email${total === 1 ? "" : "s"}`, message: "Reminder" });
  if (!dnd) Sound.play(opts);
}

/* ---------- opening the ABV mailbox signed in ----------
   ABV does not let an add-on sign in to its website for you (its own add-on
   cannot either). What works: ABV's website keeps you signed in ("Remember
   me"), and Firefox can keep your password. So:
   - if ABV's site is signed in to this account, open the mailbox
     on its own server (nm80.abv.bg etc.) straight away;
   - if it is signed in to another ABV account, sign that one out and show the
     sign-in page with this address already typed in, so Firefox's saved
     password fills in and you only press Enter (or nothing at all);
   - if nobody is signed in, the same sign-in page with the address typed in.
   After signing in, ABV sends you to its portal page (home.abv.bg); the tab
   this add-on opened is then moved on to the mailbox. Only one cookie is ever
   read (ABV's own sign-in marker, to learn which address is signed in);
   nothing is changed in it. */

Abv.HOME_URL = "https://home.abv.bg/";

/* ---------- one Firefox container per ABV account ----------
   ABV's site keeps one profile signed in per cookie jar. Firefox containers
   are separate cookie jars, so each ABV account gets its own container
   ("ABV · address"): every profile stays signed in side by side and you
   sign in to each one once. A profile already signed in in normal tabs keeps
   being used there. Containers off (Firefox setting) or not available
   (Android): one jar, so another profile has to be signed out first. */
const DEFAULT_STORE = "firefox-default";
const storeOf = (tab) => (tab && typeof tab.cookieStoreId === "string" && tab.cookieStoreId) || DEFAULT_STORE;

async function containersOn() {
  const ci = browser.contextualIdentities;
  if (!ci || typeof ci.query !== "function") return false;
  try { await ci.query({}); return true; } catch (e) { return false; }
}
async function containerMap() {
  const { abvContainers } = await browser.storage.local.get("abvContainers");
  return abvContainers && typeof abvContainers === "object" ? Object.assign({}, abvContainers) : {};
}
/* This account's container (made when create is true), or "". */
async function containerFor(email, create) {
  if (!email || !(await containersOn())) return "";
  const ci = browser.contextualIdentities;
  const map = await containerMap();
  if (typeof map[email] === "string" && map[email]) {
    try { const c = await ci.get(map[email]); if (c && c.cookieStoreId) return c.cookieStoreId; } catch (e) { /* removed by you */ }
    delete map[email];
    await browser.storage.local.set({ abvContainers: map });
  }
  if (!create) return "";
  const name = "ABV · " + email;
  let c = null;
  try { c = ((await ci.query({ name })) || [])[0] || null; } catch (e) { c = null; }
  if (!c) { try { c = await ci.create({ name, color: "green", icon: "circle" }); } catch (e) { return ""; } }
  if (!c || !c.cookieStoreId) return "";
  map[email] = c.cookieStoreId;
  await browser.storage.local.set({ abvContainers: map });
  return c.cookieStoreId;
}
/* Where to open this account: its container when that is signed in to it,
   else normal tabs when those are, else its container (sign in there once).
   store "" = no containers: normal tabs, whoever is signed in. */
async function placeFor(account, create) {
  const own = await containerFor(account, false);
  if (own && account && (await signedInAs(own)) === account) return { store: own, who: account };
  const plain = await signedInAs(DEFAULT_STORE);
  if (!account || plain === account) return { store: DEFAULT_STORE, who: plain };
  const made = own || (await containerFor(account, create));
  if (made) return { store: made, who: await signedInAs(made), container: true };
  return { store: DEFAULT_STORE, who: plain, single: true };
}
Abv.LOGOUT_URL = "https://id.abv.bg/logout";

async function signedInAs(store) {
  if (!browser.cookies) return "";
  try {
    const q = { url: "https://home.abv.bg/", name: "_abv_home_auth_access" };
    if (store && store !== DEFAULT_STORE) q.storeId = store;
    const c = await browser.cookies.get(q);
    if (!c || typeof c.value !== "string" || c.value.length > 8192) return "";
    const part = c.value.split(".")[1];
    if (!part) return "";
    const json = JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "=")));
    if (json && typeof json.exp === "number" && json.exp * 1000 < Date.now()) return "";
    return MC.cleanEmail(String(json && json.sub || ""));
  } catch (e) {
    return "";
  }
}


function isMailboxUrl(u) {
  return typeof u === "string" && /^https:\/\/nm\d{0,3}\.abv\.bg\//.test(u);
}

/* Each account's webmail server (nm80.abv.bg and so on): found from an
   open webmail tab while abv.bg is signed in to that account, or typed in
   Settings > Accounts. Only host names are kept. */
async function mailHosts() {
  const { abvMailHosts, abvMailHost } = await browser.storage.local.get(["abvMailHosts", "abvMailHost"]);
  const map = abvMailHosts && typeof abvMailHosts === "object" ? Object.assign({}, abvMailHosts) : {};
  return { map, legacy: Abv.isMailHost(abvMailHost) ? abvMailHost : "" };
}

async function mailHostFor(email) {
  const { map, legacy } = await mailHosts();
  if (email && Abv.isMailHost(map[email])) return map[email];
  const accs = await getAbvAccounts();
  /* One account only: a server seen before 1.1.8 belongs to it. */
  return accs.length <= 1 ? legacy : "";
}

async function setMailHost(email, host) {
  const { map } = await mailHosts();
  if (host) map[email] = host; else delete map[email];
  await browser.storage.local.set({ abvMailHosts: map });
}

/* Which account an open webmail tab belongs to: the signed-in one, or, when
   ABV's marker can't be read, the only account (or the only one whose
   server is not known yet). */
async function rememberMailHost(url, store) {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" || !Abv.isMailHost(u.hostname) || !/^\/Mail\.html/.test(u.pathname)) return;
    const accs = await getAbvAccounts();
    const { map } = await mailHosts();
    let who = await signedInAs(store);
    /* Signed in to an ABV account this add-on doesn't check: not ours. */
    if (who && !accs.some((a) => a.email === who)) return;
    if (!who && accs.length === 1) who = accs[0].email;
    if (!who) {
      if (accs.some((a) => map[a.email] === u.hostname)) return;
      const open = accs.filter((a) => !Abv.isMailHost(map[a.email]));
      if (open.length === 1) who = open[0].email;
    }
    if (who && map[who] !== u.hostname) await setMailHost(who, u.hostname);
  } catch (e) { /* not a URL */ }
}

/* Learn from webmail tabs that were already open (before an update, say). */
async function learnFromOpenTabs() {
  let tabs = [];
  try { tabs = await browser.tabs.query({ url: "https://*.abv.bg/Mail.html*" }); } catch (e) { tabs = []; }
  for (const t of tabs || []) if (t && isMailboxUrl(t.url)) await rememberMailHost(t.url, storeOf(t));
}

/* ---------- opening an email in ABV's webmail ----------
   Seen on a real account (Dec 2026): the webmail (nmNN.abv.bg/Mail.html)
   only has a session after ABV's homepage hands it over: home.abv.bg shows
   "Добре дошли", your address and a НАПРЕД button, which leads to
   nmNN.abv.bg/Mail.html. Without that session the webmail says "невалидна
   сесия". So:
   - a webmail tab already open on your server is reused (only its #address
     changes: #message:fid/<folder>:mid/<email>);
   - otherwise home.abv.bg opens in a new tab with a pending open; the
     content script presses НАПРЕД (or you do), and when that tab reaches
     nmNN.abv.bg/Mail.html the server is remembered and the tab moves on to
     the email. Pending opens expire after 3 minutes.
   ABV's site is signed in to one profile at a time. A webmail tab is only
   reused when ABV's sign-in marker names the clicked email's account. When
   it names another account, that profile is signed out (id.abv.bg/logout,
   as ABV's own add-on does), the sign-in page shows with the address typed
   in, and after you sign in the tab goes on through НАПРЕД to the email.
   The other profile's webmail tab and server are never used for it. */
const PENDING_MS = 3 * 60 * 1000;
const SIGNIN_MS = 5 * 60 * 1000;
const HINT_MS = 2 * 60 * 1000;
let SIGNOUT_WAIT_MS = 2500;
const DIRECT_WATCH_MS = 30 * 1000;

async function pendingOpens() {
  const p = await sessionGet("abvPendingOpen", {});
  const now = Date.now();
  for (const k of Object.keys(p)) if (!p[k] || p[k].until < now) delete p[k];
  return p;
}
async function setPending(tabId, v) {
  const p = await pendingOpens();
  if (v) p[tabId] = v; else delete p[tabId];
  await browser.storage.session.set({ abvPendingOpen: p });
}
async function noteLastOpen(patch) {
  const cur = await sessionGet("abvLastOpen", {});
  await browser.storage.session.set({ abvLastOpen: Object.assign(cur, patch) });
}
function hostPath(url) {
  try { const u = new URL(url); return u.hostname + u.pathname; } catch (e) { return ""; }
}
function isLogoutPage(url) {
  try { const u = new URL(url); return u.hostname === "id.abv.bg" && /^\/logout/.test(u.pathname); } catch (e) { return false; }
}
function isAbvSignInSite(url) {
  try { const u = new URL(url); return u.protocol === "https:" && (u.hostname === "home.abv.bg" || u.hostname === "id.abv.bg"); } catch (e) { return false; }
}
async function setLoginHint(email) {
  if (email) await browser.storage.local.set({ abvLoginHint: { email, exp: Date.now() + HINT_MS } });
}

/* Sign the other profile out in this tab, then sign in as want.email. Once
   per open, so a refused or failed sign-out never loops. */
async function signOutThenOpen(tabId, want) {
  if (!want.email || want.signedOut) { await setPending(tabId, null); return false; }
  await setPending(tabId, { kind: "signout", email: want.email, fid: want.fid, mid: want.mid, store: want.store, until: Date.now() + SIGNIN_MS, signedOut: true });
  await setLoginHint(want.email);
  await noteLastOpen({ route: "signout" });
  try { await browser.tabs.update(tabId, { url: Abv.LOGOUT_URL }); } catch (e) { /* tab gone */ }
  return true;
}

/* The sign-out page has finished: wait on ABV's sign-in page (id.abv.bg or
   home.abv.bg, address typed in); anywhere else, go to home.abv.bg, which
   shows the sign-in when nobody is signed in. */
async function afterSignOut(tabId, url, want) {
  const home = Object.assign({}, want, { kind: "home", until: Date.now() + SIGNIN_MS });
  if (isLogoutPage(url)) {
    /* ABV may still be moving on from its sign-out page: give it a moment. */
    setTimeout(async () => {
      let tab = null;
      try { tab = await browser.tabs.get(tabId); } catch (e) { tab = null; }
      const p = (await pendingOpens())[tabId];
      if (!tab || !p || p.kind !== "signout" || !isLogoutPage(tab.url || "")) return;
      await setPending(tabId, home);
      await setLoginHint(want.email);
      try { await browser.tabs.update(tabId, { url: Abv.HOME_URL }); } catch (e) { /* tab gone */ }
    }, SIGNOUT_WAIT_MS);
    return;
  }
  await setPending(tabId, home);
  if (isAbvSignInSite(url)) return;
  await setLoginHint(want.email);
  try { await browser.tabs.update(tabId, { url: Abv.HOME_URL }); } catch (e) { /* tab gone */ }
}
function isWebmailPage(url) {
  try { const u = new URL(url); return u.protocol === "https:" && Abv.isMailHost(u.hostname) && u.pathname === "/Mail.html"; } catch (e) { return false; }
}

async function onTabComplete(tabId, url, store) {
  const p = await pendingOpens();
  const want = p[tabId];
  if (!want) { if (isMailboxUrl(url)) rememberMailHost(url, store); return; }
  if (want.kind === "direct") {
    /* reused webmail tab: if it was sent away from the webmail, go through
       ABV's homepage, once */
    if (isWebmailPage(url)) { await setPending(tabId, null); return; }
    await noteLastOpen({ finalHostPath: hostPath(url) });
    if (want.restarted) { await setPending(tabId, null); return; }
    await setPending(tabId, { kind: "home", email: want.email, fid: want.fid, mid: want.mid, store: want.store, until: Date.now() + PENDING_MS, restarted: true });
    await noteLastOpen({ route: "home" });
    try { await browser.tabs.update(tabId, { url: Abv.HOME_URL }); } catch (e) { /* tab gone */ }
    return;
  }
  if (want.kind === "signout") { await afterSignOut(tabId, url, want); return; }
  if (!isWebmailPage(url)) return; /* still on ABV's homepage or sign-in */
  const host = new URL(url).hostname;
  /* The webmail of another profile: never take its server or open the
     email in it; sign that profile out instead (once). */
  const who = await signedInAs(want.store || store);
  if (want.email && who && who !== want.email) {
    await noteLastOpen({ wrongProfile: true, finalHostPath: hostPath(url) });
    await signOutThenOpen(tabId, want);
    return;
  }
  await setPending(tabId, null);
  if (want.email && !want.wrongProfile) await setMailHost(want.email, host);
  await noteLastOpen({ reachedMail: true, finalHostPath: hostPath(url) });
  const target = Abv.mailUrl(host, want.fid, want.mid);
  if ((want.fid || want.mid) && target !== url) { try { await browser.tabs.update(tabId, { url: target }); } catch (e) { /* tab gone */ } }
}

if (browser.tabs.onUpdated) {
  browser.tabs.onUpdated.addListener((tabId, info, tab) => {
    if (info.status !== "complete") return;
    onTabComplete(tabId, (tab && tab.url) || "", storeOf(tab));
  });
}
if (browser.tabs.onRemoved) browser.tabs.onRemoved.addListener((tabId) => { setPending(tabId, null); });
learnFromOpenTabs();

/* Access to all of abv.bg given from a click in the popup (which Firefox
   may have closed while asking): open what was clicked, once, if still fresh. */
async function openAfterAccess() {
  if (!(await browser.permissions.contains({ origins: ["https://*.abv.bg/*"] }).catch(() => false))) return false;
  const want = await sessionGet("abvOpenAfterAccess", null);
  await browser.storage.session.remove("abvOpenAfterAccess");
  await learnFromOpenTabs();
  if (!want || !(want.until > Date.now())) return false;
  await openAccount(MC.cleanEmail(want.email), want.background === true,
    want.target && typeof want.target === "object" ? { fid: want.target.fid, mid: want.target.mid } : null);
  return true;
}
if (browser.permissions && browser.permissions.onAdded) browser.permissions.onAdded.addListener(() => { openAfterAccess(); });

/* The open webmail tab on this server, if any. */
async function openMailTab(host, store) {
  if (!Abv.isMailHost(host)) return null;
  let tabs = [];
  try { tabs = await browser.tabs.query({ url: ["https://" + host + "/*"] }); } catch (e) { tabs = []; }
  const mail = tabs.filter((t) => typeof t.url === "string" && t.url.startsWith("https://" + host + "/Mail.html") && storeOf(t) === (store || DEFAULT_STORE));
  return mail.find((t) => t.active) || mail[0] || null;
}

/* The one way every button opens ABV. target: optional { fid, mid }. */
async function openAccount(email, background, target) {
  const t = target && typeof target === "object" ? { fid: Abv.cleanId(target.fid), mid: Abv.cleanId(target.mid) } : {};
  const account = email || (await signedInAs(DEFAULT_STORE)) || (await firstAccountWithMail()) || "";
  const place = await placeFor(account, true);
  const who = place.who;
  const store = place.store;
  /* Another profile signed in (or no marker) in that cookie jar: an open
     webmail tab there belongs to that profile, or has no session, so it is
     never reused. */
  const sameProfile = !!who && who === account;
  let host = sameProfile ? await mailHostFor(account) : "";
  if (sameProfile && !host) { await learnFromOpenTabs(); host = await mailHostFor(account); }
  const mailTab = host ? await openMailTab(host, store) : null;
  if (mailTab) {
    const props = { active: !background };
    if (t.fid || t.mid) props.url = Abv.mailUrl(host, t.fid, t.mid);
    await browser.storage.session.set({ abvLastOpen: { route: "direct", at: Date.now() } });
    await setPending(mailTab.id, { kind: "direct", email: account, fid: t.fid, mid: t.mid, store, until: Date.now() + DIRECT_WATCH_MS });
    const tab = await browser.tabs.update(mailTab.id, props);
    if (tab && !background && browser.windows) { try { await browser.windows.update(tab.windowId, { focused: true }); } catch (e) { /* none */ } }
    return { ok: true, opened: true };
  }
  /* Containers off and another profile signed in: sign it out, then the
     sign-in page with this address typed in; after signing in, on through
     НАПРЕД to the email. */
  if (account && who && who !== account && place.single) {
    await setLoginHint(account);
    await browser.storage.session.set({ abvLastOpen: { route: "signout", at: Date.now() } });
    const tab = await openTab(Abv.LOGOUT_URL, background, store);
    if (tab) await setPending(tab.id, { kind: "signout", email: account, fid: t.fid, mid: t.mid, store, until: Date.now() + SIGNIN_MS, signedOut: true });
    return { ok: true, opened: true, signIn: account };
  }
  /* Through ABV's homepage (in this account's container, if it has one):
     signed out, ABV's sign-in shows with your address typed in; signed in,
     НАПРЕД takes you to the webmail. */
  const needSignIn = !!account && who !== account;
  if (needSignIn) await setLoginHint(account);
  await browser.storage.session.set({ abvLastOpen: { route: place.container ? "container" : "home", at: Date.now() } });
  const tab = await openTab(Abv.HOME_URL, background, store);
  if (tab) await setPending(tab.id, { kind: "home", email: account, fid: t.fid, mid: t.mid, store, container: !!place.container, until: Date.now() + (needSignIn ? SIGNIN_MS : PENDING_MS) });
  return place.container && needSignIn ? { ok: true, opened: true, signInOnce: account } : { ok: true, opened: true };
}

/* The content script on home.abv.bg asks whether its tab has a pending
   open, and reports what it found (button found, pressed, other profile). */
async function homePending(tabId) {
  const want = (await pendingOpens())[tabId];
  return want && (want.kind === "home" || want.kind === "signout") ? { email: want.email, container: want.container === true } : null;
}
async function homeReport(tabId, r) {
  const p = await pendingOpens();
  const want = p[tabId];
  if (!want || want.kind !== "home") return false;
  const rep = { buttonFound: r.buttonFound === true, clicked: r.clicked === true, wrongProfile: r.wrongProfile === true };
  if (rep.wrongProfile) { want.wrongProfile = true; await setPending(tabId, want); }
  else if (want.wrongProfile) { want.wrongProfile = false; await setPending(tabId, want); }
  await noteLastOpen(rep);
  /* The homepage shows another address and ABV's marker does not say it
     is this account: sign that profile out and sign in as this one. */
  const signingOut = rep.wrongProfile && (await signedInAs(want.store)) !== want.email && (await signOutThenOpen(tabId, want));
  return { ok: true, signingOut: !!signingOut };
}

/* Always a new tab, in the given cookie jar (container). */
async function openTab(url, background, store) {
  const props = { url, active: !background };
  if (store && store !== DEFAULT_STORE) props.cookieStoreId = store;
  const tab = await browser.tabs.create(props);
  if (tab && !background && browser.windows) {
    try { await browser.windows.update(tab.windowId, { focused: true }); } catch (e) { /* no window API */ }
  }
  return tab || null;
}

async function firstAccountWithMail() {
  const state = await getState();
  const accs = (state && state.accounts) || [];
  const a = accs.find((x) => !x.error && x.unread > 0) || accs[0];
  return a ? a.email : "";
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
  await browser.action.setPopup({ popup: opts.clickAction === "site" ? "" : "popup.html" });
}

browser.action.onClicked.addListener(async () => {
  /* Only fires when the toolbar button is set to open abv.bg. */
  await openAccount(await firstAccountWithMail());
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
    browser.menus.create({ id: "open-site", title: "Open abv.bg", contexts: c });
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
    case "open-site": openAccount(await firstAccountWithMail()); break;
    default: break;
  }
});

if (browser.commands) browser.commands.onCommand.addListener(async (name) => {
  if (name === "check-now") checkAll();
  else if (name === "open-site") openAccount(await firstAccountWithMail());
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
  await schedule();
  await scheduleSnooze();
  checkAll();
}
browser.runtime.onInstalled.addListener(start);
browser.runtime.onStartup.addListener(start);
browser.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !changes.options) return;
  schedule();
  /* Only re-check mail when a setting that changes what is checked moved. */
  const a = changes.options.oldValue || {};
  const b = changes.options.newValue || {};
  const keys = ["perAccount", "abvExcludeSpam", "abvExcludeTrash"];
  if (keys.some((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]))) checkAll();
  else getState().then(async (st) => updateBadge(st, await MC.getOptions()));
});

/* ---------- messages from our own pages only ---------- */

function fromOwnPage(sender) {
  return sender && sender.id === browser.runtime.id &&
    typeof sender.url === "string" && sender.url.startsWith(browser.runtime.getURL(""));
}

const str = (v, max) => (typeof v === "string" ? v.slice(0, max || 500) : "");

/* Our own content script on ABV's homepage: two questions only, about its
   own tab. Nothing else is answered there. */
browser.runtime.onMessage.addListener((msg, sender) => {
  if (!sender || sender.id !== browser.runtime.id || !sender.tab || typeof sender.tab.id !== "number" ||
    typeof sender.url !== "string" || !/^https:\/\/(home|id)\.abv\.bg\//.test(sender.url) || !msg) return undefined;
  if (msg.type === "abvHomePending") return homePending(sender.tab.id);
  if (msg.type === "abvHomeReport" && /^https:\/\/home\.abv\.bg\//.test(sender.url)) return homeReport(sender.tab.id, msg);
  return undefined;
});

browser.runtime.onMessage.addListener((msg, sender) => {
  if (!fromOwnPage(sender) || !msg || typeof msg.type !== "string") return undefined;
  switch (msg.type) {
    case "check": return checkAll();
    case "openAccount": return openAccount(MC.cleanEmail(msg.email), msg.background === true,
      msg.target && typeof msg.target === "object" ? { fid: msg.target.fid, mid: msg.target.mid } : null);
    case "download": return downloadAttachment(str(msg.accountId, 300), Abv.cleanId(msg.fid), Abv.cleanId(msg.id), Abv.cleanId(msg.aid), str(msg.name, 200));
    case "getState": return getState();
    case "ack": return ackSeen();
    case "dnd": return setDnd(msg.minutes === "tomorrow" ? "tomorrow" : Number(msg.minutes));
    case "dndState": return dndState();
    case "stopSpeaking": Sound.stop(); return Promise.resolve(true);
    case "testSound": return MC.getOptions().then((o) => Sound.play(Object.assign(o, { sound: MC.SOUNDS.includes(msg.sound) ? msg.sound : o.sound }), true));
    case "abvList": return getAbvAccounts().then((l) => l.map((a) => a.email));
    case "abvCaptcha": return Abv.captchaImage();
    case "abvSignIn": return abvSignIn(msg);
    case "abvRemove": return abvRemove(MC.cleanEmail(msg.email));
    case "abvDiagnose": return abvDiagnose(MC.cleanEmail(msg.email));
    case "abvMailHosts": return abvMailHostInfo();
    case "abvSetMailHost": {
      const email = MC.cleanEmail(msg.email);
      const host = Abv.cleanMailHost(str(msg.host, 200));
      if (!email || (str(msg.host, 200).trim() && !host)) return Promise.resolve({ ok: false, error: "Type it like nm80.abv.bg" });
      return setMailHost(email, host).then(() => ({ ok: true, host }));
    }
    case "read": return readMessage(str(msg.accountId, 300), Abv.cleanId(msg.fid), Abv.cleanId(msg.id), msg.markRead === true);
    case "unsubscribe": return openUnsubscribe(str(msg.url, 2000));
    case "markRead": return markRead(str(msg.accountId, 300), Abv.cleanId(msg.fid), Abv.cleanId(msg.id));
    case "folder": return folderView(str(msg.accountId, 300), Abv.cleanId(msg.fid), Number(msg.want));
    case "more": return showMore(str(msg.accountId, 300));
    case "opened": return popupOpened();
    case "snooze": return snooze(str(msg.accountId, 300), Abv.cleanId(msg.fid), Abv.cleanId(msg.id), Number(msg.until), msg.info);
    case "unsnooze": return unsnooze(str(msg.accountId, 300), Abv.cleanId(msg.id));
    case "snoozed": return snoozedList();
    case "speak": return MC.getOptions().then((o) => { Sound.speak(o, MC.cleanText(str(msg.text, 20000), 20000)); return true; });
    default: return undefined;
  }
});

async function ackSeen() {
  const state = await getState();
  if (!state) return true;
  const keys = [];
  const counts = {};
  for (const a of state.accounts) {
    (a.messages || []).forEach((m) => keys.push(m.key));
    counts[a.id] = a.unread || 0;
  }
  await browser.storage.session.set({ ack: { keys: keys.slice(-5000), counts } });
  await updateBadge(state, await MC.getOptions());
  return true;
}

async function dndState() {
  const opts = await MC.getOptions();
  const until = await getDndUntil();
  return { active: MC.dndActive(opts, until), until, scheduled: opts.dndScheduleOn };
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

/* ---------- one email at a time: reading, mark as read, other folders ----------
   These use the account's short-lived key from memory, getting a new one
   from the stored sign-in key when it has run out. */

/* Attachments download from ABV's webmail with the browser's own ABV
   session (signed in on abv.bg), the way ABV's site does it. The add-on's
   token is never sent there. */
async function downloadAttachment(accountId, fid, id, aid, name) {
  const { acc } = await findAccount(accountId);
  if (!acc) return { ok: false, error: "Account not available." };
  const f = fid || acc.inboxFid;
  let host = await mailHostFor(acc.email);
  if (!host) { await learnFromOpenTabs(); host = await mailHostFor(acc.email); }
  /* The download needs the webmail's own session, so only with ABV's webmail
     open on your server (and not signed in to another account). Otherwise
     the email is opened there, to download it from ABV's page. */
  const place = await placeFor(acc.email, false);
  const mailTab = await openMailTab(host, place.store);
  const url = Abv.attachmentUrl(host, f, id, aid, name);
  const who = place.who;
  if (!url || !mailTab || (who && who !== acc.email)) {
    await openAccount(acc.email, false, { fid: f, mid: id });
    return { ok: true, opened: true };
  }
  const props = { url, active: false };
  if (place.store !== DEFAULT_STORE) props.cookieStoreId = place.store;
  await browser.tabs.create(props);
  return { ok: true };
}

/* The sender's unsubscribe page, in a background tab. The link comes from an
   email, so it is checked again here. ABV lets no add-on send mail and gives
   no one-click address, so the person finishes on that page. */
async function openUnsubscribe(link) {
  const url = MC.safeWebUrl(link);
  if (!url) return { ok: false, error: "That unsubscribe link is not safe to open." };
  await browser.tabs.create({ url, active: false });
  return { ok: true };
}

/* Settings > Accounts: each account's mail server. */
async function abvMailHostInfo() {
  const accs = await getAbvAccounts();
  const out = {};
  for (const a of accs) out[a.email] = await mailHostFor(a.email);
  return out;
}

/* Settings > Accounts > Copy diagnostic info: the shape of ABV's answers only. */
async function abvDiagnose(email) {
  const stored = (await getAbvAccounts()).find((a) => a.email === email);
  if (!stored) return { ok: false, error: "Account not found." };
  await learnFromOpenTabs();
  const who = await signedInAs(DEFAULT_STORE);
  const own = await containerFor(email, false);
  const whoOwn = own ? await signedInAs(own) : "";
  let mailTabs = [];
  try { mailTabs = ((await browser.tabs.query({ url: "https://*.abv.bg/*" })) || []).map((t) => { try { const u = new URL(t.url); return u.hostname + u.pathname; } catch (e) { return ""; } }).filter(Boolean).slice(0, 10); } catch (e) { mailTabs = []; }
  const local = {
    addonVersion: MC.VERSION,
    lastOpen: await (async () => { const o = await sessionGet("abvLastOpen", null); return o ? { route: o.route || "", buttonFound: !!o.buttonFound, clicked: !!o.clicked, wrongProfile: !!o.wrongProfile, reachedMail: !!o.reachedMail, finalHostPath: o.finalHostPath || "" } : null; })(),
    siteAccessAllAbv: browser.permissions ? await browser.permissions.contains({ origins: ["https://*.abv.bg/*"] }).catch(() => null) : null,
    accounts: (await getAbvAccounts()).length,
    mailServer: (await mailHostFor(email)) || "(not known)",
    abvSignedIn: who ? (who === email ? "this account" : "another account") : "(marker not readable or signed out)",
    containers: await containersOn(),
    ownContainer: own ? (whoOwn ? (whoOwn === email ? "signed in to this account" : "signed in to another account") : "not signed in") : "(none)",
    abvTabsOpen: mailTabs
  };
  let res;
  try {
    res = await withAccess(stored, (token) => Abv.diagnose(token));
  } catch (e) {
    res = { error: "Could not reach ABV." };
  }
  const report = Object.assign(local, res && res.report ? res.report : { abvError: (res && res.error) || "Could not reach ABV." });
  return { ok: true, text: JSON.stringify(report, null, 2) };
}

async function findAccount(accountId) {
  const state = await getState();
  const acc = state && state.accounts.find((a) => a.id === accountId);
  const stored = acc ? (await getAbvAccounts()).find((a) => a.email === acc.email) : null;
  return { state, acc: stored ? acc : null, stored };
}

async function withAccess(stored, fn) {
  const sessions = await sessionGet("abvSessions", {});
  let s = sessions[stored.email];
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!s || !s.accessToken || s.expiresAt <= Date.now() + 30000) {
      const r = await Abv.refresh(stored.refreshToken);
      if (!r.ok) return { error: r.error };
      s = { accessToken: r.accessToken, expiresAt: r.expiresAt };
      const now = await sessionGet("abvSessions", {});
      now[stored.email] = s;
      await browser.storage.session.set({ abvSessions: now });
      if (r.refreshToken && r.refreshToken !== stored.refreshToken) {
        const list = await getAbvAccounts();
        await setAbvAccounts(list.map((a) => (a.email === stored.email ? { email: a.email, refreshToken: r.refreshToken } : a)));
      }
    }
    const res = await fn(s.accessToken);
    if (!res || !res.expired) return res;
    s = null;
  }
  return { error: "ABV sign-in expired. Sign in again in Settings." };
}

/* Takes one email out of the stored list right away (read or snoozed), so
   the popup and the count change without waiting for the next check. */
async function dropFromState(accountId, id, fid) {
  const state = await getState();  /* the latest: a check may have finished meanwhile */
  const acc = state && state.accounts.find((a) => a.id === accountId);
  if (!acc || !Array.isArray(acc.messages)) return;
  dropMessage(acc, id, fid);
  await saveState(state);
}

function dropMessage(acc, id, fid) {
  const before = acc.messages.length;
  acc.messages = acc.messages.filter((m) => m.id !== id);
  const gone = before - acc.messages.length;
  acc.unread = Math.max(0, (acc.unread || 0) - gone);
  if (gone && Array.isArray(acc.folders)) {
    const f = acc.folders.find((x) => x.id === (fid || acc.inboxFid));
    if (f) f.unread = Math.max(0, f.unread - gone);
    acc.folders = acc.folders.filter((x) => x.unread > 0);
  }
}

/* Opening an email in the popup makes it read on ABV (ABV's service does
   that whatever the add-on asks), so it is taken out of the unread list and
   the counts at once, remembered as read until ABV's list agrees, and the
   counts are then checked again with ABV. */
async function rememberRead(state, accountId, id, fid) {
  const acc = state && state.accounts.find((a) => a.id === accountId);
  if (acc) {
    const r = await sessionGet("abvReadIds", {});
    r[acc.email] = [...new Set([...(r[acc.email] || []), id])].slice(-500);
    await browser.storage.session.set({ abvReadIds: r });
  }
  await dropFromState(accountId, id, fid);
}

async function readMessage(accountId, fid, id, mark) {
  if (!id || !fid) return { ok: false, error: "Unknown email." };
  const { state, acc, stored } = await findAccount(accountId);
  if (!acc) return { ok: false, error: "Account not available." };
  let res;
  try {
    res = await withAccess(stored, (token) => Abv.getMessage(token, fid, id, mark));
  } catch (e) {
    res = { error: "Could not reach ABV." };
  }
  if (!res || res.error || !res.message) return { ok: false, error: (res && res.error) || "Could not load this email here." };
  /* The stored list holds the Inbox only; of other folders the popup lists just the unread emails. */
  const wasUnread = fid !== acc.inboxFid || (acc.messages || []).some((m) => m.id === id);
  if (wasUnread || mark) {
    await rememberRead(state, accountId, id, fid);
    idle().then(checkAll);
  }
  return { ok: true, message: res.message, markedRead: wasUnread || mark };
}

/* ABV's app marks an email as read by fetching it with read=1. Whether it
   worked is checked against a fresh list, so the popup never claims a change
   that ABV did not make. */
async function markRead(accountId, fid, id) {
  if (!id || !fid) return { ok: false, error: "Unknown email." };
  const { acc, stored } = await findAccount(accountId);
  if (!acc) return { ok: false, error: "Account not available." };
  let res;
  try {
    res = await withAccess(stored, (token) => Abv.getMessage(token, fid, id, true));
  } catch (e) {
    res = { error: "Could not reach ABV." };
  }
  if (!res || res.error) return { ok: false, error: (res && res.error) || "That did not work." };
  await idle();
  const fresh = await checkAll();
  const again = fresh.accounts.find((a) => a.id === accountId);
  /* When ABV's list does not say which emails are unread, it cannot be checked. */
  if (again && again.can && again.can.list && !again.unreadGuessed && fid === again.inboxFid && (again.messages || []).some((m) => m.id === id)) {
    return { ok: false, error: "ABV did not mark it as read. Open it on abv.bg instead." };
  }
  if (again && fid !== again.inboxFid) {
    const view = await folderView(accountId, fid);
    if (view.ok && !view.account.unreadGuessed && view.account.messages.some((m) => m.id === id)) return { ok: false, error: "ABV did not mark it as read. Open it on abv.bg instead." };
  }
  /* ABV agreed: remember it as read too, in case its list lags behind. */
  await rememberRead(await getState(), accountId, id, fid);
  return { ok: true };
}

/* Unread email of one other folder, for the folder switcher in the popup. */
async function folderView(accountId, fid, want) {
  if (!fid) return { ok: false, error: "Unknown folder." };
  const { acc, stored } = await findAccount(accountId);
  if (!acc) return { ok: false, error: "Account not available." };
  const opts = await MC.getOptions();
  const folder = (acc.folders || []).find((f) => f.id === fid);
  const usual = Math.max(opts.perAccount, 20);
  const longer = Number.isFinite(want) && want > usual;
  const ask = {
    count: folder ? folder.unread : 0,
    want: longer ? Math.min(MC.MORE_MAX, want) : usual,
    pages: longer ? Abv.PAGES_MAX : Abv.PAGES,
    readIds: (await sessionGet("abvReadIds", {}))[acc.email],
    hidden: await hiddenIds(accountId)
  };
  let res;
  try {
    res = await withAccess(stored, (token) => Abv.unreadList(token, fid, ask));
  } catch (e) {
    res = { error: "Could not reach ABV." };
  }
  if (!res || res.error || !Array.isArray(res.messages)) return { ok: false, error: (res && res.error) || "ABV did not list this folder." };
  const u = res;
  const view = Object.assign({}, acc, {
    messages: u.messages,
    unread: folder ? Math.max(u.messages.length, folder.unread - u.hiddenCount) : u.messages.length,
    unreadGuessed: u.guessed,
    left: u.left,
    more: u.more,
    failed: u.failed,
    listError: !u.messages.length && !u.more && folder && folder.unread > u.hiddenCount ? Abv.LIST_ERROR : "",
    fid
  });
  await hideSnoozed([view]);
  return { ok: true, account: view };
}

/* ---------- snooze ----------
   Snooze is kept in this add-on: the email is hidden from the popup and the
   count until the chosen time, then it comes back with a notification. ABV
   itself is not changed. Only account, email id and time are stored on disk;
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
    if (!acc || !Array.isArray(acc.messages)) continue;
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

async function snooze(accountId, fid, id, until, given) {
  if (!id) return { ok: false, error: "Unknown email." };
  if (!Number.isFinite(until) || until < Date.now() + 60000 || until > Date.now() + 366 * 86400000) return { ok: false, error: "Pick a time in the future." };
  const { state, acc } = await findAccount(accountId);
  if (!acc) return { ok: false, error: "Account not available." };
  const list = (await getSnoozed()).filter((s) => !(s.accountId === accountId && s.id === id));
  list.push({ accountId, id, until: Math.round(until) });
  list.sort((a, b) => a.until - b.until);
  await browser.storage.local.set({ snoozed: list.slice(0, SNOOZE_MAX) });
  const m = (acc.messages || []).find((x) => x.id === id);
  const info = await sessionGet("snoozeInfo", {});
  const g = given && typeof given === "object" ? given : {};
  info[accountId + "|" + id] = m ? { from: m.from, subject: m.subject, snippet: m.snippet, time: m.time, fid: m.fid }
    : { from: MC.cleanText(str(g.from, 200), 120), subject: MC.cleanText(str(g.subject, 400), 300),
      snippet: MC.cleanText(str(g.snippet, 400), 240), time: Number(g.time) || 0, fid: fid || "" };
  await browser.storage.session.set({ snoozeInfo: info });
  await hideSnoozed(state.accounts);
  await saveState(state);
  await scheduleSnooze();
  if (acc.more) idle().then(checkAll);  /* the next email takes its place */
  return { ok: true };
}

async function unsnooze(accountId, id) {
  const list = await getSnoozed();
  const rest = list.filter((s) => !(s.accountId === accountId && s.id === id));
  await browser.storage.local.set({ snoozed: rest });
  await scheduleSnooze();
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
    await showNotification(Object.assign({ email: acc.email }, t, { title: "Back from snooze: " + t.title }));
  }
}
