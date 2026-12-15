"use strict";
/* global MC */

const ORIGINS = ["https://mail.google.com/*", "https://passport.abv.bg/*", "https://apis.abv.bg/*",
  "https://home.abv.bg/*", "https://nm.abv.bg/*"];
const $ = (id) => document.getElementById(id);
const send = (msg) => browser.runtime.sendMessage(msg);

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined && text !== null) e.textContent = text;
  return e;
}

let opts = MC.DEFAULT_OPTIONS;

/* ---------- simple options: every element with data-opt ---------- */

function readInput(node) {
  if (node.type === "checkbox") return node.checked;
  if (node.dataset.type === "num") return Number(node.value);
  return node.value;
}

function writeInput(node, value) {
  if (node.type === "checkbox") node.checked = !!value;
  else {
    node.value = String(value);
    if (node.tagName === "SELECT" && node.value !== String(value) && node.options.length) {
      /* stored value not in the list (for example after an import): add it so it is shown truthfully */
      const o = el("option", "", String(value));
      o.value = String(value);
      node.append(o);
      node.value = String(value);
    }
  }
}

function showTheme() {
  document.documentElement.dataset.theme = opts.theme;
  for (const b of document.querySelectorAll("[data-theme-set]")) b.setAttribute("aria-pressed", String(b.dataset.themeSet === opts.theme));
}

async function loadOptions() {
  opts = await MC.getOptions();
  MC.shareClientIdToSync().catch(() => {});
  showTheme();
  for (const node of document.querySelectorAll("[data-opt]")) writeInput(node, opts[node.dataset.opt]);
  $("client-id").value = opts.apiClientId;
  const { clientIdFromSync } = await browser.storage.local.get("clientIdFromSync");
  $("client-synced").hidden = !(clientIdFromSync && opts.apiClientId);
  renderDays();
  $("custom-row").hidden = opts.sound !== "custom";
}

async function save(patch) {
  await MC.setOptions(patch);
  opts = await MC.getOptions();
  showTheme();
}

for (const b of document.querySelectorAll("[data-theme-set]")) {
  b.addEventListener("click", () => save({ theme: b.dataset.themeSet }));
}

/* ---------- categories: one visible at a time, always opens on Accounts ---------- */

function showCategory(cat) {
  for (const sec of document.querySelectorAll("[data-section]")) sec.hidden = sec.dataset.section !== cat;
  for (const b of document.querySelectorAll("[data-cat]")) {
    if (b.dataset.cat === cat) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
  }
  window.scrollTo(0, 0);
}
for (const b of document.querySelectorAll("[data-cat]")) b.addEventListener("click", () => showCategory(b.dataset.cat));
showCategory("accounts");

/* ---------- account list rows ---------- */

let knownAccounts = [];
async function loadKnownAccounts() {
  const state = await send({ type: "getState" });
  knownAccounts = ((state && state.accounts) || []).filter((a) => a.id !== "gmail:signed-out");
  return state;
}

function dotColor(email) {
  const i = knownAccounts.findIndex((a) => a.email === email);
  return MC.accountColor(opts, email, i < 0 ? knownAccounts.length : i);
}

function acctRow(email, kind) {
  const row = el("div", "acct-row");
  const dot = el("span", "dot");
  dot.style.background = dotColor(email);
  const who = el("span", "who");
  who.append(el("span", "addr", email), el("span", "kind", kind));
  row.append(dot, who);
  return row;
}

function updateEmpty() {
  $("acct-empty").hidden = !!($("gmail-accounts").childElementCount || $("abv-list").childElementCount);
}

function openAddPanel(open) {
  $("add-panel").hidden = !open;
  $("btn-add-account").hidden = open;
  $("btn-add-account").setAttribute("aria-expanded", String(open));
  if (open && $("add-gmail")) $("add-gmail").focus();
  else if (open) $("abv-email").focus();
}
$("btn-add-account").addEventListener("click", () => openAddPanel(true));
$("add-cancel").addEventListener("click", () => { openAddPanel(false); setMsg("abv-msg", ""); });

for (const node of document.querySelectorAll("[data-opt]")) {
  node.addEventListener("change", () => {
    save({ [node.dataset.opt]: readInput(node) });
    if (node.dataset.opt === "sound") $("custom-row").hidden = node.value !== "custom";
  });
}

/* ---------- do not disturb ---------- */

const DAY_NAMES = (() => {
  const base = new Date(2024, 0, 7); /* a Sunday */
  return [0, 1, 2, 3, 4, 5, 6].map((d) => new Date(base.getFullYear(), 0, 7 + d).toLocaleDateString(undefined, { weekday: "short" }));
})();

function renderDays() {
  const box = $("dnd-days");
  box.replaceChildren();
  for (const d of [1, 2, 3, 4, 5, 6, 0]) {
    const l = el("label", "day");
    const c = document.createElement("input");
    c.type = "checkbox";
    c.checked = opts.dndDays.includes(d);
    c.addEventListener("change", () => {
      const set = new Set(opts.dndDays);
      if (c.checked) set.add(d); else set.delete(d);
      save({ dndDays: [...set] });
    });
    l.append(c, document.createTextNode(" " + DAY_NAMES[d]));
    box.append(l);
  }
}

async function showDnd() {
  const st = await send({ type: "dndState" });
  $("dnd-now").textContent = !st || !st.active ? "Off"
    : st.until === -1 ? "On until you turn it off"
      : st.until > Date.now() ? "On until " + MC.formatFullDate(st.until, opts.clock) : "On (schedule)";
}

$("dnd-pick").addEventListener("change", async () => {
  const v = $("dnd-pick").value;
  if (!v) return;
  await send({ type: "dnd", minutes: v === "tomorrow" ? "tomorrow" : Number(v) });
  $("dnd-pick").value = "";
  showDnd();
});

for (const b of document.querySelectorAll("[data-dnd]")) {
  b.addEventListener("click", async () => {
    const v = b.dataset.dnd;
    await send({ type: "dnd", minutes: v === "tomorrow" ? "tomorrow" : Number(v) });
    showDnd();
  });
}

/* ---------- Gmail accounts (no setup) ---------- */

async function renderGmailAccounts() {
  const state = await loadKnownAccounts();
  const apiList = (await send({ type: "apiList" })) || [];
  const box = $("gmail-accounts");
  box.replaceChildren();
  const seen = new Set();
  const emails = [];
  for (const a of (state && state.accounts) || []) {
    if (a.service === "gmail" && a.id !== "gmail:signed-out" && !seen.has(a.email)) { seen.add(a.email); emails.push({ email: a.email, mode: a.mode }); }
  }
  for (const e of opts.gmailIgnored) if (!seen.has(e)) { seen.add(e); emails.push({ email: e, mode: apiList.includes(e) ? "api" : "web" }); }
  for (const e of apiList) if (!seen.has(e)) { seen.add(e); emails.push({ email: e, mode: "api" }); }
  for (const { email, mode } of emails) box.append(...accountSettings(email, mode));
  updateEmpty();
}

/* One row per Gmail account: dot, address, an on/off switch and an Options button for labels and signature. */
function accountSettings(email, mode) {
  const row = acctRow(email, mode === "api" ? "Gmail, Google sign-in" : "Gmail");
  const onBox = document.createElement("input");
  onBox.type = "checkbox";
  onBox.className = "switch";
  onBox.title = "Check this account";
  onBox.setAttribute("aria-label", "Check " + email);
  onBox.checked = !opts.gmailIgnored.includes(email);
  onBox.addEventListener("change", () => {
    const set = new Set(opts.gmailIgnored);
    if (onBox.checked) set.delete(email); else set.add(email);
    save({ gmailIgnored: [...set] });
  });
  const more = el("button", "", "Options");
  more.type = "button";
  more.setAttribute("aria-expanded", "false");
  row.append(more, onBox);
  const d = el("div", "acct-extra");
  d.hidden = true;
  more.addEventListener("click", () => {
    d.hidden = !d.hidden;
    more.setAttribute("aria-expanded", String(!d.hidden));
  });

  const labels = MC.labelsFor(opts, email);
  const presets = el("div", "row");
  presets.append(el("span", "lbl", "Watch"));
  const pbox = el("div", "days");
  const custom = document.createElement("input");
  custom.type = "text";
  custom.placeholder = "Other labels, separated by commas";
  custom.value = labels.filter((l) => !MC.LABEL_PRESETS[l]).join(", ");
  const boxes = {};
  const store = () => {
    const list = Object.keys(boxes).filter((k) => boxes[k].checked);
    custom.value.split(",").map(MC.cleanLabel).filter(Boolean).forEach((l) => list.push(l));
    const all = Object.assign({}, opts.gmailLabels, { [email]: list.length ? list : ["inbox"] });
    save({ gmailLabels: all });
  };
  for (const [k, name] of Object.entries(MC.LABEL_PRESETS)) {
    const l = el("label", "day");
    const c = document.createElement("input");
    c.type = "checkbox";
    c.checked = labels.includes(k);
    c.addEventListener("change", store);
    boxes[k] = c;
    l.append(c, document.createTextNode(" " + name));
    pbox.append(l);
  }
  presets.append(pbox);
  d.append(presets);
  const crow = el("label", "row");
  crow.append(el("span", "lbl", "Other labels"), custom);
  custom.addEventListener("change", store);
  d.append(crow);

  if (mode === "api") {
    const srow = el("label", "row");
    const sig = document.createElement("textarea");
    sig.rows = 3;
    sig.maxLength = 2000;
    sig.value = opts.signatures[email] || "";
    sig.addEventListener("change", () => save({ signatures: Object.assign({}, opts.signatures, { [email]: sig.value }) }));
    srow.append(el("span", "lbl", "Signature"), sig);
    d.append(srow);
  }
  return [row, d];
}

/* ---------- account colours ---------- */

async function renderColors() {
  const state = await send({ type: "getState" });
  const box = $("account-colors");
  box.replaceChildren();
  const accs = ((state && state.accounts) || []).filter((a) => a.id !== "gmail:signed-out");
  if (!accs.length) { box.append(el("span", "hint", "Accounts appear here after the first check.")); return; }
  accs.forEach((a, i) => {
    const row = el("label", "color-row");
    const sw = el("span", "swatch");
    const sel = document.createElement("select");
    const auto = MC.accountColor({ accountColors: {} }, a.email, i);
    const o0 = el("option", "", "Automatic (" + MC.COLOR_NAMES[auto] + ")");
    o0.value = "";
    sel.append(o0);
    for (const c of MC.ACCOUNT_COLORS) {
      const o = el("option", "", MC.COLOR_NAMES[c]);
      o.value = c;
      sel.append(o);
    }
    sel.value = opts.accountColors[a.email] || "";
    const paint = () => { sw.style.background = sel.value || auto; };
    paint();
    sel.addEventListener("change", () => {
      const all = Object.assign({}, opts.accountColors);
      if (sel.value) all[a.email] = sel.value; else delete all[a.email];
      paint();
      save({ accountColors: all }).then(() => { renderGmailAccounts(); renderAbv(); });
    });
    row.append(sw, el("span", "color-email", a.email), sel);
    box.append(row);
  });
}

/* ---------- Google sign-in ---------- */

async function renderApi() {
  const list = await send({ type: "apiList" });
  const ul = $("api-list");
  ul.replaceChildren();
  for (const email of list || []) {
    const li = el("li");
    const again = el("button", "", "Sign in again");
    again.type = "button";
    again.addEventListener("click", async () => {
      again.disabled = true;
      const r = await send({ type: "apiReconnect", email });
      again.disabled = false;
      setMsg("api-msg", r && r.ok ? "Signed in again." : (r && r.error) || "Sign-in failed.", r && r.ok ? "ok" : "error");
    });
    const rm = el("button", "", "Remove");
    rm.type = "button";
    rm.addEventListener("click", async () => {
      rm.disabled = true;
      await send({ type: "apiRemove", email });
      renderApi();
      renderGmailAccounts();
    });
    li.className = "acct-row";
    const who = el("span", "who");
    who.append(el("span", "addr", email));
    li.append(who, again, rm);
    ul.append(li);
  }
}

$("client-id").addEventListener("change", async () => {
  const v = $("client-id").value.trim();
  if (v && !MC.cleanClientId(v)) {
    setMsg("client-msg", "That does not look like a Client ID. It ends in .apps.googleusercontent.com.", "error");
    return;
  }
  await save({ apiClientId: v });
  $("client-synced").hidden = true;
  setMsg("client-msg", v ? "Saved." : "", "ok");
});

/* A Client ID can arrive from Firefox Sync while this page is open: show it without a reload. */
browser.storage.onChanged.addListener(async (changes, area) => {
  if (area !== "local" || !changes.options) return;
  const id = MC.cleanClientId((changes.options.newValue || {}).apiClientId);
  if (id === opts.apiClientId) return;
  opts = await MC.getOptions();
  if (document.activeElement !== $("client-id")) $("client-id").value = opts.apiClientId;
  const { clientIdFromSync } = await browser.storage.local.get("clientIdFromSync");
  $("client-synced").hidden = !(clientIdFromSync && opts.apiClientId);
});

$("api-add").addEventListener("click", async () => {
  if (!opts.apiClientId) { setMsg("api-msg", "Paste your Client ID first.", "error"); return; }
  $("api-add").disabled = true;
  setMsg("api-msg", "Waiting for Google…");
  const r = await send({ type: "apiAdd" }).catch(() => null);
  $("api-add").disabled = false;
  if (r && r.ok) {
    setMsg("api-msg", "Added " + r.email + ".", "ok");
    renderApi();
    setTimeout(renderGmailAccounts, 1500);
  } else {
    setMsg("api-msg", (r && r.error) || "Sign-in failed.", "error");
  }
});

$("add-gmail").addEventListener("click", () => send({ type: "addGoogleAccount" }));

$("copy-redirect").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText($("redirect-url").textContent); $("copy-redirect").textContent = "Copied"; } catch (e) { /* select it instead */ }
});

/* ---------- site access ---------- */

async function checkPermissions() {
  const ok = await browser.permissions.contains({ origins: ORIGINS });
  $("perm-section").hidden = ok;
}
$("grant").addEventListener("click", async () => {
  await browser.permissions.request({ origins: ORIGINS });
  await checkPermissions();
  send({ type: "check" });
});

/* ---------- ABV accounts ---------- */

async function renderAbv() {
  const list = await send({ type: "abvList" });
  if (!knownAccounts.length) await loadKnownAccounts();
  const ul = $("abv-list");
  ul.replaceChildren();
  for (const email of list || []) {
    const li = acctRow(email, "ABV.bg");
    const btn = el("button", "", "Remove");
    btn.type = "button";
    btn.setAttribute("aria-label", "Remove " + email);
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      await send({ type: "abvRemove", email });
      renderAbv();
    });
    li.append(btn);
    ul.append(li);
  }
  updateEmpty();
}

function setMsg(id, text, kind) {
  $(id).textContent = text;
  $(id).className = "msg" + (kind ? " " + kind : "");
}

async function showCaptcha() {
  const src = await send({ type: "abvCaptcha" });
  $("captcha-row").hidden = false;
  $("abv-captcha").value = "";
  if (typeof src === "string" && src.startsWith("data:image/")) $("captcha-img").src = src;
  $("abv-captcha").focus();
}

$("abv-form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const email = $("abv-email").value.trim();
  const passEl = $("abv-pass");
  const captcha = $("captcha-row").hidden ? "" : $("abv-captcha").value.trim();
  $("abv-add").disabled = true;
  setMsg("abv-msg", "Signing in…");
  let res;
  try {
    res = await send({ type: "abvSignIn", email, password: passEl.value, captcha });
  } catch (e) {
    res = { ok: false, error: "Could not reach ABV." };
  }
  passEl.value = "";
  $("abv-add").disabled = false;
  if (res && res.ok) {
    $("abv-email").value = "";
    $("captcha-row").hidden = true;
    setMsg("abv-msg", "Added " + res.email + ".", "ok");
    await renderAbv();
    openAddPanel(false);
  } else {
    setMsg("abv-msg", (res && res.error) || "Sign-in failed.", "error");
    if (res && res.captcha) await showCaptcha();
  }
});

/* ---------- sound and voice ---------- */

$("test-sound").addEventListener("click", async () => {
  const ok = await send({ type: "testSound", sound: $("sound").value });
  if (ok === false) setMsg("custom-msg", "Choose a sound file first.", "error");
});

$("custom-file").addEventListener("change", () => {
  const f = $("custom-file").files[0];
  if (!f) return;
  if (f.size > 1024 * 1024) { setMsg("custom-msg", "Please pick a file under 1 MB.", "error"); return; }
  if (!/^audio\/(mpeg|ogg|wav|x-wav|webm|mp4|aac|flac)$/.test(f.type)) { setMsg("custom-msg", "That is not a sound file Firefox can play.", "error"); return; }
  const r = new FileReader();
  r.onload = async () => {
    const data = typeof r.result === "string" ? r.result : "";
    if (!/^data:audio\/(mpeg|ogg|wav|x-wav|webm|mp4|aac|flac);base64,/.test(data)) { setMsg("custom-msg", "Could not read that file.", "error"); return; }
    await browser.storage.local.set({ customSound: data });
    await save({ sound: "custom" });
    $("sound").value = "custom";
    setMsg("custom-msg", "Saved.", "ok");
  };
  r.readAsDataURL(f);
});

function fillVoices() {
  if (typeof speechSynthesis === "undefined") return;
  const sel = $("voice-name");
  const voices = speechSynthesis.getVoices();
  if (!voices.length) return;
  sel.replaceChildren(el("option", "", "Default"));
  sel.firstChild.value = "";
  for (const v of voices) {
    const o = el("option", "", `${v.name} (${v.lang})`);
    o.value = v.name;
    sel.append(o);
  }
  sel.value = opts.voiceName;
}
if (typeof speechSynthesis !== "undefined") speechSynthesis.addEventListener("voiceschanged", fillVoices);

$("test-voice").addEventListener("click", () => {
  send({ type: "speak", text: "New email from Maria. Lunch on Friday?" });
});

/* ---------- backup ---------- */

$("export").addEventListener("click", async () => {
  const o = await MC.getOptions();
  const blob = new Blob([JSON.stringify({ app: "mail-checker", version: MC.VERSION, options: o }, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = el("a");
  a.href = url;
  a.download = "mail-checker-settings.json";
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
});

$("import").addEventListener("change", () => {
  const f = $("import").files[0];
  if (!f) return;
  if (f.size > 200 * 1024) { setMsg("backup-msg", "That file is too large.", "error"); return; }
  const r = new FileReader();
  r.onload = async () => {
    try {
      const data = JSON.parse(String(r.result));
      if (!data || data.app !== "mail-checker" || typeof data.options !== "object") throw new Error("bad");
      /* normalizeOptions checks every value; unknown keys are dropped. */
      /* The Google Client ID is never taken from a file: it decides which app sees your mail. */
      const imported = Object.assign({}, data.options, { apiClientId: opts.apiClientId });
      await browser.storage.local.set({ options: MC.normalizeOptions(imported) });
      await loadOptions();
      renderGmailAccounts();
      setMsg("backup-msg", "Settings loaded.", "ok");
    } catch (e) {
      setMsg("backup-msg", "That is not a Mail Checker settings file.", "error");
    }
  };
  r.readAsText(f);
});

$("reset").addEventListener("click", async () => {
  const keep = opts.apiClientId;
  await browser.storage.local.set({ options: MC.normalizeOptions({ apiClientId: keep }) });
  await loadOptions();
  renderGmailAccounts();
  renderColors();
  setMsg("backup-msg", "Settings reset. Accounts were kept.", "ok");
});

/* ---------- start ---------- */

(async function init() {
  await loadOptions();
  $("redirect-url").textContent = await send({ type: "apiRedirect" });
  $("version").textContent = MC.VERSION;
  checkPermissions();
  await loadKnownAccounts();
  await Promise.all([renderAbv(), renderGmailAccounts()]);
  renderApi();
  renderColors();
  showDnd();
  fillVoices();
})();
