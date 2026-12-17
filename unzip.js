// Unpacks a zip with Node alone — no PowerShell and no helper program. The folder version's
// update uses it. Reads stored and deflated files (and zip64), checks every file's size and
// CRC, and never writes outside the folder it is given.
"use strict";
const zlib = require("zlib");
const path = require("path");
const { Readable } = require("stream");
const { pipeline } = require("stream/promises");
let fs;
try { fs = require("original-fs"); } catch { fs = require("fs"); }   // (an .asar is a plain file here)

async function readAt(fh, pos, len) {
  const buf = Buffer.alloc(len);
  const { bytesRead } = await fh.read(buf, 0, len, pos);
  if (bytesRead !== len) throw new Error("zip: short read");
  return buf;
}

// The zip's list of files, from the directory at its end.
async function entries(fh, size) {
  const tailLen = Math.min(size, 65557);
  const tail = await readAt(fh, size - tailLen, tailLen);
  let e = -1;
  for (let i = tail.length - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50) { e = i; break; }
  if (e < 0) throw new Error("zip: no directory");
  let count = tail.readUInt16LE(e + 10), cdSize = tail.readUInt32LE(e + 12), cdPos = tail.readUInt32LE(e + 16);
  if (count === 0xffff || cdSize === 0xffffffff || cdPos === 0xffffffff) {
    const l = e - 20;
    if (l < 0 || tail.readUInt32LE(l) !== 0x07064b50) throw new Error("zip: bad zip64 end");
    const z = await readAt(fh, Number(tail.readBigUInt64LE(l + 8)), 56);
    if (z.readUInt32LE(0) !== 0x06064b50) throw new Error("zip: bad zip64 end");
    count = Number(z.readBigUInt64LE(32)); cdSize = Number(z.readBigUInt64LE(40)); cdPos = Number(z.readBigUInt64LE(48));
  }
  const cd = await readAt(fh, cdPos, cdSize);
  const list = [];
  for (let p = 0, i = 0; i < count; i++) {
    if (cd.readUInt32LE(p) !== 0x02014b50) throw new Error("zip: bad directory entry");
    const flags = cd.readUInt16LE(p + 8), method = cd.readUInt16LE(p + 10), crc = cd.readUInt32LE(p + 16);
    let csize = cd.readUInt32LE(p + 20), usize = cd.readUInt32LE(p + 24), pos = cd.readUInt32LE(p + 42);
    const nameLen = cd.readUInt16LE(p + 28), extraLen = cd.readUInt16LE(p + 30), noteLen = cd.readUInt16LE(p + 32);
    const name = cd.toString("utf8", p + 46, p + 46 + nameLen);
    for (let x = p + 46 + nameLen, end = x + extraLen; x + 4 <= end;) {
      const id = cd.readUInt16LE(x), len = cd.readUInt16LE(x + 2);
      if (id === 1) {   // zip64: the real numbers
        let q = x + 4;
        if (usize === 0xffffffff) { usize = Number(cd.readBigUInt64LE(q)); q += 8; }
        if (csize === 0xffffffff) { csize = Number(cd.readBigUInt64LE(q)); q += 8; }
        if (pos === 0xffffffff) pos = Number(cd.readBigUInt64LE(q));
      }
      x += 4 + len;
    }
    list.push({ name, flags, method, crc, csize, usize, pos });
    p += 46 + nameLen + extraLen + noteLen;
  }
  return list;
}

// Unpack zipPath into dest; returns how many files it wrote. Throws on anything odd.
async function unzip(zipPath, dest) {
  const fh = await fs.promises.open(zipPath, "r");
  try {
    const root = path.resolve(dest);
    let files = 0;
    for (const en of await entries(fh, (await fh.stat()).size)) {
      const rel = en.name.replace(/\\/g, "/");
      const out = path.resolve(root, rel);
      if (out !== root && !out.startsWith(root + path.sep)) throw new Error("zip: a path outside the folder");
      if (rel.endsWith("/")) { await fs.promises.mkdir(out, { recursive: true }); continue; }
      if (en.flags & 1) throw new Error("zip: encrypted");
      if (en.method !== 0 && en.method !== 8) throw new Error("zip: unknown packing " + en.method);
      await fs.promises.mkdir(path.dirname(out), { recursive: true });
      const head = await readAt(fh, en.pos, 30);
      if (head.readUInt32LE(0) !== 0x04034b50) throw new Error("zip: bad file header");
      const start = en.pos + 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
      let crc = 0, size = 0;
      const check = async function* (source) {
        for await (const chunk of source) {
          if (zlib.crc32) crc = zlib.crc32(chunk, crc);
          size += chunk.length;
          yield chunk;
        }
      };
      const steps = [en.csize ? fs.createReadStream(zipPath, { start, end: start + en.csize - 1 }) : Readable.from([])];
      if (en.method === 8) steps.push(zlib.createInflateRaw());
      steps.push(check, fs.createWriteStream(out));
      await pipeline(...steps);
      if (size !== en.usize || (zlib.crc32 && crc !== en.crc)) throw new Error("zip: damaged file " + rel);
      files++;
    }
    return files;
  } finally {
    await fh.close();
  }
}

module.exports = { unzip };
