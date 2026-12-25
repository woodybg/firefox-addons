"use strict";
/* global MC, Sanitize */
/* Mail text is only ever inserted into this page with textContent. Email
   bodies are cleaned by Sanitize and shown in a sandboxed frame (no scripts,
   no same-origin access, its own strict security policy). */

const $ = (id) => document.getElementById(id);
const isSidebar = new URLSearchParams(location.search).get("view") === "sidebar";

const ui = {
  state: null,
  opts: MC.DEFAULT_OPTIONS,
  view: { accountId: "", label: "" },  /* "" = all inboxes / watched labels; accountId "snoozed" = Snoozed list */
  labelData: null,       /* account object for a label picked in the label switcher */
  labelWant: 0,          /* how many emails to list for that label; 0 = the usual number */
  labelSeq: 0,           /* counts label loads, so a late answer is dropped */
  more: new Map(),       /* "Show more" rows: account + label -> "loading" or an error text */
  snoozed: [],           /* entries from the background page */
  query: "",
  selected: "",          /* row key with keyboard focus */
  open: null,            /* { accId, id, key, m } */
  thread: null,          /* data returned by the background page */
  shownIndex: -1,        /* which message of the thread is shown */
  loadImages: false,
  mode: "list",          /* list | read | compose */
  undo: null,            /* { run } for the toast's Undo button */
  folded: new Set(),     /* account ids whose mail is hidden in All accounts (storage.local foldedAccounts) */
  unsubDone: new Set(),    /* "account|message" keys already unsubscribed from */
  unsubPending: new Set(), /* the same, while the request can still be undone */
  acctAnchor: null       /* account bar button the account menu was opened from, if any */
};

const LABEL_NAMES = { inbox: "Inbox", primary: "Primary", important: "Important", starred: "Starred" };
const labelName = (l) => LABEL_NAMES[l] || l;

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
  $("toast-undo").textContent = (undo && undo.label) || "Undo";
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; ui.undo = null; }, isError ? (undo ? 8000 : 5000) : undo ? 6000 : 2200);
}

/* A no-setup action Gmail would not do: say why and offer Gmail itself. */
let webFailShown = false;
function failToast(res, url, quiet) {
  if (res && res.openGmail) {
    if (quiet && webFailShown) return;
    webFailShown = true;
    toast(res.error, true, { label: "Open in Gmail", run: () => openUrl(url) });
    return;
  }
  toast((res && res.error) || "That did not work.", true);
}

function openUrl(url, background) {
  const safe = MC.safeMailUrl(url);
  if (!safe) return;
  send({ type: "open", url: safe, background: !!background }).finally(() => { if (!isSidebar && !background) window.close(); });
}

function openSettings() {
  browser.runtime.openOptionsPage();
  if (!isSidebar) window.close();
}

/* A Google sign-in account whose permission ran out: open Google's window for that
   address straight away. The background runs it, because this popup closes as soon
   as Google's window takes focus. Without a Client ID the setup lives in Settings. */
function signInWithGoogle(acc) {
  if (!MC.cleanClientId(ui.opts.apiClientId)) { openSettings(); return; }
  toast("Opening Google sign-in for " + acc.email + "…");
  send({ type: "apiSignInFromPopup", email: acc.email, quiet: isSidebar }).then((r) => {
    if (r && r.ok) toast("Signed in as " + acc.email + ".");
    else if (r && r.needsSettings) openSettings();
    else toast((r && r.error) || "Google sign-in did not finish.", true);
  }, () => {});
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

function colorOf(acc) {
  const i = allAccounts().findIndex((a) => a.id === acc.id);
  return MC.accountColor(ui.opts, acc.email, i < 0 ? 0 : i);
}

function accById(id) {
  return allAccounts().find((a) => a.id === id) || null;
}

/* ---------- what the list shows ---------- */

function shownAccounts() {
  if (ui.view.accountId === "snoozed") return [];
  if (!ui.view.accountId) return allAccounts();
  const acc = accById(ui.view.accountId);
  if (!acc) return [];
  return [ui.view.label && ui.labelData && ui.labelData.id === acc.id ? Object.assign({}, acc, ui.labelData) : acc];
}

function matches(m) {
  if (!ui.query) return true;
  const q = ui.query.toLowerCase();
  return [m.from, m.fromEmail, m.subject, m.snippet].some((s) => typeof s === "string" && s.toLowerCase().includes(q));
}

/* Flat list of the rows on screen, in order, for keyboard moves. */
/* In All accounts a mailbox can be folded down to its bar, like a mailbox section in Apple Mail.
   A search shows matches in folded mailboxes too, so nothing is hidden from it. */
function isFolded(acc) {
  return !ui.view.accountId && !ui.query && ui.folded.has(acc.id);
}

function toggleFold(acc) {
  if (ui.folded.has(acc.id)) ui.folded.delete(acc.id); else ui.folded.add(acc.id);
  browser.storage.local.set({ foldedAccounts: [...ui.folded] }).catch(() => {});
  const keep = visibleRows().some((r) => r.m.key === ui.selected);
  if (!keep) ui.selected = "";
  renderList();
  const btn = document.querySelector(`.account[data-acc="${CSS.escape(acc.id)}"] .fold`);
  if (btn) btn.focus();
}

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
    if (acc.service !== "gmail" || acc.error || isFolded(acc)) continue;
    for (const m of acc.messages || []) if (matches(m)) out.push({ acc, m });
  }
  return out;
}

function snoozedMsg(s) {
  return {
    id: s.id, key: "s:" + s.accountId + "|" + s.id, from: s.from || "Snoozed email", fromEmail: "",
    subject: s.subject || "(details come back with the email)", snippet: s.snippet || "", time: s.time || "",
    url: s.url || (accById(s.accountId) || {}).inboxUrl || "", snoozeUntil: s.until
  };
}

function findRow(key) {
  return visibleRows().find((r) => r.m.key === key) || null;
}

function senderName(m) {
  return ui.opts.senderFirstName ? MC.firstName(m.from) : m.from;
}

/* ---------- pictures ---------- */

const PHOTO_OK = /^https:\/\/lh3\.googleusercontent\.com\/(?:ogw|a)\/[A-Za-z0-9_-]{10,400}=s96-c$/;

/* Round picture: the account's Google photo when known, else a coloured initial. */
function avatar(name, color, photo) {
  const a = el("span", "avatar-img");
  a.setAttribute("aria-hidden", "true");
  const initial = () => { a.replaceChildren(document.createTextNode(MC.initial(name))); a.style.background = color; };
  if (photo && PHOTO_OK.test(photo)) {
    const img = document.createElement("img");
    img.alt = "";
    img.referrerPolicy = "no-referrer";
    img.addEventListener("error", initial);
    img.src = photo;
    a.append(img);
  } else {
    initial();
  }
  return a;
}

function accountAvatar(acc) {
  return avatar(acc.email, colorOf(acc), acc.photo);
}

function allAvatar() {
  const a = el("span", "avatar-img all");
  a.append(el("i", "i-accounts"));
  return a;
}

/* ---------- app bar ---------- */

function currentViewAccount() {
  const id = ui.view.accountId;
  return id && id !== "snoozed" ? accById(id) : null;
}

function renderTopbar() {
  const accs = allAccounts();
  const v = ui.view;
  const acc = currentViewAccount();
  let title = "All inboxes";
  if (v.accountId === "snoozed") title = "Snoozed";
  else if (acc && acc.service === "abv") title = "ABV.bg";
  else if (acc) {
    const watched = acc.labels && acc.labels.length ? acc.labels : ["inbox"];
    title = v.label ? labelName(v.label) : watched.map(labelName).join(", ");
  }
  $("label-name").textContent = title;
  const me = $("btn-account");
  me.replaceChildren(acc ? accountAvatar(acc) : allAvatar());
  me.title = (acc ? acc.email : v.accountId === "snoozed" ? "Snoozed" : "All accounts") + " · switch account";
  me.setAttribute("aria-label", "Account: " + (acc ? acc.email : "all accounts") + ". Switch account");
  const total = accs.reduce((a, x) => a + (x.error ? 0 : x.unread || 0), 0);
  document.title = total ? `Mail (${total})` : "Mail";
}

function realAccounts() {
  return allAccounts().filter((a) => a.id !== "gmail:signed-out");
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
  const accs = realAccounts();
  const total = accs.reduce((a, x) => a + (x.error ? 0 : x.unread || 0), 0);

  const cur = el("div", "am-current");
  if (acc) {
    cur.append(accountAvatar(acc), el("div", "am-email", acc.email),
      el("div", "am-sub", acc.error ? acc.error : `${acc.unread || 0} unread · ${acc.service === "abv" ? "ABV.bg" : acc.mode === "api" ? "Google sign-in" : "Gmail"}`));
    const open = el("button", "am-open", acc.service === "abv" ? "Open ABV mail" : "Open in Gmail");
    open.type = "button";
    open.addEventListener("click", () => openUrl(acc.inboxUrl));
    cur.append(open);
  } else {
    const big = allAvatar();
    cur.append(big, el("div", "am-email", ui.view.accountId === "snoozed" ? "Snoozed" : "All accounts"),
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
    item(accountAvatar(a), a.email, (a.service === "abv" ? "ABV.bg" : a.mode === "api" ? "Google sign-in" : "Gmail") + (i < 9 ? ` · ${i + 1}` : ""),
      a.error ? "!" : String(a.unread || 0), acc && acc.id === a.id, () => switchView(a.id, ""));
  });
  list.append(el("div", "am-sep"));
  item(allAvatar(), "All accounts", "Every inbox in one list · 0", String(total), !ui.view.accountId, () => switchView("", ""));
  const snz = el("span", "avatar-img");
  snz.append(el("i", "i-snooze"));
  item(snz, "Snoozed", "", String(ui.snoozed.length), ui.view.accountId === "snoozed", () => switchView("snoozed", ""), "icon-item");
  list.append(el("div", "am-sep"));
  const plus = el("span", "avatar-img");
  plus.append(el("i", "i-plus"));
  item(plus, "Add another Google account", "", "", false, () => {
    send({ type: "addGoogleAccount" }).finally(() => { if (!isSidebar) window.close(); });
  }, "icon-item");
  const gear = el("span", "avatar-img");
  gear.append(el("i", "i-gear"));
  item(gear, "Manage accounts in Settings", "", "", false, openSettings, "icon-item");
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

function labelMenuItems() {
  const acc = currentViewAccount();
  const items = [];
  if (acc && acc.service === "gmail" && !acc.error) {
    const watched = acc.labels && acc.labels.length ? acc.labels : ["inbox"];
    items.push({ head: "Show unread in" });
    if (watched.length > 1) items.push({ label: "Watched labels", checked: !ui.view.label, run: () => switchView(acc.id, "") });
    const seen = new Set();
    for (const l of [...watched, "inbox", "primary", "important", "starred"]) {
      if (seen.has(l)) continue;
      seen.add(l);
      const isDefault = watched.length === 1 && l === watched[0];
      items.push({ label: labelName(l), checked: isDefault ? !ui.view.label : ui.view.label === l, run: () => switchView(acc.id, isDefault ? "" : l) });
    }
    items.push("-");
  }
  items.push({ label: "Snoozed", hint: String(ui.snoozed.length), checked: ui.view.accountId === "snoozed", run: () => switchView("snoozed", "") });
  if (acc && acc.service === "gmail") items.push("-", { label: "Choose watched labels…", run: openSettings });
  return items;
}

async function switchView(accountId, label) {
  ui.view = { accountId, label };
  ui.labelData = null;
  ui.labelWant = 0;
  ui.labelSeq++;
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
  if (label) {
    $("list").replaceChildren(el("div", "empty", "Loading…"));
    const res = await send({ type: "view", accountId, label }).catch(() => null);
    if (ui.view.accountId !== accountId || ui.view.label !== label) return;
    if (!res || !res.ok) {
      toast((res && res.error) || "Could not load that label.", true);
      ui.view.label = "";
    } else {
      ui.labelData = res.account;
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
  const accs = realAccounts();
  if (ui.opts.popupView === "all" || lastAccount === ALL_VIEW || !accs.length) return "";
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

/* The row that ends a mailbox when Gmail has more unread mail: plain text, like the end
   of the list in Gmail's own app. Only when nothing more can be listed here does it open Gmail. */
const moreKey = (acc) => acc.id + "|" + (ui.view.accountId === acc.id ? ui.view.label : "");

function moreRow(acc, left) {
  const st = acc.more ? ui.more.get(moreKey(acc)) : "";
  if (st === "loading") {
    const wait = el("div", "note", "Loading…");
    wait.setAttribute("role", "status");
    return wait;
  }
  const b = el("button", "note link-row" + (acc.more ? " more-row" : ""),
    !acc.more ? `${left} more in Gmail` : st ? "Try again" : `Show more (${acc.approx ? "about " : ""}${left})`);
  b.type = "button";
  b.addEventListener("click", () => (acc.more ? showMore(acc) : openUrl(acc.inboxUrl)));
  if (!st) return b;
  const box = el("div", "more-failed");
  box.append(el("div", "note error", st), b);
  return box;
}

async function showMore(acc) {
  const key = moreKey(acc);
  if (ui.more.get(key) === "loading") return;
  ui.more.set(key, "loading");
  const label = ui.view.accountId === acc.id ? ui.view.label : "";
  renderList();
  $("list").focus({ preventScroll: true });
  let error = "";
  if (label) {
    const want = Math.min(MC.MORE_MAX, acc.messages.length + MC.MORE_STEP);
    error = await loadLabel(want);
    if (error === null) return;  /* another view was opened meanwhile */
  } else {
    const res = await send({ type: "more", accountId: acc.id }).catch(() => null);
    if (!res || !res.ok) error = (res && res.error) || "Could not load more emails.";
    ui.state = await send({ type: "getState" }).catch(() => ui.state);
  }
  if (error) ui.more.set(key, error); else ui.more.delete(key);
  if (ui.mode === "list") renderAll(); else { renderTopbar(); updatePosition(); }
}

/* Loads the label on screen again. Returns "" when done, an error text, or null when
   the answer came too late to matter. */
async function loadLabel(want) {
  const { accountId, label } = ui.view;
  const seq = ++ui.labelSeq;
  const res = await send({ type: "view", accountId, label, want: want || undefined }).catch(() => null);
  if (seq !== ui.labelSeq) return null;
  if (!res || !res.ok) return (res && res.error) || "Could not load that label.";
  ui.labelData = res.account;
  ui.labelWant = want;
  return res.account.failed ? "Some emails did not load." : "";
}

/* When emails leave the label on screen, the next ones take their place. The
   background page does the same for the usual lists. */
let labelRefill = 0;
function refillLabel() {
  clearTimeout(labelRefill);
  if (!ui.labelData || !(ui.labelData.unread > ui.labelData.messages.length)) return;
  labelRefill = setTimeout(async () => {
    if (!ui.labelData || ui.more.get(ui.labelData.id + "|" + ui.view.label) === "loading") return;
    if (await loadLabel(ui.labelWant) === null) return;
    if (ui.mode === "list") renderAll(); else { renderTopbar(); updatePosition(); }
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
  const many = !ui.view.accountId;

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
    empty.append(el("strong", "", "No accounts yet"),
      el("span", "", "Sign in to Gmail in this Firefox window, or add an ABV or Google account in Settings."));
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
      if (acc.needsSignIn && acc.mode === "api") {
        const fix = el("button", "link", "Sign in with Google");
        fix.type = "button";
        fix.addEventListener("click", () => signInWithGoogle(acc));
        note.append(fix);
      } else if (acc.service === "abv" || acc.needsSignIn) {
        const fix = el("button", "link", "Sign in again");
        fix.type = "button";
        fix.addEventListener("click", openSettings);
        note.append(fix);
      }
      section.append(note);
    } else if (acc.service === "gmail") {
      const rows = (acc.messages || []).filter(matches);
      for (const m of rows) section.append(messageRow(acc, m, many));
      if (!acc.unread && !rows.length) section.append(el("div", "note", ui.view.label ? "No unread mail in " + labelName(ui.view.label) : "No unread mail. You're all caught up."));
      else if (!ui.query && acc.unread > rows.length && (acc.more || acc.capped || acc.mode !== "api")) section.append(moreRow(acc, acc.unread - rows.length));
      else if (ui.query && !rows.length) section.append(el("div", "note", "No matches"));
    } else {
      for (const f of acc.folders || []) {
        const row = el("button", "folder-row");
        row.type = "button";
        row.append(el("span", "folder-name", f.name), el("span", "folder-count", String(f.unread)));
        row.addEventListener("click", () => openUrl(acc.inboxUrl));
        section.append(row);
      }
      if (!acc.unread) section.append(el("div", "note", "No unread mail"));
    }
    list.append(section);
  }
  renderStatus();
  markSelected();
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
  title.title = "Open Gmail for " + acc.email;
  if (acc.service === "abv") title.title = "Open " + acc.email + " on abv.bg";
  title.addEventListener("click", () => openUrl(acc.inboxUrl));
  head.append(accountAvatar(acc), title);
  if (realAccounts().length > 1) {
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
  if (acc.service === "abv") head.append(el("span", "account-label", "ABV.bg"));
  if (acc.service === "gmail" && !acc.error) {
    head.append(
      iconButton("read", "Mark all as read (Shift+A)", () => markAllRead(acc)),
      iconButton("compose", "Write an email from this account", () => compose(acc)),
      iconButton("open", "Open in Gmail", () => openUrl(acc.inboxUrl)),
      iconButton("more", "More for this account", (ev) => accountMenu(ev.currentTarget, acc))
    );
  }
  return head;
}

function renderStatus() {
  const accs = allAccounts();
  const total = accs.reduce((a, x) => a + (x.error ? 0 : x.unread || 0), 0);
  $("status").textContent = !ui.state ? "Checking…"
    : (total ? `${total} unread in all accounts` : "No unread mail") + (ui.state.checkedAt ? " · Updated " + MC.formatTime(ui.state.checkedAt, ui.opts.clock) : "");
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
  const from = el("span", "from", senderName(m));
  if (m.count > 1) from.append(el("span", "thread-count", String(m.count)));
  const who = el("span", "row-who");
  who.append(from);
  const unsub = m.unsub && !m.snoozeUntil ? unsubLink(acc, m, senderName(m), m.unsub, m.unsub.mid) : null;
  if (unsub) { who.append(unsub); row.classList.add("has-unsub"); }
  top.append(who);
  if (m.snoozeUntil) top.append(el("span", "snooze-until", "Until " + MC.formatFullDate(m.snoozeUntil, ui.opts.clock)));
  else top.append(el("span", "time", MC.formatTime(m.time, ui.opts.clock)));
  const line2 = el("div", "line2");
  line2.append(el("div", "subject", m.subject));
  if (m.snippet && ui.opts.showSnippet) line2.append(el("div", "snippet", m.snippet));
  row.append(top, line2);

  const quick = el("div", "quick");
  if (m.snoozeUntil) {
    quick.append(iconButton("snooze", "Unsnooze", () => unsnooze(acc, m)));
  } else {
    quick.append(
      iconButton("archive", "Archive (E)", () => act(acc, m, "archive")),
      iconButton("trash", "Delete (#)", () => act(acc, m, "trash")),
      iconButton("read", "Mark as read (Shift+I)", () => act(acc, m, "read")),
      iconButton("snooze", "Snooze (B)", (ev) => snoozeMenu(ev.currentTarget, acc, m)),
      iconButton("spam", "Report spam (!)", () => act(acc, m, "spam"))
    );
    row.append(iconButton(m.starred ? "star-fill" : "star", m.starred ? "Remove star (S)" : "Star (S)",
      () => act(acc, m, m.starred ? "unstar" : "star"), "row-star" + (m.starred ? " on" : "")));
  }
  row.append(quick);
  row.addEventListener("click", () => openMessage(acc, m));
  return row;
}

function markSelected() {
  for (const r of document.querySelectorAll(".row")) r.classList.toggle("selected", r.dataset.key === ui.selected);
}

function moveSelection(delta) {
  const rows = visibleRows();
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
  menu.setAttribute("role", "menu");
  menu.removeAttribute("aria-label");
  placeMenu(anchor, alignLeft);
  const first = menu.querySelector("button");
  if (first) first.focus();
}

function placeMenu(anchor, alignLeft) {
  const menu = $("menu");
  menu.hidden = false;
  const r = anchor.getBoundingClientRect();
  const w = menu.offsetWidth;
  const h = menu.offsetHeight;
  const left = alignLeft ? r.left : r.right - w;
  menu.style.left = Math.max(6, Math.min(window.innerWidth - w - 6, left)) + "px";
  menu.style.top = (r.bottom + 4 + h > window.innerHeight - 6 ? Math.max(6, r.top - h - 4) : r.bottom + 4) + "px";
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
  showMenu(anchor, [
    { label: "Mark all as read", hint: "Shift+A", run: () => markAllRead(acc) },
    { label: "Write an email", run: () => compose(acc) },
    "-",
    { label: "Open inbox in Gmail", run: () => openUrl(acc.inboxUrl) }
  ]);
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
  showMenu(anchor, [
    { head: "Density" },
    { label: "Comfortable", checked: o.density === "comfortable", run: () => set({ density: "comfortable" }) },
    { label: "Compact", checked: o.density === "compact", run: () => set({ density: "compact" }) },
    { label: "Show previews", checked: o.showSnippet, run: () => set({ showSnippet: !o.showSnippet }) },
    "-",
    { head: "When the popup opens" },
    { label: "Show one account", checked: o.popupView === "single", run: () => { set({ popupView: "single" }); if (!ui.view.accountId) switchView(pickStartView(""), ""); } },
    { label: "Show all accounts together", checked: o.popupView === "all", run: () => { set({ popupView: "all" }); switchView("", ""); } },
    "-",
    { head: "Appearance" },
    { label: "Same as system", checked: o.theme === "system", run: () => set({ theme: "system" }) },
    { label: "Light", checked: o.theme === "light", run: () => set({ theme: "light" }) },
    { label: "Dark", checked: o.theme === "dark", run: () => set({ theme: "dark" }) },
    "-",
    { label: "Keyboard shortcuts", hint: "?", run: showHelp }
  ]);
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
    const t = MC.snoozeTime(c);
    const d = new Date(t);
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

const REMOVES = new Set(["read", "archive", "trash", "spam"]);
const DONE = { read: "Marked as read", unread: "Marked as unread", archive: "Archived", trash: "Moved to Trash", spam: "Reported as spam", star: "Starred", unstar: "Star removed" };
/* What puts an action back. No-setup accounts can only undo read and stars:
   Gmail's own page requests for the rest are not documented. */
const UNDO = { archive: "inbox", trash: "untrash", spam: "unspam", read: "unread", star: "unstar", unstar: "star" };

function undoFor(acc, action) {
  const back = UNDO[action];
  if (!back) return "";
  if (acc.mode !== "api" && !["unread", "star", "unstar"].includes(back)) return "";
  return back;
}

function nextAfter(key) {
  const rows = visibleRows();
  const i = rows.findIndex((r) => r.m.key === key);
  return rows[i + 1] || rows[i - 1] || null;
}

async function afterRemoval(m, next) {
  const wasOpen = ui.open && ui.open.key === m.key;
  if (ui.selected === m.key) ui.selected = next ? next.m.key : "";
  if (wasOpen) {
    if (ui.opts.autoAdvance === "next" && next) {
      const fresh = findRow(next.m.key);
      if (fresh) { openMessage(fresh.acc, fresh.m); return; }
    }
    closeReader();
  }
}

async function act(acc, m, action, quiet) {
  const row = document.querySelector(`.row[data-key="${CSS.escape(m.key)}"]`);
  if (row) row.classList.add("busy");
  const next = nextAfter(m.key);
  let res;
  try {
    res = await send({ type: "action", accountId: acc.id, ids: [m.id], action, label: ui.view.accountId === acc.id ? ui.view.label : "" });
  } catch (e) {
    res = { ok: false, error: "Something went wrong." };
  }
  if (!res || !res.ok) {
    if (row) row.classList.remove("busy");
    failToast(res, m.url, quiet);
    return false;
  }
  if (ui.labelData && ui.labelData.id === acc.id) {
    if (REMOVES.has(action)) {
      ui.labelData.messages = ui.labelData.messages.filter((x) => x.id !== m.id);
      ui.labelData.unread = Math.max(0, ui.labelData.unread - 1);
      ui.labelSeq++;
      refillLabel();
    } else if (action === "star" || action === "unstar") {
      ui.labelData.messages.forEach((x) => { if (x.id === m.id) x.starred = action === "star"; });
    }
  }
  const back = undoFor(acc, action);
  if (!quiet) toast(DONE[action] || "Done", false, back ? { run: () => undoAction(acc, m, back) } : null);
  await reloadState(true);
  /* Mark as read while reading keeps the email open. */
  const removed = REMOVES.has(action) && !(action === "read" && ui.open && ui.open.key === m.key);
  if (removed) await afterRemoval(m, next);
  else if (ui.open && ui.open.key === m.key && (action === "star" || action === "unstar")) {
    ui.open.m.starred = action === "star";
    setStarButton(action === "star");
  }
  if (ui.mode === "list") renderList();
  return true;
}

async function undoAction(acc, m, back) {
  const res = await send({ type: "action", accountId: acc.id, ids: [m.id], action: back }).catch(() => null);
  if (!res || !res.ok) { toast((res && res.error) || "Could not undo.", true); return; }
  toast("Action undone");
  await checkNow();
  if (ui.labelData) switchView(ui.view.accountId, ui.view.label);
}

async function snooze(acc, m, until) {
  const next = nextAfter(m.key);
  const res = await send({ type: "snooze", accountId: acc.id, id: m.id, until }).catch(() => null);
  if (!res || !res.ok) { toast((res && res.error) || "Could not snooze.", true); return; }
  if (ui.labelData && ui.labelData.id === acc.id && ui.labelData.messages.some((x) => x.id === m.id)) {
    ui.labelData.messages = ui.labelData.messages.filter((x) => x.id !== m.id);
    ui.labelData.unread = Math.max(0, ui.labelData.unread - 1);
    ui.labelSeq++;
    refillLabel();
  }
  toast("Snoozed until " + MC.formatFullDate(until, ui.opts.clock), false, { run: () => unsnooze(acc, m, true) });
  await loadSnoozed();
  await reloadState(true);
  await afterRemoval(m, next);
  if (ui.mode === "list") renderAll();
}

async function unsnooze(acc, m, fromUndo) {
  await send({ type: "unsnooze", accountId: acc.id, id: m.id }).catch(() => null);
  await loadSnoozed();
  await reloadState(true);
  toast(fromUndo ? "Snooze undone" : "Back in your inbox");
  if (ui.open && ui.open.key === m.key) closeReader(true);
  renderAll();
}

async function markAllRead(acc) {
  const res = await send({ type: "markAllRead", accountId: acc.id });
  if (res && res.ok) { toast("All marked as read"); await reloadState(); } else failToast(res, acc.inboxUrl);
}

/* ---------- reading ---------- */

async function openMessage(acc, m) {
  ui.open = { accId: acc.id, id: m.id, key: m.key, m };
  ui.selected = m.key;
  ui.thread = null;
  ui.shownIndex = -1;
  ui.loadImages = ui.opts.alwaysLoadImages;
  setMode("read");
  setStarButton(!!m.starred);
  updatePosition();
  const body = $("read-body");
  body.replaceChildren(readHeader(acc, m, null), el("div", "loading", "Loading…"));

  const res = await send({ type: "read", accountId: acc.id, id: m.id }).catch(() => null);
  if (!ui.open || ui.open.key !== m.key) return;  /* user moved on */
  if (!res || !res.ok) {
    body.replaceChildren(readHeader(acc, m, null), fallbackBody(acc, m, (res && res.error) || "Could not load this email here."), quickReply(acc, m));
    return;
  }
  ui.thread = res;
  if (res.kind === "api") {
    const msgs = res.messages || [];
    const firstUnread = msgs.findIndex((x) => x.unread);
    ui.shownIndex = firstUnread >= 0 ? firstUnread : msgs.length - 1;
  }
  renderReader();
  if (ui.opts.markReadOnOpen && !m.snoozeUntil) act(acc, m, "read", true);
}

function setMode(mode) {
  ui.mode = mode;
  const reading = mode !== "list";
  $("pane-read").hidden = !reading;
  $("pane-list").hidden = reading;
  document.body.classList.toggle("reading", reading);
  for (const id of ["r-archive", "r-spam", "r-trash", "r-unread", "r-snooze", "r-star", "r-listen", "r-open", "r-prev", "r-next", "r-pos"]) {
    $(id).hidden = mode === "compose";
  }
  for (const s of document.querySelectorAll(".read-tools .sep")) s.hidden = mode === "compose";
}

function updatePosition() {
  const rows = visibleRows();
  const i = ui.open ? rows.findIndex((r) => r.m.key === ui.open.key) : -1;
  $("r-pos").textContent = i >= 0 ? `${i + 1} of ${rows.length}` : "";
  $("r-prev").disabled = i <= 0;
  $("r-next").disabled = i < 0 || i >= rows.length - 1;
}

function currentAcc() {
  return ui.open ? accById(ui.open.accId) : null;
}

function currentMsgSummary() {
  return ui.open ? ui.open.m : null;
}

/* The subject of an open email is a link to that same email in Gmail, as in
   Checker Plus. Click, Enter or Space opens it and closes the popup;
   middle-click or Ctrl/Cmd+click opens it in a background tab. */
function subjectLink(text, url) {
  const safe = MC.safeMailUrl(url);
  if (!safe) return document.createTextNode(text);
  const a = el("a", "read-subject-link");
  a.href = safe;
  a.title = "Open in Gmail";
  a.append(el("span", "read-subject-text", text), el("i", "i-open"));
  const go = (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    openUrl(safe, ev.button === 1 || ev.ctrlKey || ev.metaKey || ev.shiftKey);
  };
  a.addEventListener("click", go);
  a.addEventListener("auxclick", (ev) => { if (ev.button === 1) go(ev); });
  a.addEventListener("keydown", (ev) => { if (ev.key === " ") go(ev); });
  return a;
}

function readHeader(acc, m, detail, unsub) {
  const h = el("div", "read-head");
  const subject = el("h2", "read-subject");
  subject.append(subjectLink((detail && detail.subject) || m.subject, m.url));
  const tag = el("span", "read-acct");
  const dot = el("span", "dot");
  dot.style.background = colorOf(acc);
  tag.append(dot, document.createTextNode(acc.email));
  subject.append(tag);
  const meta = el("div", "read-meta");
  const name = (detail && detail.from) || m.from;
  const who = el("div", "read-who");
  const line = el("div", "read-from");
  line.append(el("span", "read-name", name));
  const addr = (detail && detail.fromEmail) || m.fromEmail;
  if (addr) line.append(el("span", "read-addr", "<" + addr + ">"));
  const u = unsubLink(acc, m, name, unsub, (detail && detail.id) || m.id);
  if (u) line.append(u);
  who.append(line);
  if (detail && detail.to) who.append(el("div", "read-to", "to " + detail.to + (detail.cc ? ", cc " + detail.cc : "")));
  meta.append(avatar(name, MC.senderColor(addr || name)), who, el("span", "read-date", MC.formatFullDate((detail && detail.time) || m.time, ui.opts.clock)));
  h.append(subject, meta);
  return h;
}

function fallbackBody(acc, m, error) {
  const box = el("div", "fallback");
  box.append(el("p", "muted", error));
  if (m.snippet) box.append(el("p", "fallback-snippet", m.snippet));
  const b = el("button", "push", "Open in Gmail");
  b.type = "button";
  b.addEventListener("click", () => openUrl(m.url));
  box.append(b);
  return box;
}

function renderReader() {
  const acc = currentAcc();
  const m = currentMsgSummary();
  const body = $("read-body");
  const t = ui.thread;
  if (!acc || !t || !m) return;
  const parts = [];
  let detail = null;
  let source;

  if (t.kind === "api") {
    const msgs = t.messages || [];
    detail = msgs[ui.shownIndex] || msgs[msgs.length - 1];
    parts.push(readHeader(acc, m, detail, detail && !detail.spam && unsubFor(t, ui.shownIndex, detail.unsub, detail.html)));
    if (msgs.length > 1) {
      const list = el("div", "thread-list");
      msgs.forEach((x, i) => {
        const item = el("button", "thread-item" + (i === ui.shownIndex ? " current" : ""));
        item.type = "button";
        item.append(el("span", "ti-from", x.from), el("span", "ti-snip", MC.cleanText(x.text || "", 140)),
          el("span", "ti-date", MC.formatTime(x.time, ui.opts.clock)));
        item.addEventListener("click", () => { ui.shownIndex = i; renderReader(); });
        list.append(item);
      });
      parts.push(list);
    }
    source = detail && detail.html ? Sanitize.html(detail.html, { loadImages: ui.loadImages })
      : Sanitize.text(detail ? detail.text : "");
  } else {
    parts.push(readHeader(acc, m, null, unsubFor(t, "pt", null, t.html)));
    source = Sanitize.html(t.html, { loadImages: ui.loadImages });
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

  if (detail && detail.attachments && detail.attachments.length) {
    const att = el("div", "attachments");
    att.append(el("span", "att-title", `${detail.attachments.length} attachment${detail.attachments.length === 1 ? "" : "s"}`));
    for (const a of detail.attachments) {
      const row = el("button", "att");
      row.type = "button";
      row.title = "Open in Gmail to download";
      row.append(el("span", "att-name", a.name), el("span", "att-size", fmtSize(a.size)));
      row.addEventListener("click", () => openUrl(m.url));
      att.append(row);
    }
    parts.push(att);
  }
  parts.push(quickReply(acc, m));
  body.replaceChildren(...parts);
}

/* ---------- unsubscribe ---------- */

/* The List-Unsubscribe header when Gmail gave us one (Google sign-in),
   else an "Unsubscribe" link found in the email itself. Worked out once per
   message. The HTML is parsed inert (DOMParser runs nothing). */
function unsubFor(thread, key, fromHeader, html) {
  thread.unsubCache = thread.unsubCache || {};
  if (!(key in thread.unsubCache)) {
    let u = fromHeader && (fromHeader.https || fromHeader.mailto) ? fromHeader : null;
    if (!u && html) {
      try { u = MC.findUnsubscribeLink(new DOMParser().parseFromString(String(html).slice(0, 2 * 1024 * 1024), "text/html")); } catch (e) { u = null; }
    }
    thread.unsubCache[key] = u;
  }
  return thread.unsubCache[key];
}

/* The blue "Unsubscribe" after a sender's name, as in Gmail's own
   list, or what became of it. mid is the message the offer came from. */
function unsubLink(acc, m, name, unsub, mid) {
  const way = MC.unsubWay(acc.mode, unsub);
  if (!way) return null;
  const key = acc.id + "|" + mid;
  const node = el("span", "unsub");
  node.dataset.unsub = key;
  /* also once the link has turned into text: a double click must not open the email */
  node.addEventListener("click", (ev) => ev.stopPropagation());
  node._draw = () => {
    if (ui.unsubDone.has(key)) { node.replaceChildren(el("span", "unsub-note", "Unsubscribe sent")); return; }
    if (ui.unsubPending.has(key)) { node.replaceChildren(el("span", "unsub-note", "Unsubscribing…")); return; }
    const b = el("button", "unsub-link", "Unsubscribe");
    b.type = "button";
    b.setAttribute("aria-label", "Unsubscribe from " + name);
    b.title = way === "post" ? "Ask " + new URL(unsub.https).hostname + " to stop these emails"
      : way === "mail" ? "Send an unsubscribe email to " + unsub.mailto.to
      : way === "web" ? "Open " + new URL(unsub.https).hostname + " in a new tab to unsubscribe"
      : "Open a filled-in unsubscribe email in Gmail";
    b.addEventListener("click", (ev) => { ev.stopPropagation(); doUnsubscribe(acc, m, name, unsub, way, mid); });
    node.replaceChildren(b);
  };
  node._draw();
  return node;
}

function drawUnsub(key) {
  for (const n of document.querySelectorAll("[data-unsub]")) if (n.dataset.unsub === key) n._draw();
}

async function doUnsubscribe(acc, m, name, unsub, way, mid) {
  const key = acc.id + "|" + mid;
  const waits = way === "post" || way === "mail";
  if (waits) {
    if (ui.unsubPending.has(key)) return;
    ui.unsubPending.add(key);
    drawUnsub(key);
  }
  const target = { https: unsub.https || "", mailto: unsub.mailto || null };
  const res = await send({ type: "unsubscribe", accountId: acc.id, mid, name, how: way, target }).catch(() => null);
  if (!res || !res.ok) {
    ui.unsubPending.delete(key);
    drawUnsub(key);
    toast((res && res.error) || "Could not unsubscribe.", true);
    return;
  }
  const spam = { label: "Report spam", run: () => act(acc, m, "spam") };
  if (way === "compose") { if (!isSidebar) window.close(); return; }
  if (way === "web") { toast("Opened the sender's page in a new tab. Finish there.", false, spam); return; }
  if (res.done) { ui.unsubPending.delete(key); ui.unsubDone.add(key); drawUnsub(key); return; }
  followUnsub(key, name, spam, unsub.https && (() => send({ type: "unsubscribe", accountId: acc.id, mid, how: "web", target })));
}

/* Undo while the background waits, then the outcome. Also used when the popup
   is opened again during the wait (then without Report spam and the page). */
async function followUnsub(key, name, spam, openPage) {
  const undo = { run: async () => {
    const r = await send({ type: "unsubUndo", key }).catch(() => null);
    toast(r && r.ok ? "Not unsubscribed" : "Too late to undo, the request is already sent.", !(r && r.ok));
  } };
  toast("Unsubscribing from " + name, false, undo);
  const res = await send({ type: "unsubResult", key }).catch(() => null);
  ui.unsubPending.delete(key);
  if (res && res.ok) ui.unsubDone.add(key);
  drawUnsub(key);
  if (res && res.cancelled) return;
  if (!res || !res.ok) {
    toast((res && res.error) || "Could not unsubscribe.", true, res && res.page && openPage ? { label: "Open their page", run: openPage } : null);
    return;
  }
  /* Don't take away the Undo of something done meanwhile. */
  if (!ui.undo || ui.undo === undo) toast("Unsubscribe request sent", false, spam);
}

async function loadUnsub() {
  const r = await send({ type: "unsubState" }).catch(() => null);
  if (!r) return;
  ui.unsubDone = new Set(r.done);
  ui.unsubPending = new Set(r.pending.map((p) => p.key));
  for (const p of r.pending) followUnsub(p.key, p.name || "this sender", null, null);
}

function fmtSize(n) {
  if (!n) return "";
  if (n < 1024) return n + " B";
  if (n < 1048576) return Math.round(n / 1024) + " KB";
  return (n / 1048576).toFixed(1) + " MB";
}

function closeReader(silent) {
  ui.open = null;
  ui.thread = null;
  send({ type: "stopSpeaking" }).catch(() => {});
  setMode("list");
  if (silent) return;
  renderAll();
  const node = ui.selected && document.querySelector(`.row[data-key="${CSS.escape(ui.selected)}"]`);
  if (node) node.scrollIntoView({ block: "nearest" });
  $("list").focus();
}

function setStarButton(on) {
  const b = $("r-star");
  b.replaceChildren(el("i", on ? "i-star-fill" : "i-star"));
  b.title = on ? "Remove star (S)" : "Star (S)";
  b.classList.toggle("on", on);
}

function readerAction(action) {
  const acc = currentAcc();
  const m = currentMsgSummary();
  if (!acc || !m) return;
  if (action === "star") action = m.starred ? "unstar" : "star";
  act(acc, m, action);
}

function listen() {
  const t = ui.thread;
  const m = currentMsgSummary();
  if (!m) return;
  let text = `Email from ${m.from}. ${m.subject}. `;
  if (t && t.kind === "api") {
    const d = (t.messages || [])[ui.shownIndex];
    if (d) text += d.text || htmlToText(d.html);
  } else if (t && t.html) {
    text += htmlToText(t.html);
  } else {
    text += m.snippet || "";
  }
  send({ type: "speak", text: text.slice(0, 20000) });
  toast("Reading aloud. Press Esc to stop.");
}

function htmlToText(html) {
  const doc = new DOMParser().parseFromString(String(html || ""), "text/html");
  doc.querySelectorAll("script,style,head,title").forEach((n) => n.remove());
  return MC.cleanText(doc.body ? doc.body.textContent : "", 20000);
}

/* ---------- replies ---------- */

function apiAccounts() {
  return allAccounts().filter((a) => a.service === "gmail" && a.mode === "api" && !a.error);
}

function currentDetail() {
  if (!ui.thread || ui.thread.kind !== "api") return null;
  const msgs = ui.thread.messages || [];
  return msgs[ui.shownIndex] || msgs[msgs.length - 1] || null;
}

/* Recipients, subject and threading headers for a reply to one message. */
function replyFields(acc, d, all) {
  const rt = (/<([^<>]+)>/.exec(d.replyTo || "") || [])[1] || d.replyTo;
  const to = (rt || d.fromEmail || "").trim().toLowerCase();
  let cc = "";
  if (all) {
    const me = acc.email;
    const others = [d.to, d.cc].join(",").split(",").map((s) => s.trim().toLowerCase())
      .map((s) => (/<([^<>]+)>/.exec(s) || [])[1] || s)
      .filter((s) => s && s !== me && s !== to);
    cc = [...new Set(others)].join(", ");
  }
  const quoted = (d.text || htmlToText(d.html)).split("\n").slice(0, 200).map((l) => "> " + l).join("\n");
  return {
    to, cc,
    subject: /^re:/i.test(d.subject) ? d.subject : "Re: " + d.subject,
    threadId: ui.open ? ui.open.id : "",
    inReplyTo: d.messageId || "",
    references: [d.references, d.messageId].filter(Boolean).join(" "),
    quote: `On ${MC.formatFullDate(d.time, ui.opts.clock)}, ${d.from} wrote:\n` + quoted
  };
}

function quickReply(acc, m) {
  const box = el("div", "quick-reply");
  const d = currentDetail();
  if (acc.mode !== "api" || !d) {
    /* No-setup accounts reply in Gmail itself. */
    const row = el("div", "qr-web");
    const r = el("button", "push");
    r.type = "button";
    r.append(el("i", "i-reply"), document.createTextNode("Reply in Gmail"));
    r.addEventListener("click", () => openUrl(m.url));
    row.append(r);
    if (acc.mode !== "api") {
      const hint = el("span", "muted qr-hint", "To reply here, add this account under Google sign-in in Settings.");
      row.append(hint);
    }
    box.append(row);
    return box;
  }
  const wrap = el("div", "qr-box");
  const toLine = el("div", "qr-to");
  const text = el("textarea", "qr-text");
  text.id = "qr-text";
  text.placeholder = `Reply to ${d.from}…`;
  text.setAttribute("aria-label", "Quick reply");
  const buttons = el("div", "qr-buttons");
  const sendBtn = el("button", "push primary", "Send");
  sendBtn.type = "button";
  sendBtn.title = "Send (Ctrl+Enter)";
  const sendArchive = el("button", "push", "Send and archive");
  sendArchive.type = "button";
  const allLabel = el("label");
  const allBox = document.createElement("input");
  allBox.type = "checkbox";
  allBox.id = "qr-all";
  allLabel.append(allBox, document.createTextNode("Reply all"));
  const msg = el("span", "c-msg");
  const full = iconButton("expand", "Open the full editor", () => reply(allBox.checked, text.value));
  buttons.append(sendBtn, sendArchive, allLabel, msg, el("span", "grow"), full);
  wrap.append(toLine, text, buttons);
  box.append(wrap);

  const showTo = () => {
    const f = replyFields(acc, d, allBox.checked);
    toLine.textContent = "To " + f.to + (f.cc ? ", cc " + f.cc : "");
  };
  allBox.addEventListener("change", showTo);
  const activate = () => { if (!box.classList.contains("active")) { box.classList.add("active"); showTo(); } };
  text.addEventListener("focus", activate);
  text.addEventListener("input", activate);
  text.addEventListener("click", activate);
  text.addEventListener("blur", () => {
    setTimeout(() => { if (!text.value.trim() && !box.contains(document.activeElement)) box.classList.remove("active"); }, 150);
  });

  const doSend = async (thenAction) => {
    if (!text.value.trim()) { msg.textContent = "Write something first."; text.focus(); return; }
    const f = replyFields(acc, d, allBox.checked);
    const sig = signature(acc.email);
    sendBtn.disabled = true;
    sendArchive.disabled = true;
    msg.textContent = "Sending…";
    const res = await send({
      type: "send", accountId: acc.id,
      draft: { to: f.to, cc: f.cc, subject: f.subject, body: text.value + (sig ? "\n\n" + sig : "") + "\n\n" + f.quote,
        threadId: f.threadId, inReplyTo: f.inReplyTo, references: f.references, thenAction }
    }).catch(() => null);
    sendBtn.disabled = false;
    sendArchive.disabled = false;
    if (res && res.ok) {
      text.value = "";
      msg.textContent = "";
      text.blur();
      box.classList.remove("active");
      if (thenAction === "archive") {
        const next = nextAfter(m.key);
        toast("Sent and archived");
        await reloadState(true);
        await afterRemoval(m, next);
      } else {
        toast("Sent");
      }
    } else {
      msg.textContent = (res && res.error) || "Could not send.";
    }
  };
  sendBtn.addEventListener("click", () => doSend(""));
  sendArchive.addEventListener("click", () => doSend("archive"));
  text.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); doSend(""); }
  });
  return box;
}

/* ---------- full composer ---------- */

function compose(acc, replyTo, all, startText) {
  const senders = apiAccounts();
  const target = acc && acc.mode === "api" ? acc : senders[0];
  if (!target) {
    /* No Google sign-in account: use Gmail's own compose window. */
    const web = acc && acc.mode === "web" ? acc : allAccounts().find((a) => a.mode === "web" && !a.error);
    if (replyTo) { openUrl(replyTo.url); return; }
    openUrl(web ? `https://mail.google.com/mail/u/${web.index}/?view=cm&fs=1` : "https://mail.google.com/mail/?view=cm&fs=1");
    return;
  }
  const returnTo = ui.open && ui.thread ? "read" : "list";
  setMode("compose");

  const form = el("form", "composer");
  form.autocomplete = "off";
  const field = (label, input) => {
    const row = el("label", "c-row");
    row.append(el("span", "c-label", label), input);
    return row;
  };
  const from = el("select", "c-input");
  for (const a of senders) {
    const o = el("option", "", a.email);
    o.value = a.id;
    from.append(o);
  }
  from.value = target.id;
  if (replyTo) from.disabled = true;
  const to = el("input", "c-input");
  to.type = "text";
  to.spellcheck = false;
  const cc = el("input", "c-input");
  cc.type = "text";
  cc.spellcheck = false;
  const subject = el("input", "c-input");
  subject.type = "text";
  subject.maxLength = 300;
  const text = el("textarea", "c-body");
  text.rows = 12;

  let f = null;
  if (replyTo && replyTo.detail) {
    f = replyFields(target, replyTo.detail, all);
    to.value = f.to;
    cc.value = f.cc;
    subject.value = f.subject;
    text.value = (startText || "") + "\n\n" + signature(target.email) + "\n\n" + f.quote;
  } else {
    text.value = "\n\n" + signature(target.email);
  }
  from.addEventListener("change", () => { /* signature follows the sender only for new emails */
    if (!replyTo) {
      const a = senders.find((s) => s.id === from.value);
      if (a) text.value = "\n\n" + signature(a.email);
    }
  });

  const buttons = el("div", "c-buttons");
  const sendBtn = el("button", "push primary", "Send");
  sendBtn.type = "submit";
  sendBtn.title = "Send (Ctrl+Enter)";
  buttons.append(sendBtn);
  let thenAction = "";
  if (replyTo) {
    const sa = el("button", "push", "Send and archive");
    sa.type = "button";
    sa.addEventListener("click", () => { thenAction = "archive"; form.requestSubmit(); });
    buttons.append(sa);
  }
  const cancel = el("button", "push", "Discard");
  cancel.type = "button";
  cancel.addEventListener("click", () => {
    if (returnTo === "read" && ui.open && ui.thread) { setMode("read"); renderReader(); } else closeReader();
  });
  buttons.append(cancel);
  const msg = el("span", "c-msg");
  buttons.append(msg);

  form.append(field("From", from), field("To", to), field("Cc", cc), field("Subject", subject), text, buttons);
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    sendBtn.disabled = true;
    msg.textContent = "Sending…";
    const res = await send({
      type: "send",
      accountId: from.value,
      draft: { to: to.value, cc: cc.value, subject: subject.value, body: text.value,
        threadId: f ? f.threadId : "", inReplyTo: f ? f.inReplyTo : "", references: f ? f.references : "", thenAction }
    }).catch(() => null);
    sendBtn.disabled = false;
    thenAction = "";
    if (res && res.ok) {
      toast("Sent");
      await reloadState(true);
      closeReader();
    } else {
      msg.textContent = (res && res.error) || "Could not send.";
    }
  });
  form.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); form.requestSubmit(); }
  });

  const head = el("div", "read-head");
  head.append(el("h2", "read-subject", replyTo ? (all ? "Reply all" : "Reply") : "New email"));
  $("read-body").replaceChildren(head, form);
  (replyTo ? text : to).focus();
  if (replyTo) text.setSelectionRange((startText || "").length, (startText || "").length);
}

function signature(email) {
  const s = ui.opts.signatures[email];
  return s ? "-- \n" + s : "";
}

function reply(all, startText) {
  const acc = currentAcc();
  const m = currentMsgSummary();
  if (!acc || !m) return;
  const d = currentDetail();
  if (acc.mode !== "api" || !d) { openUrl(m.url); return; }
  compose(acc, { detail: d, url: m.url }, all, startText);
}

function focusQuickReply(all) {
  const t = $("qr-text");
  if (!t) { reply(all); return; }
  const box = $("qr-all");
  if (box && box.checked !== all) { box.checked = all; box.dispatchEvent(new Event("change")); }
  t.focus();
}

/* ---------- keyboard ---------- */

const SHORTCUTS = [
  ["J  ↓", "Next email"], ["K  ↑", "Previous email"], ["Enter  O", "Open email"],
  ["Esc  U", "Back to the list"], ["E", "Archive"], ["#  Del", "Delete"], ["!", "Report spam"],
  ["B", "Snooze"], ["S", "Star or remove star"], ["Shift+I", "Mark as read"], ["Shift+U", "Mark as unread"],
  ["Z", "Undo"], ["R", "Quick reply"], ["A", "Reply all"], ["Ctrl+Enter", "Send"], ["C", "New email"],
  ["L", "Listen"], ["V", "Open in Gmail"], ["1 – 9", "Show one account"], ["0", "All inboxes"],
  ["Shift+A", "Mark all as read"], ["/", "Search"], ["G", "Check now"], ["?", "This list"]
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
    const m = currentMsgSummary();
    if (acc && m) return { acc, m };
  }
  return findRow(ui.selected);
}

function backFromCompose() {
  if (ui.open && ui.thread) { setMode("read"); renderReader(); } else closeReader();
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
    if (typing && ev.target.id === "qr-text") { ev.target.blur(); return; }
    if (ui.mode === "compose") { ev.preventDefault(); backFromCompose(); return; }
    if (ui.mode !== "list") { ev.preventDefault(); closeReader(); }
    return;
  }
  if (ev.target && ev.target.classList && (ev.target.classList.contains("unsub-link") || ev.target.classList.contains("link-row")) && (ev.key === "Enter" || ev.key === " ")) return;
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
  if (typing || ev.ctrlKey || ev.metaKey || ev.altKey || ui.mode === "compose") return;
  if (!$("help").hidden) return;
  const t = target();
  const k = ev.key;
  let handled = true;
  switch (k) {
    case "j": case "ArrowDown": moveSelection(1); break;
    case "k": case "ArrowUp": moveSelection(-1); break;
    case "Enter": case "o": if (t && ui.mode === "list") openMessage(t.acc, t.m); else handled = false; break;
    case "u": if (ui.mode !== "list") closeReader(); break;
    case "e": if (t) act(t.acc, t.m, "archive"); break;
    case "#": case "Delete": if (t) act(t.acc, t.m, "trash"); break;
    case "!": if (t) act(t.acc, t.m, "spam"); break;
    case "b": if (t && !t.m.snoozeUntil) {
      const anchor = ui.open ? $("r-snooze") : document.querySelector(`.row[data-key="${CSS.escape(t.m.key)}"] .time`) || $("btn-view");
      snoozeMenu(anchor, t.acc, t.m);
    } break;
    case "s": if (t) act(t.acc, t.m, t.m.starred ? "unstar" : "star"); break;
    case "I": if (t) act(t.acc, t.m, "read"); break;
    case "U": if (t) act(t.acc, t.m, "unread"); break;
    case "z": if (ui.undo && !ui.undo.label) { const u = ui.undo; ui.undo = null; $("toast").hidden = true; u.run(); } break;
    case "r": if (ui.open) focusQuickReply(false); break;
    case "a": if (ui.open) focusQuickReply(true); break;
    case "A": if (t) markAllRead(t.acc); break;
    case "c": compose(t ? t.acc : null); break;
    case "l": if (ui.open) listen(); break;
    case "v": if (t) openUrl(t.m.url); break;
    case "/": openSearch(); break;
    case "g": checkNow(); break;
    case "?": showHelp(); break;
    case "0": switchView("", ""); break;
    default:
      if (/^[1-9]$/.test(k)) {
        const accs = realAccounts();
        const a = accs[Number(k) - 1];
        if (a) switchView(a.id, "");
      } else handled = false;
  }
  if (handled) ev.preventDefault();
});

/* ---------- loading ---------- */

async function reloadState(noRender) {
  ui.state = await send({ type: "getState" });
  if (ui.view.accountId && ui.view.accountId !== "snoozed" && !accById(ui.view.accountId)) ui.view = { accountId: "", label: "" };
  if (ui.view.accountId === "snoozed") await loadSnoozed();
  if (!noRender || ui.mode === "list") renderAll();
  else renderTopbar();
  if (ui.mode === "read") updatePosition();
}

async function checkNow() {
  $("btn-refresh").disabled = true;
  $("btn-refresh").classList.add("spin");
  $("status").textContent = "Checking…";
  try {
    ui.state = await send({ type: "check" });
    if (ui.mode === "list" && !ui.view.label) renderAll(); else renderTopbar();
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
$("btn-label").addEventListener("click", (ev) => showMenu(ev.currentTarget, labelMenuItems(), true));
$("btn-refresh").addEventListener("click", checkNow);
$("btn-compose").addEventListener("click", () => compose(ui.open ? currentAcc() : ui.view.accountId ? accById(ui.view.accountId) : null));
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
$("r-back").addEventListener("click", () => { if (ui.mode === "compose") backFromCompose(); else closeReader(); });
$("r-archive").addEventListener("click", () => readerAction("archive"));
$("r-trash").addEventListener("click", () => readerAction("trash"));
$("r-spam").addEventListener("click", () => readerAction("spam"));
$("r-unread").addEventListener("click", () => readerAction("unread"));
$("r-star").addEventListener("click", () => readerAction("star"));
$("r-snooze").addEventListener("click", (ev) => {
  const acc = currentAcc();
  const m = currentMsgSummary();
  if (acc && m && !m.snoozeUntil) snoozeMenu(ev.currentTarget, acc, m);
});
$("r-listen").addEventListener("click", listen);
$("r-open").addEventListener("click", () => { const m = currentMsgSummary(); if (m) openUrl(m.url); });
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
    if (ui.mode === "list" && !ui.view.label) renderAll(); else renderTopbar();
    if (ui.mode === "read") updatePosition();
  }
});

(async function init() {
  ui.opts = await MC.getOptions();
  applyLook();
  await send({ type: "opened" }).catch(() => {});
  ui.state = await send({ type: "getState" });
  const { lastAccount, foldedAccounts } = await browser.storage.local.get(["lastAccount", "foldedAccounts"]).catch(() => ({}));
  if (Array.isArray(foldedAccounts)) ui.folded = new Set(foldedAccounts.filter((x) => typeof x === "string"));
  ui.view = { accountId: pickStartView(typeof lastAccount === "string" ? lastAccount : ""), label: "" };
  await Promise.all([loadSnoozed(), loadUnsub()]);
  renderAll();
  refreshDnd();
  send({ type: "ack" }).catch(() => {});
  if (!ui.state || Date.now() - ui.state.checkedAt > 60000) checkNow();
  $("list").focus();
})();
