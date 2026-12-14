// SPDX-License-Identifier: GPL-3.0-or-later
// PlexDeck's own questions and messages, drawn here (see appdialog.js).
// Keys: Enter picks the button that has the focus (the main one at first), ← → / Tab move,
// Esc is the card's "cancel" button (a card without one stays).
const desktop = window.ppDesktop;
const $ = (id) => document.getElementById(id);
let card = null;

const ICONS = {
  update: '<svg viewBox="0 0 24 24"><path d="M20 11a8 8 0 0 0-14.3-4.4L4 8.5"/><path d="M4 4v4.5h4.5"/><path d="M4 13a8 8 0 0 0 14.3 4.4l1.7-1.9"/><path d="M20 20v-4.5h-4.5"/></svg>',
  info: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 11v6"/><path d="M12 7.5v.01"/></svg>',
  question: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.6 2.2c-.7.4-1.1 1-1.1 1.8"/><path d="M12 17v.01"/></svg>',
  warn: '<svg viewBox="0 0 24 24"><path d="M12 3.5 2.5 20h19z"/><path d="M12 10v4.5"/><path d="M12 17.2v.01"/></svg>',
  ok: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="m8 12.5 3 3 5-6"/></svg>',
  busy: '<svg viewBox="0 0 24 24"><path d="M12 3a9 9 0 1 0 9 9"/></svg>',
};

// A release's notes (GitHub's Markdown) as plain lines: headings, bullets, paragraphs.
function drawNotes(text) {
  const box = $("notes");
  box.textContent = "";
  const plain = (s) => s.replace(/\*\*([^*]+)\*\*/g, "$1").replace(/`([^`]+)`/g, "$1").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").trim();
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const el = document.createElement("div");
    const h = /^#{1,6}\s+(.*)$/.exec(line), li = /^[-*•]\s+(.*)$/.exec(line);
    el.className = h ? "h" : li ? "li" : "p";
    el.textContent = plain(h ? h[1] : li ? li[1] : line);
    if (el.textContent) box.appendChild(el);
  }
  box.hidden = !box.children.length;
  box.scrollTop = 0;
}
function drawProgress() {
  const on = typeof card.progress === "number";
  $("prog").hidden = !on;
  if (!on) return;
  const p = Math.max(0, Math.min(100, Math.round(card.progress)));
  $("fill").style.width = `${p}%`;
  $("pct").textContent = `${p} %`;
}
function drawButtons() {
  const box = $("buttons");
  box.textContent = "";
  for (const b of card.buttons || []) {
    const el = document.createElement("button");
    el.textContent = b.label;
    if (b.primary) el.className = "primary";
    el.addEventListener("click", () => desktop.dialogPick(b.id));
    box.appendChild(el);
  }
  const first = box.querySelector(".primary") || box.querySelector("button");
  if (first) first.focus();
}
function draw(what = {}) {
  if (!card) return;
  if ("icon" in what || "busy" in what) {
    const name = card.busy ? "busy" : ICONS[card.icon] ? card.icon : "info";
    $("icon").className = (card.icon === "warn" && !card.busy ? "warn" : "") + (card.busy ? " busy" : "");
    $("icon").innerHTML = ICONS[name];
  }
  if ("title" in what) $("title").textContent = card.title || "";
  if ("detail" in what) $("detail").textContent = card.detail || "";
  if ("notes" in what) drawNotes(card.notes);
  if ("progress" in what) drawProgress();
  if ("buttons" in what) drawButtons();
}

desktop.onDialog(({ card: c, theme }) => {
  card = c || {};
  if (theme) {
    const s = document.documentElement.style;
    if (theme.accent) s.setProperty("--accent", theme.accent);
    if (theme.panel) s.setProperty("--panel", theme.panel);
  }
  draw({ icon: 1, title: 1, detail: 1, notes: 1, progress: 1, buttons: 1 });
  // (start its little animation again for each card)
  $("shade").hidden = true;
  void $("shade").offsetWidth;
  $("shade").hidden = false;
  const b = $("buttons");
  (b.querySelector(".primary") || b.querySelector("button") || document.body).focus();
});
desktop.onDialogPatch((change) => {
  if (!card) return;
  Object.assign(card, change);
  draw(change);
});
desktop.onDialogClear(() => { card = null; $("shade").hidden = true; });

window.addEventListener("keydown", (e) => {
  if (!card) return;
  const list = [...$("buttons").children];
  const at = list.indexOf(document.activeElement);
  if (e.key === "Escape") { e.preventDefault(); desktop.dialogPick(null); }
  else if (e.key === "ArrowRight" || e.key === "ArrowDown") { e.preventDefault(); if (list.length) list[(at + 1) % list.length].focus(); }
  else if (e.key === "ArrowLeft" || e.key === "ArrowUp") { e.preventDefault(); if (list.length) list[(at - 1 + list.length) % list.length].focus(); }
  else if (e.key === "Enter" && at < 0 && list.length) { e.preventDefault(); (list.find((x) => x.classList.contains("primary")) || list[0]).click(); }
});
window.addEventListener("contextmenu", (e) => e.preventDefault());
