"use strict";
/* Simulated Gmail and ABV servers. */
window.FX = {};
FX.atom = function (email, entries, full) {
  const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return `<?xml version="1.0" encoding="UTF-8"?><feed version="0.3" xmlns="http://purl.org/atom/ns#">
<title>Gmail - Inbox for ${email}</title><tagline>New messages in your Gmail Inbox</tagline>
<fullcount>${full == null ? entries.length : full}</fullcount>
${entries.map((e) => `<entry><title>${esc(e.subject)}</title><summary>${esc(e.snippet || "")}</summary>
<link rel="alternate" href="https://mail.google.com/mail/u/0?account_id=${email}&amp;message_id=${e.id}&amp;view=conv&amp;extsrc=atom" type="text/html"/>
<modified>${e.time}</modified><issued>${e.time}</issued><id>tag:gmail.google.com,2004:${parseInt(e.id.slice(0, 8), 16)}</id>
<author><name>${esc(e.from)}</name><email>${e.fromEmail || "x@example.com"}</email></author></entry>`).join("\n")}
</feed>`;
};
FX.gmailPage = '<html><head><script>var GLOBALS=[null,null,12345,"bg","x","y",null,null,"",' +
  '"a1b2c3d4e5",null];var GM_ACTION_TOKEN="AF6bupNx-test_token123";</script></head><body>Gmail</body></html>';
FX.printView = '<html><head><title>Gmail - Hi</title><script>alert(1)</script><style>.x{color:red}</style></head>' +
  '<body onload="evil()"><table><tr><td><b>Hello there</b><img src="https://track.example/pixel.gif" width="1">' +
  '<a href="javascript:alert(1)">bad</a> <a href="https://good.example/">good</a></td></tr></table></body></html>';

/* Mutable simulated mailbox for u/0 and u/1. */
FX.box = {
  "0": { email: "anna@gmail.com", entries: [] },
  "1": { email: "work@gmail.com", entries: [] }
};
FX.requests = [];
FX.apiHandler = null;
FX.abv = { folders: [{ name: "&#1042;&#1093;&#1086;&#1076;&#1103;&#1097;&#1080;", newItems: 2 }, { name: "Спам", newItems: 7 }] };

window.fetch = async function (url, init) {
  const u = new URL(String(url));
  const method = (init && init.method) || "GET";
  FX.requests.push({ url: u.href, method, body: init && init.body ? String(init.body) : "", headers: (init && init.headers) || {}, init: init || {} });
  if (u.hostname === "dead.example") throw new TypeError("NetworkError");
  const mk = (status, body, type) => new Response(body, { status, headers: { "content-type": type || "text/plain" } });
  const resp = (status, body, type) => { const r = mk(status, body, type); Object.defineProperty(r, "url", { value: u.href }); return r; };
  if (u.hostname === "mail.google.com") {
    const m = /^\/mail\/u\/(\d+)\/(.*)$/.exec(u.pathname);
    if (!m || !FX.box[m[1]]) return resp(401, "");
    const box = FX.box[m[1]];
    if (m[2].startsWith("feed/atom")) {
      const label = decodeURIComponent(m[2].slice("feed/atom/".length)) || "inbox";
      const list = box.entries.filter((e) => (e.labels || ["inbox"]).includes(label) && !e.gone);
      return resp(200, FX.atom(box.email, list, list.length + (label === "inbox" ? (box.extra || 0) : 0)), "application/atom+xml");
    }
    if (m[2] === "" && method === "GET" && u.searchParams.get("view") === "pt") return resp(200, FX.printView, "text/html");
    if (m[2] === "" && method === "GET") return resp(200, FX.gmailPage, "text/html");
    if (m[2] === "" && method === "POST" && u.searchParams.get("view") === "up") {
      if (FX.actionsBroken) return resp(200, ")]}'\n[]");
      if (FX.reauth) return resp(200, '<html><script>location.replace("https://mail.google.com/mail/u/0/spreauth?continue=x")</script></html>', "text/html");
      const act = u.searchParams.get("act");
      const ids = new URLSearchParams(String(init.body)).getAll("t");
      for (const e of box.entries) if (ids.includes(e.id)) {
        if (["rd", "rc_^i", "tr", "sp"].includes(act)) e.gone = true;
        if (act === "st") e.starred = true;
      }
      return resp(200, ")]}'\n[]");
    }
    return resp(404, "");
  }
  if (u.hostname === "gmail.googleapis.com") {
    if (!FX.apiHandler) return resp(500, "{}");
    const r = await FX.apiHandler(u, init || {});
    if (r.status === 204) { const x = new Response(null, { status: 204 }); Object.defineProperty(x, "url", { value: u.href }); return x; }
    return resp(r.status || 200, JSON.stringify(r.body || {}), "application/json");
  }
  if (u.hostname === "oauth2.googleapis.com") return resp(200, "{}");
  if (u.hostname === "passport.abv.bg") {
    const p = new URLSearchParams(String(init.body));
    if (p.get("grant_type") === "nativeclient_password") {
      if (p.get("password") === "right") return resp(200, JSON.stringify({ access_token: "acc1", refresh_token: "ref1", expires_in: 300 }));
      return resp(400, JSON.stringify({ error: "unauthorized_user" }));
    }
    if (p.get("grant_type") === "nativeclient_refresh_token") return resp(200, JSON.stringify({ access_token: "acc2", refresh_token: "ref2", expires_in: 300 }));
  }
  if (u.hostname === "apis.abv.bg") return resp(200, JSON.stringify({ result: { folders: FX.abv.folders } }));
  return resp(404, "");
};
