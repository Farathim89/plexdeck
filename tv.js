// SPDX-License-Identifier: GPL-3.0-or-later
// ===========================================================================
// TV mode — a controller-first Plex interface, built like Plex's TV apps.
//
//  Side menu (profile, Search, Home, Watchlist, libraries): open on start,
//  folds to an icon rail; moving through it loads each library live.
//  Hero: the focused item's art, title and details, updating as you move.
//  Rows: the focused row stays at a fixed height; each row remembers your spot.
//  Back: top row → side menu → Home (and stays there).
//  Show pages: season tabs, episode strip, Resume / From start / Watched.
//  Play hands over to Plex's player (with the controller layer) and returns.
// ===========================================================================

const desktop = window.ppDesktop;   // tr() / N_(): PlexDeck's language, from i18n-dom.js
const $ = (id) => document.getElementById(id);
const stage = $("stage");

let S = null;               // session: { uri, token, machineId, serverName, user }
let sections = [];          // libraries
let menuItems = [];         // [{ id, label, icon, open() }]
let menuIndex = 0;
let menuOpen = true;
let menuScroll = 0;            // how far the menu list is scrolled
let currentMenuId = "home";
let page = null;            // the page on screen
const stack = [];           // pages to go Back to
let overlayOpen = false;

// ---- the stage, scaled to the window --------------------------------------------
// Laid out for a 1920-wide TV screen. Interface Size (Settings → Experience, the tvTextSize key)
// changes that width: at 130 % the stage is 1920 / 1.3 wide and scaled up more, so everything grows
// and rows hold fewer cards — like a TV's own display size setting. Text Size (fontScale: --ts)
// only the letters, Card Size (cardScale: --cs) only the cards in rows and grids (tv.css).
let textScale = 1, STAGE_W = 1920, gridGen = 0;   // gridGen: +1 when the stage width (or card size) changes
let fontScale = 1, cardScale = 1;
function fit() {
  const w = Math.round(1920 / textScale);
  if (w !== STAGE_W) { STAGE_W = w; gridGen++; }
  stage.style.width = `${STAGE_W}px`;
  const scale = innerWidth / STAGE_W, h = innerHeight / scale;
  stage.style.transform = `scale(${scale})`;
  stage.style.height = `${h}px`;
  stage.style.setProperty("--short", `${Math.max(0, 1080 - h)}px`);   // height lost to bigger text (see tv.css)
  // how much shorter: a little (≥ ~115 %), or very (≥ ~150 % on a 16:9 screen) — see tv.css
  document.body.classList.toggle("short", 1080 - h > 100);
  document.body.classList.toggle("shortest", 1080 - h > 300);
  layoutGen++;   // pages kept in memory work out their rows' place again
  if (typeof page !== "undefined" && page) fitLayout(page);
}
let layoutGen = 0;
// On a shorter stage the hero and the rows can't keep their 100 % places: the hero goes under
// the tab bar (library tabs, seasons) and the rows under the hero, with room for the highlight.
// Within a page the rows only ever move down (not up and down as you move between items).
function fitLayout(p) {
  const hero = $("hero"), win = $("rowsWindow"), tabs = $("tabs");
  hero.style.top = ""; win.style.top = "";
  // a show's page (tv.css body.series): the buttons right under its details, beside the poster,
  // and the seasons below the poster (the buttons' row grows to reach past it)
  const first = $("rows").firstElementChild;
  if (first) first.style.minHeight = "";
  if (document.body.classList.contains("series") && !document.body.classList.contains("series-down") && hero.offsetHeight) {
    const poster = $("heroPoster");
    // (a person's page has no buttons' row: their titles go below the photo)
    if (document.body.classList.contains("person")) { win.style.top = `${hero.offsetTop + Math.max(hero.offsetHeight, poster.offsetHeight) + 12}px`; return; }
    const top = hero.offsetTop + hero.offsetHeight + 12;
    win.style.top = `${top}px`;
    // (+12: #rows inside the window; 60: the row's margin below; 24: air above the seasons' title)
    if (first) first.style.minHeight = `${Math.max(0, hero.offsetTop + poster.offsetHeight + 24 - 60 - 12 - top)}px`;
    return;
  }
  if (!document.body.classList.contains("short") || document.body.classList.contains("no-hero") || !hero.offsetHeight) return;
  if (tabs.children.length && tabs.offsetHeight) {
    const min = tabs.offsetTop + tabs.offsetHeight + 18;
    if (hero.offsetTop < min) hero.style.top = `${min}px`;
  }
  const kept = p && p.rowsMin && p.rowsMin.gen === layoutGen ? p.rowsMin.top : 0;
  const need = Math.max(hero.offsetTop + hero.offsetHeight + 8, kept);   // (+12 inside the window, see tv.css)
  if (p) p.rowsMin = { gen: layoutGen, top: need };
  if (win.offsetTop < need) win.style.top = `${need}px`;
}
// A new stage width (Text Size): a page's grids count their cards again the next time it's shown
// (pages kept in memory too — a library's tabs, pages further back).
function resizePage(p) {
  if (!p) return;
  p.gridGen = gridGen;
  if (p.onResize) p.onResize();
  else { p.rendered = false; drawPage(p); freshen(p); }
}
// How many cards fit across a grid row (cards `step` apart; `reserve` keeps room on the right).
const perRow = (step, reserve = 40) => Math.max(3, Math.floor((STAGE_W - 128 - reserve) / (step * cardScale)));
// Poster grids (Browse, Collections, a genre…): as many as fit at full size, never fewer than 5 —
// at a bigger Text Size the posters get a little narrower instead of dropping to 4 (or 3) a row.
// { per: posters a row, cw: their width }
function gridFit(reserve = 40) {
  const room = (STAGE_W - 128 - reserve) / cardScale;   // (in the cards' own size, see Card Size)
  const per = Math.max(5, Math.floor(room / 248));
  return { per, cw: Math.min(220, Math.floor(room / per) - 28) };
}
addEventListener("resize", fit);
fit();

// ---- clock ----------------------------------------------------------------------
function tick() {
  const t = new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  $("clock").textContent = t;
  if ($("pClock")) $("pClock").textContent = t;
}
setInterval(tick, 10000); tick();

// ---- server data ----------------------------------------------------------------
const api = (path, params) => desktop.tvApi(path, params);
const mc = (r) => (r && r.MediaContainer) || {};
function img(path, w, h) {
  if (!path || !S) return "";
  if (/^https?:/.test(path)) return path;   // Plex's online artwork (Watchlist)
  const url = /^https?:/.test(path) ? path : path;
  return `${S.uri}/photo/:/transcode?width=${w}&height=${h}&minSize=1&upscale=1&url=${encodeURIComponent(url)}&X-Plex-Token=${S.token}`;
}
function fmtDuration(ms) {
  if (!ms) return "";
  const m = Math.round(ms / 60000);
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
}
function fmtDate(d) {
  if (!d) return "";
  const t = new Date(d);
  return isNaN(t) ? "" : t.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
}
const esc = (t) => String(t ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

// One shape for every item the server returns.
function norm(m) {
  const t = m.type;
  const ep = t === "episode";
  const season = t === "season";
  return {
    raw: m, key: m.ratingKey, type: t,
    title: ep ? m.grandparentTitle : season ? m.parentTitle : m.title,
    sub: ep ? m.title : season ? m.title : t === "album" ? (m.parentTitle || "") : "",
    epTitle: m.title,
    poster: ep ? (m.grandparentThumb || m.parentThumb || m.thumb) : season ? (m.thumb || m.parentThumb) : (m.thumb || m.composite),
    still: m.thumb,
    art: ep ? (m.grandparentArt || m.art) : season ? (m.parentArt || m.art) : m.art,
    year: m.year, duration: m.duration, rating: m.contentRating, date: m.originallyAvailableAt,
    summary: m.summary || "", offset: m.viewOffset || 0, viewCount: m.viewCount || 0,
    leafCount: m.leafCount, viewedLeafCount: m.viewedLeafCount,
    seasonNo: m.parentIndex, epNo: m.index,
    showKey: ep ? m.grandparentRatingKey : season ? m.parentRatingKey : (t === "show" ? m.ratingKey : null),
    seasonKey: ep ? m.parentRatingKey : season ? m.ratingKey : null,
    genres: (m.Genre || []).map((g) => g.tag).slice(0, 3),
    cast: (m.Role || []).map((r) => r.tag).slice(0, 3),
    directors: (m.Director || []).map((d) => d.tag).slice(0, 2),
    // critic / audience scores, like Plex shows them (Rotten Tomatoes, IMDb, TMDB)
    rates: (m.Rating && m.Rating.length ? m.Rating.map((r) => [r.value, r.image]) : [[m.rating, m.ratingImage], [m.audienceRating, m.audienceRatingImage]])
      .filter(([v, i]) => v != null && i).map(([v, i]) => ({ v: Number(v), i })),
    // the title as artwork (Plex's clear logo), like the new Plex
    logo: ((m.Image || []).find((x) => x.type === "clearLogo") || {}).url || "",
    blur: m.UltraBlurColors || null,
    childCount: m.childCount,
    square: ["artist", "album", "track", "photo", "photoalbum"].includes(t),
    guid: m.guid,
  };
}
const watched = (it) => ["artist", "album", "track", "photo", "photoalbum", "playlist", "collection"].includes(it.type) ? false
  : (it.type === "show" || it.type === "season")
  ? it.leafCount > 0 && it.viewedLeafCount >= it.leafCount
  : it.viewCount > 0 && !it.offset;

// ---- hero + background ----------------------------------------------------------
let artToken = 0;
function showHero(it) {
  if (!it) return;
  const logoSrc = !it.logo || !S || lastPrefs.heroTitle === "text" ? "" : /^https?:/.test(it.logo) ? it.logo   // (Discover: Plex's online artwork)
    : `${S.uri}${it.logo}${it.logo.includes("?") ? "&" : "?"}X-Plex-Token=${S.token}`;
  const title = $("heroTitle");
  title.classList.toggle("logo", !!logoSrc);
  if (logoSrc) title.innerHTML = `<img src="${esc(logoSrc)}" alt="${esc(it.title || "")}">`;
  else title.textContent = it.title || "";
  // a long title takes two lines (tv.css), in smaller letters when it needs more than two
  title.classList.remove("long");
  if (!logoSrc && title.scrollHeight > parseFloat(getComputedStyle(title).lineHeight) * 2.5) title.classList.add("long");
  $("heroSub").textContent = it.sub || "";
  const meta = [];
  if (it.type === "episode") {
    meta.push(`S${it.seasonNo ?? "?"} • E${it.epNo ?? "?"}`);
    if (it.date) meta.push(fmtDate(it.date));
  } else if (it.year) meta.push(it.year);
  if (it.facts) meta.push(...it.facts);   // (a person: how many of their titles you have)
  if (it.duration) meta.push(fmtDuration(it.duration));
  if (it.details && it.genres.length) meta.push(it.genres.join(", "));
  if (it.type === "show" && it.childCount) meta.push(it.childCount > 1 ? tr("{n} seasons", { n: it.childCount }) : tr("1 season"));
  let chips = "";
  if (it.offset && it.duration) chips = `<span class="chip"><i class="ring"></i>${esc(tr("{time} left", { time: fmtDuration(it.duration - it.offset) }))}</span>`;
  else if (watched(it)) chips = `<span class="chip">✓ ${esc(tr("Watched"))}</span>`;
  $("heroMeta").innerHTML = meta.map((x) => `<span>${esc(x)}</span>`).join("") + (it.rating ? `<span class="cr">${esc(it.rating)}</span>` : "") + chips;
  $("heroLine").textContent = it.details ? "" : "";
  $("heroRates").innerHTML = it.details ? (it.rates || []).map(rateHtml).join("") : "";
  $("heroSummary").textContent = it.summary;
  // details pages say who directed it (like Plex); rows show the cast
  $("heroCast").textContent = it.details && it.directors && it.directors.length ? tr("Directed by {names}", { names: it.directors.join(", ") }) : it.cast.join(", ");
  setArt(it);
}
// "rrggbb" darkened to `k` of its brightness → "#rrggbb"
function shadeHex(hex, k) {
  const n = parseInt(String(hex || "202020").replace("#", "").slice(0, 6), 16) || 0x202020;
  const ch = (s) => Math.round(((n >> s) & 255) * k).toString(16).padStart(2, "0");
  return `#${ch(16)}${ch(8)}${ch(0)}`;
}
// A score with its source's mark: Rotten Tomatoes (tomato / splat, popcorn), IMDb, TMDB.
function rateHtml({ v, i }) {
  const pct = `${Math.round(v * 10)}%`;
  if (/rottentomatoes/.test(i)) {
    const audience = /upright|spilled/.test(i), bad = /rotten|spilled/.test(i);
    const mark = audience ? `<i class="rt-pop ${bad ? "bad" : ""}"></i>` : `<i class="rt-tom ${bad ? "bad" : ""}"></i>`;
    return `<span class="rate">${mark}${pct}</span>`;
  }
  if (/imdb/.test(i)) return `<span class="rate"><b class="rt-imdb">IMDb</b>${Number(v).toFixed(1)}</span>`;
  if (/themoviedb/.test(i)) return `<span class="rate"><b class="rt-tmdb">TMDB</b>${Number(v).toFixed(1)}</span>`;
  return `<span class="rate">${pct}</span>`;
}
function setArt(it) {
  const my = ++artToken;
  const im = $("artImg");
  const src = img(it.art, 1340, 780);
  // Plex's colours for the artwork: the page is tinted with them and the picture fades into
  // that tint (not into black), like Plex's TV app.
  if (it.blur) {
    const c = it.blur;
    $("bg").style.background = `linear-gradient(135deg, ${shadeHex(c.topLeft, .5)} 0%, ${shadeHex(c.bottomLeft || c.topLeft, .42)} 55%, ${shadeHex(c.bottomRight, .55)} 100%)`;
    $("bg").style.filter = "";
    stage.style.setProperty("--tint", shadeHex(c.topLeft, .5));
    stage.style.setProperty("--tint2", shadeHex(c.bottomLeft || c.topLeft, .42));
  } else {
    $("bg").style.background = ""; $("bg").style.filter = "";
    stage.style.removeProperty("--tint"); stage.style.removeProperty("--tint2");
  }
  if (!src) { im.classList.remove("on"); return; }
  if (im.dataset.src === src) return;
  const pre = new Image();
  pre.onload = () => { if (my !== artToken) return; im.src = src; im.dataset.src = src; im.classList.add("on"); };
  pre.onerror = () => { if (my === artToken) im.classList.remove("on"); };
  im.classList.remove("on");
  setTimeout(() => { if (my === artToken) pre.src = src; }, 120);   // don't fetch every art while scrolling fast
}

// ---- icons --------------------------------------------------------------------------
const ICON = {
  search: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg>',
  home: '<svg viewBox="0 0 24 24"><path d="M3 11l9-7 9 7v9a1 1 0 01-1 1h-5v-6H9v6H4a1 1 0 01-1-1z"/></svg>',
  watchlist: '<svg viewBox="0 0 24 24"><path d="M6 3h12v18l-6-4-6 4z"/></svg>',
  movie: '<svg viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M7 3v18M17 3v18M3 8h4M3 12h4M3 16h4M17 8h4M17 12h4M17 16h4"/></svg>',
  show: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="13" rx="2"/><path d="M8 21h8"/></svg>',
  artist: '<svg viewBox="0 0 24 24"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>',
  photo: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M21 17l-5-5-9 7"/></svg>',
  play: '<svg class="solid" viewBox="0 0 24 24"><path d="M7 4l14 8-14 8z"/></svg>',
  restart: '<svg viewBox="0 0 24 24"><path d="M3 12a9 9 0 109-9 9 9 0 00-6.4 2.6L3 8"/><path d="M3 3v5h5"/></svg>',
  check: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M8 12l3 3 5-6"/></svg>',
  brush: '<svg viewBox="0 0 24 24"><path d="M18.4 2.6a2 2 0 012.9 2.9L13 13.8l-2.8-2.8z"/><path d="M10.2 11a3.4 3.4 0 00-4.8 0C4 12.4 4.8 14.3 3 16.4c2.9.9 6.3 1 7.9-.6a3.4 3.4 0 00-.7-4.8z"/></svg>',
  live: '<svg viewBox="0 0 24 24"><rect x="3" y="7" width="18" height="12" rx="2"/><path d="M8 3l4 4 4-4"/></svg>',
  discover: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M15.5 8.5l-2 5-5 2 2-5z"/></svg>',
  user: '<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 21c1-4 4.5-6 8-6s7 2 8 6"/></svg>',
  settings: '<svg class="solid" viewBox="0 0 24 24"><path d="M19.4 13a7.6 7.6 0 000-2l2.1-1.6-2-3.5-2.5 1a7.3 7.3 0 00-1.7-1L15 3h-4l-.4 2.7a7.3 7.3 0 00-1.7 1l-2.5-1-2 3.5L6.6 11a7.6 7.6 0 000 2l-2.1 1.6 2 3.5 2.5-1a7.3 7.3 0 001.7 1L11 21h4l.4-2.7a7.3 7.3 0 001.7-1l2.5 1 2-3.5zM13 15.5a3.5 3.5 0 113.5-3.5 3.5 3.5 0 01-3.5 3.5z" fill-rule="evenodd"/></svg>',
  list: '<svg viewBox="0 0 24 24"><path d="M8 6h13M8 12h13M8 18h13M3.5 6h.5M3.5 12h.5M3.5 18h.5"/></svg>',
  more: '<svg class="solid" viewBox="0 0 24 24"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>',
  back: '<svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg>',
  update: '<svg viewBox="0 0 24 24"><path d="M12 3v12M7 10l5 5 5-5M4 17v3h16v-3"/></svg>',
  plexmark: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><path d="M9.6 6.5h2.8l3.6 5.5-3.6 5.5H9.6l3.6-5.5z"/></svg>',
  chev: '<svg viewBox="0 0 24 24"><path d="M9 5l7 7-7 7"/></svg>',
  lists: '<svg class="solid" viewBox="0 0 24 24"><path d="M8 3h11a1 1 0 011 1v17l-6.5-4L7 21V4a1 1 0 011-1z" opacity=".55"/><path d="M5 6h10a1 1 0 011 1v15l-5.5-3.5L5 22V7a1 1 0 011-1z" transform="translate(-1 -1)"/></svg>',
  bookmark: '<svg viewBox="0 0 24 24"><path d="M6 3h12v18l-6-4-6 4z"/></svg>',
  star: '<svg viewBox="0 0 24 24"><path d="M12 3l2.8 5.8 6.2.9-4.5 4.4 1 6.3L12 17.5 6.5 20.4l1-6.3L3 9.7l6.2-.9z"/></svg>',
  dots: '<svg class="solid" viewBox="0 0 24 24"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></svg>',
  sort: '<svg viewBox="0 0 24 24"><path d="M4 6h9M4 11h6M4 16h4M17 4v16M14 17l3 3 3-3"/></svg>',
  burger: '<svg viewBox="0 0 24 24"><path d="M5 7h14M5 12h14M5 17h14"/></svg>',
  switchuser: '<svg viewBox="0 0 24 24"><circle cx="9" cy="8" r="3"/><path d="M3.5 19c.8-3 3-4.5 5.5-4.5s4.7 1.5 5.5 4.5M16 4.5h5M19 2.5l2 2-2 2M21 11h-5M18 9l-2 2 2 2"/></svg>',
  tv: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="12" rx="1.5"/><path d="M8 20h8M12 16v4"/></svg>',
  globe: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 010 18M12 3a14 14 0 000 18"/></svg>',
  clock: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  skip: '<svg viewBox="0 0 24 24"><path d="M5 5l9 7-9 7zM17 5v14"/></svg>',
  gamepad: '<svg viewBox="0 0 24 24"><path d="M6 8h12a4 4 0 014 4v1a4 4 0 01-7 2.6L14 14h-4l-1 1.6A4 4 0 012 13v-1a4 4 0 014-4zM7 11v3M5.5 12.5h3M16 12h.01M18 13.5h.01"/></svg>',
  checked: '<svg class="solid" viewBox="0 0 24 24"><path d="M12 2a10 10 0 100 20 10 10 0 000-20zm-1.4 14.2l-4.2-4.2 1.4-1.4 2.8 2.8 6-6 1.4 1.4z"/></svg>',
  audio: '<svg class="solid" viewBox="0 0 24 24"><path d="M3 5h18v14H3zm4 4v6h2l3 2.5V6.5L9 9zm8 .5v5h1.5v-5z"/></svg>',
  subs: '<svg class="solid" viewBox="0 0 24 24"><path d="M3 5h18v14H3zm3 7v2h5v-2zm7 0v2h5v-2zm-7 3.5v1h12v-1z"/></svg>',
  music: '<svg viewBox="0 0 24 24"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>',
  shuffle: '<svg viewBox="0 0 24 24"><path d="M16 3h5v5M4 20L21 3M21 16v5h-5M15 15l6 6M4 4l5 5"/></svg>',
  playlist: '<svg viewBox="0 0 24 24"><path d="M4 6h12M4 11h12M4 16h7"/><path d="M16 14v6l5-3z"/></svg>',
  tracks: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 15h4M13 15h4M7 11h10"/></svg>',
};

// ---- the side menu (like Plex's) ------------------------------------------------------
// You at the top (picture + name: Switch user / Theme / Settings), Search, Home, Watchlist, your
// libraries, Playlists, Live TV, Movies & Shows on Plex, More, Settings. Left on an entry selects
// its ⋮, which opens its Actions (Unpin from sidebar, Reorder, Scan Library Files). Unpinned
// entries live under More. Order and pins are kept per Plex user on this PC.
let menuHandle = false;   // the ⋮ beside the focused entry has focus
let reorder = null;       // { before: [ids] } while moving an entry
let moreMode = false;     // the menu shows More's list
const userKey = (k) => `${k}:${(S && S.user && S.user.name) || ""}`;
const readList = (k) => { try { const v = JSON.parse(localStorage.getItem(userKey(k)) || "[]"); return Array.isArray(v) ? v : []; } catch { return []; } };
const writeList = (k, v) => { try { localStorage.setItem(userKey(k), JSON.stringify(v)); } catch {} };
// 5.3.26 kept one order for everyone ("tvMenuOrder"): it goes to the user who comes first, as their own.
function readOrder() {
  try {
    const shared = localStorage.getItem("tvMenuOrder");
    if (shared !== null && S && S.user && S.user.name) {
      const v = JSON.parse(shared);
      if (Array.isArray(v)) writeList("tvMenuOrder", v);
      localStorage.removeItem("tvMenuOrder");
    }
  } catch {}
  return readList("tvMenuOrder");
}
const writeOrder = (v) => writeList("tvMenuOrder", v);
const FIXED = new Set(["profile", "update", "mylists", "search", "home", "more", "back"]);   // can't be moved or unpinned
const LIB_ORDER = { movie: 0, show: 1, artist: 2, photo: 3 };
function allEntries() {
  return [
    { id: "profile", label: S && S.user ? S.user.name : tr("Switch user"), icon: "user", me: true, pin: true, open: () => openProfile() },
    ...(Music.isActive() ? [{ id: "nowplaying", label: tr("Now playing"), icon: "music", open: () => { closeMenu(); Music.showScreen(); } }] : []),
    ...[AppUpdate.entry()].filter(Boolean),
    { id: "mylists", label: tr("My Lists"), icon: "lists", live: true, open: () => menuPage("mylists", myListsPage) },
    { id: "search", label: tr("Search"), icon: "search", pin: true, open: () => { currentMenuId = "search"; stack.length = 0; showPage(searchPage()); } },
    { id: "home", label: tr("Home"), icon: "home", pin: true, live: true, open: () => menuPage("home", homePage) },
    ...sections.map((sec, i) => ({
      id: `lib-${sec.key}`, label: sec.title, live: true, lib: sec, sec: i === 0 ? tr("Libraries") : "",
      icon: sec.type === "show" ? "show" : sec.type === "artist" ? "music" : sec.type === "photo" ? "photo" : "movie",
      open: () => menuPage(`lib-${sec.key}`, () => libraryPage(sec)),
    })),
    { id: "livetv", label: tr("Live TV"), icon: "live", live: true, sec: tr("On Plex"), open: () => menuPage("livetv", () => providerPage("epg")) },
    { id: "discover", label: tr("Discover"), icon: "discover", live: true, open: () => menuPage("discover", () => providerPage("discover")) },
  ];
}
// The sidebar's entries (the unpinned ones left out) in your order.
function pinnedEntries() {
  const hidden = readList("tvMenuHidden");
  const items = allEntries().filter((m) => !hidden.includes(m.id));
  // your order (Reorder): saved ids first in that order, new entries where they'd normally be
  const saved = readOrder();
  if (!saved.length) return items;
  const movable = items.filter((m) => !FIXED.has(m.id));
  const out = saved.map((id) => movable.find((m) => m.id === id)).filter(Boolean);
  movable.forEach((m, i) => { if (!out.includes(m)) out.splice(Math.min(i, out.length), 0, m); });
  const head = items.filter((m) => FIXED.has(m.id) || m.id === "nowplaying");
  return [...head, ...out.filter((m) => m.id !== "nowplaying")];
}
// Home's Recently Added rows: the sidebar's libraries in its order (an unpinned one isn't on Home).
const homeLibs = () => pinnedEntries().filter((m) => m.lib).map((m) => m.lib.key);
// The sidebar's order or pins changed: Home reloads (now if it's showing, else when it's shown).
function sidebarChanged() {
  const h = pageCache.get("home");
  if (h && h === page) freshen(h); else if (h) h.ver = -1;
}
function buildMenu() {
  if (moreMode) return buildMore();
  const items = pinnedEntries();
  const onPlex = items.findIndex((m) => m.id === "livetv" || m.id === "discover");
  const more = { id: "more", label: tr("More"), icon: "more", open: () => openMore() };
  if (onPlex >= 0) items.splice(onPlex, 0, more); else items.push(more);
  markSections(items);
  menuItems = items;
  renderMenu();
}
// The section titles go on the first library and the first of "On Plex", whichever that is now
// (an entry may be unpinned, or moved with Reorder).
function markSections(items) {
  const plex = (m) => m.id === "livetv" || m.id === "discover";
  items.forEach((m) => { if (m.lib || plex(m)) m.sec = ""; });
  const firstLib = items.find((m) => m.lib);
  if (firstLib) firstLib.sec = tr("Libraries");
  const firstPlex = items.find(plex);
  if (firstPlex) firstPlex.sec = tr("On Plex");
}
// An entry came or went (Now playing, an update): build the menu again, the focus staying where it was.
function rebuildMenu() {
  if (reorder) return;
  const id = menuItems[menuIndex] && menuItems[menuIndex].id;
  buildMenu();
  const i = menuItems.findIndex((m) => m.id === id);
  menuIndex = i >= 0 ? i : Math.max(0, Math.min(menuIndex, menuItems.length - 1));
  drawMenu();
}
// More: everything you can put in the sidebar (pinned or not); its Actions pin / unpin.
function openMore() {
  moreMode = true; menuHandle = false;
  buildMore();
  menuIndex = Math.min(1, menuItems.length - 1);
  drawMenu();
}
function buildMore() {
  const hidden = readList("tvMenuHidden");
  const all = allEntries().filter((m) => !FIXED.has(m.id) && m.id !== "nowplaying");
  menuItems = [
    { id: "back", label: tr("BACK"), icon: "back", open: () => closeMore() },
    ...all.filter((m) => hidden.includes(m.id)).map((m) => ({ ...m, unpinned: true })),
    ...all.filter((m) => !hidden.includes(m.id)),
  ];
  renderMenu();
}
function closeMore() {
  moreMode = false; menuHandle = false;
  buildMenu();
  menuIndex = Math.max(0, menuItems.findIndex((m) => m.id === "more"));
  drawMenu();
}
function renderMenu() {
  const face = () => (S && S.user && S.user.thumb ? `<img class="mi-face" src="${esc(S.user.thumb)}" alt="">`
    : `<div class="mi-face">${esc(((S && S.user && S.user.name) || "?").slice(0, 1).toUpperCase())}</div>`);
  $("menuItems").innerHTML = menuItems.map((m, i) => `<div class="mi ${m.me ? "me" : ""} ${m.pin ? "pin" : ""} ${m.sec ? "sec" : ""} ${m.upd ? "upd" : ""}" data-i="${i}" data-sec="${esc(m.sec || "")}">${m.me ? face() : ICON[m.icon] || ""}`
    + `<span>${esc(m.label)}${m.sub ? `<small>${esc(m.sub)}</small>` : ""}</span>${m.me ? `<i class="chev">${ICON.chev}</i>` : ""}</div>`).join("");
  drawMenu();
}
const hasActions = (m) => m && !FIXED.has(m.id) && m.id !== "nowplaying";
function drawMenu() {
  document.body.classList.toggle("menu-open", menuOpen);
  document.body.classList.toggle("menu-more", moreMode);
  const list = $("menuItems");
  $("profile").hidden = true;
  $("menuHint").textContent = "";
  [...list.children].forEach((el, i) => {
    el.classList.toggle("focus", menuOpen && !menuHandle && i === menuIndex);
    el.classList.toggle("moving", menuOpen && !!reorder && i === menuIndex);
    el.classList.toggle("current", menuItems[i].id === currentMenuId);
  });
  // Long menus scroll: keep the selected entry (and one more) on screen.
  const sel = list.children[menuOpen ? menuIndex : Math.max(0, menuItems.findIndex((m) => m.id === currentMenuId))];
  if (!menuOpen) { menuScroll = 0; list.style.transform = ""; list.style.clipPath = ""; }
  else if (sel) {
    // what the open panel shows (it floats, with space above and below it on the screen)
    const viewH = $("menu").clientHeight - list.offsetTop - 24;
    const itemH = sel.offsetHeight + 8;
    let shift = menuScroll;
    if (sel.offsetTop - shift < itemH) shift = Math.max(0, sel.offsetTop - itemH);
    if (sel.offsetTop + itemH * 2 - shift > viewH) shift = sel.offsetTop + itemH * 2 - viewH;
    shift = Math.max(0, Math.min(shift, list.scrollHeight - viewH));
    menuScroll = shift;
    list.style.transform = `translateY(${-shift}px)`;
    list.style.clipPath = `inset(${shift}px -40px -4000px -40px)`;
  }
  // the ⋮ beside the focused entry (white when it has the focus)
  const dots = $("menuDots");
  const m = menuItems[menuIndex];
  dots.hidden = !(menuOpen && !reorder && hasActions(m) && sel);
  if (!dots.hidden) {
    dots.style.top = `${list.offsetTop + sel.offsetTop - menuScroll}px`;
    dots.style.height = `${sel.offsetHeight}px`;
    dots.classList.toggle("focus", menuHandle);
  }
  drawProfPanel();
  if (page) page.draw();   // positions follow the menu width
}
let liveTimer = null;
function menuMove(delta) {
  menuHandle = false; panels = [];
  const next = Math.max(0, Math.min(menuItems.length - 1, menuIndex + delta));
  if (next === menuIndex) { drawMenu(); return; }
  menuIndex = next;
  drawMenu();
  // Like the new Plex: moving through the sidebar only moves; OK opens the page.
  clearTimeout(liveTimer);
}
function openMenu() {
  if (page && page.noMenu) return;   // full-screen pages (who's watching, PIN), like Plex's own
  menuOpen = true; menuHandle = false;
  const i = menuItems.findIndex((m) => m.id === currentMenuId);
  menuIndex = i >= 0 ? i : menuItems.findIndex((m) => m.id === "home");
  drawMenu();
}
function closeMenu() {
  if (reorder) cancelReorder();
  if (moreMode) { moreMode = false; buildMenu(); }
  menuHandle = false; menuOpen = false; profPanel = null; panels = [];
  drawMenu();
}
function menuOk() {
  clearTimeout(liveTimer);
  const m = menuItems[menuIndex];
  if (menuHandle) return menuActions(m);
  if (moreMode && m.id !== "back") { moreMode = false; buildMenu(); }
  if (!m.live) { m.open(); if (m.id === "search") closeMenu(); return; }
  // (the one you're in, but further in, a show say: back to its own page, like Plex)
  if (m.id !== currentMenuId || stack.length) { currentMenuId = m.id; stack.length = 0; m.open(); }
  closeMenu();
}
function menuBack() {
  if (menuHandle) { menuHandle = false; drawMenu(); return; }
  if (moreMode) return closeMore();
  // Back in the sidebar: the focus jumps to Home (nothing opens until OK); Back on Home opens the Home page.
  const home = menuItems.findIndex((m) => m.id === "home");
  if (menuIndex !== home) { menuIndex = home; drawMenu(); return; }
  // on Home: Back again opens the Home page; with Home open already, it asks whether to leave (like Plex)
  if (currentMenuId !== "home") { currentMenuId = "home"; stack.length = 0; menuPage("home", homePage); closeMenu(); return; }
  askQuit();
}
// The quit menu (Esc, or Back on Home in the sidebar): PC mode or quit PlexDeck, Cancel selected
function askQuit() {
  Dialog.open({ layout: "list", kind: "quit", title: tr("Leave PlexDeck?"), items: [
    { label: tr("Cancel"), action: () => {} },
    { label: tr("Switch to PC mode"), action: () => { closeMenu(); desktop.tvOpenPc(""); } },
    { label: tr("Quit PlexDeck"), action: () => desktop.tvQuit() },
  ] });
}
// Keys while the menu is open that aren't plain up / down: the ⋮ handle and Reorder.
function menuKey(name) {
  if (reorder) {
    if (name === "Up" || name === "Down") {
      const to = menuIndex + (name === "Up" ? -1 : 1);
      const ok = (i) => i >= 0 && i < menuItems.length && !FIXED.has(menuItems[i].id) && menuItems[i].id !== "nowplaying";
      if (ok(to)) { [menuItems[menuIndex], menuItems[to]] = [menuItems[to], menuItems[menuIndex]]; menuIndex = to; markSections(menuItems); renderMenu(); }
    } else if (name === "OK") { writeOrder(menuItems.filter((m) => !FIXED.has(m.id) && m.id !== "nowplaying").map((m) => m.id)); reorder = null; drawMenu(); sidebarChanged(); }
    else if (name === "Back") cancelReorder();
    return true;
  }
  if (name === "Right" && menuItems[menuIndex] && menuItems[menuIndex].me) { openProfile(); return true; }
  if (name === "Left" && !menuHandle && hasActions(menuItems[menuIndex])) { menuHandle = true; drawMenu(); return true; }
  if (name === "Right" && menuHandle) { menuHandle = false; drawMenu(); return true; }
  return false;
}
function cancelReorder() {
  const id = menuItems[menuIndex] && menuItems[menuIndex].id;
  reorder = null;
  buildMenu();
  menuIndex = Math.max(0, menuItems.findIndex((m) => m.id === id));
  drawMenu();
}
// Actions for a sidebar entry (the ⋮): full screen, like Plex's.
function menuActions(m) {
  menuHandle = false; drawMenu();
  const label = m.label;
  const opts = [];
  const hidden = readList("tvMenuHidden");
  if (hidden.includes(m.id)) {
    opts.push({ label: tr("Pin to sidebar"), desc: tr("Show '{name}' in the sidebar menu again.", { name: label }),
      action: () => { writeList("tvMenuHidden", hidden.filter((x) => x !== m.id)); buildMenu(); sidebarChanged(); } });
  } else {
    opts.push({ label: tr("Unpin from sidebar"), desc: tr("Don't display '{name}' in the sidebar menu. You can still access and re-pin this item via the 'More' option in the sidebar.", { name: label }),
      action: () => {
        writeList("tvMenuHidden", [...hidden, m.id]);
        if (currentMenuId === m.id) { currentMenuId = "home"; stack.length = 0; menuPage("home", homePage); }
        buildMenu(); menuIndex = Math.min(menuIndex, menuItems.length - 1); drawMenu(); sidebarChanged();
      } });
  }
  if (m.lib) opts.push({ label: tr("Scan Library Files"), desc: tr("Request an update for the content of {name}.", { name: label }),
    action: () => api(`/library/sections/${m.lib.key}/refresh`).then(() => toast(tr("Scanning {name}…", { name: label }))).catch(() => toast(tr("Couldn't start the scan"))) });
  if (!moreMode) opts.push({ label: tr("Reorder"), desc: tr("Allows you to move '{name}' within the home sidebar. Up and Down will change the position, back cancels the move and OK saves the new position.", { name: label }),
    action: () => { reorder = { id: m.id }; drawMenu(); } });
  Dialog.open({ layout: "side", title: `${tr("Actions")} • ${label}`, icon: m.icon, items: opts });
}

// ---- My Lists: your Watchlist and your playlists (like Plex's) ---------------------------
function myListsPage() {
  const p = makePage({});
  loadInto(p, async () => {
    const [wl, pls] = await Promise.all([
      desktop.tvWatchlist().catch(() => null),
      api("/playlists", { playlistType: "video" }).catch(() => null),
    ]);
    const rows = [];
    const w = (mc(wl).Metadata || []).map((m) => ({ ...norm(m), cloud: true }));
    if (w.length) rows.push({ kind: "posters", title: tr("Watchlist"), col: 0, items: w });
    const l = (mc(pls).Metadata || []).map(norm);
    if (l.length) rows.push({ kind: "posters", title: tr("Playlists"), col: 0, items: l });
    return rows.length ? rows : [{ kind: "posters", title: tr("Nothing on your lists yet"), col: 0, items: [] }];
  });
  return p;
}

// ---- your profile (the top entry): full screen like Plex's ------------------------------
// ---- your profile and Settings: panels beside the sidebar (like the new Plex) -------------
// panels = a stack; each { title, rows: () => [...], i }. Rows: { label, sub, value, toggle, header,
// face, action }. The first panel (your profile's) shows as soon as your name has focus.
let panels = [];
let profPanel = null;   // true while a panel has the focus
const ONOFF = (v) => (v ? tr("On") : tr("Off"));
const secs = (v) => (v === 0 ? tr("at once") : v === 1 ? tr("1 second") : tr("{n} seconds", { n: v }));
const LANGS = ["Any", "English", "Japanese", "Swedish", "German", "French", "Spanish", "Italian", "Korean", "Chinese"];
const steps = (from, to, by, fmt) => { const o = []; for (let n = from; n <= to; n += by) o.push({ v: n, l: fmt(n) }); return o; };
function setPref(key, value) {
  lastPrefs = { ...lastPrefs, [key]: value }; desktop.setSetting(key, value); drawProfPanel();
  // the Speakers line (Video & Audio) asks the player again
  if (key === "audioChannels" || key === "passthrough") {
    const pn = panels.find((x) => x.load && "audio" in x);
    if (pn) { pn.audio = null; pn.loaded = false; pn.load(pn).then(() => drawProfPanel()); }
  }
}
// a setting as a row: a switch, or a list you pick from (opens as the next panel)
function prefRow(label, key, options, sub, custom = null) {
  if (options === "toggle") return { label, sub, toggle: () => !!lastPrefs[key], action: () => setPref(key, !lastPrefs[key]) };
  const list = () => (typeof options === "function" ? options() : options);
  const cur = () => list().find((o) => o.v === lastPrefs[key]);
  const shown = () => (cur() ? cur().l : custom && lastPrefs[key] != null ? secs(lastPrefs[key]) : "");
  return { label, sub, value: shown, action: () => pushPanel({
    title: label, focus: cur() ? list().indexOf(cur()) : custom ? list().length : 0,
    rows: () => [
      ...list().map((o) => ({ label: o.l, radio: () => lastPrefs[key] === o.v, action: () => { setPref(key, o.v); popPanel(); } })),
      // any number of seconds: ← / → in a box, OK saves
      ...(custom ? [{ label: tr("Custom…"), radio: () => !cur(), value: () => (!cur() ? secs(lastPrefs[key]) : ""), action: () => pushPanel({
        title: label, stepper: { key, min: custom.min, max: custom.max, v: Number(lastPrefs[key]) || custom.min },
        rows: (pn) => [{ label: tr("← / →  change   ·   OK  save"), box: () => secs(pn.stepper.v), action: () => { setPref(key, pn.stepper.v); popPanel(); popPanel(); } }],
      }) }] : []),
    ],
  }) };
}
const PROFILE_PANEL = () => ({ rows: () => [
  { icon: "switchuser", label: tr("Switch Profile"), action: () => { closeMenu(); openUserPicker(); } },
  { icon: "plexmark", label: tr("Server"), action: () => pushPanel({ title: tr("Server"), rows: () => [
    { label: tr("Server"), value: () => (S && S.serverName) || "" },
    { label: tr("Reconnect"), sub: tr("Connect to {name} again (finds its fastest address).", { name: (S && S.serverName) || tr("your server") }), action: () => { closeMenu(); start(true); } },
  ] }) },
  { icon: "settings", label: tr("Settings"), action: () => pushPanel(SETTINGS_PANEL()) },
] });
const SETTINGS_PANEL = () => ({ title: tr("Settings"), rows: () => [
  { label: tr("Account"), action: () => pushPanel({ title: tr("Account"), rows: () => [
    { label: tr("Username"), value: () => (S && S.user && S.user.name) || "" },
    prefRow(tr("Language"), "language", () => [{ v: "", l: tr("Automatic (like Windows)") }, ...(lastPrefs.languages || []).map((l) => ({ v: l.code, l: l.name }))]),
    prefRow(tr("Ask Who's Watching at Start"), "askUserAtStart", "toggle"),
    { label: tr("Plex Account Settings"), sub: tr("Opens in PC mode"), action: () => desktop.tvOpenPc("#!/settings/account") },
  ] }) },
  { label: tr("Plex Home"), action: () => pushPanel({ title: tr("Plex Home"), intro: tr("Plex home allows you to create a group of family and friends who share devices in the same home and manage access to media on a per-account basis."),
    load: async (pn) => { pn.users = (await desktop.tvHomeUsers().catch(() => null)) || []; },
    rows: (pn) => (pn.users || []).map((u) => ({ label: u.title, sub: u.admin ? tr("Admin") : u.restricted ? tr("Managed Account") : "", face: u.thumb,
      action: () => { closeMenu(); openUserPicker({ focusUser: u.title }); } })) }) },
  { label: tr("Experience"), action: () => pushPanel({ title: tr("Experience"), rows: () => [
    { label: tr("Theme"), value: () => { const t = (lastPrefs.themes || []).find((x) => x.id === lastPrefs.theme); return t ? tr(t.label || t.name || "") : ""; },
      action: () => pushPanel({ title: tr("Theme"), rows: () => (lastPrefs.themes || []).map((t) => ({ label: tr(t.label || t.name || t.id), radio: () => lastPrefs.theme === t.id, action: () => { setPref("theme", t.id); popPanel(); } })) }) },
    prefRow(tr("Interface Size"), "tvTextSize", [0.85, 1, 1.15, 1.3, 1.5].map((n) => ({ v: n, l: `${Math.round(n * 100)} %` })), tr("Makes everything in TV mode bigger or smaller.")),
    prefRow(tr("Text Size"), "tvFontSize", [0.85, 1, 1.15, 1.3, 1.5].map((n) => ({ v: n, l: `${Math.round(n * 100)} %` })), tr("Only the letters bigger or smaller.")),
    prefRow(tr("Card Size"), "tvCardSize", [0.8, 0.9, 1, 1.15, 1.3].map((n) => ({ v: n, l: `${Math.round(n * 100)} %` })), tr("Posters and pictures in rows and grids: bigger (fewer a row) or smaller (more).")),
    prefRow(tr("Title Style"), "heroTitle", [{ v: "logo", l: tr("Logo artwork") }, { v: "text", l: tr("Text") }]),
    prefRow(tr("Theme Music"), "themeMusic", "toggle"),
    prefRow(tr("Theme Music Volume"), "themeVolume", THEME_LEVELS.map((x) => ({ v: x.v, l: tr(x.l) })), tr("How loud a show's theme tune plays on its page.")),
    prefRow(tr("Music Visualiser"), "musicVisualiser", "toggle"),
    prefRow(tr("Start In"), "startMode", [{ v: "last", l: tr("The mode I used last") }, { v: "pc", l: tr("PC mode") }, { v: "tv", l: tr("TV mode") }]),
    prefRow(tr("Switch Mode by Itself"), "autoMode", "toggle", tr("A controller switches to TV mode")),
  ] }) },
  // the screensaver, all in one place: when, which libraries (per profile), backgrounds or cover
  // art, and how dim (← / →, like a slider)
  { label: tr("Screensaver"), action: () => pushPanel({ title: tr("Screensaver"), rows: () => [
    prefRow(tr("Start After"), "screensaver", [0, 2, 5, 10, 20].map((n) => ({ v: n, l: n ? tr("{n} minutes", { n }) : tr("Never") }))),
    { label: tr("Libraries"), value: () => { const n = saverLibs().length; return n === 1 ? tr("1 library") : tr("{n} libraries", { n }); },
      action: () => pushPanel({ title: tr("Screensaver Libraries"), intro: tr("The screensaver shows artwork from the libraries switched on here. With none on, it only shows the clock."),
        rows: () => saverChoices().map((sec) => ({ label: sec.title, toggle: () => saverLibs().includes(sec.key), action: () => toggleSaverLib(sec.key) })) }) },
    prefRow(tr("Show"), "saverArt", [{ v: "art", l: tr("Backgrounds") }, { v: "poster", l: tr("Cover art") }, { v: "mix", l: tr("Both, in turn") }]),
    prefRow(tr("Clock Outline"), "saverOutline", [{ v: "off", l: tr("Off") }, { v: "thin", l: tr("Thin") }, { v: "medium", l: tr("Medium") }, { v: "thick", l: tr("Thick") }]),
    prefRow(tr("Next Picture After"), "saverSecs", [6, 8, 12, 20, 30, 60].map((n) => ({ v: n, l: secs(n) })), null, { min: 3, max: 300 }),
    { label: tr("Dim"), value: () => `${saverDim()} %`, action: () => pushPanel({
      title: tr("Dim"), stepper: { key: "saverDim", min: 0, max: 80, step: 5, v: saverDim() },
      rows: (pn) => [{ label: tr("← / →  change   ·   OK  save"), box: () => `${pn.stepper.v} %`, action: () => { setPref("saverDim", pn.stepper.v); popPanel(); } }],
    }) },
  ] }) },
  { label: tr("Player Experience"), action: () => pushPanel({ title: tr("Player Experience"), rows: () => [
    prefRow(tr("Auto Play"), "autoPlay", "toggle", tr('Play "Up Next" videos automatically')),
    prefRow(tr("Auto Play Countdown"), "autoPlayCountdown", [2, 5, 10, 15, 20, 30].map((n) => ({ v: n, l: secs(n) })), null, { min: 1, max: 120 }),
    prefRow(tr("Show Up Next"), "upNextAt", [{ v: "credits", l: tr("At the credits") }, { v: "end", l: tr("At the end") }],
      tr("At the end leaves time for scenes after the credits (common in anime).")),
    prefRow(tr("Specials in Airing Order"), "specialsInOrder", "toggle", tr("Up Next plays a special where it aired, like Plex")),
    prefRow(tr("Passout Protection"), "passoutHours", [{ v: 0, l: tr("Off") }, ...[1, 2, 3, 4].map((n) => ({ v: n, l: n === 1 ? tr("After 1 hour") : tr("After {n} hours", { n }) }))]),
    prefRow(tr("Rewind Video on Resume"), "rewindOnResume", [{ v: 0, l: tr("None") }, ...[2, 5, 10, 15, 30].map((n) => ({ v: n, l: secs(n) }))], null, { min: 0, max: 300 }),
    prefRow(tr("Skip Intros"), "autoSkipIntro", [{ v: false, l: tr("Manual") }, { v: true, l: tr("Automatic") }]),
    prefRow(tr("Skip Intros After"), "skipIntroDelay", [0, 2, 5, 10, 15, 20, 30].map((n) => ({ v: n, l: secs(n) })), null, { min: 0, max: 120 }),
    prefRow(tr("Skip Credits"), "autoSkipCredits", [{ v: false, l: tr("Manual") }, { v: true, l: tr("Automatic") }]),
    prefRow(tr("Skip Credits After"), "skipCreditsDelay", [0, 2, 5, 10, 15, 20, 30].map((n) => ({ v: n, l: secs(n) })), null, { min: 0, max: 120 }),
    prefRow(tr("Seek Back Time"), "jumpBack", [2, 5, 10, 15, 20, 30, 45, 60, 90, 120].map((n) => ({ v: n, l: secs(n) })), null, { min: 1, max: 600 }),
    prefRow(tr("Seek Forward Time"), "jumpForward", [2, 5, 10, 15, 20, 30, 45, 60, 90, 120].map((n) => ({ v: n, l: secs(n) })), null, { min: 1, max: 600 }),
    prefRow(tr("Player"), "playerEngine", [{ v: "mpv", l: tr("Native (mpv)") }, { v: "builtin", l: tr("Built-in") }]),
  ] }) },
  { label: tr("Video & Audio"), action: () => pushPanel({ title: tr("Video & Audio"),
    // what the sound device gets (asked from the player each time this opens)
    load: async (pn) => { pn.audio = await desktop.nativeAudioInfo().catch(() => null); pn.loaded = true; },
    rows: (pn) => [
    { header: tr("Video") },
    prefRow(tr("HDR"), "hdr", "toggle"),
    prefRow(tr("Refresh Rate Switching"), "matchRefresh", "toggle", tr("Plays at the video's own rate (23.976 Hz for films), like a TV box, so the TV's motion smoothing works.")),
    prefRow(tr("Full Resolution for Videos"), "videoNativeRes", "toggle", tr("A 4K TV that Windows runs at a lower resolution plays videos at 4K.")),
    prefRow(tr("HDR Switching"), "autoHdr", "toggle", tr("Windows HDR on while an HDR video plays.")),
    prefRow(tr("RTX Super Resolution"), "rtxUpscale", "toggle", tr("NVIDIA RTX cards: videos smaller than the screen are upscaled with AI.")),
    prefRow(tr("RTX Video HDR"), "rtxHdr", "toggle", tr("NVIDIA RTX cards: SDR videos play as HDR (with HDR Switching, or Windows HDR on).")),
    prefRow(tr("Hardware Decoding"), "hwDecode", [{ v: "auto", l: tr("Automatic") }, { v: "d3d11", l: "Direct3D 11" }, { v: "off", l: tr("Software") }]),
    { label: tr("Dim"), sub: tr("Videos darker, like the screensaver's Dim (at night, say). The controls stay bright."),
      value: () => (playerDim() ? `${playerDim()} %` : tr("Off")), action: () => pushPanel({
      title: tr("Dim"), stepper: { key: "playerDim", min: 0, max: 80, step: 5, v: playerDim() },
      rows: (pn) => [{ label: tr("← / →  change   ·   OK  save"), box: () => `${pn.stepper.v} %`, action: () => { setPref("playerDim", pn.stepper.v); popPanel(); } }],
    }) },
    { header: tr("Audio") },
    prefRow(tr("Passthrough"), "passthrough", [{ v: "off", l: tr("Off") }, { v: "dolby-dts", l: "Dolby Digital / DTS" }, { v: "all", l: tr("All (TrueHD, Atmos, DTS-HD)") }]),
    prefRow(tr("Audio Channels"), "audioChannels", [{ v: "auto", l: tr("Automatic") }, { v: "stereo", l: tr("Stereo") }, { v: "5.1", l: tr("Up to {layout}", { layout: "5.1" }) }, { v: "7.1", l: tr("Up to {layout}", { layout: "7.1" }) }],
      tr("Automatic follows Windows' speaker setup. Stereo / 5.1 / 7.1 take the sound device while playing.")),
    { label: tr("Speakers"),
      value: () => (pn.audio ? [pn.audio.layout, pn.audio.device].filter(Boolean).join(" · ") : pn.loaded ? tr("Unknown") : "…"),
      sub: pn.audio && pn.audio.headphones
        ? tr("Headphones: the sound plays the normal way here. Passthrough and Audio Channels are for a receiver or speakers.")
        : pn.audio && pn.audio.channels < 8 && lastPrefs.passthrough !== "all"
        ? tr("7.1 is mixed down to {layout} (Windows' speaker setup). 7.1 speakers? Set Audio Channels to 7.1.", { layout: pn.audio.layout })
        : "" },
    prefRow(tr("Volume"), "defaultVolume", steps(0, 100, 10, (n) => `${n}%`)),
    prefRow(tr("Audio Language"), "preferredAudioLang", LANGS.map((x) => ({ v: x, l: tr(x) }))),
  ] }) },
  { label: tr("Key Bindings"), sub: tr("Keyboard keys for everything, and the controller's buttons"), action: () => pushPanel(KEYS_PANEL()) },
  { label: tr("Subtitles"), action: () => pushPanel({ title: tr("Subtitles"), rows: () => [
    prefRow(tr("Subtitle Color"), "subColor", ["White", "Yellow", "Cyan", "Green", "Gray"].map((x) => ({ v: x, l: tr(x) }))),
    prefRow(tr("Subtitle Position"), "subPosition", [{ v: "Bottom", l: tr("Bottom") }, { v: "Raised", l: tr("Raised") }]),
    prefRow(tr("Subtitle Size"), "subSize", ["Small", "Normal", "Large", "Huge"].map((x) => ({ v: x, l: tr(x) }))),
    prefRow(tr("Subtitle Background"), "subBackground", "toggle"),
    prefRow(tr("Subtitles Automatically"), "autoSubtitles", "toggle"),
    prefRow(tr("Subtitle Language"), "preferredSubtitleLang", LANGS.slice(1).map((x) => ({ v: x, l: tr(x) }))),
    prefRow(tr("Prefer Subtitles Without SDH"), "preferNonSdh", "toggle"),
  ] }) },
  { label: tr("Advanced"), action: () => pushPanel({ title: tr("Advanced"), rows: () => [
    prefRow(tr("What PlexDeck Shows"), "source", [{ v: "app", l: tr("Everything Plex has") }, { v: "server", l: tr("Just my server") }]),
    prefRow(tr("Game Controller"), "controller", "toggle"),
    prefRow(tr("Start Maximised"), "startMaximized", "toggle"),
    prefRow(tr("Minimise to the Tray"), "minimizeToTray", "toggle"),
    { label: tr("All PlexDeck Settings"), sub: tr("Backup, fonts and more (PC view)"), action: () => { closeMenu(); desktop.tvSettings(); } },
    { label: tr("Plex Web Settings"), sub: tr("Opens in PC mode"), action: () => desktop.tvOpenPc("#!/settings/web/general") },
  ] }) },
  { label: tr("About"), action: () => pushPanel({ title: tr("About"), rows: () => [
    { header: tr("Device") },
    { label: tr("App Name"), sub: "PlexDeck (TV mode)" },
    { label: tr("Version"), sub: lastPrefs.version || "" },
    AppUpdate.row(),
    { label: tr("Server"), sub: (S && S.serverName) || "" },
  ] }) },
] });

// ---- PlexDeck's own updates, in TV mode -------------------------------------------------
// The title bar's Update button is hidden in full screen and Windows' questions can't be answered
// with the controller: here it's an entry in the sidebar (while there's one), a line in Settings → About,
// a note when one is out, and TV dialogs.
const AppUpdate = (() => {
  let u = null, told = null, fromHere = false, restarting = false, shown = "";
  const info = () => u || {};
  // the sidebar entry, under your name; its icon also shows in the closed sidebar
  function entry() {
    const x = info();
    if (!x.version) return null;
    const e = { id: "update", icon: "update", pin: true, upd: true, sub: tr("PlexDeck {version}", { version: x.version }) };
    if (x.state === "downloading") return { ...e, label: tr("Downloading {percent}%", { percent: x.percent || 0 }), open: () => toast(tr("Downloading the update…")) };
    if (x.state === "ready") return { ...e, icon: "restart", label: tr("Restart to update"), open: askRestart };
    return { ...e, label: tr("Update {version}", { version: x.version }), sub: tr("You have {current}", { current: x.current || "" }),
      open: x.canInstall ? askDownload : () => toast(tr("Download it from GitHub in PC mode.")) };
  }
  // the entry came, went or changed state: a new menu; while it downloads only its percent changes
  function syncMenu() {
    if (!S) return;
    const x = info();
    const now = x.version ? `${x.version}|${x.state}|${x.canInstall}` : "";
    if (now !== shown) { shown = now; rebuildMenu(); return; }
    const i = menuItems.findIndex((m) => m.id === "update");
    const el = i >= 0 && $("menuItems").children[i];
    if (!el) return;
    menuItems[i] = { ...menuItems[i], ...entry() };
    el.querySelector("span").firstChild.textContent = menuItems[i].label;
  }
  function row() {
    const x = info();
    if (x.state === "downloading") return { label: tr("Downloading {percent}%", { percent: x.percent || 0 }), sub: tr("PlexDeck {version}", { version: x.version || "" }) };
    if (x.state === "ready") return { label: tr("Restart to update"), sub: tr("PlexDeck {version} is ready to install", { version: x.version || "" }), action: askRestart };
    if (x.version && x.canInstall) return { label: tr("Update to {version}", { version: x.version }), sub: tr("You have {current}", { current: x.current || "" }), action: askDownload };
    if (x.version) return { label: tr("PlexDeck {version} is out", { version: x.version }), sub: tr("Download it from GitHub in PC mode.") };
    return { label: tr("Check for updates"), action: check };
  }
  async function check() {
    toast(tr("Checking for updates…"));
    const r = await desktop.tvUpdate("check").catch(() => null);
    if (!r || r.failed) return toast(tr("Couldn't check for updates"));
    set(r, true);
    if (!r.version) toast(tr("PlexDeck is up to date"));
    else if (r.canInstall && r.state === "idle") askDownload();
  }
  function askDownload() {
    const x = info();
    Dialog.open({ layout: "list", title: tr("PlexDeck {version} is available", { version: x.version || "" }), items: [
      { label: tr("Download & install"), action: () => { fromHere = true; desktop.tvUpdate("download"); toast(tr("Downloading the update…")); } },
      { label: tr("Later"), action: () => {} },
    ] });
  }
  function askRestart() {
    const x = info();
    Dialog.open({ layout: "list", title: tr("PlexDeck {version} is ready to install", { version: x.version || "" }), items: [
      { label: tr("Restart now"), action: () => { restarting = true; desktop.tvUpdate("restart"); } },
      { label: tr("Later: it installs when you quit PlexDeck"), action: () => {} },
    ] });
  }
  // a new state from the app (found, downloading…, ready, failed)
  function set(next, quiet = false) {
    const was = info().state;
    u = next || null;
    const x = info();
    if (next && next.failed && restarting) { restarting = false; toast(tr("Couldn't start the update")); }
    else if (next && next.failed && fromHere) { fromHere = false; toast(tr("Couldn't download the update")); }
    else if (x.state === "ready" && was !== "ready" && fromHere) { fromHere = false; if (!Player.isActive() && !nativePlaying) askRestart(); }
    else if (!quiet && x.version && x.state === "idle" && told !== x.version && S) {   // once a version, in this run
      told = x.version;
      toast(tr("PlexDeck {version} is available. Update it from the menu.", { version: x.version }));
    }
    syncMenu();
    if (menuOpen && profPanel) drawProfPanel();
  }
  desktop.onTv("tv:update", (x) => set(x));
  return { row, entry, set, refresh: () => desktop.tvUpdate("state").then((x) => set(x)).catch(() => {}) };
})();
function openProfile() { clearTimeout(liveTimer); panels = [{ ...PROFILE_PANEL(), i: 0 }]; profPanel = true; drawMenu(); }
function pushPanel(pn) {
  const p2 = { ...pn, i: pn.focus || 0 };
  panels.push(p2);
  if (p2.load) p2.load(p2).then(() => { if (panels.includes(p2)) drawProfPanel(); });
  skipHeaders(p2, 1);
  drawProfPanel();
}
function popPanel() {
  panels.pop();
  if (!panels.length) profPanel = null;
  drawMenu();
}
const selectable = (r) => r && !r.header && (r.action || r.toggle || r.radio);
function skipHeaders(pn, dir) {
  const rows = pn.rows(pn);
  let i = pn.i;
  while (rows[i] && !selectable(rows[i]) && i + dir >= 0 && i + dir < rows.length) i += dir;
  if (selectable(rows[i])) pn.i = i;
}
function drawProfPanel() {
  const box = $("profPanel");
  const onMe = menuItems[menuIndex] && menuItems[menuIndex].me;
  if (menuOpen && onMe && !menuHandle && !panels.length) panels = [{ ...PROFILE_PANEL(), i: 0 }];
  if (!(menuOpen && (profPanel || onMe) && !menuHandle) || !panels.length) { box.hidden = true; if (!menuOpen) panels = []; return; }
  box.hidden = false;
  const pn = panels[panels.length - 1];
  const rows = pn.rows(pn);
  const val = (x) => (typeof x === "function" ? x() : x);
  box.classList.toggle("wide", panels.length > 1);
  box.innerHTML = (pn.title ? `<h2>${esc(pn.title)}</h2>` : "") + (pn.intro ? `<p class="intro">${esc(pn.intro)}</p>` : "")
    + `<div class="pplist">` + rows.map((r, i) => {
      if (r.header) return `<h3>${esc(r.header)}</h3>`;
      const focus = profPanel && i === pn.i && (selectable(r) || r.box) ? "focus" : "";   // (a list of facts has none)
      const lead = r.face ? `<img class="pface" src="${esc(/^https?:/.test(r.face) ? r.face : img(r.face, 96, 96))}" alt="">` : r.icon ? ICON[r.icon] || "" : "";
      if (r.box) return `<div class="pp stepbox ${focus}" data-i="${i}"><span class="t">${esc(r.label)}</span><span class="box">‹  ${esc(val(r.box))}  ›</span></div>`;
      const right = r.toggle ? `<i class="sw ${val(r.toggle) ? "on" : ""}"></i>` : r.radio ? `<i class="rd ${val(r.radio) ? "on" : ""}"></i>` : r.value ? `<span class="v">${esc(val(r.value))}</span>` : "";
      return `<div class="pp ${focus} ${selectable(r) ? "" : "info"}" data-i="${i}">${lead}<span class="t">${esc(r.label)}${r.sub ? `<small>${esc(val(r.sub))}</small>` : ""}</span>${right}</div>`;
    }).join("") + `</div>`;
  // keep the focused row in view
  const list = box.querySelector(".pplist"), el = list && list.querySelector(".pp.focus");
  if (el) { const top = el.offsetTop - list.offsetTop, h = list.clientHeight; if (top + el.offsetHeight > h + list.scrollTop - 20 || top < list.scrollTop) list.scrollTop = Math.max(0, top - h / 2); }
}
let stepHeld = 0, stepAt = 0;
function profPanelAct(name) {
  const pn = panels[panels.length - 1];
  if (!pn) { profPanel = null; drawMenu(); return; }
  if (pn.stepper && (name === "Left" || name === "Right")) {
    const st = pn.stepper, now = Date.now();
    stepHeld = now - stepAt < 200 ? stepHeld + 1 : 0; stepAt = now;   // held: bigger steps
    const by = st.step || (stepHeld > 20 ? 10 : stepHeld > 8 ? 5 : 1);   // (a % in steps of its own)
    st.v = Math.max(st.min, Math.min(st.max, st.v + (name === "Left" ? -by : by)));
    drawProfPanel();
    return;
  }
  const rows = pn.rows(pn);
  if (name === "Up" || name === "Down") {
    const d = name === "Up" ? -1 : 1;
    let i = pn.i + d;
    while (rows[i] && !selectable(rows[i])) i += d;
    if (rows[i]) pn.i = i;
  } else if (name === "OK") { const r = rows[pn.i]; if (r && r.action) r.action(); return; }
  else if (name === "Back" || name === "Left") { if (panels.length > 1) { panels.pop(); drawProfPanel(); return; } profPanel = null; }
  drawMenu();
}

// ---- full-screen choices (profile, Actions, ⋯ menus), like Plex's ----------------------
// layout "side": picture/icon + name + the focused choice's description on the left, choices on the right.
// layout "list": a title and the choices in the middle. OK picks, Back closes.
const Dialog = (() => {
  let cur = null;
  function open(o) { cur = { ...o, i: o.focus || 0 }; $("dlg").hidden = false; draw(); }
  function close() { cur = null; $("dlg").hidden = true; }
  function draw() {
    const o = cur;
    $("dlg").className = (o.layout === "list" ? "list" : "side") + (o.cls ? ` ${o.cls}` : "");
    $("dlgTitle").textContent = o.title || "";
    const icon = $("dlgIcon");
    if (o.face) icon.innerHTML = `<img src="${esc(o.face)}" alt="">`;
    else if (o.name && !o.icon) icon.innerHTML = `<div class="face">${esc(o.name.slice(0, 1).toUpperCase())}</div>`;
    else icon.innerHTML = ICON[o.icon] || "";
    $("dlgName").textContent = o.name || "";
    $("dlgDesc").textContent = (o.items[o.i] && o.items[o.i].desc) || "";
    $("dlgList").innerHTML = o.items.map((it, i) => `<div class="dl ${i === o.i ? "focus" : ""}">${esc(it.label)}</div>`).join("");
    // (a list too long for the screen scrolls: keep the focused choice in view)
    const f = $("dlgList").children[o.i];
    if (f) f.scrollIntoView({ block: "nearest" });
  }
  function act(name) {
    const o = cur;
    // (a long text — a summary in full — scrolls with Up / Down)
    if (o.scrollText && (name === "Up" || name === "Down")) { $("dlgSide").scrollTop += name === "Up" ? -160 : 160; return; }
    if (name === "Up") o.i = Math.max(0, o.i - 1);
    else if (name === "Down") o.i = Math.min(o.items.length - 1, o.i + 1);
    else if (name === "OK") { const it = o.items[o.i]; close(); if (it) it.action(); return; }
    else if (name === "Back") { close(); if (o.onBack) o.onBack(); return; }
    else return;
    draw();
  }
  function pick(i) { if (cur && cur.items[i]) { cur.i = i; act("OK"); } }
  return { open, close, act, pick, isOpen: () => !!cur, kind: () => cur && cur.kind };
})();

// ---- Audio & subtitles, the TV way (like PASTA; the logic is tracks-core.js, shared with the PC
// window): pick the exact audio / subtitle track from one episode and set it on that episode, its
// season or the whole show (or the movie). Full-screen lists for the controller, like the ⋯ menu;
// the focused row shows the tracks it's about.
async function tracksDialog(it, after) {
  const raw = it.raw || {};
  const scopes = [];
  const season = (key, title, n) => ({ type: "season", key, label: title || tr("Season {n}", { n }) });
  if (it.type === "movie") scopes.push({ type: "movie", key: it.key, label: tr("This movie") });
  else if (it.type === "episode") {
    scopes.push({ type: "episode", key: it.key, label: tr("This episode only ({episode})", { episode: `S${raw.parentIndex}·E${raw.index}` }) });
    if (raw.parentRatingKey) scopes.push(season(raw.parentRatingKey, raw.parentTitle, raw.parentIndex));
    if (raw.grandparentRatingKey) scopes.push({ type: "show", key: raw.grandparentRatingKey, label: tr("The whole show (all seasons)") });
  } else if (it.type === "season") {
    scopes.push(season(it.key, raw.title, raw.index));
    if (raw.parentRatingKey) scopes.push({ type: "show", key: raw.parentRatingKey, label: tr("The whole show (all seasons)") });
  } else if (it.type === "show") {
    scopes.push({ type: "show", key: it.key, label: tr("The whole show (all seasons)") });
    try { for (const s of (mc(await api(`/library/metadata/${it.key}/children`)).Metadata || []).filter((x) => x.type === "season")) scopes.push(season(s.ratingKey, s.title, s.index)); } catch {}
  }
  if (!scopes.length) return;
  const name = it.type === "episode" ? raw.grandparentTitle || it.title : it.title;
  // an episode: its season by default (like the PC window)
  const st = { scope: scopes.find((s) => s.type === "season") || scopes[0], audio: null, sub: null, tracks: null };
  const clean = (s) => s.replace(/\s+✓$/, "");
  async function read() {
    toast(tr("Reading the tracks…"));
    try { const k = await Tracks.sample(st.scope); st.tracks = k ? await Tracks.streams(k) : { audio: [], subtitle: [] }; }
    catch { st.tracks = null; toast(tr("Something went wrong talking to your Plex server.")); }
  }
  const list = (kind) => {
    const t = st.tracks || { audio: [], subtitle: [] };
    const rows = kind === "audio"
      ? t.audio.map((a, i) => `${i + 1}. ${Tracks.audioLabel(a)}${a.default ? `  · ${tr("default")}` : ""}`)
      : t.subtitle.map((x, i) => `${i + 1}. ${Tracks.subLabel(x)}${x.forced ? `  · ${tr("FORCED")}` : ""}`);
    return rows.length ? rows.join("\n") : tr("None");
  };
  function main(focus = 0) {
    const aNow = st.audio ? clean(Tracks.audioLabel(st.audio)) : tr("No change");
    const sNow = st.sub === "off" ? tr("Off (no subtitles)") : st.sub ? clean(Tracks.subLabel(st.sub)) : tr("No change");
    Dialog.open({ layout: "side", cls: "tracks", icon: "subs", name, title: tr("Audio & subtitles"), focus, items: [
      { label: `${tr("Apply to")}: ${st.scope.label}`, desc: tr("Pick the exact audio and subtitle track once and set it on a whole season, show or movie, like PASTA. Plex then uses those tracks every time you play."), action: pickScope },
      { label: `${tr("Audio track")}: ${aNow}`, desc: `${tr("Audio")}\n${list("audio")}`, action: () => pick("audio") },
      { label: `${tr("Subtitles")}: ${sNow}`, desc: `${tr("Subtitles")}\n${list("subs")}`, action: () => pick("subs") },
      { label: tr("Apply"), desc: `${st.scope.label}\n${tr("Audio track")}: ${aNow}\n${tr("Subtitles")}: ${sNow}`, action: apply },
    ] });
  }
  function pickScope() {
    Dialog.open({ layout: "list", title: tr("Apply to"), focus: Math.max(0, scopes.indexOf(st.scope)), onBack: () => main(0),
      items: scopes.map((s) => ({ label: s.label, action: async () => { if (s !== st.scope) { st.scope = s; await read(); } main(0); } })) });
  }
  function pick(kind) {
    const t = st.tracks || { audio: [], subtitle: [] };
    const tracks = kind === "audio" ? t.audio : t.subtitle;
    const items = [{ label: tr("No change"), value: null }];
    if (kind === "subs") items.push({ label: tr("Off (no subtitles)"), value: "off" });
    items.push(...tracks.map((x) => ({ label: kind === "audio" ? Tracks.audioLabel(x) : Tracks.subLabel(x), value: x })));
    const now = kind === "audio" ? st.audio : st.sub;
    const row = kind === "audio" ? 1 : 2;
    Dialog.open({ layout: "list", title: kind === "audio" ? tr("Audio track") : tr("Subtitles"), focus: Math.max(0, items.findIndex((x) => x.value === now)), onBack: () => main(row),
      items: items.map((x) => ({ label: x.label, action: () => { if (kind === "audio") st.audio = x.value; else st.sub = x.value; main(row); } })) });
  }
  async function apply() {
    if (!st.audio && !st.sub) { toast(tr("Choose an audio and/or subtitle track first.")); main(1); return; }
    try {
      const r = await Tracks.apply(st.scope, st.audio, st.sub, (d, total) => toast(`${tr("Applying…")} ${d} / ${total}`));
      toast(tr("Done — updated {n} of {total}. Plex now plays these with your chosen tracks.", { n: r.changed, total: r.total }));
      if (after) after();
    } catch { toast(tr("Something went wrong talking to your Plex server.")); }
  }
  await read();
  if (st.tracks) main(0);
}

// Pages opened from the menu are kept: going back to one shows it at once, where you left it,
// and it refreshes quietly behind the scenes.
const pageCache = new Map();
function menuPage(id, make) {
  const kept = pageCache.get(id);
  if (kept) {
    showPage(kept);
    if (kept.ver === dataVer) freshen(kept);   // (an older one already reloaded in showPage)
    return;
  }
  const p = make();
  pageCache.set(id, p);
  showPage(p);
}

// ---- pages: rows of items ----------------------------------------------------------
// A page is a list of rows; a row is { kind: "posters"|"wide"|"tabs"|"buttons", title, items, col }.
// Pages keep their own focus, so Back returns to exactly where you were.
// What you've watched may have changed (a video played, marked watched, PC mode used): pages
// older than this reload quietly when they're shown again (Back, the menu), keeping your place.
let dataVer = 0;
function freshen(p) {
  if (!p) return;
  p.ver = dataVer;
  if (p.refresh) p.refresh(); else if (p.reload) p.reload();
}
function watchedChanged() { dataVer++; autoFreshen(page); }
// Pages from Plex's online services (Live TV, Discover) don't change with what you watched, and
// Plex limits how often they may be asked: they refresh only when you open them again.
function autoFreshen(p) { if (!p) return; if (p.online) p.ver = dataVer; else freshen(p); }
function makePage({ rows = [], tabs = null, heroItem = null, pinned = true, onTab = null, loadMore = null, pinFrom = null }) {
  const p = {
    ver: dataVer, gridGen,
    rows, tabs, heroItem, pinned, onTab, loadMore, pinFrom,
    row: tabs ? 1 : 0,                 // row 0 is the tab bar when there is one
    draw() { drawPage(this); },
    focused() { const r = this.allRows()[this.row]; return r && r.items[r.col]; },
    allRows() { return this.tabs ? [this.tabs, ...this.rows] : this.rows; },
  };
  return p;
}
function cardHtml(it, kind, grid = false) {
  if (kind === "set") return `<div class="card stile"><div class="img">${ICON[it.icon] || ICON.tv}</div><div class="label">${esc(it.title)}</div><div class="label small">${esc(it.value || "")}</div></div>`;
  if (kind === "people") {
    const face = it.thumb ? `<img src="${esc(/^https?:/.test(it.thumb) ? it.thumb : img(it.thumb, 240, 240))}" alt="" loading="lazy">` : `<div class="fallback">${esc((it.title || "?").slice(0, 1))}</div>`;
    return `<div class="card person"><div class="img">${face}</div><div class="label">${esc(it.title)}</div><div class="label small">${esc(it.role || "")}</div></div>`;
  }
  if (kind === "landscape") {
    const still = it.still ? `<img src="${esc(img(it.still, 480, 270))}" alt="" loading="lazy">` : `<div class="fallback">${esc(it.title)}</div>`;
    return `<div class="card wide"><div class="img">${still}</div><div class="label">${esc(it.title)}</div></div>`;
  }
  if (kind === "tiles" && it.swatch) return `<div class="card tile sw${it.on ? " on" : ""}"><div class="img"><i class="sw-bar"></i><b class="sw-acc"></b></div><div class="label">${esc(it.title)}${it.on ? " ✓" : ""}</div></div>`;
  if (kind === "tiles") return `<div class="card tile"><div class="img"><div class="fallback">${esc(it.title)}</div></div></div>`;
  if (kind === "wide" && it.labelBelow != null) {   // a season's grid (like Plex's): ✓ in the corner, the title and "Episode n" under the picture
    const prog = it.offset && it.duration ? `<div class="progress"><i data-w="${Math.min(100, (it.offset / it.duration) * 100)}"></i></div>` : "";
    const still = it.still ? `<img src="${esc(img(it.still, 560, 315))}" alt="" loading="lazy">` : "";
    return `<div class="card wide"><div class="img">${still}${watched(it) ? `<div class="badge">✓</div>` : ""}${prog}</div>`
      + `<div class="label">${esc(it.labelBelow)}</div><div class="label small">${esc(it.labelSmall || "")}</div></div>`;
  }
  if (kind === "wide") {
    const prog = it.offset && it.duration ? `<div class="progress"><i data-w="${Math.min(100, (it.offset / it.duration) * 100)}"></i></div>` : "";
    // (a special among a season's episodes, see seasonEpisodes: "Special", not its number)
    const badge = `<div class="badge">${watched(it) ? "✓ " : ""}${it.special ? esc(tr("Special")) : `E${it.epNo ?? ""}`}</div>`;
    const still = it.still ? `<img src="${esc(img(it.still, 480, 270))}" alt="" loading="lazy">` : "";
    return `<div class="card wide"><div class="img">${still}${badge}${prog}</div></div>`;
  }
  const prog = it.offset && it.duration ? `<div class="progress"><i data-w="${Math.min(100, (it.offset / it.duration) * 100)}"></i></div>` : "";
  const left = (it.type === "show" || it.type === "season") && it.leafCount ? it.leafCount - (it.viewedLeafCount || 0) : 0;
  const badge = watched(it) ? `<div class="badge">✓</div>` : left > 0 ? `<div class="badge">${left}</div>` : "";
  const art = it.poster ? `<img src="${esc(img(it.poster, 330, it.square ? 330 : 495))}" alt="" loading="lazy">` : `<div class="fallback">${esc(it.title)}</div>`;
  // library grids: title and year under the poster (collections: how many items), like Plex
  if (grid && kind === "posters") {
    const n = it.childCount, of = it.raw && it.raw.subtype;   // a collection: "2 movies" / "3 shows", like Plex
    const count = n == null ? "" : of === "movie" ? (n === 1 ? tr("1 movie") : tr("{n} movies", { n })) : of === "show" ? (n === 1 ? tr("1 show") : tr("{n} shows", { n })) : tr("{n} items", { n });
    const second = it.labelSmall != null ? it.labelSmall : it.type === "collection" ? count : (it.year || "");
    return `<div class="card g ${it.square ? "sq" : ""}"><div class="img">${art}${badge}${prog}</div><div class="label">${esc(it.labelBelow || it.title)}</div><div class="label small">${esc(second)}</div></div>`;
  }
  const label = it.labelBelow || (it.square ? it.title : "");
  const small = it.labelSmall ? `<div class="label small">${esc(it.labelSmall)}</div>` : "";
  return `<div class="card ${it.square ? "sq" : ""}"><div class="img">${art}${badge}${prog}</div><div class="label">${esc(label)}</div>${small}</div>`;
}
function buttonHtml(b) {
  return `<div class="btn ${b.on ? "on" : ""} ${b.named ? "named" : ""}">${ICON[b.icon] || ""}<span>${esc(b.label)}</span></div>`;
}
function rowHtml(r, i) {
  if (r.kind === "buttons") return `<div class="row brow" data-r="${i}"><div class="buttons">${r.items.map(buttonHtml).join("")}</div>`
    + (r.chips && r.chips.length ? `<div class="mchips">${r.chips.map((c) => `<span class="mchip">${c.icon ? ICON[c.icon] : ""}${esc(c.text)}</span>`).join("")}</div>` : "")
    + (r.note ? `<p class="bnote">${esc(r.note)}</p>` : "")
    + (r.facts && r.facts.length ? `<div class="bfacts">${r.facts.map((f) => `<span>${esc(f.label)}</span><span>${esc(f.text)}</span>`).join("")}</div>` : "") + `</div>`;
  if (r.kind === "options" && r.fixed) return `<div class="row fixedph" data-r="${i}"></div>`;
  if (r.kind === "options") return `<div class="row" data-r="${i}"><div class="buttons opts">${r.items.map((b) => `<div class="btn opt"><span>${esc(b.label)}</span></div>`).join("")}</div></div>`;
  if (r.kind === "track") { const t = r.items[0]; return `<div class="row trkrow" data-r="${i}"><div class="trk"><span class="n">${esc(t.n)}</span><span class="t">${esc(t.title)}</span><span class="d">${esc(t.len)}</span></div></div>`; }
  if (r.kind === "keys") return `<div class="row" data-r="${i}"><div class="strip keys">${r.items.map((k) => `<div class="key ${k.wide ? "wide" : ""}">${esc(k.label)}</div>`).join("")}</div></div>`;
  const title = r.title ? `<h3>${esc(r.title)}</h3>` : "";
  return `<div class="row ${r.grid ? "grid" : ""} ${r.cls || ""}" data-r="${i}">${title}<div class="strip">${r.items.map((it) => cardHtml(it, r.kind, r.grid)).join("")}</div></div>`;
}
// One row again (a show's buttons follow the focused episode: Watch / Resume…). Redrawing all of
// them put every row back at its start, and they slid to where they were: it looked like scrolling.
function redrawRow(p, r) {
  const i = p.rows.indexOf(r), el = $("rows").children[i];
  if (i < 0 || !el) { p.rendered = false; return; }
  el.outerHTML = rowHtml(r, i);
  const now = $("rows").children[i];
  now.classList.add("dim");   // (drawPage marks the focused row right after)
  now.querySelectorAll(".progress i").forEach((b) => { b.style.width = `${b.dataset.w}%`; });
}
function renderRows(p) {
  const box = $("rows");
  box.innerHTML = p.rows.map(rowHtml).join("");
  // new rows go straight to where they belong (no slide from their start)
  box.classList.add("fresh");
  box.querySelectorAll(".progress i").forEach((i) => { i.style.width = `${i.dataset.w}%`; });
  // poster grids: their card width (gridFit) — set here, the page's CSP drops inline style="…"
  p.rows.forEach((r, i) => { if (r.cw) { const el = box.querySelector(`.row[data-r="${i}"]`); if (el) el.style.setProperty("--cw", `${r.cw}px`); } });
  p.rows.forEach((r, ri) => r.items.forEach((it, ci) => {
    if (!it.swatch) return;
    const el = box.children[ri] && box.children[ri].querySelectorAll(".card")[ci];
    if (!el) return;
    el.querySelector(".img").style.background = it.swatch.page;
    el.querySelector(".sw-bar").style.background = it.swatch.title;
    el.querySelector(".sw-acc").style.background = it.swatch.accent;
  }));
  $("tabs").innerHTML = p.tabs ? p.tabs.items.map((t) => `<div class="tab">${esc(t.label)}</div>`).join("") : "";
  // a library's filter bar stays put above the grid (like Plex)
  const fixed = p.rows.find((r) => r.kind === "options" && r.fixed);
  $("libBar").hidden = !fixed;
  document.body.classList.toggle("lib-bar", !!fixed);
  $("libBar").innerHTML = fixed ? `<div class="buttons opts">${fixed.items.map((b) => b.iconOnly
    ? `${fixed.count ? `<span class="count">${esc(fixed.count)}</span>` : ""}<div class="btn opt icon">${ICON[b.icon] || ""}</div>`
    : `${b.before ? `<span class="by">${esc(b.before)}</span>` : ""}<div class="btn opt ${b.plain ? "plain" : ""}">${b.sortIcon ? ICON.sort : ""}<span>${esc(b.label)}</span></div>`).join("")}</div>` : "";
  p.rendered = true;
}
// A line that doesn't fit (the focused card's title) scrolls: 2 s still, then to its end, 2 s there,
// back to the start at once, and over again. Its text goes in a <span> that can move (inline-block
// while it runs, see .run in tv.css). `speed`: px a second.
function marquee(el, speed = 40) {
  if (!el || el.classList.contains("run") || el.scrollWidth <= el.clientWidth + 1) return;
  if (!el.firstElementChild) el.innerHTML = `<span>${el.innerHTML}</span>`;
  el.classList.add("run");
  const span = el.firstElementChild, d = span.offsetWidth - el.clientWidth;
  if (d <= 1) { el.classList.remove("run"); return; }
  const hold = 2000, travel = Math.max(1.5, d / speed) * 1000, total = hold + travel + hold;
  span.animate([
    { transform: "translateX(0)", offset: 0 },
    { transform: "translateX(0)", offset: hold / total, easing: "ease-in-out" },
    { transform: `translateX(${-d}px)`, offset: (hold + travel) / total },
    { transform: `translateX(${-d}px)`, offset: 1 },
  ], { duration: total, iterations: Infinity });
}
// the focused card's title runs; the other cards' stop (and show their "…" again)
function marqueeLabel() {
  document.querySelectorAll("#rows .label.run").forEach((l) => {
    if (l.closest(".card.focus")) return;
    l.classList.remove("run");
    if (l.firstElementChild) l.firstElementChild.getAnimations().forEach((a) => a.cancel());
  });
  marquee(document.querySelector("#rows .card.focus .label:not(.small)"));
}
// A details page's summary, when it's cut off ("…"): a stop next to its row, like Plex's. page.sum:
// `row`, `dir` (the way to it from that row: Down to the summary under a show's or movie's
// buttons, Up to the hero's above an episode, a person's titles, a Discover title's buttons),
// `target()` (its element), `title()`. OK there, or a click on it, shows all of it.
function summaryCut(p) {
  const el = p.sum && p.sum.target();
  return !!el && el.offsetHeight > 0 && el.scrollHeight > el.clientHeight + parseFloat(getComputedStyle(el).lineHeight) / 2;
}
function summaryAct(name) {
  const p = page, s = p.sum;
  if (!p.sumFocus) {
    if (name !== s.dir || p.row !== s.row || !summaryCut(p)) return false;
    p.sumFocus = true; p.draw();
    return true;
  }
  if (name === "OK") { showSummary(p); return true; }
  if (name === "Y") return true;
  if (name === s.dir) {   // on past it, as from its row (nothing there: it stays)
    const all = p.allRows(), next = p.row + (s.dir === "Down" ? 1 : -1);
    if (!(next >= 0 && next < all.length && all[next].items.length)) return true;
    p.sumFocus = false;
    return false;
  }
  p.sumFocus = false; p.draw();   // back to its row (the other way, Left, Right, Back)
  return true;
}
function showSummary(p) {
  const el = p.sum && p.sum.target();
  if (!el) return;
  Dialog.open({ layout: "list", cls: "summary", title: p.sum.title(), scrollText: true,
    items: [{ label: tr("Close"), desc: el.textContent, action: () => {} }] });
  $("dlgSide").scrollTop = 0;
}
function drawPage(p) {
  // Still loading and nothing to show yet: leave what's on screen until the rows arrive.
  if (p.pending && !p.rows.length) return;
  if (!p.isPicker) { document.body.classList.remove("who-mode"); $("who").hidden = true; }
  document.body.classList.toggle("no-menu", !!p.noMenu);
  document.body.classList.toggle("details", !!(p.heroItem && p.heroItem.details));
  document.body.classList.toggle("person", !!(p.heroItem && p.heroItem.type === "person"));
  // library grids (Library / Collections / Categories tabs) have no hero, like Plex; nor has a page
  // with nothing on it (it showed the last page's)
  const blank = !p.heroItem && !p.drawHero && !p.rows.some((r) => r.items.length);
  document.body.classList.toggle("no-hero", !!((p.noHero && p.noHero()) || blank));
  $("ovMenu").hidden = !p.overflow;
  document.body.classList.toggle("series", !!p.poster);
  document.body.classList.toggle("series-down", !!p.poster && p.row > (p.tabs ? 1 : 0));   // (below the buttons; a season's tabs are above them)
  document.body.classList.toggle("series-wide", !!p.poster && !!p.posterWide);   // (an episode's 16:9 picture)
  if (p.poster && $("heroPoster").getAttribute("src") !== p.poster) $("heroPoster").src = p.poster;
  $("ovMenu").classList.toggle("focus", !!p.ovFocus && !menuOpen);
  if (!p.rendered) renderRows(p);
  const all = p.allRows();
  const rowEls = [...$("rows").children];
  // tabs
  if (p.tabs) [...$("tabs").children].forEach((el, i) => {
    el.classList.toggle("selected", i === p.tabs.selected);
    el.classList.toggle("focus", !menuOpen && p.row === 0 && i === p.tabs.col);
  });
  if (p.tabs) {   // a long tab bar (many seasons) scrolls: the focused / chosen tab as far left as it goes
    const bar = $("tabs"), el = bar.children[p.row === 0 ? p.tabs.col : p.tabs.selected];
    if (el) bar.scrollLeft = Math.max(0, el.offsetLeft - 6);   // (6: the bar's padding; it stops at its end)
  }
  // focus marks
  p.rows.forEach((r, ri) => {
    const el = r.fixed ? $("libBar") : rowEls[ri];
    if (!el) return;
    const items = el.querySelectorAll(rowItemSel(r));
    const isFocusRow = !menuOpen && !p.ovFocus && !p.azFocus && !p.sumFocus && all[p.row] === r;
    items.forEach((c, ci) => c.classList.toggle("focus", isFocusRow && ci === r.col));
    el.classList.toggle("dim", !isFocusRow);
    // keep the focused card in view: the row slides left once you pass the middle
    if (r.kind !== "buttons" && r.kind !== "options" && r.kind !== "track" && !r.grid) {   // (grids are sized to fit)
      const step = r.step || (r.kind === "wide" || r.kind === "landscape" || r.kind === "tiles" ? 368 : r.kind === "keys" ? 76 : r.kind === "set" ? 272 : 248);
      const contentX = 128;
      const visible = Math.floor((STAGE_W - contentX - 120) / (step * cardScale));   // (Card Size zooms the strip)
      const shift = Math.max(0, Math.min(r.col - (visible - 2), r.items.length - visible)) * step;
      el.querySelector(".strip").style.transform = `translateX(${-Math.max(0, shift)}px)`;
    }
  });
  marqueeLabel();
  // the focused row sits at the top of the rows area (rows above slide away)
  const contentRow = p.row - (p.tabs ? 1 : 0);
  if (p.pinned && contentRow >= 0 && rowEls[contentRow]) {
    $("rows").style.transform = `translateY(${-rowEls[contentRow].offsetTop}px)`;
  } else if (!p.pinned) {
    const pin = p.pinFrom != null && contentRow >= p.pinFrom && rowEls[contentRow];
    $("rows").style.transform = pin ? `translateY(${-rowEls[contentRow].offsetTop}px)` : "translateY(0)";
  }
  // hero: the focused item, else the page's own item
  const f = p.focused();
  const heroIt = f && f.title && f.key ? f : (p.heroItem || (p.rows[0] && p.rows[0].items[0]));
  if (heroIt && heroIt.key) showHero(heroIt);
  else if (p.drawHero) p.drawHero();
  // near the end of what's loaded (library grid): load more
  if (p.loadMore && contentRow >= p.rows.length - 3) p.loadMore();
  if (p.after) p.after(); else $("azBar").hidden = true;
  fitLayout(p);
  // a cut-off summary (see summaryAct): a pointer for the mouse, the white ring when it's focused
  const sumEl = p.sum ? p.sum.target() : null, cut = !!sumEl && summaryCut(p);
  if (!cut) p.sumFocus = false;
  document.querySelectorAll(".sumcut").forEach((e) => { if (e !== sumEl) e.classList.remove("sumcut", "sumfocus"); });
  if (sumEl) { sumEl.classList.toggle("sumcut", cut); sumEl.classList.toggle("sumfocus", cut && !!p.sumFocus && !menuOpen); }
  if ($("rows").classList.contains("fresh")) requestAnimationFrame(() => requestAnimationFrame(() => $("rows").classList.remove("fresh")));
}
function showPage(p, { push = false } = {}) {
  if (push && page) stack.push(page);
  if (!p.themeFor || p.themeFor !== themeFor) stopTheme();
  page = p;
  page.rendered = false;
  drawPage(page);
  if (p.gridGen !== gridGen) resizePage(p);
  else if (p.ver < dataVer) autoFreshen(p);
}

// ---- moving around -------------------------------------------------------------------
function move(dir) {
  if (menuOpen) {
    if (dir === "Up") menuMove(-1);
    else if (dir === "Down") menuMove(1);
    else if (dir === "Right") closeMenu();
    return;
  }
  if (!page) return;
  const all = page.allRows();
  if (!all[page.row] || !all[page.row].items.length) settleRow(page);
  const r = all[page.row];
  if (!r) { if (dir === "Left") openMenu(); return; }   // a page with nothing on it
  if (dir === "Left") {
    if (r.col > 0) r.col--;   // tabs open with OK, like Plex
    else if (r.kind !== "buttons" || r.col === 0) openMenu();
  } else if (dir === "Right") {
    if (r.col < r.items.length - 1) r.col++;
  } else {
    const next = page.row + (dir === "Down" ? 1 : -1);
    if (next >= 0 && next < all.length && all[next].items.length) {
      // within a grid (Browse, Collections, Categories…): straight down / up, the same column
      // (the last row can be shorter: its last card) — like Plex. Other rows keep their own place.
      if (r.grid && all[next].grid) all[next].col = Math.min(r.col, all[next].items.length - 1);
      page.row = next;
    }
  }
  page.draw();
}
let tabTimer = null;
function switchTab() {
  clearTimeout(tabTimer);
  const p = page;
  tabTimer = setTimeout(() => { if (p === page && p.onTab && p.tabs.col !== p.tabs.selected) { p.tabs.selected = p.tabs.col; p.onTab(p.tabs.col); } }, 300);
}
function ok() {
  if (menuOpen) return menuOk();
  if (!page) return;
  const r = page.allRows()[page.row];
  if (!r) return;
  if (r === page.tabs) { // a tab: open it and go to its content
    if (page.tabs.selected !== r.col) { page.tabs.selected = r.col; page.onTab(r.col); }
    return;
  }
  const it = r.items[r.col];
  if (!it) return;
  if (it.open && r.kind !== "buttons") return it.open();
  if (r.kind === "buttons" || r.kind === "keys") return it.action();
  if (r.kind === "options" || r.kind === "track") return it.action();
  if (it.type === "photo") return Photos.open(page, it);
  if (r.kind === "wide") return playItem(it, !!it.offset);
  if (r.kind === "landscape") return playItem(it, false);   // extras / trailers
  if (it.open) return it.open();                            // people, genres, sort buttons…
  openItem(it);
}
function back() {
  if (menuOpen) return menuBack();
  // Who's watching (no menu there): Back goes Home.
  if (page && page.noMenu && !stack.length) { const h = menuItems.find((m) => m.id === "home"); currentMenuId = "home"; h.open(); drawMenu(); return; }
  if (stack.length) { const prev = stack.pop(); if (prev.themeFor !== themeFor) stopTheme(); page = prev; prev.rendered = false; drawPage(prev); if (prev.gridGen !== gridGen) resizePage(prev); else if (prev.ver < dataVer) autoFreshen(prev); return; }
  if (!page) return openMenu();
  // On a page: first back to the top row, then the sidebar.
  const first = page.tabs ? 1 : 0;
  if (page.row > first) { page.row = first; page.draw(); return; }
  openMenu();
}

// ---- opening and playing --------------------------------------------------------------
function openItem(it) {
  // Watchlist items carry Plex's online id: find the copy on your server first.
  if (it.cloud) return openWatchlistItem(it);
  if (it.type === "movie" || it.type === "video" || it.type === "clip") return showPage(moviePage(it), { push: true });
  if (it.type === "show") return showPage(seriesPage(it.key), { push: true });
  if (it.type === "season") return showPage(showPage_(it.showKey, { seasonKey: it.key }), { push: true });
  // an episode (Continue Watching, Search…): the TV-style page with its season's episodes, it focused (as before 5.5.0)
  if (it.type === "episode") return showPage(episodeStripPage(it.showKey, { seasonKey: it.seasonKey, episodeKey: it.key }), { push: true });
  if (it.type === "collection") return showPage(listPage(it.title, `/library/collections/${it.key}/children`, it), { push: true });
  if (it.type === "playlist") return showPage(playlistPage(it), { push: true });
  if (it.type === "artist") return showPage(artistPage(it), { push: true });
  if (it.type === "album") return showPage(albumPage(it), { push: true });
  if (it.type === "track") return Music.playQueue([it.raw], 0);
  if (it.type === "photoalbum") return showPage(listPage(it.title, `/library/metadata/${it.key}/children`, it), { push: true });
  // Anything else opens in PC mode.
  desktop.tvOpenPc(`#!/server/${S.machineId}/details?key=${encodeURIComponent(`/library/metadata/${it.key}`)}`);
}
// media: a version's id (Play Version), else the first one, like Plex
async function playItem(it, resume, media = null, keepQueue = false) {
  if (!keepQueue) PlayQueue.endShuffle();
  Music.pauseForVideo();
  stopTheme();
  // The native player (mpv) plays everything straight from the server; the built-in one is the fallback.
  if (lastPrefs.playerEngine !== "builtin" && await desktop.nativeAvailable()) { nativePlaying = true; desktop.nativePlay({ key: it.key, resume: !!resume, media }); return; }
  Player.open(it, { resume: !!resume, media });
}
desktop.onNativeFailed((it) => { nativePlaying = false; if (it && it.key) Player.open(it, { resume: !!it.resume, media: it.media || null }); });
async function setWatched(it, on) {
  const ok = await api(on ? "/:/scrobble" : "/:/unscrobble", { key: it.key, identifier: "com.plexapp.plugins.library" }).then(() => true, () => false);
  if (ok) showWatched(it.key, on);
  dataVer++;   // the page you're on refreshes itself; the others when you go back to them
}
// The title's cards show it at once, on every page that has them: a library's grid you've
// scrolled into doesn't reload (it would lose your place), so its card kept the old state.
function showWatched(key, on) {
  const apply = (x) => {
    if (!x || x.key !== key) return;
    if (x.type === "show" || x.type === "season") x.viewedLeafCount = on ? x.leafCount : 0;
    else { x.viewCount = on ? Math.max(1, x.viewCount || 0) : 0; x.offset = 0; }
  };
  const pages = new Set([page, ...stack, ...pageCache.values()]);
  for (const p of pages) {
    if (!p) continue;
    apply(p.heroItem);
    for (const r of p.rows || []) for (const x of r.items || []) apply(x);
  }
  if (page) { page.rendered = false; drawPage(page); }
}
// Mark as watched / unwatched. A whole show or season (all its episodes) asks first, Cancel selected.
function markWatched(it, on, after) {
  const go = async () => { await setWatched(it, on); if (after) after(); };
  if (it.type !== "show" && it.type !== "season") return go();
  const name = it.type === "season" ? `${it.title} · ${it.labelBelow || it.sub || ""}` : it.title;
  Dialog.open({ layout: "list", title: on ? tr("Mark all of {name} as watched?", { name }) : tr("Mark all of {name} as unwatched?", { name }), items: [
    { label: tr("Cancel"), action: () => {} },
    { label: on ? tr("Mark as watched") : tr("Mark as unwatched"), action: go },
  ] });
}
// A show's episodes (the server's /allLeaves) in the order to watch them. Like Plex, a special
// goes where it aired: after the last episode shown on or before its air date (Sword Art Online:
// 1×25, then the special Extra Edition, then 2×1). Specials without a date have no place and are
// left out (`withUndated`: kept in front, where the server has them, to play on from one of them).
// `inOrder` false (Settings: Specials in Airing Order off): the server's order, specials first.
function watchOrder(leaves, inOrder = true, withUndated = false) {
  if (!inOrder) return leaves;
  const special = (e) => Number(e.parentIndex) === 0;
  const out = leaves.filter((e) => !special(e));
  const dated = leaves.filter((e) => special(e) && e.originallyAvailableAt)
    .sort((a, b) => a.originallyAvailableAt.localeCompare(b.originallyAvailableAt) || (a.index || 0) - (b.index || 0));
  for (const s of dated) {
    let at = 0;
    out.forEach((e, i) => { if (e.originallyAvailableAt && e.originallyAvailableAt <= s.originallyAvailableAt) at = i + 1; });
    out.splice(at, 0, s);
  }
  return withUndated ? [...leaves.filter((e) => special(e) && !e.originallyAvailableAt), ...out] : out;
}
// A show's next episode in watching order (watchOrder): the first not watched after the one you
// watched last — after 1×25 the special that aired before 2×1, where Plex's On Deck / Continue
// Watching (season by season) offers 2×1. null: nothing after it (keep what the server says).
async function nextInOrder(showKey) {
  const order = watchOrder(mc(await api(`/library/metadata/${showKey}/allLeaves`)).Metadata || []);
  let last = -1, at = -1;
  order.forEach((e, i) => { if (e.viewCount > 0 && (e.lastViewedAt || 0) >= at) { at = e.lastViewedAt || 0; last = i; } });
  return order.slice(last + 1).find((e) => !(e.viewCount > 0 && !e.viewOffset)) || null;
}
// Plex's Continue Watching / On Deck hubs, with Specials in Airing Order on: a show's "next up"
// episode in watching order (one you're in the middle of stays as it is).
async function airedDeck(hubs) {
  if (lastPrefs.specialsInOrder === false) return hubs;
  await Promise.all((hubs || []).filter((h) => /continue|ondeck|on deck/i.test(`${h.hubIdentifier || ""} ${h.title || ""}`)).map(async (h) => {
    h.Metadata = await Promise.all((h.Metadata || []).map(async (m) => {
      if (m.type !== "episode" || m.viewOffset || !m.grandparentRatingKey) return m;
      const next = await nextInOrder(m.grandparentRatingKey).catch(() => null);
      return next && String(next.ratingKey) !== String(m.ratingKey) ? next : m;
    }));
  }));
  return hubs;
}
// A show's On Deck episode (Plex's), in watching order when Specials in Airing Order is on.
async function deckInOrder(showKey, d) {
  if (!d || d.viewOffset || lastPrefs.specialsInOrder === false) return d;
  return (await nextInOrder(showKey).catch(() => null)) || d;
}
// A season's episodes. With Specials in Airing Order on, a special that aired in the middle of the
// season goes between its episodes, where Up Next plays it (Sword Art Online season 3: Alicization
// 18.5 after episode 18); one between two seasons stays with the specials. `specialsKey`: the
// show's Specials season.
async function seasonEpisodes(seasonKey, index, specialsKey) {
  const [own, specials] = await Promise.all([
    api(`/library/metadata/${seasonKey}/children`).then((r) => mc(r).Metadata || []),
    lastPrefs.specialsInOrder !== false && index > 0 && specialsKey
      ? api(`/library/metadata/${specialsKey}/children`).then((r) => mc(r).Metadata || []).catch(() => []) : [],
  ]);
  if (!specials.length || !own.length) return own;
  const order = watchOrder([...specials, ...own]);
  const first = order.indexOf(own[0]), last = order.indexOf(own[own.length - 1]);
  return first < 0 || last < first ? own : order.slice(first, last + 1);
}
// A show or season: the episode to watch. A show: Plex's On Deck (the one you're on), else the
// first one not watched yet in watching order (else the first); a season: its first not watched.
async function nextEpisodeOf(it) {
  if (it.type !== "show") {
    const kids = it.showKey && lastPrefs.specialsInOrder !== false ? mc(await api(`/library/metadata/${it.showKey}/children`).catch(() => null)).Metadata || [] : [];
    const sp = kids.find((s) => s.type === "season" && Number(s.index) === 0);
    const eps = (await seasonEpisodes(it.key, it.raw ? Number(it.raw.index) : 0, sp && sp.ratingKey)).map(norm);
    return eps.find((e) => !watched(e)) || eps[0] || null;
  }
  const [meta, leaves] = await Promise.all([
    api(`/library/metadata/${it.key}`, { includeOnDeck: 1 }).catch(() => null),
    api(`/library/metadata/${it.key}/allLeaves`),
  ]);
  const m = (mc(meta).Metadata || [])[0];
  const deck = await deckInOrder(it.key, m && m.OnDeck && m.OnDeck.Metadata && m.OnDeck.Metadata[0]);   // (specials where they aired)
  if (deck) return norm(deck);
  const all = mc(leaves).Metadata || [];
  const order = watchOrder(all, lastPrefs.specialsInOrder !== false);
  const eps = (order.length ? order : all).map(norm);   // (only undated specials: those)
  return eps.find((e) => !watched(e)) || eps[0] || null;
}
// Y (Triangle), C / Delete / the menu key, or a right-click on a title: what you can do with it, like
// Plex's ⋯ menu (a season: watch it, mark it watched…). `extra`: the page's own (a playlist: remove).
function itemMenu(it, extra = []) {
  const known = it && it.key && !it.cloud && ["movie", "episode", "show", "season"].includes(it.type);
  if (!known && !extra.length) return;
  const many = known && (it.type === "show" || it.type === "season");
  const after = () => { if (page) freshen(page); };
  const items = !known ? [] : [
    { label: !many && it.offset ? tr("Resume") : tr("Watch"), action: async () => {
      const ep = many ? await nextEpisodeOf(it).catch(() => null) : it;
      if (ep) playItem(ep, !!ep.offset); else toast(tr("Couldn't play this"));
    } },
    ...(!many && it.offset ? [{ label: tr("Play from start"), action: () => playItem(it, false) }] : []),
    ...(!many ? versionItem(it) : []),
    ...(many ? [{ label: tr("Shuffle"), action: () => shufflePlay(it) }] : []),
    ...queueItems(it),
    ...(it.cw ? [{ label: tr("Remove from Continue Watching"), action: () => removeFromContinue(it) }] : []),
    ...(!many ? togetherItem(it) : []),
    ...(!many ? [{ label: tr("Get Info"), action: () => infoDialog(it) }] : []),
    { label: watched(it) ? tr("Mark as unwatched") : tr("Mark as watched"), action: () => markWatched(it, !watched(it), after) },
    { label: tr("Audio & subtitles"), action: () => tracksDialog(it, after) },
    { label: tr("Add to Playlist"), action: () => showPage(addToPlaylistPage(it), { push: true }) },
    ...(it.type === "episode" && it.showKey && it.seasonKey && !(page && page.seasonKey === it.seasonKey) ? [{ label: tr("Go to Season"), action: () => showPage(showPage_(it.showKey, { seasonKey: it.seasonKey, episodeKey: it.key }), { push: true }) }] : []),
    ...((it.type === "episode" || it.type === "season") && it.showKey && !(page && page.showKey === it.showKey) ? [{ label: tr("Go to show"), action: () => showPage(seriesPage(it.showKey), { push: true }) }] : []),
  ];
  const name = !it ? "" : it.type === "episode" ? `${it.title} · ${it.epTitle}` : it.type === "season" ? `${it.title} · ${it.labelBelow || it.sub || ""}` : it.title;
  Dialog.open({ layout: "list", title: name, items: [...items, ...extra] });
}

// ---- Home ------------------------------------------------------------------------------
function hubRows(hubs) {
  return hubs.filter((h) => h.Metadata && h.Metadata.length).map((h) => ({
    kind: "posters", title: h.title, col: 0,
    // (Continue Watching's titles can be removed from it, like Plex)
    items: h.Metadata.map(norm).map((it) => ({ ...it, labelBelow: "", cw: /continueWatching|ondeck|inprogress/i.test(h.hubIdentifier || "") })),
  }));
}
function homePage() {
  const p = makePage({});
  // the ⋮ by the clock (Up from the top row), like Plex: Manage Home Screen
  p.overflow = true;
  p.onAct = (name) => {
    if (!p.ovFocus) {
      if (name === "Up" && p.row === 0) { p.ovFocus = true; p.draw(); return true; }
      return false;
    }
    if (name === "OK") { manageHome(); return true; }
    if (name === "Down" || name === "Back") { p.ovFocus = false; p.draw(); return true; }
    if (name === "Left") { p.ovFocus = false; openMenu(); return true; }
    return true;
  };
  loadInto(p, async () => {
    const libs = homeLibs();
    const [cont, perLib, hubs] = await Promise.all([
      api("/hubs/continueWatching", { count: 30 }).catch(() => null),
      // like Plex: Recently Added in each library ("Recently Added in Movies"…), in the sidebar's order
      libs.length ? api("/hubs/promoted", { contentDirectoryID: libs.join(","), count: 20, excludeContinueWatching: 1 }).catch(() => null) : {},
      api("/hubs", { count: 20, excludeContinueWatching: 1 }).catch(() => null),
    ]);
    if (!perLib && !hubs) throw new Error("no hubs");
    const rows = [];
    const cw = await airedDeck(mc(cont).Hub || []);   // (a show's next episode with its specials where they aired)
    rows.push(...hubRows(cw));
    // Plex's own list has one Recently Added row per kind ("Recently Added Movies", "… TV"): with
    // the libraries' rows, only Recent Playlists comes from it (an older server: all of it)
    const grouped = mc(hubs).Hub || [];
    const list = perLib ? [...(mc(perLib).Hub || []), ...grouped.filter((h) => /^home\.playlists/.test(h.hubIdentifier || ""))] : grouped;
    rows.push(...hubRows(list.filter((h) => !/continue|on deck/i.test(h.title) || !cw.length)));
    return rows.length ? rows : [{ kind: "posters", title: tr("Nothing to show here right now"), col: 0, items: [] }];
  });
  return p;
}

function manageHome() {
  Dialog.open({
    layout: "side", title: tr("Manage Home Screen"), icon: "plexmark",
    items: [{ label: tr("Reset All Customizations"), desc: tr("Restore the default sidebar: its order and the entries you unpinned."), action: confirmReset }],
  });
}
// It's only Up, OK, OK from Home's top row: ask first, with Cancel selected.
function confirmReset() {
  Dialog.open({ layout: "list", title: tr("Reset your sidebar order and the entries you unpinned?"), items: [
    { label: tr("Cancel"), action: () => {} },
    { label: tr("Reset All Customizations"), action: () => { writeOrder([]); writeList("tvMenuHidden", []); buildMenu(); drawMenu(); sidebarChanged(); toast(tr("Sidebar restored")); } },
  ] });
}
// Rows of 7 posters (a grid you move through like rows).
function gridRows(items, title) {
  const rows = [];
  const { per: n, cw } = gridFit();   // 7 at 100 % text size, at least 5
  for (let i = 0; i < items.length; i += n) rows.push({ kind: "posters", grid: true, cw, title: i === 0 ? title : "", col: 0, items: items.slice(i, i + n) });
  return rows;
}
// A plain list of things as a poster grid (a collection, a playlist, a genre, an actor).
function listPage(title, path, heroItem = null, params = {}) {
  const p = makePage({ heroItem });
  loadInto(p, async () => {
    const items = (mc(await api(path, params)).Metadata || []).map(norm);
    return items.length ? gridRows(items, title) : [{ kind: "posters", title: tr("{title} — nothing here", { title }), col: 0, items: [] }];
  });
  return p;
}

// ---- a library: Recommended / Library / Collections / Categories -----------------------
const SORTS = [
  { label: tr("Title"), v: "titleSort" }, { label: tr("Recently added"), v: "addedAt:desc" },
  { label: tr("Release date"), v: "originallyAvailableAt:desc" }, { label: tr("Year"), v: "year:desc" },
  { label: tr("Rating"), v: "rating:desc" }, { label: tr("Recently watched"), v: "lastViewedAt:desc" },
];
const SHOWS = [{ label: tr("All"), q: {} }, { label: tr("Unwatched Only"), q: { unwatched: 1 } }, { label: tr("In progress"), q: { inProgress: 1 } }];
// What each library had chosen — its tab, and Browse's "All ▾ by Title ▾" — is kept per library
// (and per Plex user on this PC, like the menu), so it opens that way again, also after a restart.
function libChoices(sec) {
  const id = `${(S && S.machineId) || ""}/${sec.key}`;
  const all = () => { try { const v = JSON.parse(localStorage.getItem(userKey("tvLibChoices")) || "{}"); return v && typeof v === "object" ? v : {}; } catch { return {}; } };
  const c = all()[id] || {};
  return {
    tab: [0, 1, 2, 3].includes(c.tab) ? c.tab : 0,
    sort: Math.max(0, SORTS.findIndex((x) => x.v === c.sort)),
    show: [0, 1, 2].includes(c.show) ? c.show : 0,
    filter: c.filter && typeof c.filter === "object" && c.filter.q && typeof c.filter.q === "object" ? c.filter : null,
    save: (v) => { try { const a = all(); a[id] = { ...a[id], ...v }; localStorage.setItem(userKey("tvLibChoices"), JSON.stringify(a)); } catch {} },
  };
}
function libraryPage(sec) {
  const kept = libChoices(sec);
  const tabs = { kind: "tabs", items: [{ label: tr("Recommended") }, { label: tr("Browse") }, { label: tr("Collections") }, { label: tr("Categories") }], col: kept.tab, selected: kept.tab };
  const p = makePage({ tabs });
  p.noHero = () => tabs.selected > 0;
  let sort = kept.sort, show = kept.show;
  // Filter, like Plex: one of the library's own filters (Genre, Year, Decade, Resolution, Actor…)
  // and a value — { q: its query, label: "Genre: Comedy" }
  let filt = kept.filter;
  const filtQ = () => (filt ? filt.q : {});
  const remember = () => kept.save({ tab: tabs.selected, sort: SORTS[sort].v, show, filter: filt });
  const libType = sec.type === "show" ? 2 : sec.type === "artist" ? 8 : 1;
  const setFilter = (f) => { filt = f; remember(); loadLibrary(); };
  const chooseFilter = async () => {
    const all = mc(await api(`/library/sections/${sec.key}/filters`, { type: libType }).catch(() => null)).Directory || [];
    const cats = all.filter((f) => f.key && !/^(unwatched|unwatchedLeaves|inProgress)$/.test(f.filter || ""));
    if (!cats.length) return toast(tr("Couldn't load this from your Plex server."));
    Dialog.open({ layout: "list", title: tr("Filter"), items: [
      ...(filt ? [{ label: tr("Clear filter"), action: () => setFilter(null) }] : []),
      ...cats.map((c) => ({ label: (filt && filt.field === c.filter ? "✓  " : "") + c.title, action: () => pickFilterValue(c) })),
    ] });
  };
  const pickFilterValue = async (c) => {
    // a yes / no one (Unmatched, Duplicates…): on at once
    if (c.filterType === "boolean") return setFilter({ field: c.filter, q: { [c.filter]: 1 }, label: c.title });
    const path = String(c.key).replace(/^https?:\/\/[^/]+/, "");
    const [p0, qs] = path.split("?");
    const vals = mc(await api(p0, Object.fromEntries(new URLSearchParams(qs || ""))).catch(() => null)).Directory || [];
    if (!vals.length) return toast(tr("Nothing here"));
    const qOf = (v) => {
      // the server's own link for the value ("…/all?genre=12") says how to ask; else filter=key
      const fq = String(v.fastKey || "").split("?")[1];
      const q = fq ? Object.fromEntries(new URLSearchParams(fq)) : { [c.filter]: String(v.key) };
      delete q.type;
      return q;
    };
    const cur = filt && filt.field === c.filter ? vals.findIndex((v) => JSON.stringify(qOf(v)) === JSON.stringify(filt.q)) : -1;
    Dialog.open({ layout: "list", title: c.title, focus: Math.max(0, cur),
      items: vals.map((v, i) => ({ label: (i === cur ? "✓  " : "") + v.title, action: () => setFilter({ field: c.filter, q: qOf(v), label: `${c.title}: ${v.title}` }) })) });
  };
  // What each tab showed last time: switching back shows it at once (then refreshes quietly).
  const tabRows = [];
  const keep = (i) => (rows) => { tabRows[i] = { rows, loadMore: null }; };
  const loadRecommended = (o = {}) => loadInto(p, async () => {
    // (with the library's Recent Playlists, like Plex; not its radio stations or TIDAL)
    const hubs = await airedDeck(mc(await api(`/hubs/sections/${sec.key}`, { count: 20, includeLibraryPlaylists: 1 })).Hub || []);
    // A TV library hidden from Home (Plex: "Exclude from home screen"): the server fills its
    // Recently Added from Home's list, which leaves the library out, so it comes back empty. Fill it
    // with the shows by their newest episode (the same order, one card a show).
    const added = hubs.find((h) => /^tv\.recentlyadded/.test(h.hubIdentifier || "") && !(h.Metadata && h.Metadata.length));
    if (added) added.Metadata = mc(await api(`/library/sections/${sec.key}/all`, { type: 2, sort: "episode.addedAt:desc", "X-Plex-Container-Start": 0, "X-Plex-Container-Size": 20 }).catch(() => null)).Metadata;
    const rows = hubRows(hubs);
    return rows.length ? rows : [{ kind: "posters", title: tr("Nothing recommended in this library yet"), col: 0, items: [] }];
  }, { ...o, done: keep(0) });
  // The Library tab pages in 84 titles at a time; the old grid stays up until the first batch is in.
  let libLoad = null;
  // posters across the Browse grid (6 at 100 % text size; the A–Z bar keeps the right edge)
  const libPer = () => gridFit(160).per;   // (at least 5)
  const loadLibrary = ({ quiet = false } = {}) => {
    p.loadSeq = (p.loadSeq || 0) + 1;   // drops answers still on their way for the other tabs
    const { per, cw } = gridFit(160);
    let start = 0, total = Infinity, loading = false;
    const old = p.rows[0] && p.rows[0].kind === "options" ? p.rows[0] : null;
    const opts = {
      kind: "options", fixed: true, col: old ? old.col : 0,
      items: [
        // like Plex: "All ▾  by  Title ▾" — each opens its list
        { label: SHOWS[show].label, action: () => Dialog.open({ layout: "list", title: sec.title, focus: show,
          items: SHOWS.map((x, i) => ({ label: (i === show ? "✓  " : "") + x.label, action: () => { show = i; remember(); loadLibrary(); } })) }) },
        { label: sec.type === "show" ? tr("Shows") : sec.type === "artist" ? tr("Artists") : tr("Movies"), plain: true, action: () => {} },
        { label: filt ? filt.label : tr("Filter"), action: () => chooseFilter() },
        { label: SORTS[sort].label, sortIcon: true, before: tr("by"), action: () => Dialog.open({ layout: "list", title: tr("Sort by"), focus: sort,
          items: SORTS.map((x, i) => ({ label: (i === sort ? "✓  " : "") + x.label, action: () => { sort = i; remember(); loadLibrary(); } })) }) },
        // ⋮: play the library from the top, or something at random
        { icon: "dots", iconOnly: true, label: tr("More"), action: () => Dialog.open({ layout: "list", title: sec.title,
          items: [{ label: tr("Play"), action: () => playLibrary(false) }, { label: tr("Shuffle"), action: () => playLibrary(true) }] }) },
      ],
    };
    const rows = [opts];
    const loadMore = libLoad = async () => {
      if (loading || start >= total) return;
      loading = true;
      const first = start === 0;
      if (first && !quiet) busy(true);
      try {
        // with collections, like Plex: a movie that's in a collection shows as the collection
        // ("300 Collection · 2 movies"), as the library's collection setting on the server says
        const r = mc(await api(`/library/sections/${sec.key}/all`, { "X-Plex-Container-Start": start, "X-Plex-Container-Size": 84, sort: SORTS[sort].v, includeCollections: filt ? 0 : 1, ...SHOWS[show].q, ...filtQ() }));
        if (libLoad !== loadMore) return;   // sort/show changed meanwhile
        total = r.totalSize ?? r.size ?? 0;
        opts.count = tr("{n} Items", { n: total });
        const items = (r.Metadata || []).map(norm);
        start += items.length;
        if (!items.length) total = start;
        // 6 to a row (the A–Z bar has the right edge), no heading — like Plex
        const last = rows[rows.length - 1];
        let rest = items;
        if (rows.length > 1 && last.items.length < per) { const fill = per - last.items.length; last.items.push(...rest.slice(0, fill)); rest = rest.slice(fill); }
        for (let i = 0; i < rest.length; i += per) rows.push({ kind: "posters", grid: true, cw, title: "", col: 0, items: rest.slice(i, i + per) });
        tabRows[1] = { rows, loadMore };
        if (p.tabs.selected !== 1 || (!first && p.rows !== rows)) return;
        if (first) {
          if (quiet) keepCols(p.rows, rows);
          p.rows = rows; p.loadMore = loadMore; p.pending = false;
          if (!quiet) p.row = 1;
          else if (p.row >= p.allRows().length) p.row = 1;
        }
        if (page === p) { p.rendered = false; drawPage(p); }
      } catch (err) {
        if (first && !quiet && libLoad === loadMore) showError(tr("Couldn't load this from your Plex server."), tr("Try again"), () => loadLibrary());
      } finally {
        loading = false;
        if (first && !quiet) busy(false);
      }
    };
    loadMore();
    loadLetters();
  };
  // ---- the Library tab's A–Z bar: Plex's own letter counts (only when sorted by title) ----
  let az = [];   // [{ ch, size, start }]
  const loadLetters = async () => {
    az = [];
    if (SORTS[sort].v !== "titleSort") { if (page === p) p.draw(); return; }
    try {
      const d = mc(await api(`/library/sections/${sec.key}/firstCharacter`, { includeCollections: filt ? 0 : 1, ...SHOWS[show].q, ...filtQ() })).Directory || [];   // the same list as the grid
      let n = 0;
      az = d.map((x) => { const e = { ch: x.title, size: Number(x.size) || 0, start: n }; n += e.size; return e; });
    } catch {}
    if (page === p) p.draw();
  };
  const gridItems = () => p.rows.slice(1).flatMap((r) => r.items);
  const letterOf = (it) => {
    const t = String((it && ((it.raw && it.raw.titleSort) || it.title)) || "").trim().toUpperCase();
    const c = t[0] || "#";
    return /[A-Z]/.test(c) ? c : "#";
  };
  const azIndexFor = (ch) => Math.max(0, az.findIndex((e) => e.ch === ch));
  async function jumpTo(k) {
    const e = az[k];
    if (!e) return;
    for (let tries = 0; tries < 60 && gridItems().length <= e.start && p.loadMore; tries++) { await p.loadMore(); await new Promise((r) => setTimeout(r, 60)); }
    const idx = Math.min(e.start, gridItems().length - 1);
    if (idx < 0) return;
    const per = libPer();
    p.row = 2 + Math.floor(idx / per);
    const r = p.allRows()[p.row];
    if (r) r.col = idx % per;
    p.azFocus = false;
    p.draw();
  }
  async function playLibrary(shuffle) {
    try {
      // a real title (the grid can start with a collection)
      let it = (mc(await api(`/library/sections/${sec.key}/all`, { sort: shuffle ? "random" : SORTS[sort].v, "X-Plex-Container-Size": 1, ...SHOWS[show].q })).Metadata || []).map(norm)[0];
      if (!it) return;
      // a show: its next episode (the first one not watched yet)
      if (it.type === "show") {
        const eps = (mc(await api(`/library/metadata/${it.key}/allLeaves`)).Metadata || []).map(norm);
        it = (shuffle ? eps[Math.floor(Math.random() * eps.length)] : eps.find((e) => !watched(e))) || eps[0];
        if (!it) return;
      }
      playItem(it, !!it.offset);
    } catch { toast(tr("Couldn't play this")); }
  }
  // keys: Right at the end of a grid row goes to the A–Z bar; there Up / Down pick a letter, OK jumps
  p.onAct = (name) => {
    if (tabs.selected !== 1 || !az.length) { p.azFocus = false; return false; }
    if (p.azFocus) {
      if (name === "Up") p.azIndex = Math.max(0, p.azIndex - 1);
      else if (name === "Down") p.azIndex = Math.min(az.length - 1, p.azIndex + 1);
      else if (name === "OK") { jumpTo(p.azIndex); return true; }
      else if (name === "Left" || name === "Back") p.azFocus = false;
      else return true;
      p.draw();
      return true;
    }
    const r = p.allRows()[p.row];
    if (name === "Right" && r && r.grid && r.col >= r.items.length - 1) {
      p.azFocus = true; p.azIndex = azIndexFor(letterOf(r.items[r.col])); p.draw();
      return true;
    }
    return false;
  };
  // draw the bar; the letter of the focused title is lit, like Plex
  p.after = () => {
    const bar = $("azBar");
    const on = tabs.selected === 1 && az.length > 0 && page === p;
    bar.hidden = !on;
    if (!on) return;
    const r = p.allRows()[p.row];
    const cur = p.azFocus ? -1 : r && r.grid ? azIndexFor(letterOf(r.items[r.col])) : -1;
    bar.innerHTML = az.map((e, i) => `<div class="${i === cur ? "cur" : ""} ${p.azFocus && i === p.azIndex ? "focus" : ""}">${esc(e.ch)}</div>`).join("");
    // (taller than the room there is, the bar scrolls: the focused / lit letter in the middle)
    const lit = bar.querySelector(".focus") || bar.querySelector(".cur");
    if (lit) bar.scrollTop = lit.offsetTop - (bar.clientHeight - lit.offsetHeight) / 2;
  };
  const loadCollections = (o = {}) => loadInto(p, async () => {
    const items = (mc(await api(`/library/sections/${sec.key}/collections`)).Metadata || []).map(norm);
    return items.length ? gridRows(items, tr("Collections")) : [{ kind: "posters", title: tr("No collections in this library"), col: 0, items: [] }];
  }, { ...o, done: keep(2) });
  const loadCategories = (o = {}) => loadInto(p, async () => {
    const genres = mc(await api(`/library/sections/${sec.key}/genre`)).Directory || [];
    const tiles = genres.map((g) => ({ title: g.title, open: () => showPage(listPage(g.title, `/library/sections/${sec.key}/all`, null, { genre: g.key, sort: "titleSort" }), { push: true }) }));
    const rows = [];
    const n = perRow(368);   // 4 at 100 % text size
    for (let i = 0; i < tiles.length; i += n) rows.push({ kind: "tiles", grid: true, title: i === 0 ? tr("Genres") : "", col: 0, items: tiles.slice(i, i + n) });
    return rows.length ? rows : [{ kind: "posters", title: tr("Nothing to show here right now"), col: 0, items: [] }];
  }, { ...o, done: keep(3) });
  const loaders = [loadRecommended, loadLibrary, loadCollections, loadCategories];
  p.onTab = (i) => {
    remember();
    const saved = tabRows[i];
    if (saved) {
      p.rows = saved.rows; p.loadMore = saved.loadMore;
      p.row = saved.rows.length ? 1 : 0;
      settleRow(p);
      if (page === p) { p.rendered = false; drawPage(p); }
      // the Library grid only refreshes from the top, so leave it be once you've paged down it
      if (i !== 1) loaders[i]({ quiet: true });
    } else {
      p.loadMore = null;   // the old tab stays on screen until the new one arrives
      loaders[i]();
    }
  };
  // A new Text Size: forget what the tabs showed (their grids hold the old number of cards per
  // row) and load the tab you're on again.
  p.onResize = () => {
    tabRows.length = 0;
    if (p.tabs.selected === 1) p.row = 1;
    loaders[p.tabs.selected]({ quiet: true });
  };
  // Coming back to this library from the menu or the player: refresh the tab you're on.
  p.refresh = () => {
    const i = p.tabs.selected;
    if (i === 1 && p.row > 1) return;
    loaders[i]({ quiet: true });
  };
  loaders[tabs.selected]();   // the tab you had chosen last time
  return p;
}

// Load rows into a page. What's on screen stays until the new rows arrive (no blank page),
// and a newer load for the same page wins over an older one still on its way.
// quiet: a refresh behind the scenes — no spinner, no error, focus stays where it is.
async function loadInto(p, fetchRows, { quiet = false, done = null } = {}) {
  const seq = p.loadSeq = (p.loadSeq || 0) + 1;
  p.reload = () => loadInto(p, fetchRows, { quiet: true, done });
  if (!p.rows.length) p.pending = true;
  if (!quiet) busy(true);
  try {
    const rows = await fetchRows();
    if (seq !== p.loadSeq) return;
    p.pending = false;
    if (done) done(rows);
    if (quiet && sameRows(p.rows, rows)) return;
    if (quiet) keepCols(p.rows, rows);
    p.rows = rows;
    if (p.row >= p.allRows().length) p.row = p.tabs ? 1 : 0;
    if (!quiet && p.tabs && p.row === 0) p.row = rows.length ? 1 : 0;
    settleRow(p);
    if (page === p) { p.rendered = false; drawPage(p); }
  } catch (err) {
    if (seq !== p.loadSeq) return;
    p.pending = false;
    if (!quiet) showError(tr("Couldn't load this from your Plex server."), tr("Try again"), () => loadInto(p, fetchRows, { done }));
  } finally { if (!quiet) busy(false); }
}
// The focus on a row that's there and has something to pick: the first such row below the tabs,
// else the tabs (an empty tab left it on a row that wasn't there, and no key moved it).
function settleRow(p) {
  const all = p.allRows();
  if (all[p.row] && all[p.row].items.length) return;
  const i = all.findIndex((r, k) => k >= (p.tabs ? 1 : 0) && r.items.length);
  p.row = i >= 0 ? i : 0;
}
function sameRows(a, b) {
  try {
    const sig = (rows) => JSON.stringify(rows, (k, v) => (k === "col" ? undefined : v));
    return sig(a) === sig(b);
  } catch { return false; }
}
// A refreshed page keeps the card you were on in each row.
function keepCols(old, rows) {
  rows.forEach((r, i) => {
    const o = old[i];
    if (o && o.kind === r.kind && o.title === r.title) r.col = Math.max(0, Math.min(o.col, r.items.length - 1));
  });
}

// ---- extra rows on details pages ------------------------------------------------------
function peopleRow(m) {
  const people = [...(m.Role || []).map((r) => ({ ...r, kind: "actor" })), ...(m.Director || []).map((d) => ({ ...d, role: tr("Director"), kind: "director" }))].slice(0, 20);
  if (!people.length) return null;
  return {
    kind: "people", title: tr("Cast & Crew"), col: 0,
    items: people.map((r) => ({
      title: r.tag, role: r.role || "", thumb: r.thumb,
      open: () => showPage(personPage({ name: r.tag, kind: r.kind, id: r.id, thumb: r.thumb, tagKey: r.tagKey }), { push: true }),
    })),
  };
}
// An actor's (or director's) page: their photo and name on top, when and where they were born
// and their biography (Plex's online metadata), then their movies and shows, newest first, from
// all your movie and TV libraries (Plex lists only the library you came from).
function personPage({ name, kind, id, thumb, tagKey }) {
  const p = makePage({ heroItem: { key: `person-${id}`, type: "person", title: name, sub: "", summary: "", facts: [], genres: [], cast: [], directors: [] } });
  p.focused = () => null;   // the hero stays the person's
  p.poster = thumb ? img(thumb, 390, 585) : "";
  // the biography, cut off: Up to it from their titles, OK for all of it (see summaryAct)
  p.sum = { row: 0, dir: "Up", target: () => $("heroSummary"), title: () => name };
  loadInto(p, async () => {
    const libs = sections.filter((s) => s.type === "movie" || s.type === "show");
    const [found, bio] = await Promise.all([
      Promise.all(libs.map((s) => api(`/library/sections/${s.key}/all`, { [kind]: id }).then((r) => mc(r).Metadata || []).catch(() => null))),
      tagKey ? desktop.tvProvider(`${PROVIDER.discover.base}/library/people/${tagKey}`).then((r) => (mc(r).Metadata || [])[0] || null).catch(() => null) : null,
    ]);
    if (libs.length && found.every((x) => x === null)) throw new Error("no libraries");
    const seen = new Set();   // (the same title in two libraries: once)
    const all = found.flat().filter((m) => m && !seen.has(m.guid || m.ratingKey) && seen.add(m.guid || m.ratingKey)).map(norm)
      .sort((a, b) => (b.year || 0) - (a.year || 0) || String(a.title).localeCompare(String(b.title)));
    const movies = all.filter((it) => it.type === "movie"), shows = all.filter((it) => it.type === "show");
    const born = bio && bio.bornAt ? fmtDate(`${bio.bornAt}T00:00`) : "";   // (local midnight: not the day before)
    p.heroItem = { ...p.heroItem, summary: (bio && bio.summary) || "",
      sub: !born ? "" : bio.birthPlace ? tr("Born {date} in {place}", { date: born, place: bio.birthPlace }) : tr("Born {date}", { date: born }),
      facts: [movies.length && (movies.length === 1 ? tr("1 movie") : tr("{n} movies", { n: movies.length })),
        shows.length && (shows.length === 1 ? tr("1 show") : tr("{n} shows", { n: shows.length }))].filter(Boolean) };
    if (!p.poster && bio && bio.thumb) p.poster = img(bio.thumb, 390, 585);
    const by = kind === "director";
    const rows = [
      ...gridRows(movies, by ? tr("Movies directed by {name}", { name }) : tr("Movies with {name}", { name })),
      ...gridRows(shows, by ? tr("TV shows directed by {name}", { name }) : tr("TV shows with {name}", { name })),
    ];
    return rows.length ? rows : [{ kind: "posters", title: tr("{title} — nothing here", { title: name }), col: 0, items: [] }];
  });
  return p;
}
async function extraRows(m, { related = false } = {}) {
  const rows = [];
  const pr = peopleRow(m);
  if (pr) rows.push(pr);
  const [similar, extras] = await Promise.all([
    related ? api(`/hubs/metadata/${m.ratingKey}/related`, { count: 12 }).catch(() => null)
      : api(`/library/metadata/${m.ratingKey}/similar`, { count: 20 }).catch(() => null),
    api(`/library/metadata/${m.ratingKey}/extras`).catch(() => null),
  ]);
  if (related) {
    for (const h of mc(similar).Hub || []) {
      if (h.Metadata && h.Metadata.length) rows.push({ kind: "posters", cls: "small", step: 218, title: h.title, col: 0, items: h.Metadata.map(norm).map(smallCard) });
    }
  } else {
    const sim = (mc(similar).Metadata || []).map(norm);
    if (sim.length) rows.push({ kind: "posters", title: tr("More like this"), col: 0, items: sim });
  }
  const ex = (mc(extras).Metadata || []).map(norm);
  if (ex.length) rows.push({ kind: "landscape", title: tr("Extras & trailers"), col: 0, items: ex });
  return rows;
}

// A small card like Plex's on a show's page: the name, then its seasons (a show) or its year
const smallCard = (it) => ({ ...it, labelBelow: it.title,
  labelSmall: it.type === "show" ? (it.childCount === 1 ? tr("1 season") : it.childCount ? tr("{n} seasons", { n: it.childCount }) : "") : String(it.year || "") });

// The buttons on a details page, like Plex's: Play (or Resume) with its name, then round ones —
// play from the start, watched, and ⋯ for the rest (audio & subtitles, add to playlist).
function detailButtons(it, after) {
  const b = [];
  b.push({ icon: "play", label: it.offset ? tr("Resume") : tr("Watch"), named: true, action: () => playItem(it, !!it.offset) });
  const plexId = String(it.guid || (it.raw && it.raw.guid) || "").split("/").pop();
  if (/^plex:\/\//.test(String(it.guid || (it.raw && it.raw.guid) || ""))) {
    b.push({ icon: "bookmark", label: tr("Watchlist"), action: async () => {
      const on = !(await onWatchlist(it));
      const ok = await desktop.tvWatchlistSet(plexId, on).catch(() => false);
      toast(ok ? (on ? tr("Added to your Watchlist") : tr("Removed from your Watchlist")) : tr("Couldn't change your Watchlist"));
    } });
  }
  b.push({ icon: "star", label: tr("Rate"), action: () => Dialog.open({
    layout: "list", title: tr("Rate {title}", { title: it.type === "episode" ? it.epTitle : it.title }), focus: Math.max(0, Math.round(((it.raw && it.raw.userRating) || 0) / 2) - 1),
    items: [1, 2, 3, 4, 5].map((n) => ({ label: "★".repeat(n) + "☆".repeat(5 - n), action: async () => {
      await api("/:/rate", { key: it.key, identifier: "com.plexapp.plugins.library", rating: n * 2 }).catch(() => {});
      toast(tr("Rated {n} of 5", { n })); after();
    } })).concat([{ label: tr("Clear rating"), action: async () => { await api("/:/rate", { key: it.key, identifier: "com.plexapp.plugins.library", rating: -1 }).catch(() => {}); after(); } }]),
  }) });
  const isW = watched(it);
  b.push({ icon: isW ? "checked" : "check", label: isW ? tr("Mark as unwatched") : tr("Mark as watched"),
    action: () => markWatched(it, !isW, after) });
  b.push({ icon: "dots", label: tr("More"), action: () => Dialog.open({
    layout: "list", title: it.type === "episode" ? `${it.title} · ${it.epTitle}` : it.title,
    items: [
      ...(it.offset ? [{ label: tr("Play from start"), action: () => playItem(it, false) }] : []),
      ...versionItem(it),
      ...queueItems(it),
      ...togetherItem(it),
      ...(["movie", "episode"].includes(it.type) ? [{ label: tr("Get Info"), action: () => infoDialog(it) }] : []),
      { label: tr("Audio & subtitles"), action: () => tracksDialog(it, after) },
      { label: tr("Add to Playlist"), action: () => showPage(addToPlaylistPage(it), { push: true }) },
      ...(it.type === "episode" && it.showKey && it.seasonKey ? [{ label: tr("Go to Season"), action: () => showPage(showPage_(it.showKey, { seasonKey: it.seasonKey, episodeKey: it.key }), { push: true }) }] : []),
      ...(it.type === "episode" && it.showKey ? [{ label: tr("Go to show"), action: () => showPage(seriesPage(it.showKey), { push: true }) }] : []),
    ],
  }) });
  return b;
}
// Play Version, like Plex: a title in more than one version (4K and 1080p, an extended cut…) —
// pick which one plays. "4K · HEVC · TrueHD 7.1 · 58 Mbps"
const versionsOf = (it) => (it && it.raw && it.raw.Media) || [];
function versionLabel(x) {
  const r = String(x.videoResolution || "").toLowerCase();
  const res = r === "4k" ? "4K" : r === "sd" ? "SD" : /^\d+$/.test(r) ? `${r}p` : r.toUpperCase();
  const vc = { hevc: "HEVC", h264: "H.264", av1: "AV1", vc1: "VC-1", mpeg2video: "MPEG-2", mpeg4: "MPEG-4", vp9: "VP9" }[x.videoCodec] || String(x.videoCodec || "").toUpperCase();
  const ac = { truehd: "TrueHD", eac3: "Dolby Digital+", ac3: "Dolby Digital", dca: "DTS", "dca-ma": "DTS-HD MA", aac: "AAC", flac: "FLAC", opus: "Opus", mp3: "MP3", pcm: "PCM" }[x.audioCodec] || String(x.audioCodec || "").toUpperCase();
  const ch = { 1: "Mono", 2: tr("Stereo"), 6: "5.1", 8: "7.1" }[x.audioChannels] || (x.audioChannels ? `${x.audioChannels}ch` : "");
  const rate = x.bitrate ? `${Math.round(x.bitrate / 100) / 10} Mbps` : "";
  return [x.title || x.editionTitle || "", res, vc, [ac, ch].filter(Boolean).join(" "), rate].filter(Boolean).join(" · ");
}
// ---- the play queue (tv-player.js PlayQueue): Play Next / Add to Queue, Shuffle ----
// A title's videos to queue: a movie or episode itself; a season or show from its next episode
// not watched (in watch order, specials where they aired), all of them when it's all watched.
async function queueKeys(it) {
  if (it.type === "movie" || it.type === "episode") return [String(it.key)];
  const path = it.type === "season" ? `/library/metadata/${it.key}/children` : `/library/metadata/${it.showKey || it.key}/allLeaves`;
  let eps = (mc(await api(path)).Metadata || []).filter((e) => e.type === "episode");
  if (it.type === "show") eps = watchOrder(eps, lastPrefs.specialsInOrder !== false);
  const from = eps.findIndex((e) => !(e.viewCount > 0 && !e.viewOffset));
  return (from > 0 ? eps.slice(from) : eps).map((e) => String(e.ratingKey));
}
const queueItems = (it) => {
  if (!it || !it.key || it.cloud || !["movie", "episode", "season", "show"].includes(it.type)) return [];
  const add = (front) => async () => {
    const keys = await queueKeys(it).catch(() => []);
    if (!keys.length) return toast(tr("Couldn't play this"));
    const n = PlayQueue.add(keys, front);
    toast(front ? tr("Plays next, after the video you start") : tr("Added to the queue ({n})", { n }));
  };
  const n = PlayQueue.items().length;
  return [{ label: tr("Play Next"), action: add(true) }, { label: tr("Add to Queue"), action: add(false) },
    ...(n ? [{ label: tr("Clear the queue ({n})", { n }), action: () => { PlayQueue.clear(); toast(tr("Queue cleared")); } }] : [])];
};
// Shuffle a show or season, like Plex: all its episodes in a random order.
async function shufflePlay(it) {
  const path = it.type === "season" ? `/library/metadata/${it.key}/children` : `/library/metadata/${it.showKey || it.key}/allLeaves`;
  const eps = (mc(await api(path).catch(() => null)).Metadata || []).filter((e) => e.type === "episode");
  if (!eps.length) return toast(tr("Couldn't play this"));
  for (let i = eps.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [eps[i], eps[j]] = [eps[j], eps[i]]; }
  PlayQueue.set(eps.slice(1).map((e) => e.ratingKey), true);
  playItem(norm(eps[0]), false, null, true);
}
// Remove from Continue Watching, like Plex: the server's own action (from its /media/providers).
let cwAction = null;
async function removeFromContinue(it) {
  if (!cwAction) {
    const r = await api("/media/providers").catch(() => null);
    for (const prov of mc(r).MediaProvider || []) for (const f of prov.Feature || []) for (const a of f.Action || []) if (a.id === "removeFromContinueWatching") cwAction = a.key;
    cwAction = cwAction || "/actions/removeFromContinueWatching";
  }
  const ok = await desktop.tvApiPut(cwAction, { ratingKey: it.key }).then(() => true, () => false);
  if (!ok) return toast(tr("Couldn't change this"));
  for (const p of new Set([page, ...stack])) for (const r of (p && p.rows) || []) if (r.items) r.items = r.items.filter((x) => !(x.cw && x.key === it.key));
  if (page) { page.rendered = false; drawPage(page); }
  dataVer++;
  toast(tr("Removed from Continue Watching"));
}
// Get Info, like Plex: the file(s) and what's in them.
async function infoDialog(it) {
  const m = (mc(await api(`/library/metadata/${it.key}`).catch(() => null)).Metadata || [])[0];
  if (!m) return toast(tr("Couldn't load this from your Plex server."));
  const size = (b) => (!b ? "" : b >= 1e9 ? `${(b / 1e9).toFixed(2)} GB` : `${Math.round(b / 1e6)} MB`);
  const lines = [];
  (m.Media || []).forEach((x, i) => {
    if ((m.Media || []).length > 1) lines.push(`${tr("Version")} ${i + 1}: ${versionLabel(x)}`);
    for (const part of x.Part || []) {
      lines.push(`${tr("File")}:  ${part.file || ""}`);
      lines.push([size(part.size), String(x.container || "").toUpperCase(), fmtDuration(part.duration || x.duration), x.bitrate ? `${Math.round(x.bitrate / 100) / 10} Mbps` : ""].filter(Boolean).join(" · "));
      const st = part.Stream || [];
      const kind = (t, label) => {
        const l = st.filter((s) => s.streamType === t);
        if (l.length) lines.push("", `${label}:`, ...l.map((s) => `   ${s.extendedDisplayTitle || s.displayTitle || s.codec || ""}${s.selected ? "  ✓" : ""}`));
      };
      kind(1, tr("Video")); kind(2, tr("Audio")); kind(3, tr("Subtitles"));
      lines.push("", "");
    }
  });
  if (m.addedAt) lines.push(`${tr("Added")}:  ${fmtDate(m.addedAt * 1000)}`);
  Dialog.open({ layout: "list", cls: "summary", title: it.type === "episode" ? `${it.title} · ${it.epTitle}` : it.title, scrollText: true,
    items: [{ label: tr("Close"), desc: lines.join("\n").replace(/\n{3,}/g, "\n\n").trim(), action: () => {} }] });
  $("dlgSide").scrollTop = 0;
}

// Watch Together, like Plex: in Plex's own app (PC mode), which plays it in step with your
// friends (PlexDeck's player can't); press Watch Together on the page that opens.
const togetherItem = (it) => (!it || !["movie", "episode"].includes(it.type) || !S ? [] : [{ label: tr("Watch Together"), action: () => {
  toast(tr("Opening it in PC mode: press Watch Together there"));
  desktop.tvOpenPc(`#!/server/${S.machineId}/details?key=${encodeURIComponent(`/library/metadata/${it.key}`)}`);
} }]);
const versionItem = (it) => (versionsOf(it).length < 2 ? [] : [{ label: tr("Play Version"), action: () => Dialog.open({
  layout: "list", title: tr("Play Version"),
  items: versionsOf(it).map((x) => ({ label: versionLabel(x), action: () => playItem(it, !!it.offset, x.id) })),
}) }]);
async function onWatchlist(it) {
  const r = await desktop.tvWatchlist().catch(() => null);
  const g = String(it.guid || (it.raw && it.raw.guid) || "");
  return (mc(r).Metadata || []).some((m) => m.guid === g);
}
// Quality, audio and subtitles of what will play (right of the buttons; a movie: under its
// summary, "Video  1080p (H.264)", like Plex).
function mediaChips(m) {
  const media = m && m.Media && m.Media[0];
  if (!media) return [];
  const res = String(media.videoResolution || "");
  const video = ((media.Part && media.Part[0] && media.Part[0].Stream) || []).find((s) => s.streamType === 1);
  const streams = (media.Part && media.Part[0] && media.Part[0].Stream) || [];
  const audio = streams.find((s) => s.streamType === 2 && s.selected) || streams.find((s) => s.streamType === 2);
  const sub = streams.find((s) => s.streamType === 3 && s.selected);
  return [
    video && (video.extendedDisplayTitle || video.displayTitle) ? { label: tr("Video"), text: video.extendedDisplayTitle || video.displayTitle }
      : res ? { label: tr("Video"), text: /^\d+$/.test(res) ? `${res}p` : res.toUpperCase() } : null,
    audio ? { icon: "audio", label: tr("Audio"), text: audio.displayTitle || audio.language || tr("Audio") } : null,
    { icon: "subs", label: tr("Subtitles"), text: sub ? (sub.displayTitle || sub.language) : tr("Off") },
  ].filter(Boolean);
}

// ---- a movie, like Plex: its poster and details ("Directed by" under the title), the buttons with
// the summary and what will play (video, audio, subtitles) under them, then the cast and the
// server's related rows (its collection, Related Movies, More with <actor>), extras. Down from the
// buttons the details scroll away, like a show's page. (A home video or clip: no poster, the
// details over its artwork.)
function moviePage(item) {
  const p = makePage({ heroItem: item, pinned: false, pinFrom: 1 });
  const film = item.type === "movie";
  if (film) {
    p.focused = () => null;   // the hero (and its artwork) stay the movie's
    p.poster = item.poster ? img(item.poster, 390, 585) : "";
  }
  // its summary, cut off — a movie's under the buttons (Down to it), a clip's in the hero above
  // them (Up) — OK for all of it (see summaryAct)
  p.sum = film ? { row: 0, dir: "Down", target: () => document.querySelector('#rows > .row[data-r="0"] .bnote'), title: () => (p.heroItem && p.heroItem.title) || "" }
    : { row: 0, dir: "Up", target: () => $("heroSummary"), title: () => (p.heroItem && p.heroItem.title) || "" };
  let more = null;
  const refresh = async () => {
    const raw = (mc(await api(`/library/metadata/${item.key}`)).Metadata || [])[0] || item.raw;
    const full = norm(raw);
    if (!more) more = await extraRows(raw, { related: film }).catch(() => []);
    p.heroItem = { ...full, details: true };
    if (film) {
      p.heroItem.sub = full.directors.length ? tr("Directed by {names}", { names: full.directors.join(", ") }) : "";
      p.poster = full.poster ? img(full.poster, 390, 585) : "";
    }
    const keepRow = p.rows.length ? p.row : 0;
    const btns = { kind: "buttons", col: 0, items: detailButtons(full, refresh) };
    if (film) Object.assign(btns, { note: full.summary, facts: mediaChips(raw) }); else btns.chips = mediaChips(raw);
    p.rows = [btns, ...more];
    p.row = Math.min(keepRow, p.rows.length - 1);
    if (page === p) { p.rendered = false; drawPage(p); }
  };
  busy(true);
  refresh().catch(() => showError(tr("Couldn't load this movie."))).finally(() => busy(false));
  p.refresh = refresh;
  return p;
}

// ---- a show, like Plex: its poster and details, its buttons with the summary under them, then
// its seasons as a grid ("Season 1 · 13 episodes"; OK opens its episodes), the cast, and the
// server's related rows (Related Shows, More from <network>, More with <actor>), extras. Down
// from the buttons the details scroll away, like Plex's page does; the show's background stays.
function seriesPage(showKey) {
  const p = makePage({ pinned: false, pinFrom: 1 });
  p.showKey = showKey;   // (a season's menu here has no "Go to show")
  p.themeFor = showKey;   // (from the start: going to its seasons and back, the tune plays on)
  // its summary under the buttons, cut off: Down to it, OK for all of it (see summaryAct)
  p.sum = { row: 0, dir: "Down", target: () => document.querySelector('#rows > .row[data-r="0"] .bnote'), title: () => (p.heroItem && p.heroItem.title) || "" };
  let more = null, deck = null;
  p.focused = () => null;   // the hero (and its artwork) stay the show's
  // Watch / Resume: the episode you're on (Plex's On Deck), else the first one not watched yet
  async function playNext() {
    const ep = deck || await nextEpisodeOf({ key: showKey, type: "show" });
    if (ep) playItem(ep, !!ep.offset);
  }
  const refresh = async () => {
    const [meta, kids] = await Promise.all([
      api(`/library/metadata/${showKey}`, { includeOnDeck: 1 }),
      api(`/library/metadata/${showKey}/children`),
    ]);
    const m = (mc(meta).Metadata || [])[0];
    if (!m) throw new Error("no show");
    const show = norm(m);
    p.heroItem = { ...show, details: true };
    p.poster = show.poster ? img(show.poster, 390, 585) : "";
    if (!more) more = await extraRows(m, { related: true }).catch(() => []);
    if (m.theme && page === p) playTheme(showKey, m.theme);
    const d = await deckInOrder(showKey, m.OnDeck && m.OnDeck.Metadata && m.OnDeck.Metadata[0]);   // (specials where they aired)
    deck = d ? norm(d) : null;
    const seasons = (mc(kids).Metadata || []).filter((x) => x.type === "season").map(norm).map((x) => ({
      ...x, labelBelow: x.sub || tr("Season {n}", { n: x.raw.index }),
      labelSmall: x.leafCount === 1 ? tr("1 episode") : x.leafCount ? tr("{n} episodes", { n: x.leafCount }) : "",
    }));
    // the grid: 8 across at 100 % (the cards 190px, 218px apart); Up / Down keep the column
    const per = perRow(218), old = p.rows.filter((r) => r.seasons);
    const grid = [];
    for (let i = 0; i < seasons.length; i += per) {
      grid.push({ kind: "posters", grid: true, seasons: true, cls: "small", cw: 190, title: i ? "" : tr("Seasons"),
        col: old[grid.length] ? Math.min(old[grid.length].col, Math.min(per, seasons.length - i) - 1) : 0, items: seasons.slice(i, i + per) });
    }
    // at first the first real season (not Specials), as Plex starts from it
    if (!old.length && grid[0] && !(grid[0].items[0].raw.index > 0) && grid[0].items.length > 1) grid[0].col = 1;
    const b = detailButtons(show, refresh);
    b[0] = { icon: "play", label: deck && deck.offset ? tr("Resume") : tr("Watch"), named: true, action: () => playNext().catch(() => toast(tr("Couldn't play this"))) };
    b.splice(1, 0, { icon: "shuffle", label: tr("Shuffle"), action: () => shufflePlay(show) });
    const keepRow = p.rows.length ? p.row : 0;
    p.rows = [{ kind: "buttons", col: 0, items: b, note: show.summary }, ...grid, ...more];
    p.row = Math.min(keepRow, p.rows.length - 1);
    if (page === p) { p.rendered = false; drawPage(p); }
  };
  busy(true);
  refresh().catch(() => showError(tr("Couldn't load this show."))).finally(() => busy(false));
  p.refresh = refresh;
  return p;
}

// ---- an episode, the TV way (as before 5.5.0; from Continue Watching, Search…): the season tabs,
// the hero with the focused episode, the season's episodes as a strip, the buttons for the focused
// one, then the show's cast and extras. OK on an episode plays it. (Opening a season from a show's
// page shows Plex's layout instead: showPage_.)
function episodeStripPage(showKey, { seasonKey = null, episodeKey = null } = {}) {
  const tabs = { kind: "tabs", items: [], col: 0, selected: 0 };
  const p = makePage({ tabs, pinned: false, pinFrom: 2 });
  p.themeFor = showKey;   // (from the start: from the show's page the tune plays on)
  // the focused episode's summary in the hero, cut off: Up to it from the episodes, OK for all of it
  p.sum = { row: 1, dir: "Up", target: () => $("heroSummary"), title: () => {
    const ep = epRow.items[epRow.col];
    return ep ? `${show ? `${show.title} · ` : ""}${ep.special ? tr("Special") : `S${ep.seasonNo} · E${ep.epNo}`}  ${ep.epTitle || ""}` : "";
  } };
  let show = null, seasons = [], more = [];
  const epRow = { kind: "wide", col: 0, items: [] };
  const btnRow = { kind: "buttons", col: 0, items: [] };
  const focusedEpisode = () => epRow.items[epRow.col];
  const makeButtons = () => {
    const ep = focusedEpisode();
    if (!ep) { btnRow.items = []; return; }
    const b = detailButtons({ ...ep, title: show ? show.title : ep.title }, () => loadSeason(tabs.selected, ep.key));
    btnRow.chips = mediaChips(ep.raw);
    btnRow.items = b;
    btnRow.col = Math.min(btnRow.col, b.length - 1);
  };
  async function loadSeason(i, focusKey) {
    const season = seasons[i];
    if (!season) return;
    p.seasonKey = season.key;   // (its episodes' menus have no "Go to Season" here)
    const specials = seasons.find((s) => Number(s.raw.index) === 0);
    const eps = (await seasonEpisodes(season.key, Number(season.raw.index), specials && specials.key)).map(norm)
      .map((e) => (Number(season.raw.index) > 0 && Number(e.seasonNo) === 0 ? { ...e, special: true } : e));
    epRow.items = eps;
    // Focus: the asked-for episode, else the first one not watched yet.
    let col = focusKey ? eps.findIndex((e) => e.key === focusKey) : -1;
    if (col < 0) col = eps.findIndex((e) => !watched(e));
    epRow.col = Math.max(0, col);
    makeButtons();
    p.rows = [epRow, btnRow, ...more];
    if (page === p) { p.rendered = false; drawPage(p); }
  }
  p.onTab = (i) => { p.row = 1; loadSeason(i).catch(() => {}); };
  // Back from the player: reload the season (progress / watched marks), same episode.
  p.refresh = () => { const ep = focusedEpisode(); return loadSeason(tabs.selected, ep && ep.key).catch(() => {}); };
  // The hero follows the focused episode; the buttons act on it.
  p.focused = function () {
    const r = this.allRows()[this.row];
    if (r === epRow || r === btnRow) { const ep = focusedEpisode(); return ep ? { ...ep, title: show ? show.title : ep.title, sub: ep.epTitle, details: true } : null; }
    return null;
  };
  const baseDraw = p.draw;
  p.draw = function () {
    if (this.allRows()[this.row] === epRow) { const before = btnRow.items.map((b) => b.label).join(); makeButtons(); if (btnRow.items.map((b) => b.label).join() !== before && this.rendered) redrawRow(this, btnRow); }
    baseDraw.call(this);
  };
  busy(true);
  (async () => {
    const [meta, kids] = await Promise.all([
      api(`/library/metadata/${showKey}`, { includeOnDeck: 1 }),
      api(`/library/metadata/${showKey}/children`),
    ]);
    const m = (mc(meta).Metadata || [])[0];
    show = m ? norm(m) : null;
    p.heroItem = show ? { ...show, details: true } : null;
    if (m) more = await extraRows(m).catch(() => []);
    if (m && m.theme && page === p) playTheme(showKey, m.theme);
    seasons =(mc(kids).Metadata || []).filter((s) => s.type === "season").map(norm);
    tabs.items = seasons.map((s) => ({ label: s.sub || s.epTitle || tr("Season {n}", { n: s.raw.index }) }));
    // Which season: the asked-for one, else the On Deck episode's, else the first.
    let si = seasonKey ? seasons.findIndex((s) => s.key === String(seasonKey)) : -1;
    let focusKey = episodeKey;
    const deck = m && m.OnDeck && m.OnDeck.Metadata && m.OnDeck.Metadata[0];
    if (si < 0 && deck) { si = seasons.findIndex((s) => s.key === String(deck.parentRatingKey)); focusKey = focusKey || deck.ratingKey; }
    if (si < 0) si = seasons.findIndex((s) => s.raw.index > 0);
    si = Math.max(0, si);
    tabs.col = tabs.selected = si;
    p.row = 1;
    await loadSeason(si, focusKey ? String(focusKey) : null);
  })().catch(() => showError(tr("Couldn't load this show."))).finally(() => busy(false));
  return p;
}

// ---- a season, like Plex's: the season tabs; its poster, the show's name, the season, the buttons
// (Watch: its next episode) and its summary; then its episodes as a grid, the title and "Episode n"
// under each picture. OK on an episode opens its page (episodePage), like clicking one in Plex.
function showPage_(showKey, { seasonKey = null, episodeKey = null } = {}) {
  const tabs = { kind: "tabs", items: [], col: 0, selected: 0 };
  const p = makePage({ tabs, pinned: false, pinFrom: 1 });   // (in the grid its row is on top, the buttons gone up)
  p.themeFor = showKey;   // (from the start: from the show's page the tune plays on)
  p.showKey = showKey;
  p.focused = () => null;   // the hero (and its artwork) stay the season's
  // its summary under the buttons, cut off: Down to it, OK for all of it (see summaryAct)
  p.sum = { row: 1, dir: "Down", target: () => document.querySelector('#rows > .row[data-r="0"] .bnote'),
    title: () => (p.heroItem ? `${p.heroItem.title} · ${p.heroItem.sub || ""}` : "") };
  let show = null, seasons = [];
  // "25 episodes" (a special among them doesn't count, like Plex)
  const count = (eps) => { const n = eps.filter((e) => !e.special).length; return n === 1 ? tr("1 episode") : tr("{n} episodes", { n }); };
  // the grid: 4 across at 100 % (Plex's), Up / Down keep the column
  const gridOf = (eps, old) => {
    const per = perRow(428), rows = [];
    for (let i = 0; i < eps.length; i += per) {
      const n = rows.length, items = eps.slice(i, i + per);
      rows.push({ kind: "wide", grid: true, eps: true, cls: "eps", title: i ? "" : count(eps),
        col: old[n] ? Math.min(old[n].col, items.length - 1) : 0, items });
    }
    return rows;
  };
  async function loadSeason(i, focusKey) {
    const season = seasons[i];
    if (!season) return;
    p.seasonKey = season.key;   // (its episodes' menus have no "Go to Season" here)
    const specials = seasons.find((s) => Number(s.raw.index) === 0);
    const inSeason = Number(season.raw.index) > 0;
    const eps = (await seasonEpisodes(season.key, Number(season.raw.index), specials && specials.key)).map(norm).map((e) => {
      const special = inSeason && Number(e.seasonNo) === 0;   // (a special that aired mid-season, see seasonEpisodes)
      return { ...e, special, labelBelow: e.epTitle || "", labelSmall: special ? tr("Special") : tr("Episode {n}", { n: e.epNo }),
        open: () => showPage(episodePage(e), { push: true }) };
    });
    const label = season.sub || season.epTitle || tr("Season {n}", { n: season.raw.index });
    p.heroItem = { ...season, title: show ? show.title : season.title, sub: label, details: true, genres: [], cast: [], directors: [], rates: [],
      facts: [count(eps)] };
    if (show) p.heroItem.art = show.art;
    p.poster = season.poster ? img(season.poster, 390, 585) : show && show.poster ? img(show.poster, 390, 585) : "";
    // Watch / Resume: the season's next episode (the one you're on, else the first not watched)
    const next = eps.find((e) => e.offset) || eps.find((e) => !watched(e)) || eps[0];
    const b = detailButtons({ ...season, title: show ? show.title : season.title }, () => loadSeason(tabs.selected)).filter((x) => x.icon !== "bookmark");
    b[0] = { icon: "play", label: next && next.offset ? tr("Resume") : tr("Watch"), named: true, action: () => { if (next) playItem(next, !!next.offset); } };
    b.splice(1, 0, { icon: "shuffle", label: tr("Shuffle"), action: () => shufflePlay(season) });
    const old = p.rows.filter((r) => r.eps);
    const keep = old.length && p.rows.length ? p.row : null;
    p.rows = [{ kind: "buttons", col: 0, items: b, note: season.summary || (show && show.summary) || "" }, ...gridOf(eps, old)];
    // focus: back on the episode asked for (or where you were), else the buttons
    const at = focusKey ? eps.findIndex((e) => e.key === focusKey) : -1;
    if (at >= 0) { const per = perRow(428); p.row = 2 + Math.floor(at / per); p.rows[1 + Math.floor(at / per)].col = at % per; }
    else p.row = keep != null ? Math.min(keep, p.allRows().length - 1) : 1;
    if (page === p) { p.rendered = false; drawPage(p); }
  }
  p.onTab = (i) => { p.row = 1; p.rows = p.rows.slice(0, 1); loadSeason(i).catch(() => {}); };
  // Back from the player or an episode's page: the season again (progress / watched marks), same place.
  p.refresh = () => loadSeason(tabs.selected).catch(() => {});
  busy(true);
  (async () => {
    const [meta, kids] = await Promise.all([
      api(`/library/metadata/${showKey}`, { includeOnDeck: 1 }),
      api(`/library/metadata/${showKey}/children`),
    ]);
    const m = (mc(meta).Metadata || [])[0];
    show = m ? norm(m) : null;
    if (m && m.theme && page === p) playTheme(showKey, m.theme);
    seasons = (mc(kids).Metadata || []).filter((s) => s.type === "season").map(norm);
    tabs.items = seasons.map((s) => ({ label: s.sub || s.epTitle || tr("Season {n}", { n: s.raw.index }) }));
    // Which season: the asked-for one, else the On Deck episode's, else the first (not Specials).
    let si = seasonKey ? seasons.findIndex((s) => s.key === String(seasonKey)) : -1;
    const deck = m && m.OnDeck && m.OnDeck.Metadata && m.OnDeck.Metadata[0];
    if (si < 0 && deck) si = seasons.findIndex((s) => s.key === String(deck.parentRatingKey));
    if (si < 0) si = seasons.findIndex((s) => s.raw.index > 0);
    si = Math.max(0, si);
    tabs.col = tabs.selected = si;
    p.row = 1;
    await loadSeason(si, episodeKey ? String(episodeKey) : null);
  })().catch(() => showError(tr("Couldn't load this show."))).finally(() => busy(false));
  return p;
}

// ---- an episode, like Plex's: its picture, the show's name and the episode's, Season · Episode,
// the date and length, the buttons with the summary and what will play under them, then the cast
function episodePage(item) {
  const p = makePage({ heroItem: { ...item, details: true }, pinned: false, pinFrom: 1 });
  p.themeFor = item.showKey;   // (the show's tune plays on from its season)
  p.showKey = item.showKey;
  p.focused = () => null;
  p.poster = item.still ? img(item.still, 640, 360) : "";
  p.posterWide = true;   // a 16:9 picture, not a poster (tv.css body.series-wide)
  p.sum = { row: 0, dir: "Down", target: () => document.querySelector('#rows > .row[data-r="0"] .bnote'),
    title: () => (p.heroItem ? `${p.heroItem.title} · S${p.heroItem.seasonNo} · E${p.heroItem.epNo}  ${p.heroItem.epTitle || ""}` : "") };
  let more = null;
  const refresh = async () => {
    const raw = (mc(await api(`/library/metadata/${item.key}`)).Metadata || [])[0] || item.raw;
    const full = norm(raw);
    if (!more) more = await extraRows(raw).catch(() => []);
    p.heroItem = { ...full, details: true };
    if (full.still) p.poster = img(full.still, 640, 360);
    const keepRow = p.rows.length ? p.row : 0;
    // (no Watchlist: Plex's takes shows and movies, not an episode)
    p.rows = [{ kind: "buttons", col: 0, items: detailButtons(full, refresh).filter((x) => x.icon !== "bookmark"), note: full.summary, facts: mediaChips(raw) }, ...more];
    p.row = Math.min(keepRow, p.rows.length - 1);
    if (page === p) { p.rendered = false; drawPage(p); }
  };
  busy(true);
  refresh().catch(() => showError(tr("Couldn't load this episode."))).finally(() => busy(false));
  p.refresh = refresh;
  return p;
}

// ---- music -----------------------------------------------------------------------------
function trackRows(tracks) {
  return tracks.map((t, i) => ({
    kind: "track", col: 0,
    items: [{ n: t.index || i + 1, title: t.title, len: fmtDuration(t.duration), action: () => Music.playQueue(tracks, i) }],
  }));
}
function albumPage(item) {
  const p = makePage({ heroItem: item, pinned: false, pinFrom: 2 });
  loadInto(p, async () => {
    const tracks = mc(await api(`/library/metadata/${item.key}/children`)).Metadata || [];
    return [
      { kind: "buttons", col: 0, items: [
        { icon: "play", label: tr("Play"), action: () => Music.playQueue(tracks, 0) },
        { icon: "shuffle", label: tr("Shuffle"), action: () => Music.playQueue(tracks, 0, { shuffle: true }) },
      ] },
      ...trackRows(tracks),
    ];
  });
  return p;
}
function artistPage(item) {
  const p = makePage({ heroItem: item, pinned: false, pinFrom: 1 });
  loadInto(p, async () => {
    const albums = (mc(await api(`/library/metadata/${item.key}/children`)).Metadata || []).map(norm);
    const all = async () => mc(await api(`/library/metadata/${item.key}/allLeaves`)).Metadata || [];
    return [
      { kind: "buttons", col: 0, items: [
        { icon: "play", label: tr("Play all"), action: async () => Music.playQueue(await all(), 0) },
        { icon: "shuffle", label: tr("Shuffle"), action: async () => Music.playQueue(await all(), 0, { shuffle: true }) },
      ] },
      { kind: "posters", title: tr("Albums"), col: 0, items: albums },
    ];
  });
  return p;
}

// ---- photos: full screen, ←/→ through the photos on the page, B to close ---------------
const Photos = (() => {
  let list = [], i = 0, open_ = false, slide = null;
  function show() {
    const it = list[i];
    $("photoImg").src = img(it.raw.thumb || it.poster, 1920, 1080);
    $("photoCap").textContent = `${it.title || ""}   ${i + 1} / ${list.length}   ·   ${slide ? tr("A: stop slideshow") : tr("A: start slideshow")}`;
  }
  return {
    open(pg, it) {
      list = pg.rows.flatMap((r) => r.items).filter((x) => x.type === "photo");
      i = Math.max(0, list.findIndex((x) => x.key === it.key));
      open_ = true; $("photo").hidden = false; show();
    },
    act(name) {
      if (!open_) return false;
      if (name === "Left") i = (i - 1 + list.length) % list.length;
      else if (name === "Right") i = (i + 1) % list.length;
      else if (name === "OK") {
        // A starts / stops a slideshow (every 6 seconds).
        if (slide) { clearInterval(slide); slide = null; } else slide = setInterval(() => { i = (i + 1) % list.length; show(); }, 6000);
      }
      else if (name === "Back") { clearInterval(slide); slide = null; open_ = false; $("photo").hidden = true; return true; }
      show();
      return true;
    },
  };
})();

// ---- Watchlist (from your Plex account; opens the copy on your server) ------------------
function watchlistPage() {
  const p = makePage({});
  loadInto(p, async () => {
    const r = mc(await desktop.tvWatchlist());
    // Only what's on your server: look each one up there, show your server's copy.
    const found = await Promise.all((r.Metadata || []).map(async (m) => {
      try { return (mc(await api("/library/all", { guid: m.guid })).Metadata || [])[0] || null; } catch { return null; }
    }));
    const items = found.filter(Boolean).map(norm);
    return items.length ? gridRows(items, tr("Watchlist · on your server")) : [{ kind: "posters", title: tr("Nothing on your Watchlist is on your server yet"), col: 0, items: [] }];
  });
  return p;
}
async function openWatchlistItem(it) {
  busy(true);
  try {
    const found = (mc(await api("/library/all", { guid: it.guid })).Metadata || [])[0];
    if (found) openItem(norm(found));
    else if (it.raw && it.raw.ratingKey) showPage(discoverPage(it.raw), { push: true });   // where to watch it, its trailer…
    else showError(tr("\"{title}\" isn't on your Plex server yet.", { title: it.title }), tr("OK"), () => {});
  } finally { busy(false); }
}

// ---- who's watching: your Plex Home users, the PIN pad under the chosen one (like Plex) -----
// Cards in a row, the focused one bigger and centred with its name; a lock for users with a PIN,
// a crown for the admin. A protected user's number pad sits right under its card. Shown at start
// (Settings → "Ask who's watching at start") and from your profile → Switch user.
const PIN_PAD = [["1", "2", "3"], ["4", "5", "6"], ["7", "8", "9"], [null, "0", null]];
const LOCK_SVG = '<svg viewBox="0 0 24 24"><path d="M7 10V7a5 5 0 0110 0v3h.5A1.5 1.5 0 0119 11.5v8a1.5 1.5 0 01-1.5 1.5h-11A1.5 1.5 0 015 19.5v-8A1.5 1.5 0 016.5 10zm2 0h6V7a3 3 0 00-6 0z"/></svg>';
const CROWN_SVG = '<svg viewBox="0 0 24 24"><path d="M3 8.5l4.6 3.8L12 5.5l4.4 6.8L21 8.5 19.2 18H4.8zM5 19.5h14V21H5z"/></svg>';
function openUserPicker({ atStart = false, focusUser = null } = {}) {
  showPage(userPickerPage(atStart, focusUser), { push: !atStart });
}
function userPickerPage(atStart, focusUser = null) {
  const p = makePage({});
  p.noMenu = true; p.isPicker = true;
  let users = [], at = 0, zone = "cards", r = 0, c = 0, pin = "", wrong = false;
  const me = () => (S && S.user && S.user.name) || "";
  const cur = () => users[at];
  const choose = (u, code) => {
    if (!u) return;
    if (!u.protected && u.title === me()) { leave(); return; }   // already you
    switchTo(u, code || "");
  };
  const leave = () => {   // back to where you were (Home at start)
    if (stack.length) { back(); return; }
    currentMenuId = "home"; stack.length = 0; menuPage("home", homePage); drawMenu();
  };
  const press = (k) => {
    const u = cur();
    if (!u || !u.protected) return;
    if (k === "⌫") pin = pin.slice(0, -1);
    else if (pin.length < 4) { pin += k; wrong = false; }
    p.drawHero();
    if (pin.length === 4) choose(u, pin);
  };
  p.type = (k) => { if (cur() && cur().protected) { zone = "pad"; press(k); } };
  p.hasPin = () => pin.length > 0;
  p.wrong = () => {
    pin = ""; wrong = true; p.drawHero();
    const n = document.querySelector(".wc.focus .wname"); if (n) { n.classList.remove("shake"); void n.offsetWidth; n.classList.add("shake"); }
  };
  p.onAct = (name) => {
    const u = cur();
    if (!u) return name !== "Back";
    if (zone === "cards") {
      if (name === "Left" || name === "Right") { const n = at + (name === "Left" ? -1 : 1); if (n >= 0 && n < users.length) { at = n; pin = ""; wrong = false; } }
      // the PIN pad opens when you pick a user with a PIN (OK), and closes again when you leave it
      else if (name === "OK") { if (u.protected) { zone = "pad"; r = 0; c = 0; } else choose(u); }
      else if (name === "Back") { if (atStart || stack.length) { leave(); return true; } return false; }
      else return true;
    } else {
      const toCards = () => { zone = "cards"; pin = ""; wrong = false; };
      if (name === "Back") toCards();
      else if (name === "OK") { press(c === 3 ? "⌫" : PIN_PAD[r][c]); return true; }
      else if (name === "Up") { if (c === 3 || r === 0) toCards(); else r--; }
      else if (name === "Down") { if (c < 3 && r < 3 && PIN_PAD[r + 1][c]) r++; else if (c < 3 && r === 2) { r = 3; c = 1; } }
      else if (name === "Left") { if (c === 3) { c = 2; if (!PIN_PAD[r][c]) c = 1; } else if (c > 0 && PIN_PAD[r][c - 1]) c--; }
      else if (name === "Right") { if (c < 2 && PIN_PAD[r][c + 1]) c++; else c = 3; }
    }
    p.drawHero();
    return true;
  };
  p.onClick = (el) => {
    const card = el.closest("#whoRow .wc"), key = el.closest("#whoPad .pk");
    if (card) { at = [...card.parentNode.children].indexOf(card); pin = ""; wrong = false; zone = "cards"; p.onAct("OK"); }
    else if (key) { zone = "pad"; press(key.classList.contains("bk") ? "⌫" : key.textContent.trim()); }
    return true;
  };
  p.drawHero = () => {
    document.body.classList.add("who-mode");
    $("who").hidden = false;
    const face = (u) => (u.thumb ? (/^https?:/.test(u.thumb) ? u.thumb : img(u.thumb, 432, 432)) : "");
    $("whoTitle").textContent = tr("Who's watching?");
    $("whoRow").innerHTML = users.map((u, i) => {
      const f = face(u);
      const focus = i === at;
      return `<div class="wc ${focus ? "focus" : ""} ${focus && zone === "cards" ? "on" : ""}"><div class="wt">`
        + (f ? `<img class="wface" src="${esc(f)}" alt="">` : `<div class="wface none">${esc((u.title || "?").slice(0, 1).toUpperCase())}</div>`)
        + (u.protected ? `<i class="wlock">${LOCK_SVG}</i>` : "")
        + `</div><div class="wname">${esc(u.title)}</div></div>`;
    }).join("");
    // the row is centred on screen; too many users to fit → the focused one stays in the middle
    const row = $("whoRow"), el = row.children[at];
    const w = row.scrollWidth;
    let x = (STAGE_W - w) / 2;
    if (w > STAGE_W - 160 && el) x = STAGE_W / 2 - (el.offsetLeft + el.offsetWidth / 2);   // the chosen one in the middle
    row.style.transform = `translateX(${x}px)`;
    const pad = $("whoPad"), u = cur();
    pad.hidden = !(u && u.protected && zone === "pad");
    if (!pad.hidden && el) {
      const centre = x + el.offsetLeft + el.offsetWidth / 2;
      pad.style.left = `${centre - pad.offsetWidth / 2}px`;   // (narrower at a bigger Text Size)
      const keys = [];
      for (let ri = 0; ri < 3; ri++) for (let ci = 0; ci < 3; ci++) keys.push(`<div class="pk ${zone === "pad" && ri === r && ci === c ? "focus" : ""}">${PIN_PAD[ri][ci]}</div>`);
      keys.push(`<div class="pk zero ${zone === "pad" && r === 3 && c < 3 ? "focus" : ""}">0</div>`);
      pad.innerHTML = `<div class="pfield ${wrong && !pin.length ? "wrong" : ""}">${wrong && !pin.length ? esc(tr("Wrong PIN")) : "●".repeat(pin.length)}</div>`
        + `<div class="pkeys">${keys.join("")}<div class="pk bk ${zone === "pad" && c === 3 ? "focus" : ""}"><svg viewBox="0 0 24 24"><path d="M21 5H8l-6 7 6 7h13zM17 9l-6 6M11 9l6 6"/></svg></div></div>`;
    }
  };
  busy(true);
  desktop.tvHomeUsers().then((list) => {
    users = list || [];
    at = Math.max(0, users.findIndex((u) => u.title === (focusUser || me())));
    if (!users.length) { leave(); return; }
    if (page === p) p.drawHero();
  }).catch(() => leave()).finally(() => busy(false));
  return p;
}
async function switchTo(user, pin) {
  busy(true);
  const r = await desktop.tvSwitchUser(user.uuid, pin).catch(() => null);
  busy(false);
  if (!r || !r.ok) {
    if (pin && page && page.isPicker) { page.wrong(); return; }   // shown on the card itself
    showError(pin ? tr("Wrong PIN — try again.") : tr("Couldn't switch user."), tr("OK"), () => {});
    return;
  }
  stack.length = 0;
  start(true, { picked: true });
}

// ---- Theme (same choices as the paintbrush in PC mode) ------------------------------
function looksPage() {
  const p = makePage({});
  p.drawHero = () => {
    $("heroTitle").textContent = tr("Theme");
    $("heroSub").textContent = tr("Pick a look — it changes everywhere at once");
    $("heroMeta").innerHTML = ""; $("heroLine").textContent = ""; $("heroSummary").textContent = ""; $("heroCast").textContent = "";
    $("artImg").classList.remove("on"); $("bg").style.background = "";
  };
  const build = () => {
    const themes = lastPrefs.themes || [];
    const items = themes.map((t) => ({
      title: t.label, on: t.id === lastPrefs.theme, swatch: t,
      open: () => { lastPrefs.theme = t.id; desktop.setSetting("theme", t.id); applyPrefs(lastPrefs); const keep = p.rows[0] ? p.rows[0].col : 0; build(); p.rows[0].col = keep; p.rendered = false; drawPage(p); },
    }));
    p.rows = [{ kind: "tiles", title: tr("Themes"), col: Math.max(0, items.findIndex((x) => x.on)), items }];
  };
  build();
  return p;
}

// ---- Live TV (Plex's free channels) and Discover (Plex's catalogue) -----------------------
const PROVIDER = {
  epg: { base: "https://epg.provider.plex.tv", title: "Live TV", provider: "tv.plex.provider.epg" },
  discover: { base: "https://discover.provider.plex.tv", title: "Discover", provider: "tv.plex.provider.discover" },
};
function providerPage(kind) {
  const P = PROVIDER[kind];
  const p = makePage({});
  p.online = true;
  loadInto(p, async () => {
    const home = mc(await desktop.tvProvider(`${P.base}/hubs/sections/home?count=20`));
    const hubs = (home.Hub || []).slice(0, 10);
    const filled = await Promise.all(hubs.map(async (h) => {
      if (h.Metadata && h.Metadata.length) return h;
      if (!h.key) return h;
      try { const r = mc(await desktop.tvProvider(`${P.base}${h.key}${h.key.includes("?") ? "&" : "?"}count=20`)); return { ...h, Metadata: r.Metadata || [] }; } catch { return h; }
    }));
    const rows = filled.filter((h) => h.Metadata && h.Metadata.length).map((h) => ({
      kind: kind === "epg" ? "landscape" : "posters", title: h.title, col: 0,
      items: h.Metadata.map((m) => {
        const it = norm(m);
        if (kind === "epg") {
          const med = (m.Media || [])[0] || {};
          const end = med.endsAt ? new Date(med.endsAt * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "";
          it.title = m.grandparentTitle || m.title;
          it.sub = m.grandparentTitle ? m.title : "";
          it.still = m.thumb || m.grandparentThumb || med.channelArt;
          it.art = m.grandparentArt || m.art || med.channelArt;
          it.summary = (med.onAir ? `${end ? tr("On now · until {time}.", { time: end }) : tr("On now.")} ` : "") + (m.summary || "");
        }
        it.cloud = true;
        it.open = () => (kind === "epg"
          ? desktop.tvPlayProvider(`#!/provider/${P.provider}/details?key=${encodeURIComponent(m.key)}`)
          : openDiscoverItem(m));
        return it;
      }),
    }));
    return rows.length ? rows : [{ kind: "posters", title: tr("Nothing to show here right now"), col: 0, items: [] }];
  });
  return p;
}
// Discover: your server's copy if you have it, else its Discover page here in TV mode.
// A trailer card (Trending Trailers…) plays its title's trailer in Plex's player.
async function openDiscoverItem(m) {
  if (m.type === "clip") {
    const of = /^\/library\/metadata\/([0-9a-f]+)\/extras\//.exec(m.key || "");
    if (of) desktop.tvPlayProvider(discoverHash(`/library/metadata/${of[1]}`), { trailer: true });
    return;
  }
  busy(true);
  try {
    const found = m.guid && (mc(await api("/library/all", { guid: m.guid })).Metadata || [])[0];
    if (found) return openItem(norm(found));
    showPage(discoverPage(m), { push: true });
  } finally { busy(false); }
}
const discoverHash = (key) => `#!/provider/tv.plex.provider.discover/details?key=${encodeURIComponent(key)}`;

// ---- a title from Plex's online catalogue (Discover, your Watchlist), like Plex's TV apps -------
// What it is, Watch free (when it's free on Plex), its trailer, your Watchlist, where to watch it
// (your services, buy / rent), the cast and Plex's related rows. Videos play in Plex's own player.
function discoverPage(m0) {
  const p = makePage({ heroItem: { ...norm(m0), details: true }, pinned: false, pinFrom: 1 });
  p.online = true;
  // its summary in the hero, cut off: Up to it from the buttons, OK for all of it (see summaryAct)
  p.sum = { row: 0, dir: "Up", target: () => $("heroSummary"), title: () => (p.heroItem && p.heroItem.title) || "" };
  const base = `${PROVIDER.discover.base}/library/metadata/${m0.ratingKey}`;
  const cloudItem = (x) => ({ ...norm(x), open: () => openDiscoverItem(x) });
  const load = async () => {
    const [meta, avail, related] = await Promise.all([
      desktop.tvProvider(base),
      desktop.tvProvider(`${base}/availabilities`).catch(() => null),
      desktop.tvProvider(`${base}/related`).catch(() => null),
    ]);
    const m = (mc(meta).Metadata || [])[0] || m0;
    const it = { ...norm(m), details: true };
    p.heroItem = it;
    const offers = mc(avail).Availability || [];
    const free = offers.find((a) => a.platform === "plex" && /^provider:\/\/tv\.plex\.provider\.vod\//.test(a.playableKey || ""));
    const b = [];
    if (free) b.push({ icon: "play", label: tr("Watch free"), named: true,
      action: () => desktop.tvPlayProvider(`#!/provider/tv.plex.provider.vod/details?key=${encodeURIComponent(free.playableKey.replace(/^provider:\/\/tv\.plex\.provider\.vod/, ""))}`) });
    if (m.primaryExtraKey) b.push({ icon: free ? "movie" : "play", label: tr("Trailer"), named: !free,
      action: () => desktop.tvPlayProvider(discoverHash(m.key), { trailer: true }) });
    b.push({ icon: "bookmark", label: tr("Watchlist"), action: async () => {
      const on = !(await onWatchlist(it));
      const ok = await desktop.tvWatchlistSet(m.ratingKey, on).catch(() => false);
      toast(ok ? (on ? tr("Added to your Watchlist") : tr("Removed from your Watchlist")) : tr("Couldn't change your Watchlist"));
    } });
    if (offers.length) b.push({ icon: "tv", label: tr("Where to watch"), action: () => whereToWatch(m, offers) });
    const rows = [{ kind: "buttons", col: 0, items: b }];
    const people = [...(m.Role || []), ...(m.Director || []).map((d) => ({ ...d, role: tr("Director") }))].slice(0, 20);
    if (people.length) rows.push({ kind: "people", title: tr("Cast & Crew"), col: 0, items: people.map((r) => ({ title: r.tag, role: r.role || "", thumb: r.thumb, open: () => {} })) });
    // Plex's related rows (more like it, the same cast, the collection, the studio): filled one by one
    const hubs = (mc(related).Hub || []).filter((h) => h.type !== "clip" && h.key).slice(0, 5);
    const filled = await Promise.all(hubs.map(async (h) => {
      if (h.Metadata && h.Metadata.length) return h;
      try { return { ...h, Metadata: mc(await desktop.tvProvider(`${PROVIDER.discover.base}${h.key}${h.key.includes("?") ? "&" : "?"}count=20`)).Metadata || [] }; } catch { return h; }
    }));
    for (const h of filled) if (h.Metadata && h.Metadata.length) rows.push({ kind: "posters", title: h.title, col: 0, items: h.Metadata.filter((x) => x.type !== "clip").map(cloudItem) });
    const keepRow = p.rows.length ? p.row : 0;
    p.rows = rows;
    p.row = Math.min(keepRow, rows.length - 1);
    if (page === p) { p.rendered = false; drawPage(p); }
  };
  busy(true);
  load().catch(() => showError(tr("Couldn't load this from Plex."), tr("Try again"), () => load().catch(() => {}))).finally(() => busy(false));
  p.refresh = () => load().catch(() => {});
  return p;
}
// Where to watch: one line a service, its offers (free, subscription, rent, buy) after it.
// Free on Plex plays here (in Plex's player); the others are in their own apps.
function whereToWatch(m, offers) {
  const by = new Map();
  for (const a of offers) {
    const name = a.platform === "plex" ? "Plex" : (a.title || a.platform || "");
    if (!by.has(name)) by.set(name, { a, offers: [] });
    const o = a.offerTitle || "";
    if (o && !by.get(name).offers.includes(o)) by.get(name).offers.push(o);
  }
  Dialog.open({
    layout: "list", title: tr("Where to watch {title}", { title: m.title }),
    items: [...by.entries()].map(([name, { a, offers: o }]) => ({
      label: `${name} · ${o.join(" · ")}`,
      action: () => {
        if (a.platform === "plex" && a.playableKey) desktop.tvPlayProvider(`#!/provider/tv.plex.provider.vod/details?key=${encodeURIComponent(a.playableKey.replace(/^provider:\/\/tv\.plex\.provider\.vod/, ""))}`);
        else toast(tr("Watch it in the {service} app.", { service: name }));
      },
    })),
  });
}

// ---- theme music on show pages ---------------------------------------------------------
const themeAudio = new Audio();
themeAudio.loop = false;
// Once per visit to a show: a tune that has played to its end doesn't start again when the page
// reloads (every 2 minutes, see freshen) or you go to its seasons; leaving the show resets it.
let themeFor = null, themeFade = null, themeEnded = false;
themeAudio.addEventListener("ended", () => { themeEnded = true; });
// Theme Music Volume: Plex's own levels (its TV apps have Quiet … Loud), as a share of PlexDeck's
// sound in Windows. Theme tunes are often mastered loud and Plex doesn't level them out.
const THEME_LEVELS = [{ v: 15, l: N_("Quiet") }, { v: 30, l: N_("Medium") }, { v: 50, l: N_("High") }, { v: 80, l: N_("Loud") }];
const themeVol = () => Math.max(5, Math.min(100, Number(lastPrefs.themeVolume) || 30)) / 100;
function fadeTo(target, then) {
  clearInterval(themeFade);
  themeFade = setInterval(() => {
    const v = themeAudio.volume + (target > themeAudio.volume ? 0.03 : -0.03);
    themeAudio.volume = Math.max(0, Math.min(1, v));
    if (Math.abs(themeAudio.volume - target) < 0.035) { themeAudio.volume = target; clearInterval(themeFade); if (then) then(); }
  }, 60);
}
function playTheme(showKey, path) {
  // not under a video (the show can finish loading after you've pressed play) or while hidden
  if (!lastPrefs.themeMusic || !path || Music.isActive() || Player.isActive() || nativePlaying || document.hidden) return;
  if (themeFor === showKey && (themeEnded || !themeAudio.paused)) return;
  themeFor = showKey; themeEnded = false;
  themeAudio.src = `${S.uri}${path}?X-Plex-Token=${S.token}`;
  themeAudio.volume = 0;
  themeAudio.play().then(() => fadeTo(themeVol())).catch(() => {});
}
function stopTheme() {
  themeEnded = false;
  if (themeAudio.paused) { themeFor = null; return; }
  themeFor = null;
  fadeTo(0, () => themeAudio.pause());
}
// TV mode hidden (PC mode, the tray): the tune stops too
document.addEventListener("visibilitychange", () => { if (document.hidden) stopTheme(); });

// ---- playlists: add to one, make a new one, remove items -------------------------------
const itemUri = (key) => `server://${S.machineId}/com.plexapp.plugins.library/library/metadata/${key}`;
function addToPlaylistPage(item) {
  const p = makePage({ heroItem: item });
  loadInto(p, async () => {
    const lists = (mc(await api("/playlists", { playlistType: "video" })).Metadata || []).filter((x) => !x.smart);
    const opts = [
      { label: tr("+ New playlist"), action: () => showPage(newPlaylistPage(item), { push: true }) },
      ...lists.map((pl) => ({ label: pl.title, action: async () => {
        await desktop.tvApiSend("PUT", `/playlists/${pl.ratingKey}/items`, { uri: itemUri(item.key) }).catch(() => null);
        toast(tr("Added to \"{name}\"", { name: pl.title })); back();
      } })),
    ];
    return [{ kind: "options", col: 0, items: opts.slice(0, 1) }, ...chunk(opts.slice(1), 4).map((g) => ({ kind: "options", grid: true, col: 0, items: g }))];   // grid: Up / Down keep the column
  });
  return p;
}
const chunk = (a, n) => { const out = []; for (let i = 0; i < a.length; i += n) out.push(a.slice(i, i + n)); return out; };
function newPlaylistPage(item) {
  const p = makePage({});
  p.isSearch = true;   // the keyboard types here too
  p.query = "";
  const keys = { kind: "keys", col: 0, items: [
    ...KEY_CHARS.map((c) => ({ label: c.toUpperCase(), action: () => p.type(c) })),
    { label: tr("Space"), wide: true, action: () => p.type(" ") },
    { label: "⌫", wide: true, action: () => p.erase() },
    { label: tr("Create"), wide: true, action: create },
  ] };
  p.rows = [keys];
  p.type = (t) => { p.query += t; p.drawHero(); };
  p.erase = () => { p.query = p.query.slice(0, -1); p.drawHero(); };
  p.drawHero = () => {
    $("heroTitle").textContent = p.query ? p.query : tr("New playlist");
    $("heroSub").textContent = p.query ? tr("Press Create when the name is right") : tr("Type a name with the letters below (or your keyboard)");
    $("heroMeta").innerHTML = ""; $("heroLine").textContent = ""; $("heroSummary").textContent = ""; $("heroCast").textContent = "";
  };
  async function create() {
    const title = p.query.trim();
    if (!title) return;
    const r = await desktop.tvApiSend("POST", "/playlists", { type: "video", title, smart: 0, uri: itemUri(item.key) }).catch(() => null);
    toast(r ? tr("Made \"{name}\"", { name: title }) : tr("Couldn't make the playlist"));
    back(); back();
  }
  return p;
}
// A playlist's page: Y (the title's menu) has Remove from Playlist too.
function playlistPage(pl) {
  const p = listPage(pl.title, `/playlists/${pl.key}/items`, pl);
  p.onY = (it) => itemMenu(it, it.raw && it.raw.playlistItemID ? [{ label: tr("Remove from Playlist"), action: async () => {
    await desktop.tvApiSend("DELETE", `/playlists/${pl.key}/items/${it.raw.playlistItemID}`).catch(() => null);
    toast(tr("Removed \"{name}\"", { name: it.title }));
    const fresh = playlistPage(pl); fresh.row = p.row; page = fresh; fresh.rendered = false; drawPage(fresh);
  } }] : []);
  return p;
}
let toastTimer = null;
function toast(text) {
  const box = $("message");
  if (box.classList.contains("error")) return;
  $("messageText").textContent = text; $("messageButton").hidden = true;
  box.classList.add("toast"); box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { box.classList.remove("toast"); box.hidden = true; }, 1600);
}

// ---- screensaver: your artwork, slowly, with the time --------------------------------
// Which libraries: your choice (Settings → Experience), per profile. Until you choose: none on a
// new install (just the clock); installs from before 5.3.23 keep the movie / TV libraries pinned
// in the side menu (main.js saverPinned).
const saverChoices = () => sections.filter((s) => s.type === "movie" || s.type === "show");
function saverLibs() {
  let chosen = null;
  try { const v = localStorage.getItem(userKey("tvSaverLibs")); if (v !== null) chosen = JSON.parse(v); } catch {}
  const keys = saverChoices().map((s) => s.key);
  if (Array.isArray(chosen)) return chosen.filter((k) => keys.includes(k));
  if (!lastPrefs.saverPinned) return [];
  const hidden = readList("tvMenuHidden");
  return keys.filter((k) => !hidden.includes(`lib-${k}`));
}
function toggleSaverLib(key) {
  const now = saverLibs();
  writeList("tvSaverLibs", now.includes(key) ? now.filter((k) => k !== key) : [...now, key]);
  saverItems = [];   // pick new artwork next time
  drawProfPanel();
}
let nativePlaying = false;   // the native (mpv) player is open on top
let lastInput = Date.now(), saverOn = false, saverTimer = null, saverItems = [], saverI = 0, saverFlip = false, saverMix = false;
const saverDim = () => Math.max(0, Math.min(80, Math.round(Number(lastPrefs.saverDim ?? 20)) || 0));   // %
const playerDim = () => Math.max(0, Math.min(80, Math.round(Number(lastPrefs.playerDim)) || 0));   // %, videos
const saverSecs = () => Math.max(3, Math.min(300, Number(lastPrefs.saverSecs) || 12));   // a picture's seconds
async function startSaver() {
  if (saverOn) return;
  saverOn = true;
  $("saver").hidden = false;
  if (!saverItems.length) {
    const chosen = saverLibs();
    const libs = saverChoices().filter((s) => chosen.includes(s.key));
    const picks = await Promise.all(libs.map((s) => api(`/library/sections/${s.key}/all`, { sort: "random", "X-Plex-Container-Size": 12 }).catch(() => null)));
    saverItems = picks.flatMap((r) => mc(r).Metadata || []).filter((m) => m.art || m.thumb);
  }
  const step = () => {
    $("saverClock").textContent = new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    // Settings → Screensaver: backgrounds, cover art or the two in turn (mix), and how dim (read each
    // time: a change shows at once). A picture carries its own kind (img.poster): in a mix the one
    // fading out keeps its shape.
    const mode = lastPrefs.saverArt;
    const posters = mode === "poster" || (mode === "mix" && (saverMix = !saverMix));
    const items = saverItems.filter((x) => (posters ? x.thumb : x.art));
    $("saver").classList.toggle("posters", mode === "poster" || mode === "mix");   // (the blurred copy behind a poster)
    $("saver").style.setProperty("--saver-dim", String(saverDim() / 100));
    // the clock's and title's outline (Settings → Screensaver → Clock Outline): its width in px, clock / title
    const [oc, ot] = { off: [0, 0], thin: [6, 4], medium: [10, 6] }[lastPrefs.saverOutline] || [14, 8];
    $("saver").style.setProperty("--saver-stroke", `${oc}px`); $("saver").style.setProperty("--saver-stroke-t", `${ot}px`);
    if (!items.length) { $("saverTitle").textContent = ""; return; }   // no libraries chosen: just the clock
    const m = items[saverI++ % items.length];
    const show = saverFlip ? $("saverA") : $("saverB"), hide = saverFlip ? $("saverB") : $("saverA");
    saverFlip = !saverFlip;
    show.onload = () => {
      show.classList.add("on"); hide.classList.remove("on");
      if (posters) $("saver").style.setProperty("--saver-bg", `url("${img(m.thumb, 300, 450)}")`);   // (the blurred copy behind)
    };
    show.classList.remove("on");
    show.classList.toggle("poster", posters);
    show.src = posters ? img(m.thumb, 1000, 1500) : img(m.art, 1920, 1080);
    $("saverTitle").textContent = m.title + (m.year ? ` (${m.year})` : "");
  };
  step();
  // (Settings → Screensaver → Next Picture After; the slow zoom lasts as long, see tv.css)
  $("saver").style.setProperty("--saver-pan", `${saverSecs() + 2}s`);
  saverTimer = setInterval(step, saverSecs() * 1000);
}
function stopSaver() {
  if (!saverOn) return false;
  saverOn = false;
  clearInterval(saverTimer);
  $("saver").hidden = true;
  $("saverA").classList.remove("on"); $("saverB").classList.remove("on");
  return true;
}
setInterval(() => {
  const mins = Number(lastPrefs.screensaver);
  if (!mins || saverOn || !S || nativePlaying || Player.isActive() || Music.isScreen() || overlayOpen || document.hidden) return;
  if (Date.now() - lastInput > mins * 60000) startSaver();
}, 15000);

// ---- Search: your own media only (your Plex server, not Plex's online catalogue) ------
const KEY_CHARS = "abcdefghijklmnopqrstuvwxyz1234567890".split("");
function searchPage() {
  const p = makePage({});
  p.isSearch = true;
  p.query = "";
  let timer = null, token = 0;
  const keysRow = { kind: "keys", col: 0, items: [] };
  const type = (t) => { p.query += t; changed(); };
  const erase = () => { p.query = p.query.slice(0, -1); changed(); };
  keysRow.items = [
    ...KEY_CHARS.map((c) => ({ label: c.toUpperCase(), action: () => type(c) })),
    { label: tr("Space"), wide: true, action: () => type(" ") },
    { label: "⌫", wide: true, action: erase },
    { label: tr("Clear"), wide: true, action: () => { p.query = ""; changed(); } },
  ];
  p.rows = [keysRow];
  p.drawHero = () => {
    $("heroTitle").textContent = p.query ? p.query : tr("Search your media");
    $("heroSub").textContent = p.query ? "" : tr("Type with the letters below (or your keyboard)");
    $("heroMeta").innerHTML = ""; $("heroLine").textContent = ""; $("heroSummary").textContent = p.results != null ? (p.results ? "" : tr("Nothing found on your server.")) : "";
    $("heroCast").textContent = "";
    $("artImg").classList.remove("on"); $("bg").style.background = "";
  };
  p.type = type; p.erase = erase;
  function changed() {
    clearTimeout(timer);
    p.drawHero();
    timer = setTimeout(run, 450);
  }
  async function run() {
    const q = p.query.trim();
    const my = ++token;
    if (!q) { p.rows = [keysRow]; p.results = null; p.rendered = false; if (page === p) drawPage(p); return; }
    const r = mc(await api("/hubs/search", { query: q, limit: 20, includeCollections: 0 }).catch(() => null));
    if (my !== token) return;
    const rows = hubRows((r.Hub || []).filter((h) => ["movie", "show", "season", "episode"].includes(h.type)));
    p.results = rows.length;
    const keepRow = p.row;
    p.rows = [keysRow, ...rows];
    p.row = Math.min(keepRow, p.rows.length - 1);
    p.rendered = false;
    if (page === p) drawPage(p);
  }
  return p;
}

// ---- messages ------------------------------------------------------------------------
// Loading: a small spinner in the corner, and only when it takes a while — quick loads show nothing.
let busyCount = 0, busyTimer = null;
function busy(on) {
  busyCount = Math.max(0, busyCount + (on ? 1 : -1));
  if (!busyCount) { clearTimeout(busyTimer); busyTimer = null; $("loading").hidden = true; }
  else if (!busyTimer && $("loading").hidden) busyTimer = setTimeout(() => { busyTimer = null; if (busyCount) $("loading").hidden = false; }, 400);
}
function showError(text, button, action) {
  const box = $("message");
  box.classList.add("error");
  box.hidden = false;
  $("messageText").textContent = text;
  const b = $("messageButton");
  b.hidden = !button;
  b.textContent = button || "";
  errorAction = action || null;
}
let errorAction = null;
function clearError() { $("message").classList.remove("error"); $("message").hidden = true; errorAction = null; }

// ---- input: keyboard, controller, mouse ----------------------------------------------
function act(name) {
  lastInput = Date.now();
  if (stopSaver()) return;
  if (Link.act(name)) return;
  if (overlayOpen) return;
  if (nativePlaying) return;   // mpv's player is on top and has the controls: a stray key here must not start a second video
  if (Player.isActive()) { document.body.classList.remove("mouse"); Player.act(name); return; }
  if (Photos.act(name)) return;
  if (Music.act(name)) return;
  if ($("message").classList.contains("error")) {
    if (name === "OK" && errorAction) { const a = errorAction; clearError(); a(); }
    else if (name === "Back") clearError();
    return;
  }
  document.body.classList.remove("mouse");
  if (Dialog.isOpen()) return Dialog.act(name);
  // Start / Options: TV mode's own Settings (profile → Settings), again to close — it opened the
  // PC settings window (that one is still there: Settings → All PlexDeck Settings)
  if (name === "Start") { if (menuOpen && profPanel) closeMenu(); else openTvSettings(); return; }
  if (menuOpen && profPanel) return profPanelAct(name);
  if (menuOpen && menuKey(name)) return;
  if (!menuOpen && page && page.onAct && page.onAct(name)) return;   // pages with their own layout (the PIN pad)
  if (!menuOpen && page && page.sum && summaryAct(name)) return;   // a details page's cut-off summary
  if (name === "Up" || name === "Down" || name === "Left" || name === "Right") move(name);
  else if (name === "OK") ok();
  else if (name === "Y" && page && !menuOpen) { const r = page.allRows()[page.row]; const it = r && r.items[r.col]; if (it) (page.onY || itemMenu)(it); }
  else if (name === "Back") back();
}
function openTvSettings() {
  if (page && page.noMenu) return;   // who's watching / the PIN pad: no menu there
  if (!menuOpen) openMenu();
  if (!menuOpen) return;
  openProfile();
  pushPanel(SETTINGS_PANEL());
}
// ---- key bindings (Settings → Key Bindings; the actions, their keys and the rules: keys-core.js) --
const myKeys = () => lastPrefs.tvKeys || {};
const keysFor = (id) => TvKeys.keysFor(myKeys(), id);
// Waiting for the key to bind (the next key pressed, whatever it is; 10 s or Cancel: no change)
let keyCapture = null;   // { id, timer }
function captureKey(a) {
  keyCapture = { id: a.id, timer: setTimeout(() => { if (Dialog.kind() === "capture") Dialog.close(); keyCapture = null; }, 10000) };
  Dialog.open({ layout: "list", kind: "capture", title: tr("Press the key for {action}", { action: tr(a.label) }),
    items: [{ label: tr("Cancel"), action: () => { clearTimeout(keyCapture && keyCapture.timer); keyCapture = null; } }] });
}
function takeKey(e) {
  if (TvKeys.IGNORE.includes(e.key)) return;   // (wait for a real key)
  e.preventDefault();
  if (e.ctrlKey || e.altKey || e.metaKey) { toast(tr("Keys with Ctrl, Alt or Windows can't be used")); return; }
  const { id, timer } = keyCapture;
  clearTimeout(timer); keyCapture = null; Dialog.close();
  const k = TvKeys.name(e.key);
  if (TvKeys.RESERVED.includes(k)) { toast(tr("{key} is PlexDeck's own key", { key: TvKeys.label(k) })); return; }
  const { saved, was } = TvKeys.bind(myKeys(), id, k);   // (a key does one thing: it leaves the action that had it)
  setPref("tvKeys", saved);
  const a = TvKeys.ACTIONS.find((x) => x.id === id);
  toast(was ? tr("{key}: {action} (was {before})", { key: TvKeys.label(k), action: tr(a.label), before: tr(was.label) }) : tr("{key}: {action}", { key: TvKeys.label(k), action: tr(a.label) }));
}
// Settings → Key Bindings: every action with its keys and its controller button; OK on one: add a
// key, take one away, or its default keys back. Both resets ask first.
const KEYS_PANEL = () => ({ title: tr("Key Bindings"), intro: tr("What each key does in TV mode. Pick one to add a key, take one away or put its default keys back."),
  rows: () => [
    ...TvKeys.ACTIONS.map((a) => ({
      label: tr(a.label), value: () => keysFor(a.id).map(TvKeys.label).join(" · ") || tr("None"), sub: tr("Controller: {button}", { button: tr(a.pad) }),
      action: () => {
        const keys = keysFor(a.id);
        Dialog.open({ layout: "list", title: tr(a.label), items: [
          { label: tr("Add a key"), action: () => captureKey(a) },
          ...keys.map((k) => ({ label: tr("Take away {key}", { key: TvKeys.label(k) }), action: () => setPref("tvKeys", TvKeys.unbind(myKeys(), a.id, k)) })),
          { label: tr("Default keys"), action: () => Dialog.open({ layout: "list", title: tr("Put back the default keys for {action}?", { action: tr(a.label) }), items: [
            { label: tr("Cancel"), action: () => {} },
            { label: tr("Default keys"), action: () => setPref("tvKeys", TvKeys.defaults(myKeys(), a.id)) },   // (also from where you'd moved them)
          ] }) },
        ] });
      },
    })),
    { label: tr("Mouse"), sub: tr("Click to pick, right-click for a title's menu, the wheel moves") },
    { label: tr("Reset All Key Bindings"), action: () => Dialog.open({ layout: "list", title: tr("Put back the default keys for everything?"), items: [
      { label: tr("Cancel"), action: () => {} },
      { label: tr("Reset All Key Bindings"), action: () => { setPref("tvKeys", {}); toast(tr("Key bindings reset")); } },
    ] }) },
  ] });
addEventListener("keydown", (e) => {
  lastInput = Date.now();
  if (keyCapture) return takeKey(e);   // Settings → Key Bindings is waiting for a key
  const action = e.ctrlKey || e.altKey || e.metaKey ? null : TvKeys.map(myKeys()).get(TvKeys.name(e.key));
  // The quit menu (Esc), from anywhere; again: it closes. In the player it stops the video (Back),
  // as Esc always did there.
  window.ppInputFrom = `key ${e.key === " " ? "Space" : e.key}`;   // (the player log says what closed it)
  if (action === "Quit") {
    e.preventDefault();
    if (OSD || Player.isActive() || nativePlaying || overlayOpen) { act("Back"); return; }
    if (stopSaver()) return;
    if (Dialog.kind() === "quit") Dialog.close(); else askQuit();
    return;
  }
  if (page && page.isPicker && !menuOpen && !overlayOpen && !e.ctrlKey && !e.altKey && !e.metaKey) {
    if (/^[0-9]$/.test(e.key)) { e.preventDefault(); page.type(e.key); return; }
    if (e.key === "Backspace" && page.hasPin()) { e.preventDefault(); page.type("⌫"); return; }   // (none typed: Back)
  }
  if (page && page.isSearch && !menuOpen && !overlayOpen && !e.ctrlKey && !e.altKey && !e.metaKey) {
    if (e.key.length === 1 && /[\p{L}\p{N} '&:.-]/u.test(e.key)) { e.preventDefault(); page.type(e.key.toLowerCase()); return; }
    if (e.key === "Backspace" && page.query) { e.preventDefault(); page.erase(); return; }
  }
  if (!action) return;
  e.preventDefault();
  act(action);
});

// Controller: same names as the PC-mode layer (A = OK, B = Back, Start = settings).
const held = new Map();
let padPrimed = false;
function padLoop() {
  const pads = desktop.padState();
  const now = performance.now();
  const down = new Set(pads.flatMap((p) => p.pressed));
  // Buttons already down when this page opens belong to whatever opened it (A on Play opens
  // the player's controls with A still held, which paused it at 0:00): they only count once
  // they're let go and pressed again. The pad can show up a moment after the page opens.
  if (!padPrimed && pads.length) { padPrimed = true; if (now < 1500) for (const n of down) held.set(n, Infinity); }
  // Another app in front (MediaDeck, a game): the pad isn't ours. What's held when PlexDeck comes
  // back only counts once it's let go and pressed again.
  if (!desktop.appFocused()) {
    for (const n of down) held.set(n, Infinity);
    for (const n of [...held.keys()]) if (!down.has(n)) held.delete(n);
    requestAnimationFrame(padLoop);
    return;
  }
  for (const n of down) {
    const name = n === "A" ? "OK" : n === "B" || n === "Back" ? "Back" : n;
    const vol = n === "VolUp" || n === "VolDown";   // the right stick: held, the volume keeps moving
    if (!held.has(n)) { held.set(n, now + (vol ? 300 : 380)); window.ppInputFrom = `controller ${n} (${pads.filter((p) => p.pressed.includes(n)).map((p) => `${p.layout} · ${p.id.slice(0, 40)}`).join(" + ")})`; act(name); }
    else if ((vol || ["Up", "Down", "Left", "Right"].includes(n)) && now >= held.get(n)) { held.set(n, now + (vol ? 80 : 110)); act(name); }
  }
  for (const n of [...held.keys()]) if (!down.has(n)) held.delete(n);
  requestAnimationFrame(padLoop);
}
requestAnimationFrame(padLoop);

// The mouse works here too: a click picks (and opens) what's under it, a right-click opens a title's
// menu (like Y), the wheel moves up and down, the mouse's back button goes back. Its pointer shows
// once it really moves (a nudge doesn't count) and hides again at the next key or button.
let mouseStart = null, mouseAt = null;
// (the controls over a video started in PC mode: there the mouse is the way in, any move counts)
const PC_PLAYER = new URLSearchParams(location.search).get("pc") === "1";
const mouseOn = () => { document.body.classList.add("mouse"); lastInput = Date.now(); };
addEventListener("mousemove", (e) => {
  // Not a move at all: the page changed under a resting pointer (the bar went, a menu opened)
  const first = !mouseAt, same = !first && mouseAt[0] === e.screenX && mouseAt[1] === e.screenY;
  mouseAt = [e.screenX, e.screenY];
  if (same) return;
  // (in the player a moving pointer also brings its bar up, like any video player)
  if (document.body.classList.contains("mouse")) { lastInput = Date.now(); Player.pointer(); return; }
  if (PC_PLAYER) { if (!first) { mouseOn(); Player.pointer(); } return; }
  if (!mouseStart || Date.now() - mouseStart[2] > 600) { mouseStart = [e.screenX, e.screenY, Date.now()]; return; }
  if (Math.abs(e.screenX - mouseStart[0]) + Math.abs(e.screenY - mouseStart[1]) > 80) { mouseStart = null; mouseOn(); stopSaver(); Player.pointer(); }
});
addEventListener("click", (e) => { if (e.button === 0) clickAt(e.target, false); });
addEventListener("contextmenu", (e) => { e.preventDefault(); clickAt(e.target, true); });
addEventListener("mouseup", (e) => { if (e.button === 3) { e.preventDefault(); window.ppInputFrom = "the mouse's back button"; act("Back"); mouseOn(); } });
let wheelAt = 0, wheelSum = 0;
addEventListener("wheel", (e) => {
  const across = Math.abs(e.deltaX) > Math.abs(e.deltaY), d = across ? e.deltaX : e.deltaY;
  // In the player and on Now Playing the wheel is the volume (like most players), each notch 5 %.
  // A touchpad's small steps add up to a notch.
  const player = Player.isActive(), music = !player && Music.isScreen() && !Dialog.isOpen() && !menuOpen;
  if (!across && (player || music) && !overlayOpen && !Link.isOpen()) {
    if (Date.now() - wheelAt > 400) wheelSum = 0;
    wheelAt = Date.now();
    wheelSum += e.deltaMode ? d * 100 : d;
    if (Math.abs(wheelSum) < 50) return;
    const notches = Math.max(-4, Math.min(4, Math.trunc(wheelSum / 100) || Math.sign(wheelSum)));
    wheelSum = 0;
    if (player) Player.wheel(-notches); else Music.wheel(-notches);
    return;
  }
  if (Math.abs(d) < 4 || Date.now() - wheelAt < 140) return;
  wheelAt = Date.now();
  act(across ? (d > 0 ? "Right" : "Left") : (d > 0 ? "Down" : "Up"));
  mouseOn();
}, { passive: true });
// Which of a row's elements are its items (cards, buttons, keys, tracks)
const rowItemSel = (r) => (r.kind === "track" ? ".trk" : r.kind === "buttons" || r.kind === "options" ? ".btn" : r.kind === "keys" ? ".key" : ".card");
function clickAt(el, right) {
  mouseOn();
  if (stopSaver()) return;
  if (overlayOpen || nativePlaying || Player.isActive() || Link.isOpen()) return;   // (the player has its own controls)
  const idx = (x) => [...x.parentNode.children].indexOf(x);
  const done = () => document.body.classList.add("mouse");   // (keys hide the pointer; a click keeps it)
  if ($("message").classList.contains("error")) { if (el.closest("#messageButton")) act("OK"); return done(); }
  if (Dialog.isOpen()) { const d = el.closest("#dlgList .dl"); if (d) Dialog.pick(idx(d)); else Dialog.act("Back"); return done(); }
  if (page && page.onClick && page.onClick(el)) return done();   // pages of their own (who's watching)
  // the sidebar: an entry (right-click: its Actions), its ⋮, the profile's panels
  const mi = el.closest("#menuItems .mi");
  if (mi) {
    const i = Number(mi.dataset.i);
    if (!menuOpen) openMenu();
    profPanel = null; panels = []; menuHandle = false; menuIndex = i; drawMenu();
    if (right) { if (hasActions(menuItems[i])) menuActions(menuItems[i]); } else menuOk();
    return done();
  }
  if (el.closest("#menuDots")) { menuActions(menuItems[menuIndex]); return done(); }
  const pp = el.closest("#profPanel .pp[data-i]");
  if (pp && panels.length) { panels[panels.length - 1].i = Number(pp.dataset.i); profPanel = true; drawProfPanel(); profPanelAct("OK"); return done(); }
  if (el.closest("#menu, #profPanel")) return done();
  if (menuOpen) closeMenu();
  if (!page) return done();
  // a cut-off summary: all of it
  page.sumFocus = false;
  if (page.sum && el.closest(".sumcut")) { showSummary(page); return done(); }
  // the page: ⋮ by the clock (Home), the A–Z bar, the tabs, a library's filter bar, the rows
  if (el.closest("#ovMenu") && page.overflow) { page.ovFocus = false; manageHome(); return done(); }
  const az = el.closest("#azBar > div");
  if (az && page.onAct) { page.azFocus = true; page.azIndex = idx(az); page.onAct("OK"); return done(); }
  const tab = el.closest("#tabs .tab");
  if (tab && page.tabs) { page.row = 0; page.tabs.col = idx(tab); page.draw(); ok(); return done(); }
  const fixed = page.rows.find((r) => r.fixed), lb = el.closest("#libBar .btn");
  if (lb && fixed) {
    page.row = page.rows.indexOf(fixed) + (page.tabs ? 1 : 0);
    fixed.col = [...$("libBar").querySelectorAll(".btn")].indexOf(lb);
    page.draw(); ok(); return done();
  }
  const rowEl = el.closest("#rows > .row[data-r]");
  const r = rowEl && page.rows[Number(rowEl.dataset.r)];
  if (!r) return done();
  const hit = [...rowEl.querySelectorAll(rowItemSel(r))].findIndex((x) => x.contains(el));
  if (hit < 0) return done();
  page.row = page.rows.indexOf(r) + (page.tabs ? 1 : 0); r.col = hit; page.ovFocus = false; page.azFocus = false;
  page.draw();
  if (right) act("Y"); else ok();
  done();
}

desktop.onTv("tv:overlay", (open) => { overlayOpen = !!open; held.clear(); });
desktop.onTv("tv:prefs", (s) => applyPrefs(s));
desktop.onTv("tv:refresh", () => {
  nativePlaying = false;
  lastInput = Date.now();
  // Back from the player: progress has changed — reload the page you're on now, and again a
  // moment later (the server may not have saved where you stopped yet; Continue Watching
  // would still show the old spot). Pages further back reload when you return to them.
  afterPlayback();
});
// Something you have to know before going on (your server stopped the video): stays until OK.
function showNotice(n) {
  if (!n || !n.title) return;
  showError(n.detail ? `${n.title}: ${n.detail}` : n.title, tr("OK"), () => {});
}
desktop.onTv("tv:notice", showNotice);
let afterPlayTimer = null;
function afterPlayback() {
  watchedChanged();
  clearTimeout(afterPlayTimer);
  afterPlayTimer = setTimeout(watchedChanged, 4000);
}
// Back from PC mode (you may have watched something there): bring the page up to date.
desktop.onTv("tv:shown", () => { if (S) watchedChanged(); else if (Link.isOpen()) start(true); });   // (signed in with the mouse in PC mode meanwhile?)
// Sitting on a page: refresh it quietly every 2 minutes (things watched on other devices,
// new episodes) — only while TV mode is on screen and nothing plays.
setInterval(() => {
  if (!S || !page || page.online || document.hidden || nativePlaying || Player.isActive() || saverOn || menuOpen) return;
  freshen(page);
}, 120000);
let homePageRef = null;
let lastPrefs = {};
function applyPrefs(s) {
  if (!s || !s.themes) return;
  lastPrefs = s;
  document.documentElement.style.setProperty("--player-dim", String(playerDim() / 100));
  const t = s.themes.find((x) => x.id === s.theme);
  if (t) document.documentElement.style.setProperty("--accent", t.accent);
  // Theme Music switched off, or a new level: at once (you hear it while you choose)
  if (!s.themeMusic) stopTheme();
  else if (themeFor && !themeAudio.paused) fadeTo(themeVol());
  // Interface Size: refit the stage; Text Size / Card Size: the letters / the cards (tv.css --ts, --cs);
  // then rebuild what's on screen (grids count their cards again)
  const ts = Math.max(0.7, Math.min(1.6, Number(s.tvTextSize) || 1));
  const fs = Math.max(0.7, Math.min(1.6, Number(s.tvFontSize) || 1)), cs = Math.max(0.6, Math.min(1.6, Number(s.tvCardSize) || 1));
  if (ts !== textScale || fs !== fontScale || cs !== cardScale) {
    if (cs !== cardScale) gridGen++;   // (pages kept in memory count their cards again when shown)
    textScale = ts; fontScale = fs; cardScale = cs;
    document.documentElement.style.setProperty("--ts", String(fs));
    document.documentElement.style.setProperty("--cs", String(cs));
    fit();
    if (page && S) resizePage(page);
    if (typeof drawMenu === "function" && S) drawMenu();
  }
}

// ---- sign in with a code (plex.tv/link), like Plex's TV apps ---------------------------------
// Not signed in: plex.tv gives a 4-letter code, you enter it at plex.tv/link on your phone, and TV
// mode (and PC mode) are signed in - no mouse or keyboard. A new code comes by itself when one expires.
const Link = (() => {
  let on = false, pin = null, timer = null, gen = 0;
  let sel = 0, inBrowser = false;   // the focused button (your browser / PC mode); your browser was opened
  // Under the buttons: which browser it opens — Windows' default, or one on this PC (Down from the buttons)
  let browsers = null, onBrowsers = false, bsel = 0;
  function draw() {
    $("linkTitle").textContent = tr("Sign in to Plex");
    $("linkStep1").textContent = tr("On your phone or computer, go to");
    $("linkStep2").textContent = tr("Sign in there and enter this code:");
    $("linkCode").innerHTML = pin ? [...pin.code].map((ch) => `<span>${esc(ch)}</span>`).join("") : `<div class="spinner"></div>`;
    $("linkNote").textContent = inBrowser ? tr("Your browser has opened. Sign in to Plex there, and TV mode goes on by itself.")
      : tr("TV mode goes on by itself once the code is entered.");
    $("linkWeb").textContent = tr("Sign in with your browser");
    $("linkPc").textContent = tr("Sign in with mouse and keyboard (PC mode)");
    $("linkWeb").classList.toggle("focus", !onBrowsers && sel === 0);
    $("linkPc").classList.toggle("focus", !onBrowsers && sel === 1);
    const names = browsers && browsers.list.length ? ["", ...browsers.list] : [];
    $("linkBrowsers").hidden = !names.length;
    $("linkBrowsers").innerHTML = !names.length ? "" : `<span>${esc(tr("Open in"))}</span>` + names.map((n, i) =>
      `<button type="button" class="${n === browsers.chosen ? "on" : ""} ${onBrowsers && i === bsel ? "focus" : ""}">${esc(n || (browsers.def ? tr("Default ({browser})", { browser: browsers.def }) : tr("Default browser")))}</button>`).join("");
  }
  async function loadBrowsers() {
    const b = await desktop.tvSignInBrowsers().catch(() => null);
    if (!on) return;
    browsers = b; draw();
  }
  function pickBrowser(i) {
    const names = ["", ...browsers.list];
    if (!(i in names)) return;
    browsers.chosen = names[i]; bsel = i;
    desktop.tvSetSignInBrowser(names[i]);
    draw();
  }
  // Like Plex's desktop apps: Plex's sign-in page in your own browser (you may be signed in there
  // already); the app side (tv-main.js) waits for it and tells us ("tv:signed-in")
  async function web() {
    const ok = await desktop.tvBrowserSignIn().catch(() => false);
    if (!on) return;
    if (!ok) return toast(tr("Couldn't reach plex.tv"));
    inBrowser = true; draw();
  }
  function signedIn() {
    if (!on) return;
    close(); toast(tr("Signed in")); start(true);
  }
  async function fresh() {
    const my = ++gen;
    clearTimeout(timer);
    pin = null; draw();
    const r = await desktop.tvLinkCode().catch(() => null);
    if (my !== gen) return;
    if (!r) { $("linkNote").textContent = tr("Couldn't reach plex.tv. Trying again…"); timer = setTimeout(fresh, 5000); return; }
    pin = r; draw();
    timer = setTimeout(check, 2000);
  }
  async function check() {
    const my = gen;
    if (document.hidden) { timer = setTimeout(check, 4000); return; }   // in PC mode for now
    const r = await desktop.tvLinkCheck(pin.id).catch(() => null);
    if (my !== gen) return;
    if (r && r.state === "linked") { close(); toast(tr("Signed in")); start(true); return; }
    if (r && r.state === "expired") { fresh(); return; }
    timer = setTimeout(check, 2000);
  }
  function open() {
    if (on) return;
    on = true; sel = 0; inBrowser = false; onBrowsers = false;
    $("link").hidden = false;
    loadBrowsers();
    document.body.classList.add("link-mode");
    fresh();
  }
  function close() {
    if (!on) return;
    on = false; gen++; clearTimeout(timer);
    $("link").hidden = true;
    document.body.classList.remove("link-mode");
  }
  // The buttons: sign in in your browser, or with Plex's own sign-in in PC mode (the code keeps
  // working meanwhile)
  function act(name) {
    if (!on) return false;
    const n = browsers && browsers.list.length ? browsers.list.length + 1 : 0;
    if (onBrowsers) {
      if (name === "Left") bsel = Math.max(0, bsel - 1);
      else if (name === "Right") bsel = Math.min(n - 1, bsel + 1);
      else if (name === "Up" || name === "Back") onBrowsers = false;
      else if (name === "OK") return pickBrowser(bsel), true;
      draw();
      return true;
    }
    if (name === "Left" || name === "Right") { sel = name === "Left" ? 0 : 1; draw(); }
    else if (name === "Down" && n) { onBrowsers = true; bsel = Math.max(0, ["", ...browsers.list].indexOf(browsers.chosen)); draw(); }
    else if (name === "OK") { if (sel === 0) web(); else desktop.tvOpenPc(""); }
    return true;
  }
  $("linkBrowsers").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (b) pickBrowser([...$("linkBrowsers").querySelectorAll("button")].indexOf(b));
  });
  $("linkWeb").addEventListener("click", () => { sel = 0; draw(); web(); });
  $("linkPc").addEventListener("click", () => desktop.tvOpenPc(""));
  desktop.onTv("tv:signed-in", signedIn);
  return { open, close, act, isOpen: () => on };
})();

// ---- start ----------------------------------------------------------------------------
let askedWho = false;   // "Who's watching" is asked once, when TV mode starts
async function start(force = false, { picked = false } = {}) {
  if (picked) askedWho = true;
  saverItems = [];   // another profile may see other libraries
  clearError();
  busy(true);
  $("messageText").textContent = tr("Connecting to your Plex server…");
  $("messageButton").hidden = true;
  $("message").hidden = false;
  pageCache.clear();   // another user's libraries
  try {
    const s = await desktop.tvSession(force);
    if (!s || !s.ok) {
      busy(false);
      // Not signed in (a new PlexDeck): sign in with a code, like Plex's TV apps (or in PC mode)
      if (s && s.error === "signin") { $("message").hidden = true; Link.open(); return; }
      const why = s && s.error === "noserver" ? tr("No Plex server found on your account.")
        : tr("Couldn't reach your Plex server.");
      showError(why, tr("Try again"), () => start(true));
      return;
    }
    S = s;
    Link.close();
    AppUpdate.refresh();
    Music.init({ S, api, img, prefs: () => lastPrefs, onChange: rebuildMenu, notice: showNotice });
    Player.init({
      S, api, put: (p, q) => desktop.tvApiPut(p, q), prefs: () => lastPrefs,
      // Back from the player: progress changed, so reload the page you're on.
      onClose: () => afterPlayback(),   // same as after the native player (see tv:refresh)
      notice: showNotice,
      // Couldn't play it here: hand it to Plex's own player instead.
      fallback: (it) => desktop.tvPlay({ ratingKey: it.ratingKey, resume: true }),
    });
    if (S.user) {
      $("userName").textContent = S.user.name;
      if (S.user.thumb) $("avatar").src = S.user.thumb;
    }
    const secs = mc(await api("/library/sections"));
    sections = (secs.Directory || []).map((d) => ({ key: d.key, title: d.title, type: d.type }));
    buildMenu();
    currentMenuId = "home";
    menuOpen = true;
    menuIndex = menuItems.findIndex((m) => m.id === "home");
    homePageRef = homePage();
    pageCache.set("home", homePageRef);
    showPage(homePageRef);
    drawMenu();
    // Like Plex (with "Sign in automatically" off): who's watching, when there's more than one of you.
    if (!askedWho && lastPrefs.askUserAtStart !== false) {
      askedWho = true;
      const users = await desktop.tvHomeUsers().catch(() => null);
      if (users && users.length > 1) { menuOpen = false; drawMenu(); openUserPicker({ atStart: true }); }
    }
  } catch (err) {
    showError(tr("Couldn't reach your Plex server."), tr("Try again"), () => start(true));
  } finally {
    busy(false);
    if (!$("message").classList.contains("error")) $("message").hidden = true;
  }
}
desktop.getSettings().then(applyPrefs).catch(() => {});
// The native player's controls layer: just the player, see-through, over mpv.
const OSD = new URLSearchParams(location.search).get("osd") === "1";
if (OSD) {
  document.body.classList.add("osd-mode");
  (async () => {
    const s = await desktop.tvSession();
    if (!s || !s.ok) { desktop.nativeClose(false); return; }
    S = s;
    Player.init({ S, api, put: (p, q) => desktop.tvApiPut(p, q), prefs: () => lastPrefs, onClose: () => {}, fallback: () => {} });
    const q = new URLSearchParams(location.search);
    const at = q.get("at");
    Player.open({ key: q.get("key") }, { resume: q.get("resume") === "1", at: at ? Number(at) : null, native: true, media: q.get("media") || null });
  })();
} else start();
