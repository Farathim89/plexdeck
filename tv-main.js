// SPDX-License-Identifier: GPL-3.0-or-later
// ===========================================================================
// TV mode — the app side.
//
// PlexDeck has two modes:
//   PC — the official Plex web app (mouse & keyboard), with our extras.
//   TV — our own controller-first interface (tv.html), built like Plex's TV
//        apps. It talks to your Plex server through Plex's API, using the
//        sign-in Plex Web already has. To play something it hands over to
//        Plex Web's player (with the controller layer) and comes back after.
//
// This file: switching modes, finding your server, API calls for tv.html,
// and the playback hand-over.
// ===========================================================================

const { WebContentsView, ipcMain, net, safeStorage, app, shell, dialog, session: electronSession } = require("electron");
const fs = require("fs");
const http = require("http");
const childProcess = require("child_process");
const i18n = require("./i18n");
const tr = i18n.t;
const path = require("path");
const crypto = require("crypto");

let d = null;              // what main.js gives us (see init)
let tvView = null;         // tv.html
let mode = "pc";
let playingFromTv = false; // Plex Web's player was started from TV mode
let session = null;        // { uri, token, machineId, serverName, accountToken, user }
let profileToken = null;
let linkToken = null;      // signed in with a code (plex.tv/link) in TV mode, this run
// Sign in with your browser (see init): is Plex Web signed out, and is a sign-in under way
let signedOut = false, webWaiting = false, signCheck = null;
// PC mode's own interface (pc.html, Settings → Experience → PC mode shows): PlexDeck's pages in
// Plex Web's look instead of the Plex Web page, so a video starts in the built-in player at once.
let pcView = null;
let pcOnScreen = false;
let peek = false;            // the Plex Web page shows for something our pages don't have yet
let browserSignIn = async () => false;
const signInPill = () => (!signedOut ? null : {
  label: webWaiting ? tr("Waiting for your browser…") : tr("Sign in with your browser"),
  tip: tr("Opens Plex's sign-in page in your own browser. PlexDeck signs in by itself once you've signed in there."),
});
const sendSignIn = () => { try { d.titlebar().send("titlebar:signin", signInPill()); } catch {} };
// The browsers on this PC, to pick the one the sign-in opens in (else Windows' default): the list
// Windows itself offers as "default browser" (the registry's Clients\StartMenuInternet).
let browserScan = null, browsersNow = { list: [], def: null };
const regQuery = (args) => new Promise((resolve) => {
  if (process.platform !== "win32") return resolve("");
  try {
    childProcess.execFile("reg", ["query", ...args], { windowsHide: true, timeout: 8000, maxBuffer: 8 << 20 }, (err, out) => resolve(err ? "" : String(out)));
  } catch { resolve(""); }
});
function findBrowsers() {
  if (browserScan) return browserScan;
  browserScan = (async () => {
    const byExe = new Map();   // one entry a program, whichever key lists it
    for (const root of ["HKCU\\SOFTWARE\\Clients\\StartMenuInternet", "HKLM\\SOFTWARE\\Clients\\StartMenuInternet", "HKLM\\SOFTWARE\\WOW6432Node\\Clients\\StartMenuInternet"]) {
      const apps = new Map();
      let key = "";
      for (const line of (await regQuery([root, "/s"])).split(/\r?\n/)) {
        if (/^HKEY_/.test(line)) { key = line.trim(); continue; }
        const m = /^\s{4}(.+?)\s{4}REG_(?:EXPAND_)?SZ(?:\s{4}(.*))?$/.exec(line);
        const at = key.toLowerCase().indexOf("\\startmenuinternet\\");
        if (!m || at < 0) continue;
        const parts = key.slice(at + 19).split("\\"), sub = parts.slice(1).join("\\").toLowerCase(), value = (m[2] || "").trim();
        if (!apps.has(parts[0])) apps.set(parts[0], { id: parts[0] });
        const a = apps.get(parts[0]);
        // (a key's own value is named "(Default)" in Windows' language: the first one it is)
        if (sub === "" && !a.title) a.title = value;
        else if (sub === "capabilities" && m[1] === "ApplicationName") a.appName = value;
        else if (sub === "capabilities\\urlassociations" && m[1].toLowerCase() === "https") a.prog = value;
        else if (sub === "shell\\open\\command" && !a.exe) a.exe = value.replace(/^"([^"]+)".*$/, "$1").trim();
      }
      for (const a of apps.values()) {
        const name = [a.appName, a.title, a.id].find((n) => n && !n.startsWith("@"));
        if (!name || !a.exe || /iexplore\.exe$/i.test(a.exe) || byExe.has(a.exe.toLowerCase())) continue;
        try { if (!fs.statSync(a.exe).isFile()) continue; } catch { continue; }
        byExe.set(a.exe.toLowerCase(), { name, exe: a.exe, prog: a.prog || "" });
      }
    }
    const list = [...byExe.values()].filter((b, i, all) => all.findIndex((x) => x.name === b.name) === i).sort((a, b) => a.name.localeCompare(b.name));
    // Windows' default one, by name ("Default (Google Chrome)")
    const choice = /^\s{4}ProgId\s{4}REG_SZ\s{4}(.+)$/mi.exec(await regQuery(["HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice", "/v", "ProgId"]));
    const def = choice ? list.find((b) => b.prog && b.prog.toLowerCase() === choice[1].trim().toLowerCase()) : null;
    browsersNow = { list, def: def ? def.name : null };
    return browsersNow;
  })().catch(() => browsersNow);
  return browserScan;
}
// The one picked for signing in ("" = Windows' default), if it's still there
const pickedBrowser = () => { const n = String((d && d.config().signInBrowser) || ""); return browsersNow.list.some((b) => b.name === n) ? n : ""; };
const signInBrowsers = () => ({ list: browsersNow.list.map((b) => b.name), def: browsersNow.def, chosen: pickedBrowser() });
function setSignInBrowser(name) {
  name = String(name || "");
  if (name && !browsersNow.list.some((b) => b.name === name)) return false;
  d.setConfig({ signInBrowser: name });
  return true;
}
async function openInBrowser(url) {
  await findBrowsers();
  const b = browsersNow.list.find((x) => x.name === pickedBrowser());
  if (b) {
    const ok = await new Promise((resolve) => {
      try {
        const p = childProcess.spawn(b.exe, [url], { detached: true, stdio: "ignore" });
        p.once("error", () => resolve(false));
        p.once("spawn", () => { p.unref(); resolve(true); });
      } catch { resolve(false); }
    });
    if (ok) return;
  }
  shell.openExternal(url);
}
// Plex Web loaded or moved on: is it signed in? (the title bar offers the browser sign-in when not)
function checkSignedIn() {
  if (!d) return;
  clearTimeout(signCheck);
  signCheck = setTimeout(async () => {
    const out = !(await readAccountToken().catch(() => null));
    if (out !== signedOut) {
      signedOut = out; if (!out) webWaiting = false;
      syncPc();   // (signed out: Plex's sign-in page; signed in again: our pages, from the start)
      if (!out && pcView) pcView.webContents.send("pc:refresh");
    }
    sendSignIn();
  }, 1200);
}
let watchlistCache = null; // { at, data }
const profileFile = () => path.join(app.getPath("userData"), "tv-profile.json");
function saveProfile(token, user) {
  try {
    if (!token) { fs.rmSync(profileFile(), { force: true }); return; }
    if (!safeStorage.isEncryptionAvailable()) return;   // never store it in plain text
    const data = safeStorage.encryptString(token).toString("base64");
    fs.writeFileSync(profileFile(), JSON.stringify({ user, data }));
  } catch {}
}
function loadProfile() {
  try {
    const d = JSON.parse(fs.readFileSync(profileFile(), "utf8"));
    return safeStorage.decryptString(Buffer.from(d.data, "base64"));
  } catch { return null; }
}   // a Plex Home user picked in TV mode (Plex Web keeps its own)
let sessionPromise = null;

const PRODUCT = "PlexDeck";

function clientId() {
  if (!d.config().clientId) d.setConfig({ clientId: crypto.randomUUID() });
  return d.config().clientId;
}
function plexHeaders(token) {
  return {
    Accept: "application/json",
    "X-Plex-Token": token,
    "X-Plex-Client-Identifier": clientId(),
    "X-Plex-Product": PRODUCT,
    "X-Plex-Device-Name": "PlexDeck TV",
    "X-Plex-Platform": "Windows",
    "X-Plex-Language": i18n.current().lang,   // the server's own row titles ("Continue Watching") in that language
  };
}
async function fetchJson(url, token, timeoutMs = 8000, method = "GET") {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await net.fetch(url, { method, headers: plexHeaders(token), signal: ctl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    return text ? JSON.parse(text) : {};
  } finally {
    clearTimeout(timer);
  }
}

// ---- finding your server -----------------------------------------------------
// The account token comes from Plex Web (it's already signed in there). Then
// plex.tv lists your servers; we pick yours and the fastest address that answers.
let knownToken = null;   // the sign-in Plex Web had last time we looked
async function readAccountToken() {
  await d.plexReady();
  const wc = d.plexContents();
  if (!wc || wc.isDestroyed()) return null;
  // Not signed in, Plex Web still keeps a guest token (an anonymous account, for its free films and TV):
  // that's no account of yours - it has no servers - so it counts as not signed in.
  // (A new PlexDeck: Plex Web saves that guest token a moment before it notes whose it is. A token
  // it hasn't noted yet gets a few seconds for that, once - else a first start would say "No Plex
  // server found on your account" where it should ask you to sign in.)
  try {
    const got = await wc.executeJavaScript(`(async () => {
      const seen = ${JSON.stringify(knownToken)};
      const read = () => {
        const token = localStorage.getItem('myPlexAccessToken');
        let me = null;
        try { me = (JSON.parse(localStorage.getItem('users') || '{}').users || []).find((u) => u.authToken === token) || null; } catch {}
        return { token, noted: !!me, anonymous: !!(me && me.anonymous) };
      };
      let r = read();
      for (let i = 0; i < 16 && r.token && !r.noted && r.token !== seen; i++) { await new Promise((res) => setTimeout(res, 250)); r = read(); }
      return r;
    })()`);
    const token = got && got.token && !got.anonymous ? got.token : null;
    if (token) knownToken = token;
    return token;
  } catch { return null; }
}
// Plex Web's sign-in, or the one TV mode just got with a code (this run only: Plex Web keeps it from then on)
async function signedInToken() { return (await readAccountToken()) || linkToken; }
// Plex Web signs in the same way itself: the token in its storage, then a reload.
async function signInPlexWeb(token) {
  const wc = d.plexContents();
  if (!wc || wc.isDestroyed()) return;
  const loaded = () => new Promise((res) => { wc.once("did-finish-load", res); setTimeout(res, 20000); });
  try {
    const home = d.plexUrl();
    if (new URL(wc.getURL()).origin !== new URL(home).origin) { const l = loaded(); wc.loadURL(home); await l; }
    // (its guest user goes, like Plex Web's own reset before a sign-in)
    await wc.executeJavaScript(`(() => {
      try { const u = JSON.parse(localStorage.getItem('users') || '{}').users || []; if (u.every((x) => x.anonymous)) localStorage.removeItem('users'); } catch {}
      localStorage.setItem('myPlexAccessToken', ${JSON.stringify(token)});
      return true;
    })()`);
    const l = loaded(); wc.reload(); await l;
  } catch {}
}
async function connectSession() {
  const accountToken = profileToken || await signedInToken();
  if (!accountToken) throw new Error("signin");
  const resources = await fetchJson("https://clients.plex.tv/api/v2/resources?includeHttps=1&includeRelay=1", accountToken);
  const servers = (Array.isArray(resources) ? resources : []).filter((r) => String(r.provides || "").includes("server"));
  if (!servers.length) throw new Error("noserver");
  // Prefer the server PlexDeck was set up with, then one you own.
  const wanted = (() => { try { return new URL(d.config().serverUrl).hostname; } catch { return ""; } })();
  servers.sort((a, b) => {
    const aw = a.connections.some((c) => c.uri.includes(wanted)) ? 0 : 1;
    const bw = b.connections.some((c) => c.uri.includes(wanted)) ? 0 : 1;
    return (aw - bw) || ((b.owned ? 1 : 0) - (a.owned ? 1 : 0));
  });
  for (const server of servers) {
    const token = server.accessToken || accountToken;
    // Home network first, then remote, the Plex relay last.
    const conns = [...server.connections].sort((a, b) =>
      ((a.relay ? 2 : 0) + (a.local ? 0 : 1)) - ((b.relay ? 2 : 0) + (b.local ? 0 : 1)));
    for (const c of conns) {
      try {
        await fetchJson(`${c.uri}/identity`, token, 3500);
        let user = null;
        try { user = await fetchJson("https://plex.tv/api/v2/user", accountToken); } catch {}
        return {
          uri: c.uri, token, machineId: server.clientIdentifier, serverName: server.name, accountToken, owned: !!server.owned,
          user: user ? { name: user.title || user.username || "", thumb: user.thumb || "" } : null,
        };
      } catch {}
    }
  }
  throw new Error("unreachable");
}
function getSession(force = false) {
  if (force) { session = null; sessionPromise = null; }
  if (session) return Promise.resolve(session);
  if (!sessionPromise) {
    sessionPromise = connectSession()
      .catch(async (err) => {
        if (!profileToken) throw err;
        profileToken = null; saveProfile(null);
        return connectSession();
      })
      .then((s) => { session = s; return s; })
      .finally(() => { sessionPromise = null; });
  }
  return sessionPromise;
}

// ---- modes -------------------------------------------------------------------
function createTvView() {
  tvView = new WebContentsView({
    webPreferences: { preload: d.preload, contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  tvView.setBackgroundColor("#101010");
  d.win().contentView.addChildView(tvView);
  tvView.webContents.on("before-input-event", d.onShortcut);
  tvView.webContents.on("will-navigate", (e) => e.preventDefault());
  tvView.webContents.loadFile(path.join(__dirname, "tv.html"));
  d.layout();
}
const ownPc = () => !!d && d.config().pcInterface === "own";
const pcWanted = () => mode === "pc" && ownPc() && !peek && !signedOut;
const pcShown = () => !!pcView && pcWanted();
function createPcView() {
  pcView = new WebContentsView({
    webPreferences: { preload: d.preload, contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  pcView.setBackgroundColor("#1b1d20");
  d.win().contentView.addChildView(pcView);
  pcView.webContents.on("before-input-event", d.onShortcut);
  pcView.webContents.on("will-navigate", (e) => e.preventDefault());
  pcView.webContents.loadFile(path.join(__dirname, "pc.html"));
  d.layout();
  d.raiseOverlays();
}
// Shows our PC pages or Plex Web's, as the setting, the mode and the sign-in say.
function syncPc({ focus = false } = {}) {
  if (!d || !d.win() || d.win().isDestroyed()) return;
  const want = pcWanted();
  const fresh = !pcView;
  if (want && !pcView) createPcView();
  if (!pcView) return;
  pcView.setVisible(want);
  // TV mode has its own music: ours stops when you go there
  if (!want && pcOnScreen && mode === "tv") pcView.webContents.send("pc:hidden");
  // Back in front (from TV mode, from the Plex Web page): what's watched, who's signed in
  if (want && !pcOnScreen && !fresh) pcView.webContents.send("pc:shown");
  pcOnScreen = want;
  try { d.plexContents().send("plex:peek", peek && ownPc() && mode === "pc"); } catch {}
  if (focus && mode === "pc") (want ? pcView.webContents : d.plexContents()).focus();
}
const plexHash = (hash) => d.plexContents().executeJavaScript(`location.hash = ${JSON.stringify(hash)}`).catch(() => {});
// Something our pages don't have yet (music, photos, Plex's settings): the Plex Web page, with a
// "Back to PlexDeck" button on it.
function openWeb(what = {}) {
  const id = session && session.machineId;
  let hash = "";
  if (what.kind === "library" && id && /^\d+$/.test(String(what.key))) hash = `#!/media/${id}/com.plexapp.plugins.library?source=${what.key}`;
  else if (what.kind === "item" && id && /^\d+$/.test(String(what.key))) hash = `#!/server/${id}/details?key=${encodeURIComponent(`/library/metadata/${what.key}`)}`;
  else if (what.kind === "collection" && id && /^\d+$/.test(String(what.key))) hash = `#!/server/${id}/details?key=${encodeURIComponent(`/library/collections/${what.key}`)}`;
  else if (what.kind === "hash" && /^#!\//.test(String(what.hash))) hash = String(what.hash);
  else hash = "#!/";
  peek = true;
  plexHash(hash);
  syncPc({ focus: true });
  // What is Plex's own to do (its friends and rooms, its dialogs to edit, match, optimize, share
  // a library…): its page opens with that dialog up.
  const ACTIONS = { item: ["together", "share", "edit", "fixmatch", "optimize", "grant", "report"], library: ["grant", "edit", "delete"], collection: ["edit"] };
  if (hash !== "#!/" && ACTIONS[what.kind] && ACTIONS[what.kind].includes(what.action)) {
    d.plexContents().send("plex:page-action", { kind: what.kind, action: what.action, key: String(what.key) });
  }
}
function closeWeb({ home = false } = {}) {
  if (!peek && !home) return false;
  peek = false;
  syncPc({ focus: true });
  if (pcView && home) pcView.webContents.send("pc:go", "#/home");
  return pcShown();
}
function setMode(next, { remember = true } = {}) {
  if (next !== "pc" && next !== "tv") return;
  mode = next;
  if (next === "tv") {
    if (!tvView) createTvView();
    tvView.setVisible(true);
    // Keep the settings / loading screens above it.
    d.raiseOverlays();
    tvView.webContents.focus();
    tvView.webContents.send("tv:shown");
  } else if (tvView) {
    tvView.setVisible(false);
    d.plexContents().focus();
  }
  syncPc({ focus: next === "pc" });
  if (remember) d.setConfig({ lastMode: next });
  d.titlebar().send("titlebar:mode", next);
  try { d.plexContents().send("plex:app-mode", next); } catch {}   // Plex leaves the controller alone in TV mode
}
function startMode() {
  const c = d.config();
  const pick = c.startMode === "tv" || c.startMode === "pc" ? c.startMode : (c.lastMode || "pc");
  if (pick === "tv") setMode("tv", { remember: false });
  else { d.titlebar().send("titlebar:mode", "pc"); syncPc({ focus: true }); }
}

// ---- playing: hand over to Plex Web's player, come back after ----------------
function play({ ratingKey, resume }) {
  if (!session || !ratingKey) return;
  playingFromTv = true;
  const key = encodeURIComponent(`/library/metadata/${ratingKey}`);
  const wc = d.plexContents();
  const hash = `#!/server/${session.machineId}/details?key=${key}`;
  wc.executeJavaScript(`location.hash = ${JSON.stringify(hash)}`).catch(() => {});
  wc.send("plex:autoplay", { resume: !!resume });
  if (tvView) tvView.setVisible(false);
  wc.focus();
  d.titlebar().send("titlebar:mode", "tv");
}
// Open something in PC mode (Search, Watchlist… until TV mode has them).
function openInPc(hash) {
  setMode("pc");
  if (!hash) return;
  if (ownPc()) openWeb({ kind: "hash", hash });   // (Plex's settings pages: the Plex Web page)
  else plexHash(hash);
}

function init(deps) {
  d = deps;
  profileToken = loadProfile();
  const fromTv = (e) => tvView && e.sender === tvView.webContents;
  const fromPc = (e) => pcView && e.sender === pcView.webContents;
  // A code was approved (plex.tv/link, or in your browser): TV mode and PC mode are signed in
  const linked = async (token) => {
    linkToken = token;
    session = null; sessionPromise = null;
    await signInPlexWeb(token);
  };
  // TV mode and our own tool pages (audio & subtitle tool) may use the server API.
  const fromApiPage = (e) => {
    if (fromTv(e) || fromPc(e)) return true;
    try { return /\/(tracks\.html(\?|$)|tv\.html\?osd=1)/.test(e.senderFrame.url) && e.senderFrame.url.startsWith("file:"); } catch { return false; }
  };

  // A song's lyrics (an .lrc / .txt file or Plex's lyrics, as plain text).
  ipcMain.handle("tv:lyrics", async (e, streamId) => {
    if (!fromTv(e) || !/^\d+$/.test(String(streamId))) return null;
    const s = await getSession();
    const res = await net.fetch(`${s.uri}/library/streams/${streamId}`, { headers: plexHeaders(s.token) }).catch(() => null);
    if (!res || !res.ok) return null;
    return (await res.text()).slice(0, 200000);
  });
  // The music visualiser reads the sound of the song TV mode plays. A page may only do that
  // when the server allows it (CORS), and Plex only allows app.plex.tv, so for TV mode's own
  // music requests to your server the app adds that permission itself.
  electronSession.defaultSession.webRequest.onHeadersReceived(
    { urls: ["*://*/library/parts/*", "*://*/music/:/transcode/*"] },
    (details, callback) => {
      const ours = tvView && details.webContentsId === tvView.webContents.id && session && details.url.startsWith(session.uri);
      if (!ours) return callback({});
      const headers = Object.fromEntries(Object.entries(details.responseHeaders || {}).filter(([k]) => k.toLowerCase() !== "access-control-allow-origin"));
      headers["Access-Control-Allow-Origin"] = ["*"];
      callback({ responseHeaders: headers });
    });

  ipcMain.handle("tv:session", async (e, { force } = {}) => {
    if (!fromApiPage(e)) return null;
    try {
      const s = await getSession(!!force);
      return { ok: true, uri: s.uri, token: s.token, machineId: s.machineId, serverName: s.serverName, user: s.user, clientId: clientId(), owned: !!s.owned };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });
  // GET a Plex API path (e.g. "/hubs") on your server, as JSON.
  ipcMain.handle("tv:api", async (e, { path: p, params, method } = {}) => {
    if (!fromApiPage(e) || typeof p !== "string" || !p.startsWith("/")) return null;
    // Only reading, plus the one change the audio & subtitle tool makes (track choice per file).
    // Allowed changes: the track choice per file, and adding to / creating / editing playlists.
    // …and Remove from Continue Watching (the server's own action, see tv.js removeFromContinue).
    const ALLOW = [["PUT", /^\/library\/parts\/\d+$/], ["PUT", /^\/playlists\/\d+\/items$/], ["POST", /^\/playlists$/], ["DELETE", /^\/playlists\/\d+\/items\/\d+$/],
      ["PUT", /^\/actions\/removeFromContinueWatching$/],
      // …and downloading subtitles the server found (the player's Search for subtitles)
      ["PUT", /^\/library\/metadata\/\d+\/subtitles$/],
      // …and what PC mode's menus offer the server's owner, like Plex's: Refresh Metadata and
      // Analyze of one title; Analyze and Empty Trash of a library. (Scan Library Files and
      // Refresh All Metadata are plain requests: /library/sections/<n>/refresh.)
      ["PUT", /^\/library\/metadata\/\d+\/(refresh|analyze)$/], ["PUT", /^\/library\/sections\/\d+\/(analyze|emptyTrash)$/],
      // …your own star rating of a title; and collections and playlists as Plex's pages change
      // them: add to one, make one (also "smart", from a filtered list), delete one (asked first)
      ["PUT", /^\/:\/rate$/], ["PUT", /^\/library\/collections\/\d+\/items$/], ["POST", /^\/library\/collections$/],
      ["DELETE", /^\/library\/collections\/\d+$/], ["DELETE", /^\/playlists\/\d+$/],
      // …and where a collection also shows as a row (Visible on: Library, Home, Friends' Home)
      ["POST", /^\/hubs\/sections\/\d+\/manage$/]];
    const m = ALLOW.some(([mm, re]) => mm === method && re.test(p)) ? method : "GET";
    const build = (s) => {
      const url = new URL(s.uri + p);
      for (const [k, v] of Object.entries(params || {})) url.searchParams.set(k, String(v));
      return url.toString();
    };
    const s = await getSession();
    try {
      return await fetchJson(build(s), s.token, 15000, m);
    } catch (err) {
      if (m !== "GET") throw err;
      // Address stopped working (e.g. left the home network): find it again once.
      session = null;
      const s2 = await getSession();
      return fetchJson(build(s2), s2.token, 15000);
    }
  });
  // Your Plex Watchlist (it lives on your Plex account, not your server).
  ipcMain.handle("tv:watchlist", async (e) => {
    if (!fromTv(e)) return null;
    // Plex rate-limits this service hard: reuse the answer for a minute.
    if (watchlistCache && Date.now() - watchlistCache.at < 60000) return watchlistCache.data;
    const s = await getSession();
    const data = await fetchJson("https://discover.provider.plex.tv/library/sections/watchlist/all?X-Plex-Container-Start=0&X-Plex-Container-Size=50", s.accountToken, 15000);
    watchlistCache = { at: Date.now(), data };
    return data;
  });
  // Add / remove something on your Watchlist (the details page's bookmark button). id = the
  // item's Plex id (the last part of its plex:// guid).
  ipcMain.handle("tv:watchlist-set", async (e, { id, on } = {}) => {
    if (!fromTv(e) || !/^[0-9a-f]{12,40}$/i.test(String(id || ""))) return false;
    const s = await getSession();
    await fetchJson(`https://discover.provider.plex.tv/actions/${on ? "addToWatchlist" : "removeFromWatchlist"}?ratingKey=${id}`, s.accountToken, 15000, "PUT");
    watchlistCache = null;
    return true;
  });
  // Plex's online services for TV mode (read only): Live TV channels and Discover.
  const PROVIDERS = /^https:\/\/(epg|discover|metadata)\.provider\.plex\.tv\//;
  ipcMain.handle("tv:provider", async (e, url) => {
    if (!(fromTv(e) || fromPc(e)) || typeof url !== "string" || !PROVIDERS.test(url)) return null;   // (PC mode: a person's biography)
    const s = await getSession();
    return fetchJson(url, s.accountToken, 15000);
  });
  // Play something from Plex's online services: Plex's own player handles it, then back to TV mode.
  ipcMain.on("tv:play-provider", (e, hash, opts) => {
    if (!fromTv(e) || typeof hash !== "string" || !/^#!\/provider\/tv\.plex\.provider\.(epg|discover|vod)\//.test(hash)) return;
    playingFromTv = true;
    const wc = d.plexContents();
    wc.executeJavaScript(`location.hash = ${JSON.stringify(hash)}`).catch(() => {});
    wc.send("plex:autoplay", { resume: false, trailer: !!(opts && opts.trailer) });
    if (tvView) tvView.setVisible(false);
    wc.focus();
  });
  // Sign in with a code, like Plex's TV apps: plex.tv gives a 4-letter code, you enter it at
  // plex.tv/link on your phone, and the code then carries your sign-in. No mouse or keyboard needed.
  const linkFetch = async (url, method = "GET") => {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 10000);
    try {
      const res = await net.fetch(url, { method, signal: ctl.signal, headers: {
        Accept: "application/json", "X-Plex-Client-Identifier": clientId(), "X-Plex-Product": PRODUCT,
        "X-Plex-Device-Name": "PlexDeck TV", "X-Plex-Platform": "Windows", "X-Plex-Version": app.getVersion(),
      } });
      if (res.status === 404) return { gone: true };
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } finally { clearTimeout(timer); }
  };
  ipcMain.handle("tv:link-code", async (e) => {
    if (!fromTv(e)) return null;
    const r = await linkFetch("https://plex.tv/api/v2/pins?strong=false", "POST");
    return r && r.id && r.code ? { id: r.id, code: r.code, expiresIn: Number(r.expiresIn) || 900 } : null;
  });
  ipcMain.handle("tv:link-check", async (e, id) => {
    if (!fromTv(e) || !/^\d+$/.test(String(id || ""))) return { state: "expired" };
    let r;
    try { r = await linkFetch(`https://plex.tv/api/v2/pins/${id}`); } catch { return { state: "waiting" }; }   // offline a moment
    if (r.gone || (!r.authToken && Number(r.expiresIn) <= 0)) return { state: "expired" };
    if (!r.authToken) return { state: "waiting" };
    await linked(r.authToken);
    return { state: "linked" };
  });
  // Sign in with your browser, like Plex's desktop apps: plex.tv gives a long code, your own browser
  // opens Plex's sign-in page with it (you may be signed in there already: saved passwords, Google…),
  // and once you've signed in there the code carries the sign-in. No password passes through PlexDeck.
  let webTry = 0, webServer = null;
  const endServer = (srv) => { if (!srv) return; try { srv.close(); srv.closeAllConnections(); } catch {} if (webServer === srv) webServer = null; };
  const setWaiting = (on) => { webWaiting = on; sendSignIn(); };
  // Where your browser lands afterwards: a page of our own (this PC only, while a sign-in is under way)
  const donePage = () => new Promise((resolve) => {
    const esc = (s) => String(s).replace(/[<>&]/g, (ch) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" })[ch]);
    const html = `<!doctype html><meta charset="utf-8"><title>PlexDeck</title>
      <body style="margin:0;height:100vh;display:grid;place-items:center;background:#141414;color:#ddd;font:17px Segoe UI,sans-serif;text-align:center">
      <div><h1 style="color:#e5a00d;font-size:34px">${esc(tr("You're signed in"))}</h1>
      <p>${esc(tr("You can close this tab and go back to PlexDeck."))}</p></div></body>`;
    const srv = http.createServer((req, res) => {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
      res.end(html);
    });
    srv.on("error", () => resolve(null));
    srv.listen(0, "127.0.0.1", () => resolve(srv));
  });
  browserSignIn = async () => {
    const my = ++webTry;
    endServer(webServer);
    let r = null;
    try { r = await linkFetch("https://plex.tv/api/v2/pins?strong=true", "POST"); } catch {}
    if (my !== webTry) return true;   // (asked again meanwhile)
    if (!r || !r.id || !r.code) { setWaiting(false); return false; }
    const srv = webServer = await donePage();
    const q = new URLSearchParams({ clientID: clientId(), code: String(r.code),
      "context[device][product]": PRODUCT, "context[device][platform]": "Windows", "context[device][device]": PRODUCT });
    if (srv) q.set("forwardUrl", `http://127.0.0.1:${srv.address().port}/`);
    await openInBrowser(`https://app.plex.tv/auth#?${q}`);
    setWaiting(true);
    const until = Date.now() + Math.min(Number(r.expiresIn) || 900, 900) * 1000;
    (async () => {
      while (my === webTry && Date.now() < until) {
        await new Promise((res) => setTimeout(res, 2000));
        if (my !== webTry) return;
        let p;
        try { p = await linkFetch(`https://plex.tv/api/v2/pins/${r.id}`); } catch { continue; }   // offline a moment
        if (my !== webTry) return;
        if (p.gone) break;
        if (p.authToken) {
          webTry++;
          setTimeout(() => endServer(srv), 120000);   // (your browser still has to land on its page)
          await linked(p.authToken);
          setWaiting(false);
          checkSignedIn();
          if (tvView) tvView.webContents.send("tv:signed-in");
          if (pcView) pcView.webContents.send("pc:refresh");
          const w = d.win();   // back to PlexDeck
          if (w && !w.isDestroyed()) { if (w.isMinimized()) w.restore(); w.show(); w.focus(); }
          return;
        }
      }
      if (my === webTry) { endServer(srv); setWaiting(false); }
    })();
    return true;
  };
  ipcMain.handle("tv:browser-signin", (e) => (fromTv(e) ? browserSignIn() : false));
  ipcMain.handle("tv:signin-browsers", async (e) => { if (!fromTv(e)) return null; await findBrowsers(); return signInBrowsers(); });
  ipcMain.handle("tv:signin-browser", (e, name) => (fromTv(e) ? setSignInBrowser(name) : false));
  findBrowsers();   // (ready for the App menu)
  ipcMain.on("titlebar:signin", (e) => { if (e.sender === d.titlebar()) pcBrowserSignIn(); });
  // Plex Home users, and switching to one (with its PIN if it has one).
  ipcMain.handle("tv:home-users", async (e) => {
    if (!fromTv(e) && !fromPc(e)) return null;
    const token = await signedInToken();
    const r = await fetchJson("https://clients.plex.tv/api/v2/home/users", token, 15000);
    return (r.users || r || []).map((u) => ({ uuid: u.uuid, title: u.title || u.username, thumb: u.thumb, protected: !!u.protected, admin: !!u.admin }));
  });
  ipcMain.handle("tv:switch-user", async (e, { uuid, pin } = {}) => {
    if ((!fromTv(e) && !fromPc(e)) || !/^[\w-]+$/.test(String(uuid || ""))) return { ok: false };
    const token = await signedInToken();
    const url = `https://clients.plex.tv/api/v2/home/users/${uuid}/switch${pin ? `?pin=${encodeURIComponent(String(pin))}` : ""}`;
    try {
      const r = await fetchJson(url, token, 15000, "POST");
      if (!r || !r.authToken) return { ok: false };
      profileToken = r.authToken;
      session = null;
      await getSession();
      saveProfile(profileToken, uuid);   // remembered for next time
      // (the other mode's pages are the old user's: TV mode loads again, PC mode asks who's in)
      if (fromPc(e) && tvView) tvView.webContents.reload();
      if (fromTv(e) && pcView) pcView.webContents.send("pc:refresh");
      return { ok: true };
    } catch {
      return { ok: false };
    }
  });
  // PC mode: which of your server's items is Plex Web playing right now (and where)?
  // Is the server at that address the one PlexDeck plays from? (its /identity says which it is)
  const serverAt = new Map();   // origin → machine id
  const sameServer = async (origin, s) => {
    if (!/^https?:\/\/[^/]+$/.test(String(origin || ""))) return false;
    if (!serverAt.has(origin)) {
      // (asked without your sign-in: the address comes from the page)
      const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 5000);
      const r = await net.fetch(`${origin}/identity`, { headers: { Accept: "application/json" }, signal: ctl.signal }).then((x) => (x.ok ? x.json() : null)).catch(() => null);
      clearTimeout(timer);
      const id = r && r.MediaContainer && r.MediaContainer.machineIdentifier;
      if (!id) return false;
      serverAt.set(origin, id);
    }
    return serverAt.get(origin) === s.machineId;
  };
  // What Plex Web's player plays (PC mode hands it to mpv): { key, offset, media }, null = can't
  // tell yet, { stay: true } = it's another server's, Plex's player keeps it.
  ipcMain.handle("plex:my-session", async (e, { clientId, machineId, seen, tries } = {}) => {
    if (e.sender !== d.plexContents() || !clientId) return null;
    const s = await getSession();
    // (mpv plays from the server TV mode uses: a video from another one — a friend's, a second
    // one of yours — has its numbers from that server)
    if (machineId && s.machineId && String(machineId) !== s.machineId) {
      d.log(`pc mode: Plex's player keeps the video (it's from another server than ${s.serverName || "the one PlexDeck uses"})`);
      return { stay: true };
    }
    let asked = true;
    const r = await fetchJson(`${s.uri}/status/sessions`, s.token, 8000).catch(() => { asked = false; return null; });
    const list = (r && r.MediaContainer && r.MediaContainer.Metadata) || [];
    const mine = list.find((m) => m.Player && m.Player.machineIdentifier === clientId && m.type !== "track");
    // (with the version Plex Web plays: its Play Version)
    const media = mine && mine.Media && mine.Media[0] && mine.Media[0].id;
    if (mine && mine.ratingKey) {
      d.log(`pc mode: item ${mine.ratingKey} found in the server's list of what's playing`);
      return { key: String(mine.ratingKey), offset: Number(mine.viewOffset) || 0, media: media != null ? String(media) : null };
    }
    // The server's list is only for its owner: on a server that's shared with you it gives nothing.
    // Then (or when the list is slow to show it) what Plex's player itself reports to the server
    // it plays from (preload.js) — if that server is this one.
    if (seen && /^\d+$/.test(String(seen.key)) && (!asked || Number(tries) >= 5)) {
      if (!(await sameServer(seen.origin, s))) {
        if (!serverAt.has(seen.origin)) return null;
        d.log(`pc mode: Plex's player keeps the video (it's from another server than ${s.serverName || "the one PlexDeck uses"})`);
        return { stay: true };
      }
      d.log(`pc mode: item ${seen.key} found from the player's own report (the server's list ${asked ? "didn't have it" : "isn't open to this account"})`);
      return { key: String(seen.key), offset: Math.max(0, Number(seen.at) || 0) * 1000, media: null };
    }
    return null;
  });
  // (did Plex's own player close when PlexDeck's took the video? and after PlexDeck's closed?)
  ipcMain.on("plex:handover-closed", (e, info) => {
    if (e.sender !== d.plexContents() || !info) return;
    const when = info.after ? "after PlexDeck's player closed, Plex's own player was still open:" : "pc mode: Plex's own player";
    d.log(`${when} ${info.closed ? `closed (${Number(info.tries) || 0} ${Number(info.tries) === 1 ? "try" : "tries"})` : "did NOT close — its Close button wasn't found or didn't take"}`);
  });
  // (PC mode looked for 6 s and couldn't tell what Plex's player plays: it stays there)
  ipcMain.on("plex:handover-none", (e, info) => {
    if (e.sender !== d.plexContents()) return;
    d.log(`pc mode: Plex's player keeps the video (couldn't tell what it plays: ${info && info.report ? "its report came, but not for this server" : "no report from the player, nothing in the server's list"})`);
  });
  ipcMain.on("tv:play", (e, item) => { if (fromTv(e)) play(item || {}); });
  // ---- PC mode's own pages (pc.html) ----
  ipcMain.on("pc:play", (e, item) => {
    if (!fromPc(e) || !item || !/^\d+$/.test(String(item.key))) return;
    const it = { key: String(item.key), resume: !!item.resume, at: item.at != null ? Math.max(0, Number(item.at) || 0) : null };
    // (never Plex's own player: what the built-in player can't start, the page says)
    if (!d.playNative(it) && pcView) pcView.webContents.send("pc:play-failed", it);
  });
  // Play pressed on the Plex Web page itself (a title's Play / Resume, the play button on a
  // poster): the built-in player plays it and Plex's own player never starts. false = the page
  // plays it itself: another server's or Plex's own streaming, or a Watch Together room (only
  // Plex's player keeps a room in step).
  ipcMain.handle("plex:play-direct", async (e, { key, server } = {}) => {
    if (e.sender !== d.plexContents() || !/^\d+$/.test(String(key))) return false;
    try {
      const s = await getSession();
      if (String(server) !== String(s.machineId)) return false;
      const get = async (p, params) => {
        const url = new URL(s.uri + p);
        for (const [k, v] of Object.entries(params || {})) url.searchParams.set(k, String(v));
        return ((await fetchJson(url.toString(), s.token, 15000)).MediaContainer || {}).Metadata || [];
      };
      const meta = (await get(`/library/metadata/${key}`, { includeOnDeck: 1 }))[0];
      if (!meta) return false;
      let k = String(key);
      if (meta.type === "show" || meta.type === "season") {
        // (the next one to watch, like Plex's own Play on a show)
        let next = meta.OnDeck && meta.OnDeck.Metadata;
        next = Array.isArray(next) ? next[0] : next;
        if (!next) {
          const leaves = await get(`/library/metadata/${key}/${meta.type === "show" ? "allLeaves" : "children"}`);
          next = leaves.find((x) => x.viewOffset) || leaves.find((x) => !x.viewCount) || leaves[0];
        }
        if (!next) return false;
        k = String(next.ratingKey);
      } else if (!["movie", "episode", "clip"].includes(meta.type)) return false;
      return !!d.playNative({ key: k, resume: true, at: null });
    } catch { return false; }
  });
  ipcMain.on("pc:open-web", (e, what) => { if (fromPc(e)) openWeb(what || {}); });
  // Plex's own web pages (your subscription, its apps, its help): in your browser
  ipcMain.on("pc:open-url", (e, url) => {
    if (fromPc(e) && typeof url === "string" && /^https:\/\/(account|www|support)\.plex\.tv(\/|\?|$)/.test(url)) openInBrowser(url);
  });
  ipcMain.on("pc:fullscreen", (e) => { if (fromPc(e)) d.toggleFullScreen(); });
  // Select Player (the cast button), like Plex's: the Plex players your server knows about
  // that can be told what to play…
  ipcMain.handle("pc:players", async (e) => {
    if (!fromPc(e)) return [];
    try {
      const s = await getSession();
      const list = ((await fetchJson(`${s.uri}/clients`, s.token, 8000)).MediaContainer || {}).Server || [];
      return list.filter((c) => c.machineIdentifier && c.machineIdentifier !== clientId() && /playback/.test(c.protocolCapabilities || ""))
        .map((c) => ({ id: String(c.machineIdentifier), name: String(c.name || c.product || "Plex"), product: String(c.product || "") }));
    } catch { return []; }
  });
  // …and one of them told to play a title: a play queue of it on the server, then Plex's
  // remote control (playMedia), passed on by the server to that player.
  let castCommand = 0;
  ipcMain.handle("pc:cast", async (e, { id, key, offset } = {}) => {
    if (!fromPc(e) || !/^\d+$/.test(String(key)) || typeof id !== "string" || !id || id.length > 200) return false;
    try {
      const s = await getSession();
      const at = new URL(s.uri);
      const uri = `server://${s.machineId}/com.plexapp.plugins.library/library/metadata/${key}`;
      const pq = (await fetchJson(`${s.uri}/playQueues?type=video&continuous=1&own=1&uri=${encodeURIComponent(uri)}`, s.token, 15000, "POST")).MediaContainer || {};
      if (!pq.playQueueID) return false;
      const q = new URLSearchParams({ key: `/library/metadata/${key}`, offset: String(Math.max(0, Math.floor(Number(offset) || 0))), machineIdentifier: s.machineId,
        address: at.hostname, port: at.port || (at.protocol === "https:" ? "443" : "80"), protocol: at.protocol.replace(":", ""), token: s.token,
        containerKey: `/playQueues/${pq.playQueueID}?window=100&own=1`, type: "video", commandID: String(++castCommand) });
      const res = await net.fetch(`${s.uri}/player/playback/playMedia?${q}`, { headers: { ...plexHeaders(s.token), "X-Plex-Target-Client-Identifier": id } });
      return res.ok;
    } catch { return false; }
  });
  // Save File, like Plex: the title's file as it is on the server, to where you choose.
  // Subtitles → Upload…, like Plex's: a subtitle file you pick is sent to the server, which
  // keeps it next to the video (the same request Plex Web makes: its name and its format).
  ipcMain.handle("pc:upload-subtitle", async (e, key) => {
    if (!fromPc(e) || !/^\d+$/.test(String(key))) return "fail";
    try {
      const picked = await dialog.showOpenDialog(d.win(), { properties: ["openFile"], filters: [{ name: "Subtitles", extensions: ["srt", "ass", "ssa", "smi", "vtt"] }] });
      if (picked.canceled || !picked.filePaths[0]) return "cancel";
      const file = picked.filePaths[0], format = path.extname(file).slice(1).toLowerCase();
      if (!["srt", "ass", "ssa", "smi", "vtt"].includes(format)) return "fail";
      if (fs.statSync(file).size > 20 * 1024 * 1024) return "big";
      const s = await getSession();
      const q = new URLSearchParams({ title: path.basename(file), format });
      const res = await net.fetch(`${s.uri}/library/metadata/${key}/subtitles?${q}`, { method: "POST", headers: plexHeaders(s.token), body: fs.readFileSync(file) });
      return res.ok ? "ok" : "fail";
    } catch { return "fail"; }
  });
  ipcMain.handle("pc:save-file", async (e, key) => {
    if (!fromPc(e) || !/^\d+$/.test(String(key))) return false;
    try {
      const s = await getSession();
      const meta = (((await fetchJson(`${s.uri}/library/metadata/${key}`, s.token, 15000)).MediaContainer || {}).Metadata || [])[0];
      const part = meta && meta.Media && meta.Media[0] && meta.Media[0].Part && meta.Media[0].Part[0];
      if (!part || !part.key) return false;
      pcView.webContents.downloadURL(`${s.uri}${part.key}?download=1`, { headers: { "X-Plex-Token": s.token } });
      return true;
    } catch { return false; }
  });
  // The sidebar as Plex Web has it (your pinned libraries, in your order) — only while PC mode's
  // pages are the same Plex user as Plex Web (no other profile picked in PlexDeck).
  ipcMain.handle("pc:web-sidebar", async (e) => {
    if (!fromPc(e)) return null;
    // Plex Web's sidebar is its own user's: it counts only when that is who PC mode's pages
    // show (a profile picked in PlexDeck can be someone else). The page says who it is by name.
    const r = await d.plexContents().executeJavaScript(`(() => {
      let who = "";
      try {
        const t = localStorage.getItem("myPlexAccessToken");
        const me = ((JSON.parse(localStorage.getItem("users") || "{}").users) || []).find((x) => x && x.authToken && x.authToken === t);
        who = me ? String(me.title || me.username || "") : "";
      } catch {}
      const list = [...document.querySelectorAll('[class*="SourceSidebarLink-sourceLink"]')].map((a) => {
        const h = a.getAttribute("href") || "";
        const m = h.match(/[?&]source=(\\d+)/);
        return m ? m[1] : /playlists/.test(h) ? "playlists" : "";
      }).filter(Boolean);
      return { who, list };
    })()`).catch(() => null);
    const me = session && session.user && session.user.name;
    if (!r || !Array.isArray(r.list) || !r.list.length || !me || r.who !== me) return null;
    return r.list.slice(0, 200).map(String);
  });
  // Sign out of PlexDeck on this PC (the account menu of PC mode's pages)
  ipcMain.handle("pc:sign-out", async (e) => {
    if (!fromPc(e)) return false;
    const r = await d.box({ type: "question", message: tr("Sign out of PlexDeck?"), detail: tr("You sign in again with your Plex account. Your settings stay."),
      buttons: [tr("Sign Out"), tr("Cancel")], defaultId: 1, cancelId: 1 });
    if (!r || r.response !== 0) return false;
    profileToken = null; saveProfile(null); linkToken = null;
    session = null; sessionPromise = null;
    await d.plexContents().executeJavaScript(`(() => { try { localStorage.removeItem("myPlexAccessToken"); localStorage.removeItem("users"); } catch {} location.reload(); })()`).catch(() => {});
    signedOut = true;
    syncPc();
    sendSignIn();
    if (tvView) tvView.webContents.reload();
    return true;
  });
  ipcMain.on("pc:peek-back", (e) => { if (e.sender === d.plexContents()) closeWeb(); });
  ipcMain.handle("plex:peeking", (e) => e.sender === d.plexContents() && peek && ownPc() && mode === "pc");
  ipcMain.on("tv:open-pc", (e, hash) => { if (fromTv(e)) openInPc(typeof hash === "string" ? hash : ""); });
  ipcMain.on("tv:settings", (e) => { if (fromTv(e)) d.openSettings(); });
  // TV mode's quit menu (Esc): quit for real, like the tray's Quit.
  ipcMain.on("tv:quit", (e) => { if (fromTv(e)) app.quit(); });
  // Plex asks which mode we're in when it (re)loads.
  ipcMain.handle("plex:app-mode", (e) => (e.sender === d.plexContents() ? mode : null));
  // A controller button in PC mode: over to TV mode (if switching by itself is on).
  ipcMain.on("plex:pad-used", (e) => {
    if (e.sender !== d.plexContents() || playingFromTv || mode === "tv") return;
    if (d.config().autoMode !== false) setMode("tv");
  });
  // Plex Web's player closed: back to TV mode if that's where it was started.
  ipcMain.on("plex:player-closed", (e) => {
    if (e.sender !== d.plexContents() || !playingFromTv) return;
    playingFromTv = false;
    setMode("tv");
    if (tvView) tvView.webContents.send("tv:refresh");
  });
  ipcMain.on("titlebar:set-mode", (e, next) => { if (e.sender === d.titlebar()) setMode(next); });
}

// PC mode's "Sign in with your browser" (the title bar's button, the App menu)
async function pcBrowserSignIn() {
  if (await browserSignIn()) return;
  const w = d.win();
  if (w && !w.isDestroyed()) d.box({ type: "warning", message: tr("Couldn't reach plex.tv"), detail: tr("Check your internet connection and try again."), buttons: [tr("OK")] });
}

module.exports = {
  init, setMode, startMode, checkSignedIn, signInBrowsers, setSignInBrowser,
  browserSignIn: pcBrowserSignIn,
  signedOut: () => signedOut,
  view: () => tvView,
  pcView: () => pcView, pcShown, syncPc,
  // The app itself opens something in the Plex Web page (Plex's settings): it comes in front.
  showWeb: () => { if (ownPc() && mode === "pc" && !peek) { peek = true; syncPc({ focus: true }); } },
  // (the title bar's Home in PC mode: our own Home, if our pages are what PC mode shows)
  pcHome: () => (ownPc() && mode === "pc" && !signedOut ? (closeWeb({ home: true }), true) : false),
  pcClosed: (changed) => { if (pcView) { if (pcShown()) pcView.webContents.focus(); pcView.webContents.send("pc:player-closed", !!changed); } },
  // The built-in player couldn't play it: the page says so (never Plex's own player instead).
  pcFailed: (item) => { if (pcView) pcView.webContents.send("pc:play-failed", item || null); },
  mode: () => mode,
  isPlayingFromTv: () => playingFromTv,
};
