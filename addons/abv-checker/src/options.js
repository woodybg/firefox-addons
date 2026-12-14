"use strict";
/* global MC */

const ORIGINS = ["https://*.abv.bg/*"];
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
  showTheme();
  for (const node of document.querySelectorAll("[data-opt]")) writeInput(node, opts[node.dataset.opt]);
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
  $("acct-empty").hidden = !!$("abv-list").childElementCount;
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

/* ---------- account colours ---------- */

async function renderColors() {
  const list = (await send({ type: "abvList" })) || [];
  const box = $("account-colors");
  box.replaceChildren();
  if (!list.length) { box.append(el("p", "hint", "Add an account first.")); return; }
  list.forEach((email, i) => {
    const row = el("label", "color-row");
    const sw = el("span", "swatch");
    const sel = document.createElement("select");
    const auto = MC.accountColor({ accountColors: {} }, email, i);
    const o0 = el("option", "", "Automatic (" + MC.COLOR_NAMES[auto] + ")");
    o0.value = "";
    sel.append(o0);
    for (const c of MC.ACCOUNT_COLORS) {
      const o = el("option", "", MC.COLOR_NAMES[c]);
      o.value = c;
      sel.append(o);
    }
    sel.value = opts.accountColors[email] || "";
    const paint = () => { sw.style.background = sel.value || auto; };
    paint();
    sel.addEventListener("change", () => {
      const all = Object.assign({}, opts.accountColors);
      if (sel.value) all[email] = sel.value; else delete all[email];
      paint();
      save({ accountColors: all }).then(renderAbv);
    });
    row.append(sw, el("span", "color-email", email), sel);
    box.append(row);
  });
}

/* ---------- ABV accounts ---------- */

async function renderAbv() {
  const list = await send({ type: "abvList" });
  knownAccounts = (list || []).map((email) => ({ email }));
  const ul = $("abv-list");
  ul.replaceChildren();
  const hosts = (await send({ type: "abvMailHosts" })) || {};
  for (const email of list || []) {
    const li = acctRow(email, "ABV.bg");
    /* The account's ABV mail server, found by itself once you open your
       mailbox on abv.bg, or typed here (it is in the address bar there). */
    const host = el("input", "mailhost");
    host.type = "text";
    host.placeholder = "Mail server, e.g. nm80";
    host.value = hosts[email] || "";
    host.maxLength = 40;
    host.spellcheck = false;
    host.setAttribute("aria-label", "Mail server for " + email);
    host.title = "Your ABV mailbox address starts with this, e.g. nm80.abv.bg. Found by itself after you open your mailbox once.";
    const saved = el("span", "mailhost-saved");
    saved.setAttribute("role", "status");
    let timer = 0;
    const save = async (final) => {
      clearTimeout(timer);
      const r = await send({ type: "abvSetMailHost", email, host: host.value });
      if (r && r.ok) {
        if (final) host.value = r.host;
        host.classList.remove("bad");
        saved.textContent = r.host ? "Saved" : "";
      } else if (final) {
        host.classList.add("bad");
        saved.textContent = "Type it like nm80";
      }
    };
    host.addEventListener("input", () => { saved.textContent = ""; clearTimeout(timer); timer = setTimeout(() => save(false), 500); });
    host.addEventListener("change", () => save(true));
    li.append(host, saved);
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
  renderColors();
  renderDiag(list || []);
}

/* ---------- diagnostic info ---------- */

let diagCache = null;

function renderDiag(list) {
  const sel = $("diag-account");
  sel.replaceChildren(...list.map((email) => { const o = el("option", "", email); o.value = email; return o; }));
  sel.hidden = list.length < 2;
  sel.onchange = () => { diagCache = null; $("diag-text").hidden = true; setMsg("diag-msg", ""); };
  $("diag-copy").disabled = !list.length;
}

async function copyDiag() {
  const email = $("diag-account").value || (knownAccounts[0] && knownAccounts[0].email) || "";
  if (!email) return;
  const box = $("diag-text");
  let text = diagCache && diagCache.email === email ? diagCache.text : "";
  if (!text) {
    const btn = $("diag-copy");
    btn.disabled = true;
    setMsg("diag-msg", "Asking ABV…");
    const res = await send({ type: "abvDiagnose", email });
    btn.disabled = false;
    if (!res || !res.ok) { setMsg("diag-msg", (res && res.error) || "Could not reach ABV.", "error"); return; }
    text = res.text;
    diagCache = { email, text };
    box.value = text;
    box.hidden = false;
  }
  try {
    await navigator.clipboard.writeText(text);
    setMsg("diag-msg", "Copied. The box below shows exactly what was copied.", "ok");
  } catch (e) {
    /* Firefox only lets a page copy right after a click; ABV took longer. */
    setMsg("diag-msg", "Ready. Click Copy once more to copy it.", "");
  }
}

$("diag-copy").addEventListener("click", copyDiag);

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
  const blob = new Blob([JSON.stringify({ app: "abv-checker", version: MC.VERSION, options: o }, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = el("a");
  a.href = url;
  a.download = "abv-checker-settings.json";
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
      if (!data || data.app !== "abv-checker" || typeof data.options !== "object") throw new Error("bad");
      /* normalizeOptions checks every value; unknown keys are dropped. */
      await browser.storage.local.set({ options: MC.normalizeOptions(data.options) });
      await loadOptions();
      renderAbv();
      setMsg("backup-msg", "Settings loaded.", "ok");
    } catch (e) {
      setMsg("backup-msg", "That is not an ABV Checker settings file.", "error");
    }
  };
  r.readAsText(f);
});

$("reset").addEventListener("click", async () => {
  await browser.storage.local.set({ options: MC.normalizeOptions({}) });
  await loadOptions();
  renderAbv();
  setMsg("backup-msg", "Settings reset. Accounts were kept.", "ok");
});

/* ---------- start ---------- */

(async function init() {
  await loadOptions();
  $("version").textContent = MC.VERSION;
  checkPermissions();
  renderAbv();
  showDnd();
  fillVoices();
})();
