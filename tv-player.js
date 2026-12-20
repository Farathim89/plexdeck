// SPDX-License-Identifier: GPL-3.0-or-later
// ===========================================================================
// TV mode's own player — laid out like Plex's TV apps.
//
// Your server streams the video (HLS): what this player can play is passed
// through untouched, the rest is converted on the fly. Progress goes back to
// Plex (Continue Watching stays right), Skip Intro / Credits follow your
// auto-skip settings, and Up Next counts down to the next episode.
//
// Watching:  A play/pause · ←/→ back 10 s / forward 30 s · ↑/↓ show controls ·
//            L1/R1 previous / next episode · B stop.
// Controls:  ↑/↓ between the seek bar and the buttons · ←/→ move or scrub · A press · B hide.
// ===========================================================================
/* global Hls */
/* exported Player */
const Player = (() => {
  const $ = (id) => document.getElementById(id);
  let ctx = null;            // { S, api, put, prefs(), onClose(changed), fallback(item, resume) }
  let meta = null;           // full metadata of what's playing
  let partId = null, streams = { audio: [], subtitle: [] };
  let hls = null, session = null, base = 0, absolute = null;
  let quality = 0;           // index into QUALITIES
  let active = false, controls = false, menu = null;
  // Two rows, as on screen: 0 = the bottom row (Play + seek bar: ←/→ move through the video,
  // A pauses), 1 = the buttons above it (chapters, quality, audio, subtitles, settings).
  let zone = 0, btn = 0;     // btn = index in TOP (the row above)
  let hideTimer = null, tlTimer = null, scrobbled = false;
  let scrub = null, scrubTimer = null;
  let nextEp = null, upNextTimer = null, upNextShown = false, upNextCancelled = false;
  let skipShownAt = 0, skipKey = null, skipped = new Set();
  let mpvMode = false;        // playing through the native player (mpv)
  let mpvV = null;
  // Started from PC mode (there's a mini player there, to keep watching while you browse).
  const FROM_PC = new URLSearchParams(location.search).get("pc") === "1";
  let mini = false;
  const video = () => (mpvMode ? mpvV : $("video"));

  // mpv, made to look like a <video> element to the rest of the player.
  function MpvVideo() {
    const ev = new EventTarget();
    const st = { time: 0, paused: false, duration: 0, tracks: [] };
    const fire = (t) => ev.dispatchEvent(new Event(t));
    const cmd = (c) => window.ppDesktop.nativeCmd(c);
    window.ppDesktop.onNative((m) => {
      if (m.prop === "time-pos") { if (m.value != null) { st.time = m.value; fire("timeupdate"); } }
      else if (m.prop === "pause") { st.paused = !!m.value; fire(st.paused ? "pause" : "playing"); }
      else if (m.prop === "duration") { if (m.value) st.duration = m.value; }
      else if (m.prop === "paused-for-cache") fire(m.value ? "waiting" : "playing");
      else if (m.prop === "track-list") st.tracks = m.value || [];
      else if (m.prop === "eof-reached") { if (m.value) fire("ended"); }
      else if (m.prop === "playlist-pos") onPlaylistPos(m.value);
      else if (m.event === "mini") showMini(!!m.value);
      else if (m.event === "file-loaded") fire("loaded");
      else if (m.event === "mpv-exit") fire("error");
    });
    return {
      get currentTime() { return st.time; }, set currentTime(t) { st.time = t; cmd(["seek", t, "absolute"]); },
      get paused() { return st.paused; }, get duration() { return st.duration; }, get tracks() { return st.tracks; },
      play() { cmd(["set_property", "pause", false]); return Promise.resolve(); },
      pause() { cmd(["set_property", "pause", true]); },
      buffered: { length: 0 }, seekable: { length: 0 }, readyState: 4,
      addEventListener: (t, f) => ev.addEventListener(t, f), cmd,
      removeAttribute() {}, load() {},
      // the next file is coming: forget the old one's time (it's checked against the new episode)
      reset() { st.time = 0; st.duration = 0; },
    };
  }
  // Pick Plex's chosen audio / subtitle tracks in mpv (embedded ones by their
  // position in the file, separate subtitle files by adding them).
  // Your preferred languages (Settings → Playback), on top of Plex's own choice.
  let prefsApplied = false;
  async function applyLanguagePrefs() {
    if (prefsApplied) return;
    prefsApplied = true;
    const p = await window.ppDesktop.nativePrefs().catch(() => null);
    if (!p) return;
    const want = (lang) => (x) => x.language === String(lang).toLowerCase() || x.languageCode === String(lang).toLowerCase().slice(0, 3);
    if (p.preferredAudioLang && p.preferredAudioLang !== "Any") {
      const a = streams.audio.find(want(p.preferredAudioLang));
      if (a && !a.selected) streams.audio.forEach((x) => { x.selected = x === a; });
    }
    if (p.autoSubtitles && !streams.subtitle.some((x) => x.selected)) {
      let subs = streams.subtitle.filter(want(p.preferredSubtitleLang)).filter((x) => !x.forced);
      if (p.preferNonSdh && subs.some((x) => !x.sdh)) subs = subs.filter((x) => !x.sdh);
      if (subs[0]) subs[0].selected = true;
    }
  }
  async function mpvApplyTracks() {
    await applyLanguagePrefs();
    const tracks = mpvV.tracks || [];
    const a = streams.audio.find((x) => x.selected);
    if (a) { const t = tracks.find((t) => t.type === "audio" && t["ff-index"] === a.index); if (t) await mpvV.cmd(["set_property", "aid", t.id]); }
    const s = streams.subtitle.find((x) => x.selected);
    if (!s) await mpvV.cmd(["set_property", "sid", "no"]);
    else if (s.key) await mpvV.cmd(["sub-add", `${ctx.S.uri}${s.key}?X-Plex-Token=${ctx.S.token}`, "select"]);
    else { const t = tracks.find((t) => t.type === "sub" && t["ff-index"] === s.index); if (t) await mpvV.cmd(["set_property", "sid", t.id]); }
  }
  // Windows' media controls (and the keyboard's Next / Previous keys) only offer Next and
  // Previous when mpv's playlist has something there: put placeholders around the current
  // video, and when Windows moves to one, play the real next / previous episode instead.
  const PLACEHOLDER = "av://lavfi:color=c=black:s=16x16";
  let plExpected = null, plFor = null, fileLoaded = false, neighboursKnown = false;
  async function syncPlaylist() {
    if (!mpvMode || !meta || !fileLoaded || !neighboursKnown || plFor === meta.ratingKey) return;
    plFor = meta.ratingKey;
    plExpected = null;
    await mpvV.cmd(["playlist-clear"]);
    let pos = 0;
    if (prevEp) { await mpvV.cmd(["loadfile", PLACEHOLDER, "insert-at", 0]); pos = 1; }
    if (nextEp) await mpvV.cmd(["loadfile", PLACEHOLDER, "append"]);
    plExpected = pos;
  }
  function onPlaylistPos(p) {
    if (plExpected == null || p == null || p < 0 || p === plExpected || !active) return;
    const forward = p > plExpected;
    plExpected = null;
    if (forward && nextEp) playNext();
    else if (!forward && prevEp) { timeline("stopped"); open({ key: prevEp.ratingKey }, { resume: false }); }
  }
  // What Windows' media overlay shows.
  function mediaTitle(m) {
    if (m.type === "episode") return `${m.grandparentTitle} — S${m.parentIndex} · E${m.index}  ${m.title}`;
    return m.year ? `${m.title} (${m.year})` : m.title;
  }

  // The video's frame rate and HDR, from Plex — known before the file is opened.
  function videoInfo(m) {
    const media = m.Media && m.Media[0], part = media && media.Part && media.Part[0];
    const v = part && (part.Stream || []).find((x) => x.streamType === 1);
    const named = { "24p": 23.976, PAL: 25, NTSC: 29.97, "50p": 50, "60p": 59.94 }[media && media.videoFrameRate];
    return {
      fps: (v && Number(v.frameRate)) || named || 0,
      hdr: !!v && (/smpte2084|arib-std-b67/i.test(v.colorTrc || "") || !!v.DOVIPresent),
      range: !v ? "" : v.DOVIPresent ? "Dolby Vision" : /smpte2084/i.test(v.colorTrc || "") ? "HDR10" : /arib-std-b67/i.test(v.colorTrc || "") ? "HLG" : "SDR",
      width: Number((v && v.width) || (media && media.width)) || 0,
      height: Number((v && v.height) || (media && media.height)) || 0,
    };
  }
  // What's active for the picture, under the title (asked from mpv and Windows once it plays):
  // the video, NVIDIA RTX upscaling / HDR, the screen. "1080p SDR · RTX Super Resolution → 4K ·
  // Screen 4K · 120 Hz"
  async function drawTech() {
    const el = $("pTech");
    if (!mpvMode || !meta) { el.textContent = ""; return; }
    const forKey = meta.ratingKey;
    const get = (p) => mpvV.cmd(["get_property", p]).catch(() => null);
    const [vin, vout, vf, hz, scr] = await Promise.all([get("video-params"), get("video-out-params"), get("vf"), get("display-fps"),
      window.ppDesktop.nativeScreen().catch(() => null)]);
    if (!meta || meta.ratingKey !== forKey) return;
    const name = (w, h) => (w >= 3800 ? "4K" : w >= 2500 ? "1440p" : w >= 1900 ? "1080p" : w >= 1200 ? "720p" : `${h}p`);
    const f = JSON.stringify(vf || "");
    const parts = [];
    if (vin && vin.w) parts.push(`${name(vin.w, vin.h)} ${videoInfo(meta).range}`.trim());
    if (/nvidia/.test(f) && /scaling-mode/.test(f) && vout && vin && vout.w > vin.w) parts.push(`${tr("RTX Super Resolution")} → ${name(vout.w, vout.h)}`);
    if (/nvidia-true-hdr/.test(f) && vout && vout.gamma === "pq") parts.push(tr("RTX Video HDR"));
    const rate = Number(hz) || (scr && scr.hz) || 0;
    if (scr && scr.w) parts.push(`${tr("Screen")} ${name(scr.w, scr.h)}${rate ? ` · ${Math.round(rate * 1000) / 1000} Hz` : ""}${scr.hdr === 1 ? " · HDR" : ""}`);
    el.textContent = parts.join("  ·  ");
  }
  async function mpvLoad(offset) {
    const part = meta.Media && meta.Media[0] && meta.Media[0].Part && meta.Media[0].Part[0];
    if (!part) return fail();
    $("pTech").textContent = "";
    base = 0; absolute = true;
    $("pSpinner").hidden = false;
    // The screen first, by your settings (its full resolution, a refresh rate that fits, Windows
    // HDR for HDR) — like a Shield. The answer comes once the TV shows the new signal.
    const forKey = meta.ratingKey;
    // (never more than 12 s: the video starts whatever the screen does)
    const settle = Number(await Promise.race([window.ppDesktop.nativePrepare(videoInfo(meta)).catch(() => 0), new Promise((r) => setTimeout(r, 12000))])) || 0;
    if (!meta || meta.ratingKey !== forKey || !active) return;   // closed or moved on meanwhile
    // The screen is still settling: the file loads paused meanwhile and starts once the TV shows it.
    // Otherwise it plays — also after the last episode's end, where mpv pauses by itself (keep-open):
    // the next episode (Up Next "At the end") loaded paused and never started.
    await mpvV.cmd(["set_property", "pause", !!settle]);
    if (settle) setTimeout(() => { if (active && meta && meta.ratingKey === forKey) mpvV.cmd(["set_property", "pause", false]); }, settle);
    await mpvV.cmd(["set_property", "start", String(Math.max(0, Math.floor(offset)))]);
    await mpvV.cmd(["loadfile", `${ctx.S.uri}${part.key}?X-Plex-Token=${ctx.S.token}`, "replace"]);
  }

  const QUALITIES = [
    { label: tr("Original"), sub: tr("Best, straight from your server"), bitrate: 200000, res: null },
    { label: "1080p HD", sub: "20 Mbps", bitrate: 20000, res: "1920x1080" },
    { label: "1080p HD", sub: "12 Mbps", bitrate: 12000, res: "1920x1080" },
    { label: "1080p HD", sub: "8 Mbps", bitrate: 8000, res: "1920x1080" },
    { label: "720p HD", sub: "4 Mbps", bitrate: 4000, res: "1280x720" },
    { label: "720p HD", sub: "2 Mbps", bitrate: 2000, res: "1280x720" },
    { label: "480p", sub: "1.5 Mbps", bitrate: 1500, res: "720x480" },
  ];
  const TOP = ["chapters", "mini", "quality", "audio", "subs", "more", "full"];   // the row above the bar, left to right
  const topVisible = () => TOP.filter((b) => !buttonOff(b));
  // leaving the bar drops a move you didn't confirm (it used to jump there a moment later)
  function cancelScrub() { clearTimeout(scrubTimer); scrub = null; }
  // Playback speed, audio / subtitle sync and subtitle size (the ⋯ button).
  const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
  const DELAYS = [-1, -0.5, -0.3, -0.2, -0.1, -0.05, 0, 0.05, 0.1, 0.2, 0.3, 0.5, 1];
  const SUBSCALE = [[N_("Small"), 0.8], [N_("Normal"), 1], [N_("Large"), 1.3], [N_("Huge"), 1.6]];
  const fx = { speed: 1, audioDelay: 0, subDelay: 0, subScale: null };
  const setProp = (name, v) => (mpvMode ? mpvV.cmd(["set_property", name, v]) : null);
  const ms = (s) => (s === 0 ? tr("In sync") : `${s > 0 ? "+" : ""}${Math.round(s * 1000)} ms`);
  let sleepAt = 0, sleepTimer = null, sleepEnd = false;
  function setSleep(min) {
    clearTimeout(sleepTimer); sleepAt = 0; sleepEnd = false;
    if (min === "end") { sleepEnd = true; return; }
    if (!min) return;
    sleepAt = Date.now() + min * 60000;
    sleepTimer = setTimeout(() => { sleepAt = 0; if (active && !video().paused) togglePause(); }, min * 60000);
  }
  const dimNow = () => Math.max(0, Math.min(80, Math.round(Number((ctx.prefs() || {}).playerDim)) || 0));
  const sleepName = () => (sleepEnd ? tr("End of video") : sleepAt ? tr("{n} min left", { n: Math.max(1, Math.round((sleepAt - Date.now()) / 60000)) }) : tr("Off"));
  function moreMenu(parent = null) {
    const speedName = (v) => (v === 1 ? tr("Normal") : `${v}×`);
    const items = [{ label: tr("Playback Speed"), right: speedName(fx.speed), value: "speed" },
      { label: tr("Sleep Timer"), right: sleepName(), value: "sleep" },
      { label: tr("Dim"), right: dimNow() ? `${dimNow()} %` : tr("Off"), value: "dim" }];
    if (mpvMode) items.push(
      { label: tr("Audio Sync"), right: ms(fx.audioDelay), value: "audio" },
      { label: tr("Subtitle Sync"), right: ms(fx.subDelay), value: "sub" },
      { label: tr("Subtitle Size"), right: fx.subScale ? tr(SUBSCALE.find((x) => x[1] === fx.subScale)[0]) : tr("From settings"), value: "size" });
    const me = openMenu(tr("Playback Options"), items, (k) => {
      if (k === "sleep") openMenu(tr("Sleep Timer"), [["Off", 0], ["15 min", 15], ["30 min", 30], ["45 min", 45], ["60 min", 60], ["90 min", 90], ["End of video", "end"]]
        .map(([l, v]) => ({ label: tr(l), value: v, radio: true, selected: v === "end" ? sleepEnd : v === 0 ? !sleepAt && !sleepEnd : false })), (v) => setSleep(v), me);
      // Dim: the picture darker (Settings → Video & Audio → Dim), kept for the next videos
      if (k === "dim") openMenu(tr("Dim"), [0, 10, 20, 30, 40, 50, 60, 70, 80].map((v) => ({ label: v ? `${v} %` : tr("Off"), value: v, selected: v === dimNow(), radio: true })), (v) => {
        const pr = ctx.prefs(); if (pr) pr.playerDim = v;
        document.documentElement.style.setProperty("--player-dim", String(v / 100));
        window.ppDesktop.setSetting("playerDim", v);
      }, me);
      if (k === "speed") openMenu(tr("Playback Speed"), SPEEDS.map((v) => ({ label: speedName(v), value: v, selected: v === fx.speed, radio: true })), (v) => {
        fx.speed = v; if (mpvMode) setProp("speed", v); else $("video").playbackRate = v; }, me);
      if (k === "audio") openMenu(tr("Audio Sync (+ = later)"), DELAYS.map((v) => ({ label: ms(v), value: v, selected: v === fx.audioDelay, radio: true })), (v) => { fx.audioDelay = v; setProp("audio-delay", v); }, me);
      if (k === "sub") openMenu(tr("Subtitle Sync (+ = later)"), DELAYS.map((v) => ({ label: ms(v), value: v, selected: v === fx.subDelay, radio: true })), (v) => { fx.subDelay = v; setProp("sub-delay", v); }, me);
      if (k === "size") openMenu(tr("Subtitle Size"), SUBSCALE.map(([l, v]) => ({ label: tr(l), value: v, selected: v === fx.subScale, radio: true })), (v) => { fx.subScale = v; setProp("sub-scale", v); }, me);
    }, parent);
  }
  // ⚙ Settings, like Plex: Quality, Subtitles, Audio (each with what's on now), Playback Options
  const subName = () => { const x = streams.subtitle.find((t) => t.selected); return x ? x.label : tr("None"); };
  const audioName = () => { const x = streams.audio.find((t) => t.selected); return x ? x.label : ""; };
  function qualityMenu(parent) {
    const list = mpvMode ? [QUALITIES[0]] : QUALITIES;   // mpv always plays the original file
    return openMenu(tr("Quality"), list.map((q, i) => ({ label: q.label, sub: q.sub, value: i, selected: i === (mpvMode ? 0 : quality), radio: true })), (i) => { if (mpvMode) return; quality = i; load(position()); }, parent);
  }
  function subsMenu(parent) {
    const me = openMenu(tr("Subtitles"), [{ label: tr("None"), value: 0, selected: !streams.subtitle.some((x) => x.selected), radio: true },
      ...streams.subtitle.map((x) => ({ label: x.label, value: x.id, selected: x.selected, radio: true })),
      ...(meta && meta.ratingKey ? [{ label: tr("Search for subtitles…"), value: "search" }] : [])],
    (v) => (v === "search" ? searchSubtitles(me) : setSubtitle(v)), parent);
    return me;
  }
  // Search for subtitles, like Plex: your server looks them up (OpenSubtitles and the other
  // providers set up on it) and downloads the one you pick next to the video; it's then chosen.
  const SUB_LANGS = { English: "en", Swedish: "sv", Japanese: "ja", German: "de", French: "fr", Spanish: "es", Italian: "it", Korean: "ko", Chinese: "zh" };
  let subSearch = 0;
  function searchSubtitles(parent) {
    const pref = (ctx.prefs() || {}).preferredSubtitleLang;
    const langs = [pref, ...Object.keys(SUB_LANGS).filter((l) => l !== pref)].filter((l) => SUB_LANGS[l]);
    const me = openMenu(tr("Search for subtitles"), langs.map((l) => ({ label: tr(l), value: l })), (l) => findSubtitles(l, me), parent);
  }
  async function findSubtitles(lang, parent) {
    const my = ++subSearch, forKey = meta.ratingKey;
    const wait = openMenu(tr(lang), [{ label: tr("Searching…"), value: null }], () => {}, parent);
    const found = (mc(await ctx.api(`/library/metadata/${forKey}/subtitles`, { language: SUB_LANGS[lang], hearingImpaired: 0, forced: 0 }).catch(() => null)).Stream || [])
      .sort((a, b) => (b.perfectMatch ? 1 : 0) - (a.perfectMatch ? 1 : 0) || (Number(b.score) || 0) - (Number(a.score) || 0));
    if (my !== subSearch || !active || !meta || meta.ratingKey !== forKey || menu !== wait) return;   // moved on meanwhile
    if (!found.length) { openMenu(tr(lang), [{ label: tr("Nothing found"), value: null }], () => {}, parent); return; }
    openMenu(tr(lang), found.slice(0, 40).map((s) => ({
      label: s.title || s.displayTitle || s.providerTitle || "",
      sub: [s.providerTitle, s.perfectMatch ? tr("Perfect match") : "", s.hearingImpaired ? "SDH" : "", s.downloaded ? tr("Downloaded") : ""].filter(Boolean).join(" · "),
      value: s,
    })), (s) => s && downloadSubtitle(s), parent);
  }
  async function downloadSubtitle(s) {
    const forKey = meta.ratingKey, had = new Set(streams.subtitle.map((x) => String(x.id)));
    openMenu(tr("Search for subtitles"), [{ label: tr("Downloading…"), value: null }], () => {});
    const ok = await ctx.put(`/library/metadata/${forKey}/subtitles`, { key: s.key, codec: s.codec || "srt", language: s.language || "",
      hearingImpaired: s.hearingImpaired ? 1 : 0, forced: s.forced ? 1 : 0, providerTitle: s.providerTitle || "" }).then(() => true, () => false);
    // the server fetches it in the background: look for the new subtitle a few times
    for (let i = 0; ok && i < 15; i++) {
      await new Promise((r) => setTimeout(r, 1500));
      if (!active || !meta || meta.ratingKey !== forKey) return;
      const m = (mc(await ctx.api(`/library/metadata/${forKey}`).catch(() => null)).Metadata || [])[0];
      const part = m && (m.Media || []).flatMap((x) => x.Part || []).find((x) => x.id === partId);
      const fresh = part && (part.Stream || []).find((x) => x.streamType === 3 && !had.has(String(x.id)));
      if (fresh) {
        readStreams(part);
        if (menu) closeMenu();
        await setSubtitle(fresh.id);
        return;
      }
    }
    if (active) openMenu(tr("Search for subtitles"), [{ label: ok ? tr("It didn't arrive, try another one") : tr("Couldn't download it"), value: null }], () => {});
  }
  function audioMenu(parent) {
    return openMenu(tr("Audio"), streams.audio.map((a) => ({ label: a.label, value: a.id, selected: a.selected, radio: true })), setAudio, parent);
  }
  function settingsMenu() {
    const me = openMenu(tr("Settings"), [
      { label: tr("Quality"), right: mpvMode ? tr("Original") : QUALITIES[quality].label, value: "quality" },
      { label: tr("Subtitles"), right: subName(), value: "subs" },
      { label: tr("Audio"), right: audioName(), value: "audio" },
      { label: tr("Playback Options"), value: "options" },
    ], (k) => {
      if (k === "quality") qualityMenu(me);
      else if (k === "subs") subsMenu(me);
      else if (k === "audio") audioMenu(me);
      else moreMenu(me);
    });
  }

  const mc = (r) => (r && r.MediaContainer) || {};
  const fmt = (sec) => {
    sec = Math.max(0, Math.floor(sec || 0));
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
  };
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random());
  const duration = () => (meta && meta.duration ? meta.duration / 1000 : (video().duration || 0));

  // Where we are in the film (the stream may restart part-way through after a seek).
  function position() {
    const v = video();
    if (absolute === null) return base + (v.currentTime || 0);
    return absolute ? v.currentTime : base + v.currentTime;
  }

  // ---- the stream -------------------------------------------------------------------
  function streamUrl(offset) {
    const q = QUALITIES[quality];
    const p = new URLSearchParams({
      hasMDE: 1, path: `/library/metadata/${meta.ratingKey}`, mediaIndex: mediaIdx, partIndex: 0,
      protocol: "hls", fastSeek: 1, directPlay: 0, directStream: 1, directStreamAudio: 1,
      subtitleSize: 100, audioBoost: 100, location: "lan", videoQuality: 100,
      maxVideoBitrate: q.bitrate, offset: Math.floor(offset), session, subtitles: "burn", copyts: 1,
      "X-Plex-Session-Identifier": session, "X-Plex-Client-Identifier": ctx.S.clientId,
      "X-Plex-Product": "PlexDeck", "X-Plex-Platform": "Chrome", "X-Plex-Device": "Windows",
      "X-Plex-Token": ctx.S.token,
    });
    if (q.res) p.set("videoResolution", q.res);
    return `${ctx.S.uri}/video/:/transcode/universal/start.m3u8?${p}`;
  }
  function stopTranscode(id) {
    if (id) ctx.api("/video/:/transcode/universal/stop", { session: id }).catch(() => {});
  }
  function load(offset) {
    if (mpvMode) return mpvLoad(offset);
    const old = session;
    session = uuid();
    if (hls) { hls.destroy(); hls = null; }
    stopTranscode(old);
    base = Math.max(0, offset);
    absolute = null;
    $("pSpinner").hidden = false;
    const v = video();
    hls = new Hls({ maxBufferLength: 40, backBufferLength: 60, startPosition: -1 });
    hls.on(Hls.Events.MANIFEST_PARSED, () => { v.play().catch(() => {}); });
    let retried = false;
    hls.on(Hls.Events.ERROR, (_e, d) => {
      if (!d.fatal) return;
      if (!retried) { retried = true; setTimeout(() => load(position()), 800); return; }
      fail();
    });
    hls.loadSource(streamUrl(base));
    hls.attachMedia(v);
  }
  function fail() {
    $("pSpinner").hidden = true;
    const it = meta, at = position();
    if (mpvMode) { window.ppDesktop.nativeFallback({ key: it.ratingKey, resume: true }); return; }
    close(false);
    ctx.fallback(it, at);
  }
  function seekTo(t) {
    t = Math.max(0, Math.min(duration() - 2, t));
    if (mpvMode) { mpvV.currentTime = t; return; }
    const v = video();
    const local = absolute ? t : t - base;
    // Already loaded? jump there; otherwise ask the server for a new stream from that point.
    for (let i = 0; i < v.buffered.length; i++) {
      if (local >= v.buffered.start(i) && local <= v.buffered.end(i) - 1) { v.currentTime = local; return; }
    }
    if (absolute !== false && local >= 0 && local < (v.duration || 0) - 1 && v.seekable.length && local <= v.seekable.end(0)) {
      v.currentTime = local; return;
    }
    load(t);
  }
  // ← / → with the controls hidden: jump by your own amounts (PlexDeck settings → Playback).
  // Only a small hint shows (not the whole bar, which would turn the next ← / → into button
  // moves), and quick presses add up from where the last jump is going.
  const jumpSecs = (back) => { const p = ctx.prefs() || {}; const v = Number(back ? p.jumpBack : p.jumpForward); return v > 0 ? v : back ? 10 : 30; };
  let jumpTarget = null, jumpTotal = 0, jumpTimer = null;
  function jump(back) {
    const d = back ? -jumpSecs(true) : jumpSecs(false);
    jumpTarget = Math.max(0, Math.min(duration() - 2, (jumpTarget != null ? jumpTarget : position()) + d));
    jumpTotal += d;
    seekTo(jumpTarget);
    const a = Math.abs(jumpTotal);
    $("pJumpBy").textContent = `${jumpTotal < 0 ? "−" : "+"}${a < 60 ? tr("{n} s", { n: a }) : fmt(a)}`;
    $("pJumpAt").textContent = `${fmt(jumpTarget)} / ${fmt(duration())}`;
    $("pJump").hidden = false;
    clearTimeout(jumpTimer);
    jumpTimer = setTimeout(endJump, 1500);
  }
  function endJump() { clearTimeout(jumpTimer); $("pJump").hidden = true; jumpTarget = null; jumpTotal = 0; }

  // ---- progress back to Plex -----------------------------------------------------------
  function timeline(state) {
    if (!meta) return;
    const t = Math.round(position() * 1000);
    const mine = session;
    ctx.api("/:/timeline", {
      ratingKey: meta.ratingKey, key: `/library/metadata/${meta.ratingKey}`, state,
      time: t, duration: meta.duration || Math.round(duration() * 1000), playbackTime: t,
      "X-Plex-Session-Identifier": session || "",
    }).then((r) => { if (state !== "stopped" && mine === session) serverEnded(r); }).catch(() => {});
    if (!scrobbled && duration() && position() / duration() > 0.9) {
      scrobbled = true;
      ctx.api("/:/scrobble", { key: meta.ratingKey, identifier: "com.plexapp.plugins.library" }).catch(() => {});
    }
  }

  // The last minute before that: your server's limit for a paused video is known (its owner can
  // read the setting; a friend on a shared server can't, and gets no countdown), so the paused
  // player says when it ends. Pressing Play starts the server's clock again.
  let pauseLimit = 0;     // minutes (0: no limit, or not ours to read)
  let pausedAt = 0, pauseTick = null;
  function readPauseLimit() {
    pauseLimit = 0;
    if (!ctx.S || !ctx.S.owned) return;
    ctx.api("/:/prefs").then((r) => {
      const s = ((r && r.MediaContainer && r.MediaContainer.Setting) || []).find((x) => x.id === "MinutesAllowedPaused");
      pauseLimit = s ? Math.max(0, Number(s.value) || 0) : 0;
    }).catch(() => {});
  }
  function drawPauseEnd() {
    const el = $("pPauseEnd");
    const left = pauseLimit * 60 - (Date.now() - pausedAt) / 1000;
    if (!active || !pauseLimit || !pausedAt || mini || left > 60) { el.hidden = true; return; }
    el.textContent = left > 0 ? tr("Your Plex server stops this video in {time}. Press Play to keep watching.", { time: fmt(Math.ceil(left)) })
      : tr("Your Plex server is stopping this video…");
    el.hidden = false;
  }
  function pauseWatch(paused) {
    clearInterval(pauseTick); pauseTick = null;
    pausedAt = paused && active ? Date.now() : 0;
    if (pausedAt) pauseTick = setInterval(drawPauseEnd, 1000);
    drawPauseEnd();
  }

  // Your server ended this playback: its setting "Terminate Sessions Paused for Longer Than"
  // (Settings → Network), or its owner pressing Stop on the dashboard. The server only says so
  // in its answer to our progress report — the file itself would play on — so, like Plex's own
  // apps, the player closes and shows the server's reason.
  function serverEnded(r) {
    const mc = (r && r.MediaContainer) || r || {};
    if (!active || !mc.terminationCode) return;
    const detail = String(mc.terminationText || "").trim().slice(0, 300);
    close(true, `the server ended it (${mc.terminationCode}${detail ? `: ${detail}` : ""})`, { title: tr("Your Plex server stopped this video"), detail });
  }

  // ---- open / close ---------------------------------------------------------------------
  async function open(item, { resume = false, at = null, native = false, media = null } = {}) {
    if (native && !mpvV) mpvV = MpvVideo();
    if (native) { mpvMode = true; wireEvents(mpvV); }
    plExpected = null; plFor = null;   // our own file change mustn't count as Next / Previous
    // Another episode (Up Next, Next): the old one stops now. It used to play on while the new
    // one loaded (longer since the screen switches first), and its end — credits time, the end
    // of the file — was taken for the new episode's: Up Next came again at once and skipped it.
    fileLoaded = false;
    if (mpvMode && mpvV && active) { mpvV.cmd(["stop"]).catch(() => {}); mpvV.reset(); }
    active = true;
    pauseWatch(false); readPauseLimit();
    $("player").hidden = false;
    $("pSpinner").hidden = false;
    document.body.classList.add("playing");
    const m = (mc(await ctx.api(`/library/metadata/${item.key}`, { includeMarkers: 1, includeChapters: 1 })).Metadata || [])[0];
    if (!m) { close(false, "the server didn't give the item"); return; }
    // Play Version: the chosen one goes first (everything here plays Media[0]); the server's
    // own number for it is what the converted stream asks for
    mediaIdx = 0;
    if (media != null && m.Media && m.Media.length > 1) {
      const i = m.Media.findIndex((x) => String(x.id) === String(media));
      if (i > 0) { mediaIdx = i; m.Media = [m.Media[i], ...m.Media.filter((_, j) => j !== i)]; }
    }
    meta = m;
    scrobbled = false; skipped = new Set(); nextEp = null; upNextShown = false; upNextCancelled = false;
    prefsApplied = false;
    fileLoaded = false; neighboursKnown = false; prevEp = null;
    if (mpvMode) {
      if (fx.speed !== 1) setProp("speed", fx.speed);
      setProp("force-media-title", mediaTitle(m));
    }
    const part = m.Media && m.Media[0] && m.Media[0].Part && m.Media[0].Part[0];
    partId = part ? part.id : null;
    readStreams(part);
    // Titles, like the TV app: show / episode line, or the movie.
    const ep = m.type === "episode";
    $("pTitle").textContent = ep ? m.grandparentTitle : m.title;
    // like the new Plex: "2004 • 1 hour 39 minutes" (episodes: "S4 • E2 • Alex Gives Up")
    const mins = Math.round((m.duration || 0) / 60000), hrs = Math.floor(mins / 60), rest = mins % 60;
    const len = !mins ? "" : [hrs ? (hrs === 1 ? tr("1 hour") : tr("{n} hours", { n: hrs })) : "", rest ? (rest === 1 ? tr("1 minute") : tr("{n} minutes", { n: rest })) : ""].filter(Boolean).join(" ");
    $("pSub").textContent = ep ? `S${m.parentIndex} • E${m.index} • ${m.title}` : [m.year, len].filter(Boolean).join(" • ");
    const rewind = Number((ctx.prefs() || {}).rewindOnResume) || 0;
    const start = at != null ? at : resume && m.viewOffset ? Math.max(0, m.viewOffset / 1000 - rewind) : 0;
    load(start);
    findNext();
    btn = 0; zone = 0;
    showControls(false);
    clearInterval(tlTimer);
    tlTimer = setInterval(() => timeline(video().paused ? "paused" : "playing"), 10000);
  }
  function readStreams(part) {
    const all = (part && part.Stream) || [];
    const pick = (s) => ({ id: s.id, index: s.index, key: s.key || null, label: s.extendedDisplayTitle || s.displayTitle || s.language || tr("Unknown"), selected: !!s.selected,
      language: (s.language || "").toLowerCase(), languageCode: (s.languageCode || "").toLowerCase(), forced: !!s.forced, sdh: !!s.hearingImpaired });
    streams = { audio: all.filter((s) => s.streamType === 2).map(pick), subtitle: all.filter((s) => s.streamType === 3).map(pick) };
  }
  // The next video: the play queue's first (Play Next / Add to Queue / Shuffle), else the episode
  // after this one; the one before it for Previous.
  let nextQueued = false;
  async function findNext() {
    nextQueued = false;
    const q = PlayQueue.peek();
    if (q && String(q) === String(meta.ratingKey)) PlayQueue.drop(q);   // (it's this one)
    const queued = PlayQueue.peek();
    if (queued) {
      try {
        const m = (mc(await ctx.api(`/library/metadata/${queued}`)).Metadata || [])[0];
        if (m) { nextEp = m; nextQueued = true; }
      } catch {}
    }
    if (meta.type !== "episode") { neighboursKnown = true; syncPlaylist(); return; }
    try {
      // (specials where they aired, like Plex: see watchOrder in tv.js; one without a date only
      // when it's playing now)
      const undated = Number(meta.parentIndex) === 0 && !meta.originallyAvailableAt;
      const leaves = watchOrder(mc(await ctx.api(`/library/metadata/${meta.grandparentRatingKey}/allLeaves`)).Metadata || [],
        (ctx.prefs() || {}).specialsInOrder !== false, undated);
      const i = leaves.findIndex((x) => String(x.ratingKey) === String(meta.ratingKey));
      if (!nextQueued) nextEp = i >= 0 ? leaves[i + 1] || null : null;
      prevEp = i > 0 ? leaves[i - 1] : null;
    } catch {}
    neighboursKnown = true;
    syncPlaylist();
  }
  let prevEp = null, mediaIdx = 0;
  // why: what closed it, for the player log ("Back: key Escape", "the back arrow", "the video ended"…)
  // notice: { title, detail } to show on the page you land on (the server ended it)
  function close(changed = true, why = "", notice = null) {
    if (!active) return;
    PlayQueue.endShuffle();
    timeline("stopped");
    active = false;
    pauseWatch(false);
    clearInterval(tlTimer); clearTimeout(hideTimer); clearTimeout(upNextTimer);
    endJump();
    const old = session; session = null;
    if (mpvMode) {
      // The native player lives in its own layer: closing it takes us back to TV mode.
      window.ppDesktop.nativeClose(changed, why, notice);
      return;
    }
    if (hls) { hls.destroy(); hls = null; }
    const v = video(); v.removeAttribute("src"); v.load();
    stopTranscode(old);
    $("player").hidden = true;
    $("pUpNext").hidden = true; $("pSkip").hidden = true; $("pMenu").hidden = true;
    menu = null; controls = false;
    document.body.classList.remove("playing");
    ctx.onClose(changed);
    if (notice && ctx.notice) ctx.notice(notice);
  }
  function playNext() {
    if (!nextEp) return close(true, "next: no next episode");
    const n = nextEp;
    if (nextQueued) PlayQueue.drop(n.ratingKey);
    timeline("stopped");
    clearTimeout(upNextTimer);
    $("pUpNext").hidden = true;
    open({ key: n.ratingKey }, { resume: false });
  }
  function playPrev() {
    if (position() > 15 || !prevEp) return seekTo(0);
    timeline("stopped");
    open({ key: prevEp.ratingKey }, { resume: false });
  }

  // ---- the on-screen controls ------------------------------------------------------------
  function showControls(focusButtons = true) {
    endJump();   // the bar shows the time itself
    controls = true;
    $("player").classList.add("osd");
    if (focusButtons) zone = 0;
    draw();
    armHide();
  }
  // They go after 5 s without a key or a mouse move — but stay while the pointer rests on them
  const pointerOnBars = () => document.body.classList.contains("mouse") && !!document.querySelector(".pbottom:hover, .ptop:hover");
  function armHide() {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      if (video().paused || menu) return;
      if (seekDrag || pointerOnBars()) return armHide();
      hideControls();
    }, 5000);
  }
  // (the pointer goes with them: the next real move of the mouse brings both back)
  function hideControls() { controls = false; scrub = null; $("player").classList.remove("osd"); document.body.classList.remove("mouse"); draw(); }
  // The mouse moved (tv.js: a real move, not a nudge): the bar shows, like with a key
  let pointerAt = 0;
  function pointer() {
    if (!active || mini || menu || Date.now() - pointerAt < 250) return;
    pointerAt = Date.now();
    if (controls) armHide(); else showControls(false);
  }
  function draw() {
    const pos = scrub != null ? scrub : position(), d = duration();
    $("pTime").textContent = fmt(pos);
    $("pLeft").textContent = `-${fmt(d - pos)}`;
    const pct = d ? Math.min(100, (pos / d) * 100) : 0;
    $("pFill").style.width = `${pct}%`;
    $("pKnob").style.left = `${pct}%`;
    $("pBar").classList.toggle("focus", controls && zone === 0);
    $("bPlay").classList.toggle("focus", controls && zone === 0);
    const v = video();
    setIcon($("bPlay"), v.paused ? "play" : "pause");
    document.querySelectorAll("#pButtons .pgroup.right .pb").forEach((el) => {
      el.classList.toggle("focus", controls && zone === 1 && TOP[btn] === el.dataset.b);
    });
    drawSkip();
    $("bChapters").hidden = buttonOff("chapters");
    document.querySelector('.pb[data-b="quality"]').hidden = mpvMode;
    $("bMini").hidden = buttonOff("mini");
    $("bFull").hidden = buttonOff("full");
  }
  const ICONS = {
    play: '<svg viewBox="0 0 24 24"><path d="M7 4l14 8-14 8z"/></svg>',
    pause: '<svg viewBox="0 0 24 24"><path d="M6 4h4v16H6zM14 4h4v16h-4z"/></svg>',
  };
  // A button's icon, put in only when it changes: a new <svg> under the pointer between the
  // mouse button going down and up loses the click (the player redraws several times a second).
  function setIcon(el, name) {
    if (el.dataset.icon === name) return;
    el.dataset.icon = name;
    el.innerHTML = ICONS[name];
  }
  function togglePause() {
    const v = video();
    if (v.paused) v.play().catch(() => {}); else v.pause();
    timeline(v.paused ? "paused" : "playing");
    draw();
  }
  function pressButton(name) {
    if (name === "play") return togglePause();
    if (name === "prev") return playPrev();
    if (name === "next") return nextEp ? playNext() : null;
    if (name === "subs") return subsMenu(null);
    if (name === "audio") return audioMenu(null);
    if (name === "quality") return qualityMenu(null);
    if (name === "more") return settingsMenu();
    if (name === "mini") return setMini(true);
    if (name === "full") return window.ppDesktop.nativeFullScreen();
    if (name === "chapters") return openMenu(tr("Chapters"), (meta.Chapter || []).map((c, i) => ({ label: `${c.tag || tr("Chapter {n}", { n: i + 1 })}  ·  ${fmt(c.startTimeOffset / 1000)}`, value: c.startTimeOffset / 1000, selected: false })), (t) => seekTo(t));
  }
  // Audio / subtitles: the same per-file choice the audio & subtitle tool makes, then restart here.
  async function setAudio(id) {
    if (!partId) return;
    await ctx.put(`/library/parts/${partId}`, { audioStreamID: id, allParts: 1 }).catch(() => {});
    streams.audio.forEach((a) => { a.selected = a.id === id; });
    if (mpvMode) return mpvApplyTracks();   // mpv switches on the spot
    load(position());
  }
  async function setSubtitle(id) {
    if (!partId) return;
    await ctx.put(`/library/parts/${partId}`, { subtitleStreamID: id, allParts: 1 }).catch(() => {});
    streams.subtitle.forEach((s) => { s.selected = s.id === id; });
    if (mpvMode) return mpvApplyTracks();
    load(position());
  }

  // ---- mini player (PC mode) -----------------------------------------------------------------
  // The video shrinks to a corner of the window and Plex is yours again; the app moves the
  // layers, this page just swaps the TV controls for small ones.
  function setMini(on) {
    if (!mpvMode || !FROM_PC) return;
    if (on) { hideControls(); if (menu) { menu = null; $("pMenu").hidden = true; } }
    window.ppDesktop.nativeMini(on);
  }
  function showMini(on) {
    mini = on;
    document.body.classList.toggle("mini", on);
    $("pMini").hidden = !on;
    if (!on) showControls();
    drawMini();
  }
  function drawMini() {
    if (!mini) return;
    const d = duration();
    $("pMiniFill").style.width = `${d ? Math.min(100, (position() / d) * 100) : 0}%`;
    const paused = video().paused;
    $("pMini").classList.toggle("paused", paused);
    setIcon(document.querySelector("#pMini .mm-play"), paused ? "play" : "pause");
  }
  function wireMini() {
    const box = $("pMini");
    box.querySelectorAll("button").forEach((b) => b.addEventListener("click", (e) => {
      e.stopPropagation();
      const m = b.dataset.m;
      if (m === "play") togglePause();
      else if (m === "full") setMini(false);
      else if (m === "close") close(true, "the mini player's close button");
      else if (m === "size") window.ppDesktop.nativeMiniSize();
      drawMini();
    }));
    // Drag it anywhere; let go and it snaps to the nearest corner. Double-click = full size.
    let drag = null;
    box.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || e.target.closest("button")) return;
      drag = { x: e.screenX, y: e.screenY, moved: false };
      box.setPointerCapture(e.pointerId);
    });
    box.addEventListener("pointermove", (e) => {
      if (!drag) return;
      const dx = e.screenX - drag.x, dy = e.screenY - drag.y;
      if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 5) return;
      drag.moved = true;
      box.classList.add("dragging");
      drag.x = e.screenX; drag.y = e.screenY;
      window.ppDesktop.nativeMiniDrag(dx, dy);
    });
    const end = () => {
      if (!drag) return;
      if (drag.moved) window.ppDesktop.nativeMiniDrop();
      drag = null;
      box.classList.remove("dragging");
    };
    box.addEventListener("pointerup", end);
    box.addEventListener("pointercancel", end);
    box.addEventListener("dblclick", (e) => { if (!e.target.closest("button")) setMini(false); });
  }

  // ---- side menu (subtitles, audio, quality, chapters) ------------------------------------
  function openMenu(title, options, onPick, parent = null) {
    if (!options.length) return null;
    menu = { title, options, onPick, parent, focus: Math.max(0, options.findIndex((o) => o.selected)) };
    $("pMenuTitle").textContent = title;
    $("pMenu").hidden = false;
    drawMenu();
    return menu;
  }
  // Back in a sub-menu goes to the menu it came from (like Plex)
  function menuBack() {
    const pa = menu && menu.parent;
    if (pa) { const f = pa.focus; openMenu(pa.title, pa.options, pa.onPick, pa.parent); menu.focus = f; drawMenu(); return; }
    closeMenu();
  }
  function drawMenu() {
    const e = (t) => String(t ?? "").replace(/[&<>"]/g, "");
    $("pMenuList").innerHTML = menu.options.map((o, i) =>
      `<div class="pm ${i === menu.focus ? "focus" : ""} ${o.selected ? "sel" : ""}"><span class="l">${e(o.label)}${o.sub ? `<small>${e(o.sub)}</small>` : ""}</span>`
      + (o.radio ? `<i class="radio"></i>` : o.right != null ? `<span class="r">${e(o.right)}</span>` : "") + `</div>`).join("");
    const el = $("pMenuList").children[menu.focus];
    if (el) el.scrollIntoView({ block: "nearest" });
  }
  function closeMenu() { menu = null; $("pMenu").hidden = true; showControls(); }

  // ---- the mouse -----------------------------------------------------------------------------
  // All the controller does, by mouse (a video started in PC mode has no other way in): a click
  // on the picture pauses, a double-click is full screen (PC mode), the bar seeks on a click or a
  // drag and shows the time under the pointer, the menus pick on a click (a right-click goes
  // back, a click beside them closes them), Up Next plays on a click, ← in the corner goes back.
  let seekDrag = false;
  function wireMouse() {
    const P = $("player"), seek = document.querySelector(".pseek"), bar = $("pBar"), tip = $("pTip"), list = $("pMenuList");
    const OWN = ".pbottom, .ptop, #pSkip, #pUpNext, #pMenu";   // (these have clicks of their own)
    const timeAt = (e) => { const r = bar.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.left) / (r.width || 1))) * duration(); };
    const showTip = (e) => {
      const d = duration();
      if (!d) { tip.hidden = true; return; }
      const t = timeAt(e);
      tip.textContent = fmt(t); tip.style.left = `${(t / d) * 100}%`; tip.hidden = false;
    };
    // the bar
    seek.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || !duration()) return;
      seekDrag = true;
      seek.setPointerCapture(e.pointerId);
      clearTimeout(scrubTimer);
      zone = 0; scrub = timeAt(e);
      showTip(e); draw();
    });
    seek.addEventListener("pointermove", (e) => { showTip(e); if (seekDrag) { scrub = timeAt(e); draw(); } });
    const drop = (go) => {
      if (!seekDrag) return;
      seekDrag = false;
      const t = scrub;
      scrub = null;
      if (go && t != null) seekTo(t);
      draw(); armHide();
    };
    seek.addEventListener("pointerup", () => drop(true));
    seek.addEventListener("pointercancel", () => drop(false));
    seek.addEventListener("pointerleave", () => { if (!seekDrag) tip.hidden = true; });
    // the picture (a moment's wait in PC mode, so a double-click doesn't pause and play again)
    let clickTimer = null;
    P.addEventListener("click", (e) => {
      if (e.button !== 0 || !active || mini) return;
      lastAct = Date.now();
      if (e.target.closest(OWN)) return;   // (a button's own click may just have opened a menu)
      if (menu) { closeMenu(); return; }
      clearTimeout(clickTimer);
      if (e.detail > 1 && mpvMode && FROM_PC) return;   // (the 2nd click of a double-click: full screen)
      clickTimer = setTimeout(() => { if (active && !mini && !menu) { togglePause(); showControls(false); } }, mpvMode && FROM_PC ? 220 : 0);
    });
    P.addEventListener("dblclick", (e) => {
      if (e.button !== 0 || !active || mini || menu || !(mpvMode && FROM_PC) || e.target.closest(OWN)) return;
      clearTimeout(clickTimer);
      window.ppDesktop.nativeFullScreen();
    });
    P.addEventListener("contextmenu", () => { if (active && menu) menuBack(); });
    // the menus: the row under the pointer is the one in focus (only its look changes: a new
    // list under a pressed button would lose the click)
    let at = [0, 0];
    list.addEventListener("mousemove", (e) => {
      if (!menu || (e.screenX === at[0] && e.screenY === at[1])) return;   // (the list moved, not the mouse)
      at = [e.screenX, e.screenY];
      const el = e.target.closest(".pm"), i = el ? [...list.children].indexOf(el) : -1;
      if (i < 0 || i === menu.focus) return;
      menu.focus = i;
      [...list.children].forEach((x, k) => x.classList.toggle("focus", k === i));
    });
    list.addEventListener("click", (e) => {
      const el = e.target.closest(".pm");
      if (e.button !== 0 || !el || !menu) return;
      e.stopPropagation();   // (the picture's click would take the new list for "beside the menu")
      menu.focus = [...list.children].indexOf(el);
      act("OK");
    });
    $("pMenuTitle").addEventListener("click", (e) => { if (menu) { e.stopPropagation(); menuBack(); } });
    $("pUpNext").addEventListener("click", () => { if (active && !$("pUpNext").hidden) playNext(); });
    $("pBack").addEventListener("click", () => { if (active) close(true, "the back arrow (mouse)"); });
  }

  // ---- Skip Intro / Credits, Up Next --------------------------------------------------------
  function markerCheck() {
    if (!meta || (mpvMode && !fileLoaded)) return;   // not before this episode's file is playing
    const pos = position(), ms = pos * 1000;
    const markers = meta.Marker || [];
    const cur = markers.find((mk) => (mk.type === "intro" || mk.type === "credits") && ms >= mk.startTimeOffset && ms < mk.endTimeOffset - 1000);
    const prefs = ctx.prefs() || {};
    const finalCredits = cur && cur.type === "credits" && (cur.final || mk_last(cur));
    // Show Up Next "At the end": the final credits get a Skip Credits button like any others (a
    // scene after them — common in anime — still plays) and Up Next waits for the end
    const atEnd = prefs.upNextAt === "end";
    if (cur && !(finalCredits && nextEp && !atEnd)) {
      const key = `${cur.type}-${cur.startTimeOffset}`;
      if (skipKey !== key) { skipKey = key; skipShownAt = Date.now(); }
      $("pSkip").textContent = cur.type === "intro" ? tr("Skip Intro") : tr("Skip Credits");
      drawSkip();
      const auto = cur.type === "intro" ? prefs.autoSkipIntro : prefs.autoSkipCredits;
      const delay = (cur.type === "intro" ? prefs.skipIntroDelay : prefs.skipCreditsDelay) || 0;
      if (auto && !skipped.has(key) && Date.now() - skipShownAt >= delay * 1000) { skipped.add(key); seekTo(cur.endTimeOffset / 1000); }
    } else if (skipKey) { skipKey = null; if (zone === 2) zone = topVisible().length ? 1 : 0; drawSkip(); draw(); }
    // Up Next: at the final credits, or 30 s before the end.
    const d = duration();
    const creditsStart = finalCredits ? cur.startTimeOffset / 1000 : d - 30;
    if (!atEnd && nextEp && !upNextShown && !upNextCancelled && d && pos >= creditsStart) showUpNext();
  }
  const mk_last = (mk) => (meta.Marker || []).filter((x) => x.type === "credits").pop() === mk;
  // Skip Intro / Credits, like Plex: in the bottom-right corner on its own for 10 s, then only
  // with the controls up — above the option buttons (Up from them reaches it).
  const skipShown = () => !!skipKey && (controls || Date.now() - skipShownAt < 10000);
  function drawSkip() {
    $("pSkip").hidden = !skipShown();
    $("pSkip").classList.toggle("focus", controls && zone === 2);
  }
  function doSkip() {
    const mk = (meta && meta.Marker || []).find((x) => `${x.type}-${x.startTimeOffset}` === skipKey);
    if (mk) { skipped.add(skipKey); seekTo(mk.endTimeOffset / 1000); }
  }
  function showUpNext() {
    upNextShown = true;
    const n = nextEp;
    $("pUpNextTitle").textContent = n.type === "episode" ? `S${n.parentIndex} • E${n.index}  ·  ${n.title}` : n.year ? `${n.title} (${n.year})` : n.title;
    const img = n.thumb ? `${ctx.S.uri}/photo/:/transcode?width=480&height=270&minSize=1&upscale=1&url=${encodeURIComponent(n.thumb)}&X-Plex-Token=${ctx.S.token}` : "";
    $("pUpNextImg").src = img;
    $("pUpNext").hidden = false;
    const pr = ctx.prefs() || {};
    clearInterval(upNextTimer);
    // Auto Play off, or no button pressed for a long time (Passout Protection): wait for OK
    const passout = Number(pr.passoutHours) || 0;
    const asleep = passout && Date.now() - lastAct > passout * 3600000;
    if (pr.autoPlay === false || asleep || sleepEnd) {
      $("pUpNextCount").textContent = asleep ? tr("Still watching? Press OK to play") : tr("Press OK to play");
      return;
    }
    let left = Number(pr.autoPlayCountdown) || 10;
    $("pUpNextCount").textContent = tr("Playing in {n}", { n: left });
    upNextTimer = setInterval(() => {
      left--;
      $("pUpNextCount").textContent = tr("Playing in {n}", { n: left });
      if (left <= 0) { clearInterval(upNextTimer); playNext(); }
    }, 1000);
  }
  function cancelUpNext() { clearInterval(upNextTimer); upNextCancelled = true; $("pUpNext").hidden = true; }

  // ---- input ---------------------------------------------------------------------------------
  let lastAct = Date.now();
  function act(name) {
    lastAct = Date.now();
    if (!active) return false;
    if (name === "VolUp" || name === "VolDown") { changeVolume(name === "VolUp" ? 2 : -2); return true; }
    if (mini) {
      if (name === "Back") setMini(false);
      else if (name === "OK") { togglePause(); drawMini(); }
      return true;
    }
    if (menu) {
      if (name === "Up") menu.focus = Math.max(0, menu.focus - 1);
      else if (name === "Down") menu.focus = Math.min(menu.options.length - 1, menu.focus + 1);
      else if (name === "OK") { const o = menu.options[menu.focus]; const f = menu.onPick; closeMenu(); f(o.value); if (menu) drawMenu(); return true; }
      else if (name === "Back" || name === "Left") { menuBack(); return true; }
      drawMenu();
      return true;
    }
    if (!$("pUpNext").hidden) {
      if (name === "OK") { playNext(); return true; }
      if (name === "Back") { cancelUpNext(); return true; }
    }
    if (!controls) {
      if (name === "OK") {
        if (!$("pSkip").hidden) { doSkip(); return true; }
        togglePause(); showControls(); return true;
      }
      if (name === "Left" || name === "L2") { jump(true); return true; }
      if (name === "Right" || name === "R2") { jump(false); return true; }
      if (name === "Up" || name === "Down") { showControls(); return true; }
      if (name === "L1") { playPrev(); return true; }
      if (name === "R1") { if (nextEp) playNext(); return true; }
      if (name === "Back") { const from = window.ppInputFrom; window.ppInputFrom = ""; close(true, `Back: ${from || "not a key, controller or mouse button"}`); return true; }
      if (name === "Start") { showControls(); pressButton("subs"); return true; }
      return true;
    }
    showControls(false);
    if (name === "Back") { hideControls(); return true; }
    if (zone === 0) {
      if (name === "Up" && topVisible().length) {
        cancelScrub();
        zone = 1;
        if (buttonOff(TOP[btn])) btn = TOP.indexOf(topVisible()[0]);
      }
      else if (name === "Up" && skipShown()) { cancelScrub(); zone = 2; }
      else if (name === "Down") { cancelScrub(); hideControls(); return true; }
      else if (name === "Left" || name === "Right") {
        // Scrub: move a preview point, jump there when you stop (or press A).
        scrub = Math.max(0, Math.min(duration(), (scrub != null ? scrub : position()) + (name === "Left" ? -jumpSecs(true) : jumpSecs(false))));
        clearTimeout(scrubTimer);
        scrubTimer = setTimeout(() => { if (scrub != null) { const t = scrub; scrub = null; seekTo(t); } }, 900);
      } else if (name === "OK" && scrub != null) { clearTimeout(scrubTimer); const t = scrub; scrub = null; seekTo(t); }
      else if (name === "OK") togglePause();
    } else if (zone === 1) {
      if (name === "Down") zone = 0;
      else if (name === "Up" && skipShown()) zone = 2;   // the Skip button above the row
      else if (name === "Left" || name === "Right") {
        const vis = topVisible(), i = vis.indexOf(TOP[btn]);
        const next = vis[Math.max(0, Math.min(vis.length - 1, i + (name === "Left" ? -1 : 1)))];
        if (next) btn = TOP.indexOf(next);
      } else if (name === "OK") pressButton(TOP[btn]);
    } else {   // zone 2: Skip Intro / Credits
      if (name === "Down") zone = topVisible().length ? 1 : 0;
      else if (name === "OK") { doSkip(); zone = topVisible().length ? 1 : 0; }
    }
    draw();
    return true;
  }
  // Volume (the right stick up / down): mpv's own, or the built-in player's. Remembered for the
  // next video (Settings → Volume), like Plex. With passthrough the sound goes to the receiver
  // as it is — its volume, not ours: the pill says so.
  let volNow = null, volHideTimer = null, volSaveTimer = null;
  async function changeVolume(delta) {
    let v;
    if (mpvMode) {
      const fmt = String((await mpvV.cmd(["get_property", "audio-params/format"]).catch(() => "")) || "");
      if (/^spdif/.test(fmt)) return showVolume(null);
      if (volNow == null) volNow = Number(await mpvV.cmd(["get_property", "volume"]).catch(() => 100));
      v = volNow = Math.max(0, Math.min(100, Math.round((Number.isFinite(volNow) ? volNow : 100) + delta)));
      mpvV.cmd(["set_property", "volume", v]).catch(() => {});
    } else {
      const el = video();
      v = Math.max(0, Math.min(100, Math.round(el.volume * 100 + delta)));
      el.volume = v / 100;
    }
    showVolume(v);
    clearTimeout(volSaveTimer);
    volSaveTimer = setTimeout(() => window.ppDesktop.setSetting("defaultVolume", v), 1500);
  }
  // The mouse wheel: the volume, 5 % a notch (up = louder). In a menu (subtitles, audio…) it
  // moves up and down the list instead.
  function wheel(notches) {
    lastAct = Date.now();
    if (!active || !notches) return;
    if (menu && !mini) { for (let i = 0; i < Math.abs(notches); i++) act(notches > 0 ? "Up" : "Down"); return; }
    changeVolume(5 * notches);
  }
  function showVolume(v) {
    $("pVol").classList.toggle("ext", v == null);
    $("pVolText").textContent = v == null ? tr("The receiver sets the volume (passthrough)") : `${v} %`;
    $("pVolFill").style.width = `${v || 0}%`;
    $("pVol").hidden = false;
    clearTimeout(volHideTimer);
    volHideTimer = setTimeout(() => { $("pVol").hidden = true; }, 1500);
  }
  function buttonOff(name) {
    // (no Chapters and no Mini player button, in PC and TV mode: the user's choice, 5.13.3 / 5.13.4)
    if (name === "chapters" || name === "mini") return true;
    if (name === "quality") return mpvMode;
    if (name === "next") return !nextEp;
    if (name === "prev") return !(meta && meta.type === "episode");
    if (name === "full") return !(mpvMode && FROM_PC);
    return false;
  }

  // ---- wiring ---------------------------------------------------------------------------------
  const wired = new WeakSet();
  function wireEvents(v) {
    if (wired.has(v)) return;
    wired.add(v);
    v.addEventListener("loaded", async () => {
      if ((await mpvV.cmd(["get_property", "path"])) === PLACEHOLDER) return;   // only passing through
      fileLoaded = true;
      syncPlaylist();
      mpvApplyTracks();
      const fps = await mpvV.cmd(["get_property", "container-fps"]);
      if (fps) window.ppDesktop.nativeFps(fps);
      setTimeout(drawTech, 2500);   // once the first pictures are out (and a screen switch has settled)
      setTimeout(drawTech, 8000);
    });
    v.addEventListener("error", () => { if (mpvMode && active) fail(); });
    v.addEventListener("playing", () => {
      $("pSpinner").hidden = true;
      if (absolute === null) absolute = base > 20 ? Math.abs(v.currentTime - base) < 20 : true;
      timeline("playing");
    });
    v.addEventListener("waiting", () => { $("pSpinner").hidden = false; });
    v.addEventListener("pause", () => { draw(); drawMini(); if (!mini) showControls(false); pauseWatch(true); });
    v.addEventListener("playing", () => { drawMini(); pauseWatch(false); });
    v.addEventListener("timeupdate", () => { if (controls) draw(); drawMini(); markerCheck(); });
    v.addEventListener("ended", () => {
      if (mpvMode && !fileLoaded) return;   // an old file's end while the next one loads
      const pr = ctx.prefs() || {};
      // Up Next "At the end": its card now, over the last picture (countdown, or Press OK)
      if (pr.upNextAt === "end" && nextEp && !upNextCancelled && !upNextShown && !sleepEnd) { showUpNext(); return; }
      const passout = Number(pr.passoutHours) || 0;
      const waitForOk = pr.autoPlay === false || sleepEnd || (passout && Date.now() - lastAct > passout * 3600000);
      if (nextEp && !upNextCancelled && !waitForOk) playNext();
      else if (nextEp && !upNextCancelled && !$("pUpNext").hidden) { if (sleepEnd) { sleepEnd = false; close(true, "the video ended (sleep timer)"); } }   // Up Next stays, waiting for OK
      else close(true, "the video ended");
    });
  }
  function init(c) {
    ctx = c;
    wireEvents($("video"));
    document.querySelectorAll("#pButtons .pb").forEach((el) => el.addEventListener("click", () => {
      if (buttonOff(el.dataset.b)) return;
      if (el.dataset.b === "play") zone = 0; else { zone = 1; btn = TOP.indexOf(el.dataset.b); }
      pressButton(el.dataset.b);
    }));
    $("pSkip").addEventListener("click", () => doSkip());
    wireMouse();
    wireMini();
  }

  return { init, open, close, act, wheel, pointer, isActive: () => active };
})();

// ---- the play queue, like Plex's: Play Next / Add to Queue, and Shuffle ----------------------
// What plays after the video that's on (before its next episode). Kept in localStorage, which TV
// mode and the native player's controls layer share, per Plex user. A shuffle lasts as long as
// its player: closing it (or starting something else) drops what's left of it.
const PlayQueue = (() => {
  const key = () => userKey("tvQueue");
  const read = () => {
    try { const v = JSON.parse(localStorage.getItem(key()) || "null"); if (v && Array.isArray(v.items)) return v; } catch {}
    return { items: [], shuffle: false };
  };
  const write = (v) => { try { localStorage.setItem(key(), JSON.stringify(v)); } catch {} };
  return {
    items: () => read().items,
    // keys (ratingKeys) at the front (Play Next) or the end (Add to Queue); a leftover shuffle goes
    add(keys, front = false) {
      const v = read(); if (v.shuffle) v.items = [];
      const ks = keys.map(String), rest = v.items.filter((k) => !ks.includes(k));
      write({ items: front ? [...ks, ...rest] : [...rest, ...ks], shuffle: false });
      return read().items.length;
    },
    set(keys, shuffle = false) { write({ items: keys.map(String), shuffle }); },
    peek: () => read().items[0] || null,
    drop(k) { const v = read(); const i = v.items.indexOf(String(k)); if (i >= 0) { v.items.splice(i, 1); write(v); } },
    clear() { write({ items: [], shuffle: false }); },
    endShuffle() { if (read().shuffle) this.clear(); },
  };
})();
