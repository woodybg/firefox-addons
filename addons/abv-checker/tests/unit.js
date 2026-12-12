"use strict";
/* global MC, Abv, FX, checkAll, openAccount */
const results = [];
window.__results = results;
function ok(cond, name) { results.push({ ok: !!cond, name }); }
function eq(a, b, name) { const p = JSON.stringify(a) === JSON.stringify(b); results.push({ ok: p, name: name + (p ? "" : ` (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`) }); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const send = (m) => browser.runtime.sendMessage(m);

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
}

async function t_open() {
  FX.reset();
  const L = window.__log;
  const jwt = (sub, exp) => "x." + btoa(JSON.stringify({ sub, exp })).replace(/=+$/, "") + ".y";
  /* signed in to this account: open it, no sign-in hint left behind */
  window.__cookies = { _abv_home_auth_access: jwt("me@abv.bg", Date.now() / 1000 + 3600) };
  L.tabsCreated = []; await browser.storage.local.remove("abvLoginHint");
  await send({ type: "openAccount", email: "me@abv.bg" });
  eq(L.tabsCreated[0] && L.tabsCreated[0].url, "https://home.abv.bg/", "signed in: opens abv.bg directly");
  ok(!(await browser.storage.local.get("abvLoginHint")).abvLoginHint, "signed in: no address hint stored");
  /* signed in to another account: sign that one out, address typed in for this one */
  window.__cookies = { _abv_home_auth_access: jwt("other@abv.bg", Date.now() / 1000 + 3600) };
  L.tabsCreated = [];
  await send({ type: "openAccount", email: "me@abv.bg" });
  eq(L.tabsCreated[0] && L.tabsCreated[0].url, "https://id.abv.bg/logout", "other account signed in: signs it out first");
  const h = (await browser.storage.local.get("abvLoginHint")).abvLoginHint;
  ok(h && h.email === "me@abv.bg" && h.exp > Date.now() && h.exp < Date.now() + 3 * 60000 && Object.keys(h).length === 2, "hint holds only the address, for 2 minutes");
  /* nobody signed in */
  window.__cookies = {};
  L.tabsCreated = [];
  await send({ type: "openAccount", email: "me@abv.bg" });
  eq(L.tabsCreated[0] && L.tabsCreated[0].url, "https://home.abv.bg/", "nobody signed in: abv.bg sign-in with the address typed in");
  /* expired or broken marker is treated as signed out, never trusted */
  window.__cookies = { _abv_home_auth_access: jwt("me@abv.bg", Date.now() / 1000 - 10) };
  L.tabsCreated = [];
  await send({ type: "openAccount", email: "me@abv.bg" });
  ok((await browser.storage.local.get("abvLoginHint")).abvLoginHint, "expired marker: treated as signed out");
  window.__cookies = { _abv_home_auth_access: "garbage" };
  await send({ type: "openAccount", email: "me@abv.bg" });
  eq(L.tabsCreated.length, 2, "broken marker does not throw");
  /* an open ABV tab is reused, not duplicated */
  window.__cookies = { _abv_home_auth_access: jwt("me@abv.bg", Date.now() / 1000 + 3600) };
  window.__tabs = [{ id: 7, windowId: 1, active: false, url: "https://nm.abv.bg/" }];
  L.tabsCreated = []; L.tabsUpdated = [];
  await send({ type: "openAccount", email: "me@abv.bg" });
  ok(!L.tabsCreated.length && L.tabsUpdated[0][0] === 7 && !L.tabsUpdated[0][1].url, "open ABV tab is brought forward, not reloaded");
  window.__tabs = [];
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
  eq(r.message.attachments, [{ name: "plan.pdf", size: 2048 }], "attachment names and sizes");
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

(async () => {
  for (const t of [t_util, t_abvParse, t_abv, t_open, t_prefill, t_messages, t_options11, t_reading, t_folders_snooze]) {
    try { await t(); } catch (e) { results.push({ ok: false, name: t.name + " threw: " + e.message + " " + (e.stack || "").split("\n")[1] }); }
  }
  window.__done = true;
})();
