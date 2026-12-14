// SPDX-License-Identifier: GPL-3.0-or-later
// One-time import of the settings from the older PlexPlayer (the Python/VLC
// version, ~/.plexplayer/config.json), so your extras carry straight over.
// Settings Plex Web has natively (quality, subtitles, audio language, auto-play
// next, library order, Home rows) live in Plex's own settings instead.

const fs = require("fs");
const os = require("os");
const path = require("path");

const OLD_CONFIG = path.join(os.homedir(), ".plexplayer", "config.json");

const DEFAULTS = {
  // "app" = app.plex.tv (everything Plex has); "server" = your server's own /web
  source: "app",
  serverUrl: "",
  autoSkipIntro: false,
  skipIntroDelay: 5,
  autoSkipCredits: false,
  skipCreditsDelay: 5,
  autoPlay: true,            // play the next episode by itself (Up Next)
  autoPlayCountdown: 10,     // …after this many seconds
  upNextAt: "credits",       // Up Next: at the final credits (like Plex) or "end" (scenes after the credits)
  specialsInOrder: true,     // Up Next plays a special where it aired (by its air date), like Plex
  passoutHours: 0,           // no button for this many hours → Up Next waits for OK (0 = off)
  rewindOnResume: 0,         // resume this many seconds earlier
  jumpBack: 10,              // player: ← / L2 jumps back this many seconds
  jumpForward: 30,           // player: → / R2 jumps forward this many seconds
  textSize: 1,
  fontFamily: "",            // "" = Plex's own font
  plexColours: true,         // ignore a Windows contrast theme (keeps sliders visible)
  keyboardNav: true,         // arrow keys move an orange focus ring between items
  controller: true,          // PS4/PS5/Xbox pads drive the same navigation
  startMaximized: true,
  theme: "plex",             // see THEMES in main.js
  minimizeToTray: false,     // minimise hides to the tray (no taskbar button) instead of the taskbar; ✕ quits
  startWithWindows: false,   // starts hidden in the tray when you sign in to Windows
  startMode: "last",         // "last" | "pc" | "tv"
  autoMode: true,            // a controller → TV mode by itself
  tvKeys: {},                // TV mode's key bindings you changed: { action: [keys] } (tv.js KEY_ACTIONS)
  heroTitle: "logo",        // TV mode titles: "logo" (Plex's logo artwork) or "text"
  askUserAtStart: true,      // TV mode starts on "Who's watching?" when you have Plex Home users (like Plex)
  pcInterface: "own",        // PC mode shows: "own" = PlexDeck's own pages (pc.html), "web" = the Plex Web page
  pcPlayerEngine: "mpv",     // PC mode: "mpv" hands your server's videos to the native player, "plex" keeps Plex's player
  playerEngine: "mpv",       // TV mode: "mpv" (native, plays everything) or "builtin"
  // Native player: picture & sound
  hdr: true,                 // send HDR to HDR screens (Windows HDR on)
  passthrough: "off",        // "off" | "dolby-dts" | "all" — surround straight to your receiver
  audioChannels: "auto",     // "auto" (Windows' speaker setup) | "stereo" | "5.1" | "7.1" (exclusive mode)
  matchRefresh: false,       // switch the screen's refresh rate to the video's
  videoNativeRes: false,     // play at the screen's full resolution (a 4K TV the PC runs at 1080p)
  autoHdr: false,            // Windows HDR on while an HDR video plays
  rtxUpscale: false,         // NVIDIA RTX Video Super Resolution for videos smaller than the screen
  rtxHdr: false,             // NVIDIA RTX Video HDR: SDR videos as HDR (with Windows HDR on)
  defaultVolume: 100,
  hwDecode: "auto",          // "auto" | "off" | "d3d11"
  playerDim: 0,              // how much darker videos are, % (the controls stay bright), like the screensaver's Dim
  // Subtitles (text subtitles like SRT; styled ASS subtitles keep their own look)
  subSize: "Normal",         // Small | Normal | Large | Huge
  subColor: "White",         // White | Yellow | Cyan | Green | Gray
  subPosition: "Bottom",     // Bottom | Raised
  subBackground: false,      // dark box behind the text
  // Languages (native player)
  preferredAudioLang: "Any",
  autoSubtitles: false,
  preferredSubtitleLang: "English",
  preferNonSdh: false,
  // TV mode extras
  tvTextSize: 1,             // TV mode's interface size: 0.85 … 1.5 (everything grows, like a TV's display size)
  tvFontSize: 1,             // TV mode's text size: 0.85 … 1.5 (only the letters)
  tvCardSize: 1,             // TV mode's card size: 0.8 … 1.3 (only the cards in rows and grids)
  themeMusic: true,          // a show's theme tune plays quietly on its page
  themeVolume: 30,           // …this loud: 15 Quiet · 30 Medium · 50 High · 80 Loud (% of PlexDeck's sound)
  screensaver: 5,            // minutes idle before the artwork screensaver (0 = off)
  saverArt: "art",           // its pictures: "art" (the backgrounds), "poster" (cover art) or "mix" (in turn)
  saverDim: 20,              // how much darker its pictures are, % (the clock stays bright)
  saverSecs: 12,             // seconds each picture shows before the next
  saverOutline: "thick",     // the black outline round its clock and title: "off" | "thin" | "medium" | "thick"
  musicVisualiser: true,     // soft bars that move with the music on Now Playing (TV mode)
  language: "",              // PlexDeck's own menus: "" = like Windows, else "en", "sv", … (locales/)
};

function fromOldConfig() {
  let old;
  try { old = JSON.parse(fs.readFileSync(OLD_CONFIG, "utf8")); } catch { return {}; }
  const out = {};
  const bool = (k, to) => { if (typeof old[k] === "boolean") out[to] = old[k]; };
  const num = (k, to) => { if (Number.isFinite(Number(old[k]))) out[to] = Number(old[k]); };

  // The very first version had one switch for both.
  if (typeof old.auto_skip === "boolean") out.autoSkipIntro = out.autoSkipCredits = old.auto_skip;
  bool("auto_skip_intro", "autoSkipIntro");
  bool("auto_skip_credits", "autoSkipCredits");
  num("skip_intro_delay", "skipIntroDelay");
  num("skip_credits_delay", "skipCreditsDelay");
  bool("keyboard_nav", "keyboardNav");
  bool("controller_support", "controller");
  bool("start_maximized", "startMaximized");
  if (typeof old.high_contrast === "boolean") out.plexColours = !old.high_contrast;

  // UI scale "125%" → text size 1.25
  const scale = parseFloat(String(old.ui_scale || "").replace("%", ""));
  if (scale >= 50 && scale <= 300) out.textSize = scale / 100;

  // Segoe UI was the old app's default, so only carry over a font you picked.
  if (old.font_family && old.font_family !== "Segoe UI") out.fontFamily = String(old.font_family);

  if (old.base_url) out.serverUrl = String(old.base_url).replace(/\/+$/, "");
  const str = (k, to, allowed) => { if (typeof old[k] === "string" && (!allowed || allowed.includes(old[k]))) out[to] = old[k]; };
  str("sub_size", "subSize", ["Small", "Normal", "Large", "Huge"]);
  str("sub_color", "subColor", ["White", "Yellow", "Cyan", "Green", "Gray"]);
  str("hw_decode", "hwDecode", ["auto", "off", "d3d11"]);
  str("preferred_audio_lang", "preferredAudioLang");
  str("preferred_subtitle_lang", "preferredSubtitleLang");
  bool("auto_subtitles", "autoSubtitles");
  bool("prefer_non_sdh", "preferNonSdh");
  num("default_volume", "defaultVolume");
  return out;
}

module.exports = { DEFAULTS, OLD_CONFIG, fromOldConfig };
