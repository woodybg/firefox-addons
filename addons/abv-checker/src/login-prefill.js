"use strict";
/* Runs only on ABV's sign-in pages (id.abv.bg, home.abv.bg). When you clicked
   an account in ABV Checker in the last two minutes, it types that account's
   address into the "username" box so Firefox's saved password for it can be
   used. It never reads, writes or sees a password, and does nothing otherwise.

   Second job, only when ABV Checker's background asks for it in a tab it
   opened itself: on ABV's portal (signed in), follow ABV's own "Поща" link,
   so ABV hands the sign-in over to its webmail. Web pages cannot send this
   request; only the add-on can. */
(() => {
  if (!browser.runtime || !browser.runtime.onMessage || location.hostname !== "home.abv.bg") return;
  const MAIL_HOST = /^nm\d{0,3}\.abv\.bg$/;
  const findLink = () => {
    const links = [...document.querySelectorAll("a[href]")];
    const ok = (a) => { try { const u = new URL(a.href); return u.protocol === "https:" && /(^|\.)abv\.bg$/.test(u.hostname); } catch (e) { return false; } };
    return links.find((a) => ok(a) && MAIL_HOST.test(new URL(a.href).hostname)) ||
      links.find((a) => ok(a) && /^(Поща|Входящи|Моята поща)\b/i.test((a.textContent || a.title || "").trim()) && !/#$/.test(a.href));
  };
  browser.runtime.onMessage.addListener((msg, sender) => {
    if (msg && msg.type === "abvIsSignInPage") return Promise.resolve(!!document.getElementById("password"));
    if (!msg || msg.type !== "abvFollowMailLink" || (sender && sender.id && sender.id !== browser.runtime.id)) return undefined;
    return new Promise((resolve) => {
      let tries = 0;
      const look = () => {
        const a = findLink();
        if (a) {
          const host = new URL(a.href).hostname;
          resolve({ ok: true, host: MAIL_HOST.test(host) ? host : "" });
          location.assign(a.href);
          return;
        }
        if (++tries > 40) {
          /* Not found: describe ABV's mail-like links by host and path only
             (no text, no query), for Settings > Copy diagnostic info. */
          const seen = [...document.querySelectorAll("a[href]")].map((a) => { try { return new URL(a.href); } catch (e) { return null; } })
            .filter((u) => u && /(^|\.)abv\.bg$/.test(u.hostname) && /mail|nm\d*\.|pos?hta|inbox/i.test(u.hostname + u.pathname))
            .slice(0, 10).map((u) => u.hostname + u.pathname.slice(0, 60));
          resolve({ ok: false, seen, links: document.querySelectorAll("a[href]").length });
          return;
        }
        setTimeout(look, 250);
      };
      look();
    });
  });
})();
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
