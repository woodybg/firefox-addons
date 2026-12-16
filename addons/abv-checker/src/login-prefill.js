"use strict";
/* Runs only on ABV's sign-in pages (id.abv.bg, home.abv.bg). When you clicked
   an account in ABV Checker in the last two minutes, it types that account's
   address into the "username" box so Firefox's saved password for it can be
   used. It never reads, writes or sees a password, and does nothing otherwise.

   Second job, on home.abv.bg only, and only in a tab ABV Checker opened to
   show you an email: ABV's homepage says "Добре дошли", your address and a
   НАПРЕД button that opens your mailbox. If the page shows that account's
   address, it presses НАПРЕД once (found by its text only). Not found within
   3 seconds: a small bar asks you to press it. Another address shown: it
   presses nothing and tells ABV Checker, which signs that profile out so you
   can sign in as the right one. On ABV's sign-in form (id.abv.bg or
   home.abv.bg) in such a tab, a small bar says which address to sign in as. */
(() => {
  if (!/^(home|id)\.abv\.bg$/.test(location.hostname) || !browser.runtime || !browser.runtime.sendMessage) return;
  const onHome = location.hostname === "home.abv.bg";
  const WORD = "НАПРЕД";
  const visible = (e) => !!(e.getClientRects().length && getComputedStyle(e).visibility !== "hidden");
  const label = (e) => ((e.tagName === "INPUT" ? e.value : e.textContent) || "").trim().toUpperCase();
  /* First a real button or link; else the deepest visible element whose
     own text is НАПРЕД (markup of ABV's page not known in detail). */
  const findButton = () => {
    const first = [...document.querySelectorAll("button, input[type=submit], input[type=button], a, [role=button]")]
      .find((e) => label(e) === WORD && visible(e));
    if (first) return first;
    const all = [...document.querySelectorAll("body *")].filter((e) => !/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(e.tagName) && (e.textContent || "").trim().toUpperCase() === WORD);
    return all.find((e) => visible(e) && !all.some((d) => d !== e && e.contains(d))) || null;
  };
  const addresses = () => ((document.body && document.body.innerText) || "").toLowerCase().match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/g) || [];
  const bar = (text) => {
    if (document.getElementById("abv-checker-bar")) return;
    const b = document.createElement("div");
    b.id = "abv-checker-bar";
    b.setAttribute("role", "status");
    b.textContent = text;
    b.style.cssText = "position:fixed;top:0;left:0;right:0;z-index:2147483647;background:#fff8e1;color:#3c3c3c;" +
      "border-bottom:1px solid #f0d58c;font:13px/1.4 system-ui,sans-serif;padding:8px 16px;text-align:center";
    (document.body || document.documentElement).append(b);
  };
  const ask = () => browser.runtime.sendMessage({ type: "abvHomePending" }).catch(() => null);
  const report = (r) => browser.runtime.sendMessage(Object.assign({ type: "abvHomeReport" }, r)).catch(() => null);
  const run = async () => {
    let want = await ask();
    if (!want) { await new Promise((r) => setTimeout(r, 400)); want = await ask(); }
    if (!want || typeof want.email !== "string") return;
    const email = want.email.toLowerCase();
    const started = Date.now();
    const signInBar = () => bar(want.container
      ? "ABV Checker: this tab keeps " + want.email + " signed in apart from your other ABV profiles. Sign in here once. After that its emails open straight away."
      : "ABV Checker: sign in as " + want.email + " here and your email opens.");
    const look = () => {
      /* ABV's sign-in form: the other job fills in the address; say which
         address to sign in as, and wait. */
      if (document.getElementById("password") || (!onHome && document.getElementById("username"))) {
        signInBar();
        if (onHome && Date.now() - started < 3000) setTimeout(look, 150);
        return;
      }
      if (!onHome) { if (Date.now() - started < 3000) setTimeout(look, 150); return; }
      const btn = findButton();
      if (btn) {
        const seen = addresses();
        if (email && seen.length && !seen.includes(email)) {
          report({ buttonFound: true, clicked: false, wrongProfile: true }).then((r) => {
            bar(r && r.signingOut ? "ABV Checker: abv.bg is signed in to another profile. Signing it out so you can sign in as " + want.email + "."
              : "ABV Checker: abv.bg is signed in to another profile. Use \"Влез с друг профил\" to sign in as " + want.email + ", then press НАПРЕД and your email will open.");
          });
          return;
        }
        report({ buttonFound: true, clicked: true });
        btn.click();
        return;
      }
      if (Date.now() - started < 3000) { setTimeout(look, 150); return; }
      report({ buttonFound: false, clicked: false });
      bar("ABV Checker: press НАПРЕД and your email will open.");
    };
    look();
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", run, { once: true }); else run();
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
