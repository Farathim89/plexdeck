// SPDX-License-Identifier: GPL-3.0-or-later
// PlexDeck's own questions and messages: a dark card in the middle of PlexDeck's window (the
// rest dimmed) instead of Windows' grey message boxes. A see-through window over all of
// PlexDeck's window draws it (dialog.html); being a window of its own, it also sits above
// the native player's video.
//
// A card: { icon: "update" | "info" | "warn" | "question" | "ok", title, detail, notes (a
//   longer text in a box that scrolls: a release's "what's new"), progress (0–100), busy (a
//   spinner), buttons: [{ id, label, primary }], cancel: the id Esc gives (none = Esc does nothing) }
// show(card) ends with the id of the button picked. While it shows: patch({ … }) changes
// it (a download's progress), end(value) ends it from here (to show its next step).
const { BrowserWindow, dialog, ipcMain } = require("electron");
const path = require("path");

let d = null;
let popup = null, ready = false;
let showing = null;      // { card, resolve, shown }
const queue = [];        // cards waiting for the one that shows
let fallback = null;
let follow = false;

const bounds = () => { try { return d.bounds(); } catch { return null; } };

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
  mine.webContents.on("did-finish-load", () => { if (popup !== mine) return; ready = true; draw(); });
  mine.on("closed", () => { if (popup === mine) { popup = null; ready = false; finish(showing && showing.card.cancel != null ? showing.card.cancel : null); } });
  mine.loadFile(path.join(__dirname, "dialog.html"));
  // (PlexDeck's window moved or changed size under a card: the dimming follows)
  if (!follow) {
    follow = true;
    const place = () => { const b = bounds(); if (b && showing && popup && !popup.isDestroyed() && popup.isVisible()) popup.setBounds(b); };
    for (const ev of ["move", "resize", "maximize", "unmaximize", "enter-full-screen", "leave-full-screen", "restore"]) d.win().on(ev, place);
  }
}
function draw() {
  if (!showing || !ready || !popup || popup.isDestroyed()) return;
  clearTimeout(fallback);
  const b = bounds();
  if (b) popup.setBounds(b);
  popup.webContents.send("dialog:show", { card: showing.card, theme: d.theme() });
  if (!popup.isVisible()) popup.show();
  popup.focus();
  showing.shown = true;
}
// Windows' own message box instead, if ours can't be drawn (its page didn't load)
function toNative(s) {
  const c = s.card, btns = (c.buttons && c.buttons.length ? c.buttons : [{ id: "ok", label: "OK" }]);
  const cancelAt = btns.findIndex((x) => x.id === c.cancel);
  dialog.showMessageBox(d.win(), {
    type: c.icon === "warn" ? "warning" : c.icon === "question" ? "question" : "info", title: "PlexDeck", message: String(c.title || ""),
    detail: [c.detail, c.notes].filter(Boolean).join("\n\n"), buttons: btns.map((x) => x.label),
    defaultId: Math.max(0, btns.findIndex((x) => x.primary)), cancelId: cancelAt >= 0 ? cancelAt : btns.length - 1,
  }).then(({ response }) => { if (showing === s) finish(btns[response] ? btns[response].id : null); }).catch(() => { if (showing === s) finish(null); });
}
function next() {
  if (showing || !queue.length) return;
  showing = queue.shift();
  ensure();
  if (ready) return draw();
  const s = showing;
  fallback = setTimeout(() => { if (showing === s && !s.shown) toNative(s); }, 1500);
}
function finish(value) {
  clearTimeout(fallback);
  const s = showing;
  if (!s) return;
  showing = null;
  if (!queue.length && popup && !popup.isDestroyed() && popup.isVisible()) {
    const had = popup.isFocused();
    popup.hide();
    popup.webContents.send("dialog:clear");   // (the next card mustn't flash this one first)
    if (had && d.win() && !d.win().isDestroyed() && d.win().isVisible()) d.win().focus();
  }
  s.resolve(value);
  setImmediate(next);
}

function show(card) {
  return new Promise((resolve) => {
    if (!d || !d.win() || d.win().isDestroyed()) return resolve(card && card.cancel != null ? card.cancel : null);
    queue.push({ card: { ...card }, resolve, shown: false });
    next();
  });
}
// Changes the card that shows (only one that has `key`, when a key is given: not somebody else's)
function patch(change, key) {
  if (!showing || (key && showing.card.key !== key)) return false;
  Object.assign(showing.card, change);
  if (showing.shown && popup && !popup.isDestroyed()) popup.webContents.send("dialog:patch", change);
  return true;
}
function end(value, key) {
  if (!showing || (key && showing.card.key !== key)) return false;
  finish(value);
  return true;
}
// Like dialog.showMessageBox(win, { type, title, message, detail, buttons, defaultId, cancelId })
async function box(o = {}) {
  const labels = o.buttons && o.buttons.length ? o.buttons : ["OK"];
  const cancelId = o.cancelId != null ? o.cancelId : labels.length - 1;
  const def = o.defaultId != null ? o.defaultId : 0;
  const pick = await show({
    icon: o.type === "warning" || o.type === "error" ? "warn" : o.type === "question" ? "question" : "info",
    title: o.message || o.title || "", detail: o.detail || "",
    buttons: labels.map((label, i) => ({ id: String(i), label, primary: i === def })), cancel: String(cancelId),
  });
  return { response: pick == null ? cancelId : Number(pick) };
}

function init(deps) {
  d = deps;
  ipcMain.on("dialog:pick", (e, id) => {
    if (!popup || popup.isDestroyed() || e.sender !== popup.webContents || !showing) return;
    const c = showing.card;
    if (id === null) { if (c.cancel != null) finish(c.cancel); return; }   // Esc
    if ((c.buttons || []).some((b) => b.id === id)) finish(id);
  });
}

module.exports = { init, show, patch, end, box, isOpen: () => !!showing, showingKey: () => (showing ? showing.card.key || null : null) };
