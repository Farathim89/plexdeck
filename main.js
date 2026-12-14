// SPDX-License-Identifier: GPL-3.0-or-later
// ===========================================================================
// PlexDeck — an unofficial Windows desktop app for Plex.
//
// Runs the official Plex web app (everything Plex has: Home hubs, the Plex
// player, Discover, Watchlist, Live TV, free Movies & TV…) with a dark custom
// title bar and the desktop extras of the older PlexPlayer: auto-skip with a
// delay, text size and font, Windows-contrast-proof colours, arrow-key / game
// controller navigation, remembered window, mouse back/forward buttons.
//
// Layout: the window shows our title bar (titlebar.html). Plex runs in a
// WebContentsView under it; desktop settings open as an overlay view on top.
// ===========================================================================

const {
  app, BrowserWindow, WebContentsView, Menu, Tray, ipcMain, shell, dialog, screen, session, webContents,
  net, Notification,
} = require("electron");
const path = require("path");
const fs = require("fs");
const { DEFAULTS, fromOldConfig } = require("./migrate");
const i18n = require("./i18n");
const tr = i18n.t;
const N_ = (s) => s;   // marks a text that is translated later, where it is shown
const tv = require("./tv-main");
const mpv = require("./mpv-main");
const appMenu = require("./appmenu");
const appDialog = require("./appdialog");

// Settings folder: next to the .exe for the portable build (plexdeck-data), %APPDATA%\PlexDeck when installed.
// Portable = the folder version (PlexDeck.exe with no uninstaller next to it — everything,
// settings included, stays in that folder), or the older single-file .exe, which unpacks
// itself to Temp and says where it really is in PORTABLE_EXECUTABLE_DIR.
// Versions before 5.0 were called PlexPlayer: carry their settings over once (the
// sign-in lives in "Local State" / "Local Storage" / "Network", so copy all but caches).
const exeDir = path.dirname(process.execPath);
const PORTABLE_DIR = process.env.PORTABLE_EXECUTABLE_DIR
  || (app.isPackaged && !fs.existsSync(path.join(exeDir, "Uninstall PlexDeck.exe")) ? exeDir : null);
if (PORTABLE_DIR) {
  const dir = PORTABLE_DIR;
  const oldDir = path.join(dir, "plexplayer-data"), newDir = path.join(dir, "plexdeck-data");
  try { if (!fs.existsSync(newDir) && fs.existsSync(oldDir)) fs.renameSync(oldDir, newDir); } catch {}
  app.setPath("userData", newDir);
  app.setPath("crashDumps", path.join(newDir, "Crashpad"));   // crash reports stay in the folder too
} else {
  const newDir = app.getPath("userData");
  const oldDir = path.join(app.getPath("appData"), "PlexPlayer");
  if (!fs.existsSync(path.join(newDir, "config.json")) && fs.existsSync(path.join(oldDir, "config.json"))) {
    try { fs.cpSync(oldDir, newDir, { recursive: true, filter: (src) => src === oldDir || !/cache|^blob_storage$/i.test(path.basename(src)) }); } catch {}
  }
}

// Only one copy at a time — launching it again focuses the open one.
// "PlexDeck.exe --quit" quits the open one, like its ✕ and the tray's Quit (for a TV front end
// closing it); with none open it just ends.
const quitOnly = process.argv.includes("--quit");
const gotLock = app.requestSingleInstanceLock();
if (!gotLock || quitOnly) app.quit();

const APP_ID = "com.farathim.plexplayer";
app.setAppUserModelId(APP_ID);

// Look like plain Chrome: some sign-in pages (Google) refuse "embedded" browsers.
app.userAgentFallback = app.userAgentFallback
  .replace(/\s*Electron\/\S+/, "")
  .replace(new RegExp(`\\s*${app.getName()}\\/\\S+`), "");

// Started by Windows at sign-in ("Start with Windows") → go straight to the tray.
const startHidden = process.argv.includes("--hidden");
// Started by a TV front end (Windows Media Center's Plex tile): "--fullscreen" and/or "--tv"
// (TV mode). Also when PlexDeck already runs: then they arrive with the second start.
function applyStartFlags(argv, ready = true) {
  if (!win) return;
  if (argv.includes("--fullscreen") && !win.isFullScreen()) win.setFullScreen(true);
  if (argv.includes("--tv") && ready) tv.setMode("tv", { remember: false });
}

const ICON = path.join(__dirname, "build", "icon.ico");
const PRELOAD = path.join(__dirname, "preload.js");
const TITLE_H = 36;
const PLEX_BG = "#1f1f1f";
const APP_URL = "https://app.plex.tv/desktop/";

// ---- Themes ----------------------------------------------------------------
// Plex Web takes its colours from CSS variables on .react-chroma-dark (accent,
// dialogs, menus). A theme overrides those, colours our title bar, and lays a
// tint over Plex's page background (the blur that follows the artwork).
// `solid` = a plain background instead of the artwork blur.
const THEMES = {
  plex:      { label: N_("Plex"),      title: "#141414", fg: "#e5e5e5", hover: "#2c2c2c", accent: "#e5a00d", surface: ["#000000", 0] },
  midnight:  { label: N_("Midnight"),  title: "#0e1420", fg: "#e3e8f2", hover: "#263045", accent: "#5aa9ff",
               tint: "rgba(14, 30, 64, 0.55)", modal: "#141b2a", menu: "#1a2233", surface: ["#0b1a3a", 45] },
  oled:      { label: N_("OLED black"), title: "#000000", fg: "#e5e5e5", hover: "#1f1f1f", accent: "#e5a00d",
               solid: "#000000", modal: "#0d0d0d", menu: "#141414", surface: ["#000000", 55] },
  forest:    { label: N_("Forest"),    title: "#0f1612", fg: "#e2ebe4", hover: "#26342b", accent: "#74d68a",
               tint: "rgba(14, 44, 26, 0.55)", modal: "#141c17", menu: "#1c2620", surface: ["#0b2a18", 45] },
  mocha:     { label: N_("Mocha"),     title: "#15110e", fg: "#eee5dd", hover: "#322822", accent: "#e6a85c",
               tint: "rgba(48, 28, 14, 0.45)", modal: "#1c1714", menu: "#2a221d", surface: ["#2a170a", 40] },
  amethyst:  { label: N_("Amethyst"),  title: "#141220", fg: "#e9e5f5", hover: "#2f2a45", accent: "#b58cff",
               tint: "rgba(40, 22, 72, 0.55)", modal: "#1b1828", menu: "#27233a", surface: ["#1d1038", 45] },
  crimson:   { label: N_("Crimson"),   title: "#180d0f", fg: "#f2e4e6", hover: "#3a2226", accent: "#ff5c6c",
               tint: "rgba(70, 12, 22, 0.5)", modal: "#1f1214", menu: "#2b191c", surface: ["#2e0a12", 45] },
  // Easier to see: pure black, white text, yellow highlights.
  highcontrast: { label: N_("High contrast"), title: "#000000", fg: "#ffffff", hover: "#3a3a3a", accent: "#ffd400",
               solid: "#000000", modal: "#000000", menu: "#000000", contrastText: true, surface: ["#000000", 75] },
};
const themeId = () => (THEMES[config.theme] ? config.theme : "plex");
const theme = () => THEMES[themeId()];

// Lighter version of a #rrggbb colour (Plex's hover/focus accent).
function lighten(hex, amount = 0.15) {
  const n = parseInt(hex.slice(1), 16);
  const ch = (s) => Math.round(((n >> s) & 255) + (255 - ((n >> s) & 255)) * amount);
  return `#${[16, 8, 0].map((s) => ch(s).toString(16).padStart(2, "0")).join("")}`;
}

function themeCss() {
  const t = theme();
  const vars = {
    "brand-accent": t.accent, "static-yellow": t.accent, "text-accent": t.accent,
    "background-accent": t.accent, "background-accent-focus": lighten(t.accent),
  };
  if (t.modal) Object.assign(vars, { "background-modal": t.modal, "overlay-background": t.modal });
  if (t.menu) vars.menu = t.menu;
  if (t.contrastText) Object.assign(vars, { "text-default": "#ffffff", "text-muted": "#e6e6e6" });
  const parts = [
    `html:root { --ppd-accent: ${t.accent}; --tb-bg: ${t.title}; --tb-fg: ${t.fg}; --tb-hover: ${t.hover}; --plex: ${t.accent}; ` +
      `--ppd-surface: ${(t.surface || ["#000000", 0])[0]}; --ppd-surface-amt: ${(t.surface || ["#000000", 0])[1]}%; ` +
      // (our own PC pages, pc.html: the page's colour, the theme's tint over it, the menus' colour)
      `--ppd-bg: ${t.solid || "#1f1f1f"}; --ppd-tint: ${t.tint || "transparent"}; --ppd-menu: ${t.menu || "#1a1a1a"}; ` +
      `--ppd-keep: ${themeId() === "plex" ? 100 : 0}%; }`,
  ];
  if (themeId() === "plex") return parts.join("\n");
  parts.push(`html body.react-chroma-dark, .react-chroma-dark {${Object.entries(vars).map(([k, v]) => ` --color-${k}: ${v} !important;`).join("")} }`);
  const bgBox = '[class*="FullPageBackground-backgroundContainer"]';
  if (t.solid) parts.push(`${bgBox} { background: ${t.solid} !important; } ${bgBox} > * { opacity: 0 !important; }`);
  else if (t.tint) parts.push(`${bgBox}::after { content: ""; position: absolute; inset: 0; pointer-events: none; background: ${t.tint}; }`);
  return parts.join("\n");
}

let win = null;
let view = null;          // Plex
let settingsView = null;  // our desktop settings overlay
let splashView = null;    // the loading screen while Plex starts
let tray = null;
let isQuitting = false;   // true once really quitting (not just hiding to the tray)
let config = {};
let lastNavAt = 0;
let htmlFullScreen = false;

// ---- small JSON file helpers ----------------------------------------------
const dataFile = (name) => path.join(app.getPath("userData"), name);
function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; }
}
function writeJson(file, data) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data, null, 2));
  } catch (err) {
    console.error("Could not save", file, err.message);
  }
}

// First start: import the older PlexPlayer's settings (see migrate.js).
function loadConfig() {
  const saved = readJson(dataFile("config.json"), null);
  if (saved) {
    // Settings added later: take them from the old PlexPlayer once, if it had them.
    const old = fromOldConfig();
    const added = Object.fromEntries(Object.entries(old).filter(([k]) => !(k in saved) && k in DEFAULTS));
    const cfg = { ...DEFAULTS, ...added, ...saved };
    // TV mode's screensaver, for a profile that never chose its libraries: installs from before
    // 5.3.23 keep showing the libraries pinned in the sidebar; new ones show none (just the clock).
    if (!("saverPinned" in saved)) cfg.saverPinned = true;
    // Minimise keeps the taskbar button (5.8.2): going to the tray used to be on for everyone and
    // read as "the icon is gone". Turned off once; Settings → Minimise to the tray brings it back.
    const trayOff = !saved.trayOffOnce;
    if (trayOff) Object.assign(cfg, { minimizeToTray: false, trayOffOnce: true });
    if (Object.keys(added).length || !("saverPinned" in saved) || trayOff) writeJson(dataFile("config.json"), cfg);
    return cfg;
  }
  const imported = fromOldConfig();
  const cfg = { ...DEFAULTS, ...imported, importedOldSettings: Object.keys(imported).length > 0, saverPinned: false, trayOffOnce: true };
  writeJson(dataFile("config.json"), cfg);
  return cfg;
}
function setSetting(key, value) {
  if (!(key in DEFAULTS)) return;
  config = { ...config, [key]: value };
  writeJson(dataFile("config.json"), config);
  onSettingChanged(key);
}

// PlexDeck's language: the setting, else Windows' language (see i18n.js).
function useLanguage() { i18n.use(config.language, app.getPreferredSystemLanguages()); }
ipcMain.on("i18n:get", (e) => { e.returnValue = i18n.current(); });
ipcMain.handle("i18n:languages", () => i18n.languages());

// ---- remember window size / position --------------------------------------
function loadWindowState() {
  const s = readJson(dataFile("window-state.json"), {});
  const onScreen = Number.isFinite(s.x) && Number.isFinite(s.y) && screen.getAllDisplays().some((d) => {
    const a = d.workArea;
    return s.x >= a.x - 40 && s.y >= a.y - 40 && s.x < a.x + a.width - 120 && s.y < a.y + a.height - 120;
  });
  const area = (onScreen ? screen.getDisplayNearestPoint({ x: s.x, y: s.y }) : screen.getPrimaryDisplay()).workArea;
  const width = Math.min(s.width || 1280, Math.round(area.width * (s.width ? 1 : 0.85)));
  const height = Math.min(s.height || 760, Math.round(area.height * (s.height ? 1 : 0.85)));
  const state = { width, height, maximized: s.maximized ?? config.startMaximized };
  if (onScreen) {
    state.x = Math.min(Math.max(s.x, area.x), area.x + area.width - width);
    state.y = Math.min(Math.max(s.y, area.y), area.y + area.height - height);
  }
  return state;
}
function saveWindowState() {
  if (!win || win.isDestroyed()) return;
  writeJson(dataFile("window-state.json"), { ...win.getNormalBounds(), maximized: win.isMaximized() });
}

// ---- where Plex lives ------------------------------------------------------
// app.plex.tv = everything Plex has. Your server's /web = just your server (works offline / on the LAN).
function plexUrl() {
  if (config.source === "server" && config.serverUrl) return `${config.serverUrl.replace(/\/+$/, "")}/web/index.html`;
  return APP_URL;
}
function serverOrigin() {
  try { return config.serverUrl ? new URL(config.serverUrl).origin : null; } catch { return null; }
}
// Pages that stay inside the app: Plex itself, plex.tv sign-in, and your server.
function isPlexUrl(url) {
  try {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol)) return false;
    return /(^|\.)plex\.tv$/i.test(u.hostname) || /\.plex\.direct$/i.test(u.hostname) || u.origin === serverOrigin();
  } catch { return false; }
}
// "Sign in with Google / Apple / Facebook" pop-ups run inside the app.
const AUTH_HOSTS = /(^|\.)(accounts\.google\.com|appleid\.apple\.com|facebook\.com)$/i;
const isAuthUrl = (url) => { try { return AUTH_HOSTS.test(new URL(url).hostname); } catch { return false; } };

function openExternal(url) {
  if (/^(https?|mailto):/i.test(String(url))) shell.openExternal(url);
}
const wc = () => view.webContents;
// Give the keyboard to what you're using: the player's controls when a video is open, else
// settings, the TV mode page or Plex. (Plex getting it in TV mode let the controller and keys
// work Plex in the background.)
function focusInUse() {
  if (!win) return;
  const player = mpv.controls();
  if (player) { player.focus(); return; }
  (settingsView ? settingsView.webContents : (tv.mode() === "tv" && tv.view() ? tv.view().webContents : activeWc())).focus();
}

// What PC mode shows: our own pages (pc.html) or Plex Web's
const activeWc = () => (tv.pcShown() ? tv.pcView().webContents : wc());
function goHome() { if (tv.pcHome()) return; wc().loadURL(plexUrl()); }
function navigate(direction, contents) {
  const now = Date.now();
  if (now - lastNavAt < 350) return;   // side buttons can arrive twice (mouse event + app-command)
  lastNavAt = now;
  // Our own PC pages go back themselves (their pages are steps in one document's history)
  if (!contents && tv.pcShown()) { tv.pcView().webContents.send("pc:nav", direction < 0 ? -1 : 1); return; }
  const h = (contents || wc()).navigationHistory;
  if (direction < 0 && h.canGoBack()) h.goBack();
  if (direction > 0 && h.canGoForward()) h.goForward();
}
// Plex's own settings (quality, subtitles, audio language, auto-play next…).
function openPlexSettings(hash) {
  if (typeof hash !== "string" || !/^#!\/settings\//.test(hash)) hash = "#!/settings/web/general";
  closeSettings();
  const base = plexUrl().replace(/#.*$/, "");
  wc().loadURL(`${base}${hash}`);
  tv.showWeb();
}

// ---- page styles -----------------------------------------------------------
// With a Windows Contrast Theme on, Windows swaps every colour for the theme's
// (the volume and seek sliders vanish). "Plex colours" opts the page out of that.
const NO_FORCED_COLORS_CSS = ":root, *, *::before, *::after { forced-color-adjust: none !important; }";
// The orange ring that arrow keys / a controller move around (see preload.js).
const FOCUS_CSS = `
  .ppd-focus { box-sizing: border-box; border: 3px solid var(--ppd-accent, #e5a00d); border-radius: 8px;
               box-shadow: 0 0 0 4px color-mix(in srgb, var(--ppd-accent, #e5a00d) 25%, transparent),
                           0 0 18px color-mix(in srgb, var(--ppd-accent, #e5a00d) 35%, transparent);
               transition: left .12s ease-out, top .12s ease-out, width .12s ease-out, height .12s ease-out; }
  /* Plex's older form controls: dropdowns and text fields that match the theme (and are
     easier on the eyes than plain white-outlined boxes and bright grey fields). */
  select:not([multiple]) {
    appearance: none !important; -webkit-appearance: none !important;
    background-color: color-mix(in srgb, #2a2a2a, var(--ppd-surface, #000) var(--ppd-surface-amt, 0%)) !important;
    background-image: linear-gradient(45deg, transparent 50%, #bdbdbd 50%), linear-gradient(135deg, #bdbdbd 50%, transparent 50%) !important;
    background-position: calc(100% - 16px) 50%, calc(100% - 11px) 50% !important;
    background-size: 5px 5px, 5px 5px !important; background-repeat: no-repeat !important;
    color: #eee !important; border: 1px solid rgba(255,255,255,.16) !important; border-radius: 5px !important;
    padding: 5px 32px 5px 10px !important; font-size: 15px !important; line-height: 1.4 !important; min-height: 34px; }
  select:not([multiple]):hover { border-color: rgba(255,255,255,.32) !important; }
  select:focus { border-color: var(--ppd-accent, #e5a00d) !important; outline: none !important; }
  select option { background: #1d1d1d; color: #eee; }
  input[type="checkbox"], input[type="radio"] { accent-color: var(--ppd-accent, #e5a00d); }
  .form-control, input.form-control, textarea.form-control, .selectize-input {
    background-color: rgba(255,255,255,.08) !important; color: #eee !important;
    border: 1px solid rgba(255,255,255,.12) !important; box-shadow: none !important; }
  .form-control:focus, .selectize-input.focus { background-color: rgba(255,255,255,.12) !important; border-color: var(--ppd-accent, #e5a00d) !important; }
  .form-control[disabled], .form-control[readonly] { background-color: rgba(255,255,255,.04) !important; color: #bbb !important; }
  /* Controller / arrow-key mode: no mouse pointer (it comes back when you move the mouse). */
  html.ppd-tv, html.ppd-tv * { cursor: none !important; }
`;
// Our own pages (title bar, settings) only take the theme colours.
function pageCss(local) {
  let css = themeCss();
  if (config.plexColours) css += NO_FORCED_COLORS_CSS;
  if (local) return css;
  css += FOCUS_CSS;
  if (config.fontFamily) {
    const f = String(config.fontFamily).replace(/["\\;{}]/g, "");
    css += `body, body * { font-family: "${f}", "Segoe UI", sans-serif !important; }`;
  }
  return css;
}
// One update at a time per page, so quick theme switches can't leave old styles behind.
const cssKeys = new WeakMap();
const cssQueues = new WeakMap();
function applyPageCss(contents) {
  const next = (cssQueues.get(contents) || Promise.resolve()).then(() => applyPageCssNow(contents)).catch(() => {});
  cssQueues.set(contents, next);
  return next;
}
async function applyPageCssNow(contents) {
  if (contents.isDestroyed()) return;
  const old = cssKeys.get(contents);
  if (old) { cssKeys.delete(contents); await contents.removeInsertedCSS(old).catch(() => {}); }
  const key = await contents.insertCSS(pageCss(contents.getURL().startsWith("file:"))).catch(() => null);
  if (key) cssKeys.set(contents, key);
}
// Windows' min/max/close buttons and the window backdrop follow the theme.
function applyWindowColors() {
  const t = theme();
  if (!win || win.isDestroyed()) return;
  win.setTitleBarOverlay({ color: t.title, symbolColor: t.fg, height: TITLE_H });
  win.setBackgroundColor(t.title);
}
function applyZoom(contents) {
  if (!contents.isDestroyed() && isPlexUrl(contents.getURL())) contents.setZoomFactor(Number(config.textSize) || 1);
}
function zoom(step) {
  const next = step === 0 ? 1 : (Number(config.textSize) || 1) + step * 0.1;
  setSetting("textSize", Math.round(Math.max(0.7, Math.min(2, next)) * 100) / 100);
}

// What changes when a setting does — everything applies live.
function prefsForPage() {
  const p = {};
  for (const k of ["autoSkipIntro", "skipIntroDelay", "autoSkipCredits", "skipCreditsDelay", "keyboardNav", "controller"]) p[k] = config[k];
  return p;
}
function onSettingChanged(key) {
  const all = webContents.getAllWebContents().filter((c) => !c.isDestroyed());
  if (key === "language") {
    useLanguage();
    // Our own pages start again in the new language (not the player's controls while
    // something plays); Plex's pages get the texts for what we draw on them.
    all.forEach((c) => {
      const url = c.getURL();
      if (url.startsWith("file:") && !/[?&]osd=1/.test(url)) c.reload();
      else c.send("i18n:changed", i18n.current());
    });
    updateTrayTooltip();
    sendUpdateToTitleBar();
  }
  if (key === "textSize") all.forEach(applyZoom);
  if (key === "plexColours" || key === "fontFamily" || key === "theme") all.forEach(applyPageCss);
  if (key === "theme") applyWindowColors();
  if (key === "startWithWindows") registerStartWithWindows(config.startWithWindows);
  if (key in prefsForPage()) all.forEach((c) => c.send("plex:prefs", prefsForPage()));
  if (key === "source" || key === "serverUrl") wc().loadURL(plexUrl());
  if (key === "pcInterface") tv.syncPc({ focus: true });
  if (settingsView) settingsView.webContents.send("settings:changed", publicSettings());
  if (key === "autoMode") win.webContents.send("settings:changed", publicSettings());   // the Auto button in the title bar
  if (tv.view()) tv.view().webContents.send("tv:prefs", publicSettings());
  const osd = mpv.osdView();   // the native player's controls (its Dim, while a video plays)
  if (osd) osd.webContents.send("tv:prefs", publicSettings());
}

// ---- keyboard shortcuts (work whether the title bar, Plex or settings has focus)
function toggleFullScreen() { win.setFullScreen(!win.isFullScreen()); }

// ---- Start with Windows ----------------------------------------------------
// Points at the real .exe (for the portable build the portable file itself, not
// its unpacked copy), quoted because the path has spaces.
const loginItem = () => ({
  path: `"${process.env.PORTABLE_EXECUTABLE_FILE || process.execPath}"`,
  args: ["--hidden"],
});
function registerStartWithWindows(on) {
  if (!app.isPackaged) return;   // only the built app, not the development copy
  app.setLoginItemSettings({ openAtLogin: on, ...loginItem() });
}
// Re-register at every start, so the entry follows the .exe if it moved (update, portable copy).
function refreshStartWithWindows() {
  if (!app.isPackaged) return;
  if (config.startWithWindows !== app.getLoginItemSettings(loginItem()).openAtLogin) registerStartWithWindows(config.startWithWindows);
}

// ---- system tray: keep music playing with the window minimised to it ---------------
function showWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// The media element Plex is playing (music, video, Live TV) and what Windows is told about it.
const FIND_MEDIA = `const m = [...document.querySelectorAll('video, audio')].filter((x) => x.currentSrc || x.srcObject)
  .sort((a, b) => (a.paused - b.paused) || (b.currentTime - a.currentTime))[0];`;
async function playerState() {
  if (mpv.isOpen()) return mpv.state();   // the native player
  if (!view || wc().isDestroyed()) return { active: false };
  try {
    return await wc().executeJavaScript(`(() => { ${FIND_MEDIA}
      if (!m) return { active: false };
      const md = navigator.mediaSession && navigator.mediaSession.metadata;
      return { active: true, playing: !m.paused, title: md ? md.title : '', artist: md ? (md.artist || md.album || '') : '' };
    })()`);
  } catch {
    return { active: false };
  }
}
function playerCommand(cmd) {
  const calls = {
    toggle: "m.paused ? m.play() : m.pause()",
    back: "m.currentTime = Math.max(0, m.currentTime - 10)",
    forward: "m.currentTime = Math.min(m.duration || Infinity, m.currentTime + 30)",
  };
  if (!calls[cmd] || !view) return;
  if (mpv.isOpen()) { mpv.command(cmd); setTimeout(updateTrayTooltip, 300); return; }
  wc().executeJavaScript(`(() => { ${FIND_MEDIA} if (m) { ${calls[cmd]}; } })()`).catch(() => {});
  setTimeout(updateTrayTooltip, 300);
}
async function updateTrayTooltip() {
  if (!tray || tray.isDestroyed()) return;
  const s = await playerState();
  let tip = "PlexDeck";
  if (s.active && s.title) tip += `\n${s.playing ? "▶" : "❚❚"} ${s.title}${s.artist ? " — " + s.artist : ""}`;
  tray.setToolTip(tip.slice(0, 127));   // Windows' tooltip limit
}
async function showTrayMenu() {
  const s = await playerState();
  const items = [];
  if (s.active) {
    if (s.title) items.push({ label: (s.title + (s.artist ? " — " + s.artist : "")).slice(0, 60), enabled: false });
    items.push(
      { label: s.playing ? tr("Pause") : tr("Play"), click: () => playerCommand("toggle") },
      { label: tr("Back 10 seconds"), click: () => playerCommand("back") },
      { label: tr("Forward 30 seconds"), click: () => playerCommand("forward") },
      { type: "separator" },
    );
  } else {
    items.push({ label: tr("Nothing playing"), enabled: false }, { type: "separator" });
  }
  items.push(
    { label: tr("Show PlexDeck"), click: showWindow },
    { label: tr("PlexDeck settings…"), click: () => { showWindow(); openSettings(); } },
    { type: "separator" },
    { label: tr("Quit"), click: () => app.quit() },
  );
  tray.popUpContextMenu(Menu.buildFromTemplate(items));
}
function removeTray() {
  if (!tray) return;
  try { if (!tray.isDestroyed()) tray.destroy(); } catch {}
  tray = null;
}
function createTray() {
  tray = new Tray(ICON);
  tray.setToolTip("PlexDeck");
  tray.on("click", showWindow);
  tray.on("right-click", showTrayMenu);
  setInterval(updateTrayTooltip, 5000);   // keep "now playing" in the tooltip current
  app.on("will-quit", removeTray);   // (every way out: ✕, App → Exit, the tray's Quit, --quit)
}
function toggleDevTools() {
  const c = settingsView ? settingsView.webContents : wc();
  if (c.isDevToolsOpened()) c.closeDevTools(); else c.openDevTools({ mode: "detach" });
}
function onShortcut(event, input) {
  if (input.type !== "keyDown") return;
  const key = input.key;
  const ctrl = input.control || input.meta;
  let action = null;
  if (key === "F5") action = () => activeWc().reload();
  else if (key === "F11") action = toggleFullScreen;
  else if (key === "F10") action = () => tv.setMode(tv.mode() === "tv" ? "pc" : "tv");
  else if (input.alt && !ctrl && key === "ArrowLeft") action = () => navigate(-1);
  else if (input.alt && !ctrl && key === "ArrowRight") action = () => navigate(1);
  else if (input.alt && !ctrl && key === "Home") action = goHome;
  else if (ctrl && !input.alt && key === ",") action = () => (settingsView ? closeSettings() : openSettings());
  else if (ctrl && input.shift && key.toLowerCase() === "i") action = toggleDevTools;
  else if (ctrl && !input.alt && (key === "=" || key === "+")) action = () => zoom(1);
  else if (ctrl && !input.alt && (key === "-" || key === "_")) action = () => zoom(-1);
  else if (ctrl && !input.alt && key === "0") action = () => zoom(0);
  if (action) { event.preventDefault(); action(); }
}

// ---- the window ------------------------------------------------------------
const fullScreen = () => win.isFullScreen() || htmlFullScreen;
function layout() {
  if (!win || !view) return;
  const { width, height } = win.getContentBounds();
  const top = fullScreen() ? 0 : TITLE_H;
  const bounds = { x: 0, y: top, width, height: Math.max(0, height - top) };
  view.setBounds(bounds);
  if (tv.view()) tv.view().setBounds(bounds);
  if (tv.pcView()) tv.pcView().setBounds(bounds);
  if (settingsView) settingsView.setBounds(bounds);
  if (splashView) splashView.setBounds(bounds);
}
// Keep the settings panel and the loading screen above TV mode.
function raiseOverlays() {
  if (settingsView) win.contentView.addChildView(settingsView);
  if (splashView) win.contentView.addChildView(splashView);
}
// Resolves once Plex Web has loaded (TV mode needs its sign-in).
let plexReadyResolve;
const plexReady = new Promise((r) => { plexReadyResolve = r; });

// ---- loading screen (like Plex's own) --------------------------------------
// Covers Plex until it has drawn its menu or posters, then fades away.
function showSplash() {
  splashView = new WebContentsView({
    webPreferences: { preload: PRELOAD, contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  splashView.setBackgroundColor(theme().title);
  win.contentView.addChildView(splashView);
  layout();
  splashView.webContents.loadFile(path.join(__dirname, "loading.html"));
  setTimeout(hideSplash, 15000);   // never block the app
}
function hideSplash() {
  if (!splashView) return;
  const v = splashView;
  splashView = null;
  v.webContents.executeJavaScript("document.body.classList.add('done')").catch(() => {});
  setTimeout(() => {
    try { win.contentView.removeChildView(v); v.webContents.close(); } catch {}
    if (!settingsView) focusInUse();
  }, 350);
}

function createWindow() {
  const state = loadWindowState();
  const webPreferences = { preload: PRELOAD, contextIsolation: true, nodeIntegration: false, sandbox: true };

  win = new BrowserWindow({
    x: state.x, y: state.y, width: state.width, height: state.height,
    minWidth: 800, minHeight: 560,
    title: "PlexDeck",
    icon: ICON,
    backgroundColor: theme().title,
    show: false,
    // No Windows frame: we draw the title bar; Windows draws min/max/close in our colours.
    titleBarStyle: "hidden",
    titleBarOverlay: { color: theme().title, symbolColor: theme().fg, height: TITLE_H },
    webPreferences,
  });
  if (state.maximized) win.maximize();
  win.on("page-title-updated", (e) => e.preventDefault());
  win.webContents.on("will-navigate", (e) => e.preventDefault());   // the title bar never navigates
  win.webContents.on("before-input-event", onShortcut);
  win.loadFile(path.join(__dirname, "titlebar.html"));
  win.once("ready-to-show", () => {
    if (startHidden) return;   // started with Windows → stay in the tray
    win.show();
    applyStartFlags(process.argv, false);
    focusInUse();
  });
  // ✕ quits PlexDeck (it used to hide to the tray). Minimise is Windows' own, to the taskbar; with
  // Settings → Minimise to the tray (off by default) it goes to the tray instead: no taskbar button.
  win.on("close", () => {
    saveWindowState();
    // ✕ ends PlexDeck, all of it: its tray icon goes at once (Windows otherwise leaves the icon
    // there until the pointer passes over it, which reads as "it went to the tray")…
    removeTray();
    if (!isQuitting) app.quit();   // (also with another window of ours open: Settings, the track tool)
    // …and should anything hold the quit up (the screen being put back, a window that won't
    // close), it ends anyway.
    setTimeout(() => app.exit(0), 8000);
  });
  win.on("minimize", () => {
    if (isQuitting || !config.minimizeToTray || !tray) return;
    win.hide();
    if (!config.trayHintShown) {
      tray.displayBalloon({
        iconType: "info",
        title: tr("PlexDeck is still running"),
        content: tr("It's in the tray, so music keeps playing. Right-click the icon for controls or Quit."),
      });
      config = { ...config, trayHintShown: true };
      writeJson(dataFile("config.json"), config);
    }
  });
  win.on("focus", () => {
    win.webContents.send("titlebar:focus", true);
    focusInUse();
  });
  // Clicking the title bar (PC / TV, Auto, the menus) mustn't keep the focus there: the
  // controller only works in the page that has focus.
  win.webContents.on("focus", () => setTimeout(() => { if (win.isFocused()) focusInUse(); }, 0));
  win.on("blur", () => { if (!appMenu.isOpen() && !appDialog.isOpen()) win.webContents.send("titlebar:focus", false); });   // (not for our own menu or question)

  // Plex, under the title bar. backgroundThrottling off: music keeps playing
  // smoothly and progress keeps syncing while the window is minimised.
  view = new WebContentsView({ webPreferences: { ...webPreferences, backgroundThrottling: false } });
  view.setBackgroundColor(PLEX_BG);
  win.contentView.addChildView(view);
  layout();
  for (const ev of ["resize", "maximize", "unmaximize", "enter-full-screen", "leave-full-screen"]) win.on(ev, layout);

  const contents = view.webContents;
  contents.on("before-input-event", onShortcut);
  contents.on("page-title-updated", (_e, title) => {
    const t = title && title !== "Plex" ? `${title} — PlexDeck` : "PlexDeck";
    win.setTitle(t);
    win.webContents.send("titlebar:title", t);
  });

  // The Plex player's full-screen button: hide our title bar and fill the screen.
  contents.on("enter-html-full-screen", () => {
    htmlFullScreen = true;
    if (!win.isFullScreen()) win.setFullScreen(true);
    layout();
  });
  contents.on("leave-html-full-screen", () => {
    htmlFullScreen = false;
    if (win.isFullScreen()) win.setFullScreen(false);
    layout();
  });

  guardLinks(contents);

  contents.on("did-fail-load", (_e, code, desc, url, isMainFrame) => {
    if (!isMainFrame || code === -3) return;   // -3 = aborted (normal)
    hideSplash();
    const html = `<body style="background:${PLEX_BG};color:#ddd;font:15px Segoe UI;display:grid;place-items:center;height:100vh;margin:0">
      <div style="text-align:center"><h2 style="color:#e5a00d">${tr("Can't reach Plex")}</h2>
      <p>${String(desc).replace(/[<>&]/g, "")} (${code})</p><p>${String(url).replace(/[<>&]/g, "")}</p>
      <p>${tr("Check your internet connection, then press <b>F5</b> to try again.")}</p></div></body>`;
    contents.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html));
  });

  win.on("app-command", (_e, cmd) => {
    if (cmd === "browser-backward") navigate(-1);
    if (cmd === "browser-forward") navigate(1);
  });

  if (!app.isPackaged) contents.on("did-navigate", (_e, url) => console.log("[nav]", url));
  // (signed in or out of Plex: the title bar's "Sign in with your browser" follows)
  contents.on("did-finish-load", () => tv.checkSignedIn());
  contents.on("did-navigate-in-page", () => tv.checkSignedIn());
  showSplash();
  contents.loadURL(plexUrl());
}

// Plex, plex.tv sign-in and your server stay in the app; other links open in your browser.
// Pop-ups only open right after a click or key press, like in Chrome (Plex's sign-in
// page otherwise opens a Google sign-in window on its own).
function guardLinks(contents) {
  let lastInputAt = 0;
  contents.on("input-event", (_e, input) => {
    if (/^(mouseDown|mouseUp|keyDown|rawKeyDown|char|gestureTap)$/.test(input.type)) lastInputAt = Date.now();
  });
  contents.on("will-navigate", (e, url) => {
    if (!isPlexUrl(url) && !isAuthUrl(url)) { e.preventDefault(); openExternal(url); }
  });
  contents.setWindowOpenHandler(({ url }) => {
    if (Date.now() - lastInputAt > 3000) return { action: "deny" };
    if (isPlexUrl(url) || isAuthUrl(url) || url === "about:blank") {
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          icon: ICON, backgroundColor: PLEX_BG, autoHideMenuBar: true, parent: win, width: 520, height: 720,
          webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true },
        },
      };
    }
    openExternal(url);
    return { action: "deny" };
  });
}

// ---- desktop settings overlay ---------------------------------------------
function publicSettings() {
  return {
    ...Object.fromEntries(Object.keys(DEFAULTS).map((k) => [k, config[k]])),
    importedOldSettings: !!config.importedOldSettings,
    saverPinned: !!config.saverPinned,
    // For the theme swatches: title bar, page and accent colour of each.
    themes: Object.entries(THEMES).map(([id, t]) => ({
      id, label: tr(t.label), title: t.title, accent: t.accent, page: t.solid || t.modal || PLEX_BG,
    })),
    languages: i18n.languages(),
    packaged: app.isPackaged,
    version: app.getVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
  };
}
// Audio & subtitle tool, starting on the show / movie you're looking at if there is one.
async function openTrackTool(key) {
  if (!key && tv.mode() !== "tv") {
    try {
      const hash = await wc().executeJavaScript("location.hash");
      const m = /key=%2Flibrary%2Fmetadata%2F(\d+)/i.exec(hash) || /\/library\/metadata\/(\d+)/.exec(decodeURIComponent(hash));
      if (m) key = m[1];
    } catch {}
  }
  openSettings("tracks.html", key ? { key: String(key) } : {});
}
ipcMain.on("tracks:open", (e, key) => {
  if (tv.view() && e.sender === tv.view().webContents) openTrackTool(/^\d+$/.test(String(key)) ? String(key) : null);
});

// The overlay shows our settings, or another of our tool pages (audio & subtitle tool).
function openSettings(page = "settings.html", query = {}) {
  if (typeof page !== "string") page = "settings.html";
  if (settingsView || !win) return;
  settingsView = new WebContentsView({
    webPreferences: { preload: PRELOAD, contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  settingsView.setBackgroundColor("#00000000");   // the page draws its own dimmed backdrop
  win.contentView.addChildView(settingsView);
  layout();
  settingsView.webContents.on("before-input-event", onShortcut);
  settingsView.webContents.on("will-navigate", (e) => e.preventDefault());
  settingsView.webContents.loadFile(path.join(__dirname, page), { query });
  settingsView.webContents.once("did-finish-load", () => settingsView && settingsView.webContents.focus());
  wc().send("plex:overlay", true);
  if (tv.view()) tv.view().webContents.send("tv:overlay", true);
}
function closeSettings() {
  if (!settingsView) return;
  win.contentView.removeChildView(settingsView);
  settingsView.webContents.close();
  settingsView = null;
  wc().send("plex:overlay", false);
  if (tv.view()) tv.view().webContents.send("tv:overlay", false);
  if (tv.mode() === "tv" && tv.view()) tv.view().webContents.focus(); else activeWc().focus();
}

// ---- settings backup ----------------------------------------------------------
// Export / import PlexDeck's own settings as a .json file. Never in the file: where your
// server is (the Plex sign-in and profile tokens aren't settings, so they never are either).
const NOT_EXPORTED = new Set(["source", "serverUrl"]);
const SETTING_NAMES = {
  autoSkipIntro: N_("Skip intros automatically"), skipIntroDelay: N_("Intro skip delay"), autoSkipCredits: N_("Skip credits automatically"),
  skipCreditsDelay: N_("Credits skip delay"), autoPlay: N_("Auto Play"), autoPlayCountdown: N_("Auto Play Countdown"), upNextAt: N_("Show Up Next"), specialsInOrder: N_("Specials in airing order"),passoutHours: N_("Passout Protection"), rewindOnResume: N_("Rewind Video on Resume"), jumpBack: N_("Jump back"), jumpForward: N_("Jump forward"), textSize: N_("Text size"), fontFamily: N_("Font"), plexColours: N_("Plex colours"),
  keyboardNav: N_("Arrow-key navigation"), controller: N_("Game controller"), startMaximized: N_("Start maximised"), theme: N_("Theme"),
  minimizeToTray: N_("Minimise to the tray"),startWithWindows: N_("Start with Windows"), startMode: N_("Start in"), autoMode: N_("Switch mode by itself"), askUserAtStart: N_("Ask who's watching"), heroTitle: N_("Title Style"),
  pcInterface: N_("PC Mode Shows"), pcPlayerEngine: N_("PC mode player"), playerEngine: N_("TV mode player"), hdr: N_("HDR"), passthrough: N_("Surround passthrough"),
  matchRefresh: N_("Match refresh rate"), videoNativeRes: N_("Play at full resolution"), autoHdr: N_("Switch HDR on for HDR videos"), rtxUpscale: N_("RTX Super Resolution"), rtxHdr: N_("RTX Video HDR"), defaultVolume: N_("Volume"), hwDecode: N_("Hardware decoding"), subSize: N_("Subtitle size"),
  subColor: N_("Subtitle colour"), subPosition: N_("Subtitle position"), subBackground: N_("Subtitle background"),
  preferredAudioLang: N_("Audio language"), autoSubtitles: N_("Subtitles on by themselves"), preferredSubtitleLang: N_("Subtitle language"),
  preferNonSdh: N_("Prefer subtitles without SDH"), audioChannels: N_("Audio channels"), themeMusic: N_("Theme music"), themeVolume: N_("Theme music volume"), tvTextSize: N_("TV mode interface size"), tvFontSize: N_("TV mode text size"), tvCardSize: N_("TV mode card size"),screensaver: N_("Screensaver"), saverArt: N_("Screensaver pictures"), saverDim: N_("Screensaver dimming"), playerDim: N_("Player dimming"), saverSecs: N_("Screensaver next picture after"), saverOutline: N_("Screensaver clock outline"),language: N_("Language"),
  musicVisualiser: N_("Music visualiser"), tvKeys: N_("Key bindings"),
};
const showValue = (k, v) => (k === "theme" && THEMES[v] ? tr(THEMES[v].label) : typeof v === "boolean" ? (v ? tr("on") : tr("off")) : v === "" ? tr("(default)")
  : k === "tvKeys" ? (Object.keys(v || {}).length ? tr("{n} changed", { n: Object.keys(v).length }) : tr("(default)")) : String(v));
async function exportSettings() {
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    title: tr("Export PlexDeck settings"), defaultPath: path.join(app.getPath("documents"), "PlexDeck settings.json"),
    filters: [{ name: tr("PlexDeck settings"), extensions: ["json"] }],
  });
  if (canceled || !filePath) return null;
  const settings = Object.fromEntries(Object.keys(DEFAULTS).filter((k) => !NOT_EXPORTED.has(k)).map((k) => [k, config[k]]));
  try {
    fs.writeFileSync(filePath, JSON.stringify({ app: "PlexDeck", version: app.getVersion(), exported: new Date().toISOString(), settings }, null, 2));
    return tr("Saved to {file}", { file: filePath });
  } catch (err) {
    return tr("Couldn't save: {error}", { error: err.message });
  }
}
async function importSettings() {
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    title: tr("Import PlexDeck settings"), defaultPath: app.getPath("documents"), properties: ["openFile"],
    filters: [{ name: tr("PlexDeck settings"), extensions: ["json"] }],
  });
  if (canceled || !filePaths || !filePaths[0]) return null;
  const data = readJson(filePaths[0], null);
  if (!data || data.app !== "PlexDeck" || !data.settings || typeof data.settings !== "object") return tr("That file isn't a PlexDeck settings file.");
  // Only known settings of the right kind, and only the ones that change something.
  const changes = Object.entries(data.settings).filter(([k, v]) =>
    k in DEFAULTS && !NOT_EXPORTED.has(k) && typeof v === typeof DEFAULTS[k] && v !== null && JSON.stringify(v) !== JSON.stringify(config[k]) && (k !== "theme" || THEMES[v]));
  if (!changes.length) return tr("Nothing to change: these are the settings you already have.");
  const lines = changes.map(([k, v]) => `${SETTING_NAMES[k] ? tr(SETTING_NAMES[k]) : k}: ${showValue(k, config[k])} → ${showValue(k, v)}`);
  const { response } = await appDialog.box({
    type: "question", title: tr("Import settings"), message: changes.length === 1 ? tr("Change 1 setting?") : tr("Change {n} settings?", { n: changes.length }),
    detail: lines.slice(0, 20).join("\n") + (lines.length > 20 ? "\n" + tr("…and {n} more", { n: lines.length - 20 }) : ""),
    buttons: [tr("Import"), tr("Cancel")], defaultId: 0, cancelId: 1,
  });
  if (response !== 0) return null;
  for (const [k, v] of changes) setSetting(k, v);
  return changes.length === 1 ? tr("Imported 1 setting.") : tr("Imported {n} settings.", { n: changes.length });
}
ipcMain.handle("settings:export", (e) => (fromLocalPage(e) ? exportSettings() : null));
ipcMain.handle("settings:import", (e) => (fromLocalPage(e) ? importSettings() : null));

const REPO_URL = "https://github.com/Farathim89/plexdeck";

// ---- update check -------------------------------------------------------------
// Asks GitHub for the newest release. If it's newer: an "Update x.y.z" pill in the
// title bar and a Windows notification (once per version). Clicking either offers a
// one-click install, like ABS-DA:
//  - installed: electron-updater downloads the new Setup, installs it quietly on restart;
//  - portable folder: downloads the new zip into plexdeck-data\update, checks it against
//    the SHA-256 GitHub publishes, then a small hidden PowerShell waits for PlexDeck to
//    close, copies the new files over the folder (plexdeck-data stays) and starts it again.
// The older single-file portable .exe can't replace itself: it opens the download page.
// Nothing installs without a click. Automatic checks can be turned off; Help → Check for
// updates… always works.
const RELEASES_API = "https://api.github.com/repos/Farathim89/plexdeck/releases/latest";
let latestRelease = null;   // { version, url, zip } when GitHub has a newer version
const autoUpdateCheck = () => config.updateCheck !== false;
const folderMode = app.isPackaged && !process.env.PORTABLE_EXECUTABLE_DIR && !!PORTABLE_DIR;
const canSelfUpdate = app.isPackaged && (!PORTABLE_DIR || folderMode);
let folderUpdate = null;   // { zip } once the portable update is downloaded and checked
let updateState = "idle";  // "idle" | "downloading" | "ready"
let updatePercent = 0;
let updater = null;
function getUpdater() {
  if (updater) return updater;
  updater = require("electron-updater").autoUpdater;
  updater.autoDownload = false;          // never without asking
  updater.autoInstallOnAppQuit = true;   // downloaded but not restarted yet: installs when you quit
  updater.on("error", () => {});         // handled where we call it
  updater.on("download-progress", (p) => {
    const pct = Math.floor(p.percent || 0);
    if (pct !== updatePercent) { updatePercent = pct; sendUpdateToTitleBar(); }
  });
  return updater;
}
// ---- the update's card (PC mode) ----------------------------------------------------------
// One card in PlexDeck's own look (appdialog.js) that goes through the steps: a new version
// is out (with what's new) → downloading (a bar) → ready: restart now or later → installing.
// TV mode asks its own questions (with the controller) and never gets this card.
let updateFail = "";          // "download" | "start": what the card says went wrong
let updateRestarting = false; // the card says "Installing…" while PlexDeck closes
let updateCardOn = false;
function updateCard() {
  const v = latestRelease ? latestRelease.version : "";
  const base = { key: "update", icon: "update" };
  if (updateFail) {
    return { ...base, icon: "warn", title: updateFail === "start" ? tr("Couldn't start the update") : tr("Couldn't download the update"),
      detail: tr("You can download it from GitHub instead."),
      buttons: [{ id: "page", label: tr("Open download page"), primary: true }, { id: "close", label: tr("Close") }], cancel: "close" };
  }
  if (updateRestarting) {
    return { ...base, busy: true, title: tr("Installing PlexDeck {version}…", { version: v }),
      detail: tr("PlexDeck closes and opens again by itself. This takes a few seconds."), buttons: [] };
  }
  if (updateState === "ready") {
    return { ...base, icon: "ok", title: tr("PlexDeck {version} is ready to install", { version: v }),
      detail: tr("PlexDeck closes, installs the update and opens again by itself. It takes about ten seconds.") + "\n\n" +
        tr("Watching something? Choose Later: it installs when you quit PlexDeck."),
      buttons: [{ id: "restart", label: tr("Restart now"), primary: true }, { id: "later", label: tr("Later") }], cancel: "later" };
  }
  if (updateState === "downloading") {
    return { ...base, title: tr("Downloading PlexDeck {version}…", { version: v }),
      detail: tr("You can go on using PlexDeck. It asks before it restarts."), progress: updatePercent,
      buttons: [{ id: "hide", label: tr("Hide") }], cancel: "hide" };
  }
  const self = canSelfUpdate && !(folderMode && !(latestRelease && latestRelease.zip));
  return { ...base, title: tr("PlexDeck {version} is available", { version: v }), detail: tr("You have {current}.", { current: app.getVersion() }),
    notes: latestRelease ? latestRelease.notes || "" : "",
    buttons: self ? [{ id: "download", label: tr("Update now"), primary: true }, { id: "page", label: tr("Release page") }, { id: "later", label: tr("Later") }]
      : [{ id: "page", label: tr("Open download page"), primary: true }, { id: "later", label: tr("Later") }],
    cancel: "later" };
}
async function showUpdateCard() {
  if (updateCardOn || !win || win.isDestroyed()) return;
  updateCardOn = true;
  try {
    for (;;) {
      const pick = await appDialog.show(updateCard());
      if (pick === "next") continue;                      // it got further (or failed): the next step
      if (pick === "download") { downloadUpdate(); continue; }
      if (pick === "restart") { restartToUpdate(); if (updateRestarting || updateFail) continue; return; }
      if (pick === "page") openUpdatePage();
      updateFail = "";
      return;
    }
  } finally { updateCardOn = false; }
}
// The card that shows goes to its next step; none showing (hidden, or never opened): it opens.
function updateCardStep({ open = true } = {}) {
  if (appDialog.end("next", "update")) return;
  if (open) showUpdateCard();
}
// fromTv: TV mode asks its own questions (with the controller), so no card here
async function downloadUpdate({ fromTv = false } = {}) {
  if (updateState !== "idle") return;
  updateState = "downloading"; updatePercent = 0; updateFail = "";
  sendUpdateToTitleBar();
  try {
    if (folderMode) await downloadFolderUpdate();
    else {
      const u = getUpdater();
      const found = await u.checkForUpdates();
      if (!found || !found.updateInfo || !isNewer(found.updateInfo.version, app.getVersion())) throw new Error("no update");
      const v = found.updateInfo.version;
      if (!latestRelease || latestRelease.version !== v) latestRelease = { version: v, url: `${REPO_URL}/releases/tag/v${v}` };
      await u.downloadUpdate();
    }
    updateState = "ready";
    sendUpdateToTitleBar();
    if (!fromTv) updateCardStep();
  } catch {
    updateState = "idle";
    sendUpdateToTitleBar({ failed: true });
    if (fromTv) return;
    updateFail = "download";
    updateCardStep();
  }
}
function restartToUpdate() {
  if (updateState !== "ready" || updateRestarting) return;
  // (first the card says "Installing…": starting the helper holds PlexDeck up for a moment)
  updateRestarting = true;
  updateCardStep({ open: false });
  setTimeout(() => {
    // (only quit once the helper that swaps the files really runs: else PlexDeck would close
    // and never come back)
    if (folderMode && !runFolderUpdate(true)) { updateRestarting = false; updateHelperFailed(); return; }
    isQuitting = true;
    saveWindowState();
    config = { ...config, updatedFrom: app.getVersion() };
    writeJson(dataFile("config.json"), config);
    if (folderMode) setTimeout(() => app.quit(), 100);
    else setImmediate(() => getUpdater().quitAndInstall(true, true));   // quiet install, then start again
  }, 300);
}
// The helper didn't start (PowerShell blocked on this PC?): stay open and say so.
function updateHelperFailed() {
  sendUpdateToTitleBar({ failed: true });
  if (!win || win.isDestroyed()) return;
  if (tv.mode() === "tv" && appDialog.showingKey() !== "update") return;   // (started from TV mode's own question: it says so itself)
  updateFail = "start";
  updateCardStep();
}

// ---- the portable folder's own update ---------------------------------------------
const updateDir = () => path.join(app.getPath("userData"), "update");
// Download with progress in the title bar; returns the file's SHA-256.
async function downloadFile(url, dest, size) {
  const res = await net.fetch(url);
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
  const total = Number(res.headers.get("content-length")) || size || 0;
  const hash = require("crypto").createHash("sha256");
  const out = fs.createWriteStream(dest);
  const reader = res.body.getReader();
  let got = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      hash.update(chunk);
      if (!out.write(chunk)) await new Promise((r) => out.once("drain", r));
      got += chunk.length;
      const pct = total ? Math.floor((got / total) * 100) : 0;
      if (pct !== updatePercent) { updatePercent = pct; sendUpdateToTitleBar(); }
    }
  } finally {
    await new Promise((r) => out.end(r));
  }
  if (size && got !== size) throw new Error(`size ${got} ≠ ${size}`);
  return hash.digest("hex");
}
// The fingerprint GitHub gives the file, else the one in the release's SHA256SUMS.txt.
async function expectedSha(zip) {
  if (zip.sha256) return zip.sha256;
  if (!zip.sums) return null;
  const res = await net.fetch(zip.sums).catch(() => null);
  const text = res && res.ok ? await res.text() : "";
  const line = text.split(/\r?\n/).find((l) => l.trim().endsWith(zip.name));
  return line ? line.trim().split(/\s+/)[0].toLowerCase() : null;
}
async function downloadFolderUpdate() {
  const zip = latestRelease && latestRelease.zip;
  if (!zip) throw new Error("no zip in this release");
  fs.mkdirSync(updateDir(), { recursive: true });
  const target = path.join(updateDir(), zip.name), part = target + ".download";
  const want = await expectedSha(zip);
  const sha = await downloadFile(zip.url, part, zip.size);
  if (!want || sha !== want) { try { fs.unlinkSync(part); } catch {} throw new Error("checksum mismatch"); }
  try { fs.unlinkSync(target); } catch {}
  fs.renameSync(part, target);
  folderUpdate = { zip: target };
}
// PowerShell that waits for PlexDeck to close, puts the new files over the folder
// (only the app's own files — plexdeck-data and anything else you keep there stay)
// and, if asked, starts PlexDeck again the way it was started (hidden stays hidden).
// While it works, plexdeck-data/update/updating holds its process id: a TV front end (MediaDeck)
// waits for that file to go before it starts PlexDeck again (a stale one: that process is gone).
function folderUpdateScript({ zip, tmp, dest, exe, restart, args = [], marker }) {
  const q = (str) => "'" + String(str).replace(/'/g, "''") + "'";
  return `$ProgressPreference = 'SilentlyContinue'; $zip = ${q(zip)}; $tmp = ${q(tmp)}; $dest = ${q(dest)}; $exe = ${q(exe)}; $marker = ${q(marker)};` +
    "Set-Content -LiteralPath $marker -Value $PID -ErrorAction SilentlyContinue; try {" +
    "for ($i = 0; $i -lt 240; $i++) { if (-not (Get-Process | Where-Object { $_.Path -eq $exe })) { break }; Start-Sleep -Milliseconds 500 };" +
    "Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue;" +
    "Expand-Archive -LiteralPath $zip -DestinationPath $tmp -Force;" +
    // the zip holds the files directly, or inside one folder
    "$src = $tmp; $top = @(Get-ChildItem -LiteralPath $tmp);" +
    "if ($top.Count -eq 1 -and $top[0].PSIsContainer) { $src = $top[0].FullName };" +
    "if (Test-Path -LiteralPath (Join-Path $src 'PlexDeck.exe')) { robocopy $src $dest /E /R:30 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Null };" +
    (restart ? `Start-Process -FilePath $exe${args.length ? ` -ArgumentList ${args.map(q).join(",")}` : ""};` : "") +
    "Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue;" +
    "Remove-Item -LiteralPath $zip -Force -ErrorAction SilentlyContinue" +
    "} finally { Remove-Item -LiteralPath $marker -Force -ErrorAction SilentlyContinue }";
}
function runFolderUpdate(restart) {
  if (!folderUpdate) return false;
  // Started again the way it is now: hidden stays hidden, and full screen / TV mode come back
  // (a TV front end like MediaDeck starts PlexDeck with --fullscreen --tv)
  const args = process.argv.includes("--hidden") ? ["--hidden"] : [];
  if (restart && win && !win.isDestroyed() && win.isFullScreen()) args.push("--fullscreen");
  if (restart && tv.mode() === "tv") args.push("--tv");
  const script = folderUpdateScript({
    zip: folderUpdate.zip, tmp: path.join(updateDir(), "unpacked"), dest: exeDir, exe: process.execPath, restart, args,
    marker: path.join(updateDir(), "updating"),
  });
  // The helper is a PowerShell of its own that outlives us, started by a first, short one
  // (Start-Process, hidden). It used to be started straight from here, "detached": such a
  // PowerShell has no console, and on newer Windows 11 it ends at once without running anything —
  // PlexDeck closed and never came back. We wait for the first one (a moment) and then for the
  // helper's own sign of life (its marker file), so we know it runs before we quit.
  const enc = (text) => Buffer.from(text, "utf16le").toString("base64");
  const marker = path.join(updateDir(), "updating");
  try { fs.unlinkSync(marker); } catch {}
  const launcher = "Start-Process -FilePath powershell.exe -WindowStyle Hidden -ArgumentList " +
    `'-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand','${enc(script)}'`;
  let started = false;
  try {
    const r = require("child_process").spawnSync("powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", enc(launcher)],
      { stdio: "ignore", windowsHide: true, timeout: 20000 });
    started = !r.error && r.status === 0;
    for (let i = 0; started && i < 100 && !fs.existsSync(marker); i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    started = started && fs.existsSync(marker);
  } catch {}
  if (started) folderUpdate = null;
  return started;
}
// Downloaded but you chose Later: it goes in when you quit (without starting again).
app.on("will-quit", () => { if (folderUpdate && updateState === "ready" && !updateRestarting) runFolderUpdate(false); });
// Clicked the title-bar pill, the notification, or "Check for updates…".
function onUpdateClick() {
  if (!latestRelease && updateState === "idle") return openUpdatePage();
  showUpdateCard();
}
function isNewer(a, b) {
  const pa = String(a).split(".").map((n) => parseInt(n, 10) || 0);
  const pb = String(b).split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  return false;
}
function updatePill() {
  const v = latestRelease ? latestRelease.version : "";
  if (updateState === "downloading") return { label: tr("Downloading {percent}%", { percent: updatePercent }), tip: tr("Downloading PlexDeck {version}…", { version: v }) };
  if (updateState === "ready") return { label: tr("Restart to update"), tip: tr("PlexDeck {version} is downloaded. Click to restart and install it.", { version: v }) };
  if (!latestRelease) return null;
  return {
    label: tr("Update {version}", { version: v }),
    tip: canSelfUpdate ? tr("PlexDeck {version} is out (you have {current}). Click to install it.", { version: v, current: app.getVersion() })
      : tr("PlexDeck {version} is out (you have {current}). Click to download it.", { version: v, current: app.getVersion() }),
  };
}
function sendUpdateToTitleBar(extra = {}) {
  if (!win || win.isDestroyed()) return;
  win.webContents.send("titlebar:update", updatePill());
  if (updateState === "downloading") appDialog.patch({ progress: updatePercent }, "update");
  if (tv.view()) tv.view().webContents.send("tv:update", { ...updateInfo(), ...extra });   // TV mode has no title bar in full screen
}
// The update as TV mode shows it (Settings → About, its own questions)
function updateInfo() {
  return {
    state: updateState, percent: updatePercent, current: app.getVersion(),
    version: latestRelease ? latestRelease.version : null,
    canInstall: canSelfUpdate && !(folderMode && !(latestRelease && latestRelease.zip)),
  };
}
// The portable zip of a release (with GitHub's SHA-256 for it, when it gives one).
function pickZip(assets) {
  const a = (assets || []).find((x) => /^PlexDeck-Portable-[\d.]+\.zip$/i.test(x.name));
  const sums = (assets || []).find((x) => x.name === "SHA256SUMS.txt");
  return a ? { name: a.name, url: a.browser_download_url, size: a.size,
    sha256: String(a.digest || "").replace(/^sha256:/i, "").toLowerCase() || null, sums: sums ? sums.browser_download_url : null } : null;
}
// A release's text for the update card: without the heading that only repeats its name
const releaseNotes = (body, version) => String(body || "").replace(new RegExp(`^\\s*#+\\s*PlexDeck\\s+${String(version).replace(/\./g, "\\.")}\\s*\\r?\\n`), "").trim().slice(0, 6000);
const openUpdatePage = () => openExternal(latestRelease ? latestRelease.url : `${REPO_URL}/releases/latest`);
async function checkForUpdates(manual) {
  try {
    const res = await net.fetch(RELEASES_API, { headers: { Accept: "application/vnd.github+json" } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const rel = await res.json();
    const version = String(rel.tag_name || "").replace(/^v/i, "");
    if (version && isNewer(version, app.getVersion())) {
      latestRelease = { version, url: rel.html_url || `${REPO_URL}/releases/latest`, zip: pickZip(rel.assets), notes: releaseNotes(rel.body, version) };
      sendUpdateToTitleBar();
      if (manual) showUpdateCard();
      else if (config.updateNotified !== version && Notification.isSupported()) {
        config = { ...config, updateNotified: version };
        writeJson(dataFile("config.json"), config);
        const n = new Notification({ title: tr("PlexDeck update available"), body: tr("Version {version} is out (you have {current}).", { version, current: app.getVersion() }), icon: ICON });
        n.on("click", () => { showWindow(); onUpdateClick(); });
        n.show();
      }
    } else if (updateState !== "idle") {
      if (manual) showUpdateCard();
    } else {
      latestRelease = null;
      sendUpdateToTitleBar();
      if (manual) appDialog.show({ icon: "ok", title: tr("PlexDeck is up to date"), detail: tr("You have the newest version, {current}.", { current: app.getVersion() }), buttons: [{ id: "ok", label: tr("OK"), primary: true }], cancel: "ok" });
    }
    return true;
  } catch {
    if (manual) appDialog.show({ icon: "warn", title: tr("Couldn't check for updates"), detail: tr("GitHub couldn't be reached. Check your internet connection and try again."), buttons: [{ id: "ok", label: tr("OK"), primary: true }], cancel: "ok" });
    return false;
  }
}
function startUpdateChecks() {
  // Just updated: say so once, and tidy up what the update left.
  if (config.updatedFrom && config.updatedFrom !== app.getVersion()) {
    const from = config.updatedFrom;
    config = { ...config, updatedFrom: null };
    writeJson(dataFile("config.json"), config);
    if (Notification.isSupported()) new Notification({ title: "PlexDeck", body: tr("Updated to {version} (from {from}).", { version: app.getVersion(), from }), icon: ICON }).show();
    try { fs.rmSync(updateDir(), { recursive: true, force: true }); } catch {}
  }
  setTimeout(() => { if (autoUpdateCheck()) checkForUpdates(false); }, 10000);
  setInterval(() => { if (autoUpdateCheck()) checkForUpdates(false); }, 12 * 60 * 60 * 1000);
}
ipcMain.on("titlebar:open-update", (e) => { if (fromLocalPage(e)) onUpdateClick(); });
// TV mode: the same update, with its own questions (the controller can't press Windows' dialogs)
ipcMain.handle("tv:update", async (e, action) => {
  if (!tv.view() || e.sender !== tv.view().webContents) return null;
  if (action === "check") { const ok = await checkForUpdates(false); return { ...updateInfo(), failed: !ok }; }
  if (action === "download" && updateInfo().canInstall) downloadUpdate({ fromTv: true });
  if (action === "restart") restartToUpdate();
  return updateInfo();
});
async function showAbout() {
  const { response } = await appDialog.box({
    type: "info",
    title: tr("About PlexDeck"),
    message: `PlexDeck ${app.getVersion()}`,
    detail: tr("An unofficial Windows app for Plex, by Farathim.") + "\n" +
      tr("Free software under the GNU GPL v3 or later. Plays video with mpv (GPL).") + "\n" +
      tr("Not made by or affiliated with Plex, Inc. Plex and the Plex web app belong to Plex, Inc.") + "\n\n" +
      `Electron ${process.versions.electron} · Chromium ${process.versions.chrome}`,
    buttons: [tr("OK"), tr("PlexDeck on GitHub")],
    defaultId: 0,
    cancelId: 0,
  });
  if (response === 1) openExternal(REPO_URL);
}

// Shortcuts are shown in the menu but handled by onShortcut, so they never fire twice.
const shortcut = (accelerator) => ({ accelerator, registerAccelerator: false });

// The order of the top-level menus must match the buttons in titlebar.html.
// Which browser "Sign in with your browser" opens: Windows' default, or one of those on this PC
function signInBrowserMenu() {
  const b = tv.signInBrowsers();
  if (!b.list.length) return [];
  return [{ label: tr("Open in"), submenu: [
    { label: b.def ? tr("Default ({browser})", { browser: b.def }) : tr("Default browser"), type: "checkbox", checked: !b.chosen, click: () => tv.setSignInBrowser("") },
    ...b.list.map((name) => ({ label: name, type: "checkbox", checked: b.chosen === name, click: () => tv.setSignInBrowser(name) })),
  ] }];
}

// ---- Settings as a menu ------------------------------------------------------------------
// TV mode's Settings (the same groups, names and choices), in the title bar: switches tick, a
// choice opens its list with the one in use marked. All of them are the settings of the
// PlexDeck settings window.
const secsText = (v) => (v === 0 ? tr("at once") : v === 1 ? tr("1 second") : tr("{n} seconds", { n: v }));
const pctText = (n) => `${Math.round(n * 100)} %`;
const SET_LANGS = ["Any", "English", "Japanese", "Swedish", "German", "French", "Spanish", "Italian", "Korean", "Chinese"];
const THEME_LEVELS = [{ v: 15, l: N_("Quiet") }, { v: 30, l: N_("Medium") }, { v: 50, l: N_("High") }, { v: 80, l: N_("Loud") }];
function speakersText(a) { return a ? [a.layout, a.device].filter(Boolean).join(" · ") : tr("Unknown"); }
function settingsMenu() {
  const same = (a, b) => a === b || (a != null && b != null && String(a) === String(b));
  const toggle = (label, key) => ({ label, type: "checkbox", checked: !!config[key], click: (item) => setSetting(key, item.checked) });
  // a choice: its list, the one in use marked; a value of your own (set in the settings window) gets a line too
  const choice = (label, key, options, { fmt = null, close = false } = {}) => {
    const cur = config[key];
    let opts = options;
    if (fmt && cur != null && !options.some((o) => same(o.v, cur))) opts = [...options, { v: cur, l: fmt(cur) }].sort((a, b) => a.v - b.v);
    const now = opts.find((o) => same(o.v, cur));
    return { label, value: now ? now.l : "", submenu: opts.map((o) => ({ label: o.l, type: "radio", checked: same(o.v, cur), close, click: () => setSetting(key, o.v) })) };
  };
  const nums = (list, fmt) => list.map((n) => ({ v: n, l: fmt(n) }));
  const range = (from, to, by, fmt) => { const o = []; for (let n = from; n <= to; n += by) o.push({ v: n, l: fmt(n) }); return o; };
  const percent = (n) => `${n} %`;
  const offOr = (fmt) => (n) => (n ? fmt(n) : tr("Off"));
  const skip = [{ v: false, l: tr("Manual") }, { v: true, l: tr("Automatic") }];
  const sizes = nums([0.85, 1, 1.15, 1.3, 1.5], pctText);
  return [
    { label: tr("Account"), submenu: [
      choice(tr("Language"), "language", [{ v: "", l: tr("Automatic (like Windows)") }, ...i18n.languages().map((l) => ({ v: l.code, l: l.name }))], { close: true }),
      toggle(tr("Ask Who's Watching at Start"), "askUserAtStart"),
      { type: "separator" },
      { label: tr("Plex Account Settings"), click: () => openPlexSettings("#!/settings/account") },
    ] },
    { label: tr("Experience"), submenu: [
      choice(tr("Theme"), "theme", Object.entries(THEMES).map(([id, t]) => ({ v: id, l: tr(t.label) })), { close: true }),
      choice(tr("Interface Size"), "tvTextSize", sizes, { fmt: pctText }),
      choice(tr("Text Size"), "tvFontSize", sizes, { fmt: pctText }),
      choice(tr("Card Size"), "tvCardSize", nums([0.8, 0.9, 1, 1.15, 1.3], pctText), { fmt: pctText }),
      choice(tr("Title Style"), "heroTitle", [{ v: "logo", l: tr("Logo artwork") }, { v: "text", l: tr("Text") }]),
      toggle(tr("Theme Music"), "themeMusic"),
      choice(tr("Theme Music Volume"), "themeVolume", THEME_LEVELS.map((x) => ({ v: x.v, l: tr(x.l) })), { fmt: percent }),
      toggle(tr("Music Visualiser"), "musicVisualiser"),
      { type: "separator" },
      choice(tr("PC Mode Shows"), "pcInterface", [{ v: "own", l: tr("PlexDeck's own pages (new)") }, { v: "web", l: tr("The Plex Web page") }]),
      choice(tr("Start In"), "startMode", [{ v: "last", l: tr("The mode I used last") }, { v: "pc", l: tr("PC mode") }, { v: "tv", l: tr("TV mode") }]),
      toggle(tr("Switch Mode by Itself"), "autoMode"),
    ] },
    { label: tr("Screensaver"), submenu: [
      choice(tr("Start After"), "screensaver", nums([0, 2, 5, 10, 20], (n) => (n ? tr("{n} minutes", { n }) : tr("Never"))), { fmt: (n) => tr("{n} minutes", { n }) }),
      choice(tr("Show"), "saverArt", [{ v: "art", l: tr("Backgrounds") }, { v: "poster", l: tr("Cover art") }, { v: "mix", l: tr("Both, in turn") }]),
      choice(tr("Clock Outline"), "saverOutline", [{ v: "off", l: tr("Off") }, { v: "thin", l: tr("Thin") }, { v: "medium", l: tr("Medium") }, { v: "thick", l: tr("Thick") }]),
      choice(tr("Next Picture After"), "saverSecs", nums([6, 8, 12, 20, 30, 60], secsText), { fmt: secsText }),
      choice(tr("Dim"), "saverDim", range(0, 80, 10, percent), { fmt: percent }),
    ] },
    { label: tr("Player Experience"), submenu: [
      toggle(tr("Auto Play"), "autoPlay"),
      choice(tr("Auto Play Countdown"), "autoPlayCountdown", nums([2, 5, 10, 15, 20, 30], secsText), { fmt: secsText }),
      choice(tr("Show Up Next"), "upNextAt", [{ v: "credits", l: tr("At the credits") }, { v: "end", l: tr("At the end") }]),
      toggle(tr("Specials in Airing Order"), "specialsInOrder"),
      choice(tr("Passout Protection"), "passoutHours", [{ v: 0, l: tr("Off") }, ...[1, 2, 3, 4].map((n) => ({ v: n, l: n === 1 ? tr("After 1 hour") : tr("After {n} hours", { n }) }))]),
      choice(tr("Rewind Video on Resume"), "rewindOnResume", [{ v: 0, l: tr("None") }, ...nums([2, 5, 10, 15, 30], secsText)], { fmt: secsText }),
      { type: "separator" },
      choice(tr("Skip Intros"), "autoSkipIntro", skip),
      choice(tr("Skip Intros After"), "skipIntroDelay", nums([0, 2, 5, 10, 15, 20, 30], secsText), { fmt: secsText }),
      choice(tr("Skip Credits"), "autoSkipCredits", skip),
      choice(tr("Skip Credits After"), "skipCreditsDelay", nums([0, 2, 5, 10, 15, 20, 30], secsText), { fmt: secsText }),
      { type: "separator" },
      choice(tr("Seek Back Time"), "jumpBack", nums([2, 5, 10, 15, 20, 30, 45, 60, 90, 120], secsText), { fmt: secsText }),
      choice(tr("Seek Forward Time"), "jumpForward", nums([2, 5, 10, 15, 20, 30, 45, 60, 90, 120], secsText), { fmt: secsText }),
      { type: "separator" },
      choice(tr("TV mode player"), "playerEngine", [{ v: "mpv", l: tr("Native (mpv)") }, { v: "builtin", l: tr("Built-in") }]),
    ] },
    { label: tr("Video & Audio"),
      // what the sound device gets (asked from the player when this opens, like TV mode does)
      onOpen: () => mpv.speakers().then((a) => appMenu.setValue("speakers", speakersText(a))).catch(() => appMenu.setValue("speakers", tr("Unknown"))),
      submenu: [
      { type: "header", label: tr("Video") },
      toggle(tr("HDR"), "hdr"),
      toggle(tr("Refresh Rate Switching"), "matchRefresh"),
      toggle(tr("Full Resolution for Videos"), "videoNativeRes"),
      toggle(tr("HDR Switching"), "autoHdr"),
      toggle(tr("RTX Super Resolution"), "rtxUpscale"),
      toggle(tr("RTX Video HDR"), "rtxHdr"),
      choice(tr("Hardware Decoding"), "hwDecode", [{ v: "auto", l: tr("Automatic") }, { v: "d3d11", l: "Direct3D 11" }, { v: "off", l: tr("Software") }]),
      choice(tr("Dim"), "playerDim", range(0, 80, 10, offOr(percent)), { fmt: percent }),
      { type: "header", label: tr("Audio") },
      choice(tr("Passthrough"), "passthrough", [{ v: "off", l: tr("Off") }, { v: "dolby-dts", l: "Dolby Digital / DTS" }, { v: "all", l: tr("All (TrueHD, Atmos, DTS-HD)") }]),
      choice(tr("Audio Channels"), "audioChannels", [{ v: "auto", l: tr("Automatic") }, { v: "stereo", l: tr("Stereo") },
        { v: "5.1", l: tr("Up to {layout}", { layout: "5.1" }) }, { v: "7.1", l: tr("Up to {layout}", { layout: "7.1" }) }]),
      { label: tr("Speakers"), value: mpv.speakersNow() ? speakersText(mpv.speakersNow()) : "…", enabled: false, ref: "speakers" },
      choice(tr("Volume"), "defaultVolume", range(0, 100, 10, (n) => `${n}%`), { fmt: (n) => `${n}%` }),
      choice(tr("Audio Language"), "preferredAudioLang", SET_LANGS.map((x) => ({ v: x, l: tr(x) }))),
    ] },
    { label: tr("Subtitles"), submenu: [
      choice(tr("Subtitle Color"), "subColor", ["White", "Yellow", "Cyan", "Green", "Gray"].map((x) => ({ v: x, l: tr(x) }))),
      choice(tr("Subtitle Position"), "subPosition", [{ v: "Bottom", l: tr("Bottom") }, { v: "Raised", l: tr("Raised") }]),
      choice(tr("Subtitle Size"), "subSize", ["Small", "Normal", "Large", "Huge"].map((x) => ({ v: x, l: tr(x) }))),
      toggle(tr("Subtitle Background"), "subBackground"),
      toggle(tr("Subtitles Automatically"), "autoSubtitles"),
      choice(tr("Subtitle Language"), "preferredSubtitleLang", SET_LANGS.slice(1).map((x) => ({ v: x, l: tr(x) }))),
      toggle(tr("Prefer Subtitles Without SDH"), "preferNonSdh"),
    ] },
    { label: tr("Key Bindings"), click: () => openSettings("settings.html", { pane: "controls" }) },
    { label: tr("Advanced"), submenu: [
      choice(tr("What PlexDeck Shows"), "source", [{ v: "app", l: tr("Everything Plex has") }, { v: "server", l: tr("Just my server") }], { close: true }),
      toggle(tr("Game Controller"), "controller"),
      toggle(tr("Start Maximised"), "startMaximized"),
      toggle(tr("Minimise to the Tray"), "minimizeToTray"),
      {
        label: app.isPackaged ? tr("Start with Windows") : tr("Start with Windows (installed app only)"),
        type: "checkbox", enabled: app.isPackaged, checked: !!config.startWithWindows,
        click: (item) => setSetting("startWithWindows", item.checked),
      },
      {
        label: tr("Check for updates automatically"), type: "checkbox", checked: autoUpdateCheck(),
        click: (item) => { config = { ...config, updateCheck: item.checked }; writeJson(dataFile("config.json"), config); if (item.checked) checkForUpdates(false); },
      },
      { type: "separator" },
      { label: tr("Plex Web Settings"), click: () => openPlexSettings() },
    ] },
    { type: "separator" },
    { label: tr("All PlexDeck Settings"), ...shortcut("Ctrl+,"), click: () => openSettings() },
    { label: tr("About"), submenu: [
      { label: tr("Version"), value: app.getVersion(), enabled: false },
      { label: tr("Check for updates…"), click: () => checkForUpdates(true) },
      { label: tr("About PlexDeck"), click: showAbout },
    ] },
  ];
}

function menuTemplate() {
  return [
    {
      label: tr("App"),
      submenu: [
        // not signed in to Plex: sign in in your own browser (tv-main.js)
        ...(tv.signedOut() ? [{ label: tr("Sign in with your browser"), click: () => tv.browserSignIn() }, ...signInBrowserMenu(), { type: "separator" }] : []),
        { label: tr("Home"), ...shortcut("Alt+Home"), click: goHome },
        { label: tr("PlexDeck settings…"), ...shortcut("Ctrl+,"), click: openSettings },
        { label: tr("Plex settings…"), click: openPlexSettings },
        { label: tr("Audio & subtitle tool…"), click: () => openTrackTool() },
        { type: "separator" },
        { label: tr("Check for updates…"), click: () => checkForUpdates(true) },
        { label: tr("Reload"), ...shortcut("F5"), click: () => activeWc().reload() },
        { type: "separator" },
        { label: tr("Exit"), click: () => app.quit() },
      ],
    },
    {
      label: tr("Edit"),
      submenu: [
        { label: tr("Undo"), ...shortcut("Ctrl+Z"), click: () => wc().undo() },
        { label: tr("Redo"), ...shortcut("Ctrl+Y"), click: () => wc().redo() },
        { type: "separator" },
        { label: tr("Cut"), ...shortcut("Ctrl+X"), click: () => wc().cut() },
        { label: tr("Copy"), ...shortcut("Ctrl+C"), click: () => wc().copy() },
        { label: tr("Paste"), ...shortcut("Ctrl+V"), click: () => wc().paste() },
        { label: tr("Select all"), ...shortcut("Ctrl+A"), click: () => wc().selectAll() },
      ],
    },
    {
      label: tr("View"),
      submenu: [
        { label: tr("Bigger"), ...shortcut("Ctrl+="), click: () => zoom(1) },
        { label: tr("Smaller"), ...shortcut("Ctrl+-"), click: () => zoom(-1) },
        { label: tr("Normal size"), ...shortcut("Ctrl+0"), click: () => zoom(0) },
        { type: "separator" },
        {
          label: tr("Theme"), value: tr(theme().label),
          submenu: Object.entries(THEMES).map(([id, t]) => ({
            label: tr(t.label), type: "radio", checked: themeId() === id, close: true, click: () => setSetting("theme", id),
          })),
        },
        { type: "separator" },
        { label: tr("Full screen"), ...shortcut("F11"), click: toggleFullScreen },
      ],
    },
    {
      label: tr("Navigate"),
      submenu: [
        { label: tr("Back"), ...shortcut("Alt+Left"), click: () => navigate(-1) },
        { label: tr("Forward"), ...shortcut("Alt+Right"), click: () => navigate(1) },
        { label: tr("Home"), ...shortcut("Alt+Home"), click: goHome },
      ],
    },
    { label: tr("Settings"), submenu: settingsMenu() },
    {
      label: tr("Help"),
      submenu: [
        { label: tr("Plex support"), click: () => openExternal("https://support.plex.tv/") },
        { label: tr("Open this page in your browser"), click: () => openExternal(wc().getURL()) },
        { type: "separator" },
        { label: tr("Report a problem…"), click: () => openExternal(`${REPO_URL}/issues/new/choose`) },
        { label: tr("PlexDeck on GitHub"), click: () => openExternal(REPO_URL) },
        { label: tr("Check for updates…"), click: () => checkForUpdates(true) },
        { type: "separator" },
        { label: tr("Developer tools"), ...shortcut("Ctrl+Shift+I"), click: toggleDevTools },
        { type: "separator" },
        { label: tr("About PlexDeck"), click: showAbout },
      ],
    },
  ];
}

// Only grant the browser permissions Plex actually needs.
function hardenSession() {
  const allowed = new Set(["fullscreen", "clipboard-sanitized-write", "clipboard-read", "notifications", "media"]);
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => callback(allowed.has(permission)));
}

// ---- messages from pages ---------------------------------------------------
// Local pages (title bar, settings) get the desktop bridge; Plex pages only get
// their prefs, back/forward and controller key presses.
const fromLocalPage = (e) => { try { return e.senderFrame.url.startsWith("file:"); } catch { return false; } };
const fromPlexPage = (e) => { try { return isPlexUrl(e.senderFrame.url); } catch { return false; } };

ipcMain.handle("titlebar:get-title", (e) => (fromLocalPage(e) ? win.getTitle() : ""));
// A title-bar menu: PlexDeck's own (appmenu.js), its left edge under the button. Ends when it closes.
ipcMain.handle("titlebar:menu", (e, { index, x } = {}) => {
  if (!fromLocalPage(e) || !win) return null;
  const item = menuTemplate()[index];
  if (!item || !item.submenu) return null;
  return appMenu.open(item.submenu, Number(x) || 0);
});
ipcMain.on("titlebar:menu-close", (e) => { if (fromLocalPage(e)) appMenu.close(); });
ipcMain.on("titlebar:settings", (e) => { if (fromLocalPage(e)) (settingsView ? closeSettings() : openSettings()); });
ipcMain.on("titlebar:nav", (e, dir) => { if (fromLocalPage(e)) navigate(dir === -1 ? -1 : 1); });

ipcMain.handle("settings:get", (e) => (fromLocalPage(e) ? publicSettings() : null));
ipcMain.on("settings:set", (e, { key, value } = {}) => {
  if (!fromLocalPage(e) || !(key in DEFAULTS)) return;
  if (typeof value !== typeof DEFAULTS[key]) return;
  setSetting(key, value);
});
ipcMain.on("settings:close", (e) => { if (fromLocalPage(e)) closeSettings(); });
ipcMain.on("settings:plex", (e) => { if (fromLocalPage(e)) openPlexSettings(); });

ipcMain.handle("plex:prefs", (e) => (fromPlexPage(e) ? prefsForPage() : null));
ipcMain.on("plex:nav", (e, dir) => { if (fromPlexPage(e)) navigate(dir === -1 ? -1 : 1, e.sender); });
ipcMain.on("plex:open-settings", (e) => { if (fromPlexPage(e)) openSettings(); });
// The paintbrush panel in Plex's top bar: themes (with small previews) and text size.
const LOOK_SIZES = [0.9, 1, 1.15, 1.3, 1.5];
function looksState() {
  return {
    theme: themeId(), textSize: Number(config.textSize) || 1,
    themes: Object.entries(THEMES).map(([id, t]) => ({ id, label: tr(t.label), title: t.title, accent: t.accent, page: t.solid || t.modal || PLEX_BG })),
    sizes: LOOK_SIZES.map((f) => ({ f, percent: Math.round(f * 100) })),
  };
}
ipcMain.handle("plex:looks", (e) => (fromPlexPage(e) ? looksState() : null));
ipcMain.handle("plex:set-look", (e, { kind, id } = {}) => {
  if (!fromPlexPage(e)) return null;
  if (kind === "theme" && THEMES[id]) setSetting("theme", id);
  if (kind === "text" && LOOK_SIZES.includes(Number(id))) setSetting("textSize", Number(id));
  return looksState();
});
ipcMain.on("plex:ready", (e) => { if (fromPlexPage(e) && view && e.sender === wc()) { hideSplash(); plexReadyResolve(); } });
// A real mouse click for the controller (Plex's player ignores clicks made by a script).
// The page gives CSS pixels; input events want them scaled by the page zoom.
ipcMain.on("plex:click", (e, { x, y } = {}) => {
  if (!fromPlexPage(e) || !Number.isFinite(x) || !Number.isFinite(y)) return;
  const z = e.sender.getZoomFactor();
  const X = Math.round(x * z), Y = Math.round(y * z);
  for (const type of ["mouseMove", "mouseDown", "mouseUp"]) e.sender.sendInputEvent({ type, x: X, y: Y, button: "left", clickCount: 1 });
});
// Controller buttons become real key presses, so Plex's own shortcuts react
// (Space = play/pause, arrows = seek / volume, Esc = close the player).
const KEYS = new Set(["Up", "Down", "Left", "Right", "Enter", "Escape", "Space"]);
ipcMain.on("plex:key", (e, key) => {
  if (!fromPlexPage(e) || !KEYS.has(key)) return;
  for (const type of ["keyDown", "keyUp"]) e.sender.sendInputEvent({ type, keyCode: key });
});

// ---- app lifecycle ---------------------------------------------------------
app.on("web-contents-created", (_e, contents) => {
  contents.on("dom-ready", () => { applyPageCss(contents); applyZoom(contents); });
  contents.on("zoom-changed", (_ev, dir) => { if (isPlexUrl(contents.getURL())) zoom(dir === "in" ? 1 : -1); });
  // Pop-ups (sign-in) follow the same link rules.
  if (contents.getType() === "window") contents.once("did-start-navigation", () => {
    if (win && contents !== win.webContents) guardLinks(contents);
  });
});

app.on("second-instance", (_ev, argv) => {
  if ((argv || []).includes("--quit")) { app.quit(); return; }   // see quitOnly
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  applyStartFlags(argv || []);
});

// PlexDeck in front = one of its windows has the focus (the main window, or the player's controls).
// The controller only counts then: pages ask once and hear each change — else TV mode and the
// player reacted to the pad while you used another app (MediaDeck, a game).
function updateAppFocus() {
  setImmediate(() => {   // blur of one of our windows, focus of the next: only the end result
    const f = !!BrowserWindow.getFocusedWindow();
    // told every time (not only on a change): a page that opened meanwhile (the player) hears it too
    for (const wc of webContents.getAllWebContents()) if (!wc.isDestroyed()) wc.send("app:focus", f);
  });
}
app.on("browser-window-focus", updateAppFocus);
app.on("browser-window-blur", updateAppFocus);
ipcMain.handle("app:focused", () => !!BrowserWindow.getFocusedWindow());

app.whenReady().then(() => {
  if (!gotLock || quitOnly) return;
  config = loadConfig();
  useLanguage();
  hardenSession();
  Menu.setApplicationMenu(null);   // no Windows menu bar — the menus live in our title bar
  refreshStartWithWindows();
  createWindow();
  createTray();
  startUpdateChecks();
  tv.init({
    log: (msg) => mpv.log(msg),   // (the player log, player-log.txt in the settings folder)
    box: (o) => appDialog.box(o),   // (a message in PlexDeck's own look)
    playNative: (item) => mpv.playFromApp(item),   // (PC mode's own pages: straight into the built-in player)
    toggleFullScreen,
    win: () => win,
    plexContents: () => wc(),
    titlebar: () => win.webContents,
    preload: PRELOAD,
    layout, raiseOverlays, onShortcut, openSettings,
    config: () => config,
    setConfig: (patch) => { config = { ...config, ...patch }; writeJson(dataFile("config.json"), config); },
    plexReady: () => plexReady,
    plexUrl: () => plexUrl(),
  });
  win.webContents.once("did-finish-load", () => {
    tv.startMode();
    if (!startHidden && process.argv.includes("--tv")) tv.setMode("tv", { remember: false });
    sendUpdateToTitleBar();
    tv.checkSignedIn();
  });
  appDialog.init({
    win: () => win,
    preload: PRELOAD,
    theme: () => ({ accent: theme().accent, panel: theme().menu || "#111213" }),
    // over all of PlexDeck's window, the title bar too
    bounds: () => win.getContentBounds(),
  });
  appMenu.init({
    win: () => win,
    preload: PRELOAD,
    titleHeight: () => TITLE_H,
    theme: () => ({ fg: theme().fg, accent: theme().accent, panel: theme().menu || "#0b0b0b" }),
    // under the title bar, over everything else of ours
    bounds: () => {
      const b = win.getContentBounds();
      const top = win.isFullScreen() ? 0 : TITLE_H;
      return { x: b.x, y: b.y + top, width: b.width, height: Math.max(0, b.height - top) };
    },
    closed: () => { if (win && !win.isDestroyed()) win.webContents.send("titlebar:focus", win.isFocused()); },
  });
  mpv.init({
    config: () => config,
    saveConfig: (patch) => { config = { ...config, ...patch }; writeJson(dataFile("config.json"), config); },
    plexContents: () => wc(),
    win: () => win,
    preload: PRELOAD,
    tvView: () => tv.view(),
    appContents: () => (tv.pcShown() ? tv.pcView().webContents : null),
    appClosed: (changed) => tv.pcClosed(changed),
    appFailed: (item) => tv.pcFailed(item),
    onShortcut,
    toggleFullScreen,
    // Where the video goes: everything under our title bar (all of it in full screen).
    contentBounds: () => {
      const b = win.getContentBounds();
      const top = win.isFullScreen() ? 0 : TITLE_H;
      return { x: b.x, y: b.y + top, width: b.width, height: Math.max(0, b.height - top) };
    },
    onClosed: () => {
      const v = tv.view();
      if (v) { v.webContents.send("tv:refresh"); v.webContents.focus(); }
    },
  });
});

// Quitting (✕, App → Exit, tray → Quit, Windows shutting down)
app.on("before-quit", () => { isQuitting = true; });
app.on("window-all-closed", () => app.quit());
