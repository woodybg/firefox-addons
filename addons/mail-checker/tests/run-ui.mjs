import { chromium } from "/opt/node22/lib/node_modules/playwright/index.mjs";
import fs from "node:fs";
const out = process.argv[2] || "/tmp/shots";
fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--allow-file-access-from-files"] });
const results = [];
const check = (c, n) => { results.push([!!c, n]); };
const errors = [];
/* contrast of a text element against the first solid background behind it */
const contrastOf = (loc) => loc.evaluate((n) => {
  const rgb = (c) => c.match(/[\d.]+/g).map(Number);
  const lum = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  let p = n, bg;
  do { bg = rgb(getComputedStyle(p).backgroundColor); p = p.parentElement; } while (p && bg[3] === 0);
  if (bg[3] === 0) bg = [255, 255, 255];
  const a = lum(rgb(getComputedStyle(n).color).slice(0, 3)), b = lum(bg.slice(0, 3));
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
});
const isBlueLink = (loc) => loc.evaluate((n) => { const s = getComputedStyle(n); const t = document.createElement("i"); t.style.color = "var(--accent)"; document.body.append(t); const a = getComputedStyle(t).color; t.remove(); return s.color === a && s.fontWeight === "600" && s.backgroundColor === "rgba(0, 0, 0, 0)"; });
async function popupPage(opts, viewport) {
  const page = await browser.newPage({ viewport: viewport || { width: 720, height: 560 }, colorScheme: (opts && opts.dark) ? "dark" : "light" });
  const ext = [];
  page.on("pageerror", (e) => { errors.push(e.message); console.log("pageerror:", e.message); });
  page.on("console", (m) => { if (m.type() === "error") console.log("console:", m.text()); });
  await page.route("**/*", (r) => { const u = r.request().url(); if (!u.startsWith("file:") && !u.startsWith("data:") && !u.startsWith("about:")) { ext.push(u); return r.abort(); } return r.continue(); });
  await page.addInitScript({ path: "mock-browser.js" });
  await page.addInitScript({ path: "fake-bg.js" });
  if (opts && opts.options) await page.addInitScript(`browser.storage.local.set({ options: ${JSON.stringify(opts.options)} })`);
  if (opts && opts.init) await page.addInitScript(opts.init);
  await page.goto("file://" + process.cwd() + "/../src/popup.html" + ((opts && opts.query) || ""));
  await page.waitForSelector(".row");
  page.__ext = ext;
  return page;
}
const settle = (p, ms) => p.waitForTimeout(ms || 350);

// 1. opens on one account, laid out like Checker Plus
let p = await popupPage();
check(await p.locator(".row").count() === 3, "opens on one mailbox (3 emails of the first account with mail)");
check(await p.locator(".account-head").count() === 1, "one account bar in single-account view");
check((await p.textContent(".account-head .account-count")) === "(14)", "account bar shows address and (count)");
check((await p.textContent("#btn-account")) === "M", "account picture in the top-right shows the initial");
check(await p.locator(".row .avatar-img").count() === 3, "every email has a sender picture");
check((await p.textContent("#status")).startsWith("21 unread"), "total unread in status bar");
await p.hover(".row >> nth=1");
await settle(p, 500);
await p.screenshot({ path: out + "/1-list-hover.png" });
check(await p.locator(".row >> nth=1 >> .quick button").count() === 5, "hover shows archive, delete, read, snooze, spam");
check(await p.locator(".row >> nth=1 >> .row-star.on").count() === 1, "star button on each card, filled when starred");
// 2. account menu
await p.click("#btn-account");
await settle(p, 400);
await p.screenshot({ path: out + "/2-account-menu.png" });
check(await p.locator(".am-item", { hasText: "@" }).count() === 3, "account menu lists every account");
check(await p.locator(".am-item.current", { hasText: "maria.petrova@gmail.com" }).count() === 1, "current account marked");
check((await p.textContent(".am-item:has-text('maria.work@gmail.com') .am-count")) === "2", "unread count next to each account");
check(await p.locator(".am-open").count() === 1 && await p.locator(".am-item", { hasText: "Add another Google account" }).count() === 1, "Open in Gmail and Add account in the menu");
await p.locator(".am-item", { hasText: "maria.work@gmail.com" }).click();
await settle(p, 300);
check(await p.isHidden("#acct-menu"), "menu closes after picking");
check(await p.locator(".row").count() === 2 && (await p.textContent(".account-name")) === "maria.work@gmail.com", "clicking an account switches to that mailbox");
const last = await p.evaluate(() => browser.storage.local.get("lastAccount"));
check(last.lastAccount === "gmail:maria.work@gmail.com", "last mailbox remembered");
// no-setup account: no undo for archive
const workRow = p.locator(".row", { hasText: "Stefan Kolev" });
await workRow.hover();
await settle(p, 300);
await workRow.locator("button[aria-label='Archive (E)']").click();
await settle(p, 400);
check(await p.isHidden("#toast-undo"), "no Undo for archive on a no-setup account");
await p.keyboard.press("1");
await settle(p, 300);
check((await p.textContent(".account-name")) === "maria.petrova@gmail.com", "key 1 switches to the first account");
// 3. keyboard open
await p.keyboard.press("j");
await p.keyboard.press("Enter");
await p.waitForSelector("iframe.mail-frame");
await settle(p, 500);
await p.screenshot({ path: out + "/3-reading.png" });
check(await p.isHidden("#pane-list"), "reading replaces the list");
check((await p.textContent("#r-pos")) === "1 of 3", "position shown in reading toolbar");
check(await p.locator(".images-bar").count() === 1, "remote images held back with a Load images bar");
const sandbox = await p.getAttribute("iframe.mail-frame", "sandbox");
check(sandbox === "allow-popups allow-popups-to-escape-sandbox", "frame sandbox has no allow-scripts / allow-same-origin");
const srcdoc = await p.getAttribute("iframe.mail-frame", "srcdoc");
check(!srcdoc.includes("tracker.example") && !srcdoc.includes("cdn.example"), "no remote image URL in frame before Load images");
check(await p.locator(".thread-item").count() === 3, "thread shows 3 messages");
check(await p.locator(".att-name").textContent() === "route-map.pdf", "attachment listed");
check(p.__ext.length === 0, "no remote request while reading: " + p.__ext.join(","));
await p.click(".images-bar button");
await settle(p);
const srcdoc2 = await p.getAttribute("iframe.mail-frame", "srcdoc");
check(srcdoc2.includes("cdn.example/banner.png") && srcdoc2.includes('referrerpolicy="no-referrer"'), "Load images puts images back, no referrer");
// 4. quick reply
await p.keyboard.press("r");
await settle(p, 200);
check(await p.locator(".quick-reply.active").count() === 1, "R opens the quick reply box");
check((await p.textContent(".qr-to")) === "To georgi@example.com", "quick reply shows the recipient");
await p.keyboard.type("Yes, see you at 7:30!");
await settle(p, 100);
await p.screenshot({ path: out + "/4-quick-reply.png" });
await p.keyboard.press("Control+Enter");
await settle(p);
let sent = await p.evaluate(() => window.__sent);
check(sent && sent.draft.threadId === "19a0000000000001" && sent.draft.inReplyTo === "<x@example.com>" && sent.draft.subject === "Re: Plans for Saturday"
  && sent.draft.to === "georgi@example.com" && sent.draft.body.startsWith("Yes, see you at 7:30!") && sent.draft.body.includes("> Hi Maria"), "quick reply sent in thread with quote");
await p.click("#qr-text");
await p.keyboard.type("Longer answer");
await p.click(".qr-buttons button[aria-label='Open the full editor']");
await p.waitForSelector("form.composer");
const toVal = await p.inputValue("form.composer .c-row:nth-child(2) input");
check(toVal === "georgi@example.com", "full editor To filled");
check((await p.inputValue("textarea.c-body")).startsWith("Longer answer"), "full editor keeps the quick reply text");
await p.keyboard.press("Escape");
await settle(p, 200);
check(await p.locator("iframe.mail-frame").count() === 1, "Esc in the editor goes back to the email");
// 5. archive with undo (Google sign-in account)
await p.keyboard.press("e");
await settle(p, 500);
let acts = await p.evaluate(() => window.__actions);
const arch = acts && acts.filter((x) => x.accountId.includes("petrova"));
check(arch && arch[0].action === "archive", "E archives");
check(await p.isVisible("#toast-undo"), "Undo offered after archive");
await p.keyboard.press("z");
await settle(p, 400);
acts = await p.evaluate(() => window.__actions);
check(acts.some((x) => x.action === "inbox"), "Z undoes archive (moves back to Inbox)");
await p.keyboard.press("Escape");
await settle(p);
// 6. snooze
await p.click(".row >> nth=0", { position: { x: 120, y: 40 } });
await p.waitForSelector("iframe.mail-frame");
await p.keyboard.press("b");
await settle(p, 200);
check(await p.locator(".menu-item").count() === 4, "B opens the snooze menu with 4 times");
await p.locator(".menu-item", { hasText: "Tomorrow" }).click();
await settle(p, 400);
const sn = await p.evaluate(() => window.__snoozed);
check(sn && sn.length === 1 && sn[0].until > Date.now() + 3600000, "snooze sent with a future time");
await p.keyboard.press("Escape");
await p.click("#btn-label");
await p.locator(".menu-item", { hasText: "Snoozed" }).click();
await settle(p, 300);
check(await p.locator(".row .snooze-until").count() === 1, "Snoozed view lists the email with its time");
// 7. label switching
await p.keyboard.press("1");
await settle(p, 300);
check((await p.textContent("#label-name")) === "Inbox, Starred", "title shows the watched labels");
await p.click("#btn-label");
await p.locator(".menu-item", { hasText: "Starred" }).click();
await settle(p, 400);
const views = await p.evaluate(() => window.__views);
check(views && views[0].label === "starred" && views[0].accountId === "gmail:maria.petrova@gmail.com", "label switch asks for that label");
check((await p.textContent("#label-name")) === "Starred", "title shows Starred");
await p.keyboard.press("0");
await settle(p, 300);
check((await p.textContent("#label-name")) === "All inboxes" && await p.locator(".account-head").count() === 3, "0 shows all accounts together");
// 8. help
await p.keyboard.press("?");
await settle(p, 200);
await p.screenshot({ path: out + "/6-help.png" });
await p.close();

// dark: list, account menu, compact, reading, search
p = await popupPage({ dark: true });
await settle(p, 400);
await p.screenshot({ path: out + "/7-dark-list.png" });
await p.click("#btn-account");
await settle(p, 400);
await p.screenshot({ path: out + "/7b-dark-account-menu.png" });
await p.keyboard.press("Escape");
await p.click("#btn-view");
await p.locator(".menu-item", { hasText: "Compact" }).click();
await settle(p, 300);
check(await p.evaluate(() => document.body.classList.contains("compact")), "Compact density applies");
let saved = await p.evaluate(() => browser.storage.local.get("options"));
check(saved.options && saved.options.density === "compact", "density is saved");
await p.hover(".row >> nth=0");
await settle(p, 400);
await p.screenshot({ path: out + "/8-dark-compact.png" });
await p.click(".row >> nth=0", { position: { x: 120, y: 20 } });
await p.waitForSelector("iframe.mail-frame");
await settle(p, 500);
await p.screenshot({ path: out + "/9-dark-reading.png" });
await p.keyboard.press("Escape");
await p.keyboard.press("/");
await p.keyboard.type("statement");
await settle(p, 100);
check(await p.locator(".row").count() === 1, "search filters to 1");
await p.keyboard.press("Escape");
await settle(p, 100);
check(await p.isHidden("#searchbar") && await p.locator(".row").count() === 3, "Esc closes search");
await p.click("#btn-view");
await p.locator(".menu-item", { hasText: "Show all accounts together" }).click();
await settle(p, 300);
saved = await p.evaluate(() => browser.storage.local.get("options"));
check(saved.options.popupView === "all" && await p.locator(".account-head").count() === 3, "all-accounts view can be the default");
await p.click("#btn-dnd");
await settle(p, 200);
await p.screenshot({ path: out + "/10-dnd-menu.png" });
await p.close();

// sidebar
p = await popupPage({ query: "?view=sidebar" }, { width: 330, height: 700 });
await p.click(".row >> nth=1", { position: { x: 80, y: 30 } });
await p.waitForSelector("iframe.mail-frame");
await settle(p, 400);
await p.screenshot({ path: out + "/11-sidebar-reading.png" });
await p.close();

// account switcher on the account bar (Gmail account header) and folding a mailbox in All accounts
for (const dark of [false, true]) {
  let sp = await popupPage({ dark });
  const name = dark ? "dark" : "light";
  const title = sp.locator(".account-head .account-title");
  const sw = sp.locator(".account-head .acct-switch");
  check((await title.getAttribute("aria-haspopup")) === null && (await title.getAttribute("title")) === "Open Gmail for maria.petrova@gmail.com" && await title.locator("i").count() === 0, "address on the account bar is a plain open link with an Open Gmail title (" + name + ")");
  check(await sw.count() === 1 && (await sw.getAttribute("aria-haspopup")) === "menu" && (await sw.getAttribute("aria-label")) === "Switch account" && await sw.locator(".i-select").count() === 1, "the up-down switch icon is its own button after the address (" + name + ")");
  const swb = await sw.boundingBox(); const tb0 = await title.boundingBox();
  check(swb.width >= 24 && swb.height >= 24 && swb.x >= tb0.x + tb0.width, "switch button is at least 24px and sits after the address (" + name + ")");
  await title.hover();
  check(await sp.evaluate(() => { const n = document.querySelector(".account-head .account-name"); return getComputedStyle(n).textDecorationLine.includes("underline") && getComputedStyle(n.parentElement).cursor === "pointer"; }), "hovering the address underlines it with a pointer (" + name + ")");
  if (!dark) await sp.screenshot({ path: out + "/name-hover-light.png", clip: { x: 0, y: 40, width: 720, height: 90 } });
  await title.click();
  await settle(sp, 200);
  const opens = await sp.evaluate(() => window.__opens || []);
  check(opens.length === 1 && /mail\.google\.com/.test(opens[0].url) && await sp.isHidden("#acct-menu"), "clicking the address opens that Gmail inbox and no menu (" + name + ")");
  await sp.evaluate(() => { window.__opens = []; });
  await sw.click();
  await settle(sp, 300);
  check(await sp.isVisible("#acct-menu") && (await sw.getAttribute("aria-expanded")) === "true" && (await sp.evaluate(() => (window.__opens || []).length)) === 0, "clicking the switch icon opens the account list and no tab (" + name + ")");
  check(await sp.locator("#acct-menu .am-current").count() === 0 && await sp.locator("#acct-menu .am-item", { hasText: "@" }).count() === 3, "the list has every account, no big card (" + name + ")");
  const mb = await sp.locator("#acct-menu").boundingBox();
  const tb = await sw.boundingBox();
  check(Math.abs(mb.x - tb.x) < 2 && mb.y >= tb.y + tb.height, "the list opens right under the switch icon (" + name + ")");
  await sp.screenshot({ path: out + "/switcher-dropdown-" + name + ".png" });
  if (dark) {
    await sp.keyboard.press("Escape");
    await sp.keyboard.press("0");
    await settle(sp, 200);
    await sp.locator(".account-head .fold >> nth=0").click();
    await sp.mouse.move(360, 520);
    await settle(sp, 300);
    await sp.screenshot({ path: out + "/switcher-all-folded-dark.png" });
  }
  if (!dark) {
    await sp.keyboard.press("ArrowDown");
    check(await sp.evaluate(() => document.activeElement.textContent.includes("maria.work@gmail.com")), "arrow key moves to the next account");
    await sp.keyboard.press("Escape");
    await settle(sp, 100);
    check(await sp.isHidden("#acct-menu") && await sp.evaluate(() => document.activeElement.classList.contains("acct-switch")), "Esc closes it and focus goes back to the switch icon");
    await sw.click();
    await settle(sp, 200);
    await sp.mouse.click(300, 548);
    await settle(sp, 100);
    check(await sp.isHidden("#acct-menu"), "clicking outside closes it");
    await sw.focus();
    await sp.keyboard.press("Enter");
    await settle(sp, 200);
    check(await sp.isVisible("#acct-menu"), "Enter on the focused switch icon opens the list");
    await sp.keyboard.press("ArrowDown");
    await sp.keyboard.press("Enter");
    await settle(sp, 300);
    check(await sp.isHidden("#acct-menu") && (await sp.textContent(".account-name")) === "maria.work@gmail.com" && await sp.locator(".row").count() === 2, "Enter on an account switches to that mailbox");
    const la = await sp.evaluate(() => browser.storage.local.get("lastAccount"));
    check(la.lastAccount === "gmail:maria.work@gmail.com", "account picked from the bar is remembered");
    check(await sp.locator(".account-head .fold").count() === 0, "no fold arrow in one-mailbox view");
    await sp.screenshot({ path: out + "/switcher-single-view.png" });
    await sp.locator(".account-head .acct-switch").click();
    await settle(sp, 200);
    await sp.locator(".am-item", { hasText: "All accounts" }).click();
    await settle(sp, 300);
    check(await sp.locator(".account-head").count() === 3, "All accounts picked from the bar list");
    await sp.evaluate(() => { window.__opens = []; });
    await sp.locator(".account-head .account-title >> nth=1").click();
    await settle(sp, 200);
    const o2 = await sp.evaluate(() => window.__opens || []);
    check(o2.length === 1 && /mail\.google\.com/.test(o2[0].url) && await sp.isHidden("#acct-menu") && await sp.locator(".account.folded").count() === 0, "All accounts: clicking an address opens that Gmail, no menu, no fold");
    // fold a mailbox
    const firstFold = sp.locator(".account-head .fold >> nth=0");
    check(await sp.locator(".account-head .fold .i-chevron").count() === 3 && await sp.locator(".account-head .fold .i-select").count() === 0, "fold uses the single arrow, not the switch icon");
    check(await sp.locator(".account-head .fold").count() === 3 && (await firstFold.getAttribute("aria-expanded")) === "true" && (await firstFold.getAttribute("title")) === "Hide emails", "every bar in All accounts has a fold arrow");
    await firstFold.click();
    await settle(sp, 300);
    check(await sp.locator(".row").count() === 2 && await sp.locator(".account.folded").count() === 1, "folding hides that mailbox's emails, the others move up");
    check((await sp.getAttribute(".account-head .fold >> nth=0", "aria-expanded")) === "false" && (await sp.getAttribute(".account-head .fold >> nth=0", "title")) === "Show emails", "fold arrow says Show emails when folded");
    check((await sp.textContent(".account.folded .account-count")) === "(14)", "a folded mailbox still shows its count");
    const fs1 = await sp.evaluate(() => browser.storage.local.get("foldedAccounts"));
    check(JSON.stringify(fs1.foldedAccounts) === '["gmail:maria.petrova@gmail.com"]', "folded mailbox is saved");
    await sp.keyboard.press("g");
    await settle(sp, 300);
    check(await sp.locator(".account.folded").count() === 1, "a new check does not unfold it");
    await sp.mouse.move(360, 520);
    await settle(sp, 200);
    await sp.screenshot({ path: out + "/switcher-all-folded.png" });
    const kept = await sp.evaluate(() => browser.storage.local.get(["foldedAccounts", "lastAccount"]));
    await sp.close();
    sp = await popupPage({ init: `browser.storage.local.set(${JSON.stringify(kept)})` });
    await settle(sp, 300);
    check(await sp.locator(".account.folded").count() === 1 && await sp.locator(".row").count() === 2, "folded mailbox and All accounts stay after reopening the popup");
    await sp.keyboard.press("/");
    await sp.keyboard.type("statement");
    await settle(sp, 100);
    check(await sp.locator(".row").count() === 1, "search still finds mail in a folded mailbox");
    await sp.keyboard.press("Escape");
    await settle(sp, 100);
    await sp.locator(".account-head .fold >> nth=0").click();
    await settle(sp, 300);
    check(await sp.locator(".account.folded").count() === 0 && await sp.locator(".row").count() === 5, "unfolding shows the emails again");
    const fs2 = await sp.evaluate(() => browser.storage.local.get("foldedAccounts"));
    check(Array.isArray(fs2.foldedAccounts) && fs2.foldedAccounts.length === 0, "unfold is saved");
    await sp.keyboard.press("2");
    await settle(sp, 200);
    check((await sp.textContent(".account-name")) === "maria.work@gmail.com", "keys 1-9 still switch accounts");
    await sp.click("#btn-account");
    await settle(sp, 200);
    check(await sp.isVisible("#acct-menu .am-current"), "round picture still opens the full account menu");
  }
  await sp.close();
}
{
  const one = `(() => { const o = window.__sendMessageOverride; window.__sendMessageOverride = async (m) => {
    const r = await o(m); if ((m.type === "getState" || m.type === "check") && r && r.accounts) r.accounts = r.accounts.slice(0, 1); return r; }; })();`;
  const sp = await popupPage({ init: one });
  check(await sp.locator(".account-head .i-select").count() === 0 && await sp.locator(".account-head .acct-switch").count() === 0, "with one account the bar has no switch icon");
  await sp.click(".account-head .account-title");
  await settle(sp, 200);
  check(await sp.isHidden("#acct-menu") && (await sp.evaluate(() => (window.__opens || []).length)) === 1, "with one account clicking the address opens Gmail, no menu");
  await sp.close();
}
{
  // Expired Google sign-in: the popup's button asks Google for that address, without going to Settings.
  const expired = (clientId) => `(() => { const o = window.__sendMessageOverride; window.__sendMessageOverride = async (m) => {
    if (m.type === "apiSignInFromPopup") { window.__signIns = (window.__signIns || []).concat([m]); return { ok: false, error: "You picked a different Google account. Pick " + m.email + " to sign it in again." }; }
    const r = await o(m); if ((m.type === "getState" || m.type === "check") && r && r.accounts) Object.assign(r.accounts[0], { error: "Google sign-in needed.", needsSignIn: true, messages: [], unread: 0 }); return r; }; })();`;
  const all = { popupView: "all", apiClientId: "123456789012-abcdefghijklmnop.apps.googleusercontent.com" };
  let sp = await popupPage({ init: expired(), options: all });
  const btn = sp.locator(".account[data-acc='gmail:maria.petrova@gmail.com'] .note.error button");
  check((await btn.textContent()) === "Sign in with Google", "expired Google account offers Sign in with Google");
  await btn.click();
  await settle(sp, 200);
  const si = await sp.evaluate(() => window.__signIns);
  check(si && si.length === 1 && si[0].email === "maria.petrova@gmail.com", "Sign in with Google asks for that account's address");
  check(!(await sp.evaluate(() => window.__log.optionsOpened)), "Sign in with Google does not open Settings");
  check((await sp.textContent("#toast-text")).includes("different Google account"), "wrong account picked shows a plain error");
  await sp.close();
  sp = await popupPage({ init: expired(), options: { popupView: "all" } });
  await sp.click(".account[data-acc='gmail:maria.petrova@gmail.com'] .note.error button");
  await settle(sp, 200);
  check(await sp.evaluate(() => window.__log.optionsOpened && !(window.__signIns || []).length), "without a Client ID the button still opens Settings");
  await sp.close();
}

const OVERRIDE = () => { const o = window.__sendMessageOverride; window.__sendMessageOverride = async (m) => {
  if (m.type === "apiList") return ["maria.petrova@gmail.com"]; if (m.type === "abvList") return ["maria@abv.bg"]; if (m.type === "apiRedirect") return "https://8f2c1d0e9a.extensions.allizom.org/"; return o(m); }; };
const COLOR = "#8a4bd6";
const COLOR_EMAIL = "maria.work@gmail.com";
// light/dark pill switch, Do not disturb bell and settings cog in the app bar
for (const dark of [false, true]) {
  const tp = await popupPage({ dark });
  const name = dark ? "dark" : "light";
  check((await tp.getAttribute("#btn-theme", "role")) === "switch", "theme control is a switch (" + name + ")");
  check((await tp.getAttribute("#btn-theme", "aria-checked")) === String(dark), "switch shows the theme on screen when set to system (" + name + ")");
  check(await tp.locator("#btn-dnd i.i-bell-off").count() === 1 && await tp.locator("#btn-dnd i.i-moon").count() === 0, "Do not disturb uses the bell, not the moon");
  check(await tp.locator("#btn-settings i.i-gear").count() === 1, "settings button keeps the cog");
  await tp.screenshot({ path: out + "/appbar-" + name + ".png", clip: { x: 0, y: 0, width: 720, height: 120 } });
  await tp.click("#btn-theme");
  await tp.waitForTimeout(250);
  const flipped = dark ? "light" : "dark";
  check((await tp.evaluate(() => document.documentElement.dataset.theme)) === flipped, "one click switches system " + name + " to " + flipped);
  check((await tp.getAttribute("#btn-theme", "aria-checked")) === String(!dark), "knob moves after click (" + name + ")");
  const st = await tp.evaluate(() => browser.storage.local.get("options"));
  check(st.options && st.options.theme === flipped, "theme saved as " + flipped);
  check(await tp.isHidden("#menu") && await tp.locator(".row").count() > 0, "popup stays open, no menu or settings page");
  await tp.focus("#btn-theme");
  await tp.keyboard.press("Space");
  await tp.waitForTimeout(250);
  check((await tp.evaluate(() => document.documentElement.dataset.theme)) === name, "Space flips it back");
  await tp.close();
}

// subject of an open email opens that same email in Gmail (like Checker Plus)
{
  const hp = await popupPage();
  const opens = () => hp.evaluate(() => window.__opens || []);
  const last = async () => { const o = await opens(); return o[o.length - 1]; };
  const EXACT = "https://mail.google.com/mail/?authuser=x#all/19a0000000000001";
  await hp.click(".row >> nth=0", { position: { x: 120, y: 40 } });
  await hp.waitForSelector("iframe.mail-frame");
  check((await opens()).length === 0, "clicking a card in the list still opens it in the popup, not Gmail");
  const link = hp.locator(".read-head a.read-subject-link");
  check(await link.count() === 1, "open email's subject is a link");
  check((await link.getAttribute("href")) === EXACT, "subject links to that exact email, not the inbox");
  check((await link.getAttribute("title")) === "Open in Gmail", "subject tooltip says Open in Gmail");
  check(await hp.locator(".read-head .read-from a").count() === 0, "sender line stays plain text, address can be selected");
  check(await link.evaluate((a) => getComputedStyle(a.querySelector("i.i-open")).opacity) === "0", "open-in-tab glyph hidden until hover");
  await link.hover();
  await settle(hp, 250);
  check(await link.evaluate((a) => getComputedStyle(a.querySelector("i.i-open")).opacity) === "1", "hover shows the open-in-tab glyph");
  check(await link.evaluate((a) => getComputedStyle(a.querySelector(".read-subject-text")).textDecorationLine) === "underline", "hover underlines the subject");
  await hp.screenshot({ path: out + "/subject-hover.png" });
  await link.click();
  await settle(hp, 150);
  let o = await last();
  check(o && o.url === EXACT && o.background === false, "click opens the exact email in Gmail");
  await link.click({ modifiers: ["Control"] });
  await settle(hp, 150);
  o = await last();
  check((await opens()).length === 2 && o.url === EXACT && o.background === true, "Ctrl+click opens it in a background tab");
  await link.click({ button: "middle" });
  await settle(hp, 150);
  o = await last();
  check((await opens()).length === 3 && o.background === true, "middle-click opens it in a background tab");
  check(hp.url().startsWith("file:"), "popup did not navigate away");
  await link.focus();
  await hp.keyboard.press("Enter");
  await settle(hp, 150);
  o = await last();
  check((await opens()).length === 4 && o.url === EXACT && o.background === false, "Enter on the subject opens it");
  await link.focus();
  await hp.keyboard.press("Space");
  await settle(hp, 150);
  o = await last();
  check((await opens()).length === 5 && o.url === EXACT, "Space on the subject opens it");
  await hp.keyboard.press("Escape");
  await settle(hp, 200);
  await hp.keyboard.press("2");
  await settle(hp, 300);
  await hp.click(".row >> nth=0", { position: { x: 120, y: 40 } });
  await hp.waitForSelector(".read-head a.read-subject-link");
  check((await hp.getAttribute(".read-head a.read-subject-link", "href")) === "https://mail.google.com/mail/u/1/#all/18c2000000000001", "no-setup account links to the same email in its own u/1 mailbox");
  await hp.close();
  const cp = await popupPage();
  await cp.click("#btn-compose");
  await cp.waitForSelector("form.composer");
  check(await cp.locator(".read-head a.read-subject-link").count() === 0, "compose header is not a link");
  await cp.close();
}

// Unsubscribe straight from the list: a blue link after the sender, one press, Undo
for (const [name, opts, vp] of [["light", {}], ["dark", { dark: true }], ["compact", { options: { density: "compact" } }], ["sidebar", { query: "?view=sidebar" }, { width: 330, height: 700 }], ["sidebar-compact", { query: "?view=sidebar", options: { density: "compact" } }, { width: 330, height: 700 }]]) {
  const up = await popupPage(Object.assign({}, opts, { init: `(() => { const o = window.__sendMessageOverride; window.__sendMessageOverride = async (m) => { const r = await o(m); if (m.type === "getState") r.accounts[0].messages[1].from = "Bank Statements and Everything Else You Never Asked For From The Bank Of Examples International Holdings"; return r; }; })();` }), vp);
  await settle(up);
  const links = up.locator(".row .unsub-link");
  check(await links.count() === 2 && await up.locator(".row >> nth=0 >> .unsub-link").count() === 0, "list shows Unsubscribe only on the emails that offer it (" + name + ")");
  check(await isBlueLink(links.first()), "it is a semi-bold link in the popup's blue, not a filled button (" + name + ")");
  const row = up.locator(".row >> nth=1");
  await up.screenshot({ path: out + "/unsub-list-" + name + ".png" });
  await row.hover();
  await settle(up);
  const l = await links.first().boundingBox(); const f = await row.locator(".from").boundingBox(); const q = await row.locator(".quick").boundingBox(); const r = await row.boundingBox();
  check(l.width > 60 && l.x >= f.x + f.width && l.x + l.width <= r.x + r.width && f.width > 40, "a long sender name shortens, the link stays whole (" + name + ")");
  check(l.x + l.width <= q.x || l.y + l.height <= q.y, "the buttons shown on hover never cover the link (" + name + ")");
  await up.evaluate(() => { document.querySelectorAll(".row")[1].classList.add("selected"); });
  check(await contrastOf(links.first()) >= 4.5, "link readable on a hovered, selected card (" + name + ")");
  await up.evaluate(() => { document.querySelectorAll(".row")[1].classList.remove("selected"); });
  await up.screenshot({ path: out + "/unsub-list-hover-" + name + ".png" });
  check(await links.first().evaluate((b) => { const c = b.getBoundingClientRect(); return document.elementFromPoint(c.x + c.width / 2, c.y + c.height / 2) === b; }), "the link itself takes the click (" + name + ")");
  await up.close();
}
{
  const up = await popupPage();
  const unsubs = () => up.evaluate(() => window.__unsubs || []);
  const row = up.locator(".row", { hasText: "Elena" });
  check((await row.locator(".unsub-link").getAttribute("aria-label")) === "Unsubscribe from Elena Dimitrova", "link names the sender for screen readers");
  await row.locator(".unsub-link").dblclick();
  await settle(up, 200);
  let u = await unsubs();
  check(u.length === 1 && u[0].how === "post" && u[0].target.https === "https://list.example/u?b=2" && u[0].mid === "19a0000000000003", "one press sends the request, a double press only one; one-click way chosen");
  check(await up.evaluate(() => String(getSelection())) === "", "a double press highlights no text");
  check(await up.isVisible("#pane-list") && await up.isHidden("#menu"), "no question asked and the email is not opened");
  check((await up.textContent("#toast-text")) === "Unsubscribing from Elena Dimitrova" && (await up.textContent("#toast-undo")) === "Undo", "toast names the sender and offers Undo");
  check((await row.locator(".unsub").textContent()) === "Unsubscribing…" && !(await isBlueLink(row.locator(".unsub-note"))), "row says Unsubscribing, in grey");
  await up.screenshot({ path: out + "/unsub-toast-light.png" });
  await up.keyboard.press("z");
  await settle(up, 200);
  check(await up.evaluate(() => window.__unsubUndone) === "gmail:maria.petrova@gmail.com|19a0000000000003" && (await up.textContent("#toast-text")) === "Not unsubscribed" && await row.locator(".unsub-link").count() === 1, "Z undoes it and the link comes back");
  await row.locator(".unsub-link").focus();
  await up.keyboard.press("Enter");
  await settle(up, 200);
  check((await unsubs()).length === 2 && await up.isVisible("#pane-list"), "Enter on the focused link unsubscribes and does not open the email");
  await up.evaluate(() => window.__unsubFinish({ ok: true, how: "post" }));
  await settle(up, 200);
  check((await row.locator(".unsub").textContent()) === "Unsubscribe sent" && (await up.textContent("#toast-text")) === "Unsubscribe request sent" && (await up.textContent("#toast-undo")) === "Report spam", "after it is sent: row and toast say so, Report spam offered");
  await up.evaluate(() => renderList());
  check(await row.locator(".unsub-link").count() === 0, "still marked as sent after the list is drawn again");
  await up.click("#toast-undo");
  await settle(up, 250);
  const acts = await up.evaluate(() => window.__actions || []);
  check(acts.length === 1 && acts[0].action === "spam" && acts[0].ids[0] === "19a0000000000003", "Report spam in the toast reports that email");
  const bank = up.locator(".row", { hasText: "Bank Statements" });
  await bank.locator(".unsub-link").click();
  await settle(up, 200);
  u = await unsubs();
  check(u[2].how === "web" && (await up.textContent("#toast-text")) === "Opened the sender's page in a new tab. Finish there." && await bank.locator(".unsub-link").count() === 1, "page-only sender: page opened at once, never called unsubscribed");
  await up.close();

  // the open email: same link, same one press
  const ur = await popupPage();
  await ur.click(".row >> nth=0", { position: { x: 120, y: 40 } });
  await ur.waitForSelector("iframe.mail-frame");
  await ur.click(".read-from .unsub-link");
  await settle(ur, 200);
  u = await ur.evaluate(() => window.__unsubs || []);
  check(u.length === 1 && u[0].how === "post" && u[0].mid === "19a00000000000c3" && await ur.isVisible("#pane-read"), "open email: one press, no question");
  await ur.evaluate(() => window.__unsubFinish({ ok: false, page: true, error: "The sender's server did not answer." }));
  await settle(ur, 200);
  check((await ur.textContent("#toast-text")) === "The sender's server did not answer." && (await ur.textContent("#toast-undo")) === "Open their page" && await ur.locator(".read-from .unsub-link").count() === 1, "failure is said, the link comes back and their page is offered");
  await ur.click("#toast-undo");
  await settle(ur, 200);
  check((await ur.evaluate(() => window.__unsubs))[1].how === "web", "Open their page opens it");
  await ur.click(".thread-item >> nth=0");
  await settle(ur, 200);
  check(await ur.locator(".read-from .unsub-link").count() === 0, "no Unsubscribe link on an email that has none");
  await ur.keyboard.press("Escape");
  await ur.keyboard.press("2");
  await settle(ur, 300);
  check(await ur.locator(".row .unsub-link").count() === 0, "no-setup account: nothing in the list, Gmail's feed does not say");
  await ur.click(".row >> nth=0", { position: { x: 120, y: 40 } });
  await ur.waitForSelector(".read-from .unsub-link");
  await ur.click(".read-from .unsub-link");
  await settle(ur, 200);
  u = await ur.evaluate(() => window.__unsubs);
  check(u[2].how === "web" && u[2].target.https === "https://linear.example/unsubscribe?k=2", "no-setup account: link found in the open email opens the page");
  await ur.close();

  // popup opened again during the wait
  const ua = await popupPage({ init: `window.__unsubPending = [{ key: "gmail:maria.petrova@gmail.com|19a0000000000003", name: "Elena Dimitrova", until: Date.now() + 4000 }];` });
  await settle(ua, 200);
  check((await ua.textContent("#toast-text")) === "Unsubscribing from Elena Dimitrova" && await ua.isVisible("#toast-undo") && (await ua.locator(".row", { hasText: "Elena" }).locator(".unsub").textContent()) === "Unsubscribing…", "popup opened again during the wait still offers Undo");
  // the pages themselves may not make requests, whatever the background is allowed
  const blocked = await ua.evaluate(() => new Promise((r) => { document.addEventListener("securitypolicyviolation", (e) => r(e.effectiveDirective), { once: true }); fetch("https://evil.example/").catch(() => {}); setTimeout(() => r(""), 1000); }));
  check(blocked === "connect-src" && ua.__ext.length === 0, "popup page cannot send requests anywhere");
  await ua.close();
}

// settings page: sidebar with one category at a time
async function settingsPage(dark, width) {
  const op = await browser.newPage({ viewport: { width: width || 1100, height: 820 }, colorScheme: dark ? "dark" : "light" });
  op.on("pageerror", (e) => { settingsErrors.push(e.message); console.log("options pageerror:", e.message); });
  await op.route("**/*", (r) => { const u = r.request().url(); if (!u.startsWith("file:") && !u.startsWith("data:")) return r.abort(); return r.continue(); });
  await op.addInitScript({ path: "mock-browser.js" });
  await op.addInitScript({ path: "fake-bg.js" });
  await op.addInitScript(OVERRIDE);
  await op.goto("file://" + process.cwd() + "/../src/options.html");
  await op.waitForTimeout(600);
  return op;
}
const settingsErrors = [];
const CATS = ["Accounts", "Appearance", "Notifications", "Sound", "Shortcuts", "Backup", "Privacy"];
let op = await settingsPage(false);
check(JSON.stringify(await op.locator(".side button").allTextContents()) === JSON.stringify(CATS), "sidebar categories in order");
check(await op.locator("section[data-section]:visible").count() === 1 && await op.isVisible("[data-section=accounts]"), "opens on Accounts only");
check(await op.locator("details:not([open])").count() === await op.locator("details").count(), "Learn more and Advanced start closed");
{
  const before = await op.inputValue("#client-id");
  const SID = "123456-abcdefghijkl.apps.googleusercontent.com";
  await op.evaluate(async (id) => { await browser.storage.sync.set({ syncClientId: id }); await MC.adoptSyncedClientId(id); }, SID);
  await op.waitForTimeout(200);
  check(before === "" && await op.inputValue("#client-id") === SID && (await op.getAttribute("#client-synced", "hidden")) === null, "Client ID arriving from Sync shows in open Settings");
  await op.evaluate(async () => { await MC.setOptions({ apiClientId: "" }); });
  await op.reload(); await op.waitForTimeout(600);
}
check(await op.locator("main p.help, main span.help").evaluateAll((ns) => ns.every((n) => n.textContent.trim().split(/\s+/).length <= 12)), "help lines are 12 words or fewer");
check(await op.locator(".lbl > span:first-child, .lbl > b").evaluateAll((ns) => ns.every((n) => n.textContent.trim().split(/\s+/).length <= 6)), "labels are short");
check(await op.locator("#abv-list .acct-row").count() >= 1 && await op.locator("#abv-list .acct-row .dot").count() >= 1, "accounts listed with colour dot");
check(await op.isVisible("#btn-add-account") && await op.isHidden("#add-panel"), "one Add account button, form hidden");
await op.screenshot({ path: out + "/settings-accounts-light.png" });
await op.click("#btn-add-account");
check(await op.isVisible("#abv-email") && await op.isVisible("#abv-pass"), "Add account shows the form");
await op.screenshot({ path: out + "/settings-add-light.png" });
await op.click("#add-cancel");
await op.click(".side button:has-text('Appearance')");
check(await op.isVisible("[data-section=appearance]") && await op.isHidden("[data-section=accounts]"), "switching category shows only that one");
const firstRow = await op.locator("[data-section=appearance] .row >> nth=0").textContent();
check(firstRow.includes("Theme"), "Theme is first in Appearance");
await op.screenshot({ path: out + "/settings-appearance-light.png" });
await op.click("[data-theme-set=dark]");
await op.waitForTimeout(200);
let so = await op.evaluate(() => browser.storage.local.get("options"));
check(so.options.theme === "dark" && (await op.evaluate(() => document.documentElement.dataset.theme)) === "dark", "Theme Dark saves and applies");
check((await op.getAttribute("[data-theme-set=dark]", "aria-pressed")) === "true", "segmented control marks Dark");
await op.click("[data-section=appearance] label.row:has-text('Show previews')");
await op.waitForTimeout(200);
so = await op.evaluate(() => browser.storage.local.get("options"));
check(so.options.showSnippet === false, "clicking a switch row saves it");
await op.selectOption("[data-opt=density]", "compact");
await op.selectOption("#account-colors .color-row >> nth=1 >> select", COLOR);
await op.click(".side button:has-text('Sound')");
await op.selectOption("[data-opt=sound]", "bell");
await op.waitForTimeout(250);
so = await op.evaluate(() => browser.storage.local.get("options"));
check(so.options.sound === "bell" && so.options.density === "compact", "options page saves changes");
check(so.options.accountColors[COLOR_EMAIL] === COLOR, "account colour saved");
await op.click(".side button:has-text('Notifications')");
await op.screenshot({ path: out + "/settings-notifications-dark.png" });
await op.close();
for (const w of [900, 1300]) {
  op = await settingsPage(true, w);
  check(await op.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no sideways scroll at " + w + "px");
  if (w === 1300) {
    await op.screenshot({ path: out + "/settings-accounts-dark.png" });
    await op.click(".side button:has-text('Appearance')");
    await op.screenshot({ path: out + "/settings-appearance-dark.png" });
  }
  await op.close();
}
check(settingsErrors.length === 0, "no script errors on the settings page: " + settingsErrors.join(" | "));
// "Show more" at the end of a mailbox
{
  for (const dark of [false, true]) {
    const q = await popupPage({ dark, init: "window.__moreInit = true;" });
    const row = q.locator(".more-row");
    check((await row.textContent()) === "Show more (11)", "end of the list reads Show more (11)");
    await q.evaluate(() => { document.getElementById("list").scrollTop = 9999; });
    await settle(q, 200);
    await q.screenshot({ path: out + "/more-" + (dark ? "dark" : "light") + ".png" });
    if (!dark) {
      const top = await q.evaluate(() => document.getElementById("list").scrollTop);
      await q.evaluate(() => { window.__moreFails = true; window.__moreWait = new Promise((r) => { window.__moreGo = r; }); });
      await row.click();
      check(await q.locator(".note", { hasText: "Loading…" }).count() === 1 && await row.count() === 0, "quiet Loading… while the next emails come");
      await q.evaluate(() => window.__moreGo());
      await settle(q, 200);
      check((await q.textContent(".more-failed .error")) === "Could not reach Gmail." && (await row.textContent()) === "Try again" && await q.locator(".row").count() === 3, "failure says so, offers Try again and keeps the list");
      await q.evaluate(() => { window.__moreFails = false; });
      await row.focus();
      await q.keyboard.press("Enter");
      await settle(q, 200);
      check(await q.isVisible("#pane-list") && await q.locator(".row").count() === 14, "Enter on the row loads the rest, no email opened");
      check(await q.locator(".more-row, .link-row").count() === 0, "no row at the end when nothing is left");
      check(await q.evaluate(() => document.getElementById("list").scrollTop) >= top, "list keeps its place");
      await q.keyboard.press("0");
      await settle(q, 200);
      check(await q.locator(".account").count() === 3 && await q.locator(".more-row").count() === 0, "All accounts shows the loaded emails too");
      const web = await popupPage({ init: "window.__moreInit = true; window.__webRest = true;" });
      await web.keyboard.press("0");
      await settle(web, 200);
      check((await web.locator(".more-row").count()) === 1 && (await web.locator(".link-row", { hasText: "7 more in Gmail" }).count()) === 1, "All accounts: Show more with sign-in, N more in Gmail without");
      await web.click(".more-row");
      await settle(web, 200);
      check((await web.evaluate(() => window.__mores.length)) === 1 && await web.locator(".account >> nth=0 >> .row").count() === 14 && await web.locator(".account >> nth=1 >> .row").count() === 2, "All accounts: only the pressed mailbox gets longer");
      // a label on screen refills when its emails leave it
      await web.evaluate(() => { const real = window.__sendMessageOverride; window.__views = []; window.__sendMessageOverride = async (m) => { const r = await real(m); if (m.type === "view") Object.assign(r.account, { unread: 9, more: true, approx: true }); return r; }; });
      await web.evaluate(() => switchView("gmail:maria.petrova@gmail.com", "important"));
      await settle(web, 150);
      check((await web.textContent(".more-row")) === "Show more (about 8)", "an estimated count says about");
      await web.click(".more-row");
      await settle(web, 150);
      await web.hover(".row");
      await web.locator(".row button[aria-label^='Mark as read']").click();
      await settle(web, 1000);
      check(await web.evaluate(() => window.__views.map((m) => m.want || 0).join()) === "0,26,26" && await web.locator(".row").count() === 1, "label view: longer list asked for, refilled after an email is read");
      await web.close();
    }
    await q.close();
  }
}
await browser.close();
check(errors.length === 0, "no script errors on any page: " + errors.join(" | "));
let fail = 0;
for (const [okk, n] of results) { if (!okk) fail++; console.log((okk ? "PASS " : "FAIL ") + n); }
console.log(`${results.length - fail} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
