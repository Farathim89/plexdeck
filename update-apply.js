// The folder version's update, last step. PlexDeck starts this in its own program — the new
// copy it has just unpacked, run as plain Node (ELECTRON_RUN_AS_NODE=1) — and then closes.
// This waits until PlexDeck has really closed, copies the new files over the folder (only
// the app's own files: plexdeck-data and anything else kept there stay) and, if asked,
// starts PlexDeck again the way it was started.
// No PowerShell and no script host: security programs treat a hidden PowerShell with an
// encoded command as an attack, and stopped the update that way.
// While it works, plexdeck-data/update/updating holds its process id: a TV front end
// (MediaDeck) waits for that file to go before it starts PlexDeck again.
"use strict";
process.noAsar = true;   // an .asar is a plain file to copy here
let fs;
try { fs = require("original-fs"); } catch { fs = require("fs"); }
const path = require("path");

const jobFile = process.argv[2];
const job = JSON.parse(fs.readFileSync(jobFile, "utf8"));
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const log = (text) => { try { fs.appendFileSync(job.log, `${new Date().toISOString()} ${text}\n`); } catch {} };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
// A program that still runs can't be opened for writing.
const free = (file) => { try { fs.closeSync(fs.openSync(file, "r+")); return true; } catch (e) { return e.code === "ENOENT"; } };

function copyFile(from, to) {
  for (let i = 0; ; i++) {
    try { fs.copyFileSync(from, to); return; } catch (e) {
      if (i >= 30 || !["EBUSY", "EPERM", "EACCES"].includes(e.code)) throw e;
      try { fs.chmodSync(to, 0o666); } catch {}   // (a read-only file)
      sleep(1000);
    }
  }
}
function copyTree(from, to) {
  let count = 0;
  fs.mkdirSync(to, { recursive: true });
  for (const item of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, item.name), b = path.join(to, item.name);
    if (item.isDirectory()) count += copyTree(a, b);
    else { copyFile(a, b); count++; }
  }
  return count;
}

try { fs.writeFileSync(job.marker, String(process.pid)); } catch {}
try {
  log(`update: waiting for PlexDeck to close (${job.dest})`);
  for (let i = 0; i < 240 && ((job.pid && alive(job.pid)) || !free(job.exe)); i++) sleep(500);
  if (!free(job.exe)) throw new Error("PlexDeck is still running; nothing was changed");
  if (!fs.existsSync(path.join(job.src, path.basename(job.exe)))) throw new Error("the new files are missing; nothing was changed");
  log(`update: copied ${copyTree(job.src, job.dest)} files`);
} catch (e) {
  log("update failed: " + (e && e.message || e));
} finally {
  if (job.restart) {
    try {
      const env = { ...process.env };
      delete env.ELECTRON_RUN_AS_NODE;
      require("child_process").spawn(job.exe, job.args || [], { detached: true, stdio: "ignore", cwd: job.dest, env }).unref();
      log("update: started PlexDeck again");
    } catch (e) { log("update: couldn't start PlexDeck again: " + (e && e.message || e)); }
  }
  try { fs.unlinkSync(job.marker); } catch {}
  try { fs.unlinkSync(jobFile); } catch {}
}
