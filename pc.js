// SPDX-License-Identifier: GPL-3.0-or-later
// PC mode's own pages (Settings → Experience → PC Mode Shows → PlexDeck's own pages), in Plex
// Web's look: your libraries on the left, search on top, Home's rows, a library's grid, an
// item's page. Everything comes from your server through the app (tv-main.js, the same calls
// TV mode uses) and a video starts straight in the built-in player — no Plex Web page, no
// hand-over. What isn't here yet (music, photos, Plex's settings) opens the Plex Web page.
//
// Pages are routes in the address: #/home, #/lib/<key>/<rec|all>, #/item/<key>, #/search/<text>,
// so Back / Forward (title bar, mouse buttons, Alt+←) are the page's own history.
const desktop = window.ppDesktop;
const $ = (id) => document.getElementById(id);
const main = $("main");
let S = null;             // { uri, token, machineId, user }
let sections = [];        // the server's libraries
let navToken = 0;         // a page that loads slower than the next click is dropped
const scrollAt = new Map();   // route → where it was scrolled to (Back returns there)

const ICON = {
  home: '<svg viewBox="0 0 24 24"><path d="M3 11.5 12 4l9 7.5"/><path d="M5.5 10v10h13V10"/></svg>',
  movie: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4"/></svg>',
  show: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="12" rx="2"/><path d="M8 21h8"/></svg>',
  music: '<svg viewBox="0 0 24 24"><path d="M9 18V5l11-2v13"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/></svg>',
  photo: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="m4 18 5-5 4 4 3-3 4 4"/></svg>',
  out: '<svg class="out" viewBox="0 0 24 24"><path d="M14 5h5v5"/><path d="M19 5l-8 8"/><path d="M18 14v5H5V6h5"/></svg>',
  web: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3.2 3 14.8 0 18M12 3c-3 3.2-3 14.8 0 18"/></svg>',
  search: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/></svg>',
  back: '<svg viewBox="0 0 24 24"><path d="m14.5 5-7 7 7 7"/></svg>',
  fwd: '<svg viewBox="0 0 24 24"><path d="m9.5 5 7 7-7 7"/></svg>',
  play: '<svg viewBox="0 0 24 24"><path d="M7 4.5v15l12.5-7.5z"/></svg>',
  down: '<svg viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg>',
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
  return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
}
const VIDEO = new Set(["movie", "show", "season", "episode", "clip"]);
const playable = (m) => VIDEO.has(m.type);

// ---- per user: the sidebar's libraries, like TV mode's (its order and pins, kept per Plex user) ----
const userKey = (k) => `${k}:${(S && S.user && S.user.name) || ""}`;
const readJson = (k, fallback) => { try { const v = JSON.parse(localStorage.getItem(userKey(k)) || "null"); return v == null ? fallback : v; } catch { return fallback; } };
function myLibraries() {
  const hidden = readJson("tvMenuHidden", []), order = readJson("tvMenuOrder", []);
  const libs = sections.filter((s) => !(Array.isArray(hidden) && hidden.includes(`lib-${s.key}`)));
  if (!Array.isArray(order) || !order.length) return libs;
  const at = (s) => { const i = order.indexOf(`lib-${s.key}`); return i < 0 ? 1e6 + libs.indexOf(s) : i; };
  return [...libs].sort((a, b) => at(a) - at(b));
}
const libChoice = (key) => (readJson("pcLibChoices", {})[key] || {});
function saveLibChoice(key, change) {
  const all = readJson("pcLibChoices", {});
  all[key] = { ...all[key], ...change };
  try { localStorage.setItem(userKey("pcLibChoices"), JSON.stringify(all)); } catch {}
}

// ---- small things ----------------------------------------------------------------------------
let toastTimer = null;
function toast(text) {
  $("toast").textContent = text;
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $("toast").hidden = true; }, 3800);
}
const go = (hash) => { if (location.hash === hash) route(); else location.hash = hash; };
const stateHtml = (inner) => `<div class="state">${inner}</div>`;
const loading = () => stateHtml('<div class="spin"></div>');

// ---- cards -----------------------------------------------------------------------------------
// wide: a 16:9 picture (Continue Watching, episodes), else the poster.
function card(m, { wide = false } = {}) {
  const ep = m.type === "episode", season = m.type === "season";
  const pic = wide ? img(ep ? m.thumb || m.grandparentArt || m.art : m.art || m.thumb, 528, 298)
    : img(ep ? m.grandparentThumb || m.parentThumb || m.thumb : season ? m.thumb || m.parentThumb : m.thumb, 316, 474);
  const title = ep ? m.grandparentTitle || m.title : season ? m.parentTitle || m.title : m.title;
  const sub = ep ? `S${m.parentIndex ?? "?"} · E${m.index ?? "?"} — ${m.title || ""}` : season ? m.title
    : m.type === "show" ? (m.childCount ? (m.childCount === 1 ? tr("1 season") : tr("{n} seasons", { n: m.childCount })) : m.year || "") : m.year || "";
  const pct = m.viewOffset && m.duration ? Math.max(2, Math.min(100, Math.round(m.viewOffset / m.duration * 100))) : 0;
  const leaves = Number(m.leafCount) || 0, seen = Number(m.viewedLeafCount) || 0;
  const mark = (m.type === "show" || season) ? (leaves > seen ? `<span class="cnt">${leaves - seen}</span>` : "")
    : (m.type === "movie" || ep) && !m.viewCount && !pct ? '<span class="new"></span>' : "";
  return `<div class="card${wide ? " wide" : ""}" data-key="${esc(m.ratingKey)}" data-type="${esc(m.type)}" title="${esc(title)}${sub ? ` — ${esc(sub)}` : ""}">` +
    `<div class="im"${bg(pic)}>${mark}${playable(m) ? `<button class="play" data-play="1" title="${esc(tr("Play"))}">${ICON.play}</button>` : ""}` +
    `${pct ? `<div class="prog"><i style="width:${pct}%"></i></div>` : ""}</div>` +
    `<div class="t">${esc(title)}</div><div class="s">${esc(sub)}</div></div>`;
}
const isWideHub = (h) => /continueWatching|ondeck|inprogress/i.test(h.hubIdentifier || "") || /^continue watching$/i.test(h.title || "");
function hubHtml(h, { wide = isWideHub(h) } = {}) {
  const items = (h.Metadata || []).filter((m) => m.ratingKey && (VIDEO.has(m.type)));
  if (!items.length) return "";
  return `<section class="hub"><h2>${esc(h.title || "")}</h2><div class="rowwrap${wide ? " w" : ""}">` +
    `<button class="arrow l" data-scroll="-1" hidden>${ICON.back}</button><div class="row">${items.map((m) => card(m, { wide })).join("")}</div>` +
    `<button class="arrow r" data-scroll="1">${ICON.fwd}</button></div></section>`;
}
// The arrows of a row: only where there is more that way; as tall as its pictures.
function fitRows(root = main) {
  for (const wrap of root.querySelectorAll(".rowwrap")) {
    const row = wrap.querySelector(".row"), im = wrap.querySelector(".card .im");
    if (!row) continue;
    const set = () => {
      wrap.querySelector(".arrow.l").hidden = row.scrollLeft < 8;
      wrap.querySelector(".arrow.r").hidden = row.scrollLeft + row.clientWidth > row.scrollWidth - 8;
      if (im) wrap.style.setProperty("--arrow-h", `${im.offsetHeight}px`);
    };
    row.onscroll = set;
    set();
  }
}

// ---- playing ---------------------------------------------------------------------------------
async function playKey(key, type, { fromStart = false } = {}) {
  try {
    let k = String(key);
    if (type === "show" || type === "season") {
      // the next one to watch (On Deck), else the first
      let next = null;
      if (type === "show") next = ((mc(await api(`/library/metadata/${k}`, { includeOnDeck: 1 })).Metadata || [])[0] || {}).OnDeck;
      next = next && next.Metadata ? (Array.isArray(next.Metadata) ? next.Metadata[0] : next.Metadata) : null;
      if (!next) {
        const leaves = mc(await api(`/library/metadata/${k}/${type === "show" ? "allLeaves" : "children"}`)).Metadata || [];
        next = leaves.find((x) => x.viewOffset) || leaves.find((x) => !x.viewCount) || leaves[0];
      }
      if (!next) { toast(tr("Nothing to play here")); return; }
      k = String(next.ratingKey);
    }
    desktop.pcPlay(fromStart ? { key: k, resume: false, at: 0 } : { key: k, resume: true });
  } catch { toast(tr("Couldn't reach the server")); }
}

// ---- Home ------------------------------------------------------------------------------------
async function homePage() {
  const libs = myLibraries().filter((s) => s.type === "movie" || s.type === "show").map((s) => s.key);
  const [cont, perLib, hubs] = await Promise.all([
    api("/hubs/continueWatching", { count: 30 }).catch(() => null),
    libs.length ? api("/hubs/promoted", { contentDirectoryID: libs.join(","), count: 20, excludeContinueWatching: 1 }).catch(() => null) : null,
    api("/hubs", { count: 20, excludeContinueWatching: 1 }).catch(() => null),
  ]);
  if (!cont && !perLib && !hubs) throw new Error("no hubs");
  const cw = mc(cont).Hub || [];
  const rest = (perLib ? mc(perLib).Hub || [] : mc(hubs).Hub || []).filter((h) => !isWideHub(h) || !cw.length);
  const html = [...cw, ...rest].map((h) => hubHtml(h)).join("");
  return html || stateHtml(`<b>${esc(tr("Nothing here"))}</b>`);
}

// ---- a library -------------------------------------------------------------------------------
const SORTS = [
  { v: "titleSort", l: N_("Title") }, { v: "addedAt:desc", l: N_("Date Added") }, { v: "originallyAvailableAt:desc", l: N_("Release Date") },
  { v: "rating:desc", l: N_("Rating") }, { v: "lastViewedAt:desc", l: N_("Date Viewed") },
];
const PAGE = 60;
let grid = null;   // the library grid that shows: { sec, type, sort, unwatched, total, loaded:Set, cells }
function pickHtml(id, label, options, cur) {
  return `<div class="pick" data-pick="${id}"><button>${esc(label)} ${ICON.down}</button><div class="list">` +
    options.map((o) => `<button data-v="${esc(o.v)}" class="${String(o.v) === String(cur) ? "on" : ""}">${esc(tr(o.l))}</button>`).join("") + "</div></div>";
}
async function libraryPage(key, tab) {
  const sec = sections.find((s) => String(s.key) === String(key));
  if (!sec) return stateHtml(`<b>${esc(tr("Nothing here"))}</b>`);
  const head = `<div class="lhead"><h1>${esc(sec.title)}</h1>` +
    `<button class="tab${tab === "rec" ? " on" : ""}" data-go="#/lib/${sec.key}/rec">${esc(tr("Recommended"))}</button>` +
    `<button class="tab${tab === "all" ? " on" : ""}" data-go="#/lib/${sec.key}/all">${esc(tr("Library"))}</button></div>`;
  if (tab === "rec") {
    const hubs = mc(await api(`/hubs/sections/${sec.key}`, { count: 20 })).Hub || [];
    return head + (hubs.map((h) => hubHtml(h)).join("") || stateHtml(`<b>${esc(tr("Nothing here"))}</b>`));
  }
  const c = libChoice(sec.key);
  const sort = SORTS.some((s) => s.v === c.sort) ? c.sort : "titleSort", unwatched = !!c.unwatched;
  const type = sec.type === "show" ? 2 : 1;
  const q = { type, sort, includeCollections: 0, ...(unwatched ? (type === 2 ? { "show.unwatchedLeaves": 1 } : { unwatched: 1 }) : {}) };
  const first = mc(await api(`/library/sections/${sec.key}/all`, { ...q, "X-Plex-Container-Start": 0, "X-Plex-Container-Size": PAGE }));
  const total = Number(first.totalSize ?? first.size) || 0;
  grid = { sec, q, total, loaded: new Set([0]), first: first.Metadata || [], letters: null };
  if (sort === "titleSort" && total > 120) {
    api(`/library/sections/${sec.key}/firstCharacter`, { type, includeCollections: 0, ...(unwatched ? q : {}) })
      .then((r) => { if (grid && grid.sec === sec) { grid.letters = mc(r).Directory || []; drawLetters(); } }).catch(() => {});
  }
  const tools = `<div class="tools">` +
    pickHtml("show", unwatched ? tr("Unwatched") : tr("All"), [{ v: "0", l: N_("All") }, { v: "1", l: N_("Unwatched") }], unwatched ? "1" : "0") +
    pickHtml("sort", tr("By {what}", { what: tr((SORTS.find((s) => s.v === sort) || SORTS[0]).l) }), SORTS, sort) +
    `<span class="count">${total}</span></div>`;
  const cells = new Array(total).fill('<div class="card ph"><div class="im"></div><div class="t">&nbsp;</div><div class="s"></div></div>');
  (first.Metadata || []).forEach((m, i) => { cells[i] = card(m); });
  return head + tools + (total ? `<div class="grid" id="grid">${cells.join("")}</div><div class="az" id="az"></div>` : stateHtml(`<b>${esc(tr("Nothing here"))}</b>`));
}
function drawLetters() {
  const az = $("az");
  if (!az || !grid || !grid.letters) return;
  let at = 0;
  az.innerHTML = grid.letters.map((d) => { const html = `<button data-idx="${at}">${esc(d.title)}</button>`; at += Number(d.size) || 0; return html; }).join("");
}
// The grid's cards load as they come into view (a library can hold thousands).
let gridTimer = null;
function gridVisible() {
  const g = $("grid");
  if (!g || !grid || !grid.total) return;
  const firstCell = g.firstElementChild;
  if (!firstCell) return;
  const cols = Math.max(1, getComputedStyle(g).gridTemplateColumns.split(" ").length);
  const rowH = firstCell.getBoundingClientRect().height + 22;
  const top = main.scrollTop - g.offsetTop, from = Math.max(0, Math.floor(top / rowH) - 2), to = Math.ceil((top + main.clientHeight) / rowH) + 3;
  const a = Math.floor(from * cols / PAGE), b = Math.floor(Math.min(grid.total - 1, to * cols) / PAGE);
  for (let p = a; p <= b; p++) loadGridPage(p);
}
async function loadGridPage(p) {
  const mine = grid;
  if (!mine || mine.loaded.has(p)) return;
  mine.loaded.add(p);
  try {
    const r = mc(await api(`/library/sections/${mine.sec.key}/all`, { ...mine.q, "X-Plex-Container-Start": p * PAGE, "X-Plex-Container-Size": PAGE }));
    const g = $("grid");
    if (grid !== mine || !g) return;
    (r.Metadata || []).forEach((m, i) => {
      const cell = g.children[p * PAGE + i];
      if (cell) cell.outerHTML = card(m);
    });
  } catch { mine.loaded.delete(p); }
}

// ---- an item's page ----------------------------------------------------------------------------
const tags = (list, n = 4) => (list || []).slice(0, n).map((t) => t.tag).filter(Boolean).join(", ");
async function itemPage(key) {
  const m = (mc(await api(`/library/metadata/${key}`, { includeOnDeck: 1 })).Metadata || [])[0];
  if (!m) return stateHtml(`<b>${esc(tr("Nothing here"))}</b>`);
  const ep = m.type === "episode", season = m.type === "season", show = m.type === "show";
  const [kids, related] = await Promise.all([
    show || season ? api(`/library/metadata/${key}/children`).then((r) => mc(r).Metadata || []).catch(() => []) : [],
    m.type === "movie" || show ? api(`/hubs/metadata/${key}/related`, { count: 12 }).then((r) => mc(r).Hub || []).catch(() => []) : [],
  ]);
  const art = img(m.art || m.grandparentArt || m.parentArt, 1600, 900);
  const poster = ep ? img(m.thumb, 760, 428) : img(m.thumb || m.parentThumb || m.grandparentThumb, 480, 720);
  const crumb = ep ? `<div class="crumb"><a data-go="#/item/${esc(m.grandparentRatingKey)}">${esc(m.grandparentTitle)}</a><span>›</span><a data-go="#/item/${esc(m.parentRatingKey)}">${esc(m.parentTitle || tr("Season {n}", { n: m.parentIndex }))}</a></div>`
    : season ? `<div class="crumb"><a data-go="#/item/${esc(m.parentRatingKey)}">${esc(m.parentTitle)}</a></div>` : "";
  const title = ep ? `${m.index != null ? `${tr("Episode {n}", { n: m.index })} · ` : ""}${m.title}` : m.title;
  const leaves = Number(m.leafCount) || 0, seen = Number(m.viewedLeafCount) || 0;
  const line = [
    m.year && !season ? esc(m.year) : "",
    m.duration && !show && !season ? esc(fmtDuration(m.duration)) : "",
    show && m.childCount ? esc(m.childCount === 1 ? tr("1 season") : tr("{n} seasons", { n: m.childCount })) : "",
    (show || season) && leaves ? esc(leaves === 1 ? tr("1 episode") : tr("{n} episodes", { n: leaves })) : "",
    m.contentRating ? `<span class="tag">${esc(m.contentRating)}</span>` : "",
    m.audienceRating || m.rating ? `<span class="star">★ ${esc(Number(m.audienceRating || m.rating).toFixed(1))}</span>` : "",
    (show || season) && leaves > seen ? esc(tr("{n} unwatched", { n: leaves - seen })) : "",
  ].filter(Boolean).map((x) => `<span>${x}</span>`).join("");
  const resume = !!m.viewOffset;
  const left = resume && m.duration ? fmtDuration(m.duration - m.viewOffset) : "";
  const acts = `<div class="acts"><button class="btn primary" data-playkey="${esc(m.ratingKey)}" data-type="${esc(m.type)}">${ICON.play}${esc(resume ? tr("Resume") : tr("Play"))}</button>` +
    (resume ? `<button class="btn" data-playkey="${esc(m.ratingKey)}" data-type="${esc(m.type)}" data-start="1">${esc(tr("Play from the Beginning"))}</button>` : "") +
    `<button class="btn" data-web="item" data-key="${esc(m.ratingKey)}" title="${esc(tr("Everything Plex offers for this: mark as watched, versions, edit…"))}">${esc(tr("More in Plex Web"))}</button>` +
    (left ? `<span class="left">${esc(tr("{time} left", { time: left }))}</span>` : "") + "</div>";
  const media = (m.Media || [])[0];
  const facts = [
    [tr("Director"), tags(m.Director, 3)], [tr("Writers"), tags(m.Writer, 3)], [tr("Genre"), tags(m.Genre, 5)], [tr("Studio"), m.studio || ""],
    [tr("Video"), media ? [media.videoResolution ? (/^\d+$/.test(media.videoResolution) ? `${media.videoResolution}p` : String(media.videoResolution).toUpperCase()) : "", ({ h264: "H.264", hevc: "HEVC" })[media.videoCodec] || (media.videoCodec || "").toUpperCase()].filter(Boolean).join(" · ") : ""],
    [tr("Audio"), media ? [({ dca: "DTS", eac3: "Dolby Digital+", ac3: "Dolby Digital", truehd: "Dolby TrueHD" })[media.audioCodec] || (media.audioCodec || "").toUpperCase(), media.audioChannels ? (media.audioChannels >= 8 ? "7.1" : media.audioChannels >= 6 ? "5.1" : media.audioChannels === 2 ? tr("Stereo") : `${media.audioChannels}`) : ""].filter(Boolean).join(" · ") : ""],
  ].filter(([, v]) => v).map(([k, v]) => `<b>${esc(k)}</b><span>${esc(v)}</span>`).join("");
  let below = "";
  if (show && kids.length) {
    below += `<section class="hub"><h2>${esc(tr("Seasons"))}</h2><div class="searchgrid">${kids.filter((k) => k.type === "season").map((k) => card({ ...k, parentTitle: k.title, title: leavesText(k) })).join("")}</div></section>`;
  }
  if (season && kids.length) {
    below += `<section class="hub"><h2>${esc(tr("Episodes"))}</h2><div class="eps">${kids.map((k) => `<div class="ep" data-key="${esc(k.ratingKey)}" data-type="episode">${card(k, { wide: true })}` +
      `<div class="tx"><b>${esc(`${k.index ?? ""}${k.index != null ? ". " : ""}${k.title || ""}`)}</b><div class="m">${esc([fmtDuration(k.duration), k.originallyAvailableAt || ""].filter(Boolean).join(" · "))}</div><p>${esc(k.summary || "")}</p></div></div>`).join("")}</div></section>`;
  }
  const roles = (m.Role || []).slice(0, 14);
  if (roles.length) {
    below += `<section class="hub cast"><h2>${esc(tr("Cast & Crew"))}</h2><div class="rowwrap"><button class="arrow l" data-scroll="-1" hidden>${ICON.back}</button><div class="row">` +
      roles.map((r) => `<div class="card"><div class="im"${bg(img(r.thumb, 240, 240))}></div><div class="t">${esc(r.tag)}</div><div class="s">${esc(r.role || "")}</div></div>`).join("") +
      `</div><button class="arrow r" data-scroll="1">${ICON.fwd}</button></div></section>`;
  }
  below += related.map((h) => hubHtml(h, { wide: false })).join("");
  return `<div class="hero"${bg(art)}></div><div class="item"><div class="detail"><div class="poster${ep ? " wide" : ""}"${bg(poster)}></div><div class="info">${crumb}` +
    `<h1>${esc(title)}</h1><div class="line">${line}</div>${acts}<div class="summary">${esc(m.summary || "")}</div>${facts ? `<div class="facts">${facts}</div>` : ""}</div></div>${below}</div>`;
}
const leavesText = (k) => { const n = Number(k.leafCount) || 0; return n === 1 ? tr("1 episode") : tr("{n} episodes", { n }); };

// ---- Search ------------------------------------------------------------------------------------
async function searchPage(text) {
  const hubs = mc(await api("/hubs/search", { query: text, limit: 30 })).Hub || [];
  const html = hubs.map((h) => {
    const items = (h.Metadata || []).filter((m) => m.ratingKey && VIDEO.has(m.type));
    return items.length ? `<section class="hub"><h2>${esc(h.title || "")} <small>${items.length}</small></h2><div class="searchgrid">${items.map((m) => card(m)).join("")}</div></section>` : "";
  }).join("");
  return `<h1 class="pt">${esc(tr("Results for “{text}”", { text }))}</h1>` + (html || stateHtml(`<b>${esc(tr("No results"))}</b>`));
}

// ---- the sidebar and the top bar ------------------------------------------------------------------
function drawSide() {
  const h = location.hash;
  const libs = myLibraries();
  const own = (s) => s.type === "movie" || s.type === "show";
  $("sideNav").innerHTML =
    `<button class="si${h.startsWith("#/home") || h === "" ? " on" : ""}" data-go="#/home"><span class="ic">${ICON.home}</span><span class="lb">${esc(tr("Home"))}</span></button>` +
    (libs.length ? `<div class="sh">${esc(tr("Libraries"))}</div>` : "") +
    libs.map((s) => {
      const icon = s.type === "show" ? ICON.show : s.type === "artist" ? ICON.music : s.type === "photo" ? ICON.photo : ICON.movie;
      return own(s)
        ? `<button class="si${h.startsWith(`#/lib/${s.key}/`) ? " on" : ""}" data-go="#/lib/${esc(s.key)}/${libChoice(s.key).tab === "all" ? "all" : "rec"}" title="${esc(s.title)}"><span class="ic">${icon}</span><span class="lb">${esc(s.title)}</span></button>`
        : `<button class="si" data-web="library" data-key="${esc(s.key)}" title="${esc(tr("Opens in the Plex Web page"))}"><span class="ic">${icon}</span><span class="lb">${esc(s.title)}</span>${ICON.out}</button>`;
    }).join("");
}
function drawTop() {
  const u = (S && S.user) || {};
  $("who").innerHTML = `<span>${esc(u.name || "")}</span><span class="av"${bg(u.thumb || "")}>${u.thumb ? "" : esc((u.name || "?").slice(0, 1).toUpperCase())}</span>`;
  const nav = window.navigation;
  $("navBack").disabled = nav ? !nav.canGoBack : false;
  $("navFwd").disabled = nav ? !nav.canGoForward : false;
}

// ---- routes ----------------------------------------------------------------------------------------
let shown = "";
async function route({ keepScroll = false } = {}) {
  const my = ++navToken;
  const hash = location.hash && location.hash !== "#" ? location.hash : "#/home";
  if (shown && shown !== hash) scrollAt.set(shown, main.scrollTop);
  const back = keepScroll ? main.scrollTop : scrollAt.get(hash) || 0;
  const parts = hash.slice(2).split("/");
  grid = null;
  drawSide(); drawTop();
  if (!keepScroll) main.innerHTML = loading();
  try {
    if (!S) await connect();
    if (my !== navToken) return;
    let html;
    if (parts[0] === "lib") {
      const tab = parts[2] === "all" ? "all" : "rec";
      saveLibChoice(parts[1], { tab });
      html = await libraryPage(parts[1], tab);
    } else if (parts[0] === "item") html = await itemPage(parts[1]);
    else if (parts[0] === "search") { const text = decodeURIComponent(parts.slice(1).join("/")); if ($("search").value !== text && document.activeElement !== $("search")) $("search").value = text; html = await searchPage(text); }
    else html = await homePage();
    if (my !== navToken) return;
    main.innerHTML = html;
    shown = hash;
    fitRows(); drawLetters(); drawSide(); drawTop();
    main.scrollTop = back;
    if (grid) gridVisible();
    $("searchClear").hidden = !$("search").value;
  } catch (err) {
    if (my !== navToken) return;
    const out = err && err.signedOut;
    main.innerHTML = stateHtml(`<b>${esc(out ? tr("You're signed out") : tr("Couldn't reach the server"))}</b>` +
      `<button class="btn primary" id="retry">${esc(tr("Try again"))}</button><button class="btn" data-web="home">${esc(tr("Open the Plex Web page"))}</button>`);
    shown = "";
  }
}
async function connect() {
  const s = await desktop.tvSession(false);
  if (!s || !s.ok) { const e = new Error("no session"); e.signedOut = !!(s && s.signedOut); throw e; }
  S = s;
  sections = (mc(await api("/library/sections")).Directory || []).filter((d) => ["movie", "show", "artist", "photo"].includes(d.type));
}

// ---- clicks, keys ------------------------------------------------------------------------------------
document.addEventListener("click", (e) => {
  const t = e.target;
  const pick = t.closest(".pick");
  for (const p of document.querySelectorAll(".pick.open")) if (p !== pick) p.classList.remove("open");
  if (pick) {
    const opt = t.closest(".list button");
    if (!opt) { pick.classList.toggle("open"); return; }
    pick.classList.remove("open");
    if (grid) { saveLibChoice(grid.sec.key, pick.dataset.pick === "sort" ? { sort: opt.dataset.v } : { unwatched: opt.dataset.v === "1" }); scrollAt.delete(location.hash); main.scrollTop = 0; route(); }
    return;
  }
  if (t.closest("#retry")) { S = null; route(); return; }
  const web = t.closest("[data-web]");
  if (web) { desktop.pcOpenWeb({ kind: web.dataset.web, key: web.dataset.key }); return; }
  const scroll = t.closest("[data-scroll]");
  if (scroll) { const row = scroll.parentNode.querySelector(".row"); row.scrollBy({ left: Number(scroll.dataset.scroll) * row.clientWidth * 0.85, behavior: "smooth" }); return; }
  const letter = t.closest("#az button");
  if (letter) { const cell = $("grid") && $("grid").children[Number(letter.dataset.idx)]; if (cell) { main.scrollTop = cell.offsetTop - 70; gridVisible(); } return; }
  const pk = t.closest("[data-playkey]");
  if (pk) { playKey(pk.dataset.playkey, pk.dataset.type, { fromStart: pk.dataset.start === "1" }); return; }
  const goTo = t.closest("[data-go]");
  if (goTo) { go(goTo.dataset.go); return; }
  const c = t.closest(".card[data-key], .ep[data-key]");
  if (c) {
    if (t.closest("[data-play]")) { playKey(c.dataset.key, c.dataset.type); return; }
    if (c.classList.contains("ep") || VIDEO.has(c.dataset.type)) go(`#/item/${c.dataset.key}`);
  }
});
main.addEventListener("scroll", () => { clearTimeout(gridTimer); gridTimer = setTimeout(gridVisible, 60); }, { passive: true });
addEventListener("resize", () => { fitRows(); gridVisible(); });
addEventListener("hashchange", () => route());
$("navBack").addEventListener("click", () => history.back());
$("navFwd").addEventListener("click", () => history.forward());
$("sideWeb").addEventListener("click", () => desktop.pcOpenWeb({ kind: "home" }));

let searchTimer = null;
$("search").addEventListener("input", () => {
  const text = $("search").value.trim();
  $("searchClear").hidden = !$("search").value;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    if (text.length >= 2) { const h = `#/search/${encodeURIComponent(text)}`; if (location.hash.startsWith("#/search/")) history.replaceState(null, "", h), route(); else location.hash = h; }
    else if (!text && location.hash.startsWith("#/search/")) history.back();
  }, 320);
});
$("searchClear").addEventListener("click", () => { $("search").value = ""; $("searchClear").hidden = true; $("search").focus(); if (location.hash.startsWith("#/search/")) history.back(); });
addEventListener("keydown", (e) => {
  const typing = document.activeElement === $("search");
  if (e.key === "Escape") {
    if (document.querySelector(".pick.open")) { for (const p of document.querySelectorAll(".pick.open")) p.classList.remove("open"); return; }
    if (typing) { $("search").blur(); main.focus(); return; }
  }
  if (typing) return;
  if (e.key === "/" || (e.ctrlKey && e.key.toLowerCase() === "f") || (e.ctrlKey && e.key.toLowerCase() === "k")) { e.preventDefault(); $("search").focus(); $("search").select(); }
  else if (e.key === "Backspace") { e.preventDefault(); history.back(); }
  else if (e.key === "Home") main.scrollTop = 0;
  else if (e.key === "End") main.scrollTop = main.scrollHeight;
  else if (e.key === "PageDown" || e.key === " ") { e.preventDefault(); main.scrollBy({ top: main.clientHeight * 0.85 }); }
  else if (e.key === "PageUp") main.scrollBy({ top: -main.clientHeight * 0.85 });
});
addEventListener("contextmenu", (e) => { if (e.target !== $("search")) e.preventDefault(); });

// ---- from the app ----------------------------------------------------------------------------------
desktop.onPc("pc:refresh", () => { S = null; scrollAt.clear(); route(); });                 // signed in again / another user
desktop.onPc("pc:shown", async () => {
  const s = await desktop.tvSession(false).catch(() => null);
  if (!S || !s || !s.ok || s.token !== S.token) { S = null; scrollAt.clear(); route(); } else route({ keepScroll: true });
});
// Back / Forward from the title bar, Alt+← / →, the mouse's side buttons (all through the app)
desktop.onPc("pc:nav", (dir) => { if (dir < 0) history.back(); else history.forward(); });
desktop.onPc("pc:go", (hash) => { if (typeof hash === "string") { scrollAt.delete(hash); go(hash); main.scrollTop = 0; } });
desktop.onPc("pc:player-closed", () => route({ keepScroll: true }));   // (where it got to, what's watched now)
desktop.onPc("pc:play-failed", () => toast(tr("The built-in player couldn't play this")));

$("navBack").innerHTML = ICON.back; $("navFwd").innerHTML = ICON.fwd;
document.querySelector("#searchBox .ic").innerHTML = ICON.search;
document.querySelector("#sideWeb .ic").innerHTML = ICON.web;
route();
