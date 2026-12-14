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
  const m = Math.round(ms / 60000);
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
function card(m, { wide = false, own = false } = {}) {
  known.set(String(m.ratingKey), m);
  const t = m.type, ep = t === "episode", season = t === "season";
  const sq = MUSIC.has(t) || t === "playlist";
  const pic = wide ? img(m.thumb || m.grandparentArt || m.art, 568, 320)
    : sq ? img(t === "playlist" ? m.composite || m.thumb : t === "track" ? m.parentThumb || m.thumb || m.grandparentThumb : m.thumb, 330, 330)
      : img(ep ? m.grandparentThumb || m.parentThumb || m.thumb : season ? m.thumb || m.parentThumb : m.thumb, 330, 495);
  let l1 = m.title || "", l2 = "", l3 = "";
  if (ep && own) { l2 = tr("Episode {n}", { n: m.index ?? "?" }); }
  else if (ep) { l1 = m.grandparentTitle || m.title; l2 = m.title || ""; l3 = `S${m.parentIndex ?? "?"} · E${m.index ?? "?"}`; }
  else if (season && own) { l2 = count(m.leafCount, N_("1 episode"), N_("{n} episodes")); }
  else if (season) { l1 = m.parentTitle || m.title; l2 = m.title || ""; }
  else if (t === "movie" || t === "show") l2 = m.year || "";
  else if (t === "album") { l2 = m.parentTitle || ""; l3 = m.year || ""; }
  else if (t === "track") { l2 = m.grandparentTitle || m.originalTitle || ""; l3 = m.parentTitle || ""; }
  else if (t === "collection") l2 = collectionText(m);
  else if (t === "playlist") l2 = itemsText(m.leafCount);
  const tip = [l1, l2, l3].filter(Boolean).join(" — ");
  return `<div class="card${wide ? " wide" : sq ? " sq" : ""}" data-key="${esc(m.ratingKey)}" data-type="${esc(t)}" title="${esc(tip)}">` +
    `<div class="im"${bg(pic)}>${badge(m)}${progress(m)}<div class="ov"><button class="play" data-play="1" title="${esc(m.viewOffset ? tr("Resume") : tr("Play"))}">${ICON.play}</button>` +
    (S && S.owned && (VIDEO.has(t) || t === "artist" || t === "album") ? `<button class="edit" data-edit="1" title="${esc(tr("Edit"))}">${ICON.pencil}</button>` : "") +
    `<button class="more" data-more="1" title="${esc(tr("More Actions"))}">${ICON.dots}</button></div></div>` +
    `<div class="t">${esc(l1)}</div>${l2 !== "" ? `<div class="s">${esc(l2)}</div>` : ""}${l3 !== "" ? `<div class="s">${esc(l3)}</div>` : ""}</div>`;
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
    el.outerHTML = grid && el.closest("#grid") ? cell(m, grid.view) : card(m, { wide: el.classList.contains("wide"), own });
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
  desktop.pcPlay(shuffle ? { key: String(vids[start].ratingKey), resume: false, at: 0 } : { key: String(vids[start].ratingKey), resume: true });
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
    desktop.pcPlay(fromStart ? { key: k, resume: false, at: 0 } : { key: k, resume: true });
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
      time: Math.round(audio.currentTime * 1000), duration: t.duration || Math.round((audio.duration || 0) * 1000) }).catch(() => {});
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
  const libs = pinnedVideoLibs();
  const [cont, perLib, hubs] = await Promise.all([
    api("/hubs/continueWatching", { count: 30 }).catch(() => null),
    libs.length ? api("/hubs/promoted", { contentDirectoryID: libs.join(","), count: 20, excludeContinueWatching: 1 }).catch(() => null) : null,
    api("/hubs", { count: 20, excludeContinueWatching: 1 }).catch(() => null),
  ]);
  if (!cont && !perLib && !hubs) throw new Error("no hubs");
  const cw = mc(cont).Hub || [];
  let rest = (perLib ? mc(perLib).Hub || [] : mc(hubs).Hub || []).filter((h) => !isContinue(h) || !cw.length);
  // (in your sidebar's order, like Plex)
  const at = (h) => { const m = (h.Metadata || [])[0]; const i = m ? libs.findIndex((k) => String(k) === String(m.librarySectionID)) : -1; return i < 0 ? 1e6 : i; };
  if (perLib) rest = rest.map((h, i) => [h, i]).sort((a, b) => at(a[0]) - at(b[0]) || a[1] - b[1]).map((x) => x[0]);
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
    return { head: { ...head, slider: true }, html: cols.length ? `<div class="tools"><span class="count">${cols.length}</span></div><div class="wrapgrid">${cols.map((m) => card({ ...m, type: "collection" })).join("")}</div>` : nothing() };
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
  for (const [k, f] of Object.entries(c.filters || {})) q[k] = f.v;
  const path = `/library/sections/${sec.key}/all`;
  const firstPage = mc(await api(path, { ...q, includeMeta: 1, "X-Plex-Container-Start": 0, "X-Plex-Container-Size": PAGE }));
  const meta = (firstPage.Meta && firstPage.Meta.Type) || libMeta.get(String(sec.key)) || [];
  if (meta.length) libMeta.set(String(sec.key), meta);
  const type = meta.find((t) => t.type === typeName) || meta.find((t) => t.active) || meta[0] || { title: sec.title, type: typeName };
  const sort = sortNow(type, c);
  const total = Number(firstPage.totalSize ?? firstPage.size) || 0;
  const music = sec.type === "artist";
  const mine = grid = { sec, path, q, total, loaded: new Set([0]), letters: null, view, type, meta, sort, music };
  if (sort.key === "titleSort" && total > 120) {
    api(`/library/sections/${sec.key}/firstCharacter`, { ...q, sort: sort.desc ? "titleSort:desc" : "titleSort" }).then((r) => { if (grid === mine) { mine.letters = mc(r).Directory || []; drawLetters(); } }).catch(() => {});
  }
  const sortTitle = ((type.Sort || []).find((s) => s.key === sort.key) || {}).title || tr("Title");
  const tb = (id, label) => `<button class="tb" data-tool="${id}">${esc(label)}${ICON.tri}</button>`;
  const ti = (id, icon, label) => `<button class="ti" data-tool="${id}" title="${esc(label)}">${icon}</button>`;
  const tools = `<div class="tools">${tb("filter", filterLabel(c))}${meta.length > 1 ? tb("type", type.title || "") : ""}${view === "table" ? "" : tb("sort", tr("By {what}", { what: sortTitle }))}` +
    `<span class="count">${total}</span><span class="grow"></span>` +
    (total ? ti("play", ICON.play, tr("Play")) + ti("shuffle", ICON.shuffle, tr("Shuffle")) + ti("addto", ICON.addto, tr("Add to…")) + ti("more", ICON.dotsH, tr("More")) : "") + "</div>";
  const th = (k, label, cls) => `<button class="${cls}${sort.key === k ? " on" : ""}" data-sortkey="${esc(k)}">${esc(label)}${sort.key === k ? `<i class="${sort.desc ? "dn" : "up"}">${ICON.down}</i>` : ""}</button>`;
  const header = view === "table" ? `<div class="thead"><span class="st"></span>${th("titleSort", tr("Title"), "t")}${th("year", tr("Year"), "c")}${th("duration", tr("Duration"), "c")}${th("addedAt", tr("Date Added"), "c")}<span class="more"></span></div>` : "";
  const cells = new Array(total).fill(placeholder(music, view));
  (firstPage.Metadata || []).forEach((m, i) => { cells[i] = cell(m, view); });
  return { head: { ...head, view, slider: view === "grid" }, html: tools + (total ? `${header}<div class="grid v-${view}" id="grid">${cells.join("")}</div><div class="az" id="az"></div>` : nothing()) };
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
        return [...off, ...vals.slice(0, 500).map((d) => ({ l: d.title, on: !!cur[f.filter] && String(cur[f.filter].v) === String(d.key), do: () => regrid({ filters: { ...cur, [f.filter]: { v: String(d.key), l: d.title } } }) }))];
      } }))];
  } else if (kind === "type") {
    rows = g.meta.map((t) => ({ l: t.title, on: t.type === g.type.type, do: () => { folderAt.delete(String(g.sec.key)); regrid({ type: t.type, filters: {}, sort: "" }); } }));
  } else if (kind === "sort") {
    rows = (g.type.Sort || []).map((s) => ({ l: s.title, on: s.key === g.sort.key, post: s.key === g.sort.key ? `<i class="dir ${g.sort.desc ? "dn" : "up"}">${ICON.down}</i>` : "",
      do: () => { const desc = s.key === g.sort.key ? !g.sort.desc : s.defaultDirection === "desc"; regrid({ sort: desc ? `${s.key}:desc` : s.key }); } }));
  } else if (kind === "view") {
    rows = VIEWS.map(([v, l]) => ({ l: tr(l), on: v === g.view, do: () => regrid({ view: v }) }));
    right = true;
  } else if (kind === "addto") {
    const uri = `server://${S.machineId}/com.plexapp.plugins.library${g.path}?${new URLSearchParams(g.q)}`;
    rows = [{ html: `<div class="mt">${esc(tr("Add to Playlist"))}</div>` }, { html: `<div class="state small"><div class="spin"></div></div>` }];
    right = true;
    playlistRows({ type: g.music ? "track" : "movie" }, uri).then((list) => { if (grid === g && !$("menu").hidden) { menuRows = [rows[0], ...list]; drawMenu($("menu"), menuRows); place($("menu"), r.right, r.bottom + 4, { right: true }); } }).catch(() => {});
  } else if (kind === "more") {
    rows = [{ l: tr("Play Next"), do: () => viewQueue(true) }, { l: tr("Add to Queue"), do: () => viewQueue(false) }];
    right = true;
  }
  openMenu(rows, right ? r.right : r.left, r.bottom + 4, { right });
  menuFrom = btn;
}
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

// ---- collections and playlists ----------------------------------------------------------------
async function collectionPage(key) {
  const [m, kids] = await Promise.all([
    api(`/library/collections/${key}`).then(first),
    api(`/library/collections/${key}/children`).then((r) => mc(r).Metadata || []),
  ]);
  if (!m) return { html: nothing() };
  const c = { ...m, type: "collection" };
  known.set(String(c.ratingKey), c);
  const sec = sections.find((s) => String(s.key) === String(m.librarySectionID));
  return { head: libHead(sec, m), html: `<div class="hero"${bg(img(m.art, 1600, 900))}></div><div class="item"><div class="detail"><div class="pcol"><div class="poster"${bg(img(m.thumb, 484, 726))}></div></div>` +
    `<div class="info"><h1>${esc(m.title)}</h1><div class="line"><span>${esc(itemsText(m.childCount ?? kids.length))}</span></div>` +
    `<div class="acts"><button class="playbtn" data-playkey="${esc(m.ratingKey)}" data-type="collection">${ICON.play}${esc(tr("Play"))}</button>` +
    `<button class="ib" data-playkey="${esc(m.ratingKey)}" data-type="collection" data-shuffle="1" title="${esc(tr("Shuffle"))}">${ICON.shuffle}</button></div>` +
    `<div class="summary">${esc(m.summary || "")}</div></div></div>` +
    `<div class="wrapgrid">${kids.filter(cardable).map((k) => card(k)).join("")}</div></div>` };
}
async function playlistsPage() {
  const lists = (mc(await api("/playlists")).Metadata || []).filter((p) => p.playlistType === "video" || p.playlistType === "audio").map((p) => ({ ...p, type: "playlist" }));
  return { head: { title: tr("Playlists"), sub: S.serverName || "" }, html: lists.length ? `<div class="wrapgrid" style="padding-top:8px">${lists.map((m) => card(m)).join("")}</div>` : nothing() };
}
async function playlistPage(key) {
  const [m, items] = await Promise.all([
    api(`/playlists/${key}`).then(first),
    api(`/playlists/${key}/items`).then((r) => mc(r).Metadata || []),
  ]);
  if (!m) return { html: nothing() };
  const pl = { ...m, type: "playlist" };
  known.set(String(pl.ratingKey), pl);
  const audio = m.playlistType === "audio";
  const line = [itemsText(m.leafCount ?? items.length), fmtDuration(m.duration)].filter(Boolean).map((x) => `<span>${esc(x)}</span>`).join("");
  return { head: { title: tr("Playlists"), go: "#/playlists", sub: S.serverName || "" }, tracks: audio ? items : [],
    html: `<div class="item"><div class="detail"><div class="pcol sq"><div class="poster"${bg(img(m.composite || m.thumb, 484, 484))}></div></div>` +
      `<div class="info"><h1>${esc(m.title)}</h1><div class="line">${line}</div>` +
      `<div class="acts"><button class="playbtn" data-playkey="${esc(m.ratingKey)}" data-type="playlist">${ICON.play}${esc(tr("Play"))}</button>` +
      `<button class="ib" data-playkey="${esc(m.ratingKey)}" data-type="playlist" data-shuffle="1" title="${esc(tr("Shuffle"))}">${ICON.shuffle}</button></div>` +
      `<div class="summary">${esc(m.summary || "")}</div></div></div>` +
      (audio ? tracksHtml(items, { artist: true }) : `<div class="wrapgrid">${items.filter(cardable).map((k) => card(k)).join("")}</div>`) + "</div>" };
}

// ---- a title's page ----------------------------------------------------------------------------
const tags = (list, n = 4) => (list || []).slice(0, n).map((t) => t.tag).filter(Boolean).join(", ");
const libHead = (sec, m) => ({ lib: sec ? String(sec.key) : "", title: (sec && sec.title) || (m && m.librarySectionTitle) || "", sub: S.serverName || "", go: sec ? `#/lib/${sec.key}/${libChoice(sec.key).tab || "rec"}` : "" });
const isSeen = (m) => (m.type === "show" || m.type === "season" ? (Number(m.leafCount) || 0) > 0 && (Number(m.viewedLeafCount) || 0) >= (Number(m.leafCount) || 0) : !!m.viewCount && !m.viewOffset);
function streamsOf(m) {
  const part = m.Media && m.Media[0] && m.Media[0].Part && m.Media[0].Part[0];
  const st = (part && part.Stream) || [];
  const pick = (type) => st.filter((s) => s.streamType === type);
  return { part, media: m.Media && m.Media[0], video: pick(1), audio: pick(2), subs: pick(3) };
}
async function itemPage(key) {
  const m = await api(`/library/metadata/${key}`, { includeOnDeck: 1 }).then(first);
  if (!m) return { html: nothing() };
  if (m.type === "track" && m.parentRatingKey) { history.replaceState(null, "", `#/item/${m.parentRatingKey}`); return itemPage(m.parentRatingKey); }
  if (m.type === "collection") { history.replaceState(null, "", `#/col/${m.ratingKey}`); return collectionPage(m.ratingKey); }
  known.set(String(m.ratingKey), m);
  const sec = sections.find((s) => String(s.key) === String(m.librarySectionID));
  if (m.type === "artist" || m.type === "album") return musicPage(m, sec);
  const ep = m.type === "episode", season = m.type === "season", show = m.type === "show";
  const [kids, related] = await Promise.all([
    show || season ? api(`/library/metadata/${key}/children`).then((r) => mc(r).Metadata || []).catch(() => []) : [],
    m.type === "movie" || show ? api(`/hubs/metadata/${key}/related`, { count: 12 }).then((r) => mc(r).Hub || []).catch(() => []) : [],
  ]);
  const art = img(m.art || m.grandparentArt || m.parentArt, 1600, 900);
  const poster = ep ? img(m.thumb, 760, 428) : img(m.thumb || m.parentThumb || m.grandparentThumb, 484, 726);
  const crumb = ep ? `<div class="crumb"><a data-go="#/item/${esc(m.grandparentRatingKey)}">${esc(m.grandparentTitle)}</a><span>›</span><a data-go="#/item/${esc(m.parentRatingKey)}">${esc(m.parentTitle || tr("Season {n}", { n: m.parentIndex }))}</a></div>`
    : season ? `<div class="crumb"><a data-go="#/item/${esc(m.parentRatingKey)}">${esc(m.parentTitle)}</a></div>` : "";
  const by = m.type === "movie" && tags(m.Director, 2) ? `<div class="by">${esc(tr("Directed by {name}", { name: tags(m.Director, 2) }))}</div>`
    : ep ? `<div class="by">${esc([m.parentIndex != null ? tr("Season {n}", { n: m.parentIndex }) : "", m.index != null ? tr("Episode {n}", { n: m.index }) : ""].filter(Boolean).join(" · "))}</div>` : "";
  const leaves = Number(m.leafCount) || 0, seen = Number(m.viewedLeafCount) || 0;
  const genres = (m.Genre || []).map((g) => g.tag).filter(Boolean);
  const line = [
    m.contentRating ? `<span class="tag">${esc(m.contentRating)}</span>` : "",
    ep && m.originallyAvailableAt ? esc(m.originallyAvailableAt) : m.year && !season ? esc(m.year) : "",
    m.duration && LEAF.has(m.type) ? esc(fmtDuration(m.duration)) : "",
    show && m.childCount ? esc(count(m.childCount, N_("1 season"), N_("{n} seasons"))) : "",
    season && leaves ? esc(count(leaves, N_("1 episode"), N_("{n} episodes"))) : "",
    genres.length ? esc(genres.length > 3 ? tr("{list}, and more", { list: genres.slice(0, 2).join(", ") }) : genres.join(", ")) : "",
    m.audienceRating || m.rating ? `<span class="star">★ ${esc(Number(m.audienceRating || m.rating).toFixed(1))}</span>` : "",
  ].filter(Boolean).map((x) => (x.startsWith("<span") ? x : `<span>${x}</span>`)).join("");
  // under the poster, like Plex: watched, how much is left, or what's next
  const deck = m.OnDeck && m.OnDeck.Metadata ? (Array.isArray(m.OnDeck.Metadata) ? m.OnDeck.Metadata[0] : m.OnDeck.Metadata) : null;
  const under = isSeen(m) ? `${ICON.check}<span>${esc(tr("Watched"))}</span>`
    : m.viewOffset && m.duration ? `<span>${esc(tr("{time} left", { time: fmtDuration(m.duration - m.viewOffset) }))}</span>`
      : deck ? `<span>${esc(tr("On Deck"))} — S${esc(deck.parentIndex ?? "?")} · E${esc(deck.index ?? "?")}</span>` : "";
  const resume = !!m.viewOffset || (show && seen > 0 && seen < leaves) || (season && seen > 0 && seen < leaves);
  const acts = `<div class="acts"><button class="playbtn" data-playkey="${esc(m.ratingKey)}" data-type="${esc(m.type)}">${ICON.play}${esc(resume ? tr("Resume") : tr("Play"))}</button>` +
    `<button class="ib${isSeen(m) ? " on" : ""}" data-watch="${esc(m.ratingKey)}" title="${esc(isSeen(m) ? tr("Mark as Unwatched") : tr("Mark as Watched"))}">${ICON.checkCircle}</button>` +
    (S.owned ? `<button class="ib" data-editkey="${esc(m.ratingKey)}" title="${esc(tr("Edit"))}">${ICON.pencil}</button>` : "") +
    `<button class="ib" data-sharekey="${esc(m.ratingKey)}" title="${esc(tr("Share…"))}">${ICON.share}</button>` +
    `<button class="ib dots" data-moreof="${esc(m.ratingKey)}" title="${esc(tr("More Actions"))}">${ICON.dotsH}</button></div>`;
  const st = streamsOf(m);
  const media = st.media;
  const res = media && media.videoResolution ? (/^\d+$/.test(media.videoResolution) ? `${media.videoResolution}p` : String(media.videoResolution).toUpperCase()) : "";
  const selAudio = st.audio.find((s) => s.selected) || st.audio[0], selSub = st.subs.find((s) => s.selected);
  const facts = !LEAF.has(m.type) ? "" : [
    [tr("Video"), media ? `${res}${media.videoCodec ? ` (${String(media.videoCodec).toUpperCase()})` : ""}` : ""],
    [tr("Audio"), selAudio ? selAudio.displayTitle || selAudio.title || "" : ""],
    [tr("Subtitles"), st.part ? (selSub ? selSub.displayTitle || selSub.title || "" : st.subs.length ? tr("Off") : tr("None")) : ""],
  ].filter(([, v]) => v).map(([k, v]) => `<b>${esc(k)}</b><span>${esc(v)}</span>`).join("");
  let below = "";
  if (show && kids.length) {
    below += `<section class="hub" data-own="1"><div class="hh"><h2>${esc(tr("Seasons"))}</h2></div><div class="wrapgrid">${kids.filter((k) => k.type === "season").map((k) => card(k, { own: true })).join("")}</div></section>`;
  }
  if (season && kids.length) {
    below += `<section class="hub" data-own="1"><div class="hh"><h2>${esc(tr("Episodes"))}</h2></div><div class="wrapgrid">${kids.map((k) => card(k, { wide: true, own: true })).join("")}</div></section>`;
  }
  const roles = (m.Role || []).slice(0, 20);
  if (roles.length) {
    below += `<section class="hub"><div class="hh"><h2>${esc(tr("Cast & Crew"))}</h2><span class="grow"></span>` +
      `<button class="pg" data-scroll="-1">${ICON.left}</button><button class="pg" data-scroll="1">${ICON.right}</button></div><div class="row">` +
      roles.map((r) => `<div class="card round person"><div class="im"${bg(img(r.thumb, 330, 330))}></div><div class="t">${esc(r.tag)}</div><div class="s">${esc(r.role || "")}</div></div>`).join("") + "</div></section>";
  }
  below += related.map((h) => hubHtml(h)).join("");
  const title = m.title;
  return { head: libHead(sec, m), html: `<div class="hero"${bg(art)}></div><div class="item"><div class="detail"><div class="pcol${ep ? " wide" : ""}">` +
    `<div class="poster"${bg(poster)}>${badge(m)}${progress(m)}</div>${under ? `<div class="under">${under}</div>` : ""}</div>` +
    `<div class="info">${crumb}<h1>${esc(title)}</h1>${by}<div class="line">${line}</div>${acts}<div class="summary">${esc(m.summary || "")}</div>` +
    `${facts ? `<div class="facts">${facts}</div>` : ""}</div></div>${below}</div>` };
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
  return { head: libHead(sec, m), tracks: album ? kids : [],
    html: `<div class="hero"${bg(img(m.art || m.parentArt, 1600, 900))}></div><div class="item"><div class="detail"><div class="pcol sq"><div class="poster"${bg(img(m.thumb || m.parentThumb, 484, 484))}></div></div>` +
      `<div class="info">${crumb}<h1>${esc(m.title)}</h1><div class="line">${line}</div>${acts}<div class="summary">${esc(m.summary || "")}</div></div></div>${below}</div>` };
}

// ---- Search ------------------------------------------------------------------------------------
async function searchPage(text) {
  const hubs = mc(await api("/hubs/search", { query: text, limit: 30 })).Hub || [];
  const html = hubs.map((h) => {
    const items = (h.Metadata || []).filter(cardable);
    return items.length ? `<section class="hub"><div class="hh"><h2>${esc(h.title || "")}<small>${items.length}</small></h2></div><div class="wrapgrid">${items.map((m) => card(m)).join("")}</div></section>` : "";
  }).join("");
  return { head: { title: tr("Results for “{text}”", { text }) }, html: html || stateHtml(`<b>${esc(tr("No results"))}</b>`) };
}

// ---- menus, like Plex's: the ⋮ on a card (also right-click), your account -----------------------------
// An item: { l, do, sub } (a row; sub gives a second menu beside it), { sep }, { html } (shown as is).
let menuRows = [], subRows = [], menuCard = null;
function drawMenu(el, items) {
  el.innerHTML = items.map((it, i) => (it.sep ? "<hr>" : it.html != null ? it.html
    : `<button data-i="${i}" class="${it.cls || ""}${it.on ? " on" : ""}">${it.pre || ""}<span>${esc(it.l)}</span>${it.post || ""}${it.sub ? ICON.chev : ""}</button>`)).join("");
}
function place(el, x, y, { right = false } = {}) {
  el.hidden = false;
  el.style.left = "0px"; el.style.top = "0px";
  const w = el.offsetWidth, h = el.offsetHeight;
  el.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, right ? x - w : x))}px`;
  el.style.top = `${Math.max(8, Math.min(innerHeight - h - 8, y))}px`;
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
// Add to → your playlists of that kind, and a new one
async function playlistRows(m, uri = itemUri(m.ratingKey)) {
  const kind = MUSIC.has(m.type) ? "audio" : "video";
  const lists = (mc(await api("/playlists", { playlistType: kind })).Metadata || []).filter((p) => !p.smart);
  return [
    ...lists.map((p) => ({ l: p.title, do: async () => {
      const r = await desktop.tvApiSend("PUT", `/playlists/${p.ratingKey}/items`, { uri }).catch(() => null);
      toast(r ? tr("Added to {name}", { name: p.title }) : tr("Couldn't change this"));
    } })),
    ...(lists.length ? [{ sep: true }] : []),
    { l: tr("New Playlist…"), stay: true, do: () => {
      subRows = [{ html: `<div class="pin"><span>${esc(tr("New Playlist…"))}</span><input type="text" id="newList" maxlength="80" placeholder="${esc(tr("Name"))}"></div>` }];
      drawMenu($("sub"), subRows);
      const inp = $("newList");
      inp.focus();
      inp.addEventListener("keydown", async (e) => {
        if (e.key !== "Enter" || !inp.value.trim()) return;
        const title = inp.value.trim();
        closeMenus();
        const r = await desktop.tvApiSend("POST", "/playlists", { type: kind, title, smart: 0, uri }).catch(() => null);
        toast(r ? tr("Added to {name}", { name: title }) : tr("Couldn't change this"));
      });
    } },
  ];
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
  if (["movie", "episode", "season", "show"].includes(m.type)) {
    rows.push({ l: tr("Play Next"), do: () => queueAdd(m, true) }, { l: tr("Add to Queue"), do: () => queueAdd(m, false) });
    const n = PlayQueue.items().length;
    if (n) rows.push({ l: tr("Clear the queue ({n})", { n }), do: () => { PlayQueue.clear(); toast(tr("Queue cleared")); } });
  }
  if (video || music) rows.push({ l: tr("Add to Playlist"), sub: () => playlistRows(m) });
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
function setHead({ title = "", sub = "", go: to = "", tabs = [], actions = "", view = "", slider = true } = {}) {
  $("size").hidden = !slider;
  $("viewBtn").hidden = !view;
  if (view) $("viewBtn").innerHTML = (view === "table" ? ICON.vtable : view === "detail" ? ICON.vdetail : ICON.vgrid) + ICON.down;
  $("headL").innerHTML = title ? `<span class="ht"><a${to ? ` data-go="${esc(to)}"` : ""}>${esc(title)}</a>${sub ? `<small>${esc(sub)}</small>` : ""}</span>` +
    (actions ? `<button class="hb" data-sidemore="${esc(actions)}" title="${esc(tr("More Actions"))}">${ICON.dots}</button>` : "") : "";
  $("headTabs").innerHTML = tabs.map((t) => `<button class="tab${t.on ? " on" : ""}" data-go="${esc(t.go)}">${esc(t.label)}</button>`).join("");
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
  const hash = /^#\/(home|lib|item|col|playlists|pl|search)(\/|$)/.test(location.hash) ? location.hash : "#/home";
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
    fitRows(); drawLetters(); drawSide(); drawNav(); Music.mark();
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
  const tool = t.closest("[data-tool]"), again = tool && menuFrom === tool && !$("menu").hidden;
  closeMenus();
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
    if (sec) { saveLibChoice(sec.key, { type: sec.type, filters, sort: "" }); go(`#/lib/${sec.key}/all`); }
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
  if (web) { desktop.pcOpenWeb({ kind: web.dataset.web, key: web.dataset.key }); return; }
  const scroll = t.closest("[data-scroll]");
  if (scroll) { const row = scroll.closest(".hub").querySelector(".row"); row.scrollBy({ left: Number(scroll.dataset.scroll) * row.clientWidth * 0.9, behavior: "smooth" }); return; }
  const letter = t.closest("#az button");
  if (letter) { const cell = $("grid") && $("grid").children[Number(letter.dataset.idx)]; if (cell) { main.scrollTop = cell.offsetTop - 10; gridVisible(); } return; }
  const pk = t.closest("[data-playkey]");
  if (pk) { playKey(pk.dataset.playkey, pk.dataset.type, { shuffle: pk.dataset.shuffle === "1" }); return; }
  const watch = t.closest("[data-watch]");
  if (watch) { const m = known.get(watch.dataset.watch); if (m) setWatched(m, !isSeen(m)); return; }
  const moreOf = t.closest("[data-moreof]");
  if (moreOf) { const m = known.get(moreOf.dataset.moreof); const r = moreOf.getBoundingClientRect(); if (m) { e.stopPropagation(); openMenu(itemMenu(m, { onOwnPage: true }), r.left, r.bottom + 4); } return; }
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
$("viewBtn").addEventListener("click", (e) => { e.stopPropagation(); if (menuFrom === $("viewBtn") && !$("menu").hidden) closeMenus(); else toolMenu("view", $("viewBtn")); });

let searchTimer = null;
$("search").addEventListener("input", () => {
  const text = $("search").value.trim();
  $("searchClear").hidden = !$("search").value;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    if (text.length >= 2) {
      const h = `#/search/${encodeURIComponent(text)}`;
      if (location.hash.startsWith("#/search/")) { history.replaceState(null, "", h); route(); } else location.hash = h;
    } else if (!text && location.hash.startsWith("#/search/")) history.back();
  }, 320);
});
$("searchClear").addEventListener("click", () => { $("search").value = ""; $("searchClear").hidden = true; $("search").focus(); if (location.hash.startsWith("#/search/")) history.back(); });
addEventListener("keydown", (e) => {
  const typing = e.target instanceof HTMLInputElement && e.target.type !== "range";
  if (e.key === "Escape") {
    if (!$("info").hidden) { closeInfo(); return; }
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
$("navFull").innerHTML = ICON.full; $("navActivity").innerHTML = ICON.pulse;
document.querySelector("#searchBox .ic").innerHTML = ICON.search;
try { if (localStorage.getItem("ppd-pc-narrow")) document.body.classList.add("narrow"); } catch {}
try { setCardSize(localStorage.getItem("ppd-pc-card") || 165, false); } catch { setCardSize(165, false); }
Music.wire();
route();
