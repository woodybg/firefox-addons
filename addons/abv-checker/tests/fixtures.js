"use strict";
/* A simulated ABV server, following the mobile service the add-on talks to. */
window.FX = {};
FX.requests = [];
FX.reset = function () {
  if (window.browser && browser.storage && browser.storage.session) browser.storage.session.remove("abvReadIds");
  const now = Math.floor(Date.now() / 1000);
  FX.abv = {
    folders: [
      { id: 10, name: "&#1042;&#1093;&#1086;&#1076;&#1103;&#1097;&#1080;", newItems: 2, items: 40 },
      { id: 11, name: "Спам", newItems: 7 },
      { id: 12, name: "Кошче", newItems: 0 },
      { id: 13, name: "Изпратени", newItems: 0 },
      { id: 20, name: "Архив", newItems: 0 }
    ],
    messages: [
      { id: 501, fid: 10, subject: "Среща в петък", from: { name: "Георги &amp; Co", email: "georgi@abv.bg" }, date: now - 300, new: 1, flagged: 0, preview: "Здравей, ще успееш ли?" },
      { id: 502, fid: 10, subject: "Фактура", from: "Bank ‮ evil <no-reply@bank.example>", date: now - 7200, new: 1, flagged: 1 },
      { id: 503, fid: 10, subject: "Old read one", from: "x@y.bg", date: now - 90000, new: 0 }
    ],
    actionsBroken: false,
    sent: []
  };
};
FX.reset();

FX.body501 = '<div onclick="alert(1)"><p>Здравей,</p><p>ще успееш ли в <b>петък</b>?</p><img src="https://tracker.example/o.gif"><script>alert(1)</script></div>';

window.fetch = async function (url, init) {
  const u = new URL(String(url));
  const method = (init && init.method) || "GET";
  const body = init && init.body ? String(init.body) : "";
  FX.requests.push({ url: u.href, method, body, credentials: init && init.credentials, redirect: init && init.redirect, referrerPolicy: init && init.referrerPolicy });
  const resp = (status, b, type) => {
    const r = new Response(b, { status, headers: { "content-type": type || "application/json" } });
    Object.defineProperty(r, "url", { value: u.href });
    return r;
  };
  const p = new URLSearchParams(body);
  if (u.hostname === "passport.abv.bg") {
    if (p.get("grant_type") === "nativeclient_password") {
      if (p.get("password") === "right") return resp(200, JSON.stringify({ access_token: "acc1", refresh_token: "ref1", expires_in: 300 }));
      return resp(400, JSON.stringify({ error: "unauthorized_user" }));
    }
    if (p.get("grant_type") === "nativeclient_refresh_token") return resp(200, JSON.stringify({ access_token: "acc2", refresh_token: "ref2", expires_in: 300 }));
    return resp(404, "");
  }
  if (u.hostname !== "apis.abv.bg") return resp(404, "");
  if (!p.get("access_token")) return resp(401, JSON.stringify({ error: "invalid_token" }));
  const path = u.pathname.replace("/mobile/sc/", "");
  const S = FX.abv;
  const ids = (p.get("msgids") || "").split(",").map(Number);
  const pickIds = () => S.messages.filter((m) => ids.includes(m.id));
  const okRes = () => resp(200, JSON.stringify(S.actionsBroken ? { error: "unknown" } : { result: { status: "ok" } }));
  switch (path) {
    case "folders/get/all": return resp(200, JSON.stringify({ result: { folders: S.folders.map((f) => (!S.realCount && S.messages.some((m) => m.fid === f.id)
      ? Object.assign({}, f, { newItems: S.messages.filter((m) => m.fid === f.id && m.new).length }) : f)) } }));
    case "messages/get/list": {
      const fid = Number(p.get("fid"));
      const list = S.messages.filter((m) => m.fid === fid).slice(S.noOffset ? 0 : Number(p.get("offset")) || 0).slice(0, Number(p.get("limit")) || 25);
      if (S.failOffset && Number(p.get("offset"))) throw new TypeError("NetworkError");
      return resp(200, JSON.stringify({ result: { messages: { total: list.length, list } } }));
    }
    case "message/get": {
      const m = S.messages.find((x) => x.id === Number(p.get("msgid")));
      if (!m) return resp(200, JSON.stringify({ error: "not_found" }));
      if (p.get("read") === "1" && !S.ignoreRead) m.new = 0;
      return resp(200, JSON.stringify({ result: { message: Object.assign({}, m, {
        to: [{ name: "Me", email: "me@abv.bg" }], cc: "other@abv.bg, me@abv.bg",
        bodyhtml: m.id === 501 ? FX.body501 : "", bodytext: m.id === 501 ? "" : "Plain <b>text</b> body",
        attachments: m.id === 501 ? [{ filename: "plan.pdf", size: 2048 }] : []
      }) } }));
    }
    case "messages/move":
      if (!S.actionsBroken) pickIds().forEach((m) => { m.fid = Number(p.get("tofid")); });
      return okRes();
    case "messages/mark/read": if (!S.actionsBroken) pickIds().forEach((m) => { m.new = 0; }); return okRes();
    case "messages/mark/unread": if (!S.actionsBroken) pickIds().forEach((m) => { m.new = 1; }); return okRes();
    case "messages/flag": if (!S.actionsBroken) pickIds().forEach((m) => { m.flagged = 1; }); return okRes();
    case "messages/unflag": if (!S.actionsBroken) pickIds().forEach((m) => { m.flagged = 0; }); return okRes();
    case "message/send": S.sent.push(Object.fromEntries(p)); return okRes();
    default: return resp(404, "");
  }
};
