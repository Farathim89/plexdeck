// SPDX-License-Identifier: GPL-3.0-or-later
// ===========================================================================
// Native player: mpv (https://mpv.io), bundled.
//
// mpv plays the file straight from your Plex server — every codec, HDR,
// surround, original subtitles — with no converting. It draws into a
// borderless layer over the window; TV mode's own controls (tv.html in
// "osd" mode) sit on top in a see-through layer, so it looks and works the
// same as the built-in player. We talk to mpv over its JSON control pipe.
// ===========================================================================

const { BrowserWindow, ipcMain, app, screen, session, webContents } = require("electron");
const { spawn, execFile } = require("child_process");
const net = require("net");
const path = require("path");
const fs = require("fs");
const refresh = require("./refresh");

let d = null;           // from main.js: win(), contentBounds(), preload, tvView(), onClosed()
let host = null;        // the window mpv draws into
let osd = null;         // our controls, on top
let origin = "tv";      // where playback started: "tv", "pc" (taken over from Plex Web's player) or "app" (PC mode's own pages)
let mini = false;       // PC mode: playing small in a corner while you browse
let lastFps = 0;        // the video's frame rate (refresh-rate matching after the mini player)
let lastVideo = null;   // { fps, hdrVideo } from Plex, for the screen (see prepareDisplay)
let screenLook = null;  // the screen PlexDeck plays on and how it is: looked at while the player opens
let rateDone = false;   // prepareDisplay() already matched the refresh rate for this video
const now = { paused: false, title: "" };   // for the tray menu
let proc = null, pipe = null, pipeName = null, buf = "", reqId = 0;
const pending = new Map();

// The bundled mpv (inside the app), else one installed on the PC.
function mpvPath() {
  const candidates = [
    path.join(process.resourcesPath || "", "mpv", "mpv.exe"),
    path.join(__dirname, "vendor", "mpv", "mpv.exe"),
    "C:\\Program Files\\MPV Player\\mpv.exe",
  ];
  return candidates.find((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } }) || null;
}
const available = () => !!mpvPath();

// A short log of each playback — what PlexDeck asked for, what the screen did — next to mpv's
// own log of the last video, for when something goes wrong: plexdeck-data\player-log.txt and
// plexdeck-data\mpv\last-video.log (the newest 400 lines / the last video only).
function plog(msg) {
  try {
    const f = path.join(app.getPath("userData"), "player-log.txt");
    let old = "";
    try { old = fs.readFileSync(f, "utf8"); } catch {}
    const lines = (old + `${new Date().toISOString().slice(0, 19).replace("T", " ")}  ${msg}\n`).split("\n");
    fs.writeFileSync(f, lines.slice(-401).join("\n"));
  } catch {}
}

// ---- the two layers --------------------------------------------------------------
// Mini player: 16:9 in a corner of the window, three sizes; corner and size are remembered.
const MINI_WIDTHS = [320, 480, 640];
const CORNERS = ["br", "bl", "tr", "tl"];
function miniPrefs() {
  const m = d.config().miniPlayer || {};
  return { corner: CORNERS.includes(m.corner) ? m.corner : "br", size: [0, 1, 2].includes(m.size) ? m.size : 1 };
}
function miniBounds() {
  const b = d.contentBounds(), m = miniPrefs(), pad = 16;
  const width = Math.max(240, Math.min(MINI_WIDTHS[m.size], Math.round(b.width * 0.6)));
  const height = Math.round((width * 9) / 16);
  return {
    x: m.corner.includes("r") ? b.x + b.width - width - pad : b.x + pad,
    y: m.corner.includes("b") ? b.y + b.height - height - pad : b.y + pad,
    width, height,
  };
}
function place() {
  if (!alive(host)) return;
  const b = mini ? miniBounds() : d.contentBounds();
  host.setBounds(b);
  if (alive(osd)) osd.setBounds(b);
}
function setMini(on) {
  if (!host || origin === "tv" || mini === !!on) return;
  mini = !!on;
  place();
  toOsd({ event: "mini", value: mini });
  if (mini) {
    // Browsing again: Plex gets the keyboard; the screen goes back to its own refresh rate.
    restoreDisplay();
    d.win().focus();
    ((origin === "app" && d.appContents()) || d.plexContents()).focus();
  } else {
    osd.focus();
    if (lastVideo) prepareDisplay();
    else if (d.config().matchRefresh && lastFps) refresh.match(lastFps).then(() => setTimeout(place, 1500));
  }
}
function createLayers() {
  const win = d.win();
  mini = false;
  // mpv draws into this layer through its own child window. Chromium also puts its drawing
  // surface in here as a child window, on top of mpv's: transparent, so it doesn't cover the
  // picture with black (the sound played but the screen stayed black).
  host = new BrowserWindow({
    parent: win, frame: false, show: false, skipTaskbar: true, resizable: false, movable: false,
    minimizable: false, maximizable: false, focusable: false, transparent: true, backgroundColor: "#00000000", hasShadow: false,
  });
  osd = new BrowserWindow({
    parent: host, frame: false, show: false, skipTaskbar: true, resizable: false, movable: false,
    minimizable: false, maximizable: false, transparent: true, backgroundColor: "#00000000", hasShadow: false,
    webPreferences: { preload: d.preload, contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  osd.webContents.on("before-input-event", d.onShortcut);
  osd.webContents.on("will-navigate", (e) => e.preventDefault());
  place();
  for (const ev of ["move", "resize", "maximize", "unmaximize", "enter-full-screen", "leave-full-screen", "restore"]) win.on(ev, place);
  win.on("minimize", onMin);
  win.on("restore", onRestore);
  // Closed from outside (Alt+F4 on the controls, another app closing PlexDeck's windows): the video
  // stops as if you'd pressed Back. It played on without its controls, and the next move of the
  // main window hit the closed layer ("Object has been destroyed", Electron's error box).
  for (const w of [host, osd]) w.on("closed", () => { if (!tearingDown) closedOutside(); });
}
const alive = (w) => !!w && !w.isDestroyed();
function onMin() { if (alive(host)) host.hide(); }
function onRestore() { if (alive(host)) { host.showInactive(); if (alive(osd)) osd.show(); } }
let tearingDown = false;   // our own destroyLayers (not someone closing a layer)
function destroyLayers() {
  const win = d.win();
  for (const ev of ["move", "resize", "maximize", "unmaximize", "enter-full-screen", "leave-full-screen", "restore"]) win.removeListener(ev, place);
  win.removeListener("minimize", onMin);
  win.removeListener("restore", onRestore);
  tearingDown = true;
  try {
    if (alive(osd)) osd.destroy();
    if (alive(host)) host.destroy();
  } finally { tearingDown = false; }
  osd = null; host = null;
}
function closedOutside(why = "a player window was closed from outside") {
  plog(`close: ${why}`);
  stop();
  if (origin === "pc") d.plexContents().send("plex:native-closed");
  else if (origin === "app") d.appClosed(true);
  else d.onClosed(true);   // (where it got to: the page reloads)
}

// ---- mpv and its control pipe -------------------------------------------------------
// mpv's control pipe takes a moment to appear: commands wait for it (up to 8 s).
let pipeReady = null, pipeReadyResolve = null;
function resetPipeReady() { pipeReady = new Promise((r) => { pipeReadyResolve = r; }); }
resetPipeReady();
async function send(command) {
  if (!pipe) await Promise.race([pipeReady, new Promise((r) => setTimeout(r, 8000))]);
  return new Promise((resolve) => {
    if (!pipe) return resolve(null);
    const id = ++reqId;
    pending.set(id, resolve);
    pipe.write(JSON.stringify({ command, request_id: id }) + "\n");
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); resolve(null); } }, 4000);
  });
}
function toOsd(msg) { if (osd && !osd.isDestroyed()) osd.webContents.send("native:event", msg); }
function onLine(line) {
  let m;
  try { m = JSON.parse(line); } catch { return; }
  if (m.request_id && pending.has(m.request_id)) { pending.get(m.request_id)(m); pending.delete(m.request_id); return; }
  if (m.event === "property-change") {
    if (m.name === "pause") now.paused = !!m.data;
    toOsd({ prop: m.name, value: m.data });
  }
  else if (m.event === "end-file") { plog(`mpv: end of file (${m.reason}${m.file_error ? `: ${m.file_error}` : ""})`); toOsd({ event: "end-file", reason: m.reason }); }
  else if (m.event === "file-loaded") { plog("mpv: file loaded"); toOsd({ event: "file-loaded" }); armSpdifGuard(); }
  else if (m.event === "start-file") watchSound();
  else if (m.event === "log-message") {
    // "Trying stereo spdif-ac3 (16/16 bits) @ 48000hz (exclusive) -> unsupported"
    const no = m.prefix === "ao/wasapi" && /Trying .*\bspdif-([a-z0-9-]+) .*-> unsupported/.exec(m.text || "");
    if (no) spdifRefused(no[1]);
  }
}
function connectPipe(tries = 0) {
  const c = net.connect(pipeName);
  c.on("connect", () => {
    pipe = c;
    pipeReadyResolve();
    for (const [i, prop] of ["time-pos", "pause", "duration", "paused-for-cache", "track-list", "eof-reached", "playlist-pos"].entries()) {
      send(["observe_property", i + 1, prop]);
    }
    // Windows' media controls and the keyboard's media keys (mpv shows up in Windows' media
    // overlay by itself). Next / Previous go through mpv's playlist, see tv-player.js.
    for (const [key, cmd] of [["PLAY", "set pause no"], ["PAUSE", "set pause yes"], ["PLAYPAUSE", "cycle pause"]]) send(["keybind", key, cmd]);
  });
  c.on("data", (chunk) => {
    buf += chunk.toString("utf8");
    let n;
    while ((n = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, n); buf = buf.slice(n + 1); if (line.trim()) onLine(line); }
  });
  c.on("error", () => { if (!pipe && tries < 40 && proc) setTimeout(() => connectPipe(tries + 1), 150); });
  c.on("close", () => { if (pipe === c) pipe = null; });
}

// Passthrough guard: some outputs (optical S/PDIF) can't take E-AC3 / TrueHD / DTS-HD, and
// mpv then waits for ever — no sound device, the picture stuck at 0:00. If a video hasn't got
// its sound going a few seconds after it loads, step passthrough down (AC3 / DTS, then none).
let spdifTimer = null;
// Passthrough that couldn't open the sound device (the receiver / TV off), and what worked
// instead: the next videos start with that at once — while the sound devices are the same (the
// receiver coming back changes the list, and passthrough is tried again).
let spdifFallback = null;   // { from, to, devs }
const getProp = async (p) => { const r = await send(["get_property", p]); return r && r.error === "success" ? r.data : null; };
const audioDevices = async () => JSON.stringify(((await getProp("audio-device-list")) || []).map((x) => x.name));
// Without passthrough the sound device isn't taken for ourselves, unless the speaker setting asks for it.
const exclusiveWithoutSpdif = () => !!soundProps({ ...d.config(), passthrough: "off" }, lastSound)["audio-exclusive"];
// The quick way, for a device that says no outright (a monitor's speakers, with passthrough
// set up for the receiver): mpv's sound output says which format the device refused. We listen
// to it while a video starts, and half a second later — no sound device yet — that format comes
// off the list, so mpv decodes it itself. (Waiting for the guard below took about six seconds
// at every start of the first video.)
let soundLogTimer = null, refusedTimer = null;
function watchSound() {
  if (!d.config().passthrough || d.config().passthrough === "off") return;
  send(["request_log_messages", "v"]);
  clearTimeout(soundLogTimer);
  soundLogTimer = setTimeout(() => { if (pipe) send(["request_log_messages", "no"]); }, 15000);
}
function spdifRefused(codec) {
  clearTimeout(refusedTimer);
  refusedTimer = setTimeout(async () => {
    if (!pipe) return;
    const [ao, spdif] = await Promise.all([getProp("current-ao"), getProp("audio-spdif")]);
    if (ao || !spdif) return;   // the sound is out after all (DTS-HD → its DTS core), or passthrough is off already
    // Dolby Digital is what every passthrough output takes: one that refuses it (a monitor, a
    // headset) takes none, so passthrough goes off altogether — and the device is shared again.
    // Otherwise only that format comes off (a TV's ARC without TrueHD; DTS takes DTS-HD with it).
    const drop = codec === "dts" ? ["dts", "dts-hd"] : [codec];
    const next = codec === "ac3" ? "" : spdif.split(",").filter((x) => x && !drop.includes(x)).join(",");
    if (next === spdif) return;
    plog(`sound: this sound device doesn't take ${codec} passthrough — now ${next || "off"}`);
    const devs = await audioDevices();
    spdifFallback = { from: spdifFallback && spdifFallback.devs === devs && spdifFallback.to === spdif ? spdifFallback.from : spdif, to: next, devs };
    if (!next) await send(["set_property", "audio-exclusive", exclusiveWithoutSpdif()]);
    await send(["set_property", "audio-spdif", next]);
  }, 500);
}
function armSpdifGuard(delay = 2000, tries = 0) {
  clearTimeout(spdifTimer);
  if (!d.config().passthrough || d.config().passthrough === "off") return;
  spdifTimer = setTimeout(async () => {
    if (!pipe) return;
    const [ao, aid, paused, buffering, spdif] = await Promise.all([getProp("current-ao"), getProp("aid"), getProp("pause"), getProp("paused-for-cache"), getProp("audio-spdif")]);
    if (ao || aid === false || aid === "no" || !spdif) return;   // the sound is out, or there's none to play
    if (paused || buffering) { if (tries < 30) armSpdifGuard(1000, tries + 1); return; }   // look again once it plays
    // No sound device yet: stuck only if the picture doesn't move either. (The position alone
    // doesn't tell: a resumed video starts far from 0 — that read as playing, and a TrueHD film
    // resumed with the receiver off stayed frozen.)
    const t1 = await getProp("time-pos");
    await new Promise((r) => setTimeout(r, 700));
    const t2 = await getProp("time-pos");
    if (!pipe || (await getProp("current-ao")) || (await getProp("pause")) || (t1 != null && t2 != null && t2 > t1 + 0.3)) return;
    const next = /eac3|truehd|dts-hd/.test(spdif) ? "ac3,dts" : "";
    plog(`sound: passthrough ${spdif} couldn't open the sound device — now ${next || "off"}`);
    const devs = await audioDevices();
    spdifFallback = { from: spdifFallback && spdifFallback.devs === devs && spdifFallback.to === spdif ? spdifFallback.from : spdif, to: next, devs };
    if (!next) await send(["set_property", "audio-exclusive", exclusiveWithoutSpdif()]);
    await send(["set_property", "audio-spdif", next]);
    if (next) armSpdifGuard();   // still nothing? then without passthrough
  }, delay);
}

// TrueHD passthrough and seeking: FFmpeg's TrueHD packer carries its timing over a seek, so the
// first frames after one go to the receiver malformed ("Unusual frame timing", FFmpeg ticket
// #9569) and the sound can drop out. So with TrueHD going to the receiver, a seek runs with the
// sound off and the sound comes back fresh, like at the start of a video. Quick presses in a row
// become one seek (the receiver locks on once), and seeks go one at a time, the newest winning.
let seekChain = Promise.resolve(), seekLatest = null;
function seek(command) {
  seekLatest = command;
  const stale = () => seekLatest !== command && command[2] === "absolute";   // (a relative one still counts)
  const run = async () => {
    if (stale()) return null;
    const [codec, spdif] = await Promise.all([getProp("current-tracks/audio/codec"), getProp("audio-spdif")]);
    if (codec !== "truehd" || !String(spdif || "").split(",").includes("truehd")) return send(command);
    await new Promise((r) => setTimeout(r, 300));
    if (stale()) return null;
    const aid = await getProp("current-tracks/audio/id");
    await send(["set_property", "aid", "no"]);
    const r = await send(command);
    if (aid != null) await send(["set_property", "aid", aid]);
    return r;
  };
  return (seekChain = seekChain.then(run, run));
}

// ---- the sound device ------------------------------------------------------------------
// The device Windows plays to now (mpv takes Windows' default one): its name and what it is.
// Passthrough (Dolby / DTS as they are) and Audio Channels (the device to ourselves, exclusive
// mode) are for a receiver or speakers. Headphones and headsets stayed silent with them — also
// virtual ones like SteelSeries Sonar, which pass the sound on to a headset with their own
// surround: those get the sound the normal way, decoded by mpv and mixed by Windows.
// Asked without PowerShell (a hidden one at every video looks like an attack to security
// programs): one of PlexDeck's own pages says which device is Windows' default ("Default - DELL
// AW2723DF (NVIDIA High Definition Audio)"), and Windows' list of sound devices in the registry
// says what that one is (reg.exe, read only). About 0.1 s.
const RENDER_KEY = "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\MMDevices\\Audio\\Render";
const PKEY_NAME = "{a45c254e-df1c-4efd-8020-67d146a850e0},2", PKEY_IFACE = "{b3f8fa53-0004-438e-9003-51a46e139bfc},6", PKEY_FORM = "{1da5d803-d492-4edd-8c23-e0c0ffee7f0e},0";
// (One read per value: all of Windows' sound-device list at once took reg.exe 3 seconds, and
// the video waited for it — 5.13.4. These four together take about 0.1 s.)
function regValues(name) {
  return new Promise((resolve) => {
    execFile("reg", ["query", RENDER_KEY, "/s", "/v", name], { windowsHide: true, timeout: 5000, maxBuffer: 8 << 20 }, (_err, out) => resolve(String(out || "")));
  });
}
async function renderDevices() {
  const outs = await Promise.all(["DeviceState", PKEY_NAME, PKEY_IFACE, PKEY_FORM].map(regValues));
  const devs = new Map();
  for (const out of outs) {
    let cur = null;
    for (const line of out.split(/\r?\n/)) {
      if (line.startsWith("HKEY_")) {
        const m = /\\Render\\(\{[0-9a-f-]+\})(\\Properties)?$/i.exec(line.trim());
        cur = m ? devs.get(m[1]) || devs.set(m[1], { guid: m[1] }).get(m[1]) : null;
        continue;
      }
      const v = cur && /^\s{4}(.+?)\s{4}(REG_\w+)\s{4}(.*)$/.exec(line);
      if (!v) continue;
      if (v[1] === "DeviceState") cur.state = parseInt(v[3], 16) || 0;
      else if (v[1] === PKEY_NAME) cur.name = v[3].trim();
      else if (v[1] === PKEY_IFACE) cur.iface = v[3].trim();
      else if (v[1] === PKEY_FORM) cur.formFactor = parseInt(v[3], 16) || 0;
    }
  }
  return [...devs.values()].filter((x) => (x.state & 0xf) === 1 && x.name);   // (1: in use, plugged in)
}
// Chromium's name for Windows' default output, from any of our own pages that is up.
const DEFAULT_LABEL_JS = `navigator.mediaDevices.enumerateDevices().then((l) => ((l.find((x) => x.kind === "audiooutput" && x.deviceId === "default") || {}).label || ""))`;
async function defaultSoundLabel() {
  for (const c of webContents.getAllWebContents()) {
    try {
      if (c.isDestroyed() || c.isLoading() || !c.getURL().startsWith("file:")) continue;
      const label = await Promise.race([c.executeJavaScript(DEFAULT_LABEL_JS, true), new Promise((r) => setTimeout(() => r(""), 1500))]);
      if (label) return String(label);
    } catch {}
  }
  return "";
}
// (Windows' endpoint form factors: 3 headphones, 5 headset, 6 handset)
const HEADPHONES = new Set([3, 5, 6]);
let lastSound = null;   // the device at the last look: { id, name, formFactor, headphones }
// Which of Windows' devices a page's "Default - Headphones (2- Arctis Nova Pro Omni) (1038:2290)"
// is. The words before the name are in your language, USB devices get their ids added, and a
// device Windows has seen twice gets "2- " in front of its second half: so the name is matched
// at the end, without those. Then by the first half alone, when that leaves no doubt what it is.
function deviceForLabel(label, devs) {
  const text = String(label || "").replace(/ \([0-9a-f]{4}:[0-9a-f]{4}\)$/i, "").replace(/\((\d+)- /g, "(");
  if (!text) return null;
  const full = (x) => (x.iface ? `${x.name} (${x.iface})` : x.name);
  const exact = devs.filter((x) => text.endsWith(full(x))).sort((x, y) => full(y).length - full(x).length)[0];
  if (exact) return exact;
  const byName = devs.filter((x) => text.includes(`${x.name} (`));
  const kinds = new Set(byName.map((x) => HEADPHONES.has(Number(x.formFactor) || 0)));
  return kinds.size === 1 ? byName.sort((x, y) => y.name.length - x.name.length)[0] : null;
}
async function soundOutput() {
  try {
    const [label, devs] = await Promise.all([defaultSoundLabel(), renderDevices()]);
    const dev = deviceForLabel(label, devs);
    if (!dev) return null;
    const formFactor = Number(dev.formFactor) || 0;
    return (lastSound = { id: `{0.0.0.00000000}.${dev.guid}`, name: dev.name, formFactor, headphones: HEADPHONES.has(formFactor) });
  } catch { return null; }
}
// mpv's sound options for your settings on that device.
function soundProps(c, out) {
  const p = { "audio-spdif": "", "audio-exclusive": false, "audio-channels": "auto-safe" };
  if (out && out.headphones) return p;
  if (c.passthrough === "dolby-dts") Object.assign(p, { "audio-spdif": "ac3,eac3,dts", "audio-exclusive": true });
  if (c.passthrough === "all") Object.assign(p, { "audio-spdif": "ac3,eac3,dts,dts-hd,truehd", "audio-exclusive": true });
  // Speakers: Automatic = Windows' speaker setup for the device. Stereo / 5.1 / 7.1 work whatever
  // Windows is set to — only possible with the device to ourselves (exclusive mode; in shared
  // mode Windows keeps its own layout, e.g. 5.1 even when stereo is asked for). 5.1 / 7.1 mean
  // "up to": a 5.1 or stereo source goes out as it is (the receiver can then upmix it its way).
  const layouts = { stereo: "stereo", "5.1": "5.1,stereo", "7.1": "7.1,5.1,stereo" }[c.audioChannels];
  if (layouts) Object.assign(p, { "audio-channels": layouts, "audio-exclusive": true });
  return p;
}
const soundArgs = (c, out) => Object.entries(soundProps(c, out)).map(([k, v]) => `--${k}=${v === true ? "yes" : v === false ? "no" : v}`);
// Before each video: the sound as it should be for the device Windows plays to now (it may have
// changed since the last video — headphones on, the receiver back).
let soundLook = null;   // a look started early (when the player opens), used by the first video
async function applySound() {
  const look = soundLook || soundOutput();
  soundLook = null;
  const out = await look;
  const want = soundProps(d.config(), out || lastSound);
  for (const [k, v] of Object.entries(want)) if ((await getProp(k)) !== v) await send(["set_property", k, v]);
  plog(out ? `sound: ${out.name || out.id}${out.headphones ? " — headphones: no passthrough, Windows' own channels" : ""}` : "sound: couldn't read the sound device");
}

// mpv options from PlexDeck's settings (picture, sound, subtitles).
function settingsArgs(c) {
  const a = ["--vo=gpu-next"];
  a.push(`--target-colorspace-hint=${c.hdr === false ? "no" : "yes"}`);
  a.push(`--hwdec=${c.hwDecode === "off" ? "no" : c.hwDecode === "d3d11" ? "d3d11va" : "auto-safe"}`);
  a.push(...soundArgs(c, lastSound));
  const vol = Number(c.defaultVolume);   // 0 is a real choice (it was taken as "not set" → 100)
  a.push(`--volume=${Number.isFinite(vol) && c.defaultVolume !== "" && c.defaultVolume != null ? Math.max(0, Math.min(100, vol)) : 100}`);
  const size = { Small: 0.8, Normal: 1, Large: 1.3, Huge: 1.6 }[c.subSize] || 1;
  const colour = { White: "#FFFFFF", Yellow: "#FFE14D", Cyan: "#7FE7FF", Green: "#8CFF8C", Gray: "#C8C8C8" }[c.subColor] || "#FFFFFF";
  a.push(`--sub-scale=${size}`, `--sub-color=${colour}`, `--sub-pos=${c.subPosition === "Raised" ? 88 : 100}`);
  if (c.subBackground) a.push("--sub-border-style=background-box", "--sub-back-color=#B0000000");
  return a;
}

const hwndOf = (w) => { const b = w.getNativeWindowHandle(); return process.arch === "x64" ? b.readBigUInt64LE(0).toString() : String(b.readUInt32LE(0)); };

// ---- the screen while a video plays (like a Shield) -----------------------------------
// Before the video starts (its frame rate and HDR from Plex), by your settings: the screen's
// full resolution (a 4K TV the PC runs at 1080p), a refresh rate that fits the video, Windows
// HDR on for HDR videos. Only in full screen, only the screen PlexDeck is on. Put back when the
// player closes (or goes small). While switched it's written down, so a crash is undone at the
// next start.
const DISPLAY_FILE = () => path.join(app.getPath("userData"), "display-restore.json");
function rememberDisplay() {
  const info = refresh.pending();
  try { if (info) fs.writeFileSync(DISPLAY_FILE(), JSON.stringify(info)); else fs.rmSync(DISPLAY_FILE(), { force: true }); } catch {}
}
// The main window fills the screen again after the screen changed (and the layers follow).
function refit() {
  const win = d.win();
  if (win && !win.isDestroyed() && win.isFullScreen()) {
    const b = screen.getDisplayMatching(win.getBounds()).bounds, w = win.getBounds();
    if (w.x !== b.x || w.y !== b.y || w.width !== b.width || w.height !== b.height) win.setBounds(b);
  }
  place();
}
// The settings that read or switch the screen through Windows (refresh.js, a hidden PowerShell).
// With none of them on, a video starts without any PowerShell.
const screenSettings = (c) => !!(c.videoNativeRes || c.autoHdr || c.matchRefresh || c.rtxHdr);
// The screen the player is on, as Electron knows it: { w, h, hz, hdr } (for the line under the title).
function screenByElectron() {
  try {
    const win = d.win();
    const s = screen.getDisplayMatching((alive(host) ? host : win).getBounds());
    const hdr = /transfer:\s*(PQ|HLG|SMPTE|ST2084|SCRGB|HDR)/i.test(String(s.colorSpace || "")) ? 1 : 0;
    return { w: Math.round(s.size.width * s.scaleFactor), h: Math.round(s.size.height * s.scaleFactor), hz: Math.round(s.displayFrequency) || 0, hdr };
  } catch { return null; }
}
async function prepareDisplay() {
  const c = d.config(), win = d.win();
  if (!lastVideo || mini || !proc || !win.isFullScreen()) return 0;
  if (!c.videoNativeRes && !c.autoHdr && !c.matchRefresh) return 0;
  const s = await (screenLook || (screenLook = Promise.resolve(restoring).then(() => refresh.look(hwndOf(win)))));
  plog(s ? `screen: ${s.dev} ${s.w}x${s.h} ${s.hz} Hz, HDR ${s.hdr === 1 ? "on" : s.hdr === 0 ? "off" : "not possible"}` : "screen: couldn't read it");
  if (!s || !proc) return 0;
  if (lastVideo.fps && c.matchRefresh) rateDone = true;
  const before = { w: s.w, h: s.h };
  const done = await refresh.prepare(s, { ...lastVideo, native: !!c.videoNativeRes, matchRate: !!c.matchRefresh, autoHdr: !!c.autoHdr && c.hdr !== false });
  plog(done ? `screen switched: ${done.mode ? `${done.mode.w}x${done.mode.h} ${done.mode.hz} Hz` : "same mode"}${done.hdr ? ", HDR on" : ""}` : "screen: nothing to switch");
  rememberDisplay();
  if (!done) return 0;
  // The TV (and a receiver in between) take a moment to show the new signal: the video loads
  // meanwhile and starts after this long — a new refresh rate is quick, a new resolution or HDR
  // takes longer. The window fills the screen again as it settles.
  setTimeout(refit, 1200); setTimeout(refit, 2800);
  return done.hdr || !done.mode || done.mode.w !== before.w || done.mode.h !== before.h ? 2500 : 1500;
}
// NVIDIA's AI picture (an RTX card, through Windows' video processor, mpv's d3d11vpp): Super
// Resolution upscales a video smaller than the screen (like a Shield's AI upscaling); Video HDR
// turns SDR into HDR — only when the screen shows HDR, else it'd be turned back into SDR.
// Needs the GPU's own decoding (d3d11va); without it mpv drops the filter and plays on.
async function setRtx({ width, height, rtxHdr }) {
  const c = d.config(), parts = [];
  if (c.hwDecode !== "off" && host) {
    const b = host.getBounds(), sf = screen.getDisplayMatching(b).scaleFactor;
    const k = width && height ? Math.min((b.width * sf) / width, (b.height * sf) / height) : 0;
    if (c.rtxUpscale && k > 1.1) parts.push(`scale=${Math.min(4, k).toFixed(3)}`, "scaling-mode=nvidia");
    if (rtxHdr) {
      const s = await (screenLook || (screenLook = refresh.look(hwndOf(d.win()))));
      if (s && s.hdr === 1) parts.push("nvidia-true-hdr");
    }
  }
  const vf = parts.length ? `d3d11vpp=${parts.join(":")}` : "";
  plog(`video filter: ${vf || "none"}`);
  await send(["set_property", "vf", vf]);
}
let restoring = null;   // the screen being put back (quitting waits for it)
function restoreDisplay() {
  screenLook = null;
  if (!refresh.pending()) return;
  plog("screen: putting it back");
  // The note goes only once it's done: PlexDeck closing meanwhile (MediaDeck quitting it right
  // after a film) left Windows HDR on with nothing to remember it. What can't go back now (the
  // TV off) stays noted, and the next start tries again.
  restoring = refresh.restore().then((left) => {
    if (refresh.pending()) rememberDisplay();   // the next video switched it again meanwhile
    else try { if (left) fs.writeFileSync(DISPLAY_FILE(), JSON.stringify(left)); else fs.rmSync(DISPLAY_FILE(), { force: true }); } catch {}
    plog(left ? "screen: couldn't put it all back (screen off?), the next start tries again" : "screen: put back");
    setTimeout(refit, 1500); setTimeout(refit, 3500);
  }).finally(() => { restoring = null; });
}

// Start playing: the layers, mpv inside the bottom one, our controls loaded on top.
function open(item) {
  const exe = mpvPath();
  if (!exe) return false;
  if (proc) stop();
  resetPipeReady();
  const mpvDir = path.join(app.getPath("userData"), "mpv");
  try { fs.mkdirSync(path.join(mpvDir, "cache"), { recursive: true }); } catch {}
  createLayers();
  const wid = hwndOf(host);
  pipeName = `\\\\.\\pipe\\plexplayer-mpv-${process.pid}-${Date.now()}`;
  const args = [
    `--wid=${wid}`, `--input-ipc-server=${pipeName}`, "--idle=yes", "--force-window=yes",
    "--no-osc", "--osd-level=0", "--no-input-default-bindings", "--input-vo-keyboard=no", "--no-input-cursor",
    "--cursor-autohide=always", "--hwdec=auto-safe", "--keep-open=always", "--cache=yes", "--media-controls=yes",
    "--demuxer-max-bytes=200MiB", "--audio-display=no", "--no-terminal", "--sub-auto=no",
    // mpv's own settings and caches live in PlexDeck's data folder (for the portable
    // version: inside its folder), not in %APPDATA% / %LOCALAPPDATA%\mpv.
    `--config-dir=${mpvDir}`, `--gpu-shader-cache-dir=${path.join(mpvDir, "cache")}`, `--icc-cache-dir=${path.join(mpvDir, "cache")}`,
    `--watch-later-dir=${path.join(mpvDir, "watch_later")}`, `--log-file=${path.join(mpvDir, "last-video.log")}`,
    ...settingsArgs(d.config()),
  ];
  now.paused = false; now.title = ""; lastFps = 0; lastVideo = null; rateDone = false;
  soundLook = soundOutput();   // which sound device: ready by the time the video's details are in
  // which screen, and how it is now — ready by the time the video's details are in
  const win = d.win();
  // (after the last video's screen is put back — else it reads HDR still on and doesn't switch)
  // (only with a screen setting that needs it: the look is a hidden PowerShell, see refresh.js)
  screenLook = win.isFullScreen() && screenSettings(d.config()) ? Promise.resolve(restoring).then(() => refresh.look(hwndOf(win))) : null;
  plog(`open: ${origin} mode, item ${item.key}, ${d.win().isFullScreen() ? "full screen" : "in a window"}`);
  const child = proc = spawn(exe, args, { windowsHide: true, stdio: "ignore" });
  // Only if it's still the current mpv: the previous one closes a moment after the next one
  // starts, and must not make us forget the new one (then it never got stopped, and played on).
  child.on("exit", (code) => { plog(`mpv: exited (${code})`); if (proc !== child) return; proc = null; pipe = null; if (osd) toOsd({ event: "mpv-exit" }); });
  host.showInactive();
  // What to play goes along in the address, so the controls have it as soon as they're ready.
  osd.loadFile(path.join(__dirname, "tv.html"), { query: {
    osd: "1", key: String(item.key || ""), resume: item.resume ? "1" : "0", at: item.at != null ? String(item.at) : "", pc: origin !== "tv" ? "1" : "0",
    media: /^\d+$/.test(String(item.media || "")) ? String(item.media) : "",   // a version (Play Version)
  } });
  osd.webContents.once("did-finish-load", () => { osd.show(); osd.focus(); });
  setTimeout(() => connectPipe(), 200);
  return true;
}
function stop() {
  clearTimeout(spdifTimer); clearTimeout(soundLogTimer); clearTimeout(refusedTimer);
  restoreDisplay();
  if (pipe) { try { pipe.write(JSON.stringify({ command: ["quit"] }) + "\n"); } catch {} }
  const p = proc;
  setTimeout(() => { try { if (p && !p.killed) p.kill(); } catch {} }, 800);
  proc = null; pipe = null;
  // Back to the main window BEFORE the layers go. With the focused controls gone, Windows
  // looked for another window to activate (the video layer can't take focus) and sometimes
  // picked one outside PlexDeck — then the taskbar stayed on top of PlexDeck's full screen
  // (Windows only hides it for the window in front). Only when PlexDeck is in front anyway.
  const win = d.win(), focused = BrowserWindow.getFocusedWindow();
  const front = !!focused && (focused === osd || focused === host || focused === win) && win && !win.isDestroyed() && win.isVisible() && !win.isMinimized();
  if (front) win.focus();
  destroyLayers();
  if (front) setTimeout(() => { if (!win.isDestroyed() && !proc && !BrowserWindow.getFocusedWindow()) { win.moveTop(); win.focus(); } }, 200);
}

// What the sound device gets from a 7.1 source with your settings: a second of silent
// test tone, then mpv says which device and layout it opened ("5.1 · DENON-AVR").
let audioInfo = null;
async function probeAudio() {
  // (headphones: the normal way, like a video gets it — see soundProps)
  const snd = await soundOutput();
  const audioArgs = soundArgs(d.config(), snd).filter((x) => /^--audio-(channels|exclusive)/.test(x));
  const key = `${snd ? snd.id : ""} ${audioArgs.join(" ")}`;
  if (audioInfo && audioInfo.key === key && Date.now() - audioInfo.at < 30000) return audioInfo;
  const exe = mpvPath();
  if (!exe) return null;
  const args = ["--no-config", "--vo=null", "--volume=0", "--length=0.4", "--msg-level=all=no,cplayer=info,ao/wasapi=v", ...audioArgs,
    "av://lavfi:sine=frequency=440:sample_rate=48000,aformat=channel_layouts=7.1"];
  return new Promise((resolve) => {
    let out = "";
    const p = spawn(exe, args, { windowsHide: true });
    p.stdout.on("data", (b) => { out += b; });
    p.stderr.on("data", (b) => { out += b; });
    const done = () => {
      const ao = /AO: \[\w+\] (\d+)Hz (\S+) (\d+)ch/.exec(out);
      const dev = /Selecting device '[^']*' \((.+)\)\s*$/m.exec(out);
      audioInfo = ao ? { key, at: Date.now(), layout: ao[2], channels: Number(ao[3]), headphones: !!(snd && snd.headphones),
        device: dev ? dev[1].replace(/ \((?:NVIDIA|AMD|Intel|Realtek|SteelSeries Sonar Virtual Audio Device)[^)]*\)$/i, "") : "" } : null;
      resolve(audioInfo);
    };
    p.on("exit", done);
    p.on("error", () => resolve(null));
    setTimeout(() => { try { p.kill(); } catch {} }, 8000);
  });
}

function init(deps) {
  d = deps;
  // PlexDeck closed while a video had the screen switched: put it back (only what's still ours)
  let saved = null;
  try { saved = fs.readFileSync(DISPLAY_FILE(), "utf8"); fs.rmSync(DISPLAY_FILE(), { force: true }); } catch {}
  try {
    if (saved) refresh.restoreAfterCrash(JSON.parse(saved)).then((left) => {
      if (left) try { fs.writeFileSync(DISPLAY_FILE(), JSON.stringify(left)); } catch {}   // still off: next time
      plog(left ? "start: the screen PlexDeck switched isn't back yet (off?), trying again next start" : "start: put the screen back from last time");
    });
  } catch {}
  ipcMain.handle("native:audio-info", (e) => {
    const tv = d.tvView();
    if (!tv || e.sender !== tv.webContents || proc) return audioInfo;   // not while a video plays
    return probeAudio();
  });
  const fromOsd = (e) => osd && e.sender === osd.webContents;
  ipcMain.handle("native:available", () => available());
  // The controls tell us the video's frame rate once it's loaded.
  // The controls, just before loading the video: its frame rate and HDR from Plex. Answers once
  // the screen is ready (switched or not).
  ipcMain.handle("native:prepare", async (e, v) => {
    if (!fromOsd(e)) return false;
    const c = d.config(), fps = Number(v && v.fps), hdr = !!(v && v.hdr);
    // RTX Video HDR makes an SDR video HDR — so the screen gets Windows HDR for it too
    const rtxHdr = !hdr && !!c.rtxHdr && c.hwDecode !== "off" && c.hdr !== false;
    lastVideo = { fps: fps > 10 && fps < 130 ? fps : 0, hdrVideo: hdr || rtxHdr };
    plog(`prepare: ${lastVideo.fps || "?"} fps, ${hdr ? "HDR" : "SDR"}, ${Number(v && v.width) || "?"}x${Number(v && v.height) || "?"}`);
    let settle = 0;
    const sound = applySound().catch((err) => plog(`sound failed: ${err && err.message}`));
    try { settle = await prepareDisplay(); } catch (err) { plog(`prepare failed: ${err && err.message}`); }
    await sound;
    try {
      if (spdifFallback) {
        const devs = await audioDevices();
        if (devs !== spdifFallback.devs) spdifFallback = null;   // other sound devices now: try passthrough again
        else if ((await getProp("audio-spdif")) === spdifFallback.from) {
          if (!spdifFallback.to) await send(["set_property", "audio-exclusive", exclusiveWithoutSpdif()]);
          await send(["set_property", "audio-spdif", spdifFallback.to]);
          plog(`sound: passthrough ${spdifFallback.to || "off"} (it couldn't open this sound device before)`);
        }
      }
    } catch {}
    try { await setRtx({ width: Number(v && v.width) || 0, height: Number(v && v.height) || 0, rtxHdr }); } catch (err) { plog(`video filter failed: ${err && err.message}`); }
    plog(settle ? `prepare: done, the file loads now and starts in ${settle / 1000} s` : "prepare: done, the file loads now");
    return settle;
  });
  // The screen the player is on, for the info under the title: { w, h, hz, hdr }
  ipcMain.handle("native:screen", async (e) => {
    if (!fromOsd(e)) return null;
    // Windows' own answer if a screen setting had it asked; else what Electron knows (no PowerShell).
    if (!screenLook && !screenSettings(d.config())) return screenByElectron();
    const s = await (screenLook || (screenLook = refresh.look(hwndOf(d.win())))).catch(() => null);
    return s ? { w: s.w, h: s.h, hz: s.hz, hdr: s.hdr } : screenByElectron();
  });
  ipcMain.on("native:fps", async (e, fps) => {
    if (!fromOsd(e) || !(fps > 10 && fps < 130)) return;
    lastFps = Number(fps);
    if (!d.config().matchRefresh || mini || rateDone) return;
    await refresh.match(lastFps);
    setTimeout(place, 1500);   // the window may move while the screen switches
  });
  // Track preferences for the controls (languages).
  ipcMain.handle("native:prefs", (e) => {
    if (!fromOsd(e)) return null;
    const c = d.config();
    return { preferredAudioLang: c.preferredAudioLang, autoSubtitles: c.autoSubtitles, preferredSubtitleLang: c.preferredSubtitleLang, preferNonSdh: c.preferNonSdh };
  });
  ipcMain.on("native:play", (e, item) => {
    const tv = d.tvView();
    if (!tv || e.sender !== tv.webContents) return;
    origin = "tv";
    if (!open(item)) tv.webContents.send("native:failed", item);
  });
  // PC mode: Plex's player started one of your server's videos — continue it in mpv.
  ipcMain.on("native:play-from-pc", (e, item) => {
    if (e.sender !== d.plexContents() || !item || !/^\d+$/.test(String(item.key))) return;
    if (!available()) return;
    origin = "pc";
    open({ key: String(item.key), at: Math.max(0, Number(item.at) || 0), media: item.media });
  });
  // Watch Together (Plex Web's, PC mode): Plex's own player keeps the room in step with your
  // friends' players; mpv can't. So while you're in a room, videos stay in Plex's player. A room
  // counts from making or opening one (together.plex.tv/rooms…) until it's closed, at most 4 hours.
  session.defaultSession.webRequest.onCompleted({ urls: ["https://together.plex.tv/*"] }, (det) => {
    if (det.statusCode >= 400 || !d.plexContents() || det.webContentsId !== d.plexContents().id) return;
    let room = false;
    try { room = /\/rooms\/[^/]+/.test(new URL(det.url).pathname); } catch {}
    if (room && det.method === "DELETE") { if (togetherAt) plog("watch together: room closed"); togetherAt = 0; }
    else if (room || det.method === "POST") { if (!inRoom()) plog("watch together: in a room — videos stay in Plex's player"); togetherAt = Date.now(); }
  });
  // (the player log says why a PC-mode video stays in Plex's player: once in ten minutes, it's asked often)
  let saidWhy = "", saidAt = 0;
  ipcMain.handle("native:pc-enabled", (e) => {
    if (e.sender !== d.plexContents()) return false;
    const why = !available() ? "mpv.exe not found" : inRoom() ? "in a Watch Together room" : "";
    if (why && (why !== saidWhy || Date.now() - saidAt > 600000)) { saidWhy = why; saidAt = Date.now(); plog(`pc mode: Plex's player keeps the video (${why})`); }
    return !why;
  });
  // Commands from our controls, passed to mpv as they are (only these ones).
  const ALLOWED = new Set(["loadfile", "set_property", "get_property", "seek", "sub-add", "cycle", "stop", "playlist-clear"]);
  ipcMain.handle("native:cmd", async (e, command) => {
    if (!fromOsd(e) || !Array.isArray(command) || !ALLOWED.has(command[0])) return null;
    if (command[0] === "set_property" && command[1] === "force-media-title") now.title = String(command[2] || "");
    const r = await (command[0] === "seek" ? seek(command) : send(command));
    return r ? r.data ?? null : null;
  });
  // Mini player (PC mode): on / off, a bigger or smaller size, and dragging it to another corner.
  ipcMain.on("native:mini", (e, on) => { if (fromOsd(e)) setMini(on); });
  // Full screen and back (PC mode: a double-click on the picture, its button)
  ipcMain.on("native:fullscreen", (e) => { if (fromOsd(e) && !mini) d.toggleFullScreen(); });
  ipcMain.on("native:mini-size", (e) => {
    if (!fromOsd(e) || !mini) return;
    const m = miniPrefs();
    d.saveConfig({ miniPlayer: { ...m, size: (m.size + 1) % MINI_WIDTHS.length } });
    place();
  });
  ipcMain.on("native:mini-drag", (e, { dx, dy } = {}) => {
    if (!fromOsd(e) || !mini || !Number.isFinite(dx) || !Number.isFinite(dy)) return;
    const b = host.getBounds();
    const moved = { ...b, x: Math.round(b.x + dx), y: Math.round(b.y + dy) };
    host.setBounds(moved);
    osd.setBounds(moved);
  });
  ipcMain.on("native:mini-drop", (e) => {
    if (!fromOsd(e) || !mini) return;
    // Snap to the corner nearest to where it was dropped.
    const b = host.getBounds(), c = d.contentBounds();
    const right = b.x + b.width / 2 > c.x + c.width / 2, bottom = b.y + b.height / 2 > c.y + c.height / 2;
    d.saveConfig({ miniPlayer: { ...miniPrefs(), corner: `${bottom ? "b" : "t"}${right ? "r" : "l"}` } });
    place();
  });
  // Our controls closed the player: back to TV mode.
  ipcMain.on("native:close", (e, changed, why) => {
    if (!fromOsd(e)) return;
    const f = BrowserWindow.getFocusedWindow();
    plog(`close: from the controls${why ? ` — ${why}` : ""} (in front: ${f === osd ? "the player" : f === d.win() ? "PlexDeck's window" : f ? "another PlexDeck window" : "another program"})`);
    stop();
    if (origin === "pc") { const wc = d.plexContents(); wc.focus(); wc.send("plex:native-closed"); }
    else if (origin === "app") d.appClosed(!!changed);
    else d.onClosed(!!changed);
  });
  // The controls couldn't play it with mpv: let TV mode use the built-in player.
  ipcMain.on("native:fallback", (e, item) => {
    if (!fromOsd(e)) return;
    plog("fallback: the controls couldn't play it with mpv");
    stop();
    if (origin === "pc") { d.plexContents().send("plex:native-failed", item); return; }
    if (origin === "app") { d.appFailed(item); return; }
    const tv = d.tvView();
    if (tv) tv.webContents.send("native:failed", item);
  });
  // Quitting with the screen switched: put it back first (else Windows HDR stays on)
  let quitWait = false;
  app.on("before-quit", (e) => {
    if (proc) stop();
    if (restoring && !quitWait) { quitWait = true; e.preventDefault(); restoring.finally(() => app.quit()); }
  });
}

let togetherAt = 0;   // Watch Together: when PlexDeck last saw you in a room (see init)
const inRoom = () => !!togetherAt && Date.now() - togetherAt < 4 * 3600000;

// The tray menu: what's playing, and play/pause / back / forward.
function state() { return { active: true, playing: !now.paused, title: now.title, artist: "" }; }
function command(cmd) {
  const c = { toggle: ["cycle", "pause"], back: ["seek", -10, "relative"], forward: ["seek", 30, "relative"] }[cmd];
  if (c && pipe) send(c);
}

// The player's controls, when they should have the keyboard / controller (not in the mini player).
const controls = () => (osd && !osd.isDestroyed() && !mini ? osd : null);
// What the sound device gets with your settings (the title bar's Settings → Video & Audio): asked
// from mpv, but not while a video plays (then what was found last).
const speakers = () => (proc ? Promise.resolve(audioInfo) : probeAudio());
module.exports = { init, available, stop, isOpen: () => !!host, state, command, controls, osdView: () => (alive(osd) ? osd : null),
  speakers, speakersNow: () => audioInfo, log: plog,
  // PC mode's own pages play an item: false = the built-in player can't (off in the settings,
  // mpv missing, a Watch Together room), Plex's own player takes it.
  playFromApp: (item) => {
    if (!d || !available() || inRoom()) return false;
    origin = "app";
    return !!open(item);
  } };
