// SPDX-License-Identifier: GPL-3.0-or-later
// PC mode's own pages (Settings → Experience → PC Mode Shows → PlexDeck's own pages), laid out
// and behaving like Plex on a PC: the bar on top, your pinned libraries on the left in your
// order, Home's rows of posters, a library's Recommended / Library / Collections tabs, a page
// per title, the ⋮ menu on every card, the account menu. Everything comes from your server
// through the app (tv-main.js, the calls TV mode uses) and a video starts straight in the
// built-in player — no Plex Web page, no hand-over. Music plays here, in a bar along the
// bottom. What isn't here (photos, Plex's own settings, Watch Together, editing) opens the
// Plex Web page.
//
// Pages are routes in the address: #/home, #/lib/<key>/<tab>, #/item/<key>, #/col/<key>,
// #/playlists, #/pl/<key>, #/search/<text> — so Back / Forward are the page's own history.
const desktop = window.ppDesktop;
const $ = (id) => document.getElementById(id);
const main = $("main");
let S = null;             // { uri, token, machineId, serverName, user, clientId }
let sections = [];        // the server's libraries
let webOrder = null;      // the sidebar as Plex Web has it: library keys and "playlists", in your order
let navToken = 0;         // a page that loads slower than the next click is dropped
let curLib = "";          // the library the page that shows belongs to (lit in the sidebar)
let pageTracks = [];      // the songs listed on the page that shows (an album, a playlist)
const scrollAt = new Map();   // route → where it was scrolled to (Back returns there)
const known = new Map();      // ratingKey → the item as the server gave it (menus, queues)
let pageItem = null;          // the title whose page shows, in full (its file's tracks; a card of it in a row below knows less)
const itemOf = (key) => (pageItem && String(pageItem.ratingKey) === String(key) ? pageItem : known.get(String(key)));

const svg = (d, box = 24) => `<svg viewBox="0 0 ${box} ${box}">${d}</svg>`;
const ICON = {
  menu: svg('<path d="M4 7h16M4 12h16M4 17h16"/>'),
  back: svg('<path d="M20 12H5M11 6l-6 6 6 6"/>'),
  fwd: svg('<path d="M4 12h15M13 6l6 6-6 6"/>'),
  left: svg('<path d="m14.5 5-7 7 7 7"/>'),
  right: svg('<path d="m9.5 5 7 7-7 7"/>'),
  tri: '<svg class="tri" viewBox="0 0 24 24"><path d="M6 9h12l-6 7z" fill="currentColor" stroke="none"/></svg>',
  addto: svg('<path d="M9 7h11M9 12h11M9 17h11M2.5 7h4M4.5 5v4"/>'),
  folder: svg('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>'),
  vgrid: svg('<path d="M4 4h4v4H4zM10 4h4v4h-4zM16 4h4v4h-4zM4 10h4v4H4zM10 10h4v4h-4zM16 10h4v4h-4zM4 16h4v4H4zM10 16h4v4h-4zM16 16h4v4h-4z" fill="currentColor" stroke="none"/>'),
  vdetail: svg('<path d="M4 4.5h4v4H4zM4 10h4v4H4zM4 15.5h4v4H4z" fill="currentColor" stroke="none"/><path d="M11 6.5h9M11 12h9M11 17.5h9"/>'),
  vtable: svg('<path d="M4 6h16M4 12h16M4 18h16"/>'),
  down: svg('<path d="m6 9 6 6 6-6"/>'),
  search: svg('<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>'),
  wrench: svg('<path d="M14.5 6.5a4 4 0 0 0-5.3 5.3L4 17l3 3 5.2-5.2a4 4 0 0 0 5.3-5.3L15 12l-3-3z"/>'),
  web: svg('<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c3 3 3 14 0 17M12 3.5c-3 3-3 14 0 17"/>'),
  home: svg('<path d="M4 11 12 4l8 7"/><path d="M6 9.5V20h12V9.5"/>'),
  movie: svg('<rect x="4" y="4" width="16" height="16" rx="1.5"/><path d="M8 4v16M16 4v16M4 8h4M4 12h4M4 16h4M16 8h4M16 12h4M16 16h4"/>'),
  show: svg('<rect x="3.5" y="5" width="17" height="12" rx="1.5"/><path d="M8 20h8"/>'),
  music: svg('<path d="M9 17.5V5l10-1.8V15.5"/><circle cx="6.8" cy="17.5" r="2.2"/><circle cx="16.8" cy="15.5" r="2.2"/>'),
  photo: svg('<rect x="3.5" y="5" width="17" height="14" rx="1.5"/><circle cx="9" cy="10" r="1.5"/><path d="m4.5 18 5-5 3.5 3.5 3-3 3.5 3.5"/>'),
  list: svg('<path d="M9 7h11M9 12h11M9 17h11"/><path d="M4.5 7h.01M4.5 12h.01M4.5 17h.01" stroke-width="2.4"/>'),
  out: '<svg class="out" viewBox="0 0 24 24"><path d="M14 5h5v5"/><path d="M19 5l-8 8"/><path d="M18 14v5H5V6h5"/></svg>',
  play: svg('<path d="M7 4.5v15l12.5-7.5z"/>'),
  dots: svg('<circle cx="12" cy="5.5" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="12" cy="18.5" r="1.7"/>'),
  dotsH: svg('<circle cx="5.5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="18.5" cy="12" r="1.7"/>'),
  check: svg('<path d="m5 12.5 4.5 4.5L19 7.5"/>'),
  checkCircle: svg('<circle cx="12" cy="12" r="8.5"/><path d="m8 12.3 2.8 2.8L16 9.6"/>'),
  shuffle: svg('<path d="M4 7h3.5c5 0 5 10 10 10H20M4 17h3.5c1.6 0 2.7-1 3.6-2.4M20 7h-2.5c-1.6 0-2.7 1-3.6 2.4"/><path d="m17.5 4.5 2.5 2.5-2.5 2.5M17.5 14.5 20 17l-2.5 2.5"/>'),
  lock: '<svg class="lock" viewBox="0 0 24 24"><rect x="5.5" y="10.5" width="13" height="9.5" rx="1.5"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5"/></svg>',
  chev: '<svg class="chev" viewBox="0 0 24 24"><path d="m9.5 5 7 7-7 7"/></svg>',
  prev: svg('<path d="M7 5h2v14H7zM20 5v14L10 12z"/>'),
  next: svg('<path d="M15 5h2v14h-2zM4 5v14l10-7z"/>'),
  pause: svg('<path d="M7 5h4v14H7zM13 5h4v14h-4z"/>'),
  full: svg('<path d="M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7"/>'),
  pulse: svg('<path d="M3 12h4l2.5-6 4 12 2.5-6h5"/>'),
  share: svg('<path d="M12 15V4M8 8l4-4 4 4"/><path d="M6 12v7h12v-7"/>'),
  pencil: svg('<path d="M4 20l1-4L16 5l3 3L8 19z"/><path d="M14 7l3 3"/>'),
  image: svg('<rect x="3.5" y="5" width="17" height="14" rx="1.5"/><circle cx="9" cy="10" r="1.5"/><path d="m4.5 18 5-5 3.5 3.5 3-3 3.5 3.5"/>'),
  cast: svg('<path d="M3 18a3 3 0 0 1 3 3M3 14a7 7 0 0 1 7 7M3 10V6a1 1 0 0 1 1-1h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1h-6"/>'),
  playCircle: svg('<circle cx="12" cy="12" r="9"/><path d="M10 8.3v7.4l5.8-3.7z" fill="currentColor" stroke="none"/>'),
  minusCircle: svg('<circle cx="12" cy="12" r="8.5"/><path d="M8 12h8"/>'),
  xCircle: svg('<circle cx="12" cy="12" r="8.5" fill="currentColor" stroke="none"/><path d="m9 9 6 6M15 9l-6 6" stroke="#1c1c1c" stroke-width="2"/>'),
  vol: svg('<path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/>'),
};

// ---- server data --------------------------------------------------------------------------
const api = (path, params) => desktop.tvApi(path, params);
const mc = (r) => (r && r.MediaContainer) || {};
const esc = (t) => String(t ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
function img(path, w, h) {
  if (!path || !S) return "";
  if (/^https?:/.test(path)) return path;
  return `${S.uri}/photo/:/transcode?width=${w}&height=${h}&minSize=1&upscale=1&url=${encodeURIComponent(path)}&X-Plex-Token=${S.token}`;
}
const bg = (url) => (url ? ` style="background-image:url('${esc(url)}')"` : "");
function fmtDuration(ms) {
  if (!ms) return "";
  const m = Math.floor(ms / 60000);
  return m >= 60 ? `${Math.floor(m / 60)}hr ${m % 60}min` : `${m}min`;
}
function fmtTime(ms) {
  const s = Math.max(0, Math.round((ms || 0) / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}
const VIDEO = new Set(["movie", "show", "season", "episode", "clip"]);
const MUSIC = new Set(["artist", "album", "track"]);
const LEAF = new Set(["movie", "episode", "clip"]);
const cardable = (m) => m && m.ratingKey && (VIDEO.has(m.type) || MUSIC.has(m.type) || m.type === "collection" || m.type === "playlist");
const count = (n, one, many) => (Number(n) === 1 ? tr(one) : tr(many, { n: Number(n) || 0 }));
const itemsText = (n) => count(n, N_("1 item"), N_("{n} items"));
const collectionText = (m) => (m.subtype === "movie" ? count(m.childCount, N_("1 movie"), N_("{n} movies")) : m.subtype === "show" ? count(m.childCount, N_("1 show"), N_("{n} shows")) : itemsText(m.childCount));
const itemUri = (key) => `server://${S.machineId}/com.plexapp.plugins.library/library/metadata/${key}`;

// ---- kept on this PC ---------------------------------------------------------------------------
// Per Plex user: the sidebar (never shared between users), a library's tab and sorting.
const userKey = (k) => `${k}:${(S && S.user && S.user.name) || ""}`;
const readJson = (k, fallback) => { try { const v = JSON.parse(localStorage.getItem(userKey(k)) || "null"); return v == null ? fallback : v; } catch { return fallback; } };
const saveJson = (k, v) => { try { localStorage.setItem(userKey(k), JSON.stringify(v)); } catch {} };
const libChoice = (key) => (readJson("pcLibChoices", {})[key] || {});
function saveLibChoice(key, change) {
  const all = readJson("pcLibChoices", {});
  all[key] = { ...all[key], ...change };
  saveJson("pcLibChoices", all);
}
// The sidebar: as Plex Web has it (your pinned libraries and Playlists, in your order) when the
// app could read that; else TV mode's list (its order and hidden libraries).
// Edited here (pin, unpin, move — right-click a library or drag it): that is what counts from
// then on, per Plex user, until "Reset to Plex's Order".
let moreOpen = false;
const sideEdit = () => { const v = readJson("pcSideEdit", null); return Array.isArray(v) && v.length ? v.map(String) : null; };
function sideEntries() {
  const byKey = new Map(sections.map((s) => [String(s.key), s]));
  const order = sideEdit() || webOrder || readJson("pcSideOrder", null);
  if (Array.isArray(order) && order.length) {
    const pinned = [], used = new Set();
    for (const k of order) {
      if (k === "playlists") pinned.push({ playlists: true });
      else if (byKey.has(k) && !used.has(k)) { pinned.push({ sec: byKey.get(k) }); used.add(k); }
    }
    const more = sections.filter((s) => !used.has(String(s.key))).map((sec) => ({ sec }));
    if (!order.includes("playlists")) more.unshift({ playlists: true });
    return { pinned, more };
  }
  const hidden = readJson("tvMenuHidden", []), tvOrder = readJson("tvMenuOrder", []);
  let libs = sections.filter((s) => !(Array.isArray(hidden) && hidden.includes(`lib-${s.key}`)));
  if (Array.isArray(tvOrder) && tvOrder.length) {
    const at = (s) => { const i = tvOrder.indexOf(`lib-${s.key}`); return i < 0 ? 1e6 + sections.indexOf(s) : i; };
    libs = [...libs].sort((a, b) => at(a) - at(b));
  }
  return { pinned: [...libs.map((sec) => ({ sec })), { playlists: true }], more: [] };
}
// The pinned entries as ids (library keys and "playlists"), to edit
const pinnedIds = () => sideEntries().pinned.map((e) => (e.playlists ? "playlists" : String(e.sec.key)));
function saveSide(ids) {
  saveJson("pcSideEdit", ids);
  drawSide();
  if (shown === "#/home") route({ keepScroll: true });   // (Home's rows follow the sidebar)
}
// A library's ⋮ (in the sidebar and beside its name on its page), like Plex's: Unpin / Pin,
// Reorder, and for the server's owner Scan Library Files, Grant Access…, Manage Library.
let reorder = false;
function sideMenu(id, x, y, opt) {
  const ids = pinnedIds(), pinned = ids.includes(id);
  const sec = sections.find((k) => String(k.key) === id);
  const rows = pinned ? [{ l: tr("Unpin"), do: () => saveSide(ids.filter((k) => k !== id)) }, { l: tr("Reorder"), do: () => setReorder(true) }]
    : [{ l: tr("Pin"), do: () => saveSide([...ids, id]) }];
  if (sec && S && S.owned) {
    rows.push({ l: tr("Scan Library Files"), do: () => libAction(sec, "scan") },
      { l: tr("Grant Access…"), do: () => desktop.pcOpenWeb({ kind: "library", key: sec.key, action: "grant" }) },
      { l: tr("Manage Library"), sub: async () => [
        { l: tr("Edit…"), do: () => desktop.pcOpenWeb({ kind: "library", key: sec.key, action: "edit" }) },
        { l: tr("Refresh All Metadata"), do: () => libAction(sec, "refresh") },
        { l: tr("Empty Trash"), do: () => libAction(sec, "trash") },
        { l: tr("Analyze"), do: () => libAction(sec, "analyze") },
        // (Plex's own page, its menu open: deleting a library is pressed there, by you)
        { l: tr("Delete…"), do: () => desktop.pcOpenWeb({ kind: "library", key: sec.key, action: "delete" }) },
      ] });
  }
  if (sideEdit()) rows.push({ sep: true }, { l: tr("Reset to Plex's Order"), do: () => { try { localStorage.removeItem(userKey("pcSideEdit")); } catch {} drawSide(); if (shown === "#/home") route({ keepScroll: true }); } });
  openMenu(rows, x, y, opt);
}
// Reorder, like Plex: the pinned libraries get arrows (and can be dragged) until Done.
function setReorder(on) {
  reorder = !!on;
  document.body.classList.toggle("reorder", reorder);
  drawSide();
}
function moveSide(id, by) {
  const ids = pinnedIds(), i = ids.indexOf(id), to = i + by;
  if (i < 0 || to < 0 || to >= ids.length) return;
  ids.splice(i, 1); ids.splice(to, 0, id);
  saveSide(ids);
}
async function libAction(sec, what) {
  const path = `/library/sections/${sec.key}/${what === "trash" ? "emptyTrash" : what === "analyze" ? "analyze" : "refresh"}`;
  if (what === "refresh" && !(await confirmBox(tr("Refresh All Metadata"), tr("All of {name} gets its details, posters and art again from the internet. In a big library that takes a while.", { name: sec.title }), tr("Refresh")))) return;
  if (what === "trash" && !(await confirmBox(tr("Empty Trash"), tr("Titles in {name} whose files are gone are removed from the library.", { name: sec.title }), tr("Empty Trash")))) return;
  const ok = await (what === "scan" || what === "refresh" ? api(path, what === "refresh" ? { force: 1 } : {}) : desktop.tvApiSend("PUT", path, {})).then(() => true, () => false);
  toast(!ok ? tr("Couldn't change this") : what === "scan" ? tr("Scanning {name}…", { name: sec.title }) : what === "refresh" ? tr("Refreshing metadata…")
    : what === "analyze" ? tr("Analyzing {name}…", { name: sec.title }) : tr("Trash emptied"));
}
const pinnedVideoLibs = () => sideEntries().pinned.filter((e) => e.sec && (e.sec.type === "movie" || e.sec.type === "show")).map((e) => e.sec.key);

// ---- small things ----------------------------------------------------------------------------
let toastTimer = null;
function toast(text) {
  $("toast").textContent = text;
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $("toast").hidden = true; }, 3800);
}
const go = (hash) => { if (location.hash === hash) route(); else location.hash = hash; };
const stateHtml = (inner, cls = "") => `<div class="state ${cls}">${inner}</div>`;
const loading = () => stateHtml('<div class="spin"></div>');
const nothing = () => stateHtml(`<b>${esc(tr("Nothing here"))}</b>`);

// ---- cards -----------------------------------------------------------------------------------
// The badge in a poster's corner, as Plex has it: how many episodes are left to watch, or a
// tick once it's watched.
function badge(m) {
  if (m.type === "show" || m.type === "season") {
    const all = Number(m.leafCount) || 0, left = all - (Number(m.viewedLeafCount) || 0);
    return left > 0 ? `<span class="badge">${left}</span>` : all ? `<span class="badge">${ICON.check}</span>` : "";
  }
  if (LEAF.has(m.type)) return m.viewCount && !m.viewOffset ? `<span class="badge">${ICON.check}</span>` : "";
  return "";
}
const progress = (m) => (m.viewOffset && m.duration ? `<div class="prog"><i style="width:${Math.max(2, Math.min(100, Math.round(m.viewOffset / m.duration * 100)))}%"></i></div>` : "");
// own: the card stands on its title's own page (a season under its show, an episode under its
// season), so it doesn't repeat the show's name. wide: a 16:9 picture (episodes).
const lk = (text, hash) => (hash ? `<a data-go="${esc(hash)}">${esc(text)}</a>` : esc(text));
function card(m, { wide = false, own = false, big = false, plain = false } = {}) {
  known.set(String(m.ratingKey), m);
  const t = m.type, ep = t === "episode", season = t === "season";
  const sq = MUSIC.has(t) || t === "playlist";
  const pic = wide ? img(m.thumb || m.grandparentArt || m.art, 568, 320)
    : sq ? img(t === "playlist" ? m.composite || m.thumb : t === "track" ? m.parentThumb || m.thumb || m.grandparentThumb : m.thumb, 330, 330)
      : img(ep ? m.grandparentThumb || m.parentThumb || m.thumb : season ? m.thumb || m.parentThumb : m.thumb, 330, 495);
  // the lines under it, and where each leads (like Plex's: the show, the episode, its season)
  const self = t === "collection" ? `#/col/${m.ratingKey}` : t === "playlist" ? `#/pl/${m.ratingKey}` : `#/item/${m.ratingKey}`, to = (key) => (key ? `#/item/${key}` : "");
  let l1 = m.title || "", l2 = "", l3 = "", g1 = t === "track" ? "" : self, g2 = "", l3h = "";
  if (ep && own) { l2 = tr("Episode {n}", { n: m.index ?? "?" }); }
  else if (ep) {
    l1 = m.grandparentTitle || m.title; l2 = m.title || ""; l3 = `S${m.parentIndex ?? "?"} · E${m.index ?? "?"}`;
    g1 = to(m.grandparentRatingKey) || self; g2 = self;
    l3h = `${lk(`S${m.parentIndex ?? "?"}`, to(m.parentRatingKey))} · ${lk(`E${m.index ?? "?"}`, self)}`;
  }
  else if (season && own) { l2 = count(m.leafCount, N_("1 episode"), N_("{n} episodes")); }
  else if (season) { l1 = m.parentTitle || m.title; l2 = m.title || ""; g1 = to(m.parentRatingKey) || self; g2 = self; }
  else if (t === "movie" || t === "show") l2 = m.year || "";
  else if (t === "album") { l2 = m.parentTitle || ""; l3 = m.year || ""; g2 = to(m.parentRatingKey); }
  else if (t === "track") { l2 = m.grandparentTitle || m.originalTitle || ""; l3 = m.parentTitle || ""; g2 = to(m.grandparentRatingKey); l3h = lk(l3, to(m.parentRatingKey)); }
  else if (t === "collection") l2 = plain ? itemsText(m.childCount) : collectionText(m);
  else if (t === "playlist") l2 = itemsText(m.leafCount);
  const tip = [l1, l2, l3].filter(Boolean).join(" — ");
  return `<div class="card${wide ? (big ? " wide big" : " wide") : sq ? " sq" : ""}" data-key="${esc(m.ratingKey)}" data-type="${esc(t)}" title="${esc(tip)}">` +
    `<div class="im"${bg(pic)}>${badge(m)}${progress(m)}<div class="ov"><button class="play" data-play="1" title="${esc(m.viewOffset ? tr("Resume") : tr("Play"))}">${ICON.play}</button>` +
    (S && S.owned && (VIDEO.has(t) || t === "artist" || t === "album") ? `<button class="edit" data-edit="1" title="${esc(tr("Edit"))}">${ICON.pencil}</button>` : "") +
    `<button class="more" data-more="1" title="${esc(tr("More Actions"))}">${ICON.dots}</button></div></div>` +
    `<div class="t">${lk(l1, g1)}</div>${l2 !== "" ? `<div class="s">${lk(l2, g2)}</div>` : ""}${l3 !== "" ? `<div class="s">${l3h || esc(l3)}</div>` : ""}</div>`;
}
const isContinue = (h) => /continueWatching|ondeck|inprogress/i.test(h.hubIdentifier || "") || /^continue watching$/i.test(h.title || "");
function hubHtml(h, opt = {}) {
  const items = (h.Metadata || []).filter(cardable);
  if (!items.length) return "";
  return `<section class="hub"${isContinue(h) ? ' data-cw="1"' : ""}><div class="hh"><h2>${esc(h.title || "")}</h2><span class="grow"></span>` +
    `<button class="pg" data-scroll="-1" title="${esc(tr("Previous"))}">${ICON.left}</button><button class="pg" data-scroll="1" title="${esc(tr("Next"))}">${ICON.right}</button></div>` +
    `<div class="row">${items.map((m) => card(m, opt)).join("")}</div></section>`;
}
// A row's two arrows: lit only where there is more that way.
function fitRows(root = main) {
  for (const hub of root.querySelectorAll(".hub")) {
    const row = hub.querySelector(".row"), pg = hub.querySelectorAll(".pg");
    if (!row || pg.length < 2) continue;
    const set = () => { pg[0].disabled = row.scrollLeft < 8; pg[1].disabled = row.scrollLeft + row.clientWidth > row.scrollWidth - 8; };
    row.onscroll = set;
    set();
  }
}
// A title changed (watched, progress): its cards show it where they stand.
function redrawCards(m) {
  for (const el of main.querySelectorAll(`.card[data-key="${CSS.escape(String(m.ratingKey))}"]`)) {
    const own = !!el.closest("[data-own]");
    el.outerHTML = grid && el.closest("#grid") ? cell(m, grid.view) : card(m, { wide: el.classList.contains("wide"), big: el.classList.contains("big"), own });
  }
}

// ---- playing ---------------------------------------------------------------------------------
const first = (r) => (mc(r).Metadata || [])[0] || null;
// The play queue is the player's own (tv-player.js PlayQueue, kept on this PC per Plex user):
// what plays after the video that's on. Play Next / Add to Queue stay until they have played;
// a playlist, a collection or a shuffle is a queue that lasts as long as its player.
const PlayQueue = {
  read() { const v = readJson("tvQueue", null); return v && Array.isArray(v.items) ? v : { items: [], shuffle: false }; },
  items() { return this.read().items; },
  add(keys, front = false) {
    const v = this.read(); if (v.shuffle) v.items = [];
    const ks = keys.map(String), rest = v.items.filter((k) => !ks.includes(k));
    saveJson("tvQueue", { items: front ? [...ks, ...rest] : [...rest, ...ks], shuffle: false });
    return this.items().length;
  },
  set(keys) { saveJson("tvQueue", { items: keys.map(String), shuffle: true }); },
  clear() { saveJson("tvQueue", { items: [], shuffle: false }); },
  endTemp() { if (this.read().shuffle) this.clear(); },
};
const isDone = (x) => !!x.viewCount && !x.viewOffset;
const kidsOf = async (path) => mc(await api(path)).Metadata || [];
// A title's videos in order: itself, a season's or show's episodes, and for a list of titles
// (a playlist, a collection) each one's.
async function videosOf(items) {
  const out = [];
  for (const x of items) {
    if (LEAF.has(x.type)) out.push(x);
    else if (x.type === "season") out.push(...(await kidsOf(`/library/metadata/${x.ratingKey}/children`)).filter((e) => e.type === "episode"));
    else if (x.type === "show") out.push(...(await kidsOf(`/library/metadata/${x.ratingKey}/allLeaves`)).filter((e) => e.type === "episode"));
    else if (x.type === "collection") out.push(...(await videosOf(await kidsOf(`/library/collections/${x.ratingKey}/children`))));
  }
  return out;
}
// Play Next / Add to Queue: a movie or episode itself; a season or show from its first episode
// not watched (all of them when it's all watched).
async function queueAdd(m, front) {
  try {
    let vids = await videosOf([m]);
    if (!LEAF.has(m.type)) { const from = vids.findIndex((e) => !isDone(e)); if (from > 0) vids = vids.slice(from); }
    if (!vids.length) return toast(tr("Nothing to play here"));
    const n = PlayQueue.add(vids.map((e) => e.ratingKey), front);
    toast(front ? tr("Plays next, after the video you start") : tr("Added to the queue ({n})", { n }));
  } catch { toast(tr("Couldn't reach the server")); }
}
// Several videos in a row (a playlist, a collection, a shuffle): the first plays, the rest queue.
function playRow(vids, { shuffle = false, fromFirst = false } = {}) {
  if (!vids.length) { toast(tr("Nothing to play here")); return; }
  let start = 0;
  if (shuffle) { for (let i = vids.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [vids[i], vids[j]] = [vids[j], vids[i]]; } }
  else if (!fromFirst) { start = vids.findIndex((x) => x.viewOffset); if (start < 0) start = vids.findIndex((x) => !isDone(x)); if (start < 0) start = 0; }
  PlayQueue.set(vids.slice(start + 1).map((x) => x.ratingKey));
  Music.pauseForVideo();
  startVideo(shuffle ? { key: String(vids[start].ratingKey), resume: false, at: 0 } : { key: String(vids[start].ratingKey), resume: true });
}
async function playKey(key, type, { fromStart = false, shuffle = false } = {}) {
  try {
    let k = String(key);
    if (MUSIC.has(type)) {
      let tracks;
      if (type === "track") { const t = known.get(k) && known.get(k).Media ? known.get(k) : await api(`/library/metadata/${k}`).then(first); tracks = t ? [t] : []; }
      else tracks = mc(await api(`/library/metadata/${k}/${type === "artist" ? "allLeaves" : "children"}`)).Metadata || [];
      if (!tracks.length) toast(tr("Nothing to play here")); else Music.play(tracks, 0, { shuffle });
      return;
    }
    if (type === "playlist" || type === "collection") {
      const items = mc(await api(type === "playlist" ? `/playlists/${k}/items` : `/library/collections/${k}/children`)).Metadata || [];
      if (!items.length) { toast(tr("Nothing to play here")); return; }
      if (items[0].type === "track") { Music.play(items, 0, { shuffle }); return; }
      return playRow(await videosOf(items), { shuffle });   // (all of it in a row, from where you are)
    }
    if (shuffle && (type === "show" || type === "season")) return playRow(await videosOf([{ ratingKey: k, type }]), { shuffle: true });
    if (type === "show" || type === "season") {
      // the next one to watch (On Deck), else the first
      let next = null;
      if (type === "show") next = ((await api(`/library/metadata/${k}`, { includeOnDeck: 1 }).then(first)) || {}).OnDeck;
      next = next && next.Metadata ? (Array.isArray(next.Metadata) ? next.Metadata[0] : next.Metadata) : null;
      if (!next) {
        const leaves = mc(await api(`/library/metadata/${k}/${type === "show" ? "allLeaves" : "children"}`)).Metadata || [];
        next = leaves.find((x) => x.viewOffset) || leaves.find((x) => !x.viewCount) || leaves[0];
      }
      if (!next) { toast(tr("Nothing to play here")); return; }
      k = String(next.ratingKey);
    }
    Music.pauseForVideo();
    PlayQueue.endTemp();   // (what's left of a playlist or shuffle that was on)
    startVideo(fromStart ? { key: k, resume: false, at: 0 } : { key: k, resume: true });
  } catch { toast(tr("Couldn't reach the server")); }
}

// ---- music: a queue and a bar along the bottom ---------------------------------------------------
const Music = (() => {
  const DIRECT = ["mp3", "flac", "aac", "m4a", "mp4", "ogg", "opus", "wav"];
  const audio = new Audio();
  audio.preload = "auto";
  let queue = [], index = -1, tl = null, seeking = false;
  let vol = 1;
  try { const v = localStorage.getItem("ppd-music-volume"); if (v !== null && Number(v) >= 0 && Number(v) <= 1) vol = Number(v); } catch {}
  audio.volume = vol;
  const cur = () => queue[index] || null;
  function url(t) {
    const part = t.Media && t.Media[0] && t.Media[0].Part && t.Media[0].Part[0];
    const container = ((t.Media && t.Media[0] && t.Media[0].container) || "").toLowerCase();
    if (part && DIRECT.includes(container)) return `${S.uri}${part.key}?X-Plex-Token=${S.token}`;
    // Anything else (ALAC, WMA…) the server converts to MP3 on the fly.
    const p = new URLSearchParams({ path: `/library/metadata/${t.ratingKey}`, mediaIndex: 0, partIndex: 0, protocol: "http", directPlay: 0, directStream: 1,
      "X-Plex-Client-Identifier": S.clientId, "X-Plex-Product": "PlexDeck", "X-Plex-Platform": "Chrome", "X-Plex-Token": S.token });
    return `${S.uri}/music/:/transcode/universal/start.mp3?${p}`;
  }
  function timeline(state) {
    const t = cur();
    if (!t) return;
    api("/:/timeline", { ratingKey: t.ratingKey, key: `/library/metadata/${t.ratingKey}`, state,
      time: Math.round(audio.currentTime * 1000), duration: t.duration || Math.round((audio.duration || 0) * 1000) })
      .then((r) => {
        // Your server ended it (paused for too long, or its owner pressed Stop): see tv-player.js
        const mc = (r && r.MediaContainer) || r || {};
        if (state === "stopped" || !mc.terminationCode || cur() !== t) return;
        stop();
        noticeBox(tr("Your Plex server stopped the music"), String(mc.terminationText || "").trim().slice(0, 300));
      }).catch(() => {});
  }
  function play(tracks, start = 0, { shuffle = false } = {}) {
    queue = tracks.filter((t) => t && t.type === "track");
    if (!queue.length) return;
    if (shuffle) {
      for (let i = queue.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [queue[i], queue[j]] = [queue[j], queue[i]]; }
      start = 0;
    }
    playIndex(Math.max(0, Math.min(queue.length - 1, start)));
  }
  function playIndex(i) {
    if (cur()) timeline("stopped");
    index = i;
    const t = cur();
    audio.src = url(t);
    audio.play().catch(() => {});
    if ("mediaSession" in navigator) {
      const art = img(t.parentThumb || t.thumb || t.grandparentThumb, 512, 512);
      navigator.mediaSession.metadata = new MediaMetadata({ title: t.title, artist: t.grandparentTitle || t.originalTitle || "", album: t.parentTitle || "", artwork: art ? [{ src: art, sizes: "512x512" }] : [] });
    }
    clearInterval(tl);
    tl = setInterval(() => timeline(audio.paused ? "paused" : "playing"), 10000);
    draw();
  }
  const next = () => (index < queue.length - 1 ? playIndex(index + 1) : stop());
  const prev = () => { if (audio.currentTime > 5 || index === 0) audio.currentTime = 0; else playIndex(index - 1); };
  const toggle = () => { if (!cur()) return; if (audio.paused) audio.play().catch(() => {}); else audio.pause(); };
  function stop() {
    if (cur()) timeline("stopped");
    clearInterval(tl);
    audio.pause(); audio.removeAttribute("src"); audio.load();
    queue = []; index = -1;
    if ("mediaSession" in navigator) navigator.mediaSession.metadata = null;
    draw();
  }
  function draw() {
    const t = cur();
    $("mbar").hidden = !t;
    document.body.classList.toggle("music", !!t);
    if (t) {
      $("mCover").style.backgroundImage = `url('${img(t.parentThumb || t.thumb || t.grandparentThumb, 144, 144)}')`;
      $("mTitle").textContent = t.title || "";
      $("mArtist").textContent = [t.originalTitle || t.grandparentTitle, t.parentTitle].filter(Boolean).join(" — ");
      $("mPlay").innerHTML = audio.paused ? ICON.play : ICON.pause;
      $("mPrev").disabled = false;
      $("mNext").disabled = index >= queue.length - 1;
    }
    mark();
  }
  // the song that plays is lit in the list on the page
  function mark() {
    const k = cur() ? String(cur().ratingKey) : "";
    for (const row of document.querySelectorAll(".tr")) row.classList.toggle("on", !!k && row.dataset.key === k);
  }
  function time() {
    if (seeking) return;
    const d = audio.duration || (cur() && cur().duration / 1000) || 0;
    $("mCur").textContent = fmtTime(audio.currentTime * 1000);
    $("mDur").textContent = fmtTime(d * 1000);
    $("mSeek").value = d ? Math.round(audio.currentTime / d * 1000) : 0;
  }
  audio.addEventListener("timeupdate", time);
  audio.addEventListener("play", () => { draw(); timeline("playing"); });
  audio.addEventListener("pause", () => { draw(); if (cur()) timeline("paused"); });
  audio.addEventListener("ended", () => { const t = cur(); if (t) api("/:/scrobble", { key: t.ratingKey, identifier: "com.plexapp.plugins.library" }).catch(() => {}); next(); });
  audio.addEventListener("error", () => { if (cur()) setTimeout(next, 500); });
  function wire() {
    $("mPrev").innerHTML = ICON.prev; $("mNext").innerHTML = ICON.next; $("mPlay").innerHTML = ICON.play;
    document.querySelector("#mbar .vol").innerHTML = ICON.vol;
    $("mVol").value = Math.round(vol * 100);
    $("mPrev").addEventListener("click", prev);
    $("mNext").addEventListener("click", next);
    $("mPlay").addEventListener("click", toggle);
    $("mStop").addEventListener("click", stop);
    $("mSeek").addEventListener("input", () => { seeking = true; const d = audio.duration || 0; $("mCur").textContent = fmtTime(d * Number($("mSeek").value)); });
    $("mSeek").addEventListener("change", () => { const d = audio.duration || 0; if (d) audio.currentTime = d * Number($("mSeek").value) / 1000; seeking = false; });
    $("mVol").addEventListener("input", () => { vol = Number($("mVol").value) / 100; audio.volume = vol; try { localStorage.setItem("ppd-music-volume", String(vol)); } catch {} });
    $("mCover").addEventListener("click", () => { const t = cur(); if (t && t.parentRatingKey) go(`#/item/${t.parentRatingKey}`); });
    if ("mediaSession" in navigator) {
      for (const [name, fn] of [["play", toggle], ["pause", toggle], ["previoustrack", prev], ["nexttrack", next], ["stop", stop]]) {
        try { navigator.mediaSession.setActionHandler(name, fn); } catch {}
      }
    }
  }
  return { play, toggle, next, prev, stop, wire, mark, isActive: () => !!cur(), pauseForVideo: () => audio.pause() };
})();
function tracksHtml(tracks, { artist = false } = {}) {
  return `<div class="tracks">${tracks.map((t, i) => `<div class="tr" data-track="${i}" data-key="${esc(t.ratingKey)}" data-type="track">` +
    `<span class="n">${esc(artist ? i + 1 : t.index ?? i + 1)}</span><span class="tt">${esc(t.title)}</span>` +
    `<span class="ta">${esc(artist ? [t.originalTitle || t.grandparentTitle, t.parentTitle].filter(Boolean).join(" — ") : t.originalTitle || "")}</span>` +
    `<span class="tl">${esc(fmtTime(t.duration))}</span></div>`).join("")}</div>`;
}

// ---- Home ------------------------------------------------------------------------------------
async function homePage() {
  // Plex's Home: Continue Watching, then a row for each pinned entry of your sidebar in its
  // order (a library's Recently Added and the like, Recent Playlists where Playlists is),
  // and last what's popular in your libraries.
  const pinned = pinnedIds(), libs = pinned.filter((k) => k !== "playlists");
  const [cont, perLib, hubs, pop] = await Promise.all([
    api("/hubs/continueWatching", { count: 30 }).catch(() => null),
    libs.length ? api("/hubs/promoted", { contentDirectoryID: libs.join(","), count: 20, excludeContinueWatching: 1 }).catch(() => null) : null,
    api("/hubs", { count: 20, excludeContinueWatching: 1 }).catch(() => null),
    libs.length ? api("/hubs/promoted", { contentDirectoryID: libs.join(","), pinnedContentDirectoryID: libs.join(","), count: 20 }).catch(() => null) : null,
  ]);
  if (!cont && !perLib && !hubs) throw new Error("no hubs");
  const cw = mc(cont).Hub || [];
  let rest = (perLib ? mc(perLib).Hub || [] : mc(hubs).Hub || []).filter((h) => !isContinue(h) || !cw.length);
  const lists = perLib ? (mc(hubs).Hub || []).find((h) => h.hubIdentifier === "home.playlists" && (h.Metadata || []).length) : null;
  if (lists) rest.push(lists);
  // (in your sidebar's order, like Plex)
  const at = (h) => {
    if (h === lists) { const i = pinned.indexOf("playlists"); return i < 0 ? 1e6 : i; }
    const of = ((h.Metadata || [])[0] || {}).librarySectionID;   // (else by its name, "tv.recentlyadded.15": library 15)
    const i = pinned.indexOf(String(of != null ? of : (String(h.hubIdentifier || "").match(/\.(\d+)$/) || [])[1]));
    return i < 0 ? 1e6 : i;
  };
  if (perLib) rest = rest.map((h, i) => [h, i]).sort((x, y) => at(x[0]) - at(y[0]) || x[1] - y[1]).map((x) => x[0]);
  const popular = (mc(pop).Hub || []).find((h) => h.hubIdentifier === "home.popular" && (h.Metadata || []).length);
  if (popular) rest.push(popular);
  const html = [...cw, ...rest].map((h) => hubHtml(h)).join("");
  return { head: { title: tr("Home") }, html: html || nothing() };
}

// ---- a library, as Plex's page has it ----------------------------------------------------------
// Recommended | Library | Collections | Playlists | Categories (Collections and Playlists when
// the library has any). The Library tab is built from what the server says it offers (Meta):
// its types (Movies / Folders, TV Shows / Seasons / Episodes…) and each type's filters and
// sortings. Its cards are Plex's too: the library's collections are among them, the films of a
// collection folded into its card (includeCollections), as the library is set up to show them.
const TYPE_NUM = { movie: 1, show: 2, season: 3, episode: 4, artist: 8, album: 9, track: 10 };
const PAGE = 60;
let grid = null;   // the Library tab's list that shows: { sec, path, q, total, loaded:Set, letters, view, type, meta, sort }
const libExtra = new Map();   // library → { at, col, pl }: how many collections and playlists it has
const libMeta = new Map();    // library → the types the server last listed for it (the Folders view lists none)
const libFieldTypes = new Map();   // library → what can be asked of each kind of field (Advanced Filters)
async function libExtras(sec) {
  const have = libExtra.get(String(sec.key));
  if (have && Date.now() - have.at < 300000) return have;
  const [col, pl] = await Promise.all([
    api(`/library/sections/${sec.key}/collections`, { "X-Plex-Container-Start": 0, "X-Plex-Container-Size": 0 }).then((r) => Number(mc(r).totalSize ?? mc(r).size) || 0, () => 0),
    api("/playlists", { sectionID: sec.key }).then((r) => (mc(r).Metadata || []).length, () => 0),
  ]);
  const v = { at: Date.now(), col, pl };
  libExtra.set(String(sec.key), v);
  return v;
}
const tabsOf = (sec, x) => [["rec", N_("Recommended")], ["all", N_("Library")], ...(x.col ? [["col", N_("Collections")]] : []),
  ...(x.pl ? [["pl", N_("Playlists")]] : []), ...(sec.type === "artist" ? [] : [["cat", N_("Categories")]])];
const VIEWS = [["grid", N_("Grid View")], ["detail", N_("Detail View")], ["table", N_("Table View")]];
const viewOf = (c) => (VIEWS.some((v) => v[0] === c.view) ? c.view : "grid");
const dateText = (secs) => { try { return secs ? new Date(Number(secs) * 1000).toLocaleDateString() : ""; } catch { return ""; } };
// One title in the Library tab: a card (Grid View), a row with its poster and summary (Detail
// View) or a line (Table View).
function cell(m, view) {
  if (view !== "detail" && view !== "table") return card(m);
  known.set(String(m.ratingKey), m);
  const t = m.type, sq = MUSIC.has(t);
  const facts = t === "collection" ? collectionText(m)
    : [t === "episode" ? `${m.grandparentTitle || ""} · S${m.parentIndex ?? "?"} · E${m.index ?? "?"}` : t === "season" ? m.parentTitle : t === "album" || t === "track" ? m.parentTitle || m.grandparentTitle : m.year,
      t === "show" ? count(m.childCount, N_("1 season"), N_("{n} seasons")) : t === "season" ? count(m.leafCount, N_("1 episode"), N_("{n} episodes")) : fmtDuration(m.duration)].filter(Boolean).join(" · ");
  const more = `<button class="more" data-more="1" title="${esc(tr("More Actions"))}">${ICON.dots}</button>`;
  if (view === "table") {
    return `<div class="card lrow tb" data-key="${esc(m.ratingKey)}" data-type="${esc(t)}"><span class="st">${badge(m)}</span><span class="t">${esc(m.title || "")}</span>` +
      `<span class="c">${esc(m.year || "")}</span><span class="c">${esc(t === "collection" ? collectionText(m) : t === "show" ? count(m.childCount, N_("1 season"), N_("{n} seasons")) : fmtDuration(m.duration) || "")}</span>` +
      `<span class="c">${esc(dateText(m.addedAt))}</span>${more}</div>`;
  }
  return `<div class="card lrow dt${sq ? " sq" : ""}" data-key="${esc(m.ratingKey)}" data-type="${esc(t)}">` +
    `<div class="im"${bg(img(m.thumb || m.parentThumb || m.grandparentThumb, 140, sq ? 140 : 210))}>${badge(m)}${progress(m)}<div class="ov"><button class="play" data-play="1" title="${esc(tr("Play"))}">${ICON.play}</button></div></div>` +
    `<div class="lx"><div class="t">${esc(m.title || "")}</div><div class="s">${esc(facts)}</div><div class="sum">${esc(m.summary || "")}</div></div>${more}</div>`;
}
const placeholder = (sq, view) => (view === "table" ? '<div class="card ph lrow tb"></div>' : view === "detail" ? '<div class="card ph lrow dt"><div class="im"></div></div>'
  : `<div class="card ph${sq ? " sq" : ""}"><div class="im"></div><div class="t">&nbsp;</div><div class="s">&nbsp;</div></div>`);
const sortNow = (type, c) => {
  const sorts = (type && type.Sort) || [];
  if (c.sort && sorts.some((s) => s.key === c.sort.split(":")[0])) return { key: c.sort.split(":")[0], desc: /:desc$/.test(c.sort) };
  const d = sorts.find((s) => s.default) || sorts[0];
  return d ? { key: d.key, desc: (d.default || d.defaultDirection) === "desc" } : { key: "titleSort", desc: false };
};
function filterLabel(c) {
  const f = Object.values(c.filters || {});
  return !f.length ? tr("All") : f.length < 3 ? f.map((x) => x.l).join(", ") : tr("{n} filters", { n: f.length });
}
async function libraryPage(key, wanted) {
  const sec = sections.find((s) => String(s.key) === String(key));
  if (!sec) return { head: { title: "" }, html: nothing() };
  if (wanted === "alb") { saveLibChoice(sec.key, { type: "album", filters: {}, sort: "" }); wanted = "all"; }   // (an older address)
  const extra = await libExtras(sec);
  const tabs = tabsOf(sec, extra);
  const tab = tabs.some((t) => t[0] === wanted) ? wanted : "rec";
  saveLibChoice(sec.key, { tab });
  const c = libChoice(sec.key);
  const head = { lib: String(sec.key), actions: String(sec.key), title: sec.title, sub: S.serverName || "", tabs: tabs.map(([id, label]) => ({ go: `#/lib/${sec.key}/${id}`, label: tr(label), on: id === tab })) };
  if (tab === "rec") {
    const hubs = mc(await api(`/hubs/sections/${sec.key}`, { count: 20, includeLibraryPlaylists: 1 })).Hub || [];
    return { head, html: hubs.map((h) => hubHtml(h)).join("") || nothing() };
  }
  if (tab === "col") {
    const cols = mc(await api(`/library/sections/${sec.key}/collections`)).Metadata || [];
    // (like Plex's: the cards right under the tabs, and the letters to jump by at the right)
    const first = (m) => { const ch = String(m.titleSort || m.title || "").trim().charAt(0).toUpperCase(); return /[A-Z]/.test(ch) ? ch : "#"; };
    const jumps = cols.length > 60 ? cols.map((m, i) => [first(m), i]).filter(([ch], i, all) => !i || all[i - 1][0] !== ch) : [];
    return { head: { ...head, slider: true }, html: cols.length ? `<div class="wrapgrid colgrid" id="grid">${cols.map((m) => card({ ...m, type: "collection" }, { plain: true })).join("")}</div>` +
      (jumps.length > 1 ? `<div class="az top">${jumps.map(([ch, i]) => `<button data-idx="${i}">${esc(ch)}</button>`).join("")}</div>` : "") : nothing() };
  }
  if (tab === "pl") {
    const lists = (mc(await api("/playlists", { sectionID: sec.key })).Metadata || []).map((p) => ({ ...p, type: "playlist" }));
    return { head: { ...head, slider: true }, html: lists.length ? `<div class="tools"><span class="count">${lists.length}</span></div><div class="wrapgrid">${lists.map((m) => card(m)).join("")}</div>` : nothing() };
  }
  if (tab === "cat") {
    // Plex's tiles: one per genre, its picture tinted in the genre's colour
    const dirs = mc(await api(`/library/sections/${sec.key}/categories`)).Directory || [];
    const pic = (t) => (t && S ? `${S.uri}${t.replace(/width=\d+/, "width=720").replace(/height=\d+/, "height=405")}&minSize=1&upscale=1&X-Plex-Token=${S.token}` : "");
    return { head: { ...head, slider: true }, html: dirs.length ? `<div class="cats">${dirs.map((d) => `<button class="cat" data-cat="${esc(d.key || "")}" data-title="${esc(d.title || "")}"${bg(pic(d.thumb))}><span>${esc(d.title || "")}</span></button>`).join("")}</div>` : nothing() };
  }
  // ---- the Library tab
  const view = viewOf(c);
  let typeName = c.type || sec.type;
  if (typeName === "folder") return folderPage(sec, head, c);
  const q = { type: TYPE_NUM[typeName] || TYPE_NUM[sec.type] || 1, includeCollections: 1, includeExternalMedia: 1, includeAdvanced: 1 };
  if (c.sort) q.sort = c.sort;
  // Advanced Filters (rules you build) take the place of the picked filters
  const adv = c.adv && Array.isArray(c.adv.rules) && c.adv.rules.length ? c.adv : null;
  if (!adv) for (const [k, f] of Object.entries(c.filters || {})) q[k] = f.v;
  const aq = adv ? advQuery(adv) : "";
  const path = `/library/sections/${sec.key}/all${aq ? `?${aq}` : ""}`;
  const firstPage = mc(await api(path, { ...q, includeMeta: 1, "X-Plex-Container-Start": 0, "X-Plex-Container-Size": PAGE }));
  const meta = (firstPage.Meta && firstPage.Meta.Type) || libMeta.get(String(sec.key)) || [];
  if (meta.length) libMeta.set(String(sec.key), meta);
  const fieldTypes = (firstPage.Meta && firstPage.Meta.FieldType) || libFieldTypes.get(String(sec.key)) || [];
  if (fieldTypes.length) libFieldTypes.set(String(sec.key), fieldTypes);
  const type = meta.find((t) => t.type === typeName) || meta.find((t) => t.active) || meta[0] || { title: sec.title, type: typeName };
  const sort = sortNow(type, c);
  const total = Number(firstPage.totalSize ?? firstPage.size) || 0;
  const music = sec.type === "artist";
  const mine = grid = { sec, path, q, total, loaded: new Set([0]), letters: null, view, type, meta, sort, music, adv, fieldTypes };
  if (!adv && sort.key === "titleSort" && total > 120) {
    api(`/library/sections/${sec.key}/firstCharacter`, { ...q, sort: sort.desc ? "titleSort:desc" : "titleSort" }).then((r) => { if (grid === mine) { mine.letters = mc(r).Directory || []; drawLetters(); } }).catch(() => {});
  }
  const sortTitle = ((type.Sort || []).find((s) => s.key === sort.key) || {}).title || tr("Title");
  const tb = (id, label) => `<button class="tb" data-tool="${id}">${esc(label)}${ICON.tri}</button>`;
  const ti = (id, icon, label) => `<button class="ti" data-tool="${id}" title="${esc(label)}">${icon}</button>`;
  const first1 = adv ? `<button class="tb advx" data-adv="close" title="${esc(tr("Close"))}">${ICON.xCircle}${esc(tr("Advanced Filters"))}</button>` : tb("filter", filterLabel(c));
  const tools = `<div class="tools">${first1}${meta.length > 1 ? tb("type", type.title || "") : ""}${view === "table" ? "" : tb("sort", tr("By {what}", { what: sortTitle }))}` +
    `<span class="count">${total}</span><span class="grow"></span>` +
    (total ? ti("play", ICON.play, tr("Play")) + ti("shuffle", ICON.shuffle, tr("Shuffle")) + ti("addto", ICON.addto, tr("Add to…")) + ti("more", ICON.dotsH, tr("More")) : "") + "</div>";
  const th = (k, label, cls) => `<button class="${cls}${sort.key === k ? " on" : ""}" data-sortkey="${esc(k)}">${esc(label)}${sort.key === k ? `<i class="${sort.desc ? "dn" : "up"}">${ICON.down}</i>` : ""}</button>`;
  const header = view === "table" ? `<div class="thead"><span class="st"></span>${th("titleSort", tr("Title"), "t")}${th("year", tr("Year"), "c")}${th("duration", tr("Duration"), "c")}${th("addedAt", tr("Date Added"), "c")}<span class="more"></span></div>` : "";
  const cells = new Array(total).fill(placeholder(music, view));
  (firstPage.Metadata || []).forEach((m, i) => { cells[i] = cell(m, view); });
  return { head: { ...head, view, slider: view === "grid" }, html: tools + (adv ? advPanel(mine) : "") + (total ? `${header}<div class="grid v-${view}" id="grid">${cells.join("")}</div><div class="az" id="az"></div>` : nothing()) };
}
// Folders: the library as its folders on the disk (the type picker's last entry)
const folderAt = new Map();   // library → the folders you went down, [{ key, title }]
async function folderPage(sec, head, c) {
  const trail = folderAt.get(String(sec.key)) || [];
  const here = trail.length ? trail[trail.length - 1].key : `/library/sections/${sec.key}/folder`;
  const r = mc(await api(here));
  const meta = libMeta.get(String(sec.key)) || [];
  const items = r.Metadata || [];
  const tb = (id, label) => `<button class="tb" data-tool="${id}">${esc(label)}${ICON.tri}</button>`;
  grid = { sec, path: here, q: {}, total: 0, loaded: new Set(), letters: null, view: "grid", type: meta.find((t) => t.type === "folder") || { type: "folder", title: tr("Folders") }, meta, sort: { key: "", desc: false }, folders: true };
  const tools = `<div class="tools">${meta.length > 1 ? tb("type", grid.type.title || tr("Folders")) : ""}<span class="count">${items.length}</span>` +
    `<span class="crumbs">${trail.map((t) => `<span>${esc(t.title)}</span>`).join(ICON.chev)}</span></div>`;
  const up = trail.length ? `<div class="card folder" data-folder=".."><div class="im">${ICON.left}</div><div class="t">${esc(tr("Back"))}</div></div>` : "";
  const cards = items.map((m) => (m.ratingKey && cardable(m) ? card(m)
    : m.key ? `<div class="card folder" data-folder="${esc(m.key)}" data-title="${esc(m.title || "")}"><div class="im">${ICON.folder}</div><div class="t">${esc(m.title || "")}</div></div>` : "")).join("");
  return { head: { ...head, slider: true }, html: tools + (up || cards ? `<div class="wrapgrid">${up}${cards}</div>` : nothing()) };
}
function drawLetters() {
  const az = $("az");
  if (!az || !grid || !grid.letters) return;
  let at = 0;
  az.innerHTML = grid.letters.map((d) => { const html = `<button data-idx="${at}">${esc(d.title)}</button>`; at += Number(d.size) || 0; return html; }).join("");
}
// The Library tab's toolbar. What changes the list is kept per library (and Plex user).
function regrid(change) {
  if (!grid) return;
  if (change) saveLibChoice(grid.sec.key, change);
  scrollAt.delete(location.hash); main.scrollTop = 0;
  route();
}
function toolMenu(kind, btn) {
  const g = grid;
  if (!g) return;
  const c = libChoice(g.sec.key), cur = c.filters || {};
  const r = btn.getBoundingClientRect();
  let rows = [], right = false;
  if (kind === "filter") {
    const fs = g.type.Filter || [];
    const flip = (f) => { const n = { ...cur }; if (n[f.filter]) delete n[f.filter]; else n[f.filter] = { v: "1", l: f.title }; regrid({ filters: n }); };
    rows = [{ l: tr("All"), on: !Object.keys(cur).length, do: () => regrid({ filters: {} }) },
      ...fs.filter((f) => f.filterType === "boolean").map((f) => ({ l: f.title, on: !!cur[f.filter], do: () => flip(f) })),
      ...fs.filter((f) => f.filterType !== "boolean").map((f) => ({ l: f.title, on: !!cur[f.filter], sub: async () => {
        const vals = mc(await api(f.key)).Directory || [];
        const off = cur[f.filter] ? [{ l: tr("All"), do: () => { const n = { ...cur }; delete n[f.filter]; regrid({ filters: n }); } }, { sep: true }] : [];
        return [...off, ...(vals.length > 12 ? [findRow()] : []), ...vals.slice(0, 2000).map((d) => ({ l: d.title, on: !!cur[f.filter] && String(cur[f.filter].v) === String(d.key), do: () => regrid({ filters: { ...cur, [f.filter]: { v: String(d.key), l: d.title } } }) }))];
      } })),
      ...((g.type.Field || []).length ? [{ sep: true }, { l: tr("Advanced Filters"), do: () => { const fs2 = g.type.Field; regrid({ adv: { any: false, limit: "", rules: [advRule(g, fs2.find((f) => f.key === "title") || fs2[0])] } }); } }] : [])];
  } else if (kind === "type") {
    rows = g.meta.map((t) => ({ l: t.title, on: t.type === g.type.type, do: () => { folderAt.delete(String(g.sec.key)); regrid({ type: t.type, filters: {}, sort: "", adv: null }); } }));
  } else if (kind === "sort") {
    rows = (g.type.Sort || []).map((s) => ({ l: s.title, on: s.key === g.sort.key, post: s.key === g.sort.key ? `<i class="dir ${g.sort.desc ? "dn" : "up"}">${ICON.down}</i>` : "",
      do: () => { const desc = s.key === g.sort.key ? !g.sort.desc : s.defaultDirection === "desc"; regrid({ sort: desc ? `${s.key}:desc` : s.key }); } }));
  } else if (kind === "view") {
    rows = VIEWS.map(([v, l]) => ({ l: tr(l), on: v === g.view, do: () => regrid({ view: v }) }));
    right = true;
  } else if (kind === "addto") {
    // what the list shows (as filtered) goes to a collection or a playlist; "smart" ones keep following the filters
    const uri = gridUri(g, true);
    rows = [
      ...(S.owned && !g.music ? [{ l: tr("Add to Collection"), sub: () => collectionRows(g.sec.key, uri, g.q.type) },
        { l: tr("Create Smart Collection…"), stay: true, do: () => nameBox(tr("Create Smart Collection…"), (title) => makeSmart("collection", g, title)) }, { sep: true }] : []),
      { l: tr("Add to Playlist"), sub: () => playlistRows({ type: g.music ? "track" : "movie" }, uri) },
      { l: tr("Create Smart Playlist…"), stay: true, do: () => nameBox(tr("Create Smart Playlist…"), (title) => makeSmart("playlist", g, title)) },
    ];
    right = true;
  } else if (kind === "more") {
    rows = [{ l: tr("Play Next"), do: () => viewQueue(true) }, { l: tr("Add to Queue"), do: () => viewQueue(false) }];
    right = true;
  }
  openMenu(rows, right ? r.right : r.left, r.bottom + 4, { right });
  menuFrom = btn;
}
// What the Library tab lists, as an address the server understands (for a playlist or collection).
function gridUri(g, smart = false) {
  const q = { ...g.q };
  if (smart) { delete q.includeCollections; delete q.includeExternalMedia; delete q.includeAdvanced; }
  return `server://${S.machineId}/com.plexapp.plugins.library${g.path}${g.path.includes("?") ? "&" : "?"}${new URLSearchParams(q)}`;
}
async function makeSmart(what, g, title) {
  const uri = gridUri(g, true);
  const r = await (what === "collection" ? desktop.tvApiSend("POST", "/library/collections", { type: g.q.type, title, smart: 1, sectionId: g.sec.key, uri })
    : desktop.tvApiSend("POST", "/playlists", { type: g.music ? "audio" : "video", title, smart: 1, uri })).catch(() => null);
  toast(r ? tr("Created {name}", { name: title }) : tr("Couldn't change this"));
  if (r) libExtra.delete(String(g.sec.key));
}
// ---- Advanced Filters, like Plex's: rules you build (a field, how it's asked, a value), all
// or any of which must hold; what each field can be asked comes from the server.
const ADV_LIST = new Set(["tag", "subtitleLanguage", "audioLanguage", "resolution"]);   // (a value picked from the server's list)
const advOps = (g, t) => ((g.fieldTypes.find((x) => x.type === t) || {}).Operator || []);
const advRule = (g, f) => ({ f: f.key, t: f.type, st: f.subType || "", op: (advOps(g, f.type)[0] || {}).key || "=", v: "", l: "" });
function advQuery(adv) {
  const parts = adv.rules.filter((r) => r.f && r.op && (r.t === "boolean" || String(r.v ?? "") !== "")).map((r) => {
    let v = r.t === "boolean" ? "1" : String(r.v);
    if (r.st === "duration") v = String(Math.round(Number(v) * 60000)); else if (r.st === "fileSize") v = String(Math.round(Number(v) * 1048576));
    return `${encodeURIComponent(r.f + String(r.op).slice(0, -1))}=${encodeURIComponent(v)}`;   // (title=x, title!=x, year>>=2000 …)
  });
  if (!parts.length) return Number(adv.limit) > 0 ? `limit=${Number(adv.limit)}` : "";
  return (adv.any && parts.length > 1 ? `push=1&${parts.join("&or=1&")}&pop=1` : parts.join("&")) + (Number(adv.limit) > 0 ? `&limit=${Number(adv.limit)}` : "");
}
function advPanel(g) {
  const adv = g.adv, fields = g.type.Field || [];
  const opt = (v, l, on) => `<option value="${esc(v)}"${on ? " selected" : ""}>${esc(l)}</option>`;
  const val = (r) => {
    if (r.t === "boolean") return "";
    if (ADV_LIST.has(r.t)) return `<select data-adv="v" data-load="${esc(r.f)}">${opt(r.v ?? "", r.v !== "" && r.v != null ? r.l || r.v : "", true)}</select>`;
    if (r.t === "date") return `<input data-adv="v" type="date" value="${esc(r.v || "")}">`;
    if (r.t === "integer") return `<input data-adv="v" type="number" value="${esc(r.v ?? "")}" placeholder="${esc(r.st === "duration" ? tr("minutes") : r.st === "fileSize" ? "MB" : "")}">`;
    return `<input data-adv="v" type="text" value="${esc(r.v || "")}">`;
  };
  return `<div class="adv"><div class="ar"><select data-adv="any">${opt("0", tr("Match all of the following"), !adv.any)}${opt("1", tr("Match any of the following"), !!adv.any)}</select>` +
    `<button class="ab" data-adv="add" title="${esc(tr("Add Rule"))}">+</button></div>` +
    adv.rules.map((r, i) => `<div class="arow" data-i="${i}"><select data-adv="f">${fields.map((f) => opt(f.key, f.title, f.key === r.f)).join("")}</select>` +
      `<select data-adv="op">${advOps(g, r.t).map((o) => opt(o.key, o.title, o.key === r.op)).join("")}</select>${val(r)}<button class="ab" data-adv="del" title="${esc(tr("Remove Rule"))}">−</button></div>`).join("") +
    `<div class="ar"><span class="lim">${esc(tr("Limit to"))}</span><input data-adv="limit" type="number" min="0" value="${esc(adv.limit || "")}"><span class="grow"></span>` +
    `<button class="btn primary" data-adv="save">${esc(tr("Save As…"))}${ICON.tri}</button></div></div>`;
}
// (the values a field can take — genres, people, languages… — come from the server, once each)
const advValues = new Map();
async function loadAdvValues() {
  const g = grid;
  if (!g || !g.adv) return;
  for (const sel of main.querySelectorAll(".adv select[data-load]")) {
    const id = `${g.sec.key}:${g.q.type}:${sel.dataset.load}`;
    let list = advValues.get(id);
    if (!list) {
      list = await api(`/library/sections/${g.sec.key}/${sel.dataset.load}`, { type: g.q.type }).then((r) => mc(r).Directory || [], () => []);
      if (list.length) advValues.set(id, list);
    }
    if (grid !== g || !sel.isConnected) return;
    const cur = sel.value;
    sel.innerHTML = `<option value=""></option>` + list.slice(0, 5000).map((d) => `<option value="${esc(d.key)}"${String(d.key) === cur ? " selected" : ""}>${esc(d.title)}</option>`).join("");
  }
}
const advCopy = (g) => ({ any: !!g.adv.any, limit: g.adv.limit || "", rules: g.adv.rules.map((r) => ({ ...r })) });
function advClick(btn) {
  const g = grid, kind = btn.dataset.adv;
  if (kind === "close") { regrid({ adv: null }); return; }
  if (!g.adv) return;
  const adv = advCopy(g), fields = g.type.Field || [];
  if (kind === "add" && fields.length) { adv.rules.push(advRule(g, fields.find((f) => f.key === "title") || fields[0])); regrid({ adv }); }
  else if (kind === "del") {
    adv.rules.splice(Number(btn.closest(".arow").dataset.i), 1);
    regrid({ adv: adv.rules.length ? adv : null });
  } else if (kind === "save") {
    const r = btn.getBoundingClientRect();
    openMenu([...(S.owned && !g.music ? [{ l: tr("Smart Collection…"), stay: true, do: () => nameBox(tr("Smart Collection…"), (title) => makeSmart("collection", g, title)) }] : []),
      { l: tr("Smart Playlist…"), stay: true, do: () => nameBox(tr("Smart Playlist…"), (title) => makeSmart("playlist", g, title)) }], r.right, r.bottom + 4, { right: true });
    menuFrom = btn;
  }
}
main.addEventListener("change", (e) => {
  const el = e.target.closest("select[data-adv], input[data-adv]");
  if (!el || !grid || !grid.adv) return;
  const g = grid, adv = advCopy(g), rowEl = el.closest(".arow"), r = rowEl ? adv.rules[Number(rowEl.dataset.i)] : null, kind = el.dataset.adv;
  if (kind === "any") adv.any = el.value === "1";
  else if (kind === "limit") adv.limit = Math.max(0, Math.floor(Number(el.value) || 0)) || "";
  else if (r && kind === "f") { const f = (g.type.Field || []).find((x) => x.key === el.value); if (!f) return; Object.assign(r, advRule(g, f)); }
  else if (r && kind === "op") r.op = el.value;
  else if (r && kind === "v") { r.v = el.value; r.l = el.tagName === "SELECT" ? ((el.selectedOptions[0] || {}).textContent || "") : ""; }
  else return;
  regrid({ adv });
});
// Play / Shuffle of what the Library tab lists (as filtered and sorted): its first titles, in a row.
async function viewItems(shuffle) {
  const g = grid;
  return mc(await api(g.path, { ...g.q, ...(shuffle ? { sort: "random" } : {}), "X-Plex-Container-Start": 0, "X-Plex-Container-Size": 40 })).Metadata || [];
}
async function viewVideos(shuffle, max = 100) {
  const out = [];
  for (const m of await viewItems(shuffle)) { if (out.length >= max) break; out.push(...(await videosOf([m]))); }
  return out.slice(0, max);
}
async function viewPlay(shuffle) {
  const g = grid;
  if (!g) return;
  try {
    if (g.music) {
      const tracks = [];
      for (const m of await viewItems(shuffle)) {
        if (tracks.length >= 300) break;
        if (m.type === "track") tracks.push(m);
        else if (m.type === "album" || m.type === "artist") tracks.push(...(mc(await api(`/library/metadata/${m.ratingKey}/${m.type === "artist" ? "allLeaves" : "children"}`)).Metadata || []));
      }
      if (!tracks.length) toast(tr("Nothing to play here")); else Music.play(tracks, 0, { shuffle });
      return;
    }
    playRow(await viewVideos(shuffle), { shuffle, fromFirst: true });
  } catch { toast(tr("Couldn't reach the server")); }
}
async function viewQueue(front) {
  try {
    const vids = await viewVideos(false);
    if (!vids.length) return toast(tr("Nothing to play here"));
    const n = PlayQueue.add(vids.map((e) => e.ratingKey), front);
    toast(front ? tr("Plays next, after the video you start") : tr("Added to the queue ({n})", { n }));
  } catch { toast(tr("Couldn't reach the server")); }
}
// The list's titles load as they come into view (a library can hold thousands).
let gridTimer = null;
function gridVisible() {
  const g = $("grid");
  if (!g || !grid || !grid.total) return;
  const firstCell = g.firstElementChild;
  if (!firstCell) return;
  const cs = getComputedStyle(g);
  const cols = Math.max(1, cs.gridTemplateColumns.split(" ").length);
  const rowH = firstCell.getBoundingClientRect().height + (parseFloat(cs.rowGap) || 0);
  const top = main.scrollTop - g.offsetTop, from = Math.max(0, Math.floor(top / rowH) - 2), to = Math.ceil((top + main.clientHeight) / rowH) + 3;
  const a = Math.floor(from * cols / PAGE), b = Math.floor(Math.min(grid.total - 1, to * cols) / PAGE);
  for (let p = a; p <= b; p++) loadGridPage(p);
}
async function loadGridPage(p) {
  const mine = grid;
  if (!mine || mine.loaded.has(p)) return;
  mine.loaded.add(p);
  try {
    const r = mc(await api(mine.path, { ...mine.q, "X-Plex-Container-Start": p * PAGE, "X-Plex-Container-Size": PAGE }));
    const g = $("grid");
    if (grid !== mine || !g) return;
    (r.Metadata || []).forEach((m, i) => {
      const el = g.children[p * PAGE + i];
      if (el) el.outerHTML = cell(m, mine.view);
    });
  } catch { mine.loaded.delete(p); }
}

// ---- a person (an actor, a director): who they are and their movies and shows --------------------
// Plex's own card leads to that library filtered by them; here it is their page: the photo, when
// and where they were born and the biography (Plex's online metadata), then their movies and
// shows from all your movie and TV libraries, newest first.
const people = new Map();   // a person's id → their photo, as a title's cast gave it
const PERSON_KINDS = ["actor", "director", "writer", "producer"];
const personHash = (kind, r) => `#/person/${kind}/${r.id}/${r.tagKey || "-"}/${encodeURIComponent(r.tag || "")}`;
async function personPage(kind, id, tagKey, name) {
  if (!PERSON_KINDS.includes(kind) || !/^\d+$/.test(String(id))) return { head: { title: "" }, html: nothing() };
  const libs = sections.filter((s) => s.type === "movie" || s.type === "show");
  const [found, bio] = await Promise.all([
    Promise.all(libs.map((s) => api(`/library/sections/${s.key}/all`, { [kind]: id }).then((r) => mc(r).Metadata || [], () => null))),
    /^[0-9a-f]{20,}$/.test(tagKey || "") ? desktop.tvProvider(`https://discover.provider.plex.tv/library/people/${tagKey}`).then((r) => (mc(r).Metadata || [])[0] || null, () => null) : null,
  ]);
  if (libs.length && found.every((x) => x === null)) throw new Error("no libraries");
  const seen = new Set();   // (the same title in two libraries: once)
  const all = found.flat().filter((m) => m && cardable(m) && !seen.has(m.guid || m.ratingKey) && seen.add(m.guid || m.ratingKey))
    .sort((a, b) => (Number(b.year) || 0) - (Number(a.year) || 0) || String(a.title).localeCompare(String(b.title)));
  const movies = all.filter((m) => m.type === "movie"), shows = all.filter((m) => m.type === "show");
  const born = bio && bio.bornAt ? longDate(String(bio.bornAt).slice(0, 10)) : "";
  const photo = people.get(String(id)) || (bio && bio.thumb) || "";
  const by = kind === "director";
  const group = (list, title) => (list.length ? `<section class="hub pgroup"><div class="hh"><h2>${esc(title)}</h2></div><div class="wrapgrid">${list.map((m) => card(m)).join("")}</div></section>` : "");
  return { head: { title: name, sub: tr(by ? "Director" : kind === "writer" ? "Writer" : kind === "producer" ? "Producer" : "Actor"), slider: true },
    html: `<div class="item"><div class="detail"><div class="pcol"><div class="poster"${bg(img(photo, 500, 750))}></div></div><div class="info"><h1>${esc(name)}</h1>` +
      (born ? `<div class="line"><span>${esc(bio.birthPlace ? tr("Born {date} in {place}", { date: born, place: bio.birthPlace }) : tr("Born {date}", { date: born }))}</span></div>` : "") +
      `<div class="line">${movies.length ? `<span>${esc(count(movies.length, N_("1 movie"), N_("{n} movies")))}</span>` : ""}${shows.length ? `<span>${esc(count(shows.length, N_("1 show"), N_("{n} shows")))}</span>` : ""}</div>` +
      `<div class="bio">${summaryHtml((bio && bio.summary) || "")}</div></div></div>` +
      (all.length ? group(movies, tr(by ? "Movies directed by {name}" : "Movies with {name}", { name })) + group(shows, tr(by ? "TV shows directed by {name}" : "TV shows with {name}", { name }))
        : stateHtml(`<b>${esc(tr("{title} — nothing here", { title: name }))}</b>`)) + "</div>" };
}

// ---- collections and playlists ----------------------------------------------------------------
const kindCount = (n, subtype) => (subtype === "movie" ? count(n, N_("1 Movie"), N_("{n} Movies")) : subtype === "show" ? count(n, N_("1 Show"), N_("{n} Shows")) : count(n, N_("1 Item"), N_("{n} Items")));
async function collectionPage(key) {
  const [m, kids] = await Promise.all([
    api(`/library/collections/${key}`).then(first),
    api(`/library/collections/${key}/children`, { excludeAllLeaves: 1 }).then((r) => mc(r).Metadata || []),
  ]);
  if (!m) return { html: nothing() };
  const c = { ...m, type: "collection" };
  known.set(String(c.ratingKey), c);
  pageItem = c;
  const sec = sections.find((s) => String(s.key) === String(m.librarySectionID));
  const years = m.minYear && m.maxYear ? (String(m.minYear) === String(m.maxYear) ? String(m.minYear) : `${m.minYear} — ${m.maxYear}`) : "";
  const line = [m.contentRating ? `<span class="tag">${esc(m.contentRating)}</span>` : "", years ? `<span>${esc(years)}</span>` : ""].join("");
  const acts = `<div class="acts"><button class="playbtn" data-playkey="${esc(m.ratingKey)}" data-type="collection">${ICON.play}${esc(tr("Play"))}</button>` +
    `<button class="ib" data-playkey="${esc(m.ratingKey)}" data-type="collection" data-shuffle="1" title="${esc(tr("Shuffle"))}">${ICON.shuffle}</button>` +
    (S.owned ? `<button class="ib" data-editcol="${esc(m.ratingKey)}" title="${esc(tr("Edit"))}">${ICON.pencil}</button>` : "") +
    `<button class="ib dots" data-moreof="${esc(m.ratingKey)}" title="${esc(tr("More Actions"))}">${ICON.dotsH}</button></div>`;
  const cards = kids.filter(cardable);
  return { head: { ...libHead(sec, m), bgToggle: true }, html: `<div class="hero"${bg(img(m.art, 1600, 900))}></div><div class="item"><div class="detail"><div class="pcol"><div class="poster"${bg(img(m.thumb, 500, 750))}></div></div>` +
    `<div class="info"><h1>${esc(m.title)}</h1>${line ? `<div class="line">${line}</div>` : ""}<div class="rates">${starsHtml(c)}</div>${acts}${summaryHtml(m.summary)}</div></div>` +
    `<section class="hub"><div class="hh"><h2>${esc(kindCount(m.childCount ?? cards.length, m.subtype))}</h2></div><div class="wrapgrid">${cards.map((k) => card(k)).join("")}</div></section></div>` };
}
async function playlistsPage() {
  const lists = (mc(await api("/playlists")).Metadata || []).filter((p) => p.playlistType === "video" || p.playlistType === "audio").map((p) => ({ ...p, type: "playlist" }));
  return { head: { title: tr("Playlists"), sub: S.serverName || "" }, html: lists.length ? `<div class="wrapgrid" style="padding-top:8px">${lists.map((m) => card(m)).join("")}</div>` : nothing() };
}
// A playlist, as Plex lists it: its picture and name, then a numbered row per video (its
// thumbnail, what it is, how long); Play / Shuffle / Edit / ⋮ stand in the bar above.
async function playlistPage(key) {
  const [m, items] = await Promise.all([
    api(`/playlists/${key}`).then(first),
    api(`/playlists/${key}/items`, { includeExternalMedia: 1 }).then((r) => mc(r).Metadata || []),
  ]);
  if (!m) return { html: nothing() };
  const pl = { ...m, type: "playlist" };
  known.set(String(pl.ratingKey), pl);
  pageItem = pl;
  const audio = m.playlistType === "audio";
  const row = (x, i) => {
    known.set(String(x.ratingKey), x);
    const ep = x.type === "episode";
    return `<div class="card plrow" data-key="${esc(x.ratingKey)}" data-type="${esc(x.type)}"><span class="n">${i + 1}</span>` +
      `<div class="im"${bg(img(ep ? x.thumb || x.grandparentArt : x.art || x.thumb, 256, 144))}>${progress(x)}<div class="ov"><button class="play" data-play="1" title="${esc(tr("Play"))}">${ICON.play}</button></div></div>` +
      `<div class="lx"><div class="t">${esc(ep ? x.grandparentTitle || x.title : x.title || "")}</div><div class="s">${esc(ep ? `S${x.parentIndex ?? "?"} · E${x.index ?? "?"} — ${x.title || ""}` : x.year || "")}</div></div>` +
      `<span class="d">${esc(fmtTime(x.duration))}</span><button class="more" data-more="1" title="${esc(tr("More Actions"))}">${ICON.dots}</button>` +
      (!Number(m.smart) && x.playlistItemID ? `<button class="rm" data-plremove="${esc(x.playlistItemID)}" data-pl="${esc(m.ratingKey)}" title="${esc(tr("Remove"))}">${ICON.minusCircle}</button>` : "") + "</div>";
  };
  const n = m.leafCount ?? items.length;
  const tools = `<button class="nb fillic" data-playkey="${esc(m.ratingKey)}" data-type="playlist" title="${esc(tr("Play"))}">${ICON.play}</button>` +
    `<button class="nb" data-playkey="${esc(m.ratingKey)}" data-type="playlist" data-shuffle="1" title="${esc(tr("Shuffle"))}">${ICON.shuffle}</button>` +
    `<button class="nb" data-web="hash" data-hash="#!/server/${esc(S.machineId)}/playlist?key=${encodeURIComponent(`/playlists/${m.ratingKey}`)}" title="${esc(tr("Edit"))}">${ICON.pencil}</button>` +
    `<button class="nb fillic" data-moreof="${esc(m.ratingKey)}" title="${esc(tr("More Actions"))}">${ICON.dots}</button>`;
  return { head: { title: tr("Playlists"), go: "#/playlists", sub: S.serverName || "", crumb: m.title, extra: tools, slider: false }, tracks: audio ? items : [],
    html: `<div class="item"><div class="detail pl"><div class="pcol sq"><div class="poster"${bg(img(m.composite || m.thumb, 484, 484))}></div></div>` +
      `<div class="info"><h1>${esc(m.title)}</h1>${summaryHtml(m.summary)}</div></div>` +
      `<div class="plh"><b>${esc(audio ? count(n, N_("1 Track"), N_("{n} Tracks")) : count(n, N_("1 Video"), N_("{n} Videos")))}</b><span class="grow"></span><span>${esc(fmtDuration(m.duration))}</span></div>` +
      (audio ? tracksHtml(items, { artist: true }) : `<div class="pllist">${items.filter(cardable).map(row).join("")}</div>`) + "</div>" };
}

// ---- a title's page, as Plex lays it out -----------------------------------------------------------
// Poster left (what's watched under it); beside it the name, its line of facts, the ratings
// with your own stars, Play and the round of buttons, the summary, and for a film or episode
// its video, sound and subtitles (the last two change here). Under that the rows: seasons or
// episodes, Cast & Crew, and what the server relates to it.
const tags = (list, n = 4) => (list || []).slice(0, n).map((t) => t.tag).filter(Boolean).join(", ");
const libHead = (sec, m) => ({ lib: sec ? String(sec.key) : "", actions: sec ? String(sec.key) : "", title: (sec && sec.title) || (m && m.librarySectionTitle) || "", sub: S.serverName || "", go: sec ? `#/lib/${sec.key}/${libChoice(sec.key).tab || "rec"}` : "" });
const isSeen = (m) => (m.type === "show" || m.type === "season" ? (Number(m.leafCount) || 0) > 0 && (Number(m.viewedLeafCount) || 0) >= (Number(m.leafCount) || 0) : !!m.viewCount && !m.viewOffset);
function streamsOf(m) {
  const part = m.Media && m.Media[0] && m.Media[0].Part && m.Media[0].Part[0];
  const st = (part && part.Stream) || [];
  const pick = (type) => st.filter((s) => s.streamType === type);
  return { part, media: m.Media && m.Media[0], video: pick(1), audio: pick(2), subs: pick(3) };
}
const longDate = (d) => {
  const p = String(d || "").split("-").map(Number);
  if (p.length < 3 || p.some((x) => !isFinite(x))) return d || "";
  try { return new Date(p[0], p[1] - 1, p[2]).toLocaleDateString(document.documentElement.lang || undefined, { year: "numeric", month: "long", day: "numeric" }); } catch { return d || ""; }
};
// The ratings the server holds for a title (Rating: where it's from, its value out of ten), each
// with a small mark of my own for its source, then your own rating as five stars.
const RMARK = {
  imdb: '<i class="rk imdb">IMDb</i>',
  tmdb: '<i class="rk tmdb">TMDB</i>',
  ripe: '<svg viewBox="0 0 24 24"><circle cx="12" cy="13.5" r="8" fill="#fa320a"/><path d="M12 7.5C10.6 5 8 4.4 6.2 5.2c1.8.5 2.9 1.5 3.3 2.9zM12 7.5c.7-2.2 2.7-3.4 5-3.1-1.1.9-1.8 2-2 3.4z" fill="#00912d"/></svg>',
  rotten: '<svg viewBox="0 0 24 24"><path d="M12 3.5l2 4.3 4.4-2-1.7 4.5 4.3 1.9-4.4 1.8 1.8 4.5-4.5-1.9-1.9 4.4-1.9-4.4-4.5 1.9 1.8-4.5-4.4-1.8 4.3-1.9-1.7-4.5 4.4 2z" fill="#0ac855"/></svg>',
  upright: '<svg viewBox="0 0 24 24"><path d="M6.5 9.5h11l-1.5 11h-8z" fill="#fa320a"/><path d="M10 9.5l.6 11M14 9.5l-.6 11" stroke="#fff" stroke-width="1.2" fill="none"/><circle cx="8.5" cy="7" r="2.6" fill="#ffd53e"/><circle cx="12" cy="5.8" r="2.8" fill="#ffd53e"/><circle cx="15.5" cy="7" r="2.6" fill="#ffd53e"/></svg>',
  spilled: '<svg viewBox="0 0 24 24"><path d="M4 9.5l10.5-3.3 2 10.9-7.8 2.4z" fill="#04a53c"/><circle cx="17.5" cy="16.5" r="2.2" fill="#04a53c"/><circle cx="20" cy="19.5" r="1.6" fill="#04a53c"/><circle cx="15.5" cy="20" r="1.5" fill="#04a53c"/></svg>',
  star: '<svg viewBox="0 0 24 24"><path d="m12 3.800 2.500 5.300 5.800.7-4.300 4 1.100 5.700-5.100-2.800-5.100 2.800L8 13.800l-4.300-4 5.800-.7z"/></svg>',
};
function ratingsHtml(m) {
  let list = (m.Rating || []).map((r) => ({ image: String(r.image || ""), value: Number(r.value), type: String(r.type || "") }));
  if (!list.length) {
    if (m.rating != null) list.push({ image: String(m.ratingImage || ""), value: Number(m.rating), type: "critic" });
    if (m.audienceRating != null) list.push({ image: String(m.audienceRatingImage || ""), value: Number(m.audienceRating), type: "audience" });
  }
  return list.filter((r) => isFinite(r.value)).map((r) => {
    const im = r.image, pct = `${Math.round(r.value * 10)}%`, who = r.type === "critic" ? tr("Critics") : tr("Audience");
    if (/^imdb:/.test(im)) return `<span class="rt" title="IMDb ${esc(r.value.toFixed(1))}">${RMARK.imdb}${esc(r.value.toFixed(1))}</span>`;
    if (/^themoviedb:/.test(im)) return `<span class="rt" title="TMDB ${esc(pct)}">${RMARK.tmdb}${esc(pct)}</span>`;
    if (/^rottentomatoes:/.test(im)) {
      const kind = im.split(".").pop();   // (ripe / rotten for critics, upright / spilled for the audience)
      const mark = kind === "ripe" || kind === "fresh" ? RMARK.ripe : kind === "rotten" ? RMARK.rotten : kind === "spilled" ? RMARK.spilled : RMARK.upright;
      return `<span class="rt" title="Rotten Tomatoes — ${esc(who)} ${esc(pct)}">${mark}${esc(pct)}</span>`;
    }
    return `<span class="rt plain" title="${esc(who)}">${RMARK.star}${esc(r.value.toFixed(1))}</span>`;
  }).join("");
}
const starsOf = (m) => Math.round((Number(m.userRating) || 0) / 2);
const starsHtml = (m) => `<span class="stars" data-ratekey="${esc(m.ratingKey)}">${[1, 2, 3, 4, 5].map((i) => `<button data-rate="${i}" class="${i <= starsOf(m) ? "on" : ""}" title="${esc(tr("Your rating: {n} of 5", { n: i }))}">${RMARK.star}</button>`).join("")}</span>`;
// Your own rating: a star sets it, the same star again takes it away.
async function rate(m, stars) {
  const v = stars === starsOf(m) ? -1 : stars * 2;
  const ok = await desktop.tvApiSend("PUT", "/:/rate", { key: m.ratingKey, identifier: "com.plexapp.plugins.library", rating: v }).then(() => true, () => false);
  if (!ok) return toast(tr("Couldn't change this"));
  m.userRating = v < 0 ? 0 : v;
  for (const el of document.querySelectorAll(`.stars[data-ratekey="${CSS.escape(String(m.ratingKey))}"]`)) el.outerHTML = starsHtml(m);
}
// A track's name as Plex writes it: "English (DTS 5.1)", "English (ASS)".
const streamName = (s) => { const n = s.displayTitle || s.title || s.language || "?"; return s.streamType === 3 && !/\(/.test(n) && s.codec ? `${n} (${String(s.codec).toUpperCase()})` : n; };
// Audio / Subtitles on a title's page: which track plays (kept on the server, per file, like Plex).
function streamMenu(m, kind, btn) {
  const st = streamsOf(m);
  if (!st.part) return;
  const list = kind === "audio" ? st.audio : st.subs;
  const set = async (id) => {
    const ok = await desktop.tvApiSend("PUT", `/library/parts/${st.part.id}`, { [kind === "audio" ? "audioStreamID" : "subtitleStreamID"]: id, allParts: 1 }).then(() => true, () => false);
    if (!ok) return toast(tr("Couldn't change this"));
    route({ keepScroll: true });
  };
  const rows = [...(kind === "sub" ? [{ l: tr("Off"), on: !list.some((s) => s.selected), do: () => set(0) }] : []),
    ...list.map((s) => ({ l: streamName(s), post: kind === "audio" && s.title && s.title !== s.displayTitle ? `<small>${esc(s.title)}</small>` : "", on: !!s.selected, do: () => set(s.id) })),
    ...(kind === "sub" ? [{ sep: true }, { l: tr("Search…"), do: () => subSearchBox(m) }, ...(S.owned ? [{ l: tr("Upload…"), do: () => uploadSubtitle(m) }] : [])] : [])];
  const r = btn.getBoundingClientRect();
  openMenu(rows, r.left, r.bottom + 4);
  menuFrom = btn;
}
// Subtitles → Search…: your server looks them up (OpenSubtitles and the other providers set up
// on it) in the language you pick, optionally by another title; the one you click is downloaded
// next to the video and chosen.
const SUB_LANGS = [["en", "English"], ["sv", "Svenska"], ["da", "Dansk"], ["no", "Norsk"], ["fi", "Suomeksi"], ["de", "Deutsch"], ["fr", "Français"], ["es", "Español"], ["it", "Italiano"],
  ["pt", "Português"], ["pt-BR", "Português Brasileiro"], ["nl", "Nederlands"], ["pl", "Polski"], ["cs", "Čeština"], ["sk", "Slovenčina"], ["hu", "Magyar"], ["ro", "Română"], ["hr", "Hrvatski"],
  ["sr", "српски језик"], ["bg", "български език"], ["el", "Ελληνικά"], ["tr", "Türkçe"], ["ru", "русский язык"], ["uk", "українська"], ["et", "Eesti"], ["lv", "Latviešu valoda"],
  ["lt", "Lietuvių kalba"], ["is", "Íslenska"], ["he", "עברית"], ["ar", "العربية"], ["fa", "فارسی"], ["hi", "हिन्दी"], ["th", "ไทย"], ["vi", "Tiếng Việt"], ["id", "Bahasa Indonesia"],
  ["ms", "Bahasa Melayu"], ["ko", "한국어"], ["zh", "中文"], ["ja", "日本語"]];
let subToken = 0;
function subSearchBox(m) {
  const st = streamsOf(m);
  let lang = "en";
  try { lang = localStorage.getItem("ppd-pc-sublang") || "en"; } catch {}
  const file = st.part && st.part.file ? String(st.part.file).split(/[\\/]/).pop() : m.title || "";
  closeInfo();
  $("info").hidden = false;
  $("info").innerHTML = `<div class="box subs"><div class="bh"><span>${esc(tr("Subtitles"))}</span><span class="grow"></span><button class="nb" data-closeinfo="1">×</button></div>` +
    `<div class="bb"><div class="subq"><select id="subLang">${SUB_LANGS.map(([c, n]) => `<option value="${c}"${c === lang ? " selected" : ""}>${esc(n)}</option>`).join("")}</select>` +
    `<input id="subTitle" type="text" placeholder="${esc(file)}"></div><div id="subList"></div></div></div>`;
  const list = $("subList");
  let found = [];
  const run = async () => {
    const my = ++subToken;
    list.innerHTML = stateHtml('<div class="spin"></div>', "small");
    const q = { language: $("subLang").value, hearingImpaired: 0, forced: 0 };
    if ($("subTitle").value.trim()) q.title = $("subTitle").value.trim();
    const r = await api(`/library/metadata/${m.ratingKey}/subtitles`, q).then((x) => mc(x).Stream || [], () => null);
    if (my !== subToken || !list.isConnected) return;
    found = (r || []).slice().sort((a, b) => (b.perfectMatch ? 1 : 0) - (a.perfectMatch ? 1 : 0) || (Number(b.score) || 0) - (Number(a.score) || 0)).slice(0, 60);
    list.innerHTML = !r ? stateHtml(esc(tr("Couldn't reach the server")), "small") : !found.length ? stateHtml(esc(tr("Nothing found")), "small")
      : found.map((s, i) => `<button class="subrow" data-subi="${i}"><span class="lx"><b>${esc(s.title || s.displayTitle || "")}</b>` +
        `<small>${esc([`${s.displayTitle || s.language || ""} (${[String(s.codec || "srt").toUpperCase(), s.providerTitle].filter(Boolean).join(" ")})`, s.perfectMatch ? tr("Perfect match") : "", s.hearingImpaired ? "SDH" : "", s.downloaded ? tr("Downloaded") : ""].filter(Boolean).join(" · "))}</small></span>` +
        `<i>${esc(s.score != null ? String(s.score) : "")}</i></button>`).join("");
  };
  $("subLang").addEventListener("change", () => { try { localStorage.setItem("ppd-pc-sublang", $("subLang").value); } catch {} run(); });
  $("subTitle").addEventListener("keydown", (e) => { if (e.key === "Enter") run(); });
  $("subTitle").addEventListener("change", run);
  list.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-subi]"), s = b && found[Number(b.dataset.subi)];
    if (!s) return;
    const my = ++subToken, had = new Set(st.subs.map((x) => String(x.id)));
    list.innerHTML = stateHtml(`<div class="spin"></div><div>${esc(tr("Downloading…"))}</div>`, "small");
    const ok = await desktop.tvApiSend("PUT", `/library/metadata/${m.ratingKey}/subtitles`, { key: s.key, codec: s.codec || "srt", language: s.languageCode || s.languageTag || s.language || "",
      hearingImpaired: s.hearingImpaired ? 1 : 0, forced: s.forced ? 1 : 0, providerTitle: s.providerTitle || "" }).then(() => true, () => false);
    // the server fetches it in the background: look for the new subtitle a few times, then pick it
    for (let i = 0; ok && i < 15; i++) {
      await new Promise((r) => setTimeout(r, 1500));
      if (my !== subToken || !list.isConnected) return;
      const now = (mc(await api(`/library/metadata/${m.ratingKey}`).catch(() => null)).Metadata || [])[0];
      const fresh = now && streamsOf(now).subs.find((x) => !had.has(String(x.id)));
      if (fresh) {
        if (st.part) await desktop.tvApiSend("PUT", `/library/parts/${st.part.id}`, { subtitleStreamID: fresh.id, allParts: 1 }).catch(() => {});
        closeInfo();
        toast(tr("Subtitles added"));
        route({ keepScroll: true });
        return;
      }
    }
    if (my === subToken && list.isConnected) list.innerHTML = stateHtml(esc(ok ? tr("It didn't arrive, try another one") : tr("Couldn't download it")), "small");
  });
  run();
}
// Subtitles → Upload…: a subtitle file of yours goes to the server, next to the video.
async function uploadSubtitle(m) {
  const r = await desktop.pcUploadSubtitle(String(m.ratingKey)).catch(() => "fail");
  if (r === "cancel") return;
  if (r !== "ok") return toast(r === "big" ? tr("That file is too big for a subtitle") : tr("Unable to upload subtitle file"));
  toast(tr("Subtitles added"));
  setTimeout(() => { if (location.hash === `#/item/${m.ratingKey}`) route({ keepScroll: true }); }, 2500);
}
// The summary shows three lines; "More" opens the rest (only there when there is more).
const summaryHtml = (text) => (text ? `<div class="summary clamp">${esc(text)}</div><button class="summore" data-summore="1" hidden><span>${esc(tr("More"))}</span>${ICON.down}</button>` : "");
function fitSummary() {
  for (const s of main.querySelectorAll(".summary.clamp:not(.open)")) {
    const b = s.nextElementSibling;
    if (b && b.dataset.summore) b.hidden = s.scrollHeight <= s.clientHeight + 2;
  }
}
const epView = () => { try { return localStorage.getItem("ppd-pc-epview") === "detail" ? "detail" : "grid"; } catch { return "grid"; } };
// An episode as a row (a season's Detail View)
function epRow(k) {
  known.set(String(k.ratingKey), k);
  const facts = [tr("Episode {n}", { n: k.index ?? "?" }), k.originallyAvailableAt ? longDate(k.originallyAvailableAt) : "", fmtDuration(k.duration)].filter(Boolean).join(" · ");
  return `<div class="card lrow dt ep" data-key="${esc(k.ratingKey)}" data-type="episode"><div class="im"${bg(img(k.thumb, 374, 210))}>${badge(k)}${progress(k)}<div class="ov"><button class="play" data-play="1" title="${esc(tr("Play"))}">${ICON.play}</button></div></div>` +
    `<div class="lx"><div class="t">${esc(k.title || "")}</div><div class="s">${esc(facts)}</div><div class="sum">${esc(k.summary || "")}</div></div><button class="more" data-more="1" title="${esc(tr("More Actions"))}">${ICON.dots}</button></div>`;
}
async function itemPage(key) {
  const m = await api(`/library/metadata/${key}`, { includeOnDeck: 1, includeReviews: 1, includeChapters: 1 }).then(first);
  if (!m) return { html: nothing() };
  if (m.type === "track" && m.parentRatingKey) { history.replaceState(null, "", `#/item/${m.parentRatingKey}`); return itemPage(m.parentRatingKey); }
  if (m.type === "collection") { history.replaceState(null, "", `#/col/${m.ratingKey}`); return collectionPage(m.ratingKey); }
  known.set(String(m.ratingKey), m);
  pageItem = m;
  const sec = sections.find((s) => String(s.key) === String(m.librarySectionID));
  if (m.type === "artist" || m.type === "album") return musicPage(m, sec);
  const ep = m.type === "episode", season = m.type === "season", show = m.type === "show", movie = m.type === "movie";
  const list = (path, params) => api(path, params).then((r) => mc(r).Metadata || []).catch(() => []);
  const [kids, hubs, sibs] = await Promise.all([
    show || season ? list(`/library/metadata/${key}/children`, { excludeAllLeaves: 1 }) : [],
    movie || show ? api(`/library/metadata/${key}/related`, { includeAugmentations: 1, includeExternalMetadata: 1, includeMeta: 1 }).then((r) => mc(r).Hub || []).catch(() => []) : [],
    (season || ep) && m.parentRatingKey ? list(`/library/metadata/${m.parentRatingKey}/children`, { excludeAllLeaves: 1 }) : [],
  ]);
  // (a related row comes with its first few; the rest is behind its address)
  await Promise.all(hubs.slice(0, 6).map(async (h) => {
    if (h.more && h.key && String(h.key).startsWith("/")) { const all = await list(h.key, { "X-Plex-Container-Start": 0, "X-Plex-Container-Size": 30 }); if (all.length) h.Metadata = all; }
  }));
  const art = img(m.art || m.grandparentArt || m.parentArt, 1600, 900);
  const poster = ep ? img(m.thumb, 760, 428) : img(m.thumb || m.parentThumb || m.grandparentThumb, 500, 750);
  // the name: a season and an episode stand under their show's, as Plex has it
  const link = (k, text) => `<a data-go="#/item/${esc(k)}">${esc(text)}</a>`;
  const h1 = ep ? link(m.grandparentRatingKey, m.grandparentTitle || "") : season ? link(m.parentRatingKey, m.parentTitle || "") : esc(m.title);
  const sub2 = ep || season ? `<div class="sub2">${esc(m.title || "")}</div>` : "";
  const dirs = movie ? (m.Director || []).slice(0, 2) : [];
  const by = dirs.length ? `<div class="by">${esc(tr("Directed by {name}", { name: "\u0001" })).replace("\u0001", dirs.map((d) => lk(d.tag || "", d.id ? personHash("director", d) : "")).join(", "))}</div>` : "";
  const leaves = Number(m.leafCount) || 0, seen = Number(m.viewedLeafCount) || 0;
  const genres = (m.Genre || []).map((g) => g.tag).filter(Boolean);
  const span = (x) => (x ? (String(x).startsWith("<") ? x : `<span>${esc(x)}</span>`) : "");
  const where = ep ? `<div class="line">${m.parentRatingKey ? link(m.parentRatingKey, m.parentIndex != null ? tr("Season {n}", { n: m.parentIndex }) : m.parentTitle || "") : ""}<span>${esc(m.index != null ? tr("Episode {n}", { n: m.index }) : "")}</span></div>` : "";
  const line = season ? "" : [
    m.contentRating ? `<span class="tag">${esc(m.contentRating)}</span>` : "",
    span(ep ? longDate(m.originallyAvailableAt) : m.year),
    span(LEAF.has(m.type) ? fmtDuration(m.duration) : ""),
    span(genres.length > 3 ? tr("{list}, and more", { list: genres.slice(0, 2).join(", ") }) : genres.join(", ")),
  ].join("");
  // under the poster, like Plex: watched, how much is left, or what's next
  const deck = m.OnDeck && m.OnDeck.Metadata ? (Array.isArray(m.OnDeck.Metadata) ? m.OnDeck.Metadata[0] : m.OnDeck.Metadata) : null;
  const under = isSeen(m) ? `${ICON.check}<span>${esc(tr("Watched"))}</span>`
    : m.viewOffset && m.duration ? `<span>${esc(tr("{time} left", { time: fmtDuration(m.duration - m.viewOffset) }))}</span>`
      : deck ? `<span>${esc(tr("On Deck"))} — S${esc(deck.parentIndex ?? "?")} · E${esc(deck.index ?? "?")}</span>` : "";
  const partly = seen > 0 && seen < leaves;
  const playText = show || season ? ((deck && deck.viewOffset) || kids.some((k) => k.viewOffset) ? tr("Resume") : partly ? tr("Next Episode") : tr("Play")) : m.viewOffset ? tr("Resume") : tr("Play");
  const acts = `<div class="acts"><button class="playbtn" data-playkey="${esc(m.ratingKey)}" data-type="${esc(m.type)}">${ICON.play}${esc(playText)}</button>` +
    `<button class="ib${isSeen(m) ? " on" : ""}" data-watch="${esc(m.ratingKey)}" title="${esc(isSeen(m) ? tr("Mark as Unwatched") : tr("Mark as Watched"))}">${ICON.checkCircle}</button>` +
    (S.owned ? `<button class="ib" data-editkey="${esc(m.ratingKey)}" title="${esc(tr("Edit"))}">${ICON.pencil}</button>` : "") +
    `<button class="ib" data-sharekey="${esc(m.ratingKey)}" title="${esc(tr("Share…"))}">${ICON.share}</button>` +
    `<button class="ib dots" data-moreof="${esc(m.ratingKey)}" title="${esc(tr("More Actions"))}">${ICON.dotsH}</button></div>`;
  // a film's or an episode's file: its video, and the sound and subtitles that play (pickers)
  const st = streamsOf(m);
  const media = st.media;
  const res = media && media.videoResolution ? (/^\d+$/.test(media.videoResolution) ? `${media.videoResolution}p` : String(media.videoResolution).toUpperCase()) : "";
  const vcodec = media && media.videoCodec ? String(media.videoCodec).toUpperCase().replace(/^H26([45])$/, "H.26$1") : "";
  const selAudio = st.audio.find((s) => s.selected) || st.audio[0], selSub = st.subs.find((s) => s.selected);
  const pick = (kind, text) => `<button class="pick" data-stream="${kind}" data-of="${esc(m.ratingKey)}">${esc(text)}${ICON.tri}</button>`;
  const rows = (list) => { const h = list.filter(([, v]) => v).map(([k, v]) => `<b>${esc(k)}</b><span>${v}</span>`).join(""); return h ? `<div class="facts">${h}</div>` : ""; };
  const more = (l) => { const n = (l || []).map((t) => t.tag).filter(Boolean); return n.length > 1 ? tr("{list}, and more", { list: n[0] }) : n[0] || ""; };
  const facts = !LEAF.has(m.type) ? "" : (ep ? rows([[tr("Directed by"), esc(more(m.Director))], [tr("Written by"), esc(more(m.Writer))]]) : "") + rows([
    [tr("Video"), media ? esc(`${res}${vcodec ? ` (${vcodec})` : ""}`) : ""],
    [tr("Audio"), selAudio ? (st.audio.length > 1 ? pick("audio", streamName(selAudio)) : esc(streamName(selAudio))) : ""],
    [tr("Subtitles"), st.part ? (st.subs.length ? pick("sub", selSub ? streamName(selSub) : tr("Off")) : esc(tr("None"))) : ""],
  ]);
  let below = "";
  if (show && kids.length) {
    below += `<section class="hub" data-own="1"><div class="hh"><h2>${esc(tr("Seasons"))}</h2></div><div class="wrapgrid">${kids.filter((k) => k.type === "season").map((k) => card(k, { own: true })).join("")}</div></section>`;
  }
  const view = season ? epView() : "";
  if (season && kids.length) {
    below += `<section class="hub" data-own="1"><div class="hh"><h2>${esc(count(kids.length, N_("1 Episode"), N_("{n} Episodes")))}</h2></div>` +
      (view === "detail" ? `<div class="eplist">${kids.map(epRow).join("")}</div>` : `<div class="wrapgrid">${kids.map((k) => card(k, { wide: true, big: true, own: true })).join("")}</div>`) + "</section>";
  }
  // Cast & Crew: a person leads to the library's titles with them
  const roles = (m.Role || []).slice(0, 30);
  if (roles.length) {
    below += `<section class="hub"><div class="hh"><h2>${esc(tr("Cast & Crew"))}</h2><span class="grow"></span>` +
      `<button class="pg" data-scroll="-1">${ICON.left}</button><button class="pg" data-scroll="1">${ICON.right}</button></div><div class="row">` +
      roles.map((r) => { if (r.id && r.thumb) people.set(String(r.id), r.thumb); return `<div class="card round person"${r.id ? ` data-go="${esc(personHash("actor", r))}"` : ""} title="${esc(r.tag || "")}"><div class="im"${bg(img(r.thumb, 330, 330))}></div><div class="t">${esc(r.tag)}</div><div class="s">${esc(r.role || "")}</div></div>`; }).join("") + "</div></section>";
  }
  below += hubs.map((h) => hubHtml(h)).join("");
  // the bar above: the season or episode before and after this one, and all of them
  let nav = null;
  if ((season || ep) && sibs.length > 1) {
    const at = sibs.findIndex((x) => String(x.ratingKey) === String(m.ratingKey));
    nav = { prev: at > 0 ? String(sibs[at - 1].ratingKey) : "", next: at >= 0 && at < sibs.length - 1 ? String(sibs[at + 1].ratingKey) : "",
      list: sibs.map((x) => ({ key: String(x.ratingKey), l: ep ? `${x.index ?? "?"}. ${x.title || ""}` : x.title || "", on: String(x.ratingKey) === String(m.ratingKey) })) };
  }
  const rates = ratingsHtml(m) + starsHtml(m);
  return { head: { ...libHead(sec, m), bgToggle: true, nav, view, viewOf: season ? "season" : "" },
    html: `<div class="hero"${bg(art)}></div><div class="item"><div class="detail"><div class="pcol${ep ? " wide" : ""}">` +
    `<div class="poster"${bg(poster)}>${badge(m)}${progress(m)}</div>${under ? `<div class="under">${under}</div>` : ""}</div>` +
    `<div class="info"><h1>${h1}</h1>${sub2}${by}${where}${line ? `<div class="line">${line}</div>` : ""}<div class="rates">${rates}</div>${acts}${summaryHtml(m.summary)}` +
    `${facts ? `<div class="facts2">${facts}</div>` : ""}</div></div>${below}</div>` };
}
async function musicPage(m, sec) {
  const album = m.type === "album";
  const kids = mc(await api(`/library/metadata/${m.ratingKey}/children`)).Metadata || [];
  const crumb = album && m.parentRatingKey ? `<div class="crumb"><a data-go="#/item/${esc(m.parentRatingKey)}">${esc(m.parentTitle)}</a></div>` : "";
  const total = album ? kids.reduce((n, t) => n + (Number(t.duration) || 0), 0) : 0;
  const line = (album ? [m.year, count(kids.length, N_("1 track"), N_("{n} tracks")), fmtDuration(total), tags(m.Genre, 3)] : [tags(m.Genre, 3), count(kids.length, N_("1 album"), N_("{n} albums"))])
    .filter(Boolean).map((x) => `<span>${esc(x)}</span>`).join("");
  const acts = `<div class="acts"><button class="playbtn" data-playkey="${esc(m.ratingKey)}" data-type="${esc(m.type)}">${ICON.play}${esc(tr("Play"))}</button>` +
    `<button class="ib" data-playkey="${esc(m.ratingKey)}" data-type="${esc(m.type)}" data-shuffle="1" title="${esc(tr("Shuffle"))}">${ICON.shuffle}</button>` +
    `<button class="ib dots" data-moreof="${esc(m.ratingKey)}" title="${esc(tr("More Actions"))}">${ICON.dotsH}</button></div>`;
  const below = album ? tracksHtml(kids)
    : `<section class="hub"><div class="hh"><h2>${esc(tr("Albums"))}</h2></div><div class="wrapgrid">${kids.filter((k) => k.type === "album").map((k) => card({ ...k, parentTitle: "" })).join("")}</div></section>`;
  return { head: { ...libHead(sec, m), bgToggle: true }, tracks: album ? kids : [],
    html: `<div class="hero"${bg(img(m.art || m.parentArt, 1600, 900))}></div><div class="item"><div class="detail"><div class="pcol sq"><div class="poster"${bg(img(m.thumb || m.parentThumb, 484, 484))}></div></div>` +
      `<div class="info">${crumb}<h1>${esc(m.title)}</h1><div class="line">${line}</div><div class="rates">${starsHtml(m)}</div>${acts}${summaryHtml(m.summary)}</div></div>${below}</div>` };
}

// ---- Search, like Plex's ------------------------------------------------------------------------
// As you type, the best results drop down under the box (a row each: its picture, what it is,
// where it's from, Play and ⋮). Enter lists them all on a page, with a chip per kind.
const PERSON_LABEL = { actor: N_("Actor"), director: N_("Director"), writer: N_("Writer"), producer: N_("Producer") };
const KIND = { movie: N_("Movie"), show: N_("Show"), season: N_("Season"), episode: N_("Episode"), artist: N_("Artist"), album: N_("Album"), track: N_("Track"), collection: N_("Collection"), clip: N_("Video") };
const PIVOTS = [["top", N_("Top Results"), null], ["movie", N_("Movies"), ["movie"]], ["show", N_("Shows"), ["show"]], ["episode", N_("Episodes"), ["episode"]], ["artist", N_("Artists"), ["artist"]],
  ["album", N_("Albums"), ["album"]], ["track", N_("Tracks"), ["track"]], ["people", N_("People"), ["person"]], ["other", N_("Other Videos"), ["clip", "collection", "season"]]];
let searchHits = { text: "", items: [] }, searchPivot = "top";
async function searchFor(text) {
  if (searchHits.text === text) return searchHits.items;
  const r = mc(await api("/library/search", { query: text, limit: 100, searchTypes: "movies,music,otherVideos,people,tv", includeCollections: 1, includeExternalMedia: 1 }));
  // (a person comes once per library they are in: one row for all of them)
  const who = new Set();
  const items = (r.SearchResult || []).map((x) => {
    const d = x.Directory;
    if (!d || d.type !== "tag") return x.Metadata;
    const kind = String(d.filter || "").split("=")[0];
    if (!d.id || !PERSON_KINDS.includes(kind) || who.has(`${kind}:${d.id}`)) return null;
    who.add(`${kind}:${d.id}`);
    return { type: "person", kind, id: d.id, tag: d.tag || "", tagKey: d.tagKey || "", thumb: d.thumb || "" };
  }).filter((m) => m && (m.type === "person" || cardable(m)));
  searchHits = { text, items };
  return items;
}
function hitRow(m) {
  if (m.type === "person") {
    if (m.thumb) people.set(String(m.id), m.thumb);
    return `<div class="hit sq prow" data-go="${esc(personHash(m.kind, m))}"><div class="im"${bg(img(m.thumb, 120, 120))}></div>` +
      `<div class="lx"><div class="t">${esc(m.tag)}</div><div class="s">${esc(tr(PERSON_LABEL[m.kind] || "Actor"))}</div><div class="src">${esc(S.serverName || "")}</div></div></div>`;
  }
  known.set(String(m.ratingKey), m);
  const t = m.type, sq = MUSIC.has(t);
  const pic = t === "episode" ? m.grandparentThumb || m.thumb : t === "track" ? m.parentThumb || m.thumb : t === "season" ? m.thumb || m.parentThumb : m.thumb;
  const bits = [t === "episode" ? `${m.grandparentTitle || ""} — S${m.parentIndex ?? "?"} · E${m.index ?? "?"}` : t === "season" || t === "album" ? m.parentTitle : t === "track" ? m.grandparentTitle : "",
    t === "episode" || t === "track" || t === "season" ? "" : m.year, tr(KIND[t] || "")].filter(Boolean).join(" • ");
  return `<div class="card hit${sq ? " sq" : ""}" data-key="${esc(m.ratingKey)}" data-type="${esc(t)}"><div class="im"${bg(img(pic, 120, sq ? 120 : 180))}></div>` +
    `<div class="lx"><div class="t">${esc(m.title || "")}</div><div class="s">${esc(bits)}</div><div class="src">${esc(S.serverName || m.librarySectionTitle || "")}</div></div>` +
    `<button class="hp" data-play="1" title="${esc(tr("Play"))}">${ICON.playCircle}</button><button class="more" data-more="1" title="${esc(tr("More Actions"))}">${ICON.dots}</button></div>`;
}
let hitsToken = 0;
function hideHits() { hitsToken++; $("hits").hidden = true; }
async function showHits(text) {
  const my = ++hitsToken, box = $("hits");
  const r = $("searchBox").getBoundingClientRect();
  box.style.left = `${Math.round(r.left)}px`;
  const head = `<h2>${esc(tr("Top Results for “{text}”", { text }))}</h2>`;
  if (box.hidden) { box.innerHTML = head + stateHtml('<div class="spin"></div>', "small"); box.hidden = false; }
  let items;
  try { if (!S) await connect(); items = await searchFor(text); } catch { items = null; }
  if (my !== hitsToken) return;
  box.innerHTML = head + (!items ? stateHtml(esc(tr("Couldn't reach the server")), "small") : !items.length ? stateHtml(esc(tr("No results")), "small")
    : items.slice(0, 20).map(hitRow).join("") + (items.length > 20 ? `<button class="all" data-go="#/search/${encodeURIComponent(text)}">${esc(tr("See all results"))}</button>` : ""));
  box.scrollTop = 0;
}
async function searchPage(text) {
  const items = await searchFor(text);
  const have = PIVOTS.filter(([id, , types]) => !types || items.some((m) => types.includes(m.type)));
  if (!have.some((p) => p[0] === searchPivot)) searchPivot = "top";
  const types = (PIVOTS.find((p) => p[0] === searchPivot) || [])[2];
  const list = types ? items.filter((m) => types.includes(m.type)) : items;
  const chips = have.length > 2 ? `<div class="chips">${have.map(([id, label]) => `<button class="chip${id === searchPivot ? " on" : ""}" data-pivot="${id}">${esc(tr(label))}</button>`).join("")}</div>` : "";
  return { head: { slider: false }, html: `<h2 class="srh">${esc(tr("Top Results for “{text}”", { text }))}</h2>${chips}` +
    (list.length ? `<div class="hitlist">${list.map(hitRow).join("")}</div>` : stateHtml(`<b>${esc(tr("No results"))}</b>`)) };
}

// ---- menus, like Plex's: the ⋮ on a card (also right-click), your account -----------------------------
// An item: { l, do, sub } (a row; sub gives a second menu beside it), { sep }, { html } (shown as is).
let menuRows = [], subRows = [], menuCard = null;
function drawMenu(el, items) {
  el.innerHTML = items.map((it, i) => (it.sep ? "<hr>" : it.html != null ? it.html
    : `<button data-i="${i}" class="${it.cls || ""}${it.on ? " on" : ""}">${it.pre || ""}<span>${esc(it.l)}</span>${it.post || ""}${it.sub ? ICON.chev : ""}</button>`)).join("");
}
// A menu too tall for the room under where it opens stays there and scrolls (like Plex's): moved
// up, it lay over its own button, and a second click on that button picked a row instead of
// closing it. Only with too little room to be of use (a right-click low on the page) it moves up.
function place(el, x, y, { right = false } = {}) {
  el.hidden = false;
  el.style.left = "0px"; el.style.top = "0px"; el.style.maxHeight = "";
  const w = el.offsetWidth, h = el.offsetHeight, room = innerHeight - y - 8;
  el.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, right ? x - w : x))}px`;
  if (h > room && room >= 220) { el.style.top = `${y}px`; el.style.maxHeight = `${room}px`; }
  else el.style.top = `${Math.max(8, Math.min(innerHeight - h - 8, y))}px`;
}
function openMenu(items, x, y, opt) {
  closeMenus();
  menuRows = items;
  drawMenu($("menu"), items);
  place($("menu"), x, y, opt);
}
function closeMenus() {
  clearTimeout(hoverTimer); subFor = null;
  $("menu").hidden = true; $("sub").hidden = true;
  menuRows = []; subRows = [];
  if (menuCard) { menuCard.classList.remove("menu-open"); menuCard = null; }
  menuFrom = null;
}
let menuFrom = null;   // the toolbar button whose menu is open (pressing it again closes it)
let subFor = null, hoverTimer = null;   // the row whose sub-menu is open; the pointer resting on a row
async function openSub(row, it) {
  subFor = it;
  for (const b of $("menu").querySelectorAll("button.hot")) b.classList.remove("hot");
  row.classList.add("hot");
  const r = row.getBoundingClientRect();
  subRows = [{ html: `<div class="state small"><div class="spin"></div></div>` }];
  drawMenu($("sub"), subRows);
  place($("sub"), r.right - 2, r.top - 6);
  const items = await it.sub().catch(() => null);
  if ($("menu").hidden || subFor !== it) return;
  subRows = items && items.length ? items : [{ html: `<div class="note">${esc(tr("Nothing here"))}</div>` }];
  drawMenu($("sub"), subRows);
  const w = $("sub").offsetWidth;
  place($("sub"), r.right - 2 + w > innerWidth - 8 ? r.left - w + 2 : r.right - 2, r.top - 6);
}

async function setWatched(m, on) {
  const ok = await api(on ? "/:/scrobble" : "/:/unscrobble", { key: m.ratingKey, identifier: "com.plexapp.plugins.library" }).then(() => true, () => false);
  if (!ok) return toast(tr("Couldn't change this"));
  if (m.type === "show" || m.type === "season") m.viewedLeafCount = on ? m.leafCount : 0;
  else { m.viewCount = on ? Math.max(1, Number(m.viewCount) || 0) : 0; m.viewOffset = 0; }
  // (a library's grid keeps its place; any other page asks the server again)
  if (grid) redrawCards(m); else route({ keepScroll: true });
}
async function removeFromContinue(m) {
  const ok = await desktop.tvApiSend("PUT", "/actions/removeFromContinueWatching", { ratingKey: m.ratingKey }).then(() => true, () => false);
  if (!ok) return toast(tr("Couldn't change this"));
  route({ keepScroll: true });
}
// A name asked in a menu (a new playlist, a new collection): Enter makes it.
function nameBox(label, onName) {
  subRows = [{ html: `<div class="pin"><span>${esc(label)}</span><input type="text" id="newName" maxlength="80" placeholder="${esc(tr("Name"))}"></div>` }];
  drawMenu($("sub"), subRows);
  if ($("sub").hidden) { const r = $("menu").getBoundingClientRect(); place($("sub"), r.left - 242 > 8 ? r.left - 240 : r.right + 2, r.top); }
  const inp = $("newName");
  inp.focus();
  inp.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || !inp.value.trim()) return;
    const title = inp.value.trim();
    closeMenus();
    onName(title);
  });
}
// (a long list in a menu: a box on top narrows it as you type)
const findRow = () => ({ html: `<div class="pin"><input type="text" class="mfind" placeholder="${esc(tr("Filter"))}"></div>` });
// Add to → your playlists of that kind, and a new one
async function playlistRows(m, uri = itemUri(m.ratingKey)) {
  const kind = MUSIC.has(m.type) ? "audio" : "video";
  const lists = (mc(await api("/playlists", { playlistType: kind })).Metadata || []).filter((p) => !Number(p.smart));
  const add = async (path, method, params, name) => {
    const r = await desktop.tvApiSend(method, path, params).catch(() => null);
    toast(r ? tr("Added to {name}", { name }) : tr("Couldn't change this"));
  };
  return [
    { l: tr("New Playlist…"), stay: true, do: () => nameBox(tr("New Playlist…"), (title) => add("/playlists", "POST", { type: kind, title, smart: 0, uri }, title)) },
    ...(lists.length ? [{ sep: true }] : []),
    ...(lists.length > 12 ? [findRow()] : []),
    ...lists.map((p) => ({ l: p.title, do: () => add(`/playlists/${p.ratingKey}/items`, "PUT", { uri }, p.title) })),
  ];
}
// Add to → a library's collections (the server's owner), and a new one
async function collectionRows(secKey, uri, typeNum) {
  const cols = (mc(await api(`/library/sections/${secKey}/collections`)).Metadata || []).filter((c) => !Number(c.smart));
  const add = async (path, method, params, name) => {
    const r = await desktop.tvApiSend(method, path, params).catch(() => null);
    toast(r ? tr("Added to {name}", { name }) : tr("Couldn't change this"));
    if (r) libExtra.delete(String(secKey));
  };
  return [
    { l: tr("New Collection…"), stay: true, do: () => nameBox(tr("New Collection…"), (title) => add("/library/collections", "POST", { type: typeNum, title, smart: 0, sectionId: secKey, uri }, title)) },
    ...(cols.length ? [{ sep: true }] : []),
    ...(cols.length > 12 ? [findRow()] : []),
    ...cols.map((c) => ({ l: c.title, do: () => add(`/library/collections/${c.ratingKey}/items`, "PUT", { uri }, c.title) })),
  ];
}
// Visible on → where a collection also shows as a row: the library's Recommended tab, your
// Home, your friends' Home. (The server keeps the three together: all are sent each time.)
async function visibleRows(m, secKey) {
  const h = (mc(await api(`/hubs/sections/${secKey}/manage`, { metadataItemId: m.ratingKey })).Hub || [])[0] || {};
  const now = { promotedToRecommended: Number(h.promotedToRecommended) ? 1 : 0, promotedToOwnHome: Number(h.promotedToOwnHome) ? 1 : 0, promotedToSharedHome: Number(h.promotedToSharedHome) ? 1 : 0 };
  const flip = async (k) => {
    const ok = await desktop.tvApiSend("POST", `/hubs/sections/${secKey}/manage`, { metadataItemId: m.ratingKey, ...now, [k]: now[k] ? 0 : 1 }).then(() => true, () => false);
    toast(ok ? tr("Saved") : tr("Couldn't change this"));
  };
  return [["promotedToRecommended", N_("Library")], ["promotedToOwnHome", N_("Home")], ["promotedToSharedHome", N_("Friends' Home")]].map(([k, l]) => ({ l: tr(l), on: !!now[k], do: () => flip(k) }));
}
// Delete… of a collection or a playlist: asked first, it can't be taken back.
async function deleteList(m) {
  const col = m.type === "collection";
  if (!(await confirmBox(tr("Delete {name}?", { name: m.title || "" }), col ? tr("The collection goes; its titles stay in the library. This can't be undone.") : tr("The playlist goes; its titles stay in the library. This can't be undone."), tr("Delete")))) return;
  const ok = await desktop.tvApiSend("DELETE", col ? `/library/collections/${m.ratingKey}` : `/playlists/${m.ratingKey}`, {}).then(() => true, () => false);
  if (!ok) return toast(tr("Couldn't change this"));
  libExtra.clear();
  toast(tr("Deleted {name}", { name: m.title || "" }));
  if (location.hash === `#/col/${m.ratingKey}` || location.hash === `#/pl/${m.ratingKey}`) history.back(); else route({ keepScroll: true });
}
// The ⋮ menu of a title, in Plex's order. What only Plex Web can do (Watch Together, Share,
// Refresh Metadata, Optimize, Edit…) is one step away under "More in Plex Web".
function itemMenu(m, { inContinue = false, onOwnPage = false } = {}) {
  const video = VIDEO.has(m.type), music = MUSIC.has(m.type), leaf = LEAF.has(m.type);
  const rows = [];
  rows.push({ l: m.viewOffset ? tr("Resume") : tr("Play"), do: () => playKey(m.ratingKey, m.type) });
  if (m.viewOffset) rows.push({ l: tr("Play from the Beginning"), do: () => playKey(m.ratingKey, m.type, { fromStart: true }) });
  if (["artist", "album", "playlist", "collection", "show", "season"].includes(m.type)) rows.push({ l: tr("Shuffle"), do: () => playKey(m.ratingKey, m.type, { shuffle: true }) });
  rows.push({ sep: true });
  // (Plex's own, with its friends: its page opens with the dialog up)
  if (m.type === "movie" || m.type === "episode") rows.push({ l: tr("Watch Together…"), do: () => desktop.pcOpenWeb({ kind: "item", key: m.ratingKey, action: "together" }) });
  if (video && m.type !== "clip") rows.push({ l: tr("Share…"), do: () => desktop.pcOpenWeb({ kind: "item", key: m.ratingKey, action: "share" }) });
  if (["movie", "episode", "season", "show", "collection"].includes(m.type)) {
    rows.push({ l: tr("Play Next"), do: () => queueAdd(m, true) }, { l: tr("Add to Queue"), do: () => queueAdd(m, false) });
    const n = PlayQueue.items().length;
    if (n) rows.push({ l: tr("Clear the queue ({n})", { n }), do: () => { PlayQueue.clear(); toast(tr("Queue cleared")); } });
  }
  const secKey = m.librarySectionID || (location.hash.match(/^#\/lib\/(\d+)\//) || [])[1] || "";   // (a library's own list doesn't repeat it per title)
  if (S && S.owned && (m.type === "movie" || m.type === "show") && secKey) rows.push({ l: tr("Add to Collection"), sub: () => collectionRows(secKey, itemUri(m.ratingKey), TYPE_NUM[m.type]) });
  if (video || music || m.type === "collection") rows.push({ l: tr("Add to Playlist"), sub: () => playlistRows(m) });
  if (video) {
    rows.push({ sep: true });
    const all = Number(m.leafCount) || 0, seen = Number(m.viewedLeafCount) || 0;
    const some = leaf ? !!m.viewCount || !!m.viewOffset : seen > 0, full = leaf ? !!m.viewCount && !m.viewOffset : all > 0 && seen >= all;
    if (!full) rows.push({ l: tr("Mark as Watched"), do: () => setWatched(m, true) });
    if (some) rows.push({ l: tr("Mark as Unwatched"), do: () => setWatched(m, false) });
    if (inContinue) rows.push({ l: tr("Remove from Continue Watching"), do: () => removeFromContinue(m) });
  }
  const goes = [];
  if (m.type === "episode") {
    if (m.grandparentRatingKey) goes.push({ l: tr("Go to Show"), do: () => go(`#/item/${m.grandparentRatingKey}`) });
    if (m.parentRatingKey) goes.push({ l: tr("Go to Season"), do: () => go(`#/item/${m.parentRatingKey}`) });
  }
  if (m.type === "track" && m.grandparentRatingKey) goes.push({ l: tr("Go to Artist"), do: () => go(`#/item/${m.grandparentRatingKey}`) });
  if ((m.type === "track" || m.type === "album") && m.parentRatingKey) goes.push({ l: m.type === "track" ? tr("Go to Album") : tr("Go to Artist"), do: () => go(`#/item/${m.parentRatingKey}`) });
  if (goes.length) rows.push({ sep: true }, ...goes);
  rows.push({ sep: true });
  if (S && S.owned && (video || music)) rows.push({ l: tr("Refresh Metadata"), do: async () => {
    const ok = await desktop.tvApiSend("PUT", `/library/metadata/${m.ratingKey}/refresh`, {}).then(() => true, () => false);
    toast(ok ? tr("Refreshing metadata…") : tr("Couldn't change this"));
  } });
  const web = (action) => () => desktop.pcOpenWeb({ kind: "item", key: m.ratingKey, action });
  if (S && S.owned && (video || music)) {
    rows.push({ l: tr("Analyze"), do: async () => {
      const ok = await desktop.tvApiSend("PUT", `/library/metadata/${m.ratingKey}/analyze`, {}).then(() => true, () => false);
      toast(ok ? tr("Analyzing {name}…", { name: m.title || "" }) : tr("Couldn't change this"));
    } });
    if (["movie", "show", "artist", "album"].includes(m.type)) rows.push({ l: tr("Fix Match…"), do: web("fixmatch") });
    if (video) rows.push({ l: tr("Optimize…"), do: web("optimize") });
  }
  if (leaf || m.type === "track") rows.push({ l: tr("Save File"), do: async () => { if (!(await desktop.pcSaveFile(m.ratingKey).catch(() => false))) toast(tr("Couldn't save this file")); } });
  if (S && S.owned && (m.type === "movie" || m.type === "show")) rows.push({ l: tr("Grant Access…"), do: web("grant") });
  if (video && m.type !== "clip") rows.push({ l: tr("Report Issue…"), do: web("report") });
  if (leaf || m.type === "track") rows.push({ l: tr("Get Info"), do: () => showInfo(m) });
  if (!onOwnPage && m.type !== "track") rows.push({ l: tr("Open"), do: () => openItem(m.ratingKey, m.type) });
  if (m.type === "collection" && S && S.owned && secKey) rows.push({ l: tr("Visible on"), sub: () => visibleRows(m, secKey) });
  if (m.type === "collection" && S && S.owned) rows.push({ sep: true }, { l: tr("Edit…"), do: () => desktop.pcOpenWeb({ kind: "collection", key: m.ratingKey, action: "edit" }) }, { l: tr("Delete…"), do: () => deleteList(m) });
  if (m.type === "playlist") rows.push({ sep: true }, { l: tr("Delete…"), do: () => deleteList(m) });
  if (video) rows.push({ l: tr("More in Plex Web"), do: () => desktop.pcOpenWeb({ kind: "item", key: m.ratingKey }) });
  while (rows.length && rows[rows.length - 1].sep) rows.pop();
  return rows.filter((r, i) => !(r.sep && rows[i - 1] && rows[i - 1].sep));
}
const openItem = (key, type) => go(type === "collection" ? `#/col/${key}` : type === "playlist" ? `#/pl/${key}` : `#/item/${key}`);

// Get Info: the file and its video, sound and subtitle tracks
async function showInfo(item) {
  const box = $("info");
  closeInfo();
  box.hidden = false;
  box.innerHTML = `<div class="box"><div class="bh"><span>${esc(item.title || "")}</span><span class="grow"></span><button class="nb" data-closeinfo="1">×</button></div><div class="bb">${loading()}</div></div>`;
  const m = await api(`/library/metadata/${item.ratingKey}`).then(first).catch(() => null);
  if (box.hidden) return;
  const kv = (rows) => `<div class="kv">${rows.filter(([, v]) => v !== "" && v != null).map(([k, v]) => `<b>${esc(k)}</b><span>${esc(v)}</span>`).join("")}</div>`;
  const size = (n) => (n ? (n >= 1073741824 ? `${(n / 1073741824).toFixed(2)} GB` : `${(n / 1048576).toFixed(0)} MB`) : "");
  let html = "";
  for (const media of (m && m.Media) || []) {
    for (const part of media.Part || []) {
      const st = part.Stream || [];
      html += `<h3>${esc(tr("File"))}</h3>` + kv([[tr("File"), part.file || ""], [tr("Size"), size(part.size)], [tr("Container"), (media.container || part.container || "").toUpperCase()],
        [tr("Duration"), fmtTime(media.duration)], [tr("Bitrate"), media.bitrate ? `${media.bitrate} kbps` : ""]]);
      for (const [type, name] of [[1, tr("Video")], [2, tr("Audio")], [3, tr("Subtitles")]]) {
        const list = st.filter((s) => s.streamType === type);
        if (list.length) html += `<h3>${esc(name)}</h3>` + kv(list.map((s, i) => [`${i + 1}${s.selected ? " ✓" : ""}`, s.extendedDisplayTitle || s.displayTitle || s.codec || ""]));
      }
    }
  }
  box.querySelector(".bb").innerHTML = html || nothing();
}

// A question before something that can't be taken back: gives true for yes.
let answer = null;
function closeInfo(yes = false) {
  $("info").hidden = true;
  if (answer) { const a = answer; answer = null; a(!!yes); }
}
function confirmBox(title, detail, ok) {
  closeInfo();
  $("info").hidden = false;
  $("info").innerHTML = `<div class="box ask"><div class="bh"><span>${esc(title)}</span></div><div class="bb">${esc(detail)}</div>` +
    `<div class="bf"><button class="btn" data-closeinfo="1">${esc(tr("Cancel"))}</button><button class="btn primary" data-yes="1">${esc(ok)}</button></div></div>`;
  return new Promise((resolve) => { answer = resolve; });
}
// Something you have to know before going on: stays until OK.
function noticeBox(title, detail) {
  closeInfo();
  $("info").hidden = false;
  $("info").innerHTML = `<div class="box ask"><div class="bh"><span>${esc(title)}</span></div>${detail ? `<div class="bb">${esc(detail)}</div>` : ""}` +
    `<div class="bf"><button class="btn primary" data-closeinfo="1">${esc(tr("OK"))}</button></div></div>`;
}
function showShortcuts() {
  const rows = [["/  ·  Ctrl+F", tr("Search")], ["Backspace  ·  Alt+←", tr("Back")], ["Alt+→", tr("Forward")], ["Home  ·  End", tr("Top / bottom of the page")],
    ["Page Up  ·  Page Down", tr("Scroll a page")], [tr("Space"), tr("Play / Pause") + " (" + tr("Music") + ")"], ["F11", tr("Full screen")], [tr("Right-click"), tr("More Actions")], ["Esc", tr("Close")]];
  closeInfo();
  $("info").hidden = false;
  $("info").innerHTML = `<div class="box ask"><div class="bh"><span>${esc(tr("Keyboard Shortcuts"))}</span><span class="grow"></span><button class="nb" data-closeinfo="1">×</button></div>` +
    `<div class="bb"><div class="kv keys">${rows.map(([k, v]) => `<b>${esc(k)}</b><span>${esc(v)}</span>`).join("")}</div></div></div>`;
}

// Your account: Switch User (your Plex Home's profiles), the Plex Web page for the rest, Sign Out
let homeUsers = [];
const avatar = (u, cls = "av") => `<span class="${cls}"${bg(u.thumb || "")}>${u.thumb ? "" : esc(((u.title || u.name || "?") + "").slice(0, 1).toUpperCase())}</span>`;
function accountMenu() {
  const u = (S && S.user) || {};
  const r = $("who").getBoundingClientRect();
  openMenu([
    { html: `<div class="mh">${avatar(u)}<span>${esc(u.name || "")}</span></div>` },
    { l: tr("View Profile"), do: () => desktop.pcOpenWeb({ kind: "hash", hash: `#!/u/${encodeURIComponent(u.name || "")}` }) },
    { l: tr("Account Settings"), do: () => desktop.pcOpenWeb({ kind: "hash", hash: "#!/settings/account" }) },
    { l: tr("Manage Subscription"), do: () => desktop.pcOpenUrl("https://account.plex.tv/payments") },
    { l: tr("Announcements"), do: () => desktop.pcOpenWeb({ kind: "hash", hash: "#!/announcements" }) },
    { l: tr("Reported Issues"), do: () => desktop.pcOpenWeb({ kind: "hash", hash: "#!/reports" }) },
    { l: tr("Get Plex Apps"), do: () => desktop.pcOpenUrl("https://www.plex.tv/media-server-downloads") },
    { l: tr("Help"), do: () => desktop.pcOpenUrl("https://support.plex.tv") },
    { l: tr("Keyboard Shortcuts"), do: showShortcuts },
    { sep: true },
    { l: tr("Switch User"), stay: true, do: usersMenu },
    { l: tr("Sign Out"), do: async () => { if (await desktop.pcSignOut()) { Music.stop(); S = null; } } },
  ], r.right, r.bottom + 4, { right: true });
}
async function usersMenu() {
  const back = { l: tr("Back"), pre: ICON.left.replace("<svg", '<svg style="width:16px;height:16px;margin-right:8px"'), stay: true, do: accountMenu };
  menuRows = [back, { html: `<div class="state small"><div class="spin"></div></div>` }];
  drawMenu($("menu"), menuRows);
  const users = await desktop.tvHomeUsers().catch(() => null);
  if ($("menu").hidden) return;
  homeUsers = users || [];
  const me = (S && S.user && S.user.name) || "";
  menuRows = [back, { sep: true }, ...(homeUsers.length ? homeUsers.map((u) => ({ l: u.title || "", cls: "mu", on: u.title === me, pre: avatar(u), post: u.protected ? ICON.lock : "", stay: true, do: () => pickUser(u) }))
    : [{ html: `<div class="note">${esc(tr("No other profiles"))}</div>` }])];
  drawMenu($("menu"), menuRows);
}
function pickUser(u) {
  if (!u.protected) return switchUser(u, "");
  menuRows = [{ l: tr("Back"), stay: true, do: usersMenu }, { sep: true },
    { html: `<div class="pin"><span>${esc(tr("Enter the PIN for {name}", { name: u.title || "" }))}</span><input type="password" id="pinIn" inputmode="numeric" maxlength="4" autocomplete="off"><span class="err" id="pinErr" hidden>${esc(tr("Wrong PIN"))}</span></div>` }];
  drawMenu($("menu"), menuRows);
  const inp = $("pinIn");
  inp.focus();
  inp.addEventListener("input", async () => {
    $("pinErr").hidden = true;
    if (inp.value.length < 4) return;
    inp.disabled = true;
    if (!(await switchUser(u, inp.value))) { inp.disabled = false; inp.value = ""; $("pinErr").hidden = false; inp.focus(); }
  });
}
async function switchUser(u, pin) {
  const r = await desktop.tvSwitchUser(u.uuid, pin).catch(() => null);
  if (!r || !r.ok) { if (!pin) toast(tr("Couldn't switch user")); return false; }
  closeMenus();
  Music.stop();
  S = null; webOrder = null; known.clear(); scrollAt.clear();
  if (location.hash === "#/home") route(); else location.hash = "#/home";
  return true;
}

// ---- the sidebar, the bar, the page's header ------------------------------------------------------------
function drawSide() {
  const h = location.hash;
  const { pinned, more } = sideEntries();
  let pin = ' draggable="true"';   // (the pinned ones move by dragging)
  const tail = (id) => (reorder && pin ? `<span class="mv" data-mv="-1" data-id="${esc(id)}" title="${esc(tr("Move Up"))}">${ICON.down}</span><span class="mv" data-mv="1" data-id="${esc(id)}" title="${esc(tr("Move Down"))}">${ICON.down}</span>`
    : `<span class="sm" data-sidemore="${esc(id)}" title="${esc(tr("More Actions"))}">${ICON.dots}</span>`);
  const row = (e) => {
    if (e.playlists) return `<button class="si${h === "#/playlists" || h.startsWith("#/pl/") ? " on" : ""}" data-side="playlists"${pin} data-go="#/playlists" title="${esc(tr("Playlists"))}"><span class="ic">${ICON.list}</span><span class="lb">${esc(tr("Playlists"))}</span>${tail("playlists")}</button>`;
    const s = e.sec;
    const icon = s.type === "show" ? ICON.show : s.type === "artist" ? ICON.music : s.type === "photo" ? ICON.photo : ICON.movie;
    return s.type === "photo"
      ? `<button class="si" data-side="${esc(s.key)}"${pin} data-web="library" data-key="${esc(s.key)}" title="${esc(tr("Opens in the Plex Web page"))}"><span class="ic">${icon}</span><span class="lb">${esc(s.title)}</span>${ICON.out}${tail(s.key)}</button>`
      : `<button class="si${h.startsWith(`#/lib/${s.key}/`) || (curLib && curLib === String(s.key)) ? " on" : ""}" data-side="${esc(s.key)}"${pin} data-go="#/lib/${esc(s.key)}/${esc(libChoice(s.key).tab || "rec")}" title="${esc(s.title)}"><span class="ic">${icon}</span><span class="lb">${esc(s.title)}</span>${tail(s.key)}</button>`;
  };
  $("sideNav").innerHTML =
    (reorder ? `<button class="si done" id="sideDone"><span class="ic">${ICON.check}</span><span class="lb">${esc(tr("Done"))}</span></button>` : "") +
    `<button class="si${!/^#\/(lib|item|col|playlists|pl|search)(\/|$)/.test(h) ? " on" : ""}" data-go="#/home" title="${esc(tr("Home"))}"><span class="ic">${ICON.home}</span><span class="lb">${esc(tr("Home"))}</span></button>` +
    pinned.map(row).join("") + ((pin = ""), "") +
    (more.length ? `<button class="si${moreOpen ? " open" : ""}" id="sideMore" title="${esc(tr("More"))}"><span class="ic">${ICON.dotsH.replace("<svg", '<svg style="fill:currentColor;stroke:none"')}</span><span class="lb">${esc(tr("More"))}</span>${ICON.chev}</button>` + (moreOpen ? more.map(row).join("") : "") : "");
}
function drawNav() {
  const u = (S && S.user) || {};
  $("navActivity").hidden = !(S && S.owned);
  $("who").innerHTML = `${avatar({ thumb: u.thumb, name: u.name })}${ICON.down}`;
  const nav = window.navigation;
  $("navBack").disabled = nav ? !nav.canGoBack : false;
  $("navFwd").disabled = nav ? !nav.canGoForward : false;
}
// The bar over a page: where it belongs (a library and its ⋮), a library's tabs, and to the
// right what the page offers — the background on or off, the posters' size, how a list shows,
// the season or episode before / after this one, a playlist's Play / Shuffle / Edit / ⋮.
let headOpt = {};
function setHead(opt = {}) {
  const { title = "", sub = "", go: to = "", tabs = [], actions = "", view = "", slider = true, bgToggle = false, nav = null, crumb = "", extra = "" } = opt;
  headOpt = opt;
  $("size").hidden = !slider;
  $("viewBtn").hidden = !view;
  $("bgBtn").hidden = !bgToggle;
  $("bgSep").hidden = !bgToggle || (!slider && !view);
  $("sibs").hidden = !nav;
  if (nav) { $("prevBtn").disabled = !nav.prev; $("nextBtn").disabled = !nav.next; }
  $("headX").innerHTML = extra;
  if (view) $("viewBtn").innerHTML = (view === "table" ? ICON.vtable : view === "detail" ? ICON.vdetail : ICON.vgrid) + ICON.down;
  $("headL").innerHTML = title ? `<span class="ht"><a${to ? ` data-go="${esc(to)}"` : ""}>${esc(title)}</a>${sub ? `<small>${esc(sub)}</small>` : ""}</span>` +
    (actions ? `<button class="hb" data-sidemore="${esc(actions)}" title="${esc(tr("More Actions"))}">${ICON.dots}</button>` : "") + (crumb ? `<span class="hcrumb">${esc(crumb)}</span>` : "") : "";
  $("headTabs").innerHTML = tabs.map((t) => `<button class="tab${t.on ? " on" : ""}" data-go="${esc(t.go)}">${esc(t.label)}</button>`).join("");
}
function drawBg() {
  const off = document.body.classList.contains("nobg");
  $("bgBtn").title = off ? tr("Show Background") : tr("Hide Background");
  $("bgBtn").classList.toggle("on", !off);
}
// The posters' size (the slider top right), kept on this PC
function setCardSize(px, save) {
  const v = Math.max(110, Math.min(230, Number(px) || 165));
  document.documentElement.style.setProperty("--card", `${v}px`);
  $("size").value = v;
  if (save) { try { localStorage.setItem("ppd-pc-card", String(v)); } catch {} fitRows(); gridVisible(); }
}

// ---- routes ----------------------------------------------------------------------------------------
let shown = "";
async function route({ keepScroll = false } = {}) {
  const my = ++navToken;
  closeMenus();
  closeInfo();
  hideHits();
  // (the search box keeps its text only on the results page, like Plex's)
  if (!location.hash.startsWith("#/search/") && document.activeElement !== $("search") && $("search").value) { $("search").value = ""; $("searchClear").hidden = true; }
  const hash = /^#\/(home|lib|item|person|col|playlists|pl|search)(\/|$)/.test(location.hash) ? location.hash : "#/home";
  if (shown && shown !== hash) scrollAt.set(shown, main.scrollTop);
  const back = keepScroll ? main.scrollTop : scrollAt.get(hash) || 0;
  const parts = hash.slice(2).split("/");
  grid = null;
  if (parts[0] !== "item" && parts[0] !== "col") curLib = "";
  drawSide(); drawNav();
  if (!keepScroll) { main.innerHTML = loading(); if (shown !== hash) setHead({}); }
  try {
    if (!S) await connect();
    if (my !== navToken) return;
    let out;
    if (parts[0] === "lib") out = await libraryPage(parts[1], parts[2]);
    else if (parts[0] === "item") out = await itemPage(parts[1]);
    else if (parts[0] === "person") out = await personPage(parts[1], parts[2], parts[3], decodeURIComponent(parts[4] || ""));
    else if (parts[0] === "col") out = await collectionPage(parts[1]);
    else if (parts[0] === "playlists") out = await playlistsPage();
    else if (parts[0] === "pl") out = await playlistPage(parts[1]);
    else if (parts[0] === "search") {
      const text = decodeURIComponent(parts.slice(1).join("/"));
      if ($("search").value !== text && document.activeElement !== $("search")) $("search").value = text;
      out = await searchPage(text);
    } else out = await homePage();
    if (my !== navToken) return;
    setHead(out.head || {});
    curLib = (out.head && out.head.lib) || "";
    main.innerHTML = out.html;
    pageTracks = out.tracks || [];
    shown = hash;
    fitRows(); drawLetters(); drawSide(); drawNav(); Music.mark(); fitSummary(); loadAdvValues();
    main.scrollTop = back;
    if (grid) gridVisible();
    $("searchClear").hidden = !$("search").value;
  } catch (err) {
    if (my !== navToken) return;
    setHead({});
    main.innerHTML = stateHtml(`<b>${esc(tr("Couldn't reach the server"))}</b>` +
      `<button class="btn primary" id="retry">${esc(tr("Try again"))}</button><button class="btn" data-web="home">${esc(tr("Open the Plex Web page"))}</button>`);
    shown = "";
  }
}
async function connect() {
  const s = await desktop.tvSession(false);
  if (!s || !s.ok) throw new Error("no session");
  S = s;
  sections = (mc(await api("/library/sections")).Directory || []).filter((d) => ["movie", "show", "artist", "photo"].includes(d.type));
  askWebOrder();
}
// Your sidebar as Plex Web has it; it can change there, so it's asked again when you come back.
function askWebOrder(tries = 6) {
  const who = S;
  desktop.pcWebSidebar().then((list) => {
    if (S !== who || !S) return;
    // (right after the start the Plex Web page hasn't drawn its sidebar yet: ask again)
    if (!Array.isArray(list) || !list.length) { if (tries > 1) setTimeout(() => { if (S === who) askWebOrder(tries - 1); }, 4000); return; }
    const changed = JSON.stringify(list) !== JSON.stringify(webOrder || readJson("pcSideOrder", null));
    webOrder = list;
    saveJson("pcSideOrder", list);
    if (changed) { drawSide(); if (shown === "#/home") route({ keepScroll: true }); }
  }).catch(() => {});
}

// ---- clicks, keys ------------------------------------------------------------------------------------
function cardMenu(el, x, y, opt) {
  const m = known.get(String(el.dataset.key));
  if (!m) return;
  openMenu(itemMenu(m, { inContinue: !!el.closest("[data-cw]") }), x, y, opt);
  if (el.classList.contains("card")) { menuCard = el; el.classList.add("menu-open"); }
}
document.addEventListener("click", (e) => {
  const t = e.target;
  // a menu's row
  const inMenu = t.closest("#menu, #sub");
  if (inMenu) {
    const b = t.closest("button[data-i]");
    if (!b) return;
    const rows = inMenu.id === "sub" ? subRows : menuRows, it = rows[Number(b.dataset.i)];
    if (!it) return;
    if (it.sub) { if (subFor !== it || $("sub").hidden) openSub(b, it); return; }
    if (inMenu.id === "menu") $("sub").hidden = true;
    if (!it.stay) closeMenus();
    if (it.do) it.do();
    return;
  }
  if (!t.closest("#hits, #searchBox")) hideHits();
  const tool = t.closest("[data-tool], [data-stream]"), again = tool && menuFrom === tool && !$("menu").hidden;
  closeMenus();
  // a title's page: your stars, the sound / subtitles that play, the rest of its summary
  const star = t.closest("[data-rate]");
  if (star) { const m = itemOf(star.parentElement.dataset.ratekey); if (m) rate(m, Number(star.dataset.rate)); return; }
  const stream = t.closest("[data-stream]");
  if (stream) { const m = itemOf(stream.dataset.of); if (m && !again) streamMenu(m, stream.dataset.stream, stream); return; }
  const sm0 = t.closest("[data-summore]");
  if (sm0) { const open = sm0.previousElementSibling.classList.toggle("open"); sm0.classList.toggle("open", open); sm0.firstElementChild.textContent = open ? tr("Less") : tr("More"); return; }
  const plrm = t.closest("[data-plremove]");
  if (plrm) {
    desktop.tvApiSend("DELETE", `/playlists/${plrm.dataset.pl}/items/${plrm.dataset.plremove}`, {}).then(() => route({ keepScroll: true }), () => toast(tr("Couldn't change this")));
    return;
  }
  const edc = t.closest("[data-editcol]");
  if (edc) { desktop.pcOpenWeb({ kind: "collection", key: edc.dataset.editcol, action: "edit" }); return; }
  const pv = t.closest("[data-pivot]");
  if (pv) { searchPivot = pv.dataset.pivot; scrollAt.delete(location.hash); main.scrollTop = 0; route(); return; }
  const av = t.closest("button[data-adv]");
  if (av && grid) { advClick(av); return; }
  // a library's toolbar, a table's header, a category, a folder
  if (tool) {
    if (again) return;
    if (tool.dataset.tool === "play" || tool.dataset.tool === "shuffle") viewPlay(tool.dataset.tool === "shuffle");
    else toolMenu(tool.dataset.tool, tool);
    return;
  }
  const sk = t.closest("[data-sortkey]");
  if (sk && grid) { const k = sk.dataset.sortkey, desc = grid.sort.key === k ? !grid.sort.desc : k !== "titleSort"; regrid({ sort: desc ? `${k}:desc` : k }); return; }
  const cat = t.closest("[data-cat]");
  if (cat && curLib) {
    // (its address is the library with that genre: /library/sections/2/all?genre=8)
    const sec = sections.find((x) => String(x.key) === curLib), filters = {};
    try { for (const [k, v] of new URL(cat.dataset.cat, "http://x").searchParams) if (k !== "type") filters[k] = { v, l: cat.dataset.title }; } catch {}
    if (sec) { saveLibChoice(sec.key, { type: sec.type, filters, sort: "", adv: null }); go(`#/lib/${sec.key}/all`); }
    return;
  }
  const fol = t.closest("[data-folder]");
  if (fol && grid) {
    const trail = folderAt.get(String(grid.sec.key)) || [];
    folderAt.set(String(grid.sec.key), fol.dataset.folder === ".." ? trail.slice(0, -1) : [...trail, { key: fol.dataset.folder, title: fol.dataset.title || "" }]);
    regrid();
    return;
  }
  if (t.closest("[data-yes]")) { closeInfo(true); return; }
  if (t.closest("[data-closeinfo]") || t === $("info")) { closeInfo(); return; }
  // the sidebar: Done and the arrows while reordering, a library's ⋮
  if (t.closest("#sideDone")) { setReorder(false); return; }
  const mv = t.closest("[data-mv]");
  if (mv) { moveSide(mv.dataset.id, Number(mv.dataset.mv)); return; }
  const sm = t.closest("[data-sidemore]");
  if (sm) { const r = sm.getBoundingClientRect(); e.stopPropagation(); sideMenu(sm.dataset.sidemore, r.left, r.bottom + 2); return; }
  if (reorder && t.closest("#sideNav [data-side]")) return;   // (not a place to go while its order is being set)
  const ed = t.closest("[data-editkey], [data-sharekey]");
  if (ed) { desktop.pcOpenWeb({ kind: "item", key: ed.dataset.editkey || ed.dataset.sharekey, action: ed.dataset.editkey ? "edit" : "share" }); return; }
  if (t.closest("#retry")) { S = null; route(); return; }
  if (t.closest("#sideMore")) { moreOpen = !moreOpen; drawSide(); return; }
  const web = t.closest("[data-web]");
  if (web) { desktop.pcOpenWeb({ kind: web.dataset.web, key: web.dataset.key, hash: web.dataset.hash }); return; }
  const scroll = t.closest("[data-scroll]");
  if (scroll) { const row = scroll.closest(".hub").querySelector(".row"); row.scrollBy({ left: Number(scroll.dataset.scroll) * row.clientWidth * 0.9, behavior: "smooth" }); return; }
  const letter = t.closest(".az button");
  if (letter) { const cell = $("grid") && $("grid").children[Number(letter.dataset.idx)]; if (cell) { main.scrollTop = cell.offsetTop - 10; gridVisible(); } return; }
  const pk = t.closest("[data-playkey]");
  if (pk) { playKey(pk.dataset.playkey, pk.dataset.type, { shuffle: pk.dataset.shuffle === "1" }); return; }
  const watch = t.closest("[data-watch]");
  if (watch) { const m = itemOf(watch.dataset.watch); if (m) setWatched(m, !isSeen(m)); return; }
  const moreOf = t.closest("[data-moreof]");
  if (moreOf) { const m = itemOf(moreOf.dataset.moreof); const r = moreOf.getBoundingClientRect(); if (m) { e.stopPropagation(); const inHead = !!moreOf.closest("#headX"); openMenu(itemMenu(m, { onOwnPage: true }), inHead ? r.right : r.left, r.bottom + 4, { right: inHead }); } return; }
  const goTo = t.closest("[data-go]");
  if (goTo) { go(goTo.dataset.go); return; }
  const row = t.closest(".tr[data-track]");
  if (row) { Music.play(pageTracks, Number(row.dataset.track)); return; }
  const c = t.closest(".card[data-key]");
  if (c) {
    if (t.closest("[data-more]")) { const r = t.closest("[data-more]").getBoundingClientRect(); cardMenu(c, r.left, r.bottom); return; }
    if (t.closest("[data-edit]")) { desktop.pcOpenWeb({ kind: "item", key: c.dataset.key, action: "edit" }); return; }
    if (t.closest("[data-play]") || c.dataset.type === "track") { playKey(c.dataset.key, c.dataset.type); return; }
    openItem(c.dataset.key, c.dataset.type);
  }
});
// A row with a sub-menu opens it when the pointer rests on it (and another row closes it), like Plex's.
$("menu").addEventListener("mouseover", (e) => {
  const b = e.target.closest("button[data-i]");
  if (!b) return;
  const it = menuRows[Number(b.dataset.i)];
  clearTimeout(hoverTimer);
  hoverTimer = setTimeout(() => {
    if ($("menu").hidden || !it || !b.isConnected) return;
    if (it.sub) { if (subFor !== it || $("sub").hidden) openSub(b, it); }
    else if (!$("sub").hidden && !$("sub").querySelector("input")) { $("sub").hidden = true; subFor = null; for (const x of $("menu").querySelectorAll("button.hot")) x.classList.remove("hot"); }
  }, 140);
});
// Right-click: the same menu as ⋮
addEventListener("contextmenu", (e) => {
  if (e.target.closest("input")) return;
  e.preventDefault();
  const side = e.target.closest("#sideNav [data-side]");
  if (side) { sideMenu(side.dataset.side, e.clientX, e.clientY); return; }
  const el = e.target.closest(".card[data-key], .tr[data-key]");
  if (el) cardMenu(el, e.clientX, e.clientY); else closeMenus();
});
// The pinned libraries move by dragging: a line shows where it lands.
let dragId = "";
const dropAt = (e) => {
  const over = e.target.closest('#sideNav [data-side][draggable="true"]');
  if (!over || !dragId || over.dataset.side === dragId) return null;
  const r = over.getBoundingClientRect();
  return { over, after: e.clientY > r.top + r.height / 2 };
};
const clearDrop = () => { for (const b of document.querySelectorAll("#sideNav .drop-a, #sideNav .drop-b")) b.classList.remove("drop-a", "drop-b"); };
$("sideNav").addEventListener("dragstart", (e) => {
  const b = e.target.closest('[data-side][draggable="true"]');
  if (!b) return;
  dragId = b.dataset.side;
  closeMenus();
  e.dataTransfer.effectAllowed = "move";
  e.dataTransfer.setData("text/plain", dragId);
});
$("sideNav").addEventListener("dragover", (e) => {
  const d = dropAt(e);
  clearDrop();
  if (!d) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = "move";
  d.over.classList.add(d.after ? "drop-b" : "drop-a");
});
$("sideNav").addEventListener("drop", (e) => {
  const d = dropAt(e);
  clearDrop();
  if (!d) return;
  e.preventDefault();
  const ids = pinnedIds().filter((k) => k !== dragId);
  ids.splice(ids.indexOf(d.over.dataset.side) + (d.after ? 1 : 0), 0, dragId);
  dragId = "";
  saveSide(ids);
});
$("sideNav").addEventListener("dragend", () => { dragId = ""; clearDrop(); });
main.addEventListener("scroll", () => { clearTimeout(gridTimer); gridTimer = setTimeout(gridVisible, 60); if (!$("menu").hidden && !$("menu").querySelector("input")) closeMenus(); }, { passive: true });
addEventListener("resize", () => { closeMenus(); fitRows(); gridVisible(); });
addEventListener("blur", () => { if (!$("menu").querySelector("input") && !$("sub").querySelector("input")) closeMenus(); });
addEventListener("hashchange", () => route());
$("navBack").addEventListener("click", () => history.back());
$("navFwd").addEventListener("click", () => history.forward());
$("navMenu").addEventListener("click", () => { const on = document.body.classList.toggle("narrow"); try { localStorage.setItem("ppd-pc-narrow", on ? "1" : ""); } catch {} fitRows(); gridVisible(); });
$("navWeb").addEventListener("click", () => desktop.pcOpenWeb({ kind: "home" }));
$("navFull").addEventListener("click", () => desktop.pcFullscreen());
// Activity, like Plex's: your server and its Dashboard (what's playing, what it's doing)
$("navActivity").addEventListener("click", (e) => {
  e.stopPropagation();
  if (!S) return;
  const r = $("navActivity").getBoundingClientRect();
  openMenu([{ html: `<div class="mt">${esc(S.serverName || "")}</div>` },
    { l: tr("Dashboard"), do: () => desktop.pcOpenWeb({ kind: "hash", hash: `#!/settings/server/${S.machineId}/status/server-dashboard` }) }], r.right, r.bottom + 4, { right: true });
});
$("navSettings").addEventListener("click", () => desktop.pcOpenWeb({ kind: "hash", hash: "#!/settings/web/general" }));
$("who").addEventListener("click", (e) => { e.stopPropagation(); if (!$("menu").hidden && menuRows.length && menuRows[0].html && menuRows[0].html.includes("mh")) closeMenus(); else accountMenu(); });
$("size").addEventListener("input", () => setCardSize($("size").value, true));
$("viewBtn").addEventListener("click", (e) => {
  e.stopPropagation();
  if (menuFrom === $("viewBtn") && !$("menu").hidden) { closeMenus(); return; }
  if (grid) { toolMenu("view", $("viewBtn")); return; }
  if (headOpt.viewOf !== "season") return;   // (a season's episodes: as cards or as rows)
  const r = $("viewBtn").getBoundingClientRect();
  openMenu(VIEWS.slice(0, 2).map(([v, l]) => ({ l: tr(l), on: v === epView(), do: () => { try { localStorage.setItem("ppd-pc-epview", v); } catch {} route({ keepScroll: true }); } })), r.right, r.bottom + 4, { right: true });
  menuFrom = $("viewBtn");
});

$("bgBtn").addEventListener("click", () => {
  const off = document.body.classList.toggle("nobg");
  try { localStorage.setItem("ppd-pc-bg", off ? "0" : "1"); } catch {}
  drawBg();
});
$("prevBtn").addEventListener("click", () => { if (headOpt.nav && headOpt.nav.prev) go(`#/item/${headOpt.nav.prev}`); });
$("nextBtn").addEventListener("click", () => { if (headOpt.nav && headOpt.nav.next) go(`#/item/${headOpt.nav.next}`); });
$("sibBtn").addEventListener("click", (e) => {
  e.stopPropagation();
  const n = headOpt.nav;
  if (!n) return;
  if (menuFrom === $("sibBtn") && !$("menu").hidden) { closeMenus(); return; }
  const r = $("sibBtn").getBoundingClientRect();
  openMenu(n.list.map((x) => ({ l: x.l, on: x.on, do: () => go(`#/item/${x.key}`) })), r.right, r.bottom + 4, { right: true });
  menuFrom = $("sibBtn");
});
for (const el of [$("menu"), $("sub")]) {
  el.addEventListener("input", (e) => {
    if (!e.target.classList.contains("mfind")) return;
    const v = e.target.value.trim().toLowerCase();
    for (const b of el.querySelectorAll("button[data-i]")) b.hidden = !!v && !b.textContent.toLowerCase().includes(v);
  });
}

// Select Player (the cast button), like Plex's: a video you start plays on another Plex player
// your server knows about (a TV's Plex app, a phone) instead of here.
let castTo = null;
function setCast(p) {
  castTo = p;
  $("navCast").classList.toggle("on", !!p);
  $("navCast").title = p ? tr("Playing on {name}", { name: p.name }) : tr("Select Player");
}
function startVideo(item) {
  if (!castTo) { desktop.pcPlay(item); return; }
  const to = castTo, k = known.get(String(item.key));
  const fail = () => toast(tr("Couldn't start it on {name}", { name: to.name }));
  desktop.pcCast({ id: to.id, key: String(item.key), offset: item.resume && k ? Number(k.viewOffset) || 0 : 0 }).then((ok) => (ok ? toast(tr("Playing on {name}", { name: to.name })) : fail()), fail);
}
$("navCast").addEventListener("click", async (e) => {
  e.stopPropagation();
  if (menuFrom === $("navCast") && !$("menu").hidden) { closeMenus(); return; }
  const r = $("navCast").getBoundingClientRect();
  const draw = (players) => {
    openMenu([{ html: `<div class="mt">${esc(tr("Select Player"))}</div>` }, { l: tr("This Device"), on: !castTo, do: () => setCast(null) },
      ...(players || []).map((p) => ({ l: p.name, post: p.product ? `<small>${esc(p.product)}</small>` : "", on: !!castTo && castTo.id === p.id, do: () => setCast(p) })),
      ...(!players ? [{ html: '<div class="state small"><div class="spin"></div></div>' }] : !players.length ? [{ html: `<div class="note">${esc(tr("No other Plex players found"))}</div>` }] : [])], r.right, r.bottom + 4, { right: true });
    menuFrom = $("navCast");
  };
  draw(null);
  const players = await desktop.pcPlayers().catch(() => []);
  if (menuFrom === $("navCast") && !$("menu").hidden) draw(Array.isArray(players) ? players : []);
});

// The search box: results drop down as you type; Enter lists them all.
let searchTimer = null;
$("search").addEventListener("input", () => {
  const text = $("search").value.trim();
  $("searchClear").hidden = !$("search").value;
  clearTimeout(searchTimer);
  if (text.length < 2) { hideHits(); return; }
  searchTimer = setTimeout(() => showHits(text), 280);
});
$("search").addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  const text = $("search").value.trim();
  if (!text) return;
  clearTimeout(searchTimer);
  hideHits();
  searchPivot = "top";
  go(`#/search/${encodeURIComponent(text)}`);
  $("search").blur();
});
$("search").addEventListener("focus", () => { const text = $("search").value.trim(); if (text.length >= 2 && !location.hash.startsWith("#/search/")) showHits(text); });
$("searchClear").addEventListener("click", () => { clearTimeout(searchTimer); hideHits(); $("search").value = ""; $("searchClear").hidden = true; $("search").focus(); if (location.hash.startsWith("#/search/")) history.back(); });
addEventListener("keydown", (e) => {
  const typing = e.target instanceof HTMLInputElement && e.target.type !== "range";
  if (e.key === "Escape") {
    if (!$("info").hidden) { closeInfo(); return; }
    if (!$("hits").hidden && $("menu").hidden) { hideHits(); return; }
    if (reorder && $("menu").hidden) { setReorder(false); return; }
    if (!$("menu").hidden) { closeMenus(); return; }
    if (typing) { e.target.blur(); main.focus(); return; }
  }
  if (typing) return;
  if (e.key === "/" || (e.ctrlKey && (e.key.toLowerCase() === "f" || e.key.toLowerCase() === "k"))) { e.preventDefault(); $("search").focus(); $("search").select(); }
  else if (e.key === "Backspace") { e.preventDefault(); history.back(); }
  else if (e.key === "Home") main.scrollTop = 0;
  else if (e.key === "End") main.scrollTop = main.scrollHeight;
  else if (e.key === " " && Music.isActive()) { e.preventDefault(); Music.toggle(); }
  else if (e.key === "PageDown" || e.key === " ") { e.preventDefault(); main.scrollBy({ top: main.clientHeight * 0.85 }); }
  else if (e.key === "PageUp") main.scrollBy({ top: -main.clientHeight * 0.85 });
});

// ---- from the app ----------------------------------------------------------------------------------
desktop.onPc("pc:refresh", () => { S = null; webOrder = null; known.clear(); scrollAt.clear(); route(); });   // signed in again / another user
desktop.onPc("pc:shown", async () => {
  const s = await desktop.tvSession(false).catch(() => null);
  if (!S || !s || !s.ok || s.token !== S.token) { S = null; webOrder = null; known.clear(); scrollAt.clear(); route(); } else { askWebOrder(); route({ keepScroll: true }); }
});
desktop.onPc("pc:hidden", () => Music.pauseForVideo());   // (TV mode has its own music)
// Back / Forward from the title bar, Alt+← / →, the mouse's side buttons (all through the app)
desktop.onPc("pc:nav", (dir) => { if (dir < 0) history.back(); else history.forward(); });
desktop.onPc("pc:go", (hash) => { if (typeof hash === "string") { scrollAt.delete(hash); go(hash); main.scrollTop = 0; } });
desktop.onPc("pc:player-closed", () => route({ keepScroll: true }));   // (where it got to, what's watched now)
desktop.onPc("pc:play-failed", () => toast(tr("The built-in player couldn't play this")));

$("navMenu").innerHTML = ICON.menu; $("navBack").innerHTML = ICON.back; $("navFwd").innerHTML = ICON.fwd;
$("navWeb").innerHTML = ICON.web; $("navSettings").innerHTML = ICON.wrench;
$("navFull").innerHTML = ICON.full; $("navActivity").innerHTML = ICON.pulse; $("navCast").innerHTML = ICON.cast;
$("bgBtn").innerHTML = ICON.image; $("prevBtn").innerHTML = ICON.left; $("nextBtn").innerHTML = ICON.right; $("sibBtn").innerHTML = ICON.list + ICON.down;
$("prevBtn").title = tr("Previous"); $("nextBtn").title = tr("Next");
try { if (localStorage.getItem("ppd-pc-bg") === "0") document.body.classList.add("nobg"); } catch {}
drawBg(); setCast(null);
document.querySelector("#searchBox .ic").innerHTML = ICON.search;
try { if (localStorage.getItem("ppd-pc-narrow")) document.body.classList.add("narrow"); } catch {}
try { setCardSize(localStorage.getItem("ppd-pc-card") || 165, false); } catch { setCardSize(165, false); }
Music.wire();
route();
