// SPDX-License-Identifier: GPL-3.0-or-later
// PlexDeck's own menus, drawn here (see appmenu.js): a panel per open level, sub-menus beside
// their row. Mouse: hover opens a sub-menu, a click picks; a click beside the menus closes them.
// Keys: ↑ ↓ move, → / Enter open or pick, ← / Esc back, Esc on the first level closes.
const desktop = window.ppDesktop;
const root = document.getElementById("menus");
let levels = [];        // [{ items, el, sel, from }] — from = the row (of the level before) it belongs to
let hoverTimer = null;

const rowsOf = (lv) => [...lv.el.children].filter((x) => x.classList.contains("mi"));
const usable = (it) => it && it.type !== "separator" && it.type !== "header" && it.enabled;

function closeFrom(n) {
  while (levels.length > n) {
    const lv = levels.pop();
    lv.el.remove();
    if (lv.from) lv.from.classList.remove("open");
  }
}
function select(lv, i) {
  lv.sel = i;
  rowsOf(lv).forEach((el) => el.classList.toggle("sel", Number(el.dataset.i) === i));
}
function place(el, at) {
  const W = innerWidth, H = innerHeight, pad = 6;
  el.style.maxHeight = `${Math.max(80, H - pad * 2)}px`;
  const w = el.offsetWidth, h = el.offsetHeight;
  let left = at.left, top = at.top;
  if (at.beside) {   // a sub-menu: right of its menu, or left of it when there's no room
    left = at.beside.right - 4;
    if (left + w > W - pad) left = at.beside.left - w + 4;
  }
  left = Math.max(pad, Math.min(left, W - w - pad));
  top = Math.max(pad, Math.min(top, H - h - pad));
  el.style.left = `${Math.round(left)}px`;
  el.style.top = `${Math.round(top)}px`;
}
function openLevel(items, at, from) {
  const el = document.createElement("div");
  // (no ticks or dots in this one: no empty column for them)
  el.className = `menu${items.some((it) => it.type === "checkbox" || it.type === "radio") ? "" : " plain"}`;
  el.setAttribute("role", "menu");
  const lv = { items, el, sel: -1, from };
  items.forEach((it, i) => {
    if (it.type === "separator") { const s = document.createElement("div"); s.className = "sep"; el.append(s); return; }
    if (it.type === "header") { const h = document.createElement("div"); h.className = "head"; h.textContent = it.label; el.append(h); return; }
    const row = document.createElement("div");
    const info = !it.enabled && !!it.value;   // (a fact, like the speakers found: not greyed out)
    row.className = `mi${it.type === "checkbox" ? " check" : it.type === "radio" ? " radio" : ""}${it.checked ? " on" : ""}${it.enabled ? "" : info ? " info" : " off"}`;
    row.dataset.i = String(i);
    row.dataset.id = it.id;
    row.setAttribute("role", it.type === "checkbox" ? "menuitemcheckbox" : it.type === "radio" ? "menuitemradio" : "menuitem");
    const chk = document.createElement("span"); chk.className = "chk";
    const l = document.createElement("span"); l.className = "l"; l.textContent = it.label;
    const r = document.createElement("span"); r.className = "r"; r.textContent = it.value || it.accel || "";
    row.append(chk, l, r);
    if (it.submenu) { const a = document.createElement("span"); a.className = "arrow"; row.append(a); }
    row.addEventListener("mouseenter", () => hover(lv, i, row));
    row.addEventListener("click", (e) => { e.stopPropagation(); activate(lv, i, row); });
    el.append(row);
  });
  el.addEventListener("click", (e) => e.stopPropagation());   // (a click on a line or a heading isn't "beside the menu")
  root.append(el);
  levels.push(lv);
  place(el, at);
  if (from) from.classList.add("open");
  return lv;
}
function openSub(lv, i, row) {
  const it = lv.items[i];
  const n = levels.indexOf(lv);
  if (levels[n + 1] && levels[n + 1].from === row) return levels[n + 1];
  closeFrom(n + 1);
  const r = row.getBoundingClientRect(), m = lv.el.getBoundingClientRect();
  const sub = openLevel(it.submenu, { top: r.top - 7, beside: m }, row);
  desktop.menuOpened(it.id);
  return sub;
}
function hover(lv, i, row) {
  const it = lv.items[i];
  if (!usable(it)) return;
  select(lv, i);
  clearTimeout(hoverTimer);
  const n = levels.indexOf(lv);
  // (the deeper menu loses its white pill while you're back on this one)
  if (levels[n + 1]) select(levels[n + 1], -1);
  hoverTimer = setTimeout(() => { if (it.submenu) openSub(lv, i, row); else closeFrom(n + 1); }, it.submenu ? 130 : 260);
}
function activate(lv, i, row) {
  const it = lv.items[i];
  if (!usable(it)) return;
  clearTimeout(hoverTimer);
  select(lv, i);
  if (it.submenu) { openSub(lv, i, row); return; }
  if (it.type === "checkbox") {
    it.checked = !it.checked;
    row.classList.toggle("on", it.checked);
    desktop.menuPick(it.id, it.checked, !it.close);
    return;
  }
  if (it.type === "radio") {
    // the chosen one of its group (the radio rows next to each other), and its name on the row it came from
    let a = i, b = i;
    while (a > 0 && lv.items[a - 1].type === "radio") a--;
    while (b < lv.items.length - 1 && lv.items[b + 1].type === "radio") b++;
    for (let k = a; k <= b; k++) lv.items[k].checked = k === i;
    rowsOf(lv).forEach((el) => { const k = Number(el.dataset.i); if (k >= a && k <= b) el.classList.toggle("on", k === i); });
    if (lv.from) { const r = lv.from.querySelector(".r"); if (r) r.textContent = it.label; }
    desktop.menuPick(it.id, true, !it.close);
    return;
  }
  desktop.menuPick(it.id, undefined, false);
}

// ---- keys
function move(lv, dir) {
  const n = lv.items.length;
  let i = lv.sel;
  for (let k = 0; k < n; k++) {
    i = (i + dir + n) % n;
    if (usable(lv.items[i])) break;
  }
  if (!usable(lv.items[i])) return;
  select(lv, i);
  const row = rowsOf(lv).find((el) => Number(el.dataset.i) === i);
  if (row) row.scrollIntoView({ block: "nearest" });
}
addEventListener("keydown", (e) => {
  const lv = levels[levels.length - 1];
  if (!lv) return;
  const row = () => rowsOf(lv).find((el) => Number(el.dataset.i) === lv.sel);
  if (e.key === "ArrowDown") move(lv, 1);
  else if (e.key === "ArrowUp") move(lv, -1);
  else if (e.key === "Home") { lv.sel = -1; move(lv, 1); }
  else if (e.key === "End") { lv.sel = 0; move(lv, -1); }
  else if (e.key === "ArrowRight" || e.key === "Enter" || e.key === " ") {
    const it = lv.items[lv.sel];
    if (!usable(it)) { if (e.key !== "ArrowRight") return; move(lv, 1); return; }
    if (it.submenu) { const sub = openSub(lv, lv.sel, row()); move(sub, 1); }
    else if (e.key !== "ArrowRight") activate(lv, lv.sel, row());
  } else if (e.key === "ArrowLeft" || e.key === "Escape" || e.key === "Backspace") {
    if (levels.length > 1) closeFrom(levels.length - 1);
    else if (e.key !== "ArrowLeft") desktop.menuClose();
  } else return;
  e.preventDefault();
});

// a click beside the menus (the see-through rest of the window), or the right button anywhere
root.addEventListener("click", () => desktop.menuClose());
addEventListener("contextmenu", (e) => { e.preventDefault(); desktop.menuClose(); });

desktop.onMenu(({ items, x, theme }) => {
  clearTimeout(hoverTimer);
  closeFrom(0);
  const st = document.documentElement.style;
  if (theme) { st.setProperty("--fg", theme.fg); st.setProperty("--accent", theme.accent); st.setProperty("--panel", theme.panel); }
  openLevel(items, { left: x, top: 2 }, null);
});
desktop.onMenuClear(() => { clearTimeout(hoverTimer); closeFrom(0); });
desktop.onMenuValue(({ id, value }) => {
  for (const lv of levels) {
    const it = lv.items.find((x) => x.id === id);
    if (!it) continue;
    it.value = value;
    const row = rowsOf(lv).find((el) => el.dataset.id === id);
    if (row) { row.querySelector(".r").textContent = value; if (!it.enabled && value) { row.classList.remove("off"); row.classList.add("info"); } }
  }
});
