// SPDX-License-Identifier: GPL-3.0-or-later
// Custom title bar: page title, focus dimming, back/forward, menus and the settings gear.
const desktop = window.ppDesktop;
const titleEl = document.getElementById("title");

const setTitle = (t) => { titleEl.textContent = t || "PlexDeck"; };
desktop.getTitle().then(setTitle);
desktop.onTitle(setTitle);
desktop.onFocus((focused) => document.body.classList.toggle("blurred", !focused));

document.getElementById("back").addEventListener("click", () => desktop.nav(-1));
document.getElementById("forward").addEventListener("click", () => desktop.nav(1));
document.getElementById("settings").addEventListener("click", () => desktop.toggleSettings());

// Each menu button opens its menu just below itself (PlexDeck's own menus, see appmenu.js).
// Like any menu bar: with one open, moving to another button opens that one; a click on the
// open one's button closes it (the click itself already closed it: don't open it again).
const menuButtons = [...document.querySelectorAll(".menus button")];
let openBtn = null, closedBtn = null, closedAt = 0;
async function showMenu(btn) {
  const r = btn.getBoundingClientRect();
  openBtn = btn;
  menuButtons.forEach((b) => b.classList.toggle("open", b === btn));
  try {
    await desktop.showMenu(Number(btn.dataset.menu), r.left, r.bottom);
  } finally {
    btn.classList.remove("open");
    if (openBtn === btn) { openBtn = null; closedBtn = btn; closedAt = Date.now(); }
  }
}
menuButtons.forEach((btn) => {
  btn.addEventListener("click", () => {
    if (openBtn === btn) return desktop.closeMenu();
    if (closedBtn === btn && Date.now() - closedAt < 350) return;
    showMenu(btn);
  });
  btn.addEventListener("mouseenter", () => { if (openBtn && openBtn !== btn) showMenu(btn); });
});

// PC | TV switch.
const modeButtons = document.querySelectorAll(".mode");
function showMode(m) { modeButtons.forEach((b) => b.classList.toggle("on", b.dataset.mode === m)); }
modeButtons.forEach((b) => b.addEventListener("click", () => desktop.setMode(b.dataset.mode)));
desktop.onMode(showMode);
showMode("pc");

// Auto: switch mode by itself (same setting as in PlexDeck settings).
const autoBtn = document.getElementById("autoMode");
function showAuto(s) {
  if (!s) return;
  const on = s.autoMode !== false;
  autoBtn.classList.toggle("on", on);
  autoBtn.setAttribute("aria-checked", String(on));
}
autoBtn.addEventListener("click", () => desktop.setSetting("autoMode", !autoBtn.classList.contains("on")));
desktop.getSettings().then(showAuto);
desktop.onSettings(showAuto);

// "Update x.y.z" pill: shown when GitHub has a newer PlexDeck.
const updateBtn = document.getElementById("update");
desktop.onUpdate((u) => {
  updateBtn.classList.toggle("hidden", !u);
  if (u) { updateBtn.textContent = u.label; updateBtn.title = u.tip || ""; }
});
updateBtn.addEventListener("click", () => desktop.openUpdate());

// "Sign in with your browser" pill: shown while Plex isn't signed in.
const signBtn = document.getElementById("signin");
desktop.onSignIn((u) => {
  signBtn.classList.toggle("hidden", !u);
  if (u) { signBtn.textContent = u.label; signBtn.title = u.tip || ""; }
});
signBtn.addEventListener("click", () => desktop.browserSignIn());
