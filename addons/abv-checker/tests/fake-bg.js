"use strict";
/* Stand-in background for popup screenshots: answers the popup's messages with simulated ABV mail. */
(function () {
  const ago = (m) => Date.now() - m * 60000;
  const state = {
    checkedAt: Date.now() - 30000,
    accounts: [
      { service: "abv", id: "abv:maria@abv.bg", email: "maria@abv.bg", unread: 6, inboxUrl: "https://nm.abv.bg/", error: "", inboxFid: "10",
        can: { list: true },
        folders: [{ id: "10", name: "Входящи", unread: 5, role: "inbox" }, { id: "30", name: "Бюлетини", unread: 1, role: "" }],
        messages: [
          { id: "501", key: "abv:10:501", fid: "10", from: "Георги Иванов", fromEmail: "georgi@abv.bg", subject: "Среща в събота", snippet: "Здравей, Мария! Още ли сме за похода? Прогнозата е добра и мога да взема колата.", time: ago(4), unread: true, starred: false, url: "https://nm.abv.bg/" },
          { id: "502", key: "abv:10:502", fid: "10", from: "Банка", fromEmail: "no-reply@bank.example", subject: "Извлечението ви за ноември е готово", snippet: "Извлечението за периода 1 до 30 ноември е налично в онлайн банкирането.", time: ago(95), unread: true, starred: true, url: "https://nm.abv.bg/" },
          { id: "503", key: "abv:10:503", fid: "10", from: "Елена Димитрова", fromEmail: "elena@abv.bg", subject: "Re: Книжен клуб, декември", snippet: "Гласувам за по-кратката книга този път.", time: ago(60 * 26), unread: true, url: "https://nm.abv.bg/" }
        ] },
      { service: "abv", id: "abv:ivan@abv.bg", email: "ivan@abv.bg", unread: 2, inboxUrl: "https://nm.abv.bg/", error: "", inboxFid: "10",
        can: { list: true },
        folders: [{ id: "10", name: "Входящи", unread: 2, role: "inbox" }],
        messages: [
          { id: "801", key: "abv:10:801", fid: "10", from: "Стефан Колев", fromEmail: "stefan@company.example", subject: "Слайдове за тримесечния преглед", snippet: "Прикачих чернова. Ще погледнеш ли слайдове 4 до 7 преди четвъртък?", time: ago(70), unread: true, url: "https://nm.abv.bg/" },
          { id: "802", key: "abv:10:802", fid: "10", from: "Linear", fromEmail: "notifications@linear.example", subject: "3 issues were assigned to you", snippet: "ENG-412 Export fails on Safari, ENG-415 Slow search", time: ago(12), unread: true, url: "https://nm.abv.bg/" }
        ] }
    ]
  };
  const snoozed = [];
  const accOf = (id) => state.accounts.find((a) => a.id === id);
  const drop = (acc, id) => {
    const n = acc.messages.length;
    acc.messages = acc.messages.filter((m) => m.id !== id);
    acc.unread -= n - acc.messages.length;
  };
  if (window.__listProblem) {
    const a = state.accounts[0];
    a.messages = [];
    a.listError = "ABV sent the number of new emails, but not the emails in a form this add-on can read.";
  }
  window.__sent = [];
  window.__sendMessageOverride = async (msg) => {
    window.__sent.push(msg);
    switch (msg.type) {
      case "opened": return true;
      case "more": {
        if (window.__moreFails) return { ok: false, error: "Could not reach ABV." };
        const a = accOf(msg.accountId);
        for (let i = 0; i < 2; i++) a.messages.push({ id: "60" + i, key: "abv:10:60" + i, fid: "10", from: "Иван", fromEmail: "i@abv.bg", subject: "По-старо писмо " + i, snippet: "", time: ago(9000 + i), unread: true });
        a.left = 0; a.more = false;
        return { ok: true };
      }
      case "getState": case "check":
        if (window.__moreInit && state.accounts[0].more === undefined) Object.assign(state.accounts[0], { more: true, left: 2 });
        return JSON.parse(JSON.stringify(state));
      case "dndState": return { active: false, until: 0 };
      case "ack": return true;
      case "openAccount": window.__opened = msg; window.__openCount = (window.__openCount || 0) + 1;
        if (window.__signInOnce) return { ok: true, opened: true, signInOnce: msg.email };
        if (window.__signInAs) return { ok: true, opened: true, signIn: msg.email };
        return window.__askHost && !window.__hostSet ? { ok: false, needHost: true, email: msg.email } : { ok: true, opened: true };
      case "abvMailHosts": return { "maria@abv.bg": "nm80.abv.bg" };
      case "abvSetMailHost": {
        const h = /^\s*(nm\d{1,3})(\.abv\.bg)?\s*$/i.exec(msg.host || "");
        if (window.__askHost) { if (!h) return { ok: false, error: "Type it like nm80.abv.bg" }; window.__hostSet = true; return { ok: true, host: h[1].toLowerCase() + ".abv.bg" }; }
        return { ok: true, host: msg.host };
      }
      case "abvDiagnose": return { ok: true, text: JSON.stringify({ note: "Structure only", calls: [{ call: "messages/get/list", rowsFound: 0, shape: { result: { messages: { "[array]": 3 } } } }] }, null, 2) };
      case "read": {
        const acc = accOf(msg.accountId);
        const m = acc && acc.messages.find((x) => x.id === msg.id);
        if (!m) return { ok: false, error: "ABV did not send this email." };
        if (msg.markRead) drop(acc, m.id);
        return { ok: true, message: Object.assign({}, m, {
          to: "Мария Петрова", cc: "",
          html: m.id === "501" ? "<div style='font-family:Arial;font-size:14px;color:#222'><p>Здравей, Мария!</p><p>Още ли сме за похода в <b>събота</b>? Прогнозата е добра и мога да взема колата. Тръгваме в 8:00 от площада.</p><p>Поздрави,<br>Георги</p><img src='https://tracker.example/p.gif'><script>alert(1)</script></div>" : m.id === "502" ? "<p>Извлечението за ноември е налично.</p><p><a href='https://bank.example/leave?c=1'>Отпишете се</a></p>" : "",
          text: m.id === "501" || m.id === "502" ? "" : m.snippet + "\n\nПоздрави",
          attachments: m.id === "501" ? [{ name: "маршрут.pdf", size: 184320 }] : []
        }) };
      }
      case "unsubscribe": return { ok: true };
      case "markRead": { const acc = accOf(msg.accountId); if (acc) drop(acc, msg.id); return { ok: true }; }
      case "folder": return { ok: true, account: Object.assign({}, accOf(msg.accountId), { fid: msg.fid, unread: 1, messages: [
        { id: "701", key: "abv:30:701", fid: "30", from: "Книжарница Хеликон", fromEmail: "news@shop.example", subject: "Нови книги тази седмица", snippet: "Десет нови заглавия и отстъпка за членове на клуба.", time: ago(300), unread: true }
      ] }) };
      case "snooze": {
        const acc = accOf(msg.accountId);
        const m = acc.messages.find((x) => x.id === msg.id);
        snoozed.push(Object.assign({ accountId: acc.id, id: msg.id, until: msg.until, email: acc.email }, m));
        drop(acc, msg.id);
        return { ok: true };
      }
      case "unsnooze": {
        const i = snoozed.findIndex((x) => x.id === msg.id);
        if (i >= 0) { const s = snoozed.splice(i, 1)[0]; const acc = accOf(s.accountId); acc.messages.push(s); acc.unread++; }
        return { ok: true };
      }
      case "snoozed": return JSON.parse(JSON.stringify(snoozed));
      case "stopSpeaking": case "speak": return true;
      default: return undefined;
    }
  };
})();
