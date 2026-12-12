"use strict";
/* ABV.bg: uses the same OAuth endpoints as ABV's own mobile app and official
   notifier. The password is sent once, over HTTPS, to passport.abv.bg and is
   never stored. Only the refresh token is kept (storage.local); the short-lived
   access token lives in memory-only storage.session. */

const Abv = {};

Abv.TOKEN_URL = "https://passport.abv.bg/sc/oauth/token";
Abv.CAPTCHA_URL = "https://passport.abv.bg/app/profiles/nativeclient/captcha";
Abv.FOLDERS_URL = "https://apis.abv.bg/mobile/sc/folders/get/all";
Abv.INBOX_URL = "https://home.abv.bg/";
Abv.CLIENT = Object.freeze({ client_id: "abv-mobile-apps", os: "1", app_id: "59831030" });

Abv.post = async function (url, params) {
  const body = new URLSearchParams(params);
  const res = await MC.fetchText(url, {
    method: "POST",
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body
  });
  let json = null;
  try { json = JSON.parse(res.text); } catch (e) { json = null; }
  return { status: res.status, json: json && typeof json === "object" ? json : {} };
};

Abv.deviceId = async function () {
  let { abvDeviceId } = await browser.storage.local.get("abvDeviceId");
  if (typeof abvDeviceId !== "string" || !/^[0-9a-f-]{36}$/.test(abvDeviceId)) {
    abvDeviceId = crypto.randomUUID();
    await browser.storage.local.set({ abvDeviceId });
  }
  return abvDeviceId;
};

Abv.describeError = function (json) {
  if (json.username_locked === "true" || json.username_locked === true) {
    return "ABV locked this account after too many attempts. Sign in on abv.bg first.";
  }
  if (json.show_captcha === "true" || json.show_captcha === true) return "captcha";
  if (json.error === "unauthorized_user") return "Wrong ABV address or password.";
  if (json.error === "invalid_grant" || json.error === "invalid_token") return "ABV sign-in expired. Sign in again in Settings.";
  return "ABV did not accept the request" + (json.error ? " (" + MC.cleanText(String(json.error), 60) + ")." : ".");
};

/* Exchange the password for tokens. Returns { ok, email, refreshToken, accessToken, expiresAt } or { ok:false, error, captcha }. */
Abv.signIn = async function (email, password, captcha) {
  const device_id = await Abv.deviceId();
  const { json } = await Abv.post(Abv.TOKEN_URL, Object.assign({}, Abv.CLIENT, {
    grant_type: "nativeclient_password",
    device_id,
    username: email,
    password,
    captcha_challenge: captcha || ""
  }));
  if (typeof json.access_token === "string" && typeof json.refresh_token === "string") {
    return {
      ok: true,
      refreshToken: json.refresh_token,
      accessToken: json.access_token,
      expiresAt: Date.now() + (Number(json.expires_in) || 300) * 1000
    };
  }
  const err = Abv.describeError(json);
  return err === "captcha"
    ? { ok: false, captcha: true, error: "ABV asks for the code shown in the picture." }
    : { ok: false, captcha: false, error: err };
};

Abv.captchaImage = async function () {
  const device_id = await Abv.deviceId();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), MC.FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(Abv.CAPTCHA_URL, {
      method: "POST",
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
      signal: ctrl.signal,
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ device_id, type_id: "1" })
    });
    const blob = await res.blob();
    if (!/^image\/(png|jpeg|gif|webp)$/.test(blob.type) || blob.size > 512 * 1024) return "";
    return await new Promise((resolve) => {
      const r = new FileReader();
      r.onload = () => resolve(typeof r.result === "string" && r.result.startsWith("data:image/") ? r.result : "");
      r.onerror = () => resolve("");
      r.readAsDataURL(blob);
    });
  } catch (e) {
    return "";
  } finally {
    clearTimeout(timer);
  }
};

Abv.refresh = async function (refreshToken) {
  const device_id = await Abv.deviceId();
  const { json } = await Abv.post(Abv.TOKEN_URL, Object.assign({}, Abv.CLIENT, {
    grant_type: "nativeclient_refresh_token",
    device_id,
    refresh_token: refreshToken,
    captcha_challenge: ""
  }));
  if (typeof json.access_token === "string") {
    return {
      ok: true,
      accessToken: json.access_token,
      refreshToken: typeof json.refresh_token === "string" ? json.refresh_token : refreshToken,
      expiresAt: Date.now() + (Number(json.expires_in) || 300) * 1000
    };
  }
  return { ok: false, error: Abv.describeError(json) };
};

Abv.folders = async function (accessToken) {
  const { status, json } = await Abv.post(Abv.FOLDERS_URL, { access_token: accessToken, captcha_challenge: "" });
  if (json.error === "invalid_token" || status === 401) return { expired: true };
  const result = json.result && typeof json.result === "object" ? json.result : {};
  if (!Array.isArray(result.folders)) return { error: Abv.describeError(result.error ? result : json) };
  return {
    folders: result.folders.slice(0, 200).map((f) => ({
      name: MC.cleanText(MC.decodeNumericEntities(String(f && f.name || "")), 60),
      unread: Math.max(0, parseInt(f && (f.newItems ?? f.newitems), 10) || 0)
    }))
  };
};

/* Check one stored account. Updates tokens through the callbacks. */
Abv.check = async function (account, session, opts) {
  const base = {
    service: "abv",
    id: "abv:" + account.email,
    email: account.email,
    unread: 0,
    messages: [],
    folders: [],
    inboxUrl: Abv.INBOX_URL,
    error: ""
  };

  let access = session && session.accessToken && session.expiresAt > Date.now() + 30000 ? session : null;
  let newTokens = null;

  for (let attempt = 0; attempt < 2; attempt++) {
    if (!access) {
      const r = await Abv.refresh(account.refreshToken);
      if (!r.ok) return Object.assign(base, { error: r.error, needsSignIn: true });
      access = r;
      newTokens = r;
    }
    const f = await Abv.folders(access.accessToken);
    if (f.expired) { access = null; continue; }
    if (f.error) return Object.assign(base, { error: f.error, newTokens });
    const isSpam = (n) => /^(спам|spam)$/i.test(n);
    const isTrash = (n) => /^(кошче|trash)$/i.test(n);
    const counted = f.folders.filter((x) =>
      !(opts.abvExcludeSpam && isSpam(x.name)) && !(opts.abvExcludeTrash && isTrash(x.name)));
    base.unread = counted.reduce((a, x) => a + x.unread, 0);
    base.folders = counted.filter((x) => x.unread > 0);
    base.newTokens = newTokens;
    return base;
  }
  return Object.assign(base, { error: "ABV sign-in expired. Sign in again in Settings.", needsSignIn: true });
};
