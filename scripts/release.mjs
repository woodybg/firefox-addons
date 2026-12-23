#!/usr/bin/env node
/*
 * Release helper for the self-hosted Firefox add-ons.
 *
 *   node scripts/release.mjs check             -> prints add-ons whose version is not on the site yet
 *   node scripts/release.mjs publish KEY XPI    -> copies a signed xpi to the site, updates updates.json and index.html
 *
 * The site is the repository root (GitHub Pages serves main from /).
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const SITE = ROOT;
const BASE_URL = "https://woodybg.github.io/firefox-addons/";
const UPDATE_URL = BASE_URL + "updates.json";

/* Fixed add-on IDs. Never change them: Firefox would treat a new ID as a different add-on. */
const ADDONS = [
  { key: "mail-checker", id: "mail-checker-abv-gmail@local.example", title: "Mail Checker for ABV and Gmail" },
  { key: "abv-checker", id: "abv-checker@local.example", title: "ABV Checker" },
];

function die(msg) {
  console.error("::error::" + msg);
  process.exit(1);
}

function cmpVersion(a, b) {
  const pa = a.split(".").map(Number), pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

function readAddon(a) {
  const dir = path.join(ROOT, "addons", a.key, "src");
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
  const gecko = (manifest.browser_specific_settings || {}).gecko || {};
  if (gecko.id !== a.id) die(`${a.key}: manifest id is "${gecko.id}", expected "${a.id}". The add-on ID must never change.`);
  if (gecko.update_url !== UPDATE_URL) die(`${a.key}: manifest update_url must be ${UPDATE_URL}`);
  const version = manifest.version;
  if (!/^\d+\.\d+\.\d+$/.test(version || "")) die(`${a.key}: version "${version}" is not X.Y.Z`);
  const util = path.join(dir, "lib", "util.js");
  if (fs.existsSync(util)) {
    const m = fs.readFileSync(util, "utf8").match(/MC\.VERSION\s*=\s*"([^"]+)"/);
    if (m && m[1] !== version) die(`${a.key}: manifest says ${version} but lib/util.js MC.VERSION says ${m[1]}. Bump both.`);
  }
  return { ...a, dir, version, file: `${a.key}-${version}.xpi` };
}

function loadUpdates() {
  const p = path.join(SITE, "updates.json");
  const data = fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, "utf8")) : {};
  data.addons = data.addons || {};
  for (const a of ADDONS) {
    const entry = (data.addons[a.id] = data.addons[a.id] || {});
    /* Drop entries whose xpi is not on the site (they could never install). */
    entry.updates = (entry.updates || []).filter((u) => {
      const name = String(u.update_link || "").replace(BASE_URL, "");
      return name && !name.includes("/") && fs.existsSync(path.join(SITE, name));
    });
  }
  return data;
}

function writeIndex(data) {
  const rows = ADDONS.map((a) => {
    const ups = (data.addons[a.id].updates || []).slice().sort((x, y) => cmpVersion(y.version, x.version));
    if (!ups.length) return `    <li><span>${a.title}</span><span class="v">not published yet</span></li>`;
    const latest = ups[0];
    const file = latest.update_link.replace(BASE_URL, "");
    return `    <li><a href="${file}">${a.title}</a><span class="v">${latest.version}</span></li>`;
  }).join("\n");
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Firefox add-ons</title>
<style>
  body { font: 16px/1.5 -apple-system, "Segoe UI", Roboto, sans-serif; color: #1f2328; max-width: 560px; margin: 48px auto; padding: 0 20px; }
  h1 { font-size: 22px; font-weight: 600; margin: 0 0 24px; }
  ul { list-style: none; padding: 0; margin: 0; border-top: 1px solid #d0d7de; }
  li { padding: 14px 0; border-bottom: 1px solid #d0d7de; display: flex; justify-content: space-between; gap: 16px; }
  a { color: #0969da; text-decoration: none; }
  a:hover { text-decoration: underline; }
  .v { color: #59636e; }
  p { color: #59636e; font-size: 14px; margin-top: 20px; }
</style>
</head>
<body>
  <h1>Firefox add-ons</h1>
  <p>Mail Checker shows your unread Gmail and ABV mail in Firefox, and lets you read, sort and answer Gmail from the toolbar. ABV Checker shows and opens unread ABV mail.</p>
  <ul>
${rows}
  </ul>
  <p>Open this page in Firefox and click a name to install. Updates arrive by themselves.</p>
  <p><a href="privacy.html">Privacy policy</a></p>
</body>
</html>
`;
  fs.writeFileSync(path.join(SITE, "index.html"), html);
}

const [cmd, key, xpi] = process.argv.slice(2);

if (cmd === "check") {
  const pending = [];
  for (const a of ADDONS) {
    const r = readAddon(a);
    if (fs.existsSync(path.join(SITE, r.file))) console.error(`${r.key} ${r.version}: already published, skipping.`);
    else { console.error(`${r.key} ${r.version}: new version, will sign and publish.`); pending.push(r.key); }
  }
  process.stdout.write(pending.join(" "));
} else if (cmd === "publish") {
  const a = ADDONS.find((x) => x.key === key);
  if (!a) die(`unknown add-on "${key}"`);
  if (!xpi || !fs.existsSync(xpi)) die(`signed file not found: ${xpi}`);
  const r = readAddon(a);
  const dest = path.join(SITE, r.file);
  if (fs.existsSync(dest)) die(`${r.file} is already on the site. Bump the version instead of replacing a published file.`);
  fs.copyFileSync(xpi, dest);
  const hash = crypto.createHash("sha256").update(fs.readFileSync(dest)).digest("hex");
  const data = loadUpdates();
  const ups = data.addons[a.id].updates;
  ups.push({ version: r.version, update_link: BASE_URL + r.file, update_hash: "sha256:" + hash });
  ups.sort((x, y) => cmpVersion(x.version, y.version));
  fs.writeFileSync(path.join(SITE, "updates.json"), JSON.stringify(data, null, 2) + "\n");
  writeIndex(data);
  console.log(`Published ${r.file} (sha256 ${hash})`);
} else if (cmd === "index") {
  writeIndex(loadUpdates());
} else {
  die("usage: release.mjs check | publish KEY XPI | index");
}
