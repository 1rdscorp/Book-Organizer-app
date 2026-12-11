// Reads titles, authors, covers… from book and audio files, in a background thread of the main
// process. The main process runs several of these (one per CPU core) so adding a big folder of books
// uses the whole computer, and files are read straight from disk instead of piece by piece through
// the window. Paths arrive already checked by the main process (resolveInside).
"use strict";
const { parentPort } = require("node:worker_threads");
const fs = require("node:fs/promises");
const Scanner = require("../scanner.js");
const Audio = require("../audiometa.js");

const MAX_READ = 64 * 1024 * 1024; // one read never loads more than this (a 2 GB file stays on disk)

/** The part of a Blob that scanner.js uses (size, slice, arrayBuffer), over an open file. */
class FilePart {
  constructor(fh, start, end) {
    this.fh = fh;
    this.start = start;
    this.end = end;
    this.size = end - start;
  }
  slice(a = 0, b = this.size) {
    const clamp = (v) => Math.max(0, Math.min(this.size, v < 0 ? this.size + v : v));
    const from = clamp(a);
    return new FilePart(this.fh, this.start + from, this.start + Math.max(from, clamp(b)));
  }
  async arrayBuffer() {
    const length = Math.min(this.size, MAX_READ);
    const buf = Buffer.allocUnsafeSlow(length);
    let done = 0;
    while (done < length) {
      const { bytesRead } = await this.fh.read(buf, done, length - done, this.start + done);
      if (!bytesRead) break;
      done += bytesRead;
    }
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + done);
  }
}

/** Cover bytes go back as their own ArrayBuffer (moved, not copied, to the main thread). */
function packCover(cover, transfer) {
  if (!cover || !cover.bytes || !cover.bytes.length) return null;
  const bytes = new Uint8Array(cover.bytes); // a copy that owns its buffer
  transfer.push(bytes.buffer);
  return { bytes, type: cover.type || "image/jpeg" };
}

async function run(task, transfer) {
  const fh = await fs.open(task.full, "r");
  try {
    const st = await fh.stat();
    const file = new FilePart(fh, 0, st.size);
    if (task.op === "audio") {
      const tags = await Audio.readAudioMetadata(file, task.ext, { withCover: !!task.withCover });
      if (tags && tags.cover) tags.cover = packCover(tags.cover, transfer);
      return { size: st.size, tags };
    }
    const meta = await Scanner.extractMetadata(file, task.namePath, { withCover: !!task.withCover });
    meta.cover = packCover(meta.cover, transfer);
    meta.size = st.size;
    return meta;
  } finally {
    await fh.close().catch(() => {});
  }
}

parentPort.on("message", async (task) => {
  const transfer = [];
  try {
    const result = await run(task, transfer);
    parentPort.postMessage({ id: task.id, ok: true, result }, transfer);
  } catch (err) {
    parentPort.postMessage({ id: task.id, ok: false, error: String((err && err.message) || err) });
  }
});
