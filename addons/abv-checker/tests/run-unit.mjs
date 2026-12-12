import { chromium } from "/opt/node22/lib/node_modules/playwright/index.mjs";
const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--allow-file-access-from-files"] });
const page = await browser.newPage();
const external = [];
page.on("console", (m) => { if (m.type() === "error" || m.text().startsWith("RAW") || m.text().startsWith("MSG")) console.log("console:", m.text()); });
page.on("pageerror", (e) => console.log("pageerror:", e.message));
await page.route("**/*", (route) => {
  const u = route.request().url();
  if (!u.startsWith("file:") && !u.startsWith("data:")) { external.push(u); return route.abort(); }
  return route.continue();
});
await page.addInitScript(`window.__prefillSource = ${JSON.stringify((await import("node:fs")).readFileSync("../src/login-prefill.js", "utf8"))};`);
await page.goto("file://" + process.cwd() + "/unit.html");
await page.waitForFunction(() => window.__done === true, null, { timeout: 60000 });
const res = await page.evaluate(() => window.__results);
let fail = 0;
for (const r of res) { if (!r.ok) fail++; console.log((r.ok ? "PASS " : "FAIL ") + r.name); }
console.log(`\n${res.length - fail} passed, ${fail} failed`);
console.log("real network requests attempted:", external.length ? external : "none");
await browser.close();
process.exit(fail ? 1 : 0);
