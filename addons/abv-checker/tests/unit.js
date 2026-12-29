"use strict";
/* global MC, Abv, FX, checkAll, openAccount */
const results = [];
window.__results = results;
function ok(cond, name) { results.push({ ok: !!cond, name }); }
function eq(a, b, name) { const p = JSON.stringify(a) === JSON.stringify(b); results.push({ ok: p, name: name + (p ? "" : ` (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`) }); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const send = (m) => browser.runtime.sendMessage(m);

async function t_unsub() {
  const f = (h) => MC.findUnsubscribeLink(new DOMParser().parseFromString(h, "text/html"));
  eq(f('<a href="https://bg.example/o">Отпишете се</a><a href="https://bg.example/x">Още</a>'), "https://bg.example/o", "Bulgarian unsubscribe link found in an email");
  eq(f('<a href="https://n.example/email/unsubscribe?t=1">click here</a>'), "https://n.example/email/unsubscribe?t=1", "link address says unsubscribe");
  eq(f('<a href="https://n.example/order">Order</a>'), "", "no unsubscribe link, nothing offered");
  eq(f('<a href="javascript:alert(1)">Unsubscribe</a><a href="http://n.example/u">Unsubscribe</a><a href="https://10.0.0.1/u">Unsubscribe</a>'), "", "unsafe unsubscribe links refused");
  const n = __log.tabsCreated.length;
  let r = await browser.runtime.sendMessage({ type: "unsubscribe", url: "https://bg.example/o" });
  ok(r.ok && __log.tabsCreated.length === n + 1 && __log.tabsCreated[n].url === "https://bg.example/o" && __log.tabsCreated[n].active === false, "unsubscribe page opened in a background tab");
  r = await browser.runtime.sendMessage({ type: "unsubscribe", url: "http://bg.example/o" });
  ok(!r.ok && __log.tabsCreated.length === n + 1, "background refuses an unsafe unsubscribe link");
  __log.tabsCreated.length = n;
}

async function t_util() {
  eq(MC.cleanEmail(" Anna@ABV.bg "), "anna@abv.bg", "cleanEmail lowercases");
  eq(MC.cleanEmail("a@b"), "", "cleanEmail rejects no dot");
  eq(MC.cleanEmail("a<b>@c.d"), "", "cleanEmail rejects brackets");
  eq(MC.cleanText("a‮gnp.exe\u0000b"), "agnp.exe b", "cleanText strips bidi and control");
  eq(MC.safeMailUrl("https://nm.abv.bg/"), "https://nm.abv.bg/", "safeMailUrl abv");
  eq(MC.safeMailUrl("https://mail.google.com/"), "", "safeMailUrl refuses other mail sites");
  eq(MC.safeMailUrl("https://abv.bg.evil.com/"), "", "safeMailUrl abv lookalike");
  eq(MC.safeMailUrl("https://user:pw@nm.abv.bg/"), "", "safeMailUrl userinfo");
  eq(MC.safeMailUrl("http://nm.abv.bg/"), "", "safeMailUrl http");
  eq(MC.safeMailUrl("javascript:alert(1)"), "", "safeMailUrl js");
  const n = MC.normalizeOptions({ intervalMin: 0, sound: "evil", badgeColor: "red", clickAction: "gmail", foo: 1, dndDays: [1, 9, "2"] });
  eq(n.intervalMin, 1, "options clamp interval");
  eq(n.sound, "chime", "options sound default");
  eq(n.badgeColor, "#d70022", "options color validated");
  eq(n.clickAction, "popup", "options click action validated");
  ok(!("foo" in n) && !("gmailEnabled" in n) && !("apiClientId" in n), "options drop unknown and Gmail keys");
  eq(n.dndDays, [1, 2], "options days validated");
  const o = MC.normalizeOptions({ dndScheduleOn: true, dndFrom: "22:00", dndTo: "07:00", dndDays: [1] });
  const at = (day, h, m) => new Date(2026, 11, 6 + day, h, m);
  ok(MC.dndActive(o, 0, at(1, 23, 0)), "dnd Monday 23:00 on");
  ok(MC.dndActive(o, 0, at(2, 6, 30)), "dnd Tuesday 06:30 on (night from Monday)");
  ok(!MC.dndActive(o, 0, at(2, 23, 0)), "dnd Tuesday 23:00 off");
  eq(MC.decodeHtmlText("Tom &amp; Jerry&#39;s &lt;b&gt; &amp;lt;"), "Tom & Jerry's <b> &lt;", "decodeHtmlText no double decode");
}

async function t_abvParse() {
  eq(Abv.parseAddress("\"Ivan P\" <Ivan@ABV.bg>"), { name: "Ivan P", email: "ivan@abv.bg" }, "address with name");
  eq(Abv.parseAddress({ personal: "Ana", address: "ana@abv.bg" }), { name: "Ana", email: "ana@abv.bg" }, "address object");
  eq(Abv.parseAddress([{ name: "", email: "x@abv.bg" }]), { name: "x@abv.bg", email: "x@abv.bg" }, "address list, no name");
  eq(Abv.parseTime(1765000000), 1765000000000, "time in seconds");
  eq(Abv.parseTime("1765000000000"), 1765000000000, "time in ms as text");
  ok(Abv.parseTime("2026-12-08 10:00:00") > 0, "time as date text");
  eq(Abv.parseTime({}), 0, "bad time");
  eq(Abv.cleanId("12345"), "12345", "id ok");
  eq(Abv.cleanId("1 OR 1=1"), "", "id with spaces refused");
  eq(Abv.cleanId("../x"), "", "id with slash refused");
  const arr = Abv.findMessageArray({ result: { foo: [1, 2], messages: { total: 1, list: [{ id: 7, subject: "s", from: "a@b.bg" }] } } });
  eq(arr.length, 1, "finds nested message list");
  const m = Abv.normalizeMessage({ msgid: "9", subject: "Hi &amp; bye", sender: "Bob <bob@abv.bg>", receivedDate: 1765000000, seen: 0, flag: "1", preview: "p" }, "10");
  ok(m && m.id === "9" && m.subject === "Hi & bye" && m.fromEmail === "bob@abv.bg" && m.unread && m.starred && m.key === "abv:10:9", "normalizes other field names");
  eq(Abv.normalizeMessage({ id: "<script>", subject: "x" }), null, "message with bad id dropped");
  const f = Abv.normalizeFolder({ id: 12, name: "&#1050;&#1086;&#1096;&#1095;&#1077;", newItems: "3" });
  eq([f.id, f.name, f.unread, Abv.roleOf(f)], ["12", "Кошче", 3, "trash"], "folder role from Bulgarian name");
}
async function t_abv() {
  FX.reset();
  await browser.storage.local.set({ options: { sound: "none" } });
  let r = await send({ type: "abvSignIn", email: "me@abv.bg", password: "wrong" });
  ok(!r.ok && /Wrong/.test(r.error), "wrong password refused");
  r = await send({ type: "abvSignIn", email: "me@abv.bg", password: "right" });
  ok(r.ok, "sign in");
  const running = checkAll();
  await send({ type: "abvRemove", email: "me@abv.bg" });
  await running;
  await checkAll();
  eq((await browser.storage.local.get("abvAccounts")).abvAccounts, [], "removed account stays removed during a running check");
  r = await send({ type: "abvSignIn", email: "me@abv.bg", password: "right" });
  const local = await browser.storage.local.get(null);
  ok(!JSON.stringify(local).includes("right") && !JSON.stringify(local).includes("acc1") && !JSON.stringify(local).includes("acc2"), "password and access token never stored on disk");

  let s = await checkAll();
  let a = s.accounts[0];
  ok(a && a.unread === 2 && a.folders[0].name === "Входящи", "counts, spam not counted, names decoded");
  eq(a.messages.map((m) => m.id), ["501", "502"], "lists the unread emails of the Inbox");
  eq(a.messages[1].from, "Bank evil", "sender name cleaned of bidi tricks");
  eq(a.messages[0].from, "Георги & Co", "entities in names decoded as text");
  ok(a.can.list, "list available");
  ok(!/acc[12]|ref[12]/.test(JSON.stringify(await browser.storage.session.get("state"))), "no token in the popup's state");
  ok(FX.requests.every((q) => /^https:\/\/(passport|apis)\.abv\.bg\//.test(q.url) && q.credentials === "omit" && q.redirect === "error"), "only ABV hosts, no cookies, no redirects");

  ok(!FX.requests.some((q) => /message\/get|move|mark|flag|send|delete/.test(q.url)), "checking makes reading calls only: nothing is changed, moved or sent");

  /* list not available: counts still work */
  const realFetch = window.fetch;
  window.fetch = async (u, i) => (/messages\/get\/list|bootstrap/.test(String(u)) ? new Response("{}", { status: 404 }) : realFetch(u, i));
  s = await checkAll();
  window.fetch = realFetch;
  ok(s.accounts[0].unread === 2 && !s.accounts[0].can.list && !s.accounts[0].error, "falls back to counts when ABV gives no list");
  ok(s.accounts[0].listError, "and says so instead of looking empty");
}

async function t_open() {
  FX.reset();
  const L = window.__log;
  const jwt = (sub, exp) => "x." + btoa(JSON.stringify({ sub, exp })).replace(/=+$/, "") + ".y";
  const tick = () => sleep(40);
  const hosts = async () => (await browser.storage.local.get("abvMailHosts")).abvMailHosts || {};
  const pend = async () => (await browser.storage.session.get("abvPendingOpen")).abvPendingOpen || {};
  const last = async () => (await browser.storage.session.get("abvLastOpen")).abvLastOpen || {};
  const fromHome = { id: browser.runtime.id, url: "https://home.abv.bg/", tab: { id: 99 } };
  const csListener = browser.runtime.onMessage._ls.find((f) => /abvHomePending/.test(String(f)));
  const cs = (msg) => csListener(msg, fromHome);
  await browser.storage.local.remove(["abvLoginHint", "abvMailHost", "abvMailHosts"]);
  await browser.storage.session.remove(["abvPendingOpen", "abvLastOpen"]);
  await send({ type: "abvSignIn", email: "me@abv.bg", password: "right" });
  window.__cookies = { _abv_home_auth_access: jwt("me@abv.bg", Date.now() / 1000 + 3600) };
  window.__tabs = [];

  /* 1. no webmail tab open: ABV's homepage, with a pending open for that tab */
  L.tabsCreated = []; L.tabsUpdated = [];
  let r = await send({ type: "openAccount", email: "me@abv.bg", target: { fid: "10", mid: "501" } });
  eq(L.tabsCreated.map((t) => t.url), ["https://home.abv.bg/"], "no webmail tab: ABV's homepage opens, never nm80 directly");
  ok(r && r.opened, "popup told it opened");
  let p = (await pend())[99];
  ok(p && p.kind === "home" && p.email === "me@abv.bg" && p.mid === "501" && p.until - Date.now() > 170000 && p.until - Date.now() <= 180000, "pending open kept for that tab, 3 minutes");
  ok(!(await browser.storage.local.get("abvLoginHint")).abvLoginHint, "signed in as this account: no sign-in hint");
  eq(await cs({ type: "abvHomePending" }), { email: "me@abv.bg", container: false }, "homepage script told the account to look for");
  ok(csListener({ type: "abvHomePending" }, { id: browser.runtime.id, url: "https://evil.example/", tab: { id: 99 } }) === undefined, "other pages get no answer");
  ok(csListener({ type: "abvHomePending" }, Object.assign({}, fromHome, { tab: { id: 98 } })) instanceof Promise, "answers per tab");
  eq(await csListener({ type: "abvHomePending" }, Object.assign({}, fromHome, { tab: { id: 98 } })), null, "a tab without a pending open: nothing to do");
  /* the script pressed НАПРЕД; ABV goes to the webmail; the tab moves on to the email */
  await cs({ type: "abvHomeReport", buttonFound: true, clicked: true });
  await window.__tabUpdated(99, { status: "complete" }, { id: 99, url: "https://home.abv.bg/" });
  await tick();
  ok(!L.tabsUpdated.length, "still on the homepage: nothing done");
  await window.__tabUpdated(99, { status: "complete" }, { id: 99, url: "https://nm80.abv.bg/Mail.html" });
  await tick();
  eq(L.tabsUpdated, [[99, { url: "https://nm80.abv.bg/Mail.html#message:fid/10:mid/501" }]], "webmail reached: that email is opened");
  eq(await hosts(), { "me@abv.bg": "nm80.abv.bg" }, "mail server learned on the way");
  ok(!(await pend())[99], "pending open cleared");
  let lo = await last();
  ok(lo.route === "home" && lo.buttonFound && lo.clicked && lo.reachedMail && lo.finalHostPath === "nm80.abv.bg/Mail.html", "last open recorded for diagnostics");
  await window.__tabUpdated(99, { status: "complete" }, { id: 99, url: "https://nm80.abv.bg/Mail.html" });
  await tick();
  eq(L.tabsUpdated.length, 1, "only once");

  /* 2. you press НАПРЕД yourself (button not found by the script): same result */
  await browser.storage.local.remove("abvMailHosts");
  L.tabsCreated = []; L.tabsUpdated = [];
  await send({ type: "openAccount", email: "me@abv.bg", target: { fid: "10", mid: "502" } });
  await cs({ type: "abvHomeReport", buttonFound: false, clicked: false });
  await window.__tabUpdated(99, { status: "complete" }, { id: 99, url: "https://nm80.abv.bg/Mail.html" });
  await tick();
  eq(L.tabsUpdated, [[99, { url: "https://nm80.abv.bg/Mail.html#message:fid/10:mid/502" }]], "pressed by hand: that email is opened");
  lo = await last();
  ok(lo.route === "home" && !lo.buttonFound && !lo.clicked && lo.reachedMail, "button not found is recorded");

  /* 3. webmail tab open: reused directly (only its #address changes) */
  window.__tabs = [{ id: 7, windowId: 1, active: false, url: "https://nm80.abv.bg/Mail.html" }];
  L.tabsCreated = []; L.tabsUpdated = [];
  await send({ type: "openAccount", email: "me@abv.bg", target: { fid: "10", mid: "503" } });
  ok(!L.tabsCreated.length && L.tabsUpdated[0][0] === 7 && L.tabsUpdated[0][1].url === "https://nm80.abv.bg/Mail.html#message:fid/10:mid/503", "open webmail tab is moved to the email");
  await window.__tabUpdated(7, { status: "complete" }, { id: 7, url: "https://nm80.abv.bg/Mail.html#message:fid/10:mid/503" });
  await tick();
  ok(!(await pend())[7] && L.tabsUpdated.length === 1, "stays on the webmail: nothing more");
  L.tabsUpdated = [];
  await send({ type: "openAccount", email: "me@abv.bg" });
  ok(L.tabsUpdated[0][0] === 7 && !L.tabsUpdated[0][1].url, "Open on abv.bg: webmail tab brought forward, not reloaded");
  /* 3b. the reused tab leaves the webmail: through the homepage, once */
  L.tabsUpdated = [];
  await send({ type: "openAccount", email: "me@abv.bg", target: { fid: "10", mid: "504" } });
  await window.__tabUpdated(7, { status: "complete" }, { id: 7, url: "https://home.abv.bg/" });
  await tick();
  eq(L.tabsUpdated[1], [7, { url: "https://home.abv.bg/" }], "sent away from the webmail: goes through ABV's homepage");
  ok((await pend())[7] && (await pend())[7].kind === "home" && (await pend())[7].restarted, "with a pending open");
  await window.__tabUpdated(7, { status: "complete" }, { id: 7, url: "https://nm80.abv.bg/Mail.html" });
  await tick();
  eq(L.tabsUpdated[2], [7, { url: "https://nm80.abv.bg/Mail.html#message:fid/10:mid/504" }], "then on to the email");
  window.__tabs = [];

  /* 4. another profile on the homepage: nothing pressed, server not taken */
  await browser.storage.local.remove("abvMailHosts");
  L.tabsUpdated = [];
  await send({ type: "openAccount", email: "me@abv.bg", target: { fid: "10", mid: "505" } });
  await cs({ type: "abvHomeReport", buttonFound: true, clicked: false, wrongProfile: true });
  ok((await pend())[99].wrongProfile && (await last()).wrongProfile, "other profile recorded");
  await window.__tabUpdated(99, { status: "complete" }, { id: 99, url: "https://nm12.abv.bg/Mail.html" });
  await tick();
  eq(await hosts(), {}, "other profile's webmail is not taken as yours");

  /* 5. expiry: after 3 minutes the pending open is dropped silently */
  L.tabsUpdated = [];
  await send({ type: "openAccount", email: "me@abv.bg", target: { fid: "10", mid: "506" } });
  const pp = await pend(); pp[99].until = Date.now() - 1;
  await browser.storage.session.set({ abvPendingOpen: pp });
  eq(await cs({ type: "abvHomePending" }), null, "expired: the homepage script does nothing");
  await window.__tabUpdated(99, { status: "complete" }, { id: 99, url: "https://nm80.abv.bg/Mail.html" });
  await tick();
  ok(!L.tabsUpdated.length, "expired: the tab is left alone");

  /* 6. signed out: the homepage shows ABV's sign-in with your address typed in */
  window.__cookies = {};
  await send({ type: "openAccount", email: "me@abv.bg", target: { fid: "10", mid: "507" } });
  const h = (await browser.storage.local.get("abvLoginHint")).abvLoginHint;
  ok(h && h.email === "me@abv.bg" && h.exp < Date.now() + 3 * 60000 && Object.keys(h).length === 2, "signed out: hint holds only the address, for 2 minutes");
  /* other account signed in: that profile is signed out first (see t_profiles) */
  window.__cookies = { _abv_home_auth_access: jwt("other@abv.bg", Date.now() / 1000 + 3600) };
  L.tabsCreated = [];
  await send({ type: "openAccount", email: "me@abv.bg", target: { fid: "10", mid: "508" } });
  eq(L.tabsCreated.map((t) => t.url), ["https://id.abv.bg/logout"], "other account signed in: its sign-out, then sign-in");
  await browser.storage.session.remove("abvPendingOpen");

  /* access to all of abv.bg given from a popup click: the background opens it once */
  window.__cookies = { _abv_home_auth_access: jwt("me@abv.bg", Date.now() / 1000 + 3600) };
  await browser.storage.local.set({ abvMailHosts: { "me@abv.bg": "nm80.abv.bg" } });
  window.__tabs = [{ id: 7, windowId: 1, active: false, url: "https://nm80.abv.bg/Mail.html" }];
  await browser.storage.session.set({ abvOpenAfterAccess: { email: "me@abv.bg", background: false, target: { fid: "10", mid: "509" }, until: Date.now() + 60000 } });
  L.tabsUpdated = []; L.tabsCreated = [];
  window.__granted = false;
  await browser.permissions.request({ origins: ["https://*.abv.bg/*"] });
  await tick();
  ok(L.tabsUpdated[0] && L.tabsUpdated[0][1].url === "https://nm80.abv.bg/Mail.html#message:fid/10:mid/509" && !L.tabsCreated.length, "access given (popup closed): the clicked email opens");
  ok(!(await browser.storage.session.get("abvOpenAfterAccess")).abvOpenAfterAccess, "only once");
  L.tabsUpdated = [];
  ok(!(await openAfterAccess()) && !L.tabsUpdated.length, "nothing stored: nothing opens");
  await browser.storage.session.set({ abvOpenAfterAccess: { email: "me@abv.bg", target: { fid: "10", mid: "510" }, until: Date.now() - 1 } });
  ok(!(await openAfterAccess()) && !L.tabsUpdated.length, "older than 2 minutes: dropped");
  window.__granted = false;
  await browser.storage.session.set({ abvOpenAfterAccess: { email: "me@abv.bg", target: { fid: "10", mid: "511" }, until: Date.now() + 60000 } });
  ok(!(await openAfterAccess()) && !L.tabsUpdated.length, "access refused: the background opens nothing (the popup does)");
  window.__granted = true;
  window.__tabs = [];
  await browser.storage.session.remove("abvOpenAfterAccess");

  /* learning from webmail tabs outside a pending open */
  window.__cookies = {};
  await browser.storage.session.remove("abvPendingOpen");
  await browser.storage.local.remove("abvMailHosts");
  await window.__tabUpdated(71, { status: "complete" }, { id: 71, url: "https://nm.abv.bg/Mail.html" });
  await tick();
  eq(await hosts(), {}, "bare nm.abv.bg: not learned");
  await window.__tabUpdated(71, { status: "complete" }, { id: 71, url: "https://nm80.abv.bg/Mail.html" });
  await tick();
  eq(await hosts(), { "me@abv.bg": "nm80.abv.bg" }, "one account, no marker: server learned from its webmail tab");
  /* typed in Settings */
  r = await send({ type: "abvSetMailHost", email: "me@abv.bg", host: " https://NM80.abv.bg/Mail.html " });
  ok(r.ok && r.host === "nm80.abv.bg", "address typed is cleaned");
  r = await send({ type: "abvSetMailHost", email: "me@abv.bg", host: "nm80.abv.bg" });
  ok(r.ok && r.host === "nm80.abv.bg", "nm80.abv.bg typed as is: stored as nm80.abv.bg");
  r = await send({ type: "abvSetMailHost", email: "me@abv.bg", host: "evil.example" });
  ok(!r.ok, "only abv.bg mail servers accepted");
  eq(Abv.cleanMailHost("nm7"), "nm7.abv.bg", "short form accepted");
  eq(Abv.cleanMailHost("nm.abv.bg"), "", "bare nm.abv.bg refused");
  window.__cookies = { _abv_home_auth_access: "garbage" };
  r = await send({ type: "openAccount", email: "me@abv.bg" });
  ok(r && r.ok, "broken marker does not throw");
  window.__cookies = {};
  await browser.storage.session.remove(["abvPendingOpen"]);
}

/* ABV's list answer in several shapes, and a broken one. */
/* Two ABV profiles, one signed in on abv.bg at a time: an email of one
   account never opens in the other profile's webmail. */
async function t_profiles() {
  const L = window.__log;
  const jwt = (sub) => "x." + btoa(JSON.stringify({ sub, exp: Date.now() / 1000 + 3600 })).replace(/=+$/, "") + ".y";
  const as = (who) => { window.__cookies = who ? { _abv_home_auth_access: jwt(who) } : {}; };
  const tick = () => sleep(40);
  const hosts = async () => (await browser.storage.local.get("abvMailHosts")).abvMailHosts || {};
  const pend = async () => (await browser.storage.session.get("abvPendingOpen")).abvPendingOpen || {};
  const hint = async () => (await browser.storage.local.get("abvLoginHint")).abvLoginHint || null;
  const csListener = browser.runtime.onMessage._ls.find((f) => /abvHomePending/.test(String(f)));
  const csHome = (msg) => csListener(msg, { id: browser.runtime.id, url: "https://home.abv.bg/", tab: { id: 99 } });
  const complete = async (id, url) => { window.__tabById = { [id]: { id, url } }; await window.__tabUpdated(id, { status: "complete" }, { id, url }); await tick(); };
  const reset = async (h) => {
    L.tabsCreated = []; L.tabsUpdated = [];
    await browser.storage.local.remove("abvLoginHint");
    await browser.storage.session.remove(["abvPendingOpen", "abvLastOpen"]);
    await browser.storage.local.set({ abvMailHosts: h || { "me@abv.bg": "nm80.abv.bg", "two@abv.bg": "nm80.abv.bg" } });
  };
  FX.reset();
  await send({ type: "abvSignIn", email: "me@abv.bg", password: "right" });
  await send({ type: "abvSignIn", email: "two@abv.bg", password: "right" });
  const mailTab = [{ id: 7, windowId: 1, active: false, url: "https://nm80.abv.bg/Mail.html" }];

  /* 1. the email's own profile is signed in: its webmail tab is reused */
  await reset(); as("me@abv.bg"); window.__tabs = mailTab;
  let r = await send({ type: "openAccount", email: "me@abv.bg", target: { fid: "10", mid: "601" } });
  ok(!L.tabsCreated.length && L.tabsUpdated[0][0] === 7 && L.tabsUpdated[0][1].url === "https://nm80.abv.bg/Mail.html#message:fid/10:mid/601" && !r.signIn,
    "matching profile: its open webmail tab moves to the email");
  ok(!(await hint()), "matching profile: no sign-in hint");

  /* 2. another profile signed in, its webmail tab open (same server) */
  await reset(); as("two@abv.bg"); window.__tabs = mailTab;
  r = await send({ type: "openAccount", email: "me@abv.bg", target: { fid: "10", mid: "602" } });
  ok(!L.tabsUpdated.some((u) => u[0] === 7), "other profile signed in: its webmail tab is not touched");
  eq(L.tabsCreated.map((t) => t.url), ["https://id.abv.bg/logout"], "other profile signed in: a new tab signs it out");
  ok(r && r.ok && r.signIn === "me@abv.bg", "popup told which address to sign in as");
  ok((await hint()) && (await hint()).email === "me@abv.bg", "this address will be typed in on the sign-in page");
  let p = (await pend())[99];
  ok(p && p.kind === "signout" && p.email === "me@abv.bg" && p.mid === "602" && p.until - Date.now() > 290000, "pending open kept for 5 minutes for signing in");
  eq(await csListener({ type: "abvHomePending" }, { id: browser.runtime.id, url: "https://id.abv.bg/login", tab: { id: 99 } }), { email: "me@abv.bg", container: false },
    "sign-in page script told which address to sign in as");
  ok(csListener({ type: "abvHomeReport", wrongProfile: true }, { id: browser.runtime.id, url: "https://id.abv.bg/login", tab: { id: 99 } }) === undefined,
    "reports only accepted from ABV's homepage");
  /* ABV's sign-out leads to its sign-in page: the tab waits there */
  await complete(99, "https://id.abv.bg/login?redirect=home");
  ok(!L.tabsUpdated.length && (await pend())[99].kind === "home", "signed out, on ABV's sign-in page: the tab waits there");
  /* you sign in as this account; ABV's homepage; НАПРЕД; the webmail */
  as("me@abv.bg");
  await complete(99, "https://home.abv.bg/");
  ok(!L.tabsUpdated.length, "homepage after sign-in: waits for НАПРЕД");
  await complete(99, "https://nm80.abv.bg/Mail.html");
  eq(L.tabsUpdated, [[99, { url: "https://nm80.abv.bg/Mail.html#message:fid/10:mid/602" }]], "signed in as this account: that email opens");
  eq((await hosts())["me@abv.bg"], "nm80.abv.bg", "server kept for this account");
  ok(!(await pend())[99], "pending open done");

  /* 2b. the sign-out ends somewhere else: on to home.abv.bg's sign-in */
  await reset(); as("two@abv.bg"); window.__tabs = [];
  await send({ type: "openAccount", email: "me@abv.bg", target: { fid: "10", mid: "603" } });
  as("");
  await complete(99, "https://www.abv.bg/");
  eq(L.tabsUpdated, [[99, { url: "https://home.abv.bg/" }]], "sign-out ended on another page: home.abv.bg's sign-in opens");
  /* 2c. the sign-out page stays: after a moment, home.abv.bg */
  await reset(); as("two@abv.bg");
  SIGNOUT_WAIT_MS = 60;
  await send({ type: "openAccount", email: "me@abv.bg", target: { fid: "10", mid: "604" } });
  as("");
  await complete(99, "https://id.abv.bg/logout");
  ok(!L.tabsUpdated.length, "sign-out page still showing: wait a moment");
  await sleep(150);
  eq(L.tabsUpdated, [[99, { url: "https://home.abv.bg/" }]], "sign-out page stayed: home.abv.bg's sign-in opens");
  SIGNOUT_WAIT_MS = 2500;
  /* 2d. you sign in as the other profile again: no loop */
  await complete(99, "https://home.abv.bg/");
  as("two@abv.bg");
  L.tabsUpdated = [];
  await complete(99, "https://nm80.abv.bg/Mail.html");
  ok(!L.tabsUpdated.length && !(await pend())[99], "signed in as the other profile again: left alone, no second sign-out");
  ok(!(await hosts())["me@abv.bg"] || (await hosts())["me@abv.bg"] === "nm80.abv.bg", "other profile's server not taken");

  /* 3. nobody signed in (or marker unreadable): a webmail tab is not reused */
  await reset(); as(""); window.__tabs = mailTab;
  r = await send({ type: "openAccount", email: "me@abv.bg", target: { fid: "10", mid: "605" } });
  ok(!L.tabsUpdated.length && L.tabsCreated.map((t) => t.url).join() === "https://home.abv.bg/" && !r.signIn,
    "nobody signed in: homepage (its sign-in), webmail tab not reused");
  ok((await hint()) && (await hint()).email === "me@abv.bg", "nobody signed in: address typed in on the sign-in");
  /* the homepage turns out to show another profile: signed out, then sign in */
  const rep = await csHome({ type: "abvHomeReport", buttonFound: true, clicked: false, wrongProfile: true });
  ok(rep && rep.signingOut && L.tabsUpdated[0][1].url === "https://id.abv.bg/logout" && (await pend())[99].kind === "signout",
    "homepage shows another profile: it is signed out");
  /* 3b. marker unreadable, НАПРЕД pressed, webmail of another profile reached */
  await reset({}); as(""); window.__tabs = [];
  await send({ type: "openAccount", email: "me@abv.bg", target: { fid: "10", mid: "606" } });
  as("two@abv.bg");
  await complete(99, "https://nm12.abv.bg/Mail.html");
  eq(await hosts(), {}, "another profile's webmail: its server is not taken as yours");
  ok(L.tabsUpdated.length === 1 && L.tabsUpdated[0][1].url === "https://id.abv.bg/logout", "another profile's webmail: the email is not opened there, that profile is signed out");

  /* 4. matching marker but the homepage text shows another address: nothing signed out */
  await reset(); as("me@abv.bg"); window.__tabs = [];
  await send({ type: "openAccount", email: "me@abv.bg", target: { fid: "10", mid: "607" } });
  const rep2 = await csHome({ type: "abvHomeReport", buttonFound: true, clicked: false, wrongProfile: true });
  ok(rep2 && !rep2.signingOut && !L.tabsUpdated.length, "marker says this account: never signed out on page text alone");

  window.__tabs = []; as("");
  await browser.storage.session.remove(["abvPendingOpen", "abvLastOpen"]);
  await browser.storage.local.remove(["abvLoginHint", "abvMailHosts"]);
  await send({ type: "abvRemove", email: "two@abv.bg" });
}

/* Firefox containers on: each ABV account in its own container, so no
   profile is ever signed out to open another one's email. */
async function t_containers() {
  const L = window.__log;
  const jwt = (sub) => "x." + btoa(JSON.stringify({ sub, exp: Date.now() / 1000 + 3600 })).replace(/=+$/, "") + ".y";
  const tick = () => sleep(40);
  const pend = async () => (await browser.storage.session.get("abvPendingOpen")).abvPendingOpen || {};
  const hint = async () => (await browser.storage.local.get("abvLoginHint")).abvLoginHint || null;
  const csListener = browser.runtime.onMessage._ls.find((f) => /abvHomePending/.test(String(f)));
  const complete = async (id, url, store) => { await window.__tabUpdated(id, { status: "complete" }, { id, url, cookieStoreId: store || "firefox-default" }); await tick(); };
  const clear = async () => {
    L.tabsCreated = []; L.tabsUpdated = [];
    await browser.storage.local.remove("abvLoginHint");
    await browser.storage.session.remove(["abvPendingOpen", "abvLastOpen"]);
  };
  FX.reset();
  await browser.storage.local.remove(["abvContainers", "abvMailHosts"]);
  await send({ type: "abvSignIn", email: "me@abv.bg", password: "right" });
  await send({ type: "abvSignIn", email: "two@abv.bg", password: "right" });
  await browser.storage.local.set({ abvMailHosts: { "me@abv.bg": "nm80.abv.bg", "two@abv.bg": "nm80.abv.bg" } });
  window.__containersOn = true; window.__containers = []; window.__cookieStores = {}; L.containersCreated = 0;
  window.__cookies = { _abv_home_auth_access: jwt("two@abv.bg") };   /* profile two signed in in normal tabs */
  const plainTab = { id: 7, windowId: 1, active: false, url: "https://nm80.abv.bg/Mail.html", cookieStoreId: "firefox-default" };
  window.__tabs = [plainTab];
  const allCreated = [];

  /* 1. the profile signed in in normal tabs: opens there, no container made */
  await clear();
  let r = await send({ type: "openAccount", email: "two@abv.bg", target: { fid: "10", mid: "701" } });
  ok(L.tabsUpdated[0][0] === 7 && /mid\/701$/.test(L.tabsUpdated[0][1].url) && !L.tabsCreated.length && !L.containersCreated && !r.signInOnce,
    "profile signed in in normal tabs: its webmail tab opens the email, no container");

  /* 2. another account, first time: its own container, nobody signed out */
  await clear();
  r = await send({ type: "openAccount", email: "me@abv.bg", target: { fid: "10", mid: "702" } });
  allCreated.push(...L.tabsCreated);
  eq(window.__containers.map((c) => [c.name, c.color]), [["ABV · me@abv.bg", "green"]], "first time: a container named after the address");
  eq(L.tabsCreated.map((t) => [t.url, t.cookieStoreId]), [["https://home.abv.bg/", "firefox-container-1"]], "opens ABV's homepage in that container, never a sign-out");
  ok(!L.tabsUpdated.length, "the other profile's webmail tab is not touched");
  ok(r.signInOnce === "me@abv.bg" && !r.signIn, "popup says: sign in once");
  ok((await hint()) && (await hint()).email === "me@abv.bg", "address typed in on the sign-in");
  eq(await csListener({ type: "abvHomePending" }, { id: browser.runtime.id, url: "https://home.abv.bg/", tab: { id: 99 } }), { email: "me@abv.bg", container: true },
    "page script told it is this account's own container");
  ok((await pend())[99].until - Date.now() > 290000, "5 minutes to sign in");
  /* you sign in there; НАПРЕД; the email opens */
  window.__cookieStores["firefox-container-1"] = { _abv_home_auth_access: jwt("me@abv.bg") };
  await complete(99, "https://home.abv.bg/", "firefox-container-1");
  await complete(99, "https://nm80.abv.bg/Mail.html", "firefox-container-1");
  eq(L.tabsUpdated, [[99, { url: "https://nm80.abv.bg/Mail.html#message:fid/10:mid/702" }]], "signed in in the container: the email opens");
  ok((await browser.storage.local.get("abvContainers")).abvContainers["me@abv.bg"] === "firefox-container-1", "container remembered for this account");

  /* 3. next time: straight to the email in the container's webmail tab */
  await clear();
  const boxTab = { id: 8, windowId: 1, active: false, url: "https://nm80.abv.bg/Mail.html", cookieStoreId: "firefox-container-1" };
  window.__tabs = [plainTab, boxTab];
  r = await send({ type: "openAccount", email: "me@abv.bg", target: { fid: "10", mid: "703" } });
  ok(L.tabsUpdated.length === 1 && L.tabsUpdated[0][0] === 8 && /mid\/703$/.test(L.tabsUpdated[0][1].url) && !L.tabsCreated.length && !r.signInOnce && L.containersCreated === 1,
    "next time: the container's webmail tab opens the email, no sign-in, no new container");
  /* no webmail tab open: homepage in the container, no sign-in asked */
  await clear(); window.__tabs = [plainTab];
  r = await send({ type: "openAccount", email: "me@abv.bg", target: { fid: "10", mid: "704" } });
  allCreated.push(...L.tabsCreated);
  ok(L.tabsCreated[0].cookieStoreId === "firefox-container-1" && !r.signInOnce && !(await hint()), "container signed in, no tab open: its homepage, no sign-in note");
  /* and the profile in normal tabs still opens there */
  await clear();
  await send({ type: "openAccount", email: "two@abv.bg", target: { fid: "10", mid: "705" } });
  ok(L.tabsUpdated[0][0] === 7, "the other profile still opens in normal tabs");
  ok(!allCreated.some((t) => /logout/.test(t.url)), "with containers nobody is ever signed out");

  /* 4. the right profile already signed in, marker with other case and spaces */
  await clear();
  window.__cookies = { _abv_home_auth_access: jwt("  Two@ABV.bg ") };
  r = await send({ type: "openAccount", email: "two@abv.bg", target: { fid: "10", mid: "706" } });
  ok(L.tabsUpdated[0][0] === 7 && !r.signInOnce && !r.signIn && !(await hint()), "marker in other case or with spaces: same account, no sign-in note");
  window.__cookies = { _abv_home_auth_access: jwt("two@abv.bg") };

  /* 5. container deleted by you: a new one is made */
  await clear(); window.__containers.length = 0;
  r = await send({ type: "openAccount", email: "me@abv.bg", target: { fid: "10", mid: "707" } });
  ok(L.tabsCreated[0].cookieStoreId === "firefox-container-2" && r.signInOnce === "me@abv.bg", "deleted container: made again, sign in once");

  /* 6. containers switched off in Firefox: one cookie jar, sign-out as before */
  await clear(); window.__containersOn = false; window.__containersApiOff = true;
  r = await send({ type: "openAccount", email: "me@abv.bg", target: { fid: "10", mid: "708" } });
  ok(L.tabsCreated.length === 1 && L.tabsCreated[0].url === "https://id.abv.bg/logout" && !L.tabsCreated[0].cookieStoreId && r.signIn === "me@abv.bg",
    "containers off: the other profile is signed out first (only way)");

  window.__containersApiOff = false; window.__tabs = []; window.__cookies = {}; window.__cookieStores = {};
  await browser.storage.session.remove(["abvPendingOpen", "abvLastOpen"]);
  await browser.storage.local.remove(["abvLoginHint", "abvMailHosts", "abvContainers"]);
  await send({ type: "abvRemove", email: "two@abv.bg" });
}

async function t_shapes() {
  const norm = (json) => Abv.findMessageArray(json).map((m) => Abv.normalizeMessage(m, "10")).filter(Boolean);
  /* ABV's real list rows (field names from a real account, values made up) */
  const real = (id, status) => ({ userId: 5, messageId: id, folderId: 10, folderName: "", status, reply: 0, forward: 0, priority: 3, flag: 0, attach: id % 2,
    type: 0, date: "13.12.2026 09:0" + (id % 10), size: 900, from: "Ана &lt;ana@abv.bg&gt;", fromEmailAddress: { name: "Ана", email: "ana@abv.bg", existent: true, fullAddress: "Ана &lt;ana@abv.bg&gt;" },
    to: "me@abv.bg", subject: "Тема " + id, msgstatus: "0", rawdate: "2026-12-13 09:00:0" + (id % 10), timestamp: 0, email: "ana@abv.bg", shortFrom: "Ана", shortTo: "me@abv.bg" });
  let rr = norm({ result: { messages: [real(1797150001, 0), real(1797150002, 1), real(1797150003, 1), real(1797150004, 0), real(1797150005, 1)], newItems: 2 } });
  ok(rr.length === 5 && rr[0].id === "1797150001" && rr[0].fid === "10" && rr[0].from === "Ана" && rr[0].fromEmail === "ana@abv.bg" && rr[0].subject === "Тема 1797150001" && rr[0].attachment && !rr[1].attachment,
    "real ABV rows: id, folder, sender, subject, attachment");
  eq(Abv.unreadStatus(rr, 2), 0, "status worked out: 0 = unread when 2 rows have 0 and ABV counts 2");
  const uo = Abv.unreadOnly(rr, 2, 10);
  ok(!uo.guessed && uo.messages.map((m) => m.id).join() === "1797150001,1797150004", "real ABV rows: only the unread ones shown");
  rr = norm({ result: { messages: [real(1, 1), real(2, 0), real(3, 0), real(4, 0)] } });
  eq(Abv.unreadStatus(rr, 1), 1, "status worked out the other way round");
  rr = norm({ result: { messages: [real(1, 1), real(2, 0)] } });
  eq(Abv.unreadStatus(rr, 5), null, "can't tell: no guess from status");
  ok(Abv.unreadOnly(rr, 5, 10).guessed, "and the newest are shown as before");
  const det = Abv.normalizeDetail(Abv.findMessageObject({ result: { message: { folderId: 10, messageId: 77, subject: "S", body: "<p>x</p>", fromEmailAddress: { name: "A", email: "a@abv.bg" },
    attachments: [{ messageId: 77, folderId: 10, attachmentId: 0, fileName: "plan.pdf", contentType: "application/pdf", size: 1200, status: 0 }, { messageId: 77, folderId: 10, attachmentId: 3, fileName: "b.jpg", size: 5 }] } } }), "10", "77");
  ok(det && det.attachments.length === 2 && det.attachments[0].aid === "0" && det.attachments[0].name === "plan.pdf" && det.attachments[1].aid === "3", "real ABV attachments: attachmentId and fileName");
  /* A: snake_case, separate sender fields, read flag as text, time in ms */
  let rows = norm({ status: "ok", result: { messages: [
    { msg_id: "71", subject: "A1", from_name: "Ана", from_email: "Ana@abv.bg", received_date: "1765000000000", is_read: "0", has_attachments: "1", short_text: "здрасти" },
    { msg_id: "72", subject: "A2", from_name: "", from_email: "x@abv.bg", received_date: "1764990000000", is_read: "1" }
  ] } });
  ok(rows.length === 2 && rows[0].id === "71" && rows[0].from === "Ана" && rows[0].fromEmail === "ana@abv.bg" && rows[0].unread && rows[0].unreadKnown &&
    rows[0].attachment && rows[0].snippet === "здрасти" && rows[0].time === 1765000000000 && !rows[1].unread, "shape A: snake_case fields");
  /* B: messages keyed by id, CamelCase, IMAP-like flags */
  rows = norm({ Result: { Data: { "81": { MsgId: 81, Subject: "B1 &#1041;", Sender: { Name: "Bob", Address: "bob@abv.bg" }, Date: "2026-12-12 10:00:00", Flags: ["\\Seen"] },
    "82": { MsgId: 82, Subject: "B2", Sender: "Eve <eve@abv.bg>", Date: "2026-12-12 11:00:00", Flags: [] } } } });
  ok(rows.length === 2 && rows[0].subject === "B1 Б" && rows[0].from === "Bob" && !rows[0].unread && rows[0].unreadKnown, "shape B: keyed by id, CamelCase, \\Seen flag");
  /* C: no read flag at all: newest are shown, as many as ABV counts */
  rows = norm({ result: { list: [{ id: 1, subject: "old", from: "a@b.bg", date: 1000000000 }, { id: 2, subject: "new", from: "a@b.bg", date: 1765000000 }, { id: 3, subject: "mid", from: "a@b.bg", date: 1500000000 }] } });
  ok(rows.every((m) => !m.unreadKnown), "shape C: no read flag detected");
  let u = Abv.unreadOnly(rows, 2, 10);
  ok(u.guessed && u.messages.map((m) => m.id).join() === "2,3" && u.messages.every((m) => m.unread), "shape C: newest N shown when flags unknown");
  u = Abv.unreadOnly(norm({ result: { messages: [{ id: 5, subject: "s", from: "a@b.bg", new: 1 }, { id: 6, subject: "t", from: "a@b.bg", new: 0 }] } }), 9, 10);
  ok(!u.guessed && u.messages.length === 1 && u.messages[0].id === "5", "known flags: only unread kept");
  /* broken: nothing that looks like a message */
  eq(norm({ result: { foo: [{ bar: 1 }], total: 3 } }), [], "broken shape: no rows");
  ok(Abv.hasEmptyList({ result: { messages: [] } }) && !Abv.hasEmptyList({ result: { foo: 1 } }), "empty list told apart from an unknown shape");
  /* message/get without an id inside the body */
  const raw = Abv.findMessageObject({ result: { message: { subject: "S", body_html: "<p>x</p>", from: "a@b.bg" } } });
  const d = raw && Abv.normalizeDetail(raw, "10", "77");
  ok(d && d.id === "77" && d.html === "<p>x</p>", "email body found without an id field");
  /* shape report keeps no values */
  const rep = JSON.stringify(Abv.shape({ result: { messages: [{ id: 9, subject: "Тайна", from: "spy@abv.bg", "spy@abv.bg": 1, date: 1765000000, seen: "0", access_token: "tok123" }] } }));
  ok(!/Тайна|spy|tok123|1765000000/.test(rep) && /"subject":"string"/.test(rep) && /"\[array\]":1/.test(rep) && /<key>/.test(rep), "shape report has key names and types only");
}

async function t_listProblem() {
  FX.reset();
  await browser.storage.local.set({ options: { sound: "none" } });
  await send({ type: "abvSignIn", email: "me@abv.bg", password: "right" });
  const realFetch = window.fetch;
  /* list answers 200 but in a shape nobody knows */
  window.fetch = async (u, i) => (/messages\/get\/list|bootstrap/.test(String(u)) ? new Response(JSON.stringify({ result: { weird: [{ a: 1 }] } }), { status: 200 }) : realFetch(u, i));
  let s = await checkAll();
  ok(s.accounts[0].unread === 2 && s.accounts[0].listError && !s.accounts[0].error, "unknown list shape: counts kept, plain error set");
  /* list answers with an empty list while ABV counts unread mail */
  window.fetch = async (u, i) => (/messages\/get\/list|bootstrap/.test(String(u)) ? new Response(JSON.stringify({ result: { messages: [] } }), { status: 200 }) : realFetch(u, i));
  s = await checkAll();
  ok(s.accounts[0].can.list && s.accounts[0].listError, "empty list with unread mail: error set, not silent");
  /* rows without read flags: the newest ones are shown */
  window.fetch = async (u, i) => (/messages\/get\/list/.test(String(u)) ? new Response(JSON.stringify({ result: { items: [{ id: 1, subject: "a", from: "a@b.bg", date: 1765000000 }, { id: 2, subject: "b", from: "a@b.bg", date: 1765000100 }, { id: 3, subject: "c", from: "a@b.bg", date: 1700000000 }] } }), { status: 200 }) : realFetch(u, i));
  s = await checkAll();
  ok(s.accounts[0].unreadGuessed && s.accounts[0].messages.map((m) => m.id).join() === "2,1" && !s.accounts[0].listError, "no read flags: newest shown, as many as unread");
  window.fetch = realFetch;
  /* diagnostic info: structure only */
  const r = await send({ type: "abvDiagnose", email: "me@abv.bg" });
  ok(r.ok && /messages\/get\/list/.test(r.text) && /rowsFound/.test(r.text) && /"message"/.test(r.text), "diagnostic runs list and one email call");
  ok(!/Среща|georgi|Георги|acc1|acc2|ref1|ref2|Здравей/.test(r.text), "diagnostic holds no email content and no token");
  ok(FX.requests.filter((q) => /message\/get$/.test(q.url)).every((q) => /read=0/.test(q.body)), "diagnostic never marks an email as read");
  const rep = JSON.parse(r.text);
  ok(rep.addonVersion === MC.VERSION && "mailServer" in rep && "abvSignedIn" in rep && !/me@abv\.bg/.test(r.text), "diagnostic shows version, server and sign-in state, no address");
  /* several accounts, marker unreadable: a webmail tab goes to the only one without a server */
  await send({ type: "abvSignIn", email: "you@abv.bg", password: "right" });
  window.__cookies = {};
  await browser.storage.local.set({ abvMailHosts: { "me@abv.bg": "nm80.abv.bg" } });
  await window.__tabUpdated(72, { status: "complete" }, { id: 72, url: "https://nm12.abv.bg/Mail.html" });
  await sleep(30);
  eq((await browser.storage.local.get("abvMailHosts")).abvMailHosts, { "me@abv.bg": "nm80.abv.bg", "you@abv.bg": "nm12.abv.bg" }, "two accounts: webmail tab given to the one without a server");
  await window.__tabUpdated(73, { status: "complete" }, { id: 73, url: "https://nm33.abv.bg/Mail.html" });
  await sleep(30);
  eq((await browser.storage.local.get("abvMailHosts")).abvMailHosts, { "me@abv.bg": "nm80.abv.bg", "you@abv.bg": "nm12.abv.bg" }, "both known: an unknown tab changes nothing");
  await send({ type: "abvRemove", email: "you@abv.bg" });
  await browser.storage.local.remove("abvMailHosts");
}

async function t_prefill() {
  /* Run the content script on a copy of ABV's sign-in form. */
  const frame = document.createElement("iframe");
  document.body.append(frame);
  const w = frame.contentWindow;
  w.browser = browser;
  w.document.body.innerHTML = '<form><input id="username"><input id="password" type="password"></form>';
  await browser.storage.local.set({ abvLoginHint: { email: "me@abv.bg", exp: Date.now() + 60000 } });
  w.eval(window.__prefillSource);
  await sleep(100);
  eq(w.document.getElementById("username").value, "me@abv.bg", "address typed into ABV's sign-in form");
  eq(w.document.getElementById("password").value, "", "password never touched");
  ok(!(await browser.storage.local.get("abvLoginHint")).abvLoginHint, "hint used once, then removed");
  w.document.body.innerHTML = '<form><input id="username"></form>';
  await browser.storage.local.set({ abvLoginHint: { email: "me@abv.bg", exp: Date.now() - 1 } });
  w.eval(window.__prefillSource);
  await sleep(100);
  eq(w.document.getElementById("username").value, "", "expired hint ignored");
}

async function t_messages() {
  const listener = browser.runtime.onMessage._ls[0];
  ok(listener({ type: "getState" }, { id: "other@addon", url: "moz-extension://other/x.html" }) === undefined, "message from other add-on ignored");
  ok(listener({ type: "getState" }, { id: browser.runtime.id, url: "https://evil.example/" }) === undefined, "message from web page ignored");
}

async function t_options11() {
  const n = MC.normalizeOptions({ density: "huge", popupView: "x", accountColors: { "Me@ABV.bg": "#2e8540", "bad": "#2e8540", "x@abv.bg": "red" }, autoAdvance: "nope" });
  eq([n.density, n.popupView, n.autoAdvance], ["comfortable", "single", "next"], "new popup options validated");
  eq(n.accountColors, { "me@abv.bg": "#2e8540" }, "account colours: only known colours for real addresses");
  ok(!n.markReadOnOpen && !n.alwaysLoadImages, "mark read on open and remote images are off by default");
  eq(MC.initial("  \"Георги\" "), "Г", "initial of a Bulgarian name");
  ok(MC.snoozeTime("tomorrow") > Date.now() && new Date(MC.snoozeTime("tomorrow")).getHours() === 8, "snooze tomorrow at 8:00");
}

async function t_reading() {
  FX.reset();
  await browser.storage.local.set({ options: { sound: "none", notify: true } });
  let s = await checkAll();
  const acc = s.accounts[0];
  ok(acc && acc.id === "abv:me@abv.bg" && acc.messages.length === 2, "signed-in account ready");
  FX.requests = [];
  let r = await send({ type: "read", accountId: acc.id, fid: "10", id: "501" });
  ok(r.ok && r.message.subject === "Среща в петък" && /петък/.test(r.message.html), "reads one email for the popup");
  eq(r.message.attachments.map((a) => [a.name, a.size]), [["plan.pdf", 2048]], "attachment names and sizes");
  ok(r.markedRead, "opening an unread email counts as reading it (ABV marks it read itself)");
  s = await send({ type: "getState" });
  ok(!s.accounts[0].messages.some((m) => m.id === "501") && s.accounts[0].unread === acc.unread - 1, "opened email leaves the unread list and the count drops at once");
  ok(s.accounts[0].folders.find((f) => f.id === "10").unread === acc.folders.find((f) => f.id === "10").unread - 1, "folder count drops too");
  const lastBadge = window.__log.badge[window.__log.badge.length - 1];
  ok(String(lastBadge) === String(acc.unread - 1), "toolbar badge drops at once (" + lastBadge + ")");
  eq((await browser.storage.session.get("abvReadIds")).abvReadIds["me@abv.bg"], ["501"], "opened id remembered as read");
  s = await checkAll();
  ok(!s.accounts[0].messages.some((m) => m.id === "501"), "stays out after the next check even though ABV still lists it unread");
  await browser.storage.session.remove("abvReadIds");
  s = await checkAll();
  ok(/Me/.test(r.message.to) && /other@abv\.bg/.test(r.message.cc), "to and cc as text");
  const q = FX.requests.find((x) => /message\/get/.test(x.url));
  ok(q && new URLSearchParams(q.body).get("read") === "0", "reading alone asks ABV not to mark it read");
  ok(FX.abv.messages[0].new === 1, "email still unread after reading without marking");
  const clean = Sanitize.html(r.message.html, { loadImages: false });
  ok(!/<script|onclick|alert\(1\)/i.test(clean.doc) && clean.blocked === 1, "body cleaned: no script, no handlers, remote image blocked");
  ok(/sandbox|Content-Security-Policy/i.test(clean.doc), "cleaned page carries its own security policy");
  r = await send({ type: "read", accountId: acc.id, fid: "10", id: "503" });
  ok(r.ok && r.message.html === "" && /Plain <b>text<\/b> body/.test(r.message.text), "plain-text email kept as text, not HTML");
  r = await send({ type: "read", accountId: acc.id, fid: "10", id: "1 OR 1=1" });
  ok(!r.ok, "bad email id refused before any request");
  r = await send({ type: "read", accountId: "abv:nobody@abv.bg", fid: "10", id: "501" });
  ok(!r.ok, "unknown account refused");

  /* mark as read, checked against a fresh list */
  r = await send({ type: "markRead", accountId: acc.id, fid: "10", id: "501" });
  s = await send({ type: "getState" });
  ok(r.ok && FX.abv.messages[0].new === 0, "mark as read changes ABV");
  ok(!s.accounts[0].messages.some((m) => m.id === "501") && s.accounts[0].unread === 1, "and the list and count follow");
  FX.abv.ignoreRead = true;
  r = await send({ type: "markRead", accountId: acc.id, fid: "10", id: "502" });
  ok(!r.ok && /did not mark/.test(r.error), "says so when ABV ignores mark as read");
  FX.abv.ignoreRead = false;
  r = await send({ type: "read", accountId: acc.id, fid: "10", id: "502", markRead: true });
  s = await send({ type: "getState" });
  ok(r.ok && FX.abv.messages[1].new === 0 && !s.accounts[0].messages.length, "open and mark as read in one step");
  ok(!FX.requests.some((x) => /move|mark\/|flag|send|delete/.test(x.url)), "no move, flag, send or delete calls ever");

  /* an expired short-lived key is renewed */
  await sleep(100);
  await browser.storage.session.set({ abvSessions: { "me@abv.bg": { accessToken: "old", expiresAt: Date.now() - 1 } } });
  FX.requests = [];
  r = await send({ type: "read", accountId: acc.id, fid: "10", id: "503" });
  ok(r.ok && FX.requests[0].url.includes("passport.abv.bg"), "expired key renewed before reading");
  ok(!JSON.stringify(await browser.storage.local.get(null)).includes("acc2"), "renewed key not written to disk");
}

async function t_folders_snooze() {
  FX.reset();
  FX.abv.folders.push({ id: 30, name: "Бюлетини", newItems: 1 });
  FX.abv.messages.push({ id: 601, fid: 30, subject: "Седмичен бюлетин", from: "news@shop.example", date: Math.floor(Date.now() / 1000) - 60, new: 1 });
  let s = await checkAll();
  const acc = s.accounts[0];
  ok(acc.folders.some((f) => f.id === "30" && f.unread === 1), "other folders with new mail are listed");
  let r = await send({ type: "folder", accountId: acc.id, fid: "30" });
  ok(r.ok && r.account.messages.length === 1 && r.account.messages[0].id === "601" && r.account.unread === 1, "shows the unread email of another folder");
  /* opening an email of another folder: ABV marks it read, its own list may lag behind */
  r = await send({ type: "read", accountId: acc.id, fid: "30", id: "601" });
  ok(r.ok && r.markedRead, "opening an unread email of another folder counts as reading it");
  r = await send({ type: "folder", accountId: acc.id, fid: "30" });
  ok(r.ok && !r.account.messages.length, "and it is no longer listed as unread in that folder");
  await sleep(100);
  await browser.storage.session.remove("abvReadIds");
  r = await send({ type: "folder", accountId: acc.id, fid: "../x" });
  ok(!r.ok, "bad folder id refused");

  const until = Date.now() + 3 * 3600000;
  r = await send({ type: "snooze", accountId: acc.id, fid: "10", id: "502", until });
  s = await send({ type: "getState" });
  ok(r.ok && !s.accounts[0].messages.some((m) => m.id === "502") && s.accounts[0].unread === acc.unread - 1, "snooze hides the email and lowers the count");
  s = await checkAll();
  ok(!s.accounts[0].messages.some((m) => m.id === "502"), "stays hidden after the next check");
  const stored = (await browser.storage.local.get("snoozed")).snoozed;
  eq(Object.keys(stored[0]).sort(), ["accountId", "id", "until"], "only account, id and time stored on disk");
  let list = await send({ type: "snoozed" });
  ok(list.length === 1 && list[0].subject === "Фактура", "Snoozed list shows the subject from memory");
  ok(window.__log.alarms["snooze-wake"], "wake-up alarm set");
  r = await send({ type: "snooze", accountId: acc.id, fid: "10", id: "501", until: Date.now() - 5 });
  ok(!r.ok, "snooze into the past refused");
  r = await send({ type: "snooze", accountId: acc.id, fid: "30", id: "601", until, info: { from: "news@shop.example", subject: "Седмичен бюлетин\u202e" } });
  list = await send({ type: "snoozed" });
  ok(r.ok && list.some((x) => x.id === "601" && x.subject === "Седмичен бюлетин"), "snooze from another folder keeps cleaned details");
  await send({ type: "unsnooze", accountId: acc.id, id: "601" });
  /* undo */
  await send({ type: "unsnooze", accountId: acc.id, id: "502" });
  s = await send({ type: "getState" });
  ok(s.accounts[0].messages.some((m) => m.id === "502") && s.accounts[0].unread === acc.unread, "undo brings it back");
  /* waking up */
  await send({ type: "snooze", accountId: acc.id, fid: "10", id: "502", until });
  const l = await browser.storage.local.get("snoozed");
  l.snoozed[0].until = Date.now() - 1000;
  await browser.storage.local.set({ snoozed: l.snoozed });
  window.__log.notifications = [];
  await wakeSnoozed();
  s = await send({ type: "getState" });
  ok(s.accounts[0].messages.some((m) => m.id === "502"), "comes back at the chosen time");
  ok(window.__log.notifications.some((n) => /^Back from snooze/.test(n.title)), "with a notification");
}

async function t_v116() {
  /* webmail addresses, as ABV's own webmail builds them */
  eq(Abv.mailUrl("nm80.abv.bg", "10", "12345"), "https://nm80.abv.bg/Mail.html#message:fid/10:mid/12345", "email address in the webmail");
  eq(Abv.mailUrl("nm80.abv.bg", "11", ""), "https://nm80.abv.bg/Mail.html#inbox:fid/11", "folder address in the webmail");
  eq(Abv.mailUrl("evil.example", "", ""), "", "only abv.bg mail servers used");
  eq(Abv.mailUrl("nm.abv.bg", "10", "5"), "", "bare nm.abv.bg never used");
  eq(Abv.mailUrl("nm80.abv.bg", "10", "x:y"), "https://nm80.abv.bg/Mail.html#inbox:fid/10", "odd email id never put in the address");
  eq(Abv.attachmentUrl("nm80.abv.bg", "10", "5", "2", "план.pdf"), "https://nm80.abv.bg/email/dl?mid=5&fid=10&aid=2&an=%D0%BF%D0%BB%D0%B0%D0%BD.pdf", "attachment download address");
  eq(Abv.attachmentUrl("nm80.abv.bg", "10", "5", "", "a"), "", "no attachment id, no download address");
  ok(!/token|acc1/.test(Abv.attachmentUrl("nm80.abv.bg", "10", "5", "2", "a")), "no token in webmail addresses");
  /* remembered-read ids with rows that carry no read flag */
  const rows = [3, 2, 1].map((i) => Abv.normalizeMessage({ id: i, subject: "s" + i, from: "a@b.bg", date: 1765000000 + i }, "10"));
  const opened = new Set(["3"]);
  const u = Abv.unreadOnly(rows.filter((m) => !opened.has(m.id)), 1, 10);
  eq(u.messages.map((m) => m.id), ["2"], "flagless rows: an opened email is not shown again as one of the newest");

  FX.reset();
  await browser.storage.local.set({ options: { sound: "none" } });
  await send({ type: "abvSignIn", email: "me@abv.bg", password: "right" });
  let s = await checkAll();
  const acc = s.accounts[0];
  const L = window.__log;
  const jwt = (sub, exp) => "x." + btoa(JSON.stringify({ sub, exp })).replace(/=+$/, "") + ".y";
  window.__cookies = { _abv_home_auth_access: jwt("me@abv.bg", Date.now() / 1000 + 3600) };
  /* attachments: only with the webmail open (its session), else the email opens through the portal */
  await browser.storage.local.set({ abvMailHosts: { "me@abv.bg": "nm80.abv.bg" } });
  window.__tabs = [{ id: 7, windowId: 1, active: false, url: "https://nm80.abv.bg/Mail.html#inbox:fid/10" }];
  L.tabsCreated = [];
  let r = await send({ type: "download", accountId: acc.id, fid: "10", id: "501", aid: "2", name: "plan.pdf" });
  ok(r.ok && !r.opened && L.tabsCreated[0].url === "https://nm80.abv.bg/email/dl?mid=501&fid=10&aid=2&an=plan.pdf" && L.tabsCreated[0].active === false, "attachment downloads from your open ABV webmail");
  window.__tabs = [];
  L.tabsCreated = []; L.tabsUpdated = [];
  r = await send({ type: "download", accountId: acc.id, fid: "10", id: "501", aid: "2", name: "plan.pdf" });
  ok(r.ok && r.opened && L.tabsCreated[0].url === "https://home.abv.bg/" && !L.tabsCreated.some((t) => /email\/dl/.test(t.url)), "no webmail open: no download URL, opens the email through ABV's homepage");
  window.__cookies = {};
  window.__tabs = [{ id: 7, windowId: 1, active: false, url: "https://nm80.abv.bg/Mail.html" }];
  L.tabsCreated = []; L.tabsUpdated = [];
  r = await send({ type: "download", accountId: acc.id, fid: "10", id: "501", aid: "2", name: "plan.pdf" });
  ok(r.ok && !r.opened && L.tabsCreated[0] && L.tabsCreated[0].url === "https://nm80.abv.bg/email/dl?mid=501&fid=10&aid=2&an=plan.pdf", "marker unreadable, webmail open: downloads");
  window.__cookies = { _abv_home_auth_access: "x." + btoa(JSON.stringify({ sub: "other@abv.bg", exp: Date.now() / 1000 + 3600 })).replace(/=+$/, "") + ".y" };
  L.tabsCreated = []; L.tabsUpdated = [];
  r = await send({ type: "download", accountId: acc.id, fid: "10", id: "501", aid: "2", name: "plan.pdf" });
  ok(r.ok && r.opened && !L.tabsCreated.some((t) => /email\/dl/.test(t.url)), "another account signed in: no download URL, opens the email instead");
  window.__cookies = {};
  await browser.storage.local.remove(["abvMailHosts", "abvMailHost"]);
  window.__tabs = [];
  L.tabsCreated = [];
  r = await send({ type: "download", accountId: acc.id, fid: "10", id: "501", aid: "2", name: "plan.pdf" });
  ok(r.ok && r.opened && L.tabsCreated[0].url === "https://home.abv.bg/", "server unknown: opens the email through ABV's homepage");
  await browser.storage.local.set({ abvMailHosts: { "me@abv.bg": "nm80.abv.bg" } });
  window.__tabs = [];
  r = await send({ type: "download", accountId: acc.id, fid: "10", id: "501", aid: "../x", name: "a" });
  ok(r.ok && r.opened, "bad attachment id: opens the email instead");
  window.__cookies = {};
}

async function t_more() {
  FX.reset();
  const S = browser.storage.session;
  await S.clear();
  await browser.storage.local.set({ snoozed: [] });
  browser.extension = { getViews: () => [{ location: { pathname: "/popup.html" } }] };
  const now = Math.floor(Date.now() / 1000);
  /* 200 emails, newest first; the first 87 odd rows are unread, read mail in between */
  const fill = () => { FX.abv.messages = Array.from({ length: 200 }, (x, i) => ({ id: 1000 + i, fid: 10, subject: "M" + i, from: "a@b.bg", date: now - (i + 1) * 600, new: i % 2 && i < 174 ? 1 : 0 })); };
  fill();
  await browser.runtime.sendMessage({ type: "abvSignIn", email: "me@abv.bg", password: "right" });
  await idle();
  await checkAll();
  const id = "abv:me@abv.bg";
  const send = (m) => browser.runtime.sendMessage(m);
  const me = async () => (await getState()).accounts.find((x) => x.id === id);
  let a = await me();
  eq([a.messages.length, a.unread, a.left, a.more], [10, 87, 77, true], "abv: 10 of 87 listed, 77 offered");
  const n0 = __log.notifications.length;
  for (const m of a.messages) await send({ type: "read", accountId: id, fid: "10", id: m.id, markRead: true });
  await sleep(100); await idle();
  a = await me();
  eq([a.messages.length, a.messages[0].subject, a.unread, a.left], [10, "M21", 77, 67], "abv: after reading the first 10, the next 10 are listed");
  eq(__log.notifications.length, n0, "abv: no notification for older mail that moved up");
  let r = await send({ type: "more", accountId: id });
  a = await me();
  eq([r.ok, a.messages.length, a.left], [true, 35, 42], "abv: show more adds 25");
  await checkAll();
  eq((await me()).messages.length, 35, "abv: loaded extras survive a periodic check");
  FX.abv.failOffset = true;
  await send({ type: "snooze", accountId: id, fid: "10", id: a.messages[0].id, until: Date.now() + 3600000 });
  await sleep(50); await idle();
  a = await me();
  r = await send({ type: "more", accountId: id });
  ok(!r.ok && r.error && !(await me()).error && (await me()).messages.length >= a.messages.length, "abv: failed load gives an error, the list stays");
  FX.abv.failOffset = false;
  for (let i = 0; i < 5 && (!i || a.more); i++) { await send({ type: "more", accountId: id }); a = await me(); }
  eq([a.messages.length, new Set(a.messages.map((m) => m.id)).size, a.unread, a.left, a.more], [76, 76, 76, 0, false], "abv: paged to the end, no doubles, snoozed one left out");
  await checkAll();
  eq([__log.notifications.length, await newCount(await getState())], [n0, 0], "abv: still nothing counted as new");
  await send({ type: "opened" });
  a = await me();
  eq([a.messages.length, a.unread, a.left, a.more], [10, 76, 66, true], "abv: a newly opened popup starts with 10 again");

  /* ABV's real rows: status 0/1 and nothing that says which one is unread */
  const real = (v) => FX.abv.messages.map((m, i) => ({ id: m.id, fid: 10, subject: m.subject, from: m.from, date: m.date, status: i % 2 && i < 174 ? v : 1 - v }));
  for (const v of [1, 0]) {
    await S.remove(["abvReadIds", "listWant"]);
    await browser.storage.local.set({ snoozed: [] });
    fill();
    FX.abv.messages = real(v);
    FX.abv.folders[0].newItems = 87;
    FX.abv.realCount = true;
    await checkAll();
    a = await me();
    eq([a.unreadGuessed, a.messages.length, a.messages[1].subject, a.left, a.more], [false, 10, "M3", 77, true], "abv: status " + v + " = unread is worked out from a longer list");
    await send({ type: "more", accountId: id });
    eq((await me()).messages.length, 35, "abv: show more with status " + v + " rows");
  }
  FX.abv.realCount = false;

  /* if ABV ignores the offset, stop asking and leave the rest to abv.bg */
  await browser.storage.local.set({ snoozed: [] });
  await S.remove(["abvReadIds", "listWant"]);
  fill();
  FX.abv.noOffset = true;
  await send({ type: "more", accountId: id });
  a = await me();
  eq([a.messages.length, a.more], [25, false], "abv: offset not supported: lists what one page holds, no Show more");
  FX.abv.noOffset = false;

  /* another folder on screen */
  FX.abv.messages.forEach((m) => { m.fid = 20; });
  await checkAll();
  let v = await send({ type: "folder", accountId: id, fid: "20" });
  ok(v.ok && v.account.messages.length === 20 && v.account.more && v.account.left === 67, "abv: folder view offers more");
  v = await send({ type: "folder", accountId: id, fid: "20", want: 45 });
  ok(v.ok && v.account.messages.length === 45 && v.account.left === 42, "abv: folder view gets longer");
  delete browser.extension;
  FX.reset();
}

(async () => {
  for (const t of [t_unsub, t_util, t_abvParse, t_shapes, t_abv, t_listProblem, t_open, t_profiles, t_containers, t_prefill, t_messages, t_options11, t_reading, t_folders_snooze, t_v116, t_more]) {
    try { await t(); } catch (e) { results.push({ ok: false, name: t.name + " threw: " + e.message + " " + (e.stack || "").split("\n")[1] }); }
  }
  window.__done = true;
})();
