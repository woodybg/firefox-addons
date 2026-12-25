"use strict";
/* global MC, Gmail, GApi, Sanitize, FX, checkAll, doAction, readThread, sendMail, markAllRead, setDnd, getState, wakeSnoozed, __log */
const results = [];
window.__results = results;
function ok(cond, name) { results.push({ ok: !!cond, name }); }
function eq(a, b, name) { const p = JSON.stringify(a) === JSON.stringify(b); results.push({ ok: p, name: name + (p ? "" : ` (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`) }); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const iso = (minAgo) => new Date(Date.now() - minAgo * 60000).toISOString();

async function t_util() {
  eq(MC.cleanEmail(" Anna@Gmail.com "), "anna@gmail.com", "cleanEmail lowercases");
  eq(MC.cleanEmail("a@b"), "", "cleanEmail rejects no dot");
  eq(MC.cleanEmail("a<b>@c.d"), "", "cleanEmail rejects brackets");
  eq(MC.cleanText("a‮gnp.exe\u0000b"), "agnp.exe b", "cleanText strips bidi and control");
  eq(MC.safeMailUrl("https://mail.google.com/mail/u/0/#inbox"), "https://mail.google.com/mail/u/0/#inbox", "safeMailUrl gmail");
  eq(MC.safeMailUrl("https://evil.com/?mail.google.com"), "", "safeMailUrl evil");
  eq(MC.safeMailUrl("https://user:pw@mail.google.com/"), "", "safeMailUrl userinfo");
  eq(MC.safeMailUrl("javascript:alert(1)"), "", "safeMailUrl js");
  eq(MC.safeMailUrl("https://home.abv.bg/"), "https://home.abv.bg/", "safeMailUrl abv");
  eq(MC.safeMailUrl("https://abv.bg.evil.com/"), "", "safeMailUrl abv lookalike");
  eq(MC.cleanLabel("Work/Clients"), "Work/Clients", "cleanLabel nested");
  eq(MC.cleanLabel("x\"<script>"), "", "cleanLabel rejects markup");
  eq(MC.cleanLabel("Primary"), "primary", "cleanLabel preset");
  const n = MC.normalizeOptions({ intervalMin: 0, sound: "evil", badgeColor: "red", gmailLabels: { "A@B.CO": ["inbox", "<x>"], bad: ["x"] }, signatures: { "a@b.co": "hi\u0000" }, apiClientId: "javascript:1", foo: 1, dndDays: [1, 9, "2"] });
  eq(n.intervalMin, 1, "options clamp interval");
  eq(n.sound, "chime", "options sound default");
  eq(n.badgeColor, "#d70022", "options color validated");
  eq(n.gmailLabels, { "a@b.co": ["inbox"] }, "options labels cleaned");
  eq(n.signatures, { "a@b.co": "hi" }, "options signature cleaned");
  eq(n.apiClientId, "", "options client id validated");
  ok(!("foo" in n), "options drops unknown keys");
  eq(n.dndDays, [1, 2], "options days validated");
  const c = MC.normalizeOptions({ density: "huge", accountColors: { "A@B.CO": "#2e8540", "c@d.co": "red; background:url(x)", bad: "#2f6fde" }, showSnippet: 0 });
  eq(c.density, "comfortable", "density validated");
  eq(MC.normalizeOptions({ popupView: "everything" }).popupView, "single", "popup view validated, one account by default");
  eq(Gmail.parsePhoto('x ["https:\\/\\/lh3.googleusercontent.com\\/ogw\\/AF2bZyiAbCdEfGh123_-xyz\\u003ds32-c-mo"]'), "https://lh3.googleusercontent.com/ogw/AF2bZyiAbCdEfGh123_-xyz=s96-c", "account photo found in Gmail page");
  eq(Gmail.parsePhoto('<img src="https://lh3.googleusercontent.com.evil.com/a/ABCDEFGHIJKLMN">'), "", "photo from a look-alike host refused");
  eq(Gmail.parsePhoto('<img src="https://evil.example/a/ABCDEFGHIJKLMN">'), "", "photo from another host refused");
  eq(c.accountColors, { "a@b.co": "#2e8540" }, "account colours limited to the palette");
  eq(c.showSnippet, true, "preview setting defaults on");
  eq(MC.accountColor(c, "a@b.co", 3), "#2e8540", "chosen account colour used");
  eq(MC.accountColor(c, "z@b.co", 1), MC.ACCOUNT_COLORS[1], "automatic account colour by position");
  const base = new Date(2026, 11, 9, 14, 30).getTime(); /* Wednesday */
  eq(new Date(MC.snoozeTime("tomorrow", base)).toString(), new Date(2026, 11, 10, 8, 0).toString(), "snooze tomorrow 8:00");
  eq(new Date(MC.snoozeTime("weekend", base)).toString(), new Date(2026, 11, 12, 8, 0).toString(), "snooze weekend is Saturday 8:00");
  eq(new Date(MC.snoozeTime("nextweek", base)).toString(), new Date(2026, 11, 14, 8, 0).toString(), "snooze next week is Monday 8:00");
  eq(MC.snoozeTime("later", base) - base, 3 * 3600000, "snooze later today is 3 hours");
  eq(MC.cleanClientId("123456789012-abcdefghijklmnop.apps.googleusercontent.com"), "123456789012-abcdefghijklmnop.apps.googleusercontent.com", "client id ok");
  const o = MC.normalizeOptions({ dndScheduleOn: true, dndFrom: "22:00", dndTo: "07:00", dndDays: [1] });
  const at = (day, h, m) => { const d = new Date(2026, 11, 6 + day, h, m); return d; }; /* 2026-12-06 is a Sunday (day 0) */
  ok(MC.dndActive(o, 0, at(1, 23, 0)), "dnd Monday 23:00 on");
  ok(MC.dndActive(o, 0, at(2, 6, 30)), "dnd Tuesday 06:30 on (night from Monday)");
  ok(!MC.dndActive(o, 0, at(2, 23, 0)), "dnd Tuesday 23:00 off");
  ok(!MC.dndActive(o, 0, at(1, 12, 0)), "dnd Monday noon off");
  ok(MC.dndActive(MC.normalizeOptions({}), -1), "dnd forever");
  ok(MC.dndActive(MC.normalizeOptions({}), Date.now() + 60000), "dnd until later");
  ok(!MC.dndActive(MC.normalizeOptions({}), Date.now() - 60000), "dnd expired");
  eq(MC.decodeHtmlText("Tom &amp; Jerry&#39;s &lt;b&gt; &amp;lt;"), "Tom & Jerry's <b> &lt;", "decodeHtmlText no double decode");
}

async function t_unsub() {
  const p = MC.parseListUnsubscribe;
  eq(p("<https://news.example/u?a=1&b=2>"), { https: "https://news.example/u?a=1&b=2", mailto: null, oneClick: false, source: "header" }, "List-Unsubscribe https in angle brackets");
  eq(p("<mailto:out@news.example?subject=Remove%20me>, <https://news.example/u>", "List-Unsubscribe=One-Click"),
    { https: "https://news.example/u", mailto: { to: "out@news.example", subject: "Remove me", body: "" }, oneClick: true, source: "header" }, "List-Unsubscribe mailto with subject and https, one-click");
  eq(p("<mailto:out@news.example?body=stop>"), { https: "", mailto: { to: "out@news.example", subject: "", body: "stop" }, oneClick: false, source: "header" }, "mailto with body only");
  eq(p("<https://a.example/1>, <https://b.example/2>"), { https: "https://a.example/1", mailto: null, oneClick: false, source: "header" }, "first https target kept");
  eq(p("<javascript:alert(1)>, <http://plain.example/u>, <ftp://x.example/>"), null, "junk schemes refused");
  eq(p("<javascript:alert(1)>, <https://ok.example/u>"), { https: "https://ok.example/u", mailto: null, oneClick: false, source: "header" }, "junk dropped, https kept");
  eq(p("https://no-brackets.example/u"), null, "target without angle brackets ignored");
  eq(p(""), null, "missing header gives nothing");
  eq(p(undefined), null, "absent header gives nothing");
  eq(p("<mailto:a@x.com,b@y.com>"), null, "mailto to two addresses refused");
  eq(p("<mailto:not-an-address>"), null, "mailto without valid address refused");
  eq(p("<https://user:pw@x.example/u>"), null, "https with password refused");
  eq(p("<https://x.example/u>", "List-Unsubscribe=One-Click").oneClick, true, "one-click flag read");
  eq(p("<mailto:a@x.com>", "List-Unsubscribe=One-Click").oneClick, false, "one-click needs an https target");
  eq(p("<https://x.example/" + "a".repeat(2100) + ">"), null, "over-long target refused");
  eq(MC.safeWebUrl("https://192.168.1.1/u"), "", "numeric host refused");
  eq(MC.safeWebUrl("https://x.example:8443/u"), "", "port refused");
  eq(MC.unwrapGoogleRedirect("https://www.google.com/url?q=https://n.example/unsubscribe%3Fid%3D1&sa=D"), "https://n.example/unsubscribe?id=1", "Gmail print-view redirect unwrapped");
  const doc = (h) => new DOMParser().parseFromString(h, "text/html");
  const f = MC.findUnsubscribeLink;
  eq(f(doc('<p>Hi</p><a href="https://shop.example/sale">Sale</a><p><a href="https://shop.example/x?u=9">Unsubscribe</a></p>')),
    { https: "https://shop.example/x?u=9", mailto: null, oneClick: false, source: "body" }, "body link found by its text");
  eq(f(doc('<a href="https://bg.example/o">Отпишете се</a>')).https, "https://bg.example/o", "Bulgarian unsubscribe text found");
  eq(f(doc('<a href="https://bg.example/o2">отписване от бюлетина</a>')).https, "https://bg.example/o2", "Bulgarian 'otpisvane' found");
  eq(f(doc('<a href="https://n.example/opt-out">Opt out</a>')).https, "https://n.example/opt-out", "opt out text found");
  eq(f(doc('To stop these emails <a href="https://n.example/email/unsubscribe?t=1">click here</a>')).https, "https://n.example/email/unsubscribe?t=1", "link address says unsubscribe");
  eq(f(doc('<a href="javascript:alert(1)">Unsubscribe</a><a href="http://n.example/u">Unsubscribe</a>')), null, "non-https unsubscribe links refused");
  eq(f(doc('<a href="https://www.google.com/url?q=https://n.example/leave&amp;sa=D">Unsubscribe</a>')).https, "https://n.example/leave", "redirected print-view link unwrapped");
  eq(f(doc('<a href="https://www.google.com/url?q=javascript:alert(1)">Unsubscribe</a>')), null, "redirect to a bad scheme refused");
  eq(f(doc('<p>Thanks for your order.</p><a href="https://shop.example/order">View order</a>')), null, "no unsubscribe link, nothing shown");
  eq(f(doc('<a href="https://n.example/a">Unsubscribe</a> <a href="https://n.example/b">unsubscribe</a>')).https, "https://n.example/b", "last match wins (newest message in a thread)");
  eq(f(null), null, "no document, nothing");
}

async function t_gmailParse() {
  const xml = FX.atom("anna@gmail.com", [
    { id: "18c1a2b3c4d5e6f7", subject: "Hello <b>", snippet: "snip", from: "Bob ‮evil", fromEmail: "bob@x.com", time: iso(5) },
    { id: "zz-not-hex", subject: "bad id", from: "x", time: iso(6) }
  ], 9);
  const f = Gmail.parseFeed(xml, 0, "inbox");
  eq(f.email, "anna@gmail.com", "feed email");
  eq(f.full, 9, "feed fullcount");
  eq(f.messages.length, 1, "feed drops non-hex ids");
  eq(f.messages[0].subject, "Hello <b>", "feed subject is text");
  eq(f.messages[0].from, "Bob evil", "feed from cleaned");
  eq(f.messages[0].url, "https://mail.google.com/mail/u/0/#all/18c1a2b3c4d5e6f7", "feed url");
  ok(Gmail.parseFeed("<html>login</html>", 0) === null, "feed rejects html");
  eq(Gmail.parseKeys(FX.gmailPage), { ik: "a1b2c3d4e5", at: "AF6bupNx-test_token123" }, "parseKeys");
  eq(Gmail.parseKeys("<html></html>"), null, "parseKeys missing");
  eq(Gmail.parseKeys('<script>var GLOBALS=[null,null,1,"a","b","c",null,null,"","a1b2c3d4e5",null];</script>'), { ik: "a1b2c3d4e5", at: "" }, "parseKeys ik without action token");
  ok(Gmail.isReauth('<script>location.replace("/mail/u/0/spreauth?x")</script>'), "isReauth spreauth");
  ok(Gmail.isReauth('<a href="https://accounts.google.com/v3/signin/identifier">'), "isReauth sign-in page");
  ok(!Gmail.isReauth(")]}'\n[]"), "isReauth normal answer");
  eq(Gmail.feedUrl(1, "primary"), "https://mail.google.com/mail/u/1/feed/atom/%5Esmartlabel_personal", "feedUrl primary");
  eq(Gmail.feedUrl(0, "Work Stuff"), "https://mail.google.com/mail/u/0/feed/atom/work-stuff", "feedUrl custom");
}

async function t_sanitize() {
  const nasty = `<html><head><style>body{background:url(https://t.example/a.png)} </style><script>evil()</script><style>.a{}</style></head>
  <body onload="x()"><p>Hi</p><img src="https://t.example/p.gif" onerror="alert(1)"><img src="data:image/png;base64,iVBORw0KGgo=">
  <a href="javascript:alert(1)">j</a><a href="https://ok.example/x" target="_self">ok</a><a href="data:text/html,x">d</a>
  <svg onload="alert(1)"><script>alert(2)</script></svg><iframe src="https://e.example"></iframe>
  <form action="https://phish.example"><input name="pw"><button>Go</button></form><meta http-equiv="refresh" content="0;url=https://e.example">
  <base href="https://e.example/"><math><mi xlink:href="javascript:alert(1)">m</mi></math>
  <div style="width:expression(alert(1));background-image:url('https://t.example/b.png');position:fixed">s</div>
  <table background="https://t.example/bg.png"><tr><td>c</td></tr></table>
  <style>x{}</style><p>&lt;script&gt;alert(3)&lt;/script&gt;</p><object data="x"></object><embed src="x">
  <a href="https://ok.example/" onclick="alert(1)" style="color:red">click</a><img srcset="https://t.example/s.png 2x" src="cid:abc"></body></html>`;
  const r = Sanitize.html(nasty, { loadImages: false });
  const d = r.doc;
  for (const bad of ["<script", "onerror", "onload", "onclick", "javascript:", "<svg", "<iframe", "<form", "<input", "http-equiv=\"refresh\"", "<base", "<object", "<embed", "expression(", "https://t.example", "srcset", "<math", "data:text/html", "position:fixed"]) {
    ok(!d.toLowerCase().includes(bad.toLowerCase()), "sanitized output has no " + bad);
  }
  ok(d.includes("data:image/png;base64,iVBORw0KGgo="), "data image kept");
  ok(d.includes('href="https://ok.example/x"') && d.includes('target="_blank"') && d.includes('rel="noopener noreferrer"'), "links get new tab + noopener");
  ok(d.includes("img-src data:;") || d.includes("img-src data:;".replace(";", "")), "policy blocks remote images");
  ok(d.includes("&lt;script&gt;alert(3)&lt;/script&gt;"), "escaped text stays escaped");
  eq(r.blocked, 4, "four remote images counted (img, table background, two CSS backgrounds)");
  const leak = Sanitize.html(`<style>a{background:image-set('https://leak.test/1' 1x)} b{--p:fixed;position:var(--p)} c{background:url( "https://leak.test/2" )}</style><p style="background:-webkit-image-set(url(https://leak.test/3) 1x)">x</p>`, {});
  ok(!leak.doc.includes("leak.test"), "image-set, var() and spaced url() cannot leak");
  const t0 = performance.now();
  Sanitize.html("<style>" + "url(".repeat(50000) + "</style><p style='" + "url(".repeat(1200) + "'>x</p>".repeat(200), {});
  const took = performance.now() - t0;
  ok(took < 1500, "hostile CSS cleaned quickly (" + Math.round(took) + " ms)");
  ok(r.doc.includes('x-dns-prefetch-control'), "DNS prefetch turned off");
  const r2 = Sanitize.html(nasty, { loadImages: true });
  ok(r2.doc.includes("https://t.example/p.gif") && r2.doc.includes("img-src data: https:"), "images load when asked");
  ok(!r2.doc.includes("onerror"), "loadImages still strips handlers");
  const r3 = Sanitize.html("<style>p{color:red}</style><style>a{}</sty" + "le><script>alert(1)</script><style>b{}</style>", {});
  ok(!r3.doc.includes("<script"), "style breakout");
  const r4 = Sanitize.html("<style>a{}</style><p>x</p>", {});
  const css = Sanitize.css("a{} </style><script>alert(1)</script>", false);
  ok(!css.includes("<"), "css cannot contain <");
  ok(r4.doc.startsWith("<!DOCTYPE html><html><head><meta charset=\"utf-8\"><meta http-equiv=\"Content-Security-Policy\""), "policy is first in head");
  const t = Sanitize.text("Hi <b>there</b>\nsee https://x.example/a?b=1&c=2 and javascript:alert(1)");
  ok(t.doc.includes("&lt;b&gt;there&lt;/b&gt;") && t.doc.includes('href="https://x.example/a?b=1&amp;c=2"') && !t.doc.includes('href="javascript'), "plain text escaped and linkified");

  /* Render in a real sandboxed frame: nothing may run, nothing remote may load. */
  window.__pwned = 0;
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-popups allow-popups-to-escape-sandbox");
  frame.srcdoc = r.doc.replace("<p>Hi</p>", "<p>Hi</p><img src=x onerror=\"parent.__pwned=1\"><script>parent.__pwned=2<\/script>");
  document.body.append(frame);
  await sleep(500);
  eq(window.__pwned, 0, "sandboxed frame never runs script even if injected after cleaning");
}

async function t_background_web() {
  await browser.storage.local.set({ options: { gmailMaxAccounts: 3, notifyMax: 3, sound: "none" } });
  FX.box["0"].entries = [{ id: "18c1000000000001", subject: "Old one", from: "Ann", time: iso(60) }];
  FX.box["1"].entries = [];
  let s = await checkAll();
  eq(s.accounts.map((a) => a.email), ["anna@gmail.com", "work@gmail.com"], "two web accounts found");
  eq(__log.notifications.length, 0, "no notification for mail waiting at start");
  eq(__log.badge[__log.badge.length - 1], "1", "badge 1");
  FX.box["0"].entries.push({ id: "18c1000000000002", subject: "New hello", snippet: "Hi Anna", from: "Bob Smith", time: iso(1) });
  FX.box["1"].entries.push({ id: "18c2000000000001", subject: "Report", from: "Boss", time: iso(1) });
  s = await checkAll();
  eq(__log.notifications.length, 2, "two notifications for two new emails");
  ok(__log.notifications[0].title === "Bob Smith" && __log.notifications[0].message.includes("New hello"), "notification shows sender and subject");
  eq(__log.badge[__log.badge.length - 1], "3", "badge 3");
  s = await checkAll();
  eq(__log.notifications.length, 2, "no repeat notification");

  /* private notifications */
  await browser.storage.local.set({ options: { gmailMaxAccounts: 3, sound: "none", notifyContent: "private" } });
  FX.box["0"].entries.push({ id: "18c1000000000003", subject: "Secret", from: "Eve", time: iso(0) });
  await checkAll();
  const last = __log.notifications[__log.notifications.length - 1];
  ok(last.title === "New email" && !last.message.includes("Secret") && !last.message.includes("Eve"), "private notification hides sender and subject");

  /* do not disturb */
  await setDnd(60);
  const before = __log.notifications.length;
  FX.box["0"].entries.push({ id: "18c1000000000004", subject: "Quiet", from: "Q", time: iso(0) });
  await checkAll();
  eq(__log.notifications.length, before, "DND suppresses notifications");
  eq(__log.badgeColor, "#8e8e93", "DND greys badge");
  await setDnd(0);

  /* labels: Important merged without double counting */
  await browser.storage.local.set({ options: { gmailMaxAccounts: 3, sound: "none", gmailLabels: { "anna@gmail.com": ["inbox", "important"] } } });
  FX.box["0"].entries.push({ id: "18c1000000000005", subject: "Imp only", from: "I", time: iso(0), labels: ["important"] });
  FX.box["0"].entries[1].labels = ["inbox", "important"];
  s = await checkAll();
  const anna = s.accounts.find((a) => a.email === "anna@gmail.com");
  eq(anna.unread, 5, "inbox 4 + important-only 1, shared one counted once");

  /* actions */
  FX.requests = [];
  let r = await doAction("gmail:anna@gmail.com", ["18c1000000000002"], "archive");
  ok(r.ok, "archive ok");
  const post = FX.requests.find((q) => q.method === "POST");
  ok(post && post.url.includes("ik=a1b2c3d4e5") && post.url.includes("at=AF6bupNx-test_token123") && post.url.includes("act=rc_%5Ei") && post.body === "t=18c1000000000002", "archive request shape");
  s = await getState();
  ok(!s.accounts[0].messages.some((m) => m.id === "18c1000000000002"), "archived email gone from list");
  r = await doAction("gmail:anna@gmail.com", ["18c1000000000003"], "trash");
  ok(r.ok, "trash ok");
  r = await doAction("gmail:anna@gmail.com", ["18c1000000000001"], "star");
  ok(r.ok, "star ok");
  FX.actionsBroken = true;
  r = await doAction("gmail:anna@gmail.com", ["18c1000000000004"], "read");
  ok(!r.ok && r.openGmail && /refused/.test(r.error), "unconfirmed action reported as failure");
  FX.actionsBroken = false;
  FX.reauth = true;
  FX.requests = [];
  r = await doAction("gmail:anna@gmail.com", ["18c1000000000004"], "read");
  ok(!r.ok && r.openGmail && /refused/.test(r.error), "re-auth answer is not success");
  ok(!FX.requests.some((q) => q.url.includes("feed/atom")), "re-auth answer skips the feed re-check");
  r = await markAllRead("gmail:anna@gmail.com");
  ok(!r.ok && r.openGmail, "mark all read reports re-auth answer");
  FX.reauth = false;
  r = await doAction("gmail:anna@gmail.com", ["../../x"], "read");
  ok(!r.ok, "bad id refused");
  r = await doAction("gmail:anna@gmail.com", ["18c1000000000004"], "deleteForever");
  ok(!r.ok, "unknown action refused");
  const t = await readThread("gmail:anna@gmail.com", "18c1000000000004");
  ok(t.ok && t.kind === "printview" && t.html.includes("Hello there"), "read thread via print view");
  r = await sendMail("gmail:anna@gmail.com", { to: "a@b.co", body: "x" });
  ok(!r.ok && /Google sign-in/.test(r.error), "no-setup account cannot send from popup");
}

async function t_background_api() {
  const CID = "123456789012-abcdefghijklmnop.apps.googleusercontent.com";
  await browser.storage.local.set({ options: { gmailMaxAccounts: 1, sound: "none", apiClientId: CID } });
  await idle(); /* the check that saving settings starts */
  let lastAuthUrl = "";
  window.__authFlow = async (o) => {
    lastAuthUrl = o.url;
    const u = new URL(o.url);
    if (!o.interactive && FX.silentFails) throw new Error("needs interaction");
    return "https://abc123.extensions.allizom.org/#state=" + u.searchParams.get("state") +
      "&access_token=ya29.TESTTOKEN_abcdefghijklmnop&expires_in=3599&scope=" + encodeURIComponent("https://www.googleapis.com/auth/gmail.modify");
  };
  const sent = [];
  const modified = [];
  const queries = [];
  const b64u = (s) => btoa(unescape(encodeURIComponent(s))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  FX.apiHandler = async (u, init) => {
    if (init.headers.Authorization !== "Bearer ya29.TESTTOKEN_abcdefghijklmnop") return { status: 401 };
    const p = u.pathname.replace("/gmail/v1/users/me/", "");
    if (p === "threads") queries.push(u.searchParams.get("q"));
    if (p === "profile") return { body: { emailAddress: "Me@Company.com" } };
    if (p === "labels/INBOX") return { body: { threadsUnread: 42 } };
    if (p === "threads" ) return { body: { threads: [{ id: "19a0000000000001" }, { id: "bad/../id" }], resultSizeEstimate: 2, nextPageToken: "p2" } };
    if (p === "threads/19a0000000000001" && u.searchParams.get("format") === "metadata") return { body: { id: "19a0000000000001", messages: [{ id: "19a0000000000001", labelIds: ["UNREAD", "INBOX", "STARRED"], internalDate: String(Date.now() - 60000), snippet: "Can we meet &amp; talk?", payload: { headers: [{ name: "From", value: "\"Lee, Kim\" <kim@x.com>" }, { name: "Subject", value: "Meeting" }].concat(u.searchParams.getAll("metadataHeaders").includes("List-Unsubscribe-Post") ? [{ name: "List-Unsubscribe", value: "<https://x.com/u?id=7>" }, { name: "List-Unsubscribe-Post", value: "List-Unsubscribe=One-Click" }] : []) } }] } };
    if (p === "threads/19a0000000000001" && u.searchParams.get("format") === "full") return { body: { id: "19a0000000000001", messages: [{ id: "19a0000000000001", labelIds: ["UNREAD"], internalDate: "1700000000000", payload: { mimeType: "multipart/alternative", headers: [{ name: "From", value: "Kim <kim@x.com>" }, { name: "Subject", value: "Meeting" }, { name: "Message-ID", value: "<abc@x.com>" }, { name: "To", value: "me@company.com" }, { name: "List-Unsubscribe", value: "<mailto:leave@list.x.com?subject=unsubscribe>, <https://x.com/u?id=7>" }, { name: "List-Unsubscribe-Post", value: "List-Unsubscribe=One-Click" }], parts: [
      { mimeType: "text/plain", headers: [{ name: "Content-Type", value: "text/plain; charset=UTF-8" }], body: { data: b64u("Здравей <b>") } },
      { mimeType: "text/html", headers: [{ name: "Content-Type", value: "text/html; charset=UTF-8" }], body: { data: b64u("<p>Здравей</p><script>x</script>") } },
      { mimeType: "application/pdf", filename: "plan.pdf", body: { size: 2048, attachmentId: "a" } }] } }] } };
    if (/^threads\/19a0000000000001\/(modify|trash|untrash)$/.test(p)) { modified.push([p, init.body ? JSON.parse(init.body) : null]); return { body: {} }; }
    if (p === "messages/send") { sent.push(JSON.parse(init.body)); return { body: { id: "1" } }; }
    if (p === "messages") return { body: { messages: [{ id: "19a0000000000001" }] } };
    if (p === "messages/batchModify") { modified.push([p, JSON.parse(init.body)]); return { status: 204 }; }
    return { status: 404, body: { error: { message: "not found " + p } } };
  };
  const r = await browser.runtime.sendMessage({ type: "apiAdd" });
  ok(r.ok && r.email === "me@company.com", "Google sign-in adds account");
  const au = new URL(lastAuthUrl);
  ok(au.searchParams.get("response_type") === "token" && au.searchParams.get("scope") === "https://www.googleapis.com/auth/gmail.modify" && au.searchParams.get("state").length === 48 && !au.searchParams.has("client_secret"), "auth request: token flow, one scope, random state, no secret");
  const local = await browser.storage.local.get(null);
  ok(!JSON.stringify(local).includes("ya29."), "access key never written to local storage");
  const sess = await browser.storage.session.get("apiTokens");
  ok(sess.apiTokens && sess.apiTokens["me@company.com"], "access key kept in memory storage");
  const s = await checkAll();
  const me = s.accounts.find((a) => a.email === "me@company.com");
  ok(me && me.mode === "api" && me.unread === 42 && me.messages.length === 1, "api account checked (42 unread, bad id dropped)");
  const m = me.messages[0];
  ok(m.from === "Lee, Kim" && m.fromEmail === "kim@x.com" && m.starred && m.snippet === "Can we meet & talk?", "api message parsed");
  eq(m.unsub, { https: "https://x.com/u?id=7", mailto: null, oneClick: true, source: "header", mid: "19a0000000000001" }, "list email carries its unsubscribe offer, no extra request");
  const um = (id, labelIds, v) => ({ id, labelIds, payload: { headers: v ? [{ name: "list-unsubscribe", value: v }] : [] } });
  eq(GApi.threadUnsub([um("19a0000000000001", [], "<https://x.com/old>"), um("19a0000000000002", [], "<https://x.com/new>"), um("19a0000000000003", [], "")]).mid, "19a0000000000002", "thread: newest message that offers unsubscribe is used");
  eq(GApi.threadUnsub([um("19a0000000000001", ["SPAM"], "<https://x.com/u>")]), null, "no unsubscribe offer on mail in Spam");
  eq(GApi.threadUnsub([um("19a0000000000001", [], "")]), null, "no header, no offer");
  const th = await readThread(me.id, m.id);
  ok(th.ok && th.messages[0].text.startsWith("Здравей") && th.messages[0].html.includes("<p>Здравей</p>") && th.messages[0].attachments[0].name === "plan.pdf", "api thread decoded with UTF-8 and attachment listed");
  eq(th.messages[0].unsub, { https: "https://x.com/u?id=7", mailto: { to: "leave@list.x.com", subject: "unsubscribe", body: "" }, oneClick: true, source: "header" }, "api thread carries the List-Unsubscribe targets");
  let a = await doAction(me.id, [m.id], "archive");
  ok(a.ok && modified[0][0].endsWith("/modify") && JSON.stringify(modified[0][1]) === JSON.stringify({ removeLabelIds: ["INBOX"] }), "api archive removes INBOX");
  a = await doAction(me.id, [m.id], "trash");
  ok(a.ok && modified[1][0].endsWith("/trash"), "api trash");
  a = await doAction(me.id, [m.id], "untrash");
  ok(a.ok && modified[2][0].endsWith("/untrash"), "undo delete calls untrash");
  a = await doAction(me.id, [m.id], "inbox");
  ok(a.ok && JSON.stringify(modified[3][1]) === JSON.stringify({ addLabelIds: ["INBOX"] }), "undo archive adds INBOX back");
  a = await doAction(me.id, [m.id], "unspam");
  ok(a.ok && JSON.stringify(modified[4][1]) === JSON.stringify({ addLabelIds: ["INBOX"], removeLabelIds: ["SPAM"] }), "undo spam moves back to Inbox");
  a = await doAction(me.id, [m.id], "delete-forever");
  ok(!a.ok, "unknown action refused");
  await checkAll();
  const web = (await getState()).accounts.find((x) => x.mode === "web" && !x.error);
  if (web) {
    a = await doAction(web.id, ["18c2000000000001"], "inbox");
    ok(!a.ok && /Google sign-in/.test(a.error), "undo archive refused for no-setup accounts");
  }

  /* key expired: a lost connection is not a lost sign-in */
  {
    const okFlow = window.__authFlow;
    const okApi = FX.apiHandler;
    const meNow = async () => (await checkAll()).accounts.find((x) => x.email === "me@company.com");
    const google = (error) => async (o) => "https://abc123.extensions.allizom.org/#state=" + new URL(o.url).searchParams.get("state") + "&error_subtype=access_denied&error=" + error;
    const firefoxSays = async () => { throw new Error("Requires user interaction"); };

    await GApi.forget("me@company.com");
    window.__authFlow = firefoxSays;
    FX.apiHandler = async () => { throw new TypeError("NetworkError"); };
    let x = await meNow();
    ok(!x.needsSignIn && x.error === "Could not reach Gmail.", "offline at renewal: no sign-in request " + x.error);

    FX.apiHandler = okApi;
    x = await meNow();
    ok(x.needsSignIn, "Google reachable but Firefox needs a window: sign-in requested");

    window.__authFlow = google("interaction_required");
    x = await meNow();
    ok(x.needsSignIn, "Google refuses silently: sign-in requested");

    window.__authFlow = google("temporarily_unavailable");
    x = await meNow();
    ok(!x.needsSignIn && x.error, "Google temporarily down: no sign-in request");

    let calls = 0;
    window.__authFlow = async (o) => { if (!calls++) throw new Error("Requires user interaction"); return okFlow(o); };
    x = await meNow();
    ok(!x.error && calls === 2, "connection back a moment later: renewed without asking");
    window.__authFlow = okFlow;
  }

  /* label switcher: one label on demand, not saved into the state */
  queries.length = 0;
  const v = await browser.runtime.sendMessage({ type: "view", accountId: me.id, label: "starred" });
  ok(v.ok && v.account.labels.join() === "starred" && queries[0] === "is:unread (is:starred)", "view asks Gmail for that label only " + JSON.stringify([v.ok, v.error, queries]));
  const bad = await browser.runtime.sendMessage({ type: "view", accountId: me.id, label: "x\"<script>" });
  ok(!bad.ok, "view refuses a bad label");

  /* snooze */
  let z = await browser.runtime.sendMessage({ type: "snooze", accountId: me.id, id: m.id, until: Date.now() + 1000 });
  ok(!z.ok, "snooze refuses a time in the past or too soon");
  z = await browser.runtime.sendMessage({ type: "snooze", accountId: me.id, id: "../x", until: Date.now() + 3600000 });
  ok(!z.ok, "snooze refuses a bad id");
  z = await browser.runtime.sendMessage({ type: "snooze", accountId: me.id, id: m.id, until: Date.now() + 3600000 });
  ok(z.ok, "snooze ok");
  let st = await checkAll();
  let meS = st.accounts.find((x) => x.id === me.id);
  ok(meS.messages.length === 0 && meS.unread === 41, "snoozed email hidden from list and count after a check");
  const disk = await browser.storage.local.get("snoozed");
  ok(disk.snoozed.length === 1 && !JSON.stringify(disk.snoozed).includes("Meeting") && !JSON.stringify(disk.snoozed).includes("kim@"), "snooze stores only ids and time on disk");
  const zl = await browser.runtime.sendMessage({ type: "snoozed" });
  ok(zl.length === 1 && zl[0].subject === "Meeting" && zl[0].email === "me@company.com", "Snoozed list shows subject from memory");
  ok(__log.alarms["snooze-wake"] && __log.alarms["snooze-wake"].when > Date.now(), "wake-up alarm set");
  await browser.storage.local.set({ snoozed: [{ accountId: me.id, id: m.id, until: Date.now() - 1000 }] });
  const nBefore = __log.notifications.length;
  await wakeSnoozed();
  st = await getState();
  meS = st.accounts.find((x) => x.id === me.id);
  ok(meS.messages.length === 1 && meS.unread === 42, "email comes back when the snooze ends");
  ok(__log.notifications.slice(nBefore).some((n) => n.title.startsWith("Back from snooze")), "notification when a snooze ends");
  z = await browser.runtime.sendMessage({ type: "snooze", accountId: me.id, id: m.id, until: Date.now() + 3600000 });
  await browser.runtime.sendMessage({ type: "unsnooze", accountId: me.id, id: m.id });
  st = await getState();
  ok(st.accounts.find((x) => x.id === me.id).messages.length === 1 && (await browser.storage.local.get("snoozed")).snoozed.length === 0, "unsnooze brings it back at once");
  const inj = await sendMail(me.id, { to: "kim@x.com\r\nBcc: spy@evil.com", subject: "x", body: "x" });
  ok(!inj.ok && sent.length === 0, "To with a line break and extra header is refused");
  const sendR = await sendMail(me.id, { to: "Kim <kim@x.com>, not an email", cc: "", subject: "Re: Meeting\r\nBcc: spy@evil.com", body: "Thanks\nMe", threadId: "19a0000000000001", inReplyTo: "<abc@x.com>\r\nX: y", references: "<abc@x.com>" });
  ok(sendR.ok, "send ok " + JSON.stringify(sendR));
  const longSubj = await sendMail(me.id, { to: "kim@x.com", subject: "Тема ".repeat(60) + "=?UTF-8?B?ZXZpbA==?=", body: "x" });
  const raw2 = atob(sent[1].raw.replace(/-/g, "+").replace(/_/g, "/"));
  const lines2 = raw2.split("\r\n\r\n")[0].split("\r\n");
  ok(longSubj.ok && lines2.every((l) => l.length <= 998) && (raw2.match(/=\?UTF-8\?B\?[^?]*\?=/g) || []).every((w) => w.length <= 75) && !/^Subject: .*=\?UTF-8\?B\?ZXZpbA==\?=/m.test(raw2), "long subject folded into short encoded words");
  const raw = decodeURIComponent(escape(atob(sent[0].raw.replace(/-/g, "+").replace(/_/g, "/"))));
  const headers = raw.split("\r\n\r\n")[0];
  ok(!/^Bcc:/mi.test(headers), "no Bcc header injected");
  ok(/^To: kim@x\.com$/m.test(headers), "recipients parsed, invalid dropped");
  ok(/^Subject: Re: Meeting Bcc: spy@evil.com$/m.test(headers), "subject kept on one line");
  ok(/^From: me@company\.com$/m.test(headers) && /^In-Reply-To: <abc@x\.com> X: y$/m.test(headers), "from and in-reply-to set, one line");
  ok(sent[0].threadId === "19a0000000000001", "reply stays in thread");
  console.log("RAW HEADERS\n" + headers);

  /* unsubscribe */
  const tabsBefore = __log.tabsCreated.length;
  const realTimeout = window.setTimeout;
  window.setTimeout = (f, ms, ...x) => realTimeout(f, ms === 6000 ? 300 : ms, ...x); /* the Undo wait, shortened */
  const U = (o) => browser.runtime.sendMessage(Object.assign({ type: "unsubscribe", accountId: me.id, name: "List" }, o));
  const R = (key) => browser.runtime.sendMessage({ type: "unsubResult", key });
  const posts = () => FX.requests.filter((x) => x.method === "POST" && /^https:\/\/(x\.com|dead\.example)\//.test(x.url));
  const toList = { mailto: { to: "leave@list.x.com", subject: "unsubscribe", body: "" } };
  const beforeMail = sent.length;
  let un = await U({ how: "mail", mid: "19a00000000000a1", target: toList });
  ok(un.ok && un.key && sent.length === beforeMail, "unsubscribe email waits for Undo first");
  let fin = await R(un.key);
  const rawU = atob(sent[sent.length - 1].raw.replace(/-/g, "+").replace(/_/g, "/"));
  ok(fin.ok && fin.how === "mail" && sent.length === beforeMail + 1 && /^To: leave@list\.x\.com$/m.test(rawU) && /^Subject: unsubscribe$/m.test(rawU) && /^From: me@company\.com$/m.test(rawU) && !sent[sent.length - 1].threadId, "unsubscribe email sent from the account to the list address only");
  const nSent = sent.length;
  un = await U({ how: "mail", mid: "19a00000000000a1", target: toList });
  ok(un.done && sent.length === nSent, "the same email is not unsubscribed twice");
  un = await U({ how: "mail", mid: "19a00000000000a2", target: { mailto: { to: "a@x.com, spy@evil.com" } } });
  ok(!un.ok && sent.length === nSent, "unsubscribe to two addresses refused");
  un = await U({ how: "mail", mid: "19a00000000000a2", target: { mailto: { to: "a@x.com\r\nBcc: spy@evil.com" } } });
  ok(!un.ok && sent.length === nSent, "unsubscribe address with a line break refused");

  const two = await Promise.all([1, 2].map(() => U({ how: "post", mid: "19a00000000000b1", target: { https: "https://x.com/u?id=7" } })));
  const pend = await browser.runtime.sendMessage({ type: "unsubState" });
  ok(two[0].key === two[1].key && pend.pending.length === 1 && posts().length === 0, "one-click: double press gives one waiting request, nothing sent yet");
  fin = await R(two[0].key);
  const pr = posts();
  ok(fin.ok && fin.how === "post" && pr.length === 1 && pr[0].url === "https://x.com/u?id=7" && pr[0].body === "List-Unsubscribe=One-Click", "one-click: exactly one POST with the RFC 8058 text");
  ok(pr[0].init.credentials === "omit" && pr[0].init.mode === "no-cors" && pr[0].init.referrerPolicy === "no-referrer" && !JSON.stringify(pr[0].headers).includes("Bearer"), "one-click: no cookies, no referrer, no Google key");
  const undone = await U({ how: "post", mid: "19a00000000000b2", target: { https: "https://x.com/u?id=8" } });
  const undoR = await browser.runtime.sendMessage({ type: "unsubUndo", key: undone.key });
  await sleep(500);
  ok(undoR.ok && posts().length === 1 && !(await browser.runtime.sendMessage({ type: "unsubState" })).pending.length, "Undo in time: nothing is sent");
  ok(!(await browser.runtime.sendMessage({ type: "unsubUndo", key: two[0].key })).ok, "Undo after sending says no");
  /* nobody waits for the answer: the popup was closed */
  await U({ how: "post", mid: "19a00000000000b3", target: { https: "https://x.com/u?id=9" } });
  await sleep(500);
  const doneState = await browser.runtime.sendMessage({ type: "unsubState" });
  ok(posts().length === 2 && doneState.done.includes(me.id + "|19a00000000000b3"), "popup closed during the wait: still sent once and remembered");
  ok(!JSON.stringify(await browser.storage.local.get("unsubDone")).includes("x.com/"), "only account, email number and time kept on disk");
  un = await U({ how: "post", mid: "19a00000000000b4", target: { https: "https://dead.example/u", mailto: toList.mailto } });
  fin = await R(un.key);
  ok(fin.ok && fin.how === "mail" && sent.length === nSent + 1, "one-click server down: falls back to the unsubscribe email");
  const nNote = __log.notifications.length;
  await U({ how: "post", mid: "19a00000000000b5", target: { https: "https://dead.example/u" } });
  await sleep(500);
  ok(!(await browser.runtime.sendMessage({ type: "unsubState" })).done.some((k) => k.endsWith("b5")) && __log.notifications.slice(nNote).some((n) => n.title === "Not unsubscribed from List"), "failure with the popup closed: not marked, a notification says so");
  un = await U({ how: "post", mid: "../x", target: { https: "https://x.com/u" } });
  ok(!un.ok, "bad email id refused");
  for (const badUrl of ["http://x.com/u", "https://192.168.1.1/u", "https://router.lan/u", "https://localhost/u"]) ok(!(await U({ how: "post", mid: "19a00000000000b6", target: { https: badUrl } })).ok, "one-click refuses " + badUrl);
  window.setTimeout = realTimeout;
  const h = (o) => Object.assign({ https: "", mailto: null, oneClick: false, source: "header" }, o);
  eq([MC.unsubWay("api", h({ https: "https://x.com/u", oneClick: true, mailto: {} })), MC.unsubWay("api", h({ https: "https://x.com/u", mailto: {} })), MC.unsubWay("api", h({ https: "https://x.com/u" })), MC.unsubWay("web", h({ mailto: {} })), MC.unsubWay("api", null)], ["post", "mail", "web", "compose", ""], "order: one-click, email, page, Gmail compose");
  un = await browser.runtime.sendMessage({ type: "unsubscribe", accountId: me.id, how: "web", target: { https: "https://x.com/u?id=7" } });
  const tab = __log.tabsCreated[__log.tabsCreated.length - 1];
  ok(un.ok && tab.url === "https://x.com/u?id=7" && tab.active === false, "unsubscribe page opened in a background tab");
  for (const badUrl of ["javascript:alert(1)", "http://x.com/u", "https://user:pw@x.com/", "https://127.0.0.1/u", "https://localhost/u", "file:///etc/passwd", "data:text/html,x"]) {
    const n = __log.tabsCreated.length;
    un = await browser.runtime.sendMessage({ type: "unsubscribe", accountId: me.id, how: "web", target: { https: badUrl } });
    ok(!un.ok && __log.tabsCreated.length === n, "unsubscribe refuses " + badUrl);
  }
  un = await browser.runtime.sendMessage({ type: "unsubscribe", accountId: me.id, how: "nope", target: { https: "https://x.com/u" } });
  ok(!un.ok, "unknown unsubscribe way refused");
  ok(__log.tabsCreated.length === tabsBefore + 1, "only one tab opened by the unsubscribe tests");
  if (web) {
    un = await browser.runtime.sendMessage({ type: "unsubscribe", accountId: web.id, how: "mail", target: { mailto: { to: "leave@list.x.com" } } });
    ok(!un.ok && sent.length === nSent + 1, "no-setup account cannot send the unsubscribe email itself");
    un = await browser.runtime.sendMessage({ type: "unsubscribe", accountId: web.id, how: "compose", target: { mailto: { to: "leave@list.x.com", subject: "" } } });
    const ct = new URL(__log.tabsCreated[__log.tabsCreated.length - 1].url);
    ok(un.ok && ct.hostname === "mail.google.com" && ct.searchParams.get("view") === "cm" && ct.searchParams.get("to") === "leave@list.x.com" && ct.searchParams.get("su") === "Unsubscribe", "no-setup account gets Gmail compose filled in");
  }
  /* Silent sign-in that answers for another account is refused. */
  await browser.storage.session.set({ apiTokens: {} });
  const realHandler = FX.apiHandler;
  FX.apiHandler = async (u, init) => (u.pathname.endsWith("/profile") ? { body: { emailAddress: "someone.else@gmail.com" } } : realHandler(u, init));
  const s3 = await checkAll();
  ok(s3.accounts.find((x) => x.email === "me@company.com").needsSignIn, "silent key for a different account is refused");
  FX.apiHandler = realHandler;
  await checkAll();
  const mar = await markAllRead(me.id);
  ok(mar.ok && modified.some((x) => x[0] === "messages/batchModify"), "api mark all read");

  /* expired key + silent sign-in failing => sign-in needed, not a crash */
  await browser.storage.session.set({ apiTokens: {} });
  FX.silentFails = true;
  const s2 = await checkAll();
  const me2 = s2.accounts.find((x) => x.email === "me@company.com");
  ok(me2 && me2.needsSignIn && me2.error === "Google sign-in needed.", "expired key shows sign-in needed");
  FX.silentFails = false;
  await browser.runtime.sendMessage({ type: "apiRemove", email: "me@company.com" });
  const after = await browser.storage.local.get("apiAccounts");
  eq(after.apiAccounts, [], "account removed");
  FX.apiHandler = null;
}

/* A simulated Gmail account with many unread emails, newest first. */
function bigBox(count) {
  const box = { mail: [], calls: [], lag: new Set(), failMeta: new Set(), offline: false, delay: 0 };
  const hex = (i) => "19b" + i.toString(16).padStart(13, "0");
  box.add = (i, minAgo, first) => {
    const m = { id: hex(i), n: i, unread: true, at: Date.now() - minAgo * 60000, hist: 1 };
    if (first) box.mail.unshift(m); else box.mail.push(m);
    return m;
  };
  for (let i = 1; i <= count; i++) box.add(i, i * 10);
  box.handler = async (u, init) => {
    const p = u.pathname.replace("/gmail/v1/users/me/", "");
    box.calls.push(p);
    if (p === "profile") return { body: { emailAddress: "big@company.com" } };
    if (box.offline) throw new TypeError("NetworkError");
    const listed = box.mail.filter((m) => m.unread || box.lag.has(m.id));
    if (p === "labels/INBOX") return { body: { threadsUnread: listed.length } };
    if (p === "threads") {
      const from = Number(u.searchParams.get("pageToken")) || 0;
      const max = Number(u.searchParams.get("maxResults"));
      const res = { threads: listed.slice(from, from + max).map((m) => ({ id: m.id, historyId: String(m.hist) })), resultSizeEstimate: listed.length + 5 };
      if (from + max < listed.length) res.nextPageToken = String(from + max);
      if (box.delay) await sleep(box.delay);
      return { body: res };
    }
    const t = /^threads\/([0-9a-f]+)(?:\/(\w+))?$/.exec(p);
    const m = t && box.mail.find((x) => x.id === t[1]);
    if (!m) return { status: 404, body: {} };
    if (t[2] === "modify") {
      const b = JSON.parse(init.body);
      if ((b.removeLabelIds || []).includes("UNREAD")) m.unread = false;
      if ((b.addLabelIds || []).includes("UNREAD")) m.unread = true;
      m.hist++;
      return { body: {} };
    }
    if (box.failMeta.has(m.id)) return { status: 500, body: {} };
    return { body: { id: m.id, messages: [{ id: m.id, labelIds: ["UNREAD", "INBOX"], internalDate: String(m.at), snippet: "", payload: { headers: [{ name: "From", value: "S" + m.n + " <s@x.com>" }, { name: "Subject", value: "Mail " + m.n }] } }] } };
  };
  return box;
}

async function t_more() {
  const L = browser.storage.local;
  const saved = await L.get(null);
  const S = browser.storage.session;
  await S.clear();
  const views = [{ location: { pathname: "/popup.html" } }];
  browser.extension = { getViews: () => views };
  const box = bigBox(87);
  FX.apiHandler = box.handler;
  FX.silentFails = false;
  await L.set({ apiAccounts: ["big@company.com"], options: { gmailMaxAccounts: 1, sound: "none", apiClientId: "123456789012-abcdefghijklmnop.apps.googleusercontent.com" } });
  await S.set({ apiTokens: { "big@company.com": { token: "ya29.TESTTOKEN_abcdefghijklmnop", exp: Date.now() + 3000000 } } });
  await idle();
  const id = "gmail:big@company.com";
  const send = (m) => browser.runtime.sendMessage(m);
  const me = async () => (await getState()).accounts.find((x) => x.id === id);
  const subjects = (a) => a.messages.map((m) => Number(m.subject.slice(5)));
  const range = (a, b) => Array.from({ length: b - a + 1 }, (x, i) => a + i);
  const shows = () => __log.notifications.length;
  await checkAll();
  let a = await me();
  eq([a.messages.length, a.unread, a.more], [10, 87, true], "87 unread: 10 listed, the rest offered");
  const n0 = shows();

  /* reading everything on the first page, quickly */
  box.calls.length = 0;
  await Promise.all(a.messages.map((m) => doAction(id, [m.id], "read")));
  a = await me();
  eq([a.messages.length, a.unread], [0, 77], "reading all 10 at once: none comes back, 77 left");
  box.mail.slice(0, 2).forEach((m) => box.lag.add(m.id)); /* Gmail's list is late for two of them */
  await sleep(1000);
  a = await me();
  eq(subjects(a), range(11, 20), "the next 10 take their place, late ones stay away");
  eq(a.unread, 77, "count right after the refill");
  eq(box.calls.filter((p) => p === "threads").length, 1, "ten quick reads make one fetch");
  box.lag.clear();
  await checkAll();
  eq(shows(), n0, "no notification for older mail that moved up");
  await send({ type: "ack" });

  /* paging to the end */
  let r = await send({ type: "more", accountId: id });
  a = await me();
  ok(r.ok, "show more answers ok");
  eq(subjects(a), range(11, 45), "show more adds the next 25 under the current ones");
  box.calls.length = 0;
  await checkAll();
  eq(subjects(await me()), range(11, 45), "loaded extras survive a periodic check");
  eq(box.calls.filter((p) => /^threads\//.test(p)).length, 0, "unchanged emails are not fetched again");
  await doAction(id, [a.messages[3].id], "read");
  await sleep(1000);
  a = await me();
  eq([a.messages.length, new Set(a.messages.map((m) => m.id)).size, a.unread], [35, 35, 76], "refill keeps the longer list, no email skipped or doubled");
  box.offline = true;
  r = await send({ type: "more", accountId: id });
  a = await me();
  ok(!r.ok && r.error && a.messages.length === 35 && !a.error, "failed load: an error, the list stays");
  box.offline = false;
  const lost = box.mail.filter((m) => m.unread)[40];
  box.failMeta.add(lost.id);
  r = await send({ type: "more", accountId: id });
  a = await me();
  ok(!r.ok && a.messages.length === 59 && a.more, "one email that did not load is reported");
  box.failMeta.clear();
  for (let i = 0; i < 5 && a.more; i++) { r = await send({ type: "more", accountId: id }); a = await me(); }
  eq([a.messages.length, a.unread, a.more, a.capped], [76, 76, false, false], "all listed: nothing more offered");
  eq(subjects(a).slice(-1), [87], "the oldest is reached");
  await checkAll();
  eq(shows(), n0, "still no false notification");
  eq(await newCount(await getState()), 0, "older mail is not counted as new on the icon");

  /* really new mail does notify */
  box.add(500, 0, true);
  await checkAll();
  eq(shows(), n0 + 1, "a really new email still notifies");

  /* undo while a refill is on its way */
  a = await me();
  const first = a.messages[1];
  box.delay = 300;
  await doAction(id, [first.id], "read");
  await doAction(id, [a.messages[2].id], "read");
  const running = refreshAccount(id);
  await sleep(50);
  await doAction(id, [first.id], "unread");
  await running;
  await sleep(1200);
  box.delay = 0;
  a = await me();
  ok(a.messages.some((m) => m.id === first.id), "undo during a refill brings the email back");

  /* snoozed emails stay hidden and are replaced */
  await setListWant(id, 0);
  await checkAll();
  a = await me();
  const u0 = a.unread;
  await send({ type: "snooze", accountId: id, id: a.messages[0].id, until: Date.now() + 3600000 });
  await sleep(1000);
  const b = await me();
  ok(b.messages.length === 10 && !b.messages.some((m) => m.id === a.messages[0].id) && b.unread === u0 - 1, "snoozing refills the list without the snoozed one");

  /* a label on screen */
  let v = await send({ type: "view", accountId: id, label: "important" });
  ok(v.ok && v.account.messages.length === 10 && v.account.more && v.account.approx, "label view offers more, its count is an estimate");
  v = await send({ type: "view", accountId: id, label: "important", want: 35 });
  ok(v.ok && v.account.messages.length === 35, "label view gets longer");
  eq((await me()).messages.length, 10, "the label's length does not change the inbox list");

  /* reopening */
  await send({ type: "more", accountId: id });
  eq((await me()).messages.length, 35, "longer again");
  await send({ type: "opened" });
  a = await me();
  ok(a.messages.length === 10 && a.more && a.unread === u0 - 1, "a newly opened popup starts with 10 again, same count");
  views.length = 0;
  delete browser.extension;
  await L.clear();
  await L.set(saved);
  await L.set({ apiAccounts: [], snoozed: [] });
  await S.clear();
  FX.apiHandler = null;
}

async function t_more_web() {
  const saved = FX.box;
  browser.extension = { getViews: () => [{ location: { pathname: "/popup.html" } }] };
  const all = Array.from({ length: 30 }, (x, i) => ({ id: "18d" + (i + 1).toString(16).padStart(13, "0"), subject: "W" + (i + 1), from: "x", time: iso((i + 1) * 10) }));
  FX.box = { "0": { email: "anna@gmail.com", get entries() { const l = all.filter((e) => !e.read); this.extra = Math.max(0, l.length - 20); return l.slice(0, 20); } } };
  await browser.storage.local.set({ options: { gmailMaxAccounts: 1, sound: "none" } });
  await idle();
  await checkAll();
  const id = "gmail:anna@gmail.com";
  const me = async () => (await getState()).accounts.find((x) => x.id === id);
  let a = await me();
  eq([a.messages.length, a.unread, a.more], [10, 30, true], "no sign-in: 10 of 30 listed, more in the feed");
  const n0 = __log.notifications.length;
  const r = await browser.runtime.sendMessage({ type: "more", accountId: id });
  a = await me();
  eq([r.ok, a.messages.length, a.unread, a.more], [true, 20, 30, false], "no sign-in: the feed's 20 are listed, then only Gmail has the rest");
  all.slice(0, 5).forEach((e) => { e.read = true; });
  await refreshAccount(id);
  a = await me();
  eq([a.messages.length, a.unread, a.messages[0].subject], [20, 25, "W6"], "no sign-in: refilled from the feed");
  await checkAll();
  eq(__log.notifications.length, n0, "no sign-in: no notification for older mail");
  await browser.storage.session.clear();
  delete browser.extension;
  FX.box = saved;
}

async function t_abv() {
  await browser.storage.local.set({ options: { gmailEnabled: false, sound: "none" } });
  let r = await browser.runtime.sendMessage({ type: "abvSignIn", email: "me@abv.bg", password: "wrong" });
  ok(!r.ok && /Wrong/.test(r.error), "abv wrong password");
  r = await browser.runtime.sendMessage({ type: "abvSignIn", email: "me@abv.bg", password: "right" });
  ok(r.ok, "abv sign in");
  /* Remove while a check is running must not bring the account back. */
  const running = checkAll();
  await browser.runtime.sendMessage({ type: "abvRemove", email: "me@abv.bg" });
  await running;
  await checkAll();
  const gone = await browser.storage.local.get("abvAccounts");
  eq(gone.abvAccounts, [], "removed ABV account stays removed during a running check");
  r = await browser.runtime.sendMessage({ type: "abvSignIn", email: "me@abv.bg", password: "right" });
  const local = await browser.storage.local.get(null);
  ok(!JSON.stringify(local).includes("right") && !JSON.stringify(local).includes("acc1"), "abv password and access token not stored on disk");
  const s = await checkAll();
  const abv = s.accounts.find((a) => a.service === "abv");
  ok(abv && abv.unread === 2 && abv.folders[0].name === "Входящи", "abv counts, spam excluded, names decoded");
}

async function t_messages() {
  /* Messages from anything other than our own pages are ignored. */
  const listener = browser.runtime.onMessage._ls[0];
  const r = listener({ type: "getState" }, { id: "other@addon", url: "moz-extension://other/x.html" });
  ok(r === undefined, "message from other add-on ignored");
  const r2 = listener({ type: "getState" }, { id: browser.runtime.id, url: "https://evil.example/" });
  ok(r2 === undefined, "message from web page ignored");
}

async function t_sync() {
  const L = browser.storage.local, S = browser.storage.sync;
  const A = "123456-abcdefghijkl.apps.googleusercontent.com", B = "654321-zyxwvutsrqpo.apps.googleusercontent.com";
  const saved = await L.get(null);
  const resetAll = async () => { await L.remove(["options", "clientIdFromSync"]); await S.clear(); };
  await resetAll();
  await L.set({ options: MC.normalizeOptions({ apiClientId: A }) });
  await S.set({ syncClientId: B });
  await sleep(20);
  eq((await MC.getOptions()).apiClientId, A, "sync: local Client ID wins over synced");
  await resetAll();
  await S.set({ syncClientId: B });
  await sleep(20);
  await L.remove(["options", "clientIdFromSync"]);
  eq((await MC.getOptions()).apiClientId, B, "sync: empty local takes synced Client ID");
  eq((await L.get("options")).options.apiClientId, B, "sync: synced Client ID copied to local");
  eq((await L.get("clientIdFromSync")).clientIdFromSync, true, "sync: marked as synced for Settings");
  await resetAll();
  await S.set({ syncClientId: "evil" });
  eq((await MC.getOptions()).apiClientId, "", "sync: bad synced value ignored");
  await resetAll();
  await S.set({ syncClientId: A });
  await sleep(30);
  eq((await L.get("options")).options && (await L.get("options")).options.apiClientId, A, "sync: onChanged copies into empty local");
  await S.set({ syncClientId: B });
  await sleep(30);
  eq((await MC.getOptions()).apiClientId, A, "sync: onChanged never overwrites local");
  await resetAll();
  await MC.setOptions({ apiClientId: A, theme: "dark" });
  eq(await S.get(null), { syncClientId: A }, "sync: saving writes only the Client ID to sync");
  await MC.setOptions({ intervalMin: 5 });
  eq(await S.get(null), { syncClientId: A }, "sync: other settings never reach sync");
  await MC.setOptions({ apiClientId: "" });
  eq((await MC.getOptions()).apiClientId, "", "sync: clearing empties local");
  eq(await S.get(null), {}, "sync: clearing empties sync");
  await resetAll();
  await L.set({ options: MC.normalizeOptions({ apiClientId: A }) });
  eq(await MC.shareClientIdToSync(), true, "sync: older saved Client ID sent up when sync is empty");
  eq(await S.get(null), { syncClientId: A }, "sync: only the Client ID sent up");
  await S.set({ syncClientId: B });
  eq(await MC.shareClientIdToSync(), false, "sync: existing synced Client ID not overwritten");
  await resetAll();
  eq(await MC.shareClientIdToSync(), false, "sync: nothing sent when no Client ID");
  eq(await S.get(null), {}, "sync: sync stays empty without a Client ID");
  await resetAll();
  await L.set(saved);
}

(async () => {
  for (const t of [t_util, t_unsub, t_gmailParse, t_sanitize, t_background_web, t_background_api, t_more, t_more_web, t_abv, t_messages, t_sync]) {
    try { await t(); } catch (e) { results.push({ ok: false, name: t.name + " threw: " + e.message + " " + (e.stack || "").split("\n")[1] }); }
  }
  window.__done = true;
})();
