import { chromium } from "/opt/node22/lib/node_modules/playwright/index.mjs";
import fs from "node:fs";
/* Popup and settings checks for ABV Checker 1.1, with screenshots.
   Usage: node run-ui.mjs <screenshot folder> */
const out = process.argv[2] || "/tmp/shots";
fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--allow-file-access-from-files"] });
const results = [];
const check = (c, n) => { results.push([!!c, n]); };
const external = [];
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
  page.on("pageerror", (e) => console.log("pageerror:", e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/ERR_FAILED|net::/.test(m.text())) console.log("console:", m.text()); });
  await page.route("**/*", (r) => { const u = r.request().url(); if (!u.startsWith("file:") && !u.startsWith("data:") && !u.startsWith("about:")) { external.push(u); return r.abort(); } return r.continue(); });
  await page.addInitScript({ path: "mock-browser.js" });
  if (opts && opts.listProblem) await page.addInitScript("window.__listProblem = true;");
  await page.addInitScript({ path: "fake-bg.js" });
  if (opts && opts.options) await page.addInitScript(`browser.storage.local.set({ options: ${JSON.stringify(opts.options)} })`);
  if (opts && opts.init) await page.addInitScript(opts.init);
  if (opts && opts.last) await page.addInitScript(`browser.storage.local.set({ lastAccount: ${JSON.stringify(opts.last)} })`);
  await page.goto("file://" + process.cwd() + "/../src/popup.html" + ((opts && opts.query) || ""));
  await page.waitForSelector(".row, .empty, .list-problem");
  await page.waitForTimeout(150);
  return page;
}

// 1. opens on one account, Checker Plus layout
let p = await popupPage();
await p.screenshot({ path: out + "/light-list.png" });
check(await p.locator(".account-head").count() === 1, "opens on one account");
check(await p.locator(".row").count() === 3, "3 email cards for that account");
check((await p.textContent(".account-head")).includes("maria@abv.bg(6)"), "account bar shows address and count");
check((await p.textContent("#folder-name")) === "Inbox", "title is the folder");
check(await p.locator("#btn-account .avatar-img").count() === 1, "round account picture top right");
check(await p.locator("button[title^=Archive], button[title^=Delete], .fab, button[title^='Report spam']").count() === 0, "no buttons ABV cannot do (delete, archive, spam, write)");
await p.hover(".row >> nth=1");
await p.waitForTimeout(100);
check(await p.locator(".row >> nth=1 >> .quick button").count() === 3 && await p.locator(".row >> nth=1 >> .quick").isVisible(), "hover shows mark as read, snooze, open");
await p.screenshot({ path: out + "/light-hover.png" });

// account switcher
await p.click("#btn-account");
await p.waitForTimeout(100);
await p.screenshot({ path: out + "/light-account-menu.png" });
check(await p.locator(".am-item").count() === 6, "account menu: 2 accounts, all, snoozed, add, manage");
check((await p.textContent(".acct-menu")).includes("ivan@abv.bg"), "other account listed with count");
await p.click(".am-item >> text=ivan@abv.bg");
await p.waitForTimeout(100);
check((await p.textContent(".account-head")).includes("ivan@abv.bg") && await p.locator(".row").count() === 2, "clicking an address shows that mailbox");
await p.keyboard.press("0");
await p.waitForTimeout(100);
check(await p.locator(".account-head").count() === 2 && await p.locator(".row").count() === 5 && await p.locator(".acct-mark").count() === 5, "0 shows all accounts, with a colour bar per account");
await p.keyboard.press("1");
await p.waitForTimeout(100);
check((await p.textContent(".account-head")).includes("maria@abv.bg"), "1 switches to the first account");
await p.close();

// last account remembered
p = await popupPage({ last: "abv:ivan@abv.bg" });
check((await p.textContent(".account-head")).includes("ivan@abv.bg"), "popup reopens on the last account");
await p.close();

// 2. reading inside the popup
p = await popupPage();
await p.click(".row >> nth=0");
await p.waitForSelector(".mail-frame");
await p.waitForTimeout(200);
await p.screenshot({ path: out + "/light-reading.png" });
check((await p.textContent(".read-subject")).includes("Среща в събота"), "email opens inside the popup");
check(await p.locator("a.read-subject-link").count() === 1, "subject is a link to the email on abv.bg");
check(await p.locator(".att .att-action").count() >= 1, "attachment rows say what clicking does");
const frameAttr = await p.getAttribute(".mail-frame", "sandbox");
check(frameAttr === "allow-popups allow-popups-to-escape-sandbox", "email shown in a sandboxed frame without scripts");
const srcdoc = await p.getAttribute(".mail-frame", "srcdoc");
check(!/<script|alert\(1\)/.test(srcdoc) && /Content-Security-Policy/.test(srcdoc), "email cleaned, with its own security policy");
check((await p.textContent(".images-bar")).includes("1 remote image"), "remote images hidden until asked");
check(await p.locator(".att").count() === 1, "attachment listed");
check(await p.locator("#reply-web").isVisible(), "reply bar underneath");
let sent = await p.evaluate(() => window.__sent.filter((m) => m.type === "read"));
check(sent.length === 1 && sent[0].markRead === false, "opening does not mark as read unless set");
check((await p.textContent("#r-pos")) === "1 of 3", "position shown");
await p.keyboard.press("j");
await p.waitForTimeout(200);
check((await p.textContent(".read-subject")).includes("Извлечението"), "J opens the next email");
await p.keyboard.press("Shift+I");
await p.waitForTimeout(300);
check((await p.textContent(".read-subject")).includes("Книжен клуб") && (await p.textContent("#toast-text")) === "Marked as read", "mark as read moves on to the next email");
await p.keyboard.press("Escape");
await p.waitForTimeout(100);
check(await p.locator(".row").count() === 2, "back to the list, read email gone");
await p.click("#btn-refresh");
await p.close();

// reply on abv.bg
p = await popupPage();
await p.keyboard.press("j");
await p.keyboard.press("Enter");
await p.waitForSelector("#reply-web");
await p.click("#reply-web");
await p.waitForTimeout(100);
check((await p.evaluate(() => window.__opened)).email === "maria@abv.bg", "reply opens that account on abv.bg");
await p.close();

// first email of an account in its own container: the popup says sign in once
p = await popupPage();
await p.evaluate(() => { window.__signInOnce = true; window.close = () => {}; });
await p.keyboard.press("j");
await p.keyboard.press("Enter");
await p.waitForSelector("#reply-web");
await p.click("#reply-web");
await p.waitForTimeout(200);
check(await p.evaluate(() => document.getElementById("toast-text").textContent === "Sign in to maria@abv.bg once in the new tab. After that its emails open straight away."), "own container, first time: toast says sign in once");
await p.close();

// another ABV profile signed in on abv.bg: the popup says which address to sign in as
p = await popupPage();
await p.evaluate(() => { window.__signInAs = true; window.close = () => { window.__closed = true; }; });
await p.keyboard.press("j");
await p.keyboard.press("Enter");
await p.waitForSelector("#reply-web");
await p.click("#reply-web");
await p.waitForTimeout(200);
{
  const t = await p.evaluate(() => ({ text: document.getElementById("toast-text").textContent, shown: !document.getElementById("toast").hidden, closed: !!window.__closed }));
  check(t.shown && t.text === "Sign in to maria@abv.bg on abv.bg to open this email" && !t.closed, "other profile signed in: toast says which address to sign in as");
  await p.screenshot({ path: out + "/signin-toast.png" });
}
await p.close();

// 3. snooze and undo
p = await popupPage();
await p.hover(".row >> nth=0");
await p.click(".row >> nth=0 >> button[title^=Snooze]");
await p.waitForTimeout(100);
await p.screenshot({ path: out + "/light-snooze-menu.png" });
await p.click(".menu-item >> text=Tomorrow");
await p.waitForTimeout(200);
check(await p.locator(".row").count() === 2 && (await p.textContent("#toast-text")).startsWith("Snoozed until"), "snooze hides the email");
await p.keyboard.press("z");
await p.waitForTimeout(300);
check(await p.locator(".row").count() === 3, "Z undoes the snooze");
await p.keyboard.press("j");
await p.keyboard.press("b");
await p.waitForTimeout(100);
await p.click(".menu-item >> text=Next week");
await p.waitForTimeout(200);
await p.click("#btn-folder");
await p.click(".menu-item >> text=Snoozed");
await p.waitForTimeout(200);
check(await p.locator(".row .snooze-until").count() === 1, "Snoozed list shows when it comes back");
await p.close();

// 4. other folder
p = await popupPage();
await p.click("#btn-folder");
await p.waitForTimeout(100);
await p.screenshot({ path: out + "/light-folder-menu.png" });
await p.click(".menu-item >> text=Бюлетини");
await p.waitForTimeout(200);
check((await p.textContent("#folder-name")) === "Бюлетини" && (await p.textContent(".row")).includes("Хеликон"), "folder switcher shows another folder's new mail");
await p.close();

// 5. compact and dark
p = await popupPage({ options: { density: "compact" } });
await p.screenshot({ path: out + "/light-compact.png" });
check(await p.evaluate(() => document.body.classList.contains("compact")), "compact view");
await p.close();
p = await popupPage({ dark: true });
await p.screenshot({ path: out + "/dark-list.png" });
const bg = await p.evaluate(() => getComputedStyle(document.querySelector(".row")).backgroundColor);
check(bg === "rgb(35, 35, 38)", "dark mode follows the system");
await p.click("#btn-account");
await p.waitForTimeout(100);
await p.screenshot({ path: out + "/dark-account-menu.png" });
await p.keyboard.press("Escape");
await p.click(".row >> nth=0");
await p.waitForSelector(".mail-frame");
await p.waitForTimeout(200);
await p.screenshot({ path: out + "/dark-reading.png" });
await p.keyboard.press("Escape");
await p.keyboard.press("?");
await p.screenshot({ path: out + "/dark-help.png" });
await p.close();
p = await popupPage({ dark: true, options: { density: "compact", popupView: "all" } });
await p.screenshot({ path: out + "/dark-compact-all.png" });
check(await p.locator(".account-head").count() === 2, "option: open on all accounts");
await p.fill("#search", "слайдове").catch(async () => { await p.keyboard.press("/"); await p.fill("#search", "слайдове"); });
await p.waitForTimeout(100);
check(await p.locator(".row").count() === 1, "search filters to 1");
await p.close();

// account colour from the account's menu
p = await popupPage();
await p.click(".account-head button[title='More for this account']");
await p.click(".menu-item >> text=Purple");
await p.waitForTimeout(150);
const col = await p.evaluate(() => getComputedStyle(document.querySelector("#btn-account .avatar-img")).backgroundColor);
check(col === "rgb(138, 75, 214)", "account colour can be changed");
await p.close();

p = await popupPage({ query: "?view=sidebar" }, { width: 330, height: 700 });
await p.screenshot({ path: out + "/sidebar.png" });
await p.close();

// account switcher on the account bar and folding a mailbox in All accounts (same as Mail Checker)
for (const dark of [false, true]) {
  let sp = await popupPage({ dark });
  const name = dark ? "dark" : "light";
  const title = sp.locator(".account-head .account-title");
  const sw = sp.locator(".account-head .acct-switch");
  check((await title.getAttribute("aria-haspopup")) === null && (await title.getAttribute("title")) === "Open maria@abv.bg on abv.bg" && await title.locator("i").count() === 0, "address on the account bar is a plain open link (" + name + ")");
  check(await sw.count() === 1 && (await sw.getAttribute("aria-haspopup")) === "menu" && (await sw.getAttribute("aria-label")) === "Switch account" && await sw.locator(".i-select").count() === 1, "the up-down switch icon is its own button after the address (" + name + ")");
  const swb = await sw.boundingBox(); const tb0 = await title.boundingBox();
  check(swb.width >= 24 && swb.height >= 24 && swb.x >= tb0.x + tb0.width, "switch button is at least 24px and sits after the address (" + name + ")");
  await title.hover();
  check(await sp.evaluate(() => { const n = document.querySelector(".account-head .account-name"); return getComputedStyle(n).textDecorationLine.includes("underline") && getComputedStyle(n.parentElement).cursor === "pointer"; }), "hovering the address underlines it with a pointer (" + name + ")");
  if (!dark) await sp.screenshot({ path: out + "/name-hover-light.png", clip: { x: 0, y: 40, width: 720, height: 90 } });
  await sp.evaluate(() => { window.__opened = null; window.__openCount = 0; });
  await title.click();
  await sp.waitForTimeout(200);
  check(await sp.evaluate(() => window.__openCount === 1 && window.__opened && window.__opened.email === "maria@abv.bg") && await sp.isHidden("#acct-menu"), "clicking the address opens that mailbox on abv.bg and no menu (" + name + ")");
  await sp.evaluate(() => { window.__openCount = 0; });
  await sw.click();
  await sp.waitForTimeout(300);
  check(await sp.isVisible("#acct-menu") && await sp.locator("#acct-menu .am-current").count() === 0 && await sp.locator("#acct-menu .am-item", { hasText: "@abv.bg" }).count() === 2 && await sp.evaluate(() => window.__openCount === 0), "clicking the switch icon opens the account list and no tab (" + name + ")");
  const mb = await sp.locator("#acct-menu").boundingBox();
  const tb = await sw.boundingBox();
  check(Math.abs(mb.x - tb.x) < 2 && mb.y >= tb.y + tb.height, "the list opens right under the switch icon (" + name + ")");
  await sp.screenshot({ path: out + "/switcher-dropdown-" + name + ".png" });
  if (!dark) {
    await sp.keyboard.press("Escape");
    await sp.waitForTimeout(100);
    check(await sp.isHidden("#acct-menu") && await sp.evaluate(() => document.activeElement.classList.contains("acct-switch")), "Esc closes it and focus goes back to the switch icon");
    await sw.focus();
    await sp.keyboard.press(" ");
    await sp.waitForTimeout(200);
    check(await sp.isVisible("#acct-menu"), "Space on the focused switch icon opens the list");
    await sp.keyboard.press("ArrowDown");
    await sp.keyboard.press("Enter");
    await sp.waitForTimeout(300);
    const nowName = await sp.textContent(".account-name");
    check(await sp.isHidden("#acct-menu") && await sp.locator(".account-head").count() === 1 && nowName === "ivan@abv.bg", "Enter on an account switches to that mailbox");
    const la = await sp.evaluate(() => browser.storage.local.get("lastAccount"));
    check(la.lastAccount === "abv:ivan@abv.bg", "account picked from the bar is remembered");
    check(await sp.locator(".account-head .fold").count() === 0, "no fold arrow in one-mailbox view");
    await sp.locator(".account-head .acct-switch").click();
    await sp.waitForTimeout(200);
    await sp.locator(".am-item", { hasText: "All accounts" }).click();
    await sp.waitForTimeout(300);
    await sp.evaluate(() => { window.__opened = null; window.__openCount = 0; });
    await sp.locator(".account-head .account-title >> nth=1").click();
    await sp.waitForTimeout(200);
    check(await sp.evaluate(() => window.__openCount === 1 && window.__opened.email === "ivan@abv.bg") && await sp.isHidden("#acct-menu") && await sp.locator(".account.folded").count() === 0, "All accounts: clicking an address opens that mailbox, no menu, no fold");
    check(await sp.locator(".account-head .fold .i-chevron").count() === 2 && await sp.locator(".account-head .fold .i-select").count() === 0, "every bar in All accounts has the single fold arrow");
    const before = await sp.locator(".row").count();
    await sp.locator(".account-head .fold >> nth=0").click();
    await sp.waitForTimeout(300);
    check(await sp.locator(".account.folded").count() === 1 && await sp.locator(".row").count() === before - 3, "folding hides that mailbox's emails");
    check((await sp.getAttribute(".account-head .fold >> nth=0", "title")) === "Show emails", "fold arrow says Show emails when folded");
    await sp.keyboard.press("g");
    await sp.waitForTimeout(300);
    check(await sp.locator(".account.folded").count() === 1, "a new check does not unfold it");
    await sp.mouse.move(360, 520);
    await sp.waitForTimeout(200);
    await sp.screenshot({ path: out + "/switcher-all-folded-light.png" });
    const kept = await sp.evaluate(() => browser.storage.local.get(["foldedAccounts", "lastAccount"]));
    await sp.close();
    sp = await popupPage({ init: `browser.storage.local.set(${JSON.stringify(kept)})` });
    check(await sp.locator(".account.folded").count() === 1 && await sp.locator(".account-head").count() === 2, "folded mailbox and All accounts stay after reopening the popup");
    await sp.locator(".account-head .fold >> nth=0").click();
    await sp.waitForTimeout(300);
    check(await sp.locator(".account.folded").count() === 0 && await sp.locator(".row").count() === before, "unfolding shows the emails again");
    await sp.keyboard.press("1");
    await sp.waitForTimeout(200);
    check((await sp.textContent(".account-name")) === "maria@abv.bg", "key 1 still switches accounts");
    await sp.click("#btn-account");
    await sp.waitForTimeout(200);
    check(await sp.isVisible("#acct-menu .am-current"), "round picture still opens the full account menu");
  }
  await sp.close();
}
{
  const one = `(() => { const o = window.__sendMessageOverride; window.__sendMessageOverride = async (m) => {
    const r = await o(m); if ((m.type === "getState" || m.type === "check") && r && r.accounts) r.accounts = r.accounts.slice(0, 1); return r; }; })();`;
  const sp = await popupPage({ init: one });
  check(await sp.locator(".account-head .i-select").count() === 0 && await sp.locator(".account-head .fold").count() === 0, "with one ABV account: no switch icon, no fold arrow");
  await sp.click(".account-head .account-title");
  await sp.waitForTimeout(200);
  check(await sp.isHidden("#acct-menu") && await sp.evaluate(() => window.__openCount === 1), "with one ABV account clicking the address opens the mailbox, no menu");
  await sp.close();
}

const OVERRIDE = () => { const o = window.__sendMessageOverride; window.__sendMessageOverride = async (m) => {
  if (m.type === "abvList") return ["maria@abv.bg", "ivan@abv.bg"]; return o(m); }; };
const COLOR = "#c4407a";
const COLOR_EMAIL = "ivan@abv.bg";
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

// subject link opens that email in ABV's webmail
{
  const sp = await popupPage();
  await sp.click(".row >> nth=0");
  await sp.waitForSelector("a.read-subject-link");
  await sp.click("a.read-subject-link");
  await sp.waitForTimeout(150);
  const o = await sp.evaluate(() => window.__opened);
  check(o && o.email === "maria@abv.bg" && o.target && o.target.mid === "501" && o.target.fid === "10" && !o.background, "clicking the subject opens that email on abv.bg");
  await sp.close();
}

// no access to all of abv.bg (old installs): one Allow bar in the popup
{
  const ap = await browser.newPage({ viewport: { width: 720, height: 560 } });
  await ap.addInitScript({ path: "mock-browser.js" });
  await ap.addInitScript({ path: "fake-bg.js" });
  await ap.addInitScript(`window.__granted = false;`);
  await ap.goto("file://" + process.cwd() + "/../src/popup.html");
  await ap.waitForTimeout(500);
  check(await ap.isVisible("#access-note") && /Allow ABV Checker to see abv\.bg tabs/.test(await ap.locator("#access-note").textContent()), "no abv.bg access: popup shows one Allow bar");
  await ap.screenshot({ path: out + "/popup-access.png" });
  /* a click on an email asks for access first; refused: opens as usual */
  await ap.evaluate(() => { window.__denyAccess = true; window.__opened = null; });
  await ap.click(".row >> nth=0");
  await ap.waitForSelector("a.read-subject-link");
  await ap.click("a.read-subject-link");
  await ap.waitForTimeout(200);
  let st = await ap.evaluate(async () => ({ o: window.__opened, after: (await browser.storage.session.get("abvOpenAfterAccess")).abvOpenAfterAccess }));
  check(st.o && st.o.target.mid === "501" && !st.after, "access refused: the email opens as usual");
  /* given: the background opens it (kept for 2 minutes), the popup sends nothing twice */
  await ap.evaluate(() => { window.__denyAccess = false; window.__opened = null; window.__granted = false; ui.access = false; });
  await ap.click("a.read-subject-link");
  await ap.waitForTimeout(200);
  st = await ap.evaluate(async () => ({ o: window.__opened, after: (await browser.storage.session.get("abvOpenAfterAccess")).abvOpenAfterAccess }));
  check(!st.o && st.after && st.after.target.mid === "501" && st.after.email === "maria@abv.bg" && st.after.until - Date.now() <= 120000, "access given: the open is kept for the background, not sent twice");
  await ap.reload();
  await ap.waitForTimeout(500);
  await ap.click("#access-allow");
  await ap.waitForTimeout(150);
  check(await ap.isHidden("#access-note"), "after Allow: bar gone");
  await ap.close();
}

// ABV gave a count but no readable list: say so, with Open mailbox
{
  const lp = await popupPage({ listProblem: true, last: "abv:maria@abv.bg" });
  await lp.waitForSelector(".list-problem");
  check(/not the emails in a form/.test(await lp.locator(".list-problem").textContent()), "list problem: plain sentence shown instead of an empty list");
  await lp.click(".list-problem button:has-text('Open mailbox')");
  check(await lp.evaluate(() => window.__opened && window.__opened.email === "maria@abv.bg"), "list problem: Open mailbox opens that account");
  check(await lp.locator(".list-problem").evaluate((n) => !/more on abv/.test(n.parentElement.textContent)), "no bare 'N more on abv.bg' instead");
  await lp.screenshot({ path: out + "/light-list-problem.png" });
  await lp.close();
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
check(await op.locator("main p.help, main span.help").evaluateAll((ns) => ns.every((n) => n.textContent.trim().split(/\s+/).length <= 12)), "help lines are 12 words or fewer");
check(await op.locator(".lbl > span:first-child, .lbl > b").evaluateAll((ns) => ns.every((n) => n.textContent.trim().split(/\s+/).length <= 6)), "labels are short");
check(await op.locator("#abv-list .acct-row").count() >= 1 && await op.locator("#abv-list .acct-row .dot").count() >= 1, "accounts listed with colour dot");
check(await op.isVisible("#btn-add-account") && await op.isHidden("#add-panel"), "one Add account button, form hidden");
check(/No email content/.test(await op.locator("#diag-row").textContent()), "diagnostic row says it holds no email content");
await op.click("#diag-copy");
await op.waitForTimeout(200);
check(await op.isVisible("#diag-text") && /Structure only/.test(await op.inputValue("#diag-text")), "diagnostic info shown so you can see what is copied");
check(await op.evaluate(() => window.__sent.some((m) => m.type === "abvDiagnose")), "diagnostic asks the background");
{
  const box = op.locator("input.mailhost").first();
  await box.fill("nm81");
  await op.waitForTimeout(800);
  check(await op.evaluate(() => window.__sent.some((m) => m.type === "abvSetMailHost" && m.host === "nm81")) && /Saved/.test(await op.locator(".mailhost-saved").first().textContent()),
    "mail server saved while typing, with a Saved note");
}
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

// ABV's homepage (structure from a real screenshot, markup made up): НАПРЕД
{
  const fs = await import("node:fs");
  const SRC = fs.readFileSync("../src/login-prefill.js", "utf8");
  /* a dead proxy, so Chromium's own early connections never leave the machine */
  const homeCtx = await browser.newContext({ proxy: { server: "http://127.0.0.1:9" } });
  const home = async (button, opts = {}) => {
    const hp = await homeCtx.newPage();
    const errs = [];
    hp.on("pageerror", (e) => errs.push(e.message));
    await hp.route(/^https:\/\/(home|id)\.abv\.bg\//, (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: opts.form ?
      `<!doctype html><meta charset="utf-8"><form onsubmit="return false"><input id="username"><input id="password" type="password"><button>Вход</button></form>` :
      `<!doctype html><meta charset="utf-8"><div class="welcome"><h2>Добре дошли, Тест!</h2><div>${opts.shown || "me@abv.bg"}</div>
       <p>Имате 34 непрочетени писма</p>${button}<a href="#other">Влез с друг профил</a></div>` }));
    await hp.addInitScript(`window.__msgs = []; window.browser = { runtime: { sendMessage: async (m) => { window.__msgs.push(m);
      return m.type === "abvHomePending" ? ${opts.pending === false ? "null" : opts.container ? '{ email: "me@abv.bg", container: true }' : '{ email: "me@abv.bg" }'} : ${JSON.stringify(opts.reply || true)}; } },
      storage: { local: { get: async () => ({}), remove: async () => {} } } };`);
    await hp.goto(opts.url || "https://home.abv.bg/");
    await hp.evaluate(() => { window.__clicks = 0; document.addEventListener("click", (e) => { if (/напред/i.test(e.target.textContent || e.target.value || "")) window.__clicks++; }, true); });
    await hp.addScriptTag({ content: SRC });
    await hp.waitForTimeout(opts.wait || 500);
    const out = await hp.evaluate(() => ({ clicks: window.__clicks, msgs: window.__msgs, bar: (document.getElementById("abv-checker-bar") || {}).textContent || "" }));
    out.errs = errs;
    if (opts.shot) await hp.screenshot({ path: out + "/" + opts.shot });
    await hp.close();
    return out;
  };
  let h = await home(`<button type="button">НАПРЕД</button>`);
  check(h.clicks === 1 && h.msgs.some((m) => m.type === "abvHomeReport" && m.buttonFound && m.clicked) && !h.bar && !h.errs.length, "homepage <button>НАПРЕД</button>: pressed once");
  h = await home(`<form onsubmit="return false"><input type="submit" value="Напред"></form>`);
  check(h.clicks === 1 && !h.bar, "homepage <input type=submit value=Напред>: pressed once");
  h = await home(`<button type="button">НАПРЕД</button>`, { pending: false });
  check(h.clicks === 0 && !h.bar && !h.msgs.some((m) => m.type === "abvHomeReport"), "homepage not opened by the add-on: nothing pressed, nothing shown");
  h = await home(`<button type="button">НАПРЕД</button>`, { shown: "other@abv.bg" });
  check(h.clicks === 0 && /another profile/.test(h.bar) && /Влез с друг профил/.test(h.bar) && h.msgs.some((m) => m.wrongProfile), "another profile shown: nothing pressed, says so");
  h = await home(`<button type="button">НАПРЕД</button>`, { shown: "other@abv.bg", reply: { ok: true, signingOut: true } });
  check(h.clicks === 0 && /Signing it out so you can sign in as me@abv\.bg/.test(h.bar), "another profile shown, add-on signs it out: the bar says so");
  h = await home("", { url: "https://id.abv.bg/login", form: true });
  check(/sign in as me@abv\.bg here and your email opens/.test(h.bar) && !h.errs.length, "ABV's sign-in page (id.abv.bg) in a tab opened for an email: says which address to sign in as");
  h = await home("", { form: true });
  check(/sign in as me@abv\.bg/.test(h.bar) && h.clicks === 0, "home.abv.bg sign-in form: says which address, presses nothing");
  h = await home("", { form: true, container: true });
  check(/keeps me@abv\.bg signed in apart from your other ABV profiles\. Sign in here once\. After that its emails open straight away\./.test(h.bar), "own container, first sign-in: the bar says it is needed once only");
  h = await home("", { url: "https://id.abv.bg/login", form: true, pending: false });
  check(!h.bar, "sign-in page not opened by the add-on: no bar");
  h = await home(`<div class="x"><span>Напред</span></div>`);
  check(h.clicks === 1 && !h.bar, "homepage <div><span>Напред</span></div>: the span is pressed once");
  h = await home(`<button type="button"><img alt="НАПРЕД"></button>`, { wait: 3600 });
  check(h.clicks === 0 && /press НАПРЕД and your email will open/.test(h.bar) && h.msgs.some((m) => m.type === "abvHomeReport" && !m.buttonFound), "button not found in 3 s: one small bar asks you to press it");
  h = await home(`<button type="button" style="display:none">НАПРЕД</button>`, { wait: 3600 });
  check(h.clicks === 0, "hidden button never pressed");
  await homeCtx.close();
}
// Unsubscribe in an opened email
for (const dark of [false, true]) {
  const up = await popupPage({ dark });
  check(await up.locator("#pane-list .unsub-link").count() === 0, "ABV list offers no Unsubscribe: ABV does not say");
  await up.locator(".row", { hasText: "Извлечението" }).click({ position: { x: 120, y: 40 } });
  await up.waitForSelector(".read-from .unsub-link");
  await up.waitForTimeout(300);
  await up.screenshot({ path: out + "/unsub-" + (dark ? "dark" : "light") + ".png" });
  check(await isBlueLink(up.locator(".unsub-link")) && await contrastOf(up.locator(".unsub-link")) >= 4.5, "Unsubscribe is a readable blue link (" + (dark ? "dark" : "light") + ")");
  await up.focus(".read-from .unsub-link");
  await up.keyboard.press("Enter");
  await up.waitForTimeout(200);
  const m = await up.evaluate(() => window.__sent.filter((x) => x.type === "unsubscribe"));
  check(m.length === 1 && m[0].url === "https://bank.example/leave?c=1" && (await up.textContent("#toast-text")) === "Opened the sender's page in a new tab. Finish there.", "opened email: Unsubscribe opens the sender's page and says to finish there");
  await up.dblclick(".read-from .unsub-link");
  check(await up.evaluate(() => String(getSelection())) === "", "a double press highlights no text");
  check(await up.evaluate(() => getComputedStyle(document.querySelector(".read-addr")).userSelect) !== "none", "sender address stays selectable");
  await up.keyboard.press("k");
  await up.waitForSelector(".read-subject:has-text('Среща')");
  await up.waitForSelector("iframe.mail-frame");
  check(await up.locator(".unsub-link").count() === 0, "no link in an email without one");
  await up.close();
}
// "Show more" at the end of a mailbox
{
  const q = await popupPage({ init: "window.__moreInit = true;" });
  const row = q.locator(".more-row");
  check((await row.textContent()) === "Show more (2)", "end of the list reads Show more (2)");
  await q.evaluate(() => { window.__moreFails = true; });
  await row.click();
  await q.waitForTimeout(150);
  check((await q.textContent(".more-failed .error")) === "Could not reach ABV." && (await row.textContent()) === "Try again" && await q.locator(".row").count() === 3, "failure says so and keeps the list");
  await q.evaluate(() => { window.__moreFails = false; });
  await row.focus();
  await q.keyboard.press("Enter");
  await q.waitForTimeout(150);
  check(await q.isVisible("#pane-list") && await q.locator(".row").count() === 5 && await row.count() === 0, "Enter on the row adds the next emails");
  check((await q.textContent(".link-row")) === "1 more on abv.bg", "the one in another folder still opens abv.bg");
  // a folder on screen refills when its emails leave it
  await q.evaluate(() => { const real = window.__sendMessageOverride; window.__folderAsks = []; window.__sendMessageOverride = async (m) => { const r = await real(m); if (m.type === "folder") { window.__folderAsks.push(m); Object.assign(r.account, { unread: 9, left: 8, more: true }); } return r; }; });
  await q.evaluate(() => switchView("abv:maria@abv.bg", "30"));
  await q.waitForTimeout(150);
  check((await row.textContent()) === "Show more (8)", "folder view offers more");
  await row.click();
  await q.waitForTimeout(150);
  await q.hover(".row");
  await q.locator(".row .quick button >> nth=0").click();
  await q.waitForTimeout(1000);
  check(await q.evaluate(() => window.__folderAsks.map((m) => m.want || 0).join()) === "0,26,26" && await q.locator(".row").count() === 1, "folder view: longer list asked for, refilled after an email is read");
  await q.close();
}
// an email opened in another folder is read, so it leaves that folder's list
for (const early of [false, true]) {
  const q = await popupPage();
  await q.evaluate((slow) => { const real = window.__sendMessageOverride; window.__sendMessageOverride = async (m) => {
    if (m.type !== "read") return real(m);
    if (slow) await new Promise((r) => setTimeout(r, 300));
    return { ok: true, markedRead: true, message: { id: m.id, subject: "Нови книги", from: "Хеликон", html: "<p>x</p>", text: "", attachments: [] } };
  }; }, early);
  await q.evaluate(() => switchView("abv:maria@abv.bg", "30"));
  await q.waitForSelector('.row[data-key="abv:30:701"]');
  await q.click(".row");
  if (!early) await q.waitForSelector(".mail-frame");
  await q.click("#r-back");
  await q.waitForTimeout(early ? 500 : 150);
  check(await q.isVisible("#pane-list") && await q.locator(".row").count() === 0, "email opened in another folder leaves its list" + (early ? ", also when closed before it loaded" : ""));
  await q.close();
}
await browser.close();
let fail = 0;
for (const [okk, n] of results) { if (!okk) fail++; console.log((okk ? "PASS " : "FAIL ") + n); }
console.log(`${results.length - fail} passed, ${fail} failed`);
console.log("real network requests attempted:", external.length ? [...new Set(external)] : "none");
process.exit(fail ? 1 : 0);
