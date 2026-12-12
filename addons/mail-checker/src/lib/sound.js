"use strict";
/* Notification sounds and spoken notifications. The built-in sounds are made
   on the spot with Web Audio, so no sound files are downloaded. A custom sound
   chosen in Settings is kept in this Firefox profile only. */

/* global MC */
const Sound = {};

/* Each tone: [frequency Hz, start s, length s, wave]. */
Sound.PATTERNS = Object.freeze({
  chime: [[880, 0, 0.35, "sine"], [1318.5, 0.12, 0.5, "sine"]],
  bell: [[1046.5, 0, 0.9, "triangle"], [2093, 0, 0.5, "sine"]],
  soft: [[523.25, 0, 0.4, "sine"], [659.25, 0.15, 0.5, "sine"]],
  pop: [[620, 0, 0.09, "square"]]
});

let ctx = null;

/* Never wait long on audio: a blocked autoplay must not hold anything up. */
const within = (p, ms) => Promise.race([p, new Promise((res) => setTimeout(res, ms))]);

Sound.play = async function (opts, isTest) {
  const vol = Math.max(0, Math.min(1, opts.soundVolume));
  if (opts.sound === "none" || vol === 0) return true;
  if (opts.sound === "custom") {
    const { customSound } = await browser.storage.local.get("customSound");
    if (typeof customSound === "string" && /^data:audio\/(mpeg|ogg|wav|x-wav|webm|mp4|aac|flac);base64,/.test(customSound)) {
      const a = new Audio(customSound);
      a.volume = vol;
      try { await within(a.play(), 800); } catch (e) { /* blocked or broken file */ }
      return true;
    }
    if (isTest) return false;
  }
  const pattern = Sound.PATTERNS[opts.sound] || Sound.PATTERNS.chime;
  try {
    ctx = ctx || new AudioContext();
    if (ctx.state === "suspended") await within(ctx.resume(), 500);
    if (ctx.state !== "running") return true;
    const t0 = ctx.currentTime + 0.02;
    for (const [freq, start, len, wave] of pattern) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = wave;
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t0 + start);
      gain.gain.exponentialRampToValueAtTime(0.25 * vol + 0.0001, t0 + start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + start + len);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t0 + start);
      osc.stop(t0 + start + len + 0.05);
    }
  } catch (e) { /* no audio device */ }
  return true;
};

Sound.speak = function (opts, text) {
  if (typeof speechSynthesis === "undefined") return;
  const s = MC.cleanText(String(text || ""), 5000);
  if (!s) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(s);
  const voice = speechSynthesis.getVoices().find((v) => v.name === opts.voiceName);
  if (voice) u.voice = voice;
  u.rate = opts.voiceRate;
  u.pitch = opts.voicePitch;
  u.volume = opts.voiceVolume;
  speechSynthesis.speak(u);
};

Sound.stop = function () {
  if (typeof speechSynthesis !== "undefined") speechSynthesis.cancel();
};
