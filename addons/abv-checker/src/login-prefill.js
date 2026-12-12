"use strict";
/* Runs only on ABV's sign-in pages (id.abv.bg, home.abv.bg). When you clicked
   an account in ABV Checker in the last two minutes, it types that account's
   address into the "username" box so Firefox's saved password for it can be
   used. It never reads, writes or sees a password, and does nothing otherwise. */
(() => {
  const KEY = "abvLoginHint";
  let done = false;
  const hint = browser.storage.local.get(KEY).then((r) => (r && r[KEY]) || null).catch(() => null);
  function tryFill() {
    if (done) return;
    const field = document.getElementById("username");
    if (!field) return;
    done = true;
    observer.disconnect();
    hint.then((h) => {
      if (!h) return;
      browser.storage.local.remove(KEY);  /* one use only */
      if (typeof h.email !== "string" || h.email.length > 254 || typeof h.exp !== "number" || Date.now() > h.exp) return;
      if (field.value) return;           /* never overwrite what is already there */
      field.value = h.email;
      field.dispatchEvent(new Event("input", { bubbles: true }));
      field.dispatchEvent(new Event("change", { bubbles: true }));
      const pass = document.getElementById("password");
      if (pass) pass.focus();
    });
  }
  const observer = new MutationObserver(tryFill);
  observer.observe(document.documentElement, { childList: true, subtree: true });
  document.addEventListener("DOMContentLoaded", () => { tryFill(); observer.disconnect(); }, { once: true });
  tryFill();
})();
