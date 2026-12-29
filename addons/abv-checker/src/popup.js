"use strict";
/* global MC, Sanitize */
/* ABV Checker popup, laid out like Checker Plus for Gmail: an app bar with
   the account picture, one bar per account, one card per email, and reading
   inside the popup.

   Mail text is only ever put on this page with textContent. Email bodies are
   cleaned by Sanitize and shown in a sandboxed frame (no scripts, no
   same-origin access, its own strict security policy). */

const $ = (id) => document.getElementById(id);
const isSidebar = new URLSearchParams(location.search).get("view") === "sidebar";

const ui = {
  state: null,
  opts: MC.DEFAULT_OPTIONS,
  view: { accountId: "", fid: "" },   /* accountId "" = all accounts, "snoozed" = Snoozed list; fid "" = Inbox */
  folderData: null,      /* account copy holding the emails of another folder */
  folderWant: 0,         /* how many emails to list for that folder; 0 = the usual number */
  folderSeq: 0,          /* counts folder loads, so a late answer is dropped */
  more: new Map(),       /* "Show more" rows: account + folder -> "loading" or an error text */
  snoozed: [],
  query: "",
  selected: "",          /* row key with keyboard focus */
  open: null,            /* { accId, key, m } */
  detail: null,          /* the open email as ABV sent it, cleaned */
  readRows: [],          /* the list as it was when reading started, for Newer / Older */
  loadImages: false,
  mode: "list",          /* list | read */
  undo: null,
  folded: new Set(),     /* account ids whose mail is hidden in All accounts (storage.local foldedAccounts) */
  acctAnchor: null       /* account bar button the account menu was opened from, if any */
};

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined && text !== null) e.textContent = text;
  return e;
}

function iconButton(icon, label, onClick, cls) {
  const b = el("button", "icon" + (cls ? " " + cls : ""));
  b.type = "button";
  b.title = label;
  b.setAttribute("aria-label", label);
  b.append(el("i", "i-" + icon));
  b.addEventListener("click", (ev) => { ev.stopPropagation(); onClick(ev); });
  return b;
}

function send(msg) {
  return browser.runtime.sendMessage(msg);
}

let toastTimer = 0;
function toast(text, isError, undo) {
  const t = $("toast");
  $("toast-text").textContent = text;
  t.className = "toast" + (isError ? " error" : "");
  ui.undo = undo || null;
  $("toast-undo").hidden = !undo;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; ui.undo = null; }, isError ? 5000 : undo ? 6000 : 2200);
}

/* Opens the account's ABV mailbox, signed in (see background.js). With an
   email m, ABV's webmail opens on that email. */
function openAccount(acc, background, m) {
  const target = m ? { fid: m.fid || (acc && acc.inboxFid) || "", mid: m.id } : (acc && ui.view && ui.view.fid ? { fid: ui.view.fid } : null);
  const msg = { type: "openAccount", email: acc ? acc.email : "", background: !!background, target };
  const done = () => { if (!isSidebar && !background) window.close(); };
  if (ui.access === false && browser.permissions && browser.permissions.request) {
    /* No access to all of abv.bg: ask Firefox now, inside this click. The
       open is kept for 2 minutes; once access is given the background opens
       it (Firefox may close this popup while it asks). Refused: open as
       usual, through ABV's homepage. */
    browser.storage.session.set({ abvOpenAfterAccess: { email: msg.email, background: msg.background, target, until: Date.now() + 2 * 60 * 1000 } });
    return browser.permissions.request({ origins: ABV_ORIGINS }).catch(() => false).then(async (granted) => {
      ui.access = !!granted;
      refreshAccess();
      if (!granted) {
        await browser.storage.session.remove("abvOpenAfterAccess").catch(() => {});
        await send(msg).catch(() => null);
      }
      done();
    });
  }
  return send(msg).catch(() => null).then((res) => {
    /* Another ABV profile was signed in on abv.bg: say so (the tab that
       opened asks for this account's sign-in). */
    const first = res && typeof res.signInOnce === "string" && res.signInOnce;
    if (first || (res && typeof res.signIn === "string" && res.signIn)) {
      toast(first ? "Sign in to " + first + " once in the new tab. After that its emails open straight away."
        : "Sign in to " + res.signIn + " on abv.bg to open this email");
      setTimeout(done, 1800);
      return;
    }
    done();
  });
}

/* The subject in the reading view: a real link to the email in ABV's
   webmail. Click, Enter or Space opens it; Ctrl, Cmd, Shift or middle click
   opens it in a background tab. */
function subjectLink(acc, m, text) {
  const a = el("a", "read-subject-link");
  a.href = "#";
  a.title = "Open on abv.bg";
  a.append(el("span", "read-subject-text", text), el("i", "i-open"));
  const go = (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    openAccount(acc, ev.button === 1 || ev.ctrlKey || ev.metaKey || ev.shiftKey, m);
  };
  a.addEventListener("click", go);
  a.addEventListener("auxclick", (ev) => { if (ev.button === 1) go(ev); });
  a.addEventListener("keydown", (ev) => { if (ev.key === " ") go(ev); });
  return a;
}

function openSettings() {
  browser.runtime.openOptionsPage();
  if (!isSidebar) window.close();
}

/* ---------- look ---------- */

const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");

function isDark() {
  return ui.opts.theme === "dark" || (ui.opts.theme === "system" && darkQuery.matches);
}

function applyLook() {
  document.documentElement.dataset.theme = ui.opts.theme;
  const sw = $("btn-theme");
  sw.setAttribute("aria-checked", String(isDark()));
  document.body.classList.toggle("sidebar", isSidebar);
  document.body.classList.toggle("compact", ui.opts.density === "compact");
}

function allAccounts() {
  return (ui.state && Array.isArray(ui.state.accounts)) ? ui.state.accounts : [];
}

function accById(id) {
  return allAccounts().find((a) => a.id === id) || null;
}

function colorOf(acc) {
  const i = allAccounts().findIndex((a) => a.id === acc.id);
  return MC.accountColor(ui.opts, acc.email, i < 0 ? 0 : i);
}

function listed(acc) {
  return !acc.error && !!(acc.can && acc.can.list);
}

/* ---------- what the list shows ---------- */

function shownAccounts() {
  if (ui.view.accountId === "snoozed") return [];
  if (!ui.view.accountId) return allAccounts();
  const acc = accById(ui.view.accountId);
  if (!acc) return [];
  return [ui.view.fid && ui.folderData && ui.folderData.id === acc.id ? Object.assign({}, acc, ui.folderData) : acc];
}

function matches(m) {
  if (!ui.query) return true;
  const q = ui.query.toLowerCase();
  return [m.from, m.fromEmail, m.subject, m.snippet].some((s) => typeof s === "string" && s.toLowerCase().includes(q));
}

/* In All accounts a mailbox can be folded down to its bar, like a mailbox section in Apple Mail.
   A search shows matches in folded mailboxes too, so nothing is hidden from it. */
function isFolded(acc) {
  return !ui.view.accountId && !ui.query && ui.folded.has(acc.id);
}

function toggleFold(acc) {
  if (ui.folded.has(acc.id)) ui.folded.delete(acc.id); else ui.folded.add(acc.id);
  browser.storage.local.set({ foldedAccounts: [...ui.folded] }).catch(() => {});
  if (!visibleRows().some((r) => r.m.key === ui.selected)) ui.selected = "";
  renderList();
  const btn = document.querySelector(`.account[data-acc="${CSS.escape(acc.id)}"] .fold`);
  if (btn) btn.focus();
}

/* Flat list of the rows on screen, in order, for keyboard moves. */
function visibleRows() {
  const out = [];
  if (ui.view.accountId === "snoozed") {
    for (const s of ui.snoozed) {
      const acc = accById(s.accountId);
      if (acc && matches(s)) out.push({ acc, m: snoozedMsg(s) });
    }
    return out;
  }
  for (const acc of shownAccounts()) {
    if (!listed(acc) || isFolded(acc)) continue;
    for (const m of acc.messages || []) if (matches(m)) out.push({ acc, m });
  }
  return out;
}

function snoozedMsg(s) {
  return {
    id: s.id, key: "s:" + s.accountId + "|" + s.id, fid: s.fid || "", from: s.from || "Snoozed email", fromEmail: "",
    subject: s.subject || "(details come back with the email)", snippet: s.snippet || "", time: s.time || 0, snoozeUntil: s.until
  };
}

function findRow(key) {
  return visibleRows().find((r) => r.m.key === key) || null;
}

function senderName(m) {
  return ui.opts.senderFirstName ? MC.firstName(m.from) : m.from;
}

/* ---------- pictures ---------- */

function avatar(name, color) {
  const a = el("span", "avatar-img", MC.initial(name));
  a.setAttribute("aria-hidden", "true");
  a.style.background = color;
  return a;
}

function accountAvatar(acc) {
  return avatar(acc.email, colorOf(acc));
}

function iconAvatar(icon, cls) {
  const a = el("span", "avatar-img" + (cls ? " " + cls : ""));
  a.setAttribute("aria-hidden", "true");
  a.append(el("i", "i-" + icon));
  return a;
}

/* ---------- app bar ---------- */

function currentViewAccount() {
  const id = ui.view.accountId;
  return id && id !== "snoozed" ? accById(id) : null;
}

function folderTitle(acc, fid) {
  if (!fid) return "Inbox";
  const f = ((acc && acc.folders) || []).find((x) => x.id === fid);
  return f ? f.name : "Folder";
}

function renderTopbar() {
  const accs = allAccounts();
  const v = ui.view;
  const acc = currentViewAccount();
  $("folder-name").textContent = v.accountId === "snoozed" ? "Snoozed" : acc ? folderTitle(acc, v.fid) : accs.length > 1 ? "All inboxes" : "Inbox";
  const me = $("btn-account");
  me.replaceChildren(acc ? accountAvatar(acc) : iconAvatar("accounts", "all"));
  me.title = (acc ? acc.email : v.accountId === "snoozed" ? "Snoozed" : "All accounts") + " · switch account";
  me.setAttribute("aria-label", "Account: " + (acc ? acc.email : "all accounts") + ". Switch account");
  const total = accs.reduce((a, x) => a + (x.error ? 0 : x.unread || 0), 0);
  document.title = total ? `ABV (${total})` : "ABV";
}

/* Google-style account switcher under the round picture. With an anchor (the "address (count)"
   button on an account bar) the same list opens under that button, without the big current card. */
function openAccountMenu(anchor) {
  const menu = $("acct-menu");
  if (!menu.hidden) {
    const same = (ui.acctAnchor || null) === (anchor || null);
    closeAccountMenu();
    if (same) return;
  }
  hideMenu();
  menu.replaceChildren();
  ui.acctAnchor = anchor || null;
  menu.classList.toggle("anchored", !!anchor);
  menu.style.left = menu.style.top = menu.style.right = "";
  const acc = currentViewAccount();
  const accs = allAccounts();
  const total = accs.reduce((a, x) => a + (x.error ? 0 : x.unread || 0), 0);

  const cur = el("div", "am-current");
  if (acc) {
    cur.append(accountAvatar(acc), el("div", "am-email", acc.email),
      el("div", "am-sub", acc.error ? acc.error : `${acc.unread || 0} unread · ABV.bg`));
    const open = el("button", "am-open", "Open on abv.bg");
    open.type = "button";
    open.addEventListener("click", () => openAccount(acc));
    cur.append(open);
  } else {
    cur.append(iconAvatar("accounts", "all"), el("div", "am-email", ui.view.accountId === "snoozed" ? "Snoozed" : "All accounts"),
      el("div", "am-sub", `${total} unread in ${accs.length} account${accs.length === 1 ? "" : "s"}`));
  }
  if (!anchor) menu.append(cur);

  const list = el("div", "am-list");
  const item = (pic, name, kind, count, current, run, cls) => {
    const b = el("button", "am-item" + (current ? " current" : "") + (cls ? " " + cls : ""));
    b.type = "button";
    b.setAttribute("role", "menuitem");
    const text = el("span", "am-text");
    text.append(el("div", "am-name", name));
    if (kind) text.append(el("div", "am-kind", kind));
    b.append(pic, text);
    if (count !== "") b.append(el("span", "am-count", count));
    b.addEventListener("click", () => { closeAccountMenu(); run(); });
    list.append(b);
    return b;
  };
  accs.forEach((a, i) => {
    item(accountAvatar(a), a.email, a.error ? "Needs attention" : "ABV.bg" + (i < 9 ? ` · ${i + 1}` : ""),
      a.error ? "!" : String(a.unread || 0), acc && acc.id === a.id, () => switchView(a.id, ""));
  });
  if (accs.length) list.append(el("div", "am-sep"));
  if (accs.length > 1) {
    item(iconAvatar("accounts", "all"), "All accounts", "Every inbox in one list · 0", String(total), !ui.view.accountId, () => switchView("", ""));
  }
  item(iconAvatar("snooze"), "Snoozed", "", String(ui.snoozed.length), ui.view.accountId === "snoozed", () => switchView("snoozed", ""), "icon-item");
  list.append(el("div", "am-sep"));
  item(iconAvatar("plus"), "Add another ABV account", "", "", false, openSettings, "icon-item");
  item(iconAvatar("gear"), "Manage accounts in Settings", "", "", false, openSettings, "icon-item");
  menu.append(list);
  menu.hidden = false;
  if (anchor) {
    const r = anchor.getBoundingClientRect();
    const w = menu.offsetWidth;
    const h = menu.offsetHeight;
    menu.style.right = "auto";
    menu.style.left = Math.max(6, Math.min(window.innerWidth - w - 6, r.left)) + "px";
    menu.style.top = (r.bottom + 4 + h > window.innerHeight - 6 ? Math.max(6, r.top - h - 4) : r.bottom + 4) + "px";
    anchor.setAttribute("aria-expanded", "true");
  } else $("btn-account").setAttribute("aria-expanded", "true");
  const first = menu.querySelector(".am-item.current") || menu.querySelector("button");
  if (first) first.focus();
}

function closeAccountMenu() {
  $("acct-menu").hidden = true;
  $("btn-account").setAttribute("aria-expanded", "false");
  if (ui.acctAnchor) ui.acctAnchor.setAttribute("aria-expanded", "false");
}

/* Where focus goes back to when the account menu closes with Escape. */
function accountMenuOpener() {
  return ui.acctAnchor && ui.acctAnchor.isConnected ? ui.acctAnchor : $("btn-account");
}

/* Folder switcher under the title: the Inbox, every other folder with unread mail, and Snoozed. */
function folderMenuItems() {
  const acc = currentViewAccount();
  const items = [];
  if (acc && listed(acc)) {
    items.push({ head: "Show unread in" });
    items.push({ label: "Inbox", hint: String(((acc.folders || []).find((f) => f.role === "inbox") || {}).unread || 0), checked: !ui.view.fid, run: () => switchView(acc.id, "") });
    for (const f of acc.folders || []) {
      if (f.role === "inbox" || !f.id) continue;
      items.push({ label: f.name, hint: String(f.unread), checked: ui.view.fid === f.id, run: () => switchView(acc.id, f.id) });
    }
    items.push("-");
  } else if (!acc && ui.view.accountId !== "snoozed") {
    items.push({ label: "All inboxes", checked: true, run: () => switchView("", "") }, "-");
  }
  items.push({ label: "Snoozed", hint: String(ui.snoozed.length), checked: ui.view.accountId === "snoozed", run: () => switchView("snoozed", "") });
  return items;
}

async function switchView(accountId, fid) {
  ui.view = { accountId, fid };
  ui.folderData = null;
  ui.folderWant = 0;
  ui.folderSeq++;
  ui.more.clear();
  $("list").scrollTop = 0;
  ui.selected = "";
  ui.query = "";
  $("search").value = "";
  if (ui.mode !== "list") closeReader(true);
  const acc = accById(accountId);
  if (acc) browser.storage.local.set({ lastAccount: acc.id }).catch(() => {});
  else if (!accountId) browser.storage.local.set({ lastAccount: ALL_VIEW }).catch(() => {});
  if (accountId === "snoozed") await loadSnoozed();
  renderAll();
  if (fid) {
    $("list").replaceChildren(el("div", "empty", "Loading…"));
    const res = await send({ type: "folder", accountId, fid }).catch(() => null);
    if (ui.view.accountId !== accountId || ui.view.fid !== fid) return;
    if (!res || !res.ok) {
      toast((res && res.error) || "Could not load that folder.", true);
      ui.view.fid = "";
    } else {
      ui.folderData = res.account;
    }
    renderAll();
  }
  $("list").focus();
}

async function loadSnoozed() {
  const list = await send({ type: "snoozed" }).catch(() => []);
  ui.snoozed = Array.isArray(list) ? list : [];
}

/* lastAccount value saved when All accounts was the last view picked. */
const ALL_VIEW = "*all";

/* Which mailbox to show when the popup opens. */
function pickStartView(lastAccount) {
  const accs = allAccounts();
  if (ui.opts.popupView === "all" || lastAccount === ALL_VIEW || accs.length < 2) return "";
  const last = accs.find((a) => a.id === lastAccount);
  if (last) return last.id;
  const withMail = accs.find((a) => !a.error && a.unread > 0);
  return (withMail || accs[0]).id;
}

/* ---------- list ---------- */

function renderAll() {
  renderTopbar();
  renderList();
}

/* The row that ends a mailbox when ABV has more unread mail: plain text, as in Mail Checker.
   Only when nothing more can be listed here does it open abv.bg. */
const moreKey = (acc) => acc.id + "|" + (ui.view.accountId === acc.id ? ui.view.fid : "");

function moreRow(acc, rest) {
  const more = acc.more && acc.left > 0;
  const st = more ? ui.more.get(moreKey(acc)) : "";
  if (st === "loading") {
    const wait = el("div", "note", "Loading…");
    wait.setAttribute("role", "status");
    return wait;
  }
  const b = el("button", "note link-row" + (more ? " more-row" : ""),
    !more ? `${rest} more on abv.bg` : st ? "Try again" : `Show more (${acc.left})`);
  b.type = "button";
  b.addEventListener("click", () => (more ? showMore(acc) : openAccount(acc)));
  if (!st) return b;
  const box = el("div", "more-failed");
  box.append(el("div", "note error", st), b);
  return box;
}

async function showMore(acc) {
  const key = moreKey(acc);
  if (ui.more.get(key) === "loading") return;
  ui.more.set(key, "loading");
  const inFolder = ui.view.accountId === acc.id && ui.view.fid;
  renderList();
  $("list").focus({ preventScroll: true });
  let error = "";
  if (inFolder) {
    error = await loadFolder(Math.min(MC.MORE_MAX, acc.messages.length + MC.MORE_STEP));
    if (error === null) return;  /* another view was opened meanwhile */
  } else {
    const res = await send({ type: "more", accountId: acc.id }).catch(() => null);
    if (!res || !res.ok) error = (res && res.error) || "Could not load more emails.";
    ui.state = await send({ type: "getState" }).catch(() => ui.state);
  }
  if (error) ui.more.set(key, error); else ui.more.delete(key);
  if (ui.mode === "list") renderAll(); else renderTopbar();
}

/* Loads the folder on screen again. Returns "" when done, an error text, or null when
   the answer came too late to matter. */
async function loadFolder(want) {
  const { accountId, fid } = ui.view;
  const seq = ++ui.folderSeq;
  const res = await send({ type: "folder", accountId, fid, want: want || undefined }).catch(() => null);
  if (seq !== ui.folderSeq) return null;
  if (!res || !res.ok) return (res && res.error) || "Could not load that folder.";
  ui.folderData = res.account;
  ui.folderWant = want;
  return res.account.failed ? "Some emails did not load." : "";
}

/* When emails leave the folder on screen, the next ones take their place. The
   background page does the same for the Inbox. */
let folderRefill = 0;
function refillFolder() {
  clearTimeout(folderRefill);
  if (!ui.folderData || !ui.folderData.more) return;
  folderRefill = setTimeout(async () => {
    if (!ui.folderData || ui.more.get(ui.folderData.id + "|" + ui.view.fid) === "loading") return;
    if (await loadFolder(ui.folderWant) === null) return;
    if (ui.mode === "list") renderAll(); else renderTopbar();
  }, 700);
}

function renderList() {
  const list = $("list");
  const scroll = list.scrollTop;
  drawList(list);
  list.scrollTop = scroll;
}

function drawList(list) {
  list.replaceChildren();
  const accs = shownAccounts();
  const many = !ui.view.accountId && allAccounts().length > 1;

  if (ui.view.accountId === "snoozed") {
    const rows = visibleRows();
    if (!rows.length) {
      const empty = el("div", "empty");
      empty.append(el("strong", "", "Nothing snoozed"), el("span", "", "Press B on an email, or use its clock button, to hide it until later."));
      list.append(empty);
    }
    for (const r of rows) list.append(messageRow(r.acc, r.m, true));
  } else if (ui.state && !accs.length) {
    const empty = el("div", "empty");
    empty.append(el("strong", "", "No ABV account yet"), el("span", "", "Add your ABV address in Settings. Your password is never stored."));
    const add = el("button", "push primary", "Open Settings");
    add.type = "button";
    add.style.marginTop = "14px";
    add.addEventListener("click", openSettings);
    empty.append(el("br"), add);
    list.append(empty);
  } else if (!ui.state) {
    list.append(el("div", "empty", "Checking…"));
  }

  for (const acc of accs) {
    const section = el("section", "account");
    section.dataset.acc = acc.id;
    section.append(accountHead(acc, many));

    if (isFolded(acc)) {
      section.classList.add("folded");
    } else if (acc.error) {
      const note = el("div", "note error", acc.error + " ");
      if (acc.needsSignIn) {
        const fix = el("button", "link", "Sign in again");
        fix.type = "button";
        fix.addEventListener("click", openSettings);
        note.append(fix);
      }
      section.append(note);
    } else if (acc.listError && !(acc.messages || []).length) {
      section.append(listProblem(acc));
    } else if (listed(acc)) {
      const rows = (acc.messages || []).filter(matches);
      for (const m of rows) section.append(messageRow(acc, m, many));
      const where = ui.view.fid ? folderTitle(acc, ui.view.fid) : "";
      if (acc.unreadGuessed && rows.length && !ui.query) section.append(el("div", "note", "Newest emails shown. ABV did not say which of them are unread."));
      if (!acc.unread && !rows.length) section.append(el("div", "note", where ? "No unread mail in " + where : "No unread mail. You're all caught up."));
      else if (!ui.query && acc.unread > rows.length) section.append(moreRow(acc, acc.unread - rows.length));
      else if (ui.query && !rows.length) section.append(el("div", "note", "No matches"));
    } else {
      /* ABV gave counts but no list: one card per folder with new mail. */
      for (const f of acc.folders || []) {
        const row = el("button", "folder-row");
        row.type = "button";
        row.append(el("span", "folder-name", f.name), el("span", "folder-count", String(f.unread)));
        row.addEventListener("click", () => openAccount(acc));
        section.append(row);
      }
      if (!acc.unread) section.append(el("div", "note", "No unread mail"));
    }
    list.append(section);
  }
  renderStatus();
  markSelected();
}

/* ABV gave a count but no emails this add-on could read: say so plainly. */
function listProblem(acc) {
  const box = el("div", "note error list-problem");
  box.append(el("span", "", acc.listError + " "));
  const open = el("button", "link", "Open mailbox");
  open.type = "button";
  open.addEventListener("click", () => openAccount(acc));
  const help = el("button", "link", "Get diagnostic info");
  help.type = "button";
  help.addEventListener("click", openSettings);
  box.append(open, document.createTextNode(" · "), help);
  return box;
}

/* The bar above each account's mail: picture, "address (count)" and its tools. */
function accountHead(acc, many) {
  const head = el("div", "account-head");
  if (many) {
    const open = !isFolded(acc);
    const fold = el("button", "fold" + (open ? "" : " closed"));
    fold.type = "button";
    fold.title = open ? "Hide emails" : "Show emails";
    fold.setAttribute("aria-label", (open ? "Hide emails of " : "Show emails of ") + acc.email);
    fold.setAttribute("aria-expanded", String(open));
    fold.append(el("i", "i-chevron"));
    fold.addEventListener("click", (ev) => { ev.stopPropagation(); toggleFold(acc); });
    head.append(fold);
  }
  /* The address opens that mailbox (as before 2.2.11); the up-down button right after it is the
     account switcher, a separate target like the switch chevron beside Gmail's account chip. */
  const title = el("button", "account-title");
  title.type = "button";
  title.append(el("span", "account-name", acc.email));
  if (!acc.error) title.append(el("span", "account-count", `(${acc.unread || 0})`));
  title.title = "Open " + acc.email + " on abv.bg";
  title.addEventListener("click", () => openAccount(acc));
  head.append(accountAvatar(acc), title);
  if (allAccounts().length > 1) {
    const sw = el("button", "acct-switch");
    sw.type = "button";
    sw.title = "Switch account";
    sw.setAttribute("aria-label", "Switch account");
    sw.setAttribute("aria-haspopup", "menu");
    sw.setAttribute("aria-expanded", "false");
    sw.append(el("i", "i-select"));
    sw.addEventListener("click", (ev) => { ev.stopPropagation(); openAccountMenu(sw); });
    head.append(sw);
    title.classList.add("has-switch");
  }
  if (ui.view.fid && ui.view.accountId === acc.id) head.append(el("span", "account-label", folderTitle(acc, ui.view.fid)));
  head.append(
    iconButton("open", "Open on abv.bg", () => openAccount(acc)),
    iconButton("more", "More for this account", (ev) => accountMenu(ev.currentTarget, acc))
  );
  return head;
}

function renderStatus() {
  const accs = allAccounts();
  const total = accs.reduce((a, x) => a + (x.error ? 0 : x.unread || 0), 0);
  $("status").textContent = !ui.state ? "Checking…"
    : (total ? `${total} unread${accs.length > 1 ? " in all accounts" : ""}` : "No unread mail") + (ui.state.checkedAt ? " · Updated " + MC.formatTime(ui.state.checkedAt, ui.opts.clock) : "");
  $("status-right").textContent = "Press ? for shortcuts";
}

function messageRow(acc, m, showColor) {
  const row = el("div", "row");
  row.tabIndex = -1;
  row.dataset.key = m.key;
  row.setAttribute("role", "button");
  if (showColor) {
    const mark = el("span", "acct-mark");
    mark.style.setProperty("--acc", colorOf(acc));
    row.append(mark);
  }
  row.append(avatar(m.from, MC.senderColor(m.fromEmail || m.from)));
  const top = el("div", "row-top");
  top.append(el("span", "from", senderName(m)));
  if (m.snoozeUntil) top.append(el("span", "snooze-until", "Until " + MC.formatFullDate(m.snoozeUntil, ui.opts.clock)));
  else top.append(el("span", "time", MC.formatTime(m.time, ui.opts.clock)));
  const line2 = el("div", "line2");
  const subj = el("div", "subject", m.subject);
  if (m.starred) {
    const star = el("i", "i-star-fill star-mark");
    star.title = "Flagged on ABV";
    subj.prepend(star);
  }
  line2.append(subj);
  if (m.snippet && ui.opts.showSnippet) line2.append(el("div", "snippet", m.snippet));
  row.append(top, line2);

  const quick = el("div", "quick");
  if (m.snoozeUntil) {
    quick.append(iconButton("snooze", "Unsnooze", () => unsnooze(acc, m)));
  } else {
    quick.append(
      iconButton("read", "Mark as read (Shift+I)", () => markRead(acc, m)),
      iconButton("snooze", "Snooze (B)", (ev) => snoozeMenu(ev.currentTarget, acc, m)),
      iconButton("open", "Open on abv.bg (V)", () => openAccount(acc, false, m))
    );
  }
  row.append(quick);
  row.addEventListener("click", (ev) => {
    if (ev.ctrlKey || ev.metaKey || ev.button === 1) openAccount(acc, true, m);
    else openMessage(acc, m);
  });
  return row;
}

function markSelected() {
  for (const r of document.querySelectorAll(".row")) r.classList.toggle("selected", r.dataset.key === ui.selected);
}

function moveSelection(delta) {
  const rows = ui.mode === "read" ? ui.readRows : visibleRows();
  if (!rows.length) return;
  const cur = ui.open ? ui.open.key : ui.selected;
  let i = rows.findIndex((r) => r.m.key === cur);
  i = i < 0 ? 0 : Math.max(0, Math.min(rows.length - 1, i + delta));
  ui.selected = rows[i].m.key;
  if (ui.mode === "read") { openMessage(rows[i].acc, rows[i].m); return; }
  markSelected();
  const node = document.querySelector(`.row[data-key="${CSS.escape(ui.selected)}"]`);
  if (node) node.scrollIntoView({ block: "nearest" });
}

/* ---------- menus ---------- */

function showMenu(anchor, items, alignLeft) {
  const menu = $("menu");
  menu.replaceChildren();
  for (const it of items) {
    if (it === "-") { menu.append(el("div", "menu-sep")); continue; }
    if (it.head) { menu.append(el("div", "menu-head", it.head)); continue; }
    const b = el("button", "menu-item" + (it.checked ? " checked" : ""));
    b.type = "button";
    b.setAttribute("role", "menuitem");
    if (it.dot) { const d = el("span", "dot"); d.style.background = it.dot; b.append(d); }
    b.append(el("span", "menu-label", it.label));
    if (it.hint) b.append(el("span", "menu-hint", it.hint));
    b.addEventListener("click", (ev) => { ev.stopPropagation(); hideMenu(); it.run(); });
    menu.append(b);
  }
  menu.hidden = false;
  const r = anchor.getBoundingClientRect();
  const w = menu.offsetWidth;
  const h = menu.offsetHeight;
  const left = alignLeft ? r.left : r.right - w;
  menu.style.left = Math.max(6, Math.min(window.innerWidth - w - 6, left)) + "px";
  menu.style.top = (r.bottom + 4 + h > window.innerHeight - 6 ? Math.max(6, r.top - h - 4) : r.bottom + 4) + "px";
  const first = menu.querySelector("button");
  if (first) first.focus();
}

function hideMenu() { $("menu").hidden = true; }

document.addEventListener("click", (ev) => {
  if (!$("menu").hidden && !$("menu").contains(ev.target)) hideMenu();
  if (!$("acct-menu").hidden && !$("acct-menu").contains(ev.target) && !$("btn-account").contains(ev.target)
    && !(ui.acctAnchor && ui.acctAnchor.contains(ev.target))) closeAccountMenu();
}, true);

function openSearch() {
  document.body.classList.add("searching");
  $("searchbar").hidden = false;
  $("search").focus();
}

function closeSearch() {
  $("search").value = "";
  ui.query = "";
  $("searchbar").hidden = true;
  document.body.classList.remove("searching");
  renderList();
}

function accountMenu(anchor, acc) {
  const i = allAccounts().findIndex((a) => a.id === acc.id);
  showMenu(anchor, [
    { label: "Open on abv.bg", run: () => openAccount(acc) },
    { label: "Open in a background tab", run: () => openAccount(acc, true) },
    "-",
    { head: "Colour" },
    ...MC.ACCOUNT_COLORS.map((c) => ({
      label: MC.COLOR_NAMES[c], dot: c, checked: colorOf(acc) === c,
      run: () => setColor(acc, c === MC.accountColor({ accountColors: {} }, acc.email, i) ? "" : c)
    })),
    "-",
    { label: "Account settings", run: openSettings }
  ]);
}

async function setColor(acc, color) {
  const all = Object.assign({}, ui.opts.accountColors);
  if (color) all[acc.email] = color; else delete all[acc.email];
  ui.opts = Object.assign({}, ui.opts, { accountColors: all });
  renderAll();
  await MC.setOptions({ accountColors: all });
}

async function setLook(patch) {
  ui.opts = Object.assign({}, ui.opts, patch);
  applyLook();
  if (ui.mode === "list") renderAll();
  await MC.setOptions(patch);
}

/* One click flips light and dark. From "Same as system", it switches to the opposite of what shows now. */
function toggleTheme() {
  return setLook({ theme: isDark() ? "light" : "dark" });
}

function viewMenu(anchor) {
  const o = ui.opts;
  const set = setLook;
  const items = [
    { head: "Density" },
    { label: "Comfortable", checked: o.density === "comfortable", run: () => set({ density: "comfortable" }) },
    { label: "Compact", checked: o.density === "compact", run: () => set({ density: "compact" }) },
    { label: "Show previews", checked: o.showSnippet, run: () => set({ showSnippet: !o.showSnippet }) },
    "-"
  ];
  if (allAccounts().length > 1) {
    items.push(
      { head: "When the popup opens" },
      { label: "Show one account", checked: o.popupView === "single", run: () => { set({ popupView: "single" }); if (!ui.view.accountId) switchView(pickStartView(""), ""); } },
      { label: "Show all accounts together", checked: o.popupView === "all", run: () => { set({ popupView: "all" }); switchView("", ""); } },
      "-"
    );
  }
  items.push(
    { head: "Appearance" },
    { label: "Same as system", checked: o.theme === "system", run: () => set({ theme: "system" }) },
    { label: "Light", checked: o.theme === "light", run: () => set({ theme: "light" }) },
    { label: "Dark", checked: o.theme === "dark", run: () => set({ theme: "dark" }) },
    "-",
    { label: "Keyboard shortcuts", hint: "?", run: showHelp }
  );
  showMenu(anchor, items);
}

async function dndMenu(anchor) {
  const st = await send({ type: "dndState" });
  const set = (minutes) => send({ type: "dnd", minutes }).then(refreshDnd);
  showMenu(anchor, [
    { head: "Do not disturb" },
    { label: "For 30 minutes", run: () => set(30) },
    { label: "For 1 hour", run: () => set(60) },
    { label: "For 2 hours", run: () => set(120) },
    { label: "Until tomorrow, 8:00", run: () => set("tomorrow") },
    { label: "Until I turn it off", run: () => set(-1) },
    "-",
    { label: st && st.until ? "Turn off" : "Off", checked: !(st && st.until), run: () => set(0) },
    { label: "Schedule…", run: openSettings }
  ]);
}

async function refreshDnd() {
  const st = await send({ type: "dndState" });
  const note = $("dnd-note");
  $("btn-dnd").classList.toggle("on", !!(st && st.active));
  if (st && st.active) {
    note.hidden = false;
    note.textContent = st.until === -1 ? "Do not disturb is on. Notifications are paused."
      : st.until > Date.now() ? "Do not disturb until " + MC.formatTime(st.until, ui.opts.clock) + ". Notifications are paused."
        : "Do not disturb is on (scheduled).";
  } else {
    note.hidden = true;
  }
}

function snoozeMenu(anchor, acc, m) {
  const hour12 = ui.opts.clock === "12" ? true : ui.opts.clock === "24" ? false : undefined;
  const at = (c) => {
    const d = new Date(MC.snoozeTime(c));
    const time = d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12 });
    return d.toDateString() === new Date().toDateString() ? time : d.toLocaleDateString(undefined, { weekday: "short" }) + " " + time;
  };
  const pick = (c) => () => snooze(acc, m, MC.snoozeTime(c));
  showMenu(anchor, [
    { head: "Snooze until" },
    { label: "Later today", hint: at("later"), run: pick("later") },
    { label: "Tomorrow", hint: at("tomorrow"), run: pick("tomorrow") },
    { label: "This weekend", hint: at("weekend"), run: pick("weekend") },
    { label: "Next week", hint: at("nextweek"), run: pick("nextweek") }
  ]);
}

/* ---------- actions ---------- */

function nextAfter(key) {
  const rows = ui.mode === "read" ? ui.readRows : visibleRows();
  const i = rows.findIndex((r) => r.m.key === key);
  return rows[i + 1] || rows[i - 1] || null;
}

function forgetRow(m) {
  ui.readRows = ui.readRows.filter((r) => r.m.key !== m.key);
  dropFromFolder(m);
}

/* Takes a read email out of the folder on screen. The stored state only holds the
   Inbox's emails, so the background page cannot do this for other folders. */
function dropFromFolder(m) {
  if (ui.folderData) {
    const before = ui.folderData.messages.length;
    ui.folderData.messages = ui.folderData.messages.filter((x) => x.id !== m.id);
    ui.folderData.unread = Math.max(0, ui.folderData.unread - (before - ui.folderData.messages.length));
    if (ui.folderData.messages.length < before) { ui.folderSeq++; refillFolder(); }
  }
}

async function afterRemoval(m, next) {
  const wasOpen = ui.open && ui.open.key === m.key;
  if (ui.selected === m.key) ui.selected = next ? next.m.key : "";
  forgetRow(m);
  if (wasOpen) {
    if (ui.opts.autoAdvance === "next" && next) { openMessage(next.acc, next.m); return; }
    closeReader();
  } else if (ui.mode === "list") renderAll();
}

/* ABV's app marks an email as read by opening it. There is no known way to
   mark it unread again, so this one has no Undo. */
async function markRead(acc, m) {
  const row = document.querySelector(`.row[data-key="${CSS.escape(m.key)}"]`);
  if (row) row.classList.add("busy");
  if (ui.open && ui.open.key === m.key) $("r-read").disabled = true;
  const next = nextAfter(m.key);
  const res = await send({ type: "markRead", accountId: acc.id, fid: m.fid || acc.inboxFid, id: m.id }).catch(() => null);
  if (!res || !res.ok) {
    if (row) row.classList.remove("busy");
    if (ui.open && ui.open.key === m.key) $("r-read").disabled = false;
    toast((res && res.error) || "That did not work.", true);
    return;
  }
  toast("Marked as read");
  ui.state = await send({ type: "getState" });
  await afterRemoval(m, next);
}

async function snooze(acc, m, until) {
  const next = nextAfter(m.key);
  const info = { from: m.from, subject: m.subject, snippet: m.snippet, time: m.time };
  const res = await send({ type: "snooze", accountId: acc.id, fid: m.fid || acc.inboxFid, id: m.id, until, info }).catch(() => null);
  if (!res || !res.ok) { toast((res && res.error) || "Could not snooze.", true); return; }
  toast("Snoozed until " + MC.formatFullDate(until, ui.opts.clock), false, { run: () => unsnooze(acc, m, true) });
  await loadSnoozed();
  ui.state = await send({ type: "getState" });
  await afterRemoval(m, next);
}

async function unsnooze(acc, m, fromUndo) {
  await send({ type: "unsnooze", accountId: acc.id, id: m.id }).catch(() => null);
  await loadSnoozed();
  await reloadState(true);
  if (ui.view.fid) switchView(ui.view.accountId, ui.view.fid);
  toast(fromUndo ? "Snooze undone" : "Back in your inbox");
  if (ui.open && ui.open.key === m.key) closeReader(true);
  if (ui.mode === "list") renderAll();
}

/* ---------- reading ---------- */

async function openMessage(acc, m) {
  if (ui.mode === "list") ui.readRows = visibleRows();
  /* noted now: reading the last unread email takes its folder off the account's list */
  const folder = (acc.folders || []).find((f) => f.id === (m.fid || acc.inboxFid));
  ui.open = { accId: acc.id, key: m.key, m, spam: !!folder && folder.role === "spam" };
  ui.selected = m.key;
  ui.detail = null;
  ui.loadImages = ui.opts.alwaysLoadImages;
  setMode("read");
  $("r-read").disabled = !!m.snoozeUntil;
  $("r-snooze").disabled = !!m.snoozeUntil;
  updatePosition();
  const body = $("read-body");
  body.replaceChildren(readHeader(acc, m, null), el("div", "loading", "Loading…"));

  /* ABV marks an email as read when it is fetched, so opening it reads it. */
  const mark = false;
  const res = await send({ type: "read", accountId: acc.id, fid: m.fid || acc.inboxFid, id: m.id, markRead: mark }).catch(() => null);
  if (res && res.ok && res.markedRead) {
    dropFromFolder(m);
    if (ui.mode === "list" && ui.view.fid) renderAll();
  }
  if (!ui.open || ui.open.key !== m.key) return;  /* moved on meanwhile */
  if (!res || !res.ok) {
    body.replaceChildren(readHeader(acc, m, null), fallbackBody(acc, m, (res && res.error) || "Could not load this email here."), replyBar(acc));
    return;
  }
  ui.detail = res.message;
  if (res.markedRead) {
    $("r-read").disabled = true;
    ui.state = await send({ type: "getState" }).catch(() => ui.state);
    renderTopbar();
  }
  renderReader();
}

function setMode(mode) {
  ui.mode = mode;
  const reading = mode !== "list";
  $("pane-read").hidden = !reading;
  $("pane-list").hidden = reading;
  document.body.classList.toggle("reading", reading);
}

function updatePosition() {
  const rows = ui.readRows;
  const i = ui.open ? rows.findIndex((r) => r.m.key === ui.open.key) : -1;
  $("r-pos").textContent = i >= 0 ? `${i + 1} of ${rows.length}` : "";
  $("r-prev").disabled = i <= 0;
  $("r-next").disabled = i < 0 || i >= rows.length - 1;
}

function currentAcc() {
  return ui.open ? accById(ui.open.accId) : null;
}

function readHeader(acc, m, d) {
  const h = el("div", "read-head");
  const subject = el("h2", "read-subject");
  subject.append(subjectLink(acc, m, (d && d.subject) || m.subject));
  const tag = el("span", "read-acct");
  const dot = el("span", "dot");
  dot.style.background = colorOf(acc);
  tag.append(dot, document.createTextNode(acc.email));
  subject.append(tag);
  const meta = el("div", "read-meta");
  const name = (d && d.from) || m.from;
  const addr = (d && d.fromEmail) || m.fromEmail;
  const who = el("div", "read-who");
  const line = el("div", "read-from");
  line.append(el("span", "read-name", name));
  if (addr && addr !== name) line.append(el("span", "read-addr", "<" + addr + ">"));
  const link = d ? unsubLink(d, name) : null;
  if (link) line.append(link);
  who.append(line);
  if (d && d.to) who.append(el("div", "read-to", "to " + d.to + (d.cc ? ", cc " + d.cc : "")));
  meta.append(avatar(name, MC.senderColor(addr || name)), who, el("span", "read-date", MC.formatFullDate((d && d.time) || m.time, ui.opts.clock)));
  h.append(subject, meta);
  return h;
}

/* The blue "Unsubscribe" after the sender, as in Mail Checker and
   Gmail, when the opened email has such a link. Only ever looked for in an
   email that is already open: asking ABV for one marks it as read. The HTML is
   parsed inert (DOMParser runs nothing). Not for mail in the spam folder. */
function unsubLink(d, name) {
  if (d.unsubUrl === undefined) {
    d.unsubUrl = "";
    if (d.html && !(ui.open && ui.open.spam)) {
      try { d.unsubUrl = MC.findUnsubscribeLink(new DOMParser().parseFromString(String(d.html).slice(0, 2 * 1024 * 1024), "text/html")); } catch (e) { d.unsubUrl = ""; }
    }
  }
  if (!d.unsubUrl) return null;
  const b = el("button", "unsub-link", "Unsubscribe");
  b.type = "button";
  b.setAttribute("aria-label", "Unsubscribe from " + name);
  b.title = "Open " + new URL(d.unsubUrl).hostname + " in a new tab to unsubscribe";
  b.addEventListener("click", async (ev) => {
    ev.stopPropagation();
    const r = await send({ type: "unsubscribe", url: d.unsubUrl }).catch(() => null);
    toast(r && r.ok ? "Opened the sender's page in a new tab. Finish there." : (r && r.error) || "Could not open the unsubscribe page.", !(r && r.ok));
  });
  return b;
}

function fallbackBody(acc, m, error) {
  const box = el("div", "fallback");
  box.append(el("p", "muted", error));
  if (m.snippet) box.append(el("p", "fallback-snippet", m.snippet));
  const b = el("button", "push", "Open on abv.bg");
  b.type = "button";
  b.addEventListener("click", () => openAccount(acc, false, m));
  box.append(b);
  return box;
}

/* ABV lets no add-on send mail, so the reply bar hands over to abv.bg. */
function replyBar(acc) {
  const bar = el("div", "reply-bar");
  const b = el("button", "push");
  b.type = "button";
  b.id = "reply-web";
  b.append(el("i", "i-reply"), document.createTextNode("Reply on abv.bg"));
  b.addEventListener("click", () => openAccount(acc));
  bar.append(b, el("span", "hint", "ABV does not let add-ons send mail, so replies are written on abv.bg."));
  return bar;
}

function renderReader() {
  const acc = currentAcc();
  const m = ui.open && ui.open.m;
  const d = ui.detail;
  if (!acc || !m || !d) return;
  const parts = [readHeader(acc, m, d)];
  let source;
  if (d.html) source = Sanitize.html(d.html, { loadImages: ui.loadImages });
  else if (d.text) source = Sanitize.text(d.text);
  else {
    $("read-body").replaceChildren(readHeader(acc, m, d), fallbackBody(acc, m, "ABV sent this email without its text."), replyBar(acc));
    return;
  }

  if (source.blocked > 0 && !ui.loadImages) {
    const bar = el("div", "images-bar");
    bar.append(el("span", "", `${source.blocked} remote image${source.blocked === 1 ? " is" : "s are"} hidden to protect your privacy.`));
    const load = el("button", "link", "Load images");
    load.type = "button";
    load.addEventListener("click", () => { ui.loadImages = true; renderReader(); });
    bar.append(load);
    parts.push(bar);
  }

  const frame = document.createElement("iframe");
  frame.className = "mail-frame";
  /* No allow-scripts, no allow-same-origin: the email can never run code or
     reach this page. Popups are allowed only so links open in a new tab. */
  frame.setAttribute("sandbox", "allow-popups allow-popups-to-escape-sandbox");
  frame.setAttribute("referrerpolicy", "no-referrer");
  frame.setAttribute("title", "Email content");
  frame.srcdoc = source.doc;
  parts.push(frame);

  if (d.attachments && d.attachments.length) {
    const att = el("div", "attachments");
    att.append(el("span", "att-title", `${d.attachments.length} attachment${d.attachments.length === 1 ? "" : "s"}`));
    for (const a of d.attachments) {
      const row = el("button", "att");
      row.type = "button";
      row.title = a.aid ? "Download (uses your abv.bg sign-in)" : "Open this email on abv.bg to download";
      row.append(el("span", "att-name", a.name), el("span", "att-size", fmtSize(a.size)), el("span", "att-action", a.aid ? "Download" : "Open on abv.bg"));
      row.addEventListener("click", async () => {
        if (!a.aid) { openAccount(acc, false, m); return; }
        const r = await send({ type: "download", accountId: acc.id, fid: m.fid || acc.inboxFid, id: m.id, aid: a.aid, name: a.name }).catch(() => null);
        if (!r || !r.ok) toast((r && r.error) || "Could not download.", true);
        else if (r.opened) { if (!isSidebar) window.close(); }
        else toast("Downloading " + a.name);
      });
      att.append(row);
    }
    parts.push(att);
  }
  parts.push(replyBar(acc));
  $("read-body").replaceChildren(...parts);
}

function fmtSize(n) {
  if (!n) return "";
  if (n < 1024) return n + " B";
  if (n < 1048576) return Math.round(n / 1024) + " KB";
  return (n / 1048576).toFixed(1) + " MB";
}

function closeReader(silent) {
  ui.open = null;
  ui.detail = null;
  send({ type: "stopSpeaking" }).catch(() => {});
  setMode("list");
  if (silent) return;
  renderAll();
  const node = ui.selected && document.querySelector(`.row[data-key="${CSS.escape(ui.selected)}"]`);
  if (node) node.scrollIntoView({ block: "nearest" });
  $("list").focus();
}

function listen() {
  const m = ui.open && ui.open.m;
  if (!m) return;
  const d = ui.detail;
  let text = `Email from ${m.from}. ${m.subject}. `;
  text += d ? (d.text || htmlToText(d.html)) : (m.snippet || "");
  send({ type: "speak", text: text.slice(0, 20000) });
  toast("Reading aloud. Press Esc to stop.");
}

function htmlToText(html) {
  const doc = new DOMParser().parseFromString(String(html || ""), "text/html");
  doc.querySelectorAll("script,style,head,title").forEach((n) => n.remove());
  return MC.cleanText(doc.body ? doc.body.textContent : "", 20000);
}

/* ---------- keyboard ---------- */

const SHORTCUTS = [
  ["J or ↓", "Next email"], ["K or ↑", "Previous email"], ["Enter or O", "Read in the popup"], ["U or Esc", "Back to the list"],
  ["Shift+I", "Mark as read"], ["B", "Snooze"], ["Z", "Undo"], ["V", "Open on abv.bg"],
  ["R", "Reply on abv.bg"], ["L", "Listen"], ["1 – 9", "Show one account"], ["0", "All accounts"],
  ["/", "Search"], ["G", "Check now"], ["?", "This list"]
];

function showHelp() {
  const dl = $("help-list");
  dl.replaceChildren();
  for (const [k, v] of SHORTCUTS) dl.append(el("dt", "", k), el("dd", "", v));
  $("help").hidden = false;
  $("help-close").focus();
}

function target() {
  if (ui.open) {
    const acc = currentAcc();
    if (acc) return { acc, m: ui.open.m };
  }
  return findRow(ui.selected);
}

document.addEventListener("keydown", (ev) => {
  const tag = (ev.target && ev.target.tagName) || "";
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(tag);
  if (ev.key === "Escape") {
    if (!$("help").hidden) { $("help").hidden = true; return; }
    if (!$("menu").hidden) { hideMenu(); return; }
    if (!$("acct-menu").hidden) { const back = accountMenuOpener(); closeAccountMenu(); back.focus(); return; }
    send({ type: "stopSpeaking" }).catch(() => {});
    if (typing && ev.target.id === "search") { closeSearch(); $("list").focus(); return; }
    if (ui.mode !== "list") { ev.preventDefault(); closeReader(); }
    return;
  }
  if (ev.target && ev.target.classList && ev.target.classList.contains("link-row") && (ev.key === "Enter" || ev.key === " ")) return;
  if (ev.target && ev.target.id === "btn-theme" && (ev.key === "Enter" || ev.key === " ")) return;
  /* Inside an open menu: arrows move between items, Enter/Space press the item. */
  const inMenu = ev.target && ev.target.closest && ev.target.closest("#menu, #acct-menu");
  if (inMenu) {
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp" || ev.key === "Home" || ev.key === "End") {
      const items = [...inMenu.querySelectorAll("button")];
      const i = items.indexOf(ev.target);
      const n = ev.key === "Home" ? 0 : ev.key === "End" ? items.length - 1
        : (i + (ev.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      if (items[n]) items[n].focus();
      ev.preventDefault();
    }
    if (ev.key === "Enter" || ev.key === " " || ev.key === "Tab" || ev.key.startsWith("Arrow")) return;
  }
  if (typing || ev.ctrlKey || ev.metaKey || ev.altKey) return;
  if (!$("help").hidden) return;
  const t = target();
  const k = ev.key;
  let handled = true;
  switch (k) {
    case "j": case "ArrowDown": moveSelection(1); break;
    case "k": case "ArrowUp": moveSelection(-1); break;
    case "Enter": case "o": if (t && ui.mode === "list") openMessage(t.acc, t.m); else handled = false; break;
    case "u": if (ui.mode !== "list") closeReader(); break;
    case "b": if (t && !t.m.snoozeUntil) {
      const anchor = ui.open ? $("r-snooze") : document.querySelector(`.row[data-key="${CSS.escape(t.m.key)}"] .time`) || $("btn-view");
      snoozeMenu(anchor, t.acc, t.m);
    } break;
    case "I": if (t && !t.m.snoozeUntil && !(ui.open && $("r-read").disabled)) markRead(t.acc, t.m); break;
    case "z": if (ui.undo) { const u = ui.undo; ui.undo = null; $("toast").hidden = true; u.run(); } break;
    case "r": if (t) openAccount(t.acc, false, t.m); break;
    case "l": if (ui.open) listen(); break;
    case "v": if (t) openAccount(t.acc, false, t.m); else if (currentViewAccount()) openAccount(currentViewAccount()); break;
    case "/": openSearch(); break;
    case "g": checkNow(); break;
    case "?": showHelp(); break;
    case "0": switchView("", ""); break;
    default:
      if (/^[1-9]$/.test(k)) {
        const a = allAccounts()[Number(k) - 1];
        if (a) switchView(a.id, "");
      } else handled = false;
  }
  if (handled) ev.preventDefault();
});

/* ---------- loading ---------- */

async function reloadState(noRender) {
  ui.state = await send({ type: "getState" });
  if (ui.view.accountId && ui.view.accountId !== "snoozed" && !accById(ui.view.accountId)) ui.view = { accountId: "", fid: "" };
  if (ui.view.accountId === "snoozed") await loadSnoozed();
  if (!noRender || ui.mode === "list") renderAll();
  else renderTopbar();
}

async function checkNow() {
  $("btn-refresh").disabled = true;
  $("btn-refresh").classList.add("spin");
  $("status").textContent = "Checking…";
  try {
    ui.state = await send({ type: "check" });
    if (ui.view.accountId && ui.view.accountId !== "snoozed" && !accById(ui.view.accountId)) ui.view = { accountId: "", fid: "" };
    if (ui.mode === "list" && ui.view.fid) switchView(ui.view.accountId, ui.view.fid);
    else if (ui.mode === "list") renderAll();
    else renderTopbar();
  } catch (e) {
    $("status").textContent = "Check failed.";
  } finally {
    $("btn-refresh").disabled = false;
    $("btn-refresh").classList.remove("spin");
    if (ui.state) renderStatus();
  }
}

$("btn-account").addEventListener("click", (ev) => { ev.stopPropagation(); openAccountMenu(); });
$("btn-account").setAttribute("aria-haspopup", "menu");
$("btn-account").setAttribute("aria-expanded", "false");
$("btn-search").addEventListener("click", () => openSearch());
$("btn-folder").addEventListener("click", (ev) => showMenu(ev.currentTarget, folderMenuItems(), true));
$("btn-refresh").addEventListener("click", checkNow);
$("btn-dnd").addEventListener("click", (ev) => dndMenu(ev.currentTarget));
$("btn-view").addEventListener("click", (ev) => viewMenu(ev.currentTarget));
$("btn-theme").addEventListener("click", (ev) => { ev.stopPropagation(); toggleTheme(); });
darkQuery.addEventListener("change", () => { if (ui.opts.theme === "system") applyLook(); });
$("btn-settings").addEventListener("click", openSettings);
$("search").addEventListener("input", (ev) => {
  ui.query = ev.target.value.trim().slice(0, 100);
  if (ui.mode !== "list") closeReader(true);
  renderList();
});
$("r-back").addEventListener("click", () => closeReader());
$("r-read").addEventListener("click", () => { const t = target(); if (t) markRead(t.acc, t.m); });
$("r-snooze").addEventListener("click", (ev) => { const t = target(); if (t && !t.m.snoozeUntil) snoozeMenu(ev.currentTarget, t.acc, t.m); });
$("r-listen").addEventListener("click", listen);
$("r-open").addEventListener("click", () => { const acc = currentAcc(); if (acc) openAccount(acc, false, ui.open && ui.open.m); });
$("r-prev").addEventListener("click", () => moveSelection(-1));
$("r-next").addEventListener("click", () => moveSelection(1));
$("help-close").addEventListener("click", () => { $("help").hidden = true; });
$("toast-undo").addEventListener("click", () => {
  const u = ui.undo;
  ui.undo = null;
  $("toast").hidden = true;
  if (u) u.run();
});

browser.storage.onChanged.addListener((changes, area) => {
  if (area === "session" && changes.state) {
    ui.state = changes.state.newValue || null;
    if (ui.mode === "list" && !ui.view.fid) renderAll(); else renderTopbar();
  }
});

/* Installs from before 1.1.6 had access to a few abv.bg sites only, and
   Firefox does not add new sites on update: without nm80.abv.bg the add-on
   can't see your mailbox tab. Ask once, with Firefox's own prompt. */
const ABV_ORIGINS = ["https://*.abv.bg/*"];
async function refreshAccess() {
  const ok = !browser.permissions || await browser.permissions.contains({ origins: ABV_ORIGINS }).catch(() => true);
  ui.access = ok;
  $("access-note").hidden = ok;
}
$("access-allow").addEventListener("click", () => {
  browser.permissions.request({ origins: ABV_ORIGINS }).catch(() => false).then(refreshAccess);
});

(async function init() {
  ui.opts = await MC.getOptions();
  applyLook();
  await refreshAccess();
  await send({ type: "opened" }).catch(() => {});
  ui.state = await send({ type: "getState" });
  const { lastAccount, foldedAccounts } = await browser.storage.local.get(["lastAccount", "foldedAccounts"]).catch(() => ({}));
  if (Array.isArray(foldedAccounts)) ui.folded = new Set(foldedAccounts.filter((x) => typeof x === "string"));
  ui.view = { accountId: pickStartView(typeof lastAccount === "string" ? lastAccount : ""), fid: "" };
  await loadSnoozed();
  renderAll();
  refreshDnd();
  send({ type: "ack" }).catch(() => {});
  if (!ui.state || Date.now() - ui.state.checkedAt > 60000) checkNow();
  $("list").focus();
})();
