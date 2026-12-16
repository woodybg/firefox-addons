"use strict";
/* Minimal in-page stand-in for the WebExtension APIs the add-on uses. */
(function () {
  const log = { notifications: [], badge: [], title: [], alarms: {}, tabsCreated: [], tabsUpdated: [], popup: [], menus: [], spoken: [] };
  const storageListeners = [];
  function area(name) {
    const d = {};
    return {
      _d: d,
      get: async (k) => {
        if (k == null) return structuredClone(d);
        const keys = typeof k === "string" ? [k] : Array.isArray(k) ? k : Object.keys(k);
        const o = {};
        for (const x of keys) if (x in d) o[x] = structuredClone(d[x]);
        return o;
      },
      set: async (o) => {
        const changes = {};
        for (const [k, v] of Object.entries(o)) { changes[k] = { oldValue: d[k], newValue: structuredClone(v) }; d[k] = structuredClone(v); }
        storageListeners.forEach((l) => { try { l(changes, name); } catch (e) { console.error(e); } });
      },
      remove: async (k) => { for (const x of [].concat(k)) delete d[x]; },
      clear: async () => { for (const k of Object.keys(d)) delete d[k]; }
    };
  }
  const ev = () => { const ls = []; return { addListener: (f) => ls.push(f), _ls: ls }; };
  const onMessage = ev();
  const permAdded = ev();
  const BASE = "moz-extension://test-uuid/";
  window.__log = log;
  window.browser = {
    storage: { local: area("local"), session: area("session"), onChanged: { addListener: (f) => storageListeners.push(f) } },
    runtime: {
      id: "abv-checker@local.example",
      getURL: (p) => BASE + p,
      onMessage,
      onInstalled: ev(), onStartup: ev(),
      openOptionsPage: async () => { log.optionsOpened = true; },
      sendMessage: async (msg) => {
        if (window.__sendMessageOverride) return window.__sendMessageOverride(msg);
        for (const l of onMessage._ls) {
          const r = l(msg, { id: "abv-checker@local.example", url: BASE + "popup.html" });
          if (r !== undefined) return await r;
        }
        return undefined;
      }
    },
    action: {
      setBadgeText: async (o) => log.badge.push(o.text),
      setBadgeBackgroundColor: async (o) => { log.badgeColor = o.color; },
      setBadgeTextColor: async () => {},
      setTitle: async (o) => log.title.push(o.title),
      setPopup: async (o) => log.popup.push(o.popup),
      onClicked: ev()
    },
    notifications: {
      create: async (id, o) => { log.notifications.push(Object.assign({ id }, o)); return id; },
      clear: async () => true,
      onClicked: ev()
    },
    alarms: {
      create: (name, o) => { log.alarms[name] = o; },
      clear: async (name) => { delete log.alarms[name]; return true; },
      onAlarm: ev()
    },
    menus: { removeAll: async () => { log.menus = []; }, create: (o) => log.menus.push(o), onClicked: ev() },
    commands: { onCommand: ev() },
    tabs: {
      query: async () => window.__tabs || [],
      create: async (o) => { log.tabsCreated.push(o); return { id: 99, windowId: 1, url: o.url, cookieStoreId: o.cookieStoreId || "firefox-default" }; },
      update: async (id, o) => { log.tabsUpdated.push([id, o]); return { id, windowId: 1, url: o.url }; },
      onUpdated: { addListener: (f) => { window.__tabUpdated = f; } },
      get: async (id) => (window.__tabById || {})[id] || { id, url: "" },
      sendMessage: async (id, m) => { if (m && m.type === "abvIsSignInPage") return !!window.__signInPage; (log.tabMsgs = log.tabMsgs || []).push([id, m]); return window.__portalReply === undefined ? { ok: true, host: "nm80.abv.bg" } : window.__portalReply; },
      onRemoved: { addListener: () => {} }
    },
    windows: { update: async () => ({}), get: async () => ({ focused: true }) },
    identity: {
      getRedirectURL: () => "https://abc123.extensions.allizom.org/",
      launchWebAuthFlow: async (o) => window.__authFlow(o)
    },
    cookies: { get: async (o) => {
      const jar = o.storeId && o.storeId !== "firefox-default" ? ((window.__cookieStores || {})[o.storeId] || {}) : (window.__cookies || {});
      const v = jar[o.name]; return v ? { name: o.name, value: v } : null; } },
    /* Firefox containers: only when window.__containersOn (off = setting off) */
    get contextualIdentities() {
      if (!window.__containersOn) return window.__containersApiOff ? { query: async () => { throw new Error("Contextual identities are currently disabled"); } } : undefined;
      const C = (window.__containers = window.__containers || []);
      return {
        query: async (q) => C.filter((c) => !q || !q.name || c.name === q.name),
        get: async (id) => { const c = C.find((x) => x.cookieStoreId === id); if (!c) throw new Error("Invalid contextual identity: " + id); return c; },
        create: async (d) => { window.__containerSeq = (window.__containerSeq || 0) + 1; const c = Object.assign({ cookieStoreId: "firefox-container-" + window.__containerSeq }, d); C.push(c); log.containersCreated = (log.containersCreated || 0) + 1; return c; }
      };
    },
    permissions: { contains: async () => window.__granted !== false, onAdded: permAdded,
      request: async () => { if (window.__denyAccess) return false; window.__granted = true; permAdded._ls.forEach((f) => f({ origins: ["https://*.abv.bg/*"] })); return true; } }
  };
})();
