// WMA audiobooks in the desktop app. Chromium (the engine behind the app's window) can't decode
// WMA, so the main process decodes it with FFmpeg's WMA decoders (WebAssembly, vendor/wma,
// LGPL-2.1-or-later) and hands the player plain 16-bit WAV through bookmedia://. It decodes only
// from where you listen: a seek starts decoding near that point, so hours-long files start at once.
// No Electron APIs here, so the unit tests can run it in Node.
"use strict";
const fs = require("node:fs/promises");
const { demuxASF, decoder } = require("../vendor/wma/decode-wma.js");

const WAV_HEADER = 44;
const PACKETS_PER_STEP = 24; // ASF packets decoded per read (a few seconds of audio)
const LEAD_IN_MS = 1500; // start decoding this much before a seek point, so the decoder has settled
const FORMATS = { 0x160: "WMA 1", 0x161: "WMA 2", 0x162: "WMA Pro", 0x163: "WMA Lossless" };

const guid = (s) => { const h = s.replace(/-/g, ""); const b = []; for (let i = 0; i < 32; i += 2) b.push(parseInt(h.slice(i, i + 2), 16)); return [3, 2, 1, 0, 5, 4, 7, 6, 8, 9, 10, 11, 12, 13, 14, 15].map((i) => b[i]); };
const ASF_HEADER = guid("75B22630-668E-11CF-A6D9-00AA0062CE6C");
const ASF_FILE_PROPS = guid("8CABDCA1-A947-11CF-8EE4-00C00C205365");
const ASF_DATA = guid("75B22636-668E-11CF-A6D9-00AA0062CE6C");
const same = (b, o, g) => g.every((x, i) => b[o + i] === x);
const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const u64 = (b, o) => u32(b, o + 4) * 0x100000000 + u32(b, o);
const FIELD = [0, 1, 2, 4];
const field = (b, o, type) => (type === 1 ? b[o] : type === 2 ? u16(b, o) : type === 3 ? u32(b, o) : 0);

async function readAt(fh, pos, len) {
  const buf = Buffer.alloc(Math.max(0, len));
  const { bytesRead } = await fh.read(buf, 0, buf.length, pos);
  return new Uint8Array(buf.buffer, buf.byteOffset, bytesRead);
}

/**
 * The layout of a WMA file: audio format, length, where its packets are.
 * { header (bytes up to the first packet), dataStart, packetSize, packetCount, preroll (ms),
 *   sampleRate, channels (in the file), outChannels (≤ 2), frames, size (of the WAV) }
 */
async function wmaInfo(file) {
  const fh = await fs.open(file, "r");
  try {
    const st = await fh.stat();
    const head = await readAt(fh, 0, 30);
    if (head.length < 30 || !same(head, 0, ASF_HEADER)) throw new Error("Not a WMA file");
    const headerSize = u64(head, 16);
    if (headerSize > 16 * 1024 * 1024) throw new Error("WMA header too large");
    const header = await readAt(fh, 0, headerSize + 50);
    if (header.length < headerSize + 50 || !same(header, headerSize, ASF_DATA)) throw new Error("WMA data missing");
    let preroll = 0;
    for (let i = 0, p = 30, n = u32(header, 24); i < n && p + 24 <= headerSize; i++) {
      const size = u64(header, p + 16);
      if (size < 24) break;
      if (same(header, p, ASF_FILE_PROPS)) preroll = u64(header, p + 24 + 56);
      p += size;
    }
    const asf = demuxASF(header);
    if (!FORMATS[asf.formatTag]) {
      throw new Error(asf.formatTag === 0x0a ? "WMA Voice files can't be played here" : `This kind of WMA (format 0x${asf.formatTag.toString(16)}) can't be played here`);
    }
    if (!asf.packetSize) throw new Error("This WMA file can't be played here");
    const dataStart = headerSize + 50;
    const packetCount = Math.floor((st.size - dataStart) / asf.packetSize);
    const outChannels = Math.min(2, Math.max(1, asf.channels));
    const frames = Math.max(1, Math.round(asf.duration * asf.sampleRate));
    return {
      header, dataStart, packetSize: asf.packetSize, packetCount, preroll,
      sampleRate: asf.sampleRate, channels: asf.channels, outChannels, frames,
      format: FORMATS[asf.formatTag], duration: asf.duration,
      size: WAV_HEADER + frames * outChannels * 2, mtime: st.mtimeMs,
    };
  } finally {
    await fh.close();
  }
}

function wavHeader(info) {
  const b = Buffer.alloc(WAV_HEADER);
  const dataBytes = info.size - WAV_HEADER;
  b.write("RIFF", 0); b.writeUInt32LE(info.size - 8, 4); b.write("WAVE", 8);
  b.write("fmt ", 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(info.outChannels, 22);
  b.writeUInt32LE(info.sampleRate, 24); b.writeUInt32LE(info.sampleRate * info.outChannels * 2, 28);
  b.writeUInt16LE(info.outChannels * 2, 32); b.writeUInt16LE(16, 34);
  b.write("data", 36); b.writeUInt32LE(dataBytes, 40);
  return new Uint8Array(b.buffer, b.byteOffset, WAV_HEADER);
}

/** Send time (ms) of an ASF data packet, and the media time (ms, before preroll) of its first payload. */
function packetTimes(p) {
  let pos = 0;
  if (p[0] & 0x80) pos = 1 + (p[0] & 0x0f); // error correction data
  const flags = p[pos], lens = p[pos + 1];
  pos += 2;
  pos += FIELD[(flags >> 5) & 3] + FIELD[(flags >> 1) & 3] + FIELD[(flags >> 3) & 3]; // packet length, sequence, padding
  const send = u32(p, pos);
  pos += 6; // send time, duration
  const repType = lens & 3, offType = (lens >> 2) & 3, objType = (lens >> 4) & 3;
  if (flags & 1) pos += 1; // multiple payloads: payload flags
  pos += 1 + FIELD[objType]; // stream number, media object number
  const offset = field(p, pos, offType);
  pos += FIELD[offType];
  const repLen = field(p, pos, repType);
  pos += FIELD[repType];
  // Replicated data holds the media object's size and presentation time; a "compressed" payload
  // (replicated length 1) keeps the presentation time in the offset field.
  const pres = repLen >= 8 ? u32(p, pos + 4) : repLen === 1 ? offset : send;
  return { send, pres };
}

/** Media time (ms from the start of the audio) of a packet's first payload. */
const mediaTime = (info, head) => packetTimes(head).pres - info.preroll;
/** The packet to start decoding from for media time `ms` (the last one that starts before it). */
async function packetBefore(fh, info, ms) {
  let lo = 0, hi = info.packetCount - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    const head = await readAt(fh, info.dataStart + mid * info.packetSize, 64);
    if (head.length < 16 || mediaTime(info, head) > ms) hi = mid - 1;
    else lo = mid;
  }
  return lo;
}

/**
 * Bytes `start`..`end` (inclusive) of the WAV version of a WMA file, decoded as they're read.
 * Returns a web ReadableStream (what Electron's protocol handler sends back).
 */
function wavStream(file, info, start, end) {
  const blockBytes = info.outChannels * 2;
  let fh = null, dec = null, packet = 0, ended = false;
  let remaining = end - start + 1; // bytes still to send
  let skip = 0; // samples (per channel) to drop from the decoder's output before `start`
  let lead = 0; // bytes to drop inside the first frame (a range starting mid-sample)
  let pending = []; // ready chunks of PCM
  const cleanup = async () => {
    ended = true;
    if (dec) { try { dec.free(); } catch { /* already freed */ } dec = null; }
    if (fh) { const f = fh; fh = null; await f.close().catch(() => {}); }
  };
  const toPcm = (channelData) => {
    const n = channelData.length ? channelData[0].length : 0;
    let from = Math.min(skip, n);
    skip -= from;
    const count = n - from;
    if (count <= 0) return null;
    const out = Buffer.alloc(count * blockBytes);
    const chans = channelData.slice(0, info.outChannels);
    for (let i = 0; i < count; i++) {
      for (let c = 0; c < info.outChannels; c++) {
        const v = (chans[c] || chans[0])[from + i];
        out.writeInt16LE(v >= 1 ? 32767 : v <= -1 ? -32768 : Math.round(v * 32767), (i * info.outChannels + c) * 2);
      }
    }
    return out;
  };
  return new ReadableStream({
    async start() {
      if (start < WAV_HEADER) {
        const h = wavHeader(info).subarray(start, Math.min(WAV_HEADER, end + 1));
        pending.push(Buffer.from(h));
      }
      const dataFrom = Math.max(0, start - WAV_HEADER);
      if (end < WAV_HEADER) return;
      const frame = Math.floor(dataFrom / blockBytes);
      lead = dataFrom - frame * blockBytes;
      const targetMs = (frame / info.sampleRate) * 1000;
      fh = await fs.open(file, "r");
      dec = await decoder();
      dec.decode(info.header); // sets the decoder up for this file's format
      if (frame > 0) {
        packet = await packetBefore(fh, info, targetMs - LEAD_IN_MS);
        const first = await readAt(fh, info.dataStart + packet * info.packetSize, 64);
        const startMs = packet === 0 ? 0 : Math.max(0, mediaTime(info, first));
        const gap = Math.round(((targetMs - startMs) / 1000) * info.sampleRate);
        if (gap >= 0) skip = gap;
        else pending.push(Buffer.alloc(-gap * blockBytes)); // started late: silence keeps the timing
      }
    },
    async pull(controller) {
      try {
        for (;;) {
        while (!pending.length && !ended) {
          if (!dec || packet >= info.packetCount) {
            if (dec) { const tail = toPcm(dec.flush().channelData); if (tail) pending.push(tail); }
            // Past the end of the audio (the header's length was a little long): silence.
            if (!pending.length && remaining > 0) pending.push(Buffer.alloc(Math.min(remaining, 1 << 20)));
            if (dec) { try { dec.free(); } catch { /* ignore */ } dec = null; }
            break;
          }
          const n = Math.min(PACKETS_PER_STEP, info.packetCount - packet);
          const bytes = await readAt(fh, info.dataStart + packet * info.packetSize, n * info.packetSize);
          packet += n;
          let pcm = null;
          try { pcm = toPcm(dec.decode(bytes).channelData); } catch { /* a damaged packet: skip it */ }
          if (pcm) pending.push(pcm);
        }
        let chunk = pending.shift();
        if (!chunk || remaining <= 0) { await cleanup(); controller.close(); return; }
        if (lead) { const cut = Math.min(lead, chunk.length); chunk = chunk.subarray(cut); lead -= cut; if (!chunk.length) continue; }
        if (chunk.length > remaining) chunk = chunk.subarray(0, remaining);
        remaining -= chunk.length;
        controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.length));
        if (remaining <= 0) { await cleanup(); controller.close(); }
        return; // one chunk per read
        }
      } catch (err) {
        await cleanup();
        controller.error(err);
      }
    },
    async cancel() { await cleanup(); },
  });
}

// File layouts, so seeking doesn't re-read the header every time.
const infoCache = new Map();
async function cachedInfo(file) {
  const st = await fs.stat(file);
  const hit = infoCache.get(file);
  if (hit && hit.mtime === st.mtimeMs) return hit;
  const info = await wmaInfo(file);
  if (infoCache.size > 50) infoCache.delete(infoCache.keys().next().value);
  infoCache.set(file, info);
  return info;
}

/** Answer a bookmedia:// request for a WMA file with (part of) its WAV version. */
async function serveWma(request, file) {
  let info;
  try { info = await cachedInfo(file); } catch (err) {
    return new Response(String(err.message || err), { status: 415, headers: { "Content-Type": "text/plain" } });
  }
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get("range") || "");
  let start = 0, end = info.size - 1, status = 200;
  if (range && (range[1] || range[2])) {
    if (range[1]) { start = Number(range[1]); if (range[2]) end = Math.min(Number(range[2]), info.size - 1); }
    else start = Math.max(0, info.size - Number(range[2]));
    if (start >= info.size || start > end) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${info.size}` } });
    status = 206;
  }
  const headers = { "Content-Type": "audio/wav", "Accept-Ranges": "bytes", "Content-Length": String(end - start + 1), "Cache-Control": "no-store" };
  if (status === 206) headers["Content-Range"] = `bytes ${start}-${end}/${info.size}`;
  if (request.method === "HEAD") return new Response(null, { status, headers });
  return new Response(wavStream(file, info, start, end), { status, headers });
}

module.exports = { serveWma, wmaInfo, wavStream, packetTimes };
