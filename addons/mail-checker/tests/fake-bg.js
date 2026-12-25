"use strict";
/* Stand-in background for popup screenshots: answers the popup's messages with simulated mail. */
(function () {
  const ago = (m) => new Date(Date.now() - m * 60000).toISOString();
  const state = {
    checkedAt: Date.now() - 30000,
    accounts: [
      { service: "gmail", mode: "api", id: "gmail:maria.petrova@gmail.com", email: "maria.petrova@gmail.com", unread: 14, labels: ["inbox", "starred"], inboxUrl: "https://mail.google.com/mail/?authuser=maria.petrova%40gmail.com#inbox", error: "",
        messages: [
          { id: "19a0000000000001", key: "a:1", from: "Georgi Ivanov", fromEmail: "georgi@example.com", subject: "Plans for Saturday", snippet: "Hi Maria, are we still on for the hike? The forecast looks good and I can bring the car.", time: ago(4), url: "https://mail.google.com/mail/?authuser=x#all/19a0000000000001", starred: false, count: 3 },
          { id: "19a0000000000002", key: "a:2", from: "Bank Statements", fromEmail: "no-reply@bank.example", unsub: { https: "https://bank.example/u?c=1", mailto: null, oneClick: false, source: "header", mid: "19a0000000000002" }, subject: "Your November statement is ready", snippet: "Your statement for the period 1 to 30 November is now available in online banking.", time: ago(95), url: "https://mail.google.com/mail/?authuser=x#all/19a0000000000002", starred: true },
          { id: "19a0000000000003", key: "a:3", from: "Elena Dimitrova", fromEmail: "elena@example.org", unsub: { https: "https://list.example/u?b=2", mailto: null, oneClick: true, source: "header", mid: "19a0000000000003" }, subject: "Re: Book club, December pick", snippet: "I vote for the short one this time, everyone is busy before the holidays.", time: ago(60 * 26), url: "https://mail.google.com/mail/?authuser=x#all/19a0000000000003" }
        ] },
      { service: "gmail", mode: "web", id: "gmail:maria.work@gmail.com", email: "maria.work@gmail.com", index: 1, unread: 2, labels: ["inbox"], inboxUrl: "https://mail.google.com/mail/u/1/#inbox", error: "",
        messages: [
          { id: "18c2000000000001", key: "w:1", from: "Linear", fromEmail: "notifications@linear.example", subject: "3 issues were assigned to you", snippet: "ENG-412 Export fails on Safari, ENG-415 Slow search, ENG-418 Fix typo on pricing page", time: ago(12), url: "https://mail.google.com/mail/u/1/#all/18c2000000000001" },
          { id: "18c2000000000002", key: "w:2", from: "Stefan Kolev", fromEmail: "stefan@company.example", subject: "Quarterly review slides", snippet: "Attached the draft. Can you look at slides 4 to 7 before Thursday?", time: ago(70), url: "https://mail.google.com/mail/u/1/#all/18c2000000000002" }
        ] },
      { service: "abv", id: "abv:maria@abv.bg", email: "maria@abv.bg", unread: 5, inboxUrl: "https://home.abv.bg/", error: "", messages: [],
        folders: [{ name: "Входящи", unread: 4 }, { name: "Бюлетини", unread: 1 }] }
    ]
  };
  const newsletter = `<html><head><style>.wrap{max-width:560px;margin:0 auto;font-family:Georgia,serif}.btn{background:#222;color:#fff;padding:8px 14px;text-decoration:none;border-radius:4px}</style></head>
<body><div class="wrap"><img src="https://cdn.example/banner.png" width="560" height="120" alt="Trail club banner"><h2>Saturday hike: Vitosha, Cherni Vrah</h2>
<p>Hi Maria,</p><p>Are we still on for the hike? The forecast looks good and I can bring the car. We could leave at <b>7:30</b> from the usual place.</p>
<p><a class="btn" href="https://maps.example/route">See the route</a></p><img src="https://tracker.example/open.gif" width="1" height="1"><p>Georgi</p></div></body></html>`;
  window.__sendMessageOverride = async (msg) => {
    switch (msg.type) {
      case "opened": return true;
      case "more": window.__mores = (window.__mores || []).concat([msg]); {
        if (window.__moreWait) await window.__moreWait;
        if (window.__moreFails) return { ok: false, error: "Could not reach Gmail." };
        const a = state.accounts.find((x) => x.id === msg.accountId);
        const names = ["Ivan Petrov", "Trail Club", "Nadia Koleva", "City Library", "Petar Stoyanov"];
        for (let i = 0; i < 25 && a.messages.length < a.unread; i++) {
          const n = a.messages.length + 1;
          a.messages.push({ id: "19a00000000001" + String(n).padStart(2, "0"), key: "a:x" + n, from: names[n % 5], fromEmail: "p" + (n % 5) + "@example.com", subject: "Earlier email " + n, snippet: "A short preview of the email.", time: ago(60 * 24 * n), url: a.inboxUrl });
        }
        a.more = a.messages.length < a.unread;
      } return { ok: true };
      case "getState": case "check":
        if (window.__moreInit && state.accounts[0].more === undefined) state.accounts[0].more = true;
        if (window.__webRest) state.accounts[1].unread = 9;
        return JSON.parse(JSON.stringify(state));
      case "dndState": return { active: false, until: 0 };
      case "ack": return true;
      case "read":
        if (msg.accountId.includes("maria.petrova")) return { ok: true, kind: "api", messages: [
          { id: "m1", from: "Georgi Ivanov", fromEmail: "georgi@example.com", to: "maria.petrova@gmail.com", subject: "Plans for Saturday", time: ago(60 * 30), unread: false, html: "<p>Shall we go hiking?</p>", text: "Shall we go hiking?", attachments: [] },
          { id: "m2", from: "Maria Petrova", fromEmail: "maria.petrova@gmail.com", to: "georgi@example.com", subject: "Re: Plans for Saturday", time: ago(60 * 20), unread: false, html: "<p>Yes!</p>", text: "Yes!", attachments: [] },
          { id: "19a00000000000c3", from: "Georgi Ivanov", fromEmail: "georgi@example.com", to: "maria.petrova@gmail.com", subject: "Re: Plans for Saturday", messageId: "<x@example.com>", time: ago(4), unread: true,
            unsub: { https: "https://trail.example/unsubscribe?u=1", mailto: { to: "leave@trail.example", subject: "unsubscribe", body: "" }, oneClick: true, source: "header" }, html: newsletter, text: "Hi Maria", attachments: [{ name: "route-map.pdf", size: 482000 }] }
        ] };
        return { ok: true, kind: "printview", html: "<html><body><table><tr><td><b>Linear</b><p>ENG-412 Export fails on Safari</p><p><a href='https://www.google.com/url?q=https://linear.example/unsubscribe%3Fk%3D2&amp;sa=D'>Unsubscribe</a></p></td></tr></table></body></html>" };
      case "action": window.__actions = (window.__actions || []).concat([msg]); {
        for (const a of state.accounts) if (a.id === msg.accountId && ["archive", "trash", "read", "spam"].includes(msg.action)) { a.messages = a.messages.filter((m) => !msg.ids.includes(m.id)); a.unread--; }
      } return { ok: true };
      case "open": window.__opens = (window.__opens || []).concat([{ url: msg.url, background: msg.background }]); return true;
      case "send": window.__sent = msg; return { ok: true };
      case "unsubState": return { done: [], pending: window.__unsubPending || [] };
      case "unsubscribe": window.__unsubs = (window.__unsubs || []).concat([msg]); return { ok: true, how: msg.how, key: msg.accountId + "|" + msg.mid };
      case "unsubResult": return new Promise((r) => { window.__unsubFinish = r; });
      case "unsubUndo": window.__unsubUndone = msg.key; window.__unsubFinish({ ok: false, cancelled: true }); return { ok: true };
      case "stopSpeaking": case "speak": return true;
      case "addGoogleAccount": window.__addAccount = true; return true;
      case "view": window.__views = (window.__views || []).concat([msg]); {
        const a = state.accounts.find((x) => x.id === msg.accountId);
        return { ok: true, account: Object.assign({}, a, { labels: [msg.label], unread: 1, messages: a.messages.filter((m) => m.starred || msg.label !== "starred").slice(0, 1) }) };
      }
      case "snooze": window.__snoozed = (window.__snoozed || []).concat([msg]); {
        for (const a of state.accounts) if (a.id === msg.accountId) { a.messages = a.messages.filter((m) => m.id !== msg.id); a.unread--; }
      } return { ok: true };
      case "snoozed": return (window.__snoozed || []).map((s) => ({ accountId: s.accountId, id: s.id, until: s.until, from: "Bank Statements", subject: "Your November statement is ready" }));
      case "unsnooze": window.__snoozed = (window.__snoozed || []).filter((s) => s.id !== msg.id); return { ok: true };
      default: return undefined;
    }
  };
})();
