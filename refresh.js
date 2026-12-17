// SPDX-License-Identifier: GPL-3.0-or-later
// ===========================================================================
// The screen while a video plays, like the TV boxes (Shield, Apple TV):
//  - its refresh rate matched to the video, so motion doesn't judder (a 24 fps
//    film at 24/48/120 Hz, PAL at 50 Hz…);
//  - its full resolution (a 4K TV the PC runs at 1080p plays at 4K);
//  - Windows HDR on for HDR videos.
// Only the screen PlexDeck is on, only while something plays, then it's put back.
// Calls Windows' own display functions (user32.dll) directly, through the koffi library:
// no PowerShell and no other program is started for it.
// ===========================================================================
let api;   // user32's functions (null: not loadable, so the screen is left alone)
let loadError = "";
function win32() {
  if (api !== undefined) return api;
  try {
    const koffi = require("koffi");
    const u = koffi.load("user32.dll");
    api = {
      EnumDisplaySettings: u.func("int __stdcall EnumDisplaySettingsW(str16 dev, uint32_t mode, void *dm)"),
      ChangeDisplaySettingsEx: u.func("int32_t __stdcall ChangeDisplaySettingsExW(str16 dev, void *dm, void *hwnd, uint32_t flags, void *param)"),
      MonitorFromWindow: u.func("intptr_t __stdcall MonitorFromWindow(intptr_t hwnd, uint32_t flags)"),
      GetMonitorInfo: u.func("int __stdcall GetMonitorInfoW(intptr_t monitor, void *info)"),
      GetDisplayConfigBufferSizes: u.func("int32_t __stdcall GetDisplayConfigBufferSizes(uint32_t flags, void *paths, void *modes)"),
      QueryDisplayConfig: u.func("int32_t __stdcall QueryDisplayConfig(uint32_t flags, void *np, void *paths, void *nm, void *modes, void *topology)"),
      DisplayConfigGetDeviceInfo: u.func("int32_t __stdcall DisplayConfigGetDeviceInfo(void *packet)"),
      DisplayConfigSetDeviceInfo: u.func("int32_t __stdcall DisplayConfigSetDeviceInfo(void *packet)"),
    };
  } catch (err) { api = null; loadError = String((err && err.message) || err); }
  return api;
}
// A call that switches the screen takes a moment: on a worker thread, so PlexDeck doesn't
// freeze meanwhile. One that hangs mustn't hold up the video (or the screen being put back).
function later(fn, ...args) {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(-1), 15000);
    // (the callback holds on to args: the buffers Windows reads must live until the call is done)
    try { fn.async(...args, (err, r) => { clearTimeout(t); resolve(err || !args ? -1 : r); }); } catch { clearTimeout(t); resolve(-1); }
  });
}
// Windows' DEVMODEW (220 bytes): the fields we use, by their place in it.
const DM = { size: 220, dmSize: 68, dmFields: 72, bpp: 168, w: 172, h: 176, flags: 180, hz: 184 };
const DM_SIZE_FIELDS = 0x80000 | 0x100000, DM_RATE_FIELD = 0x400000, CURRENT = 0xffffffff;
function devmode(dev) {   // a screen's mode now (dev null: the main screen); null when it isn't there
  const u = win32(); if (!u) return null;
  const dm = Buffer.alloc(DM.size); dm.writeUInt16LE(DM.size, DM.dmSize);
  return u.EnumDisplaySettings(dev || null, CURRENT, dm) ? dm : null;
}
const wstr = (buf, at, chars) => { const s = buf.toString("utf16le", at, at + chars * 2); const z = s.indexOf("\0"); return z < 0 ? s : s.slice(0, z); };
// "DISPLAY1" → "\\.\DISPLAY1"
const devName = (d) => { d = String(d || ""); return !d || d.startsWith("\\") ? d : "\\\\.\\" + d; };
// The screen a window is on ("\\.\DISPLAY1").
function screenOf(hwnd) {
  const u = win32(); if (!u) return "";
  const mi = Buffer.alloc(104); mi.writeUInt32LE(104, 0);   // MONITORINFOEXW
  return u.GetMonitorInfo(u.MonitorFromWindow(Number(hwnd), 2), mi) ? wstr(mi, 40, 32) : "";   // (2: the nearest screen)
}
// Its mode now, every mode it offers, and Windows HDR (1 on, 0 off, -1 not possible).
function state(dev) {
  const u = win32(); if (!u) return null;
  dev = devName(dev);
  const c = devmode(dev) || Buffer.alloc(DM.size);
  const seen = new Set(), modes = [], dm = Buffer.alloc(DM.size);
  dm.writeUInt16LE(DM.size, DM.dmSize);
  for (let i = 0; u.EnumDisplaySettings(dev, i, dm); i++) {
    if (dm.readUInt32LE(DM.bpp) !== 32 || (dm.readUInt32LE(DM.flags) & 2)) continue;   // not interlaced
    const m = [dm.readUInt32LE(DM.w), dm.readUInt32LE(DM.h), dm.readUInt32LE(DM.hz)];
    if (!seen.has(m.join())) { seen.add(m.join()); modes.push(m); }
  }
  const h = hdrInfo(dev);
  return { dev, w: c.readUInt32LE(DM.w), h: c.readUInt32LE(DM.h), hz: c.readUInt32LE(DM.hz), hdr: h ? h.on : -1, modes };
}
// Only for now: not saved, so a restart of Windows puts the screen back by itself.
// Returns Windows' answer (0 = done). dev null: the main screen.
async function setMode(dev, w, h, hz, flags = 0) {
  const u = win32(); if (!u) return -1;
  dev = dev ? devName(dev) : null;
  const dm = devmode(dev); if (!dm) return -1;
  let fields = DM_RATE_FIELD;
  if (w && h) { dm.writeUInt32LE(w, DM.w); dm.writeUInt32LE(h, DM.h); fields |= DM_SIZE_FIELDS; }
  dm.writeUInt32LE(Math.round(hz), DM.hz); dm.writeUInt32LE(fields, DM.dmFields);
  return later(u.ChangeDisplaySettingsEx, dev, dm, null, flags, null);
}
// A DISPLAYCONFIG_DEVICE_INFO_HEADER with room after it.
function packet(type, size, lo, hi, id) {
  const b = Buffer.alloc(size);
  b.writeInt32LE(type, 0); b.writeInt32LE(size, 4); b.writeInt32LE(lo, 8); b.writeInt32LE(hi, 12); b.writeInt32LE(id, 16);
  return b;
}
// Windows HDR for a screen: { on: 1 / 0, set(v) } — null when the screen can't do HDR.
function hdrInfo(dev) {
  const u = win32(); if (!u) return null;
  dev = devName(dev);
  const np = Buffer.alloc(4), nm = Buffer.alloc(4);
  if (u.GetDisplayConfigBufferSizes(2, np, nm) !== 0) return null;   // QDC_ONLY_ACTIVE_PATHS
  const paths = Buffer.alloc(Math.max(1, np.readUInt32LE(0)) * 72), modes = Buffer.alloc(Math.max(1, nm.readUInt32LE(0)) * 64);
  if (u.QueryDisplayConfig(2, np, paths, nm, modes, null) !== 0) return null;
  for (let i = 0, n = np.readUInt32LE(0); i < n; i++) {
    const p = i * 72;
    // which screen this path is (DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME)
    const q = packet(1, 84, paths.readInt32LE(p), paths.readInt32LE(p + 4), paths.readInt32LE(p + 8));
    if (u.DisplayConfigGetDeviceInfo(q) !== 0 || wstr(q, 20, 32) !== dev) continue;
    const lo = paths.readInt32LE(p + 20), hi = paths.readInt32LE(p + 24), id = paths.readInt32LE(p + 28);
    let supported, on, setType;
    // Windows 11 24H2+: HDR on its own (GET_ADVANCED_COLOR_INFO_2 / SET_HDR_STATE) …
    let g = packet(15, 36, lo, hi, id);
    if (u.DisplayConfigGetDeviceInfo(g) === 0) {
      supported = (g.readUInt32LE(20) >>> 4) & 1; on = g.readInt32LE(32) === 2 ? 1 : 0; setType = 16;
    } else {
      // … older Windows: "advanced colour" is HDR (GET_ADVANCED_COLOR_INFO / SET_ADVANCED_COLOR_STATE)
      g = packet(9, 32, lo, hi, id);
      if (u.DisplayConfigGetDeviceInfo(g) !== 0) return null;
      const v = g.readUInt32LE(20);
      supported = v & 1; on = (v >>> 1) & 1; setType = 10;
    }
    if (!supported) return null;
    const set = async (v) => { const s = packet(setType, 24, lo, hi, id); s.writeInt32LE(v ? 1 : 0, 20); return later(u.DisplayConfigSetDeviceInfo, s); };
    return { on, set };
  }
  return null;
}
// Switch Windows HDR off / on. Returns 1 on, 0 off, -1 when the screen can't do HDR (or it didn't work).
async function setHdr(dev, on) {
  const h = hdrInfo(dev);
  if (!h) return -1;
  if (h.on === (on ? 1 : 0)) return h.on;
  return (await h.set(on)) === 0 ? (on ? 1 : 0) : -1;
}

let modes = null;        // { current, rates: [..] } for the main screen
let original = null;     // { dev, w, h, hz } before we switched (dev null = the main screen)
let hdrDev = null;       // the screen we switched Windows HDR on for
let switchedTo = null;   // { w, h, hz } we switched it to

// The refresh rates the main screen offers at its current resolution.
async function listModes() {
  modes = null;
  const u = win32(), c = devmode(null);
  if (!u || !c) return modes;
  const w = c.readUInt32LE(DM.w), h = c.readUInt32LE(DM.h), rates = new Set(), dm = Buffer.alloc(DM.size);
  dm.writeUInt16LE(DM.size, DM.dmSize);
  for (let i = 0; u.EnumDisplaySettings(null, i, dm); i++) if (dm.readUInt32LE(DM.w) === w && dm.readUInt32LE(DM.h) === h) rates.add(dm.readUInt32LE(DM.hz));
  return (modes = { current: c.readUInt32LE(DM.hz), rates: [...rates].sort((a, b) => a - b) });
}
// Windows reports 23.976 Hz as "23", 59.94 as "59" and so on.
const actual = (r) => ([23, 29, 47, 59, 119].includes(r) ? (r + 1) / 1.001 : r);

// The best rate for a video's frame rate: a whole multiple of it — the video's own rate, like a
// TV box (23.976 Hz for a film: the TV then knows it's a film and its motion smoothing / de-judder
// works), or ("near") the one closest to the current rate. A screen without the video's own
// rate gets its smallest multiple (48 / 72 Hz…).
function pick(fps, m, prefer = "own") {
  if (!m || !fps) return null;
  const err = (r) => { const k = actual(r) / fps; return Math.abs(k - Math.round(k)) / Math.round(k); };
  const fits = m.rates.filter((r) => actual(r) / fps >= 0.99 && err(r) < 0.0008);
  if (!fits.length) return null;
  // The exact fit first (59.94 over 60 for 29.97 fps), then the one closest to the current rate.
  // (errors this close are the same fit: Plex's 23.976 is rounded, so 23.976 and 119.88 Hz differ a hair)
  const pref = prefer === "near" ? (r) => Math.abs(r - m.current) : (r) => r;
  fits.sort((a, b) => (Math.abs(err(a) - err(b)) > 0.0001 ? err(a) - err(b) : 0) || (pref(a) - pref(b)));
  return fits[0];
}
async function setRate(hz) {
  return (await setMode(null, 0, 0, hz)) === 0;   // DISP_CHANGE_SUCCESSFUL
}

// Match refresh rate on the main screen, once the video has told its frame rate.
async function match(fps) {
  if (original && original.dev) return { switched: false };   // prepare() has the screen already
  const m = await listModes();
  const r = pick(fps, m);
  if (!r || r === m.current) return { switched: false, rate: m && m.current };
  if (original == null) original = { dev: null, hz: m.current };
  const ok = await setRate(r);
  return { switched: ok, rate: ok ? r : m.current };
}

// ---- before a video starts ------------------------------------------------------------
// The screen a window is on, and how it is now (look() runs while the player opens).
async function look(hwnd) {
  try { const dev = screenOf(hwnd); return dev ? state(dev) : null; } catch { return null; }
}
// How a screen is now ("\\.\DISPLAY1").
async function stateOf(dev) {
  try { return state(dev); } catch { return null; }
}
// What to switch for this video: { w, h, hz, hdr } (null = leave the screen as it is).
//   native: the screen's full resolution · matchRate: a rate that fits the frame rate
//   hdrVideo + autoHdr: Windows HDR on
function plan(s, { fps, hdrVideo, native, matchRate, autoHdr }) {
  if (!s || !s.modes || !s.modes.length) return null;
  let w = s.w, h = s.h;
  if (native) {
    // the biggest of the same shape (a TV's 4096×2160 cinema mode isn't its 3840×2160)
    const same = s.modes.filter((m) => Math.abs(m[0] / m[1] - s.w / s.h) < 0.01);
    const best = same.reduce((a, m) => (m[0] * m[1] > a[0] * a[1] ? m : a), [s.w, s.h]);
    if (best[0] * best[1] > s.w * s.h) [w, h] = best;
  }
  const rates = [...new Set(s.modes.filter((m) => m[0] === w && m[1] === h).map((m) => m[2]))];
  let hz = s.hz;
  if (w !== s.w || h !== s.h) {
    // a new resolution needs a rate anyway: one that fits the video (its own with Refresh Rate
    // Switching, else the one nearest to now), else as close to now as it gets
    hz = pick(fps, { current: s.hz, rates }, matchRate ? "own" : "near") || rates.sort((a, b) => Math.abs(a - s.hz) - Math.abs(b - s.hz))[0] || s.hz;
  } else if (matchRate) hz = pick(fps, { current: s.hz, rates }) || s.hz;
  const hdr = autoHdr && hdrVideo && s.hdr === 0;
  if (w === s.w && h === s.h && hz === s.hz && !hdr) return null;
  return { w, h, hz, hdr };
}
// Switch the screen for this video. Returns what it did ({ mode, hdr }) or null.
// The next episode calls it again: an SDR one after an HDR one turns HDR back off.
async function prepare(s, opts) {
  if (!s) return null;
  const p = plan(s, opts) || { w: s.w, h: s.h, hz: s.hz, hdr: false };
  const hdrOn = !!p.hdr, hdrOff = !opts.hdrVideo && hdrDev === s.dev && s.hdr === 1;
  // Switching HDR makes Windows put the screen's saved mode back (it undid a refresh rate set
  // just before): so HDR goes first, and the mode is set after it unless it's that saved one.
  const base = hdrOn || hdrOff ? original || s : s;
  const newMode = p.w !== base.w || p.h !== base.h || p.hz !== base.hz;
  if (!hdrOn && !hdrOff && !newMode) return null;
  if (newMode && !original) original = { dev: s.dev, w: s.w, h: s.h, hz: s.hz };
  const hdrOk = hdrOn && (await setHdr(s.dev, true)) === 1;
  const offOk = hdrOff && (await setHdr(s.dev, false)) === 0;
  const modeOk = newMode && (await setMode(s.dev, p.w, p.h, p.hz)) === 0;
  // what the screen is now, so the next episode compares with it
  const now = modeOk ? { w: p.w, h: p.h, hz: p.hz } : { w: base.w, h: base.h, hz: base.hz };
  Object.assign(s, now);
  if (hdrOk) { s.hdr = 1; hdrDev = s.dev; }
  if (offOk) { s.hdr = 0; hdrDev = null; }
  switchedTo = now;
  if (original && now.w === original.w && now.h === original.h && now.hz === original.hz) { original = null; switchedTo = null; }   // back at its own mode
  return modeOk || hdrOk || offOk ? { mode: modeOk ? now : null, hdr: hdrOk } : null;
}
// What has to be put back (kept in a file while switched, so a crash can be undone next start).
const pending = () => (original || hdrDev ? { original, hdrDev, now: switchedTo } : null);

// Back to how it was. Returns what couldn't be put back (the screen off or gone — kept, so the
// next start tries again), or null.
async function restore(info = pending()) {
  if (!info) return null;
  const o = info.original, hd = info.hdrDev;
  original = null; hdrDev = null; switchedTo = null;
  const hdrBack = !hd || (await setHdr(hd, false)) === 0;
  const modeBack = !(o && o.dev) || (await setMode(o.dev, o.w, o.h, o.hz)) === 0;
  if (o && !o.dev) await setRate(o.hz);
  const left = { original: o && o.dev && !modeBack ? o : null, hdrDev: hd && !hdrBack ? hd : null, now: info.now };
  return left.original || left.hdrDev ? left : null;
}

// At the next start after PlexDeck closed while switched: only what's still ours (a mode you've
// changed since, or HDR you've switched off yourself, is left as it is).
async function restoreAfterCrash(info) {
  const o = info && info.original && info.original.dev ? info.original : null, hd = info && info.hdrDev;
  const dev = (o && o.dev) || hd;
  if (!dev) return;
  const s = await stateOf(dev);
  if (!s || !s.w) return info;   // the screen isn't there now (the TV off): later
  const n = info.now;
  return restore({ original: o && n && s.w === n.w && s.h === n.h && s.hz === n.hz ? o : null, hdrDev: hd && s.hdr === 1 ? hd : null, now: n });
}

// Why the screen can't be read (the library didn't load), for the player's log.
const problem = () => (win32() ? "" : loadError || "not available");

module.exports = { listModes, pick, match, look, stateOf, plan, prepare, pending, restore, restoreAfterCrash, problem, _test: { setMode, hdrInfo, screenOf } };
