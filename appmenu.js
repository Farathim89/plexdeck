// SPDX-License-Identifier: GPL-3.0-or-later
// PlexDeck's own menus: the title bar's App / Edit / View / … open as dark, rounded menus like
// the rest of the app, instead of Windows' plain ones. A see-through window over PlexDeck's
// content (under the title bar, so its buttons still take the mouse) draws them (menu.html);
// being a window of its own, it also sits above the native player's video. It closes when it
// loses the focus, on Esc, on a click beside the menu and after a pick; switches and choices
// stay open, like TV mode's Settings.
//
// A menu is a list of items like Electron's own menu templates:
//   { label, click, accelerator, enabled, type: "checkbox" | "radio" | "separator" | "header",
//     checked, submenu: [...], value: "shown on the right", close: true (a switch / choice that
//     closes the menu), ref: "name" (for setValue), onOpen: () => {} (its sub-menu was opened) }
const { BrowserWindow, Menu, ipcMain } = require("electron");
const path = require("path");

let d = null;
let popup = null, ready = false;
let handlers = new Map(), refs = new Map(), opens = new Map(), nextId = 0;
let pending = null;      // what to show once the page is there
let finish = null;       // ends the open() that is showing
let fallback = null;

function serialize(items) {
  const out = [];
  for (const it of items || []) {
    if (!it || it.visible === false) continue;
    if (it.type === "separator") { out.push({ type: "separator" }); continue; }
    const row = {
      id: String(++nextId), label: String(it.label || ""), type: it.type || "normal", checked: !!it.checked,
      enabled: it.enabled !== false && it.type !== "header", value: it.value == null ? "" : String(it.value),
      accel: it.accelerator ? String(it.accelerator).replace(/\+/g, " + ").replace("CommandOrControl", "Ctrl") : "",
      close: !!it.close,
    };
    if (it.click) handlers.set(row.id, it.click);
    if (it.ref) refs.set(it.ref, row.id);
    if (it.onOpen) opens.set(row.id, it.onOpen);
    if (it.submenu) row.submenu = serialize(it.submenu);
    out.push(row);
  }
  return out;
}

// Windows' own menu instead, if ours can't be drawn (its page didn't load)
function toNative(items) {
  return (items || []).filter((it) => it && it.visible !== false).map((it) => {
    if (it.type === "separator") return { type: "separator" };
    const row = { label: it.value ? `${it.label}:  ${it.value}` : String(it.label || ""), enabled: it.enabled !== false && it.type !== "header" };
    if (it.accelerator) Object.assign(row, { accelerator: it.accelerator, registerAccelerator: false });
    if (it.type === "checkbox" || it.type === "radio") Object.assign(row, { type: it.type, checked: !!it.checked });
    if (it.click) row.click = (item) => it.click({ checked: item.checked });
    if (it.submenu) row.submenu = toNative(it.submenu);
    return row;
  });
}

function ensure() {
  if (popup && !popup.isDestroyed()) return;
  ready = false;
  popup = new BrowserWindow({
    parent: d.win(), frame: false, transparent: true, backgroundColor: "#00000000", show: false, skipTaskbar: true,
    resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false, hasShadow: false,
    webPreferences: { preload: d.preload, contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  const mine = popup;
  mine.webContents.on("will-navigate", (e) => e.preventDefault());
  mine.webContents.on("did-finish-load", () => { if (popup !== mine) return; ready = true; if (pending) show(); });
  mine.on("blur", () => { if (popup === mine) close(); });
  mine.on("closed", () => { if (popup === mine) { popup = null; ready = false; done(); } });
  mine.loadFile(path.join(__dirname, "menu.html"));
}
function show() {
  const m = pending;
  pending = null;
  clearTimeout(fallback);
  if (!m || !popup || popup.isDestroyed()) return;
  popup.setBounds(m.bounds);
  popup.webContents.send("menu:show", { items: m.items, x: m.x, theme: d.theme() });
  if (!popup.isVisible()) popup.show();
  popup.focus();
}
function done() {
  clearTimeout(fallback);
  const f = finish;
  finish = null;
  pending = null;
  if (f) f();
}
function close() {
  if (popup && !popup.isDestroyed() && popup.isVisible()) {
    const had = popup.isFocused();
    popup.hide();
    popup.webContents.send("menu:clear");   // (the next menu mustn't flash this one first)
    // (back to PlexDeck — unless you went to another program, which closed the menu)
    if (had && d.win() && !d.win().isDestroyed()) d.win().focus();
    else d.closed();   // (the title bar dims now, as for any other program in front)
  }
  done();
}

// Show a menu with its left edge at x (in the title bar's own pixels); ends when it closes.
function open(template, x) {
  return new Promise((resolve) => {
    done();   // (another menu was showing: that one ends, its window stays for this one)
    handlers = new Map(); refs = new Map(); opens = new Map(); nextId = 0;
    const b = d.bounds();
    if (!b || b.width < 60 || b.height < 60) return resolve();
    finish = resolve;
    pending = { items: serialize(template), x: Math.max(0, Math.round(x)), bounds: b };
    ensure();
    if (ready) return show();
    fallback = setTimeout(() => {
      if (!pending) return;
      pending = null;
      Menu.buildFromTemplate(toNative(template)).popup({ window: d.win(), x: Math.round(x), y: d.titleHeight(), callback: () => done() });
    }, 1500);
  });
}
// The text on the right of a row that is showing (its ref), e.g. once the speakers are known
function setValue(ref, value) {
  const id = refs.get(ref);
  if (id && popup && !popup.isDestroyed() && popup.isVisible()) popup.webContents.send("menu:value", { id, value: String(value == null ? "" : value) });
}

function init(deps) {
  d = deps;
  const mine = (e) => !!popup && !popup.isDestroyed() && e.sender === popup.webContents;
  ipcMain.on("menu:pick", (e, { id, checked, stay } = {}) => {
    if (!mine(e) || !finish) return;
    const click = handlers.get(String(id));
    if (!click) return;
    if (!stay) close();
    // (after the menu is gone: a question the pick asks mustn't open under it)
    setImmediate(() => { try { click({ checked: checked === true }); } catch (err) { console.error("menu:", err && err.message); } });
  });
  ipcMain.on("menu:open", (e, id) => { if (mine(e) && finish && opens.has(String(id))) { try { opens.get(String(id))(); } catch {} } });
  ipcMain.on("menu:close", (e) => { if (mine(e)) close(); });
}

module.exports = { init, open, close, setValue, isOpen: () => !!finish };
