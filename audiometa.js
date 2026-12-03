/* Audiobook file metadata: title, author, narrator, length, chapters and the cover picture from
 * MP3 (ID3v1 / ID3v2 with chapters), M4B / M4A (iTunes tags, Nero and QuickTime chapters), AAC,
 * FLAC, Ogg Vorbis / Opus, WAV and WMA files. Only the parts of a file that hold this information
 * are read, so it stays quick on network drives. DOM-free: window.AudioMeta in the browser,
 * module.exports in Node (unit tests). */
(function (root) {
  "use strict";
  const L = typeof module !== "undefined" && module.exports ? require("./lib.js") : root.BookLib;

  const MAX_PICTURE = 12 * 1024 * 1024;
  const MAX_TAG = 15 * 1024 * 1024;
  const utf8 = new TextDecoder("utf-8");
  const utf16le = new TextDecoder("utf-16le");
  const utf16be = new TextDecoder("utf-16be");

  // ---------- Byte helpers ----------
  async function bytesOf(blob, start, end) {
    start = Math.max(0, start);
    end = Math.min(blob.size, end);
    if (end <= start) return new Uint8Array(0);
    return new Uint8Array(await blob.slice(start, end).arrayBuffer());
  }
  /** Reads through a 256 KB window, so walking many small headers costs few disk reads. */
  function windowReader(blob, win = 256 * 1024) {
    let bufStart = 0, buf = null;
    return async (start, end) => {
      end = Math.min(end, blob.size);
      if (end - start > win) return bytesOf(blob, start, end);
      if (!buf || start < bufStart || end > bufStart + buf.length) {
        bufStart = start;
        buf = await bytesOf(blob, start, start + win);
      }
      return buf.subarray(start - bufStart, Math.max(start - bufStart, end - bufStart));
    };
  }
  const ascii = (b, o, n) => String.fromCharCode(...b.subarray(o, o + n));
  const be16 = (b, o) => (b[o] << 8) | b[o + 1];
  const be32 = (b, o) => b[o] * 16777216 + ((b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]);
  const be64 = (b, o) => be32(b, o) * 4294967296 + be32(b, o + 4);
  const le16 = (b, o) => b[o] | (b[o + 1] << 8);
  const le32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 16777216;
  const le64 = (b, o) => le32(b, o) + le32(b, o + 4) * 4294967296;
  const synchsafe = (b, o) => ((b[o] & 0x7f) << 21) | ((b[o + 1] & 0x7f) << 14) | ((b[o + 2] & 0x7f) << 7) | (b[o + 3] & 0x7f);
  function concat(parts) {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }
  function imageType(b) {
    if (!b || b.length < 12) return "";
    if (b[0] === 0xff && b[1] === 0xd8) return "image/jpeg";
    if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
    if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return "image/gif";
    if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45) return "image/webp";
    if (b[0] === 0x42 && b[1] === 0x4d) return "image/bmp";
    return "";
  }
  function picture(bytes) {
    const type = imageType(bytes);
    return type && bytes.length <= MAX_PICTURE ? { bytes: bytes.slice(), type } : null;
  }
  const clean = (s) => L.repairMojibake(String(s || "").replace(/\0[\s\S]*$/, "").replace(/^\ufeff/, "").replace(/\s+/g, " ").trim());

  // ---------- ID3v2 (MP3, AAC, sometimes FLAC/WAV) ----------
  function decodeUtf16(b) {
    if (b[0] === 0xfe && b[1] === 0xff) return utf16be.decode(b.subarray(2));
    if (b[0] === 0xff && b[1] === 0xfe) return utf16le.decode(b.subarray(2));
    return utf16le.decode(b);
  }
  /** ID3 text by its encoding byte; "ISO-8859-1" text is often really Windows-1251 (Russian), so it's guessed. */
  function id3Text(enc, b) {
    if (enc === 1) return decodeUtf16(b);
    if (enc === 2) return utf16be.decode(b);
    if (enc === 3) return utf8.decode(b);
    return L.decodeLegacy(b);
  }
  /** Up to the encoding's NUL terminator: [bytes, offset after the terminator]. */
  function id3Terminated(enc, b, start) {
    let i = start;
    if (enc === 1 || enc === 2) {
      while (i + 1 < b.length && !(b[i] === 0 && b[i + 1] === 0)) i += 2;
      return [b.subarray(start, i), Math.min(b.length, i + 2)];
    }
    while (i < b.length && b[i] !== 0) i++;
    return [b.subarray(start, i), Math.min(b.length, i + 1)];
  }
  function id3Values(d) {
    const enc = d[0], out = [];
    for (let p = 1; p < d.length;) {
      const [part, next] = id3Terminated(enc, d, p);
      const s = clean(id3Text(enc, part));
      if (s) out.push(s);
      if (next <= p) break;
      p = next;
    }
    return out;
  }
  function unsynchronise(b) {
    const out = new Uint8Array(b.length);
    let n = 0;
    for (let i = 0; i < b.length; i++) {
      out[n++] = b[i];
      if (b[i] === 0xff && b[i + 1] === 0x00) i++;
    }
    return out.subarray(0, n);
  }
  const ID3V22 = { TT2: "TIT2", TAL: "TALB", TP1: "TPE1", TP2: "TPE2", TCM: "TCOM", TYE: "TYER", TCO: "TCON", TRK: "TRCK", TPA: "TPOS", COM: "COMM", PIC: "APIC", TLE: "TLEN", TXX: "TXXX", TPB: "TPUB" };
  function frameIdAt(b, p, major) {
    const n = major === 2 ? 3 : 4;
    return p + n <= b.length && /^[A-Z0-9]+$/.test(ascii(b, p, n));
  }
  function id3Frames(b, start, end, major) {
    const frames = [];
    const hs = major === 2 ? 6 : 10;
    let p = start;
    while (p + hs <= end && frames.length < 5000) {
      if (b[p] === 0) break; // padding
      const id = ascii(b, p, major === 2 ? 3 : 4);
      if (!/^[A-Z0-9]+$/.test(id)) break;
      let size, flags = 0;
      if (major === 2) size = (b[p + 3] << 16) | (b[p + 4] << 8) | b[p + 5];
      else {
        size = major === 4 ? synchsafe(b, p + 4) : be32(b, p + 4);
        // Some programs write ordinary sizes into v2.4 tags: use whichever lands on the next frame.
        if (major === 4 && size > 0x7f) {
          const plain = be32(b, p + 4);
          const ok = (q) => q === end || (q < end && (b[q] === 0 || frameIdAt(b, q, major)));
          if (!ok(p + hs + size) && ok(p + hs + plain)) size = plain;
        }
        flags = be16(b, p + 8);
      }
      let data = b.subarray(p + hs, Math.min(end, p + hs + size));
      p += hs + size;
      if (major === 3 && flags & 0x00c0) continue; // compressed / encrypted
      if (major === 4) {
        if (flags & 0x000c) continue;
        if (flags & 0x0040) data = data.subarray(1); // group id
        if (flags & 0x0001) data = data.subarray(4); // data length indicator
        if (flags & 0x0002) data = unsynchronise(data);
      }
      frames.push({ id: ID3V22[id] || id, data, major });
    }
    return frames;
  }
  /** The ID3v2 tag at `offset`: { size, tags, chapters, cover } or null when there is none. */
  async function readId3v2(blob, offset, { withCover = false } = {}) {
    const head = await bytesOf(blob, offset, offset + 10);
    if (head.length < 10 || ascii(head, 0, 3) !== "ID3" || head[3] < 2 || head[3] > 4) return null;
    const major = head[3], flags = head[5];
    const size = synchsafe(head, 6);
    let b = await bytesOf(blob, offset + 10, offset + 10 + Math.min(size, MAX_TAG));
    if (major < 4 && flags & 0x80) b = unsynchronise(b);
    let start = 0;
    if (flags & 0x40) start = major === 4 ? synchsafe(b, 0) : be32(b, 0) + 4; // extended header
    const tags = {}, chapters = [];
    let cover = null, coverRank = 0;
    for (const f of id3Frames(b, start, b.length, major)) {
      const d = f.data;
      if (!d.length) continue;
      const id = f.id;
      if (id[0] === "T" && id !== "TXXX") {
        const v = id3Values(d);
        if (!v.length) continue;
        const set = (k, value) => { if (!tags[k]) tags[k] = value; };
        switch (id) {
          case "TIT2": set("title", v[0]); break;
          case "TALB": set("album", v[0]); break;
          case "TPE1": set("artist", v.join(", ")); break;
          case "TPE2": set("albumArtist", v.join(", ")); break;
          case "TCOM": set("composer", v.join(", ")); break;
          case "TYER": case "TDRC": case "TDRL": case "TDOR": case "TORY": set("year", v[0]); break;
          case "TCON": set("genre", v[0]); break;
          case "TRCK": set("track", v[0]); break;
          case "TPOS": set("disc", v[0]); break;
          case "TLEN": set("lengthMs", Number(v[0]) || 0); break;
          case "TPUB": set("publisher", v[0]); break;
          case "TIT3": set("subtitle", v[0]); break;
          case "TIT1": set("grouping", v[0]); break;
          case "TLAN": set("language", v[0]); break;
        }
      } else if (id === "MVNM" || id === "MVIN") {
        // iTunes "movement" frames, used by audiobook taggers for the series and its number.
        const v = id3Values(d);
        if (v.length && !tags[id === "MVNM" ? "series" : "seriesIndex"]) tags[id === "MVNM" ? "series" : "seriesIndex"] = v[0];
      } else if (id === "TXXX" || id === "COMM") {
        const enc = d[0];
        const [descBytes, next] = id3Terminated(enc, d, id === "COMM" ? 4 : 1);
        const desc = clean(id3Text(enc, descBytes));
        const value = clean(id3Text(enc, d.subarray(next)));
        if (!value) continue;
        if (id === "TXXX" && /narrat|reader|read by|performer|чтец|читает|исполнит/i.test(desc)) tags.narrator = tags.narrator || value;
        else if (id === "TXXX" && /^(series|series ?name|mvnm|серия|цикл)$/i.test(desc)) tags.series = tags.series || value;
        else if (id === "TXXX" && /^(series[-_ ]?(part|index|number|position|no)|mvin|серия ?№|номер в серии)$/i.test(desc)) tags.seriesIndex = tags.seriesIndex || value;
        else if (id === "TXXX" && /^language$/i.test(desc)) tags.language = tags.language || value;
        else if (id === "TXXX" && /^(comment|description)$/i.test(desc)) tags.comment = tags.comment || value;
        else if (id === "COMM" && !/^(itun|id3v1|musicmatch)/i.test(desc)) tags.comment = tags.comment || value;
      } else if (id === "APIC" && withCover) {
        const enc = d[0];
        let p;
        if (f.major === 2) p = 4; // 3-letter image format
        else p = id3Terminated(0, d, 1)[1]; // MIME type
        const kind = d[p];
        const after = id3Terminated(enc, d, p + 1)[1];
        const pic = picture(d.subarray(after));
        const rank = kind === 3 ? 3 : kind === 0 ? 2 : 1; // front cover, then "other", then anything
        if (pic && rank > coverRank) { cover = pic; coverRank = rank; }
      } else if (id === "CHAP") {
        const after = id3Terminated(0, d, 0)[1];
        if (after + 16 > d.length) continue;
        const startMs = be32(d, after);
        let title = "";
        for (const sub of id3Frames(d, after + 16, d.length, f.major)) {
          if (sub.id === "TIT2") { title = id3Values(sub.data)[0] || ""; break; }
        }
        chapters.push({ start: startMs / 1000, title });
      }
    }
    return { size: 10 + size + (flags & 0x10 ? 10 : 0), tags, chapters, cover };
  }

  // ---------- ID3v1 (last 128 bytes of old MP3 files) ----------
  async function readId3v1(blob) {
    if (blob.size < 128) return null;
    const b = await bytesOf(blob, blob.size - 128, blob.size);
    if (ascii(b, 0, 3) !== "TAG") return null;
    const field = (o, n) => {
      const raw = b.subarray(o, o + n);
      const z = raw.indexOf(0);
      return clean(L.decodeLegacy(z >= 0 ? raw.subarray(0, z) : raw));
    };
    return {
      title: field(3, 30), artist: field(33, 30), album: field(63, 30), year: field(93, 4),
      track: b[125] === 0 && b[126] ? String(b[126]) : "",
    };
  }

  // ---------- MP3 length ----------
  const BITRATES = {
    "1-1": [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
    "1-2": [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
    "1-3": [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
    "2-1": [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
    "2-2": [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
  };
  BITRATES["2-3"] = BITRATES["2-2"];
  const SAMPLE_RATES = { 1: [44100, 48000, 32000], 2: [22050, 24000, 16000], 2.5: [11025, 12000, 8000] };
  function mp3Frame(b, i) {
    if (i + 4 > b.length || b[i] !== 0xff || (b[i + 1] & 0xe0) !== 0xe0) return null;
    const vBits = (b[i + 1] >> 3) & 3, lBits = (b[i + 1] >> 1) & 3;
    if (vBits === 1 || lBits === 0) return null;
    const version = vBits === 3 ? 1 : vBits === 2 ? 2 : 2.5;
    const layer = 4 - lBits;
    const br = b[i + 2] >> 4, sr = (b[i + 2] >> 2) & 3, pad = (b[i + 2] >> 1) & 1;
    if (br === 0 || br === 15 || sr === 3) return null;
    const bitrate = BITRATES[(version === 1 ? 1 : 2) + "-" + layer][br] * 1000;
    const sampleRate = SAMPLE_RATES[version][sr];
    const samples = layer === 1 ? 384 : layer === 2 || version === 1 ? 1152 : 576;
    const length = layer === 1 ? (Math.floor((12 * bitrate) / sampleRate) + pad) * 4 : Math.floor(((samples / 8) * bitrate) / sampleRate) + pad;
    return { version, layer, bitrate, sampleRate, samples, length, mono: b[i + 3] >> 6 === 3 };
  }
  /** Seconds of MPEG audio between start and end: exact from a Xing/Info/VBRI header, else estimated. */
  async function mp3Length(blob, start, end) {
    const b = await bytesOf(blob, start, Math.min(end, start + 256 * 1024));
    for (let i = 0; i + 4 < b.length; i++) {
      const h = mp3Frame(b, i);
      if (!h || h.length < 21) continue;
      // Two frames in a row, so stray 0xFF bytes in the data aren't mistaken for audio.
      if (i + h.length + 4 <= b.length && !mp3Frame(b, i + h.length)) continue;
      const x = i + 4 + (h.version === 1 ? (h.mono ? 17 : 32) : h.mono ? 9 : 17);
      const tag = x + 12 <= b.length ? ascii(b, x, 4) : "";
      if ((tag === "Xing" || tag === "Info") && b[x + 7] & 1) {
        const frames = be32(b, x + 8);
        if (frames) return { seconds: (frames * h.samples) / h.sampleRate, exact: true };
      }
      const v = i + 36;
      if (v + 18 <= b.length && ascii(b, v, 4) === "VBRI") {
        const frames = be32(b, v + 14);
        if (frames) return { seconds: (frames * h.samples) / h.sampleRate, exact: true };
      }
      return { seconds: ((end - start - i) * 8) / h.bitrate, exact: false };
    }
    return { seconds: 0, exact: false };
  }

  async function readMpeg(blob, opts, { adts = false } = {}) {
    const id3 = await readId3v2(blob, 0, opts);
    const v1 = adts ? null : await readId3v1(blob);
    const tags = Object.assign({}, v1 || {}, (id3 && id3.tags) || {});
    for (const k of Object.keys(tags)) if (!tags[k]) delete tags[k];
    if (v1) for (const k of ["title", "artist", "album", "year", "track"]) if (!tags[k] && v1[k]) tags[k] = v1[k];
    const start = id3 ? id3.size : 0;
    const end = blob.size - (v1 ? 128 : 0);
    let duration = 0;
    if (adts) duration = await adtsLength(blob, start, end);
    else {
      const len = await mp3Length(blob, start, end);
      duration = len.exact || !tags.lengthMs ? len.seconds : tags.lengthMs / 1000;
    }
    return { tags, duration, chapters: id3 ? id3.chapters : [], cover: id3 ? id3.cover : null };
  }

  // ---------- AAC (ADTS) length ----------
  const AAC_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
  async function adtsLength(blob, start, end) {
    const b = await bytesOf(blob, start, Math.min(end, start + 256 * 1024));
    let i = 0, frames = 0, bytes = 0, rate = 0;
    while (i < b.length && b[i] !== 0xff) i++;
    while (i + 7 <= b.length && frames < 2000) {
      if (b[i] !== 0xff || (b[i + 1] & 0xf6) !== 0xf0) break;
      rate = AAC_RATES[(b[i + 2] >> 2) & 15] || rate;
      const len = ((b[i + 3] & 3) << 11) | (b[i + 4] << 3) | (b[i + 5] >> 5);
      if (len < 7) break;
      frames++;
      bytes += len;
      i += len;
    }
    return frames && rate ? ((end - start) / (bytes / frames)) * (1024 / rate) : 0;
  }

  // ---------- MP4 / M4B / M4A ----------
  const ILST_KEYS = {
    "©nam": "title", "©alb": "album", "©ART": "artist", aART: "albumArtist", "©wrt": "composer",
    "©day": "year", "©gen": "genre", "©nrt": "narrator", "©cmt": "comment", desc: "description",
    "©pub": "publisher", "©grp": "grouping", ldes: "longDescription", "©mvn": "series", "©lan": "language",
  };
  async function readMp4(blob, { withCover = false } = {}) {
    const read = windowReader(blob);
    async function atomAt(pos, end) {
      if (pos + 8 > end) return null;
      const h = await read(pos, pos + 16);
      if (h.length < 8) return null;
      let size = be32(h, 0), header = 8;
      const type = String.fromCharCode(h[4], h[5], h[6], h[7]);
      if (size === 1) { if (h.length < 16) return null; size = be64(h, 8); header = 16; }
      else if (size === 0) size = end - pos;
      if (size < header) return null;
      return { type, start: pos, header, size, body: pos + header, end: Math.min(end, pos + size) };
    }
    async function children(start, end, max = 1000) {
      const list = [];
      for (let pos = start; pos + 8 <= end && list.length < max;) {
        const a = await atomAt(pos, end);
        if (!a) break;
        list.push(a);
        pos += a.size;
      }
      return list;
    }
    const pick = (list, type) => list.find((a) => a.type === type);

    const top = await children(0, blob.size, 200);
    const moov = pick(top, "moov");
    if (!moov) throw new Error("Not an MP4 file");
    const kids = await children(moov.body, moov.end);
    const tags = {};
    let duration = 0, chapters = [], cover = null;

    const mvhd = pick(kids, "mvhd");
    if (mvhd) {
      const d = await read(mvhd.body, mvhd.body + 32);
      const v1 = d[0] === 1;
      const scale = be32(d, v1 ? 20 : 12);
      const len = v1 ? be64(d, 24) : be32(d, 16);
      if (scale) duration = len / scale;
    }

    async function readIlst(meta) {
      // ISO "meta" boxes have 4 bytes of version/flags before their children; QuickTime ones don't.
      const peek = await read(meta.body, meta.body + 8);
      const off = ascii(peek, 4, 4) === "hdlr" ? 0 : 4;
      const ilst = pick(await children(meta.body + off, meta.end), "ilst");
      if (!ilst) return;
      for (const item of await children(ilst.body, ilst.end)) {
        if (item.type === "covr" && (!withCover || cover)) continue;
        if (item.size > MAX_PICTURE + 4096) continue;
        const body = await read(item.body, item.end);
        let name = "";
        for (let p = 0; p + 16 <= body.length;) {
          const size = be32(body, p);
          const type = ascii(body, p + 4, 4);
          if (size < 8 || p + size > body.length) break;
          if (type === "name") name = utf8.decode(body.subarray(p + 12, p + size));
          if (type === "data") {
            const kind = be32(body, p + 8) & 0xffffff;
            const value = body.subarray(p + 16, p + size);
            if (item.type === "covr") cover = cover || picture(value);
            else if (item.type === "trkn" || item.type === "disk") {
              if (value.length >= 4 && be16(value, 2)) tags[item.type === "trkn" ? "track" : "disc"] = String(be16(value, 2));
            } else if (item.type === "gnre") {
              if (value.length >= 2 && be16(value, 0)) tags.genreId = be16(value, 0) - 1;
            } else if (item.type === "©mvi" && (kind === 21 || kind === 0) && value.length >= 1 && value.length <= 8) {
              let n = 0;
              for (const byte of value) n = n * 256 + byte;
              if (n > 0) tags.seriesIndex = String(n);
            } else if (kind === 1 || kind === 2) {
              const text = clean(kind === 2 ? utf16be.decode(value) : L.decodeLegacy(value));
              const key = item.type === "----"
                ? (/narrat|reader/i.test(name) ? "narrator" : /^series$/i.test(name) ? "series" : /^series[-_ ]?(part|index|number)$/i.test(name) ? "seriesIndex" : /^language$/i.test(name) ? "language" : "")
                : ILST_KEYS[item.type];
              if (key && text && !tags[key]) tags[key] = text;
            }
            break;
          }
          p += size;
        }
      }
    }
    const udta = pick(kids, "udta");
    const udtaKids = udta ? await children(udta.body, udta.end) : [];
    for (const meta of [pick(udtaKids, "meta"), pick(kids, "meta")]) if (meta) await readIlst(meta);

    // Nero chapters (udta/chpl): start times in 100 ns units, UTF-8 titles.
    const chpl = pick(udtaKids, "chpl");
    if (chpl && chpl.size < 1024 * 1024) {
      const d = await read(chpl.body, chpl.end);
      let p = 4 + (d[0] ? 4 : 0);
      const count = d[p++];
      for (let i = 0; i < count && p + 9 <= d.length; i++) {
        const start = be64(d, p) / 1e7;
        const len = d[p + 8];
        chapters.push({ start, title: clean(L.decodeLegacy(d.subarray(p + 9, p + 9 + len))) });
        p += 9 + len;
      }
    }

    // QuickTime chapters: a text track referenced from the audio track's tref/chap.
    try {
      const tracks = [];
      for (const trak of kids.filter((a) => a.type === "trak")) {
        const tk = await children(trak.body, trak.end);
        const t = { id: 0, chap: [], scale: 0, handler: "", minf: null };
        const tkhd = pick(tk, "tkhd");
        if (tkhd) { const d = await read(tkhd.body, tkhd.body + 24); t.id = be32(d, d[0] === 1 ? 20 : 12); }
        const tref = pick(tk, "tref");
        if (tref && tref.size < 4096) {
          for (const r of await children(tref.body, tref.end)) {
            if (r.type !== "chap") continue;
            const d = await read(r.body, r.end);
            for (let p = 0; p + 4 <= d.length; p += 4) t.chap.push(be32(d, p));
          }
        }
        const mdia = pick(tk, "mdia");
        if (mdia) {
          const mk = await children(mdia.body, mdia.end);
          const mdhd = pick(mk, "mdhd");
          if (mdhd) { const d = await read(mdhd.body, mdhd.body + 24); t.scale = be32(d, d[0] === 1 ? 20 : 12); }
          const hdlr = pick(mk, "hdlr");
          if (hdlr) t.handler = ascii(await read(hdlr.body, hdlr.body + 12), 8, 4);
          t.minf = pick(mk, "minf");
        }
        tracks.push(t);
      }
      const audio = tracks.find((t) => t.handler === "soun");
      const chap = audio && tracks.find((t) => audio.chap.includes(t.id) && t.minf && t.scale);
      if (chap) {
        const stbl = pick(await children(chap.minf.body, chap.minf.end), "stbl");
        const st = stbl ? await children(stbl.body, stbl.end) : [];
        const table = async (type) => { const a = pick(st, type); return a && a.size < 4 * 1024 * 1024 ? read(a.body, a.end) : null; };
        const stts = await table("stts"), stsz = await table("stsz"), stsc = await table("stsc");
        const stco = await table("stco"), co64 = stco ? null : await table("co64");
        if (stts && stsz && stsc && (stco || co64)) {
          const times = [];
          let t = 0;
          for (let i = 0, n = be32(stts, 4); i < n && times.length < 3000; i++) {
            const count = be32(stts, 8 + i * 8), delta = be32(stts, 12 + i * 8);
            for (let k = 0; k < count && times.length < 3000; k++) { times.push(t / chap.scale); t += delta; }
          }
          const fixedSize = be32(stsz, 4), sampleCount = Math.min(be32(stsz, 8), 3000);
          const sizeOf = (i) => fixedSize || be32(stsz, 12 + i * 4);
          const chunks = stco ? be32(stco, 4) : be32(co64, 4);
          const chunkOffset = (c) => (stco ? be32(stco, 8 + c * 4) : be64(co64, 8 + c * 8));
          const runs = [];
          for (let i = 0, n = be32(stsc, 4); i < n; i++) runs.push({ first: be32(stsc, 8 + i * 12) - 1, per: be32(stsc, 12 + i * 12) });
          const offsets = [];
          for (let r = 0; r < runs.length && offsets.length < sampleCount; r++) {
            const last = r + 1 < runs.length ? runs[r + 1].first : chunks;
            for (let c = runs[r].first; c < last && offsets.length < sampleCount; c++) {
              let off = chunkOffset(c);
              for (let k = 0; k < runs[r].per && offsets.length < sampleCount; k++) { const i = offsets.length; offsets.push(off); off += sizeOf(i); }
            }
          }
          const qt = [];
          for (let i = 0; i < offsets.length && i < times.length; i++) {
            const d = await read(offsets[i], offsets[i] + Math.min(sizeOf(i), 2048));
            const len = Math.min(be16(d, 0), d.length - 2);
            const raw = d.subarray(2, 2 + Math.max(0, len));
            const title = raw[0] === 0xfe && raw[1] === 0xff ? utf16be.decode(raw.subarray(2)) : L.decodeLegacy(raw);
            qt.push({ start: times[i], title: clean(title) });
          }
          if (qt.length >= chapters.length) chapters = qt;
        }
      }
    } catch { /* unusual layout: keep the Nero chapters, if any */ }
    return { tags, duration, chapters, cover };
  }

  // ---------- Vorbis comments (FLAC, Ogg) ----------
  function vorbisComments(d, p = 0) {
    const out = {};
    if (p + 8 > d.length) return out;
    p += 4 + le32(d, p);
    const n = le32(d, p);
    p += 4;
    for (let i = 0; i < n && p + 4 <= d.length; i++) {
      const len = le32(d, p);
      p += 4;
      const entry = d.subarray(p, p + len);
      p += len;
      const eq = entry.indexOf(0x3d);
      if (eq <= 0) continue;
      const key = utf8.decode(entry.subarray(0, eq)).toUpperCase();
      const raw = entry.subarray(eq + 1);
      (out[key] = out[key] || []).push(key === "METADATA_BLOCK_PICTURE" || key === "COVERART" ? utf8.decode(raw) : L.decodeLegacy(raw));
    }
    return out;
  }
  function flacPicture(d) {
    let p = 4;
    p += 4 + be32(d, p); // MIME type
    p += 4 + be32(d, p); // description
    p += 16; // width, height, depth, colours
    const len = be32(d, p);
    return picture(d.subarray(p + 4, p + 4 + len));
  }
  function fromBase64(s) {
    try {
      const bin = atob(String(s).replace(/\s+/g, ""));
      return Uint8Array.from(bin, (c) => c.charCodeAt(0));
    } catch { return null; }
  }
  function clockToSeconds(s) {
    const m = /^(?:(\d+):)?(\d+):(\d+(?:[.,]\d+)?)$/.exec(String(s).trim());
    return m ? (Number(m[1]) || 0) * 3600 + Number(m[2]) * 60 + Number(m[3].replace(",", ".")) : NaN;
  }
  function fromComments(c, withCover) {
    const one = (...keys) => { for (const k of keys) if (c[k] && c[k][0]) return clean(c[k][0]); return ""; };
    const tags = {
      title: one("TITLE"), album: one("ALBUM"), artist: (c.ARTIST || []).map(clean).filter(Boolean).join(", "),
      albumArtist: one("ALBUMARTIST", "ALBUM ARTIST"), composer: one("COMPOSER"), narrator: one("NARRATOR", "READER", "PERFORMER"),
      year: one("DATE", "YEAR"), genre: one("GENRE"), track: one("TRACKNUMBER"), disc: one("DISCNUMBER"),
      comment: one("COMMENT", "DESCRIPTION"), publisher: one("PUBLISHER", "ORGANIZATION", "LABEL"),
      series: one("SERIES", "MOVEMENTNAME"), seriesIndex: one("SERIESNUMBER", "SERIES-PART", "SERIESPART", "SERIES_INDEX", "MOVEMENT"),
      grouping: one("GROUPING", "CONTENTGROUP"), language: one("LANGUAGE"), description: one("DESCRIPTION", "SUMMARY"),
    };
    const chapters = [];
    for (const key of Object.keys(c)) {
      const m = /^CHAPTER(\d+)$/.exec(key);
      if (!m) continue;
      const start = clockToSeconds(c[key][0]);
      if (Number.isFinite(start)) chapters.push({ start, title: clean((c[key + "NAME"] || [])[0] || "") });
    }
    let cover = null;
    if (withCover) {
      for (const v of c.METADATA_BLOCK_PICTURE || []) { const b = fromBase64(v); if (b && (cover = flacPicture(b))) break; }
      if (!cover) for (const v of c.COVERART || []) { const b = fromBase64(v); if (b && (cover = picture(b))) break; }
    }
    return { tags, chapters, cover };
  }

  // ---------- FLAC ----------
  async function readFlac(blob, opts = {}) {
    const read = windowReader(blob);
    const id3 = await readId3v2(blob, 0, opts);
    let pos = id3 ? id3.size : 0;
    if (ascii(await read(pos, pos + 4), 0, 4) !== "fLaC") throw new Error("Not a FLAC file");
    pos += 4;
    let duration = 0, comments = {}, cover = null;
    for (let n = 0; n < 200; n++) {
      const h = await read(pos, pos + 4);
      if (h.length < 4) break;
      const last = h[0] & 0x80, type = h[0] & 0x7f, len = (h[1] << 16) | (h[2] << 8) | h[3];
      const start = pos + 4;
      if (type === 0) {
        const d = await read(start, start + 18);
        const rate = (d[10] << 12) | (d[11] << 4) | (d[12] >> 4);
        const total = (d[13] & 0x0f) * 4294967296 + be32(d, 14);
        if (rate) duration = total / rate;
      } else if (type === 4 && len < MAX_TAG) comments = vorbisComments(await read(start, start + len));
      else if (type === 6 && opts.withCover && !cover && len < MAX_PICTURE + 4096) cover = flacPicture(await read(start, start + len));
      pos = start + len;
      if (last) break;
    }
    const c = fromComments(comments, opts.withCover);
    const tags = Object.assign({}, (id3 && id3.tags) || {});
    for (const [k, v] of Object.entries(c.tags)) if (v) tags[k] = v;
    return { tags, duration, chapters: c.chapters, cover: cover || c.cover || (id3 && id3.cover) };
  }

  // ---------- Ogg Vorbis / Opus ----------
  async function readOgg(blob, opts = {}) {
    const limit = Math.min(blob.size, opts.withCover ? 8 * 1024 * 1024 : 1024 * 1024);
    const read = windowReader(blob, 512 * 1024);
    const packets = [];
    let parts = [], serial = null, pos = 0, size = 0;
    while (packets.length < 2 && pos + 27 <= limit) {
      const h = await read(pos, pos + 27);
      if (ascii(h, 0, 4) !== "OggS") break;
      const segs = await read(pos + 27, pos + 27 + h[26]);
      const dataStart = pos + 27 + h[26];
      const total = segs.reduce((a, b) => a + b, 0);
      const data = await read(dataStart, dataStart + total);
      if (serial === null) serial = le32(h, 14);
      if (le32(h, 14) === serial) {
        let p = 0;
        for (const s of segs) {
          parts.push(data.subarray(p, p + s));
          p += s;
          size += s;
          if (s < 255) { packets.push(concat(parts)); parts = []; size = 0; if (packets.length >= 2) break; }
        }
        if (size > limit) break;
      }
      pos = dataStart + total;
    }
    if (!packets.length) throw new Error("Not an Ogg file");
    const first = packets[0];
    let rate = 0, preskip = 0, comments = {};
    if (ascii(first, 1, 6) === "vorbis") {
      rate = le32(first, 12);
      if (packets[1] && ascii(packets[1], 1, 6) === "vorbis") comments = vorbisComments(packets[1], 7);
    } else if (ascii(first, 0, 8) === "OpusHead") {
      rate = 48000;
      preskip = le16(first, 10);
      if (packets[1] && ascii(packets[1], 0, 8) === "OpusTags") comments = vorbisComments(packets[1], 8);
    }
    // Length: the granule position of the last page.
    let duration = 0;
    if (rate) {
      const tailStart = Math.max(0, blob.size - 65536);
      const tail = await bytesOf(blob, tailStart, blob.size);
      for (let i = tail.length - 27; i >= 0; i--) {
        if (tail[i] === 0x4f && tail[i + 1] === 0x67 && tail[i + 2] === 0x67 && tail[i + 3] === 0x53 && le32(tail, i + 14) === serial) {
          const granule = le64(tail, i + 6);
          if (granule > 0 && granule < 2 ** 52) { duration = Math.max(0, granule - preskip) / rate; break; }
        }
      }
    }
    const c = fromComments(comments, opts.withCover);
    return { tags: c.tags, duration, chapters: c.chapters, cover: c.cover };
  }

  // ---------- WAV ----------
  async function readWav(blob, opts = {}) {
    const read = windowReader(blob);
    const h = await read(0, 12);
    if (ascii(h, 0, 4) !== "RIFF" || ascii(h, 8, 4) !== "WAVE") throw new Error("Not a WAV file");
    const tags = {};
    let pos = 12, byteRate = 0, dataSize = 0, id3 = null;
    for (let n = 0; n < 200 && pos + 8 <= blob.size; n++) {
      const c = await read(pos, pos + 8);
      const id = ascii(c, 0, 4), size = le32(c, 4);
      if (id === "fmt ") byteRate = le32(await read(pos + 8, pos + 24), 8);
      else if (id === "data") dataSize = Math.min(size, blob.size - pos - 8);
      else if (id === "LIST" && size < 1024 * 1024) {
        const d = await read(pos + 8, pos + 8 + size);
        if (ascii(d, 0, 4) === "INFO") {
          const names = { INAM: "title", IART: "artist", IPRD: "album", ICRD: "year", IGNR: "genre", ICMT: "comment" };
          for (let p = 4; p + 8 <= d.length;) {
            const key = ascii(d, p, 4), len = le32(d, p + 4);
            if (names[key]) tags[names[key]] = clean(L.decodeLegacy(d.subarray(p + 8, p + 8 + len)));
            p += 8 + len + (len & 1);
          }
        }
      } else if (/^id3 $/i.test(id)) id3 = await readId3v2(blob, pos + 8, opts);
      pos += 8 + size + (size & 1);
    }
    if (id3) for (const [k, v] of Object.entries(id3.tags)) if (v && !tags[k]) tags[k] = v;
    return { tags, duration: byteRate ? dataSize / byteRate : 0, chapters: id3 ? id3.chapters : [], cover: id3 ? id3.cover : null };
  }

  // ---------- WMA (ASF) ----------
  const guid = (s) => { const h = s.replace(/-/g, ""); const b = []; for (let i = 0; i < 32; i += 2) b.push(parseInt(h.slice(i, i + 2), 16)); return [3, 2, 1, 0, 5, 4, 7, 6, 8, 9, 10, 11, 12, 13, 14, 15].map((i) => b[i]); };
  const ASF_HEADER = guid("75B22630-668E-11CF-A6D9-00AA0062CE6C");
  const ASF_FILE = guid("8CABDCA1-A947-11CF-8EE4-00C00C205365");
  const ASF_CONTENT = guid("75B22633-668E-11CF-A6D9-00AA0062CE6C");
  const ASF_EXTENDED = guid("D2D0A440-E307-11D2-97F0-00A0C95EA850");
  const sameGuid = (b, o, g) => g.every((x, i) => b[o + i] === x);
  async function readAsf(blob) {
    const head = await bytesOf(blob, 0, 30);
    if (!sameGuid(head, 0, ASF_HEADER)) throw new Error("Not a WMA file");
    const size = Math.min(le64(head, 16), 4 * 1024 * 1024);
    const b = await bytesOf(blob, 0, size);
    const count = le32(b, 24);
    const tags = {};
    let duration = 0;
    const str = (o, n) => clean(utf16le.decode(b.subarray(o, o + n)));
    for (let i = 0, p = 30; i < count && p + 24 <= b.length; i++) {
      const len = le64(b, p + 16);
      if (len < 24) break;
      if (sameGuid(b, p, ASF_FILE)) duration = Math.max(0, le64(b, p + 64) / 1e7 - le64(b, p + 80) / 1000);
      else if (sameGuid(b, p, ASF_CONTENT)) {
        const tl = le16(b, p + 24), al = le16(b, p + 26), cl = le16(b, p + 28), dl = le16(b, p + 30);
        tags.title = tags.title || str(p + 34, tl);
        tags.artist = tags.artist || str(p + 34 + tl, al);
        tags.comment = tags.comment || str(p + 34 + tl + al + cl, dl);
      } else if (sameGuid(b, p, ASF_EXTENDED)) {
        // Windows names (WM/Year…) and the plain ones other tools write (title, date, Description…).
        const names = {
          "wm/albumtitle": "album", "wm/albumartist": "albumArtist", "wm/composer": "composer", "wm/year": "year", date: "year",
          "wm/genre": "genre", "wm/tracknumber": "track", "wm/partofset": "disc", "wm/publisher": "publisher",
          title: "title", author: "artist", description: "comment", narrator: "narrator",
        };
        let q = p + 26;
        for (let k = 0, n = le16(b, p + 24); k < n && q + 6 <= p + len; k++) {
          const nl = le16(b, q), name = str(q + 2, nl).toLowerCase();
          const type = le16(b, q + 2 + nl), vl = le16(b, q + 4 + nl), v = q + 6 + nl;
          const key = names[name];
          if (key && !tags[key]) tags[key] = type === 0 ? str(v, vl) : type === 3 ? String(le32(b, v)) : type === 5 ? String(le16(b, v)) : "";
          q = v + vl;
        }
      }
      p += len;
    }
    return { tags, duration, chapters: [], cover: null };
  }

  // ---------- Public API ----------
  const NOT_A_GENRE = /^(audio ?books?|books? & spoken|spoken( word)?|speech|аудиокниг\S*|радиоспектакль|other|misc|unknown|\(\d+\))$/i;
  const ID3_GENRES = { 101: "Speech", 183: "Audiobook", 186: "Audiobook" };
  /** Series from series tags, or a grouping like "Discworld, Book 8" / "Дозоры #1". */
  function seriesOf(t) {
    let series = clean(t.series), index = Number(String(t.seriesIndex || "").replace(",", ".").replace(/^\D+/, "")) || null;
    if (!series && t.grouping) {
      const g = /^(.*?\p{L}.*?)[\s,]*(?:#|№|book|vol\.?|volume|part|книга|кн\.?|том|часть)\s*(\d{1,4}(?:\.\d+)?)$/iu.exec(clean(t.grouping));
      if (g) { series = g[1].replace(/[\s,:;-]+$/, ""); index = Number(g[2]); }
    }
    return { series, seriesIndex: series ? index : null };
  }
  /** The publisher's summary: a description tag, or a long comment that isn't just "Read by …". */
  function descriptionOf(t) {
    const keep = (v) => L.cleanDescription(L.repairMojibake(String(v || "").replace(/\0[\s\S]*$/, "").replace(/^\ufeff/, "")));
    const d = keep(t.longDescription || t.description);
    if (d.length >= 20) return d;
    const c = keep(t.comment);
    return c.length >= 60 && !/^(read by|narrated by|читает|чтец)\b/i.test(c) ? c : "";
  }
  function firstNumber(s) { const m = /\d+/.exec(String(s || "")); return m ? Number(m[0]) : null; }
  function readByFrom(text) {
    const m = /(?:^|[\s(,;])(?:read by|narrated by|narrator:?|reader:?|читает|читают|чтец:?|исполнитель:?|исполняет)\s+([^,;()\n]{3,60})/i.exec(String(text || ""));
    return m ? m[1].trim().replace(/[.\s]+$/, "") : "";
  }

  /** Which reader handles the file: by its first bytes, falling back to the file extension. */
  async function sniff(blob, ext) {
    const h = await bytesOf(blob, 0, 16);
    if (ascii(h, 0, 4) === "fLaC") return "flac";
    if (ascii(h, 0, 4) === "OggS") return "ogg";
    if (ascii(h, 0, 4) === "RIFF" && ascii(h, 8, 4) === "WAVE") return "wav";
    if (ascii(h, 4, 4) === "ftyp") return "mp4";
    if (sameGuid(h, 0, ASF_HEADER)) return "asf";
    if (ascii(h, 0, 3) === "ID3") return ext === "aac" ? "aac" : ext === "flac" ? "flac" : "mp3";
    if (h[0] === 0xff && (h[1] & 0xf6) === 0xf0) return "aac";
    return { m4b: "mp4", m4a: "mp4", mp4: "mp4", flac: "flac", ogg: "ogg", oga: "ogg", opus: "ogg", wav: "wav", wma: "asf", aac: "aac" }[ext] || "mp3";
  }

  /**
   * Read an audio file's tags. Returns { title, album, artist, albumArtist, composer, narrator, year,
   * genre, track, disc, comment, publisher, duration (seconds), chapters: [{ start, title }],
   * cover: { bytes, type } | null }. `blob` is a Blob/File or anything with size, slice() and arrayBuffer().
   */
  async function readAudioMetadata(blob, ext, { withCover = false } = {}) {
    const kind = await sniff(blob, String(ext || "").toLowerCase());
    const opts = { withCover };
    const res = kind === "mp4" ? await readMp4(blob, opts) : kind === "flac" ? await readFlac(blob, opts) : kind === "ogg" ? await readOgg(blob, opts)
      : kind === "wav" ? await readWav(blob, opts) : kind === "asf" ? await readAsf(blob, opts) : await readMpeg(blob, opts, { adts: kind === "aac" });
    const t = res.tags || {};
    const duration = Number.isFinite(res.duration) && res.duration > 0 ? Math.round(res.duration * 1000) / 1000 : 0;
    let genre = String(t.genre || "").replace(/^\((\d+)\)\s*/, (m, n) => (ID3_GENRES[n] ? ID3_GENRES[n] : "")).trim();
    if (!genre && Number.isFinite(t.genreId)) genre = ID3_GENRES[t.genreId] || "";
    if (NOT_A_GENRE.test(genre)) genre = "";
    // Chapters: in order, inside the file, and only when there are at least two.
    let chapters = (res.chapters || []).filter((c) => Number.isFinite(c.start) && c.start >= 0 && (!duration || c.start < duration));
    chapters.sort((a, b) => a.start - b.start);
    chapters = chapters.filter((c, i) => i === 0 || c.start - chapters[i - 1].start > 0.5);
    if (chapters.length < 2) chapters = [];
    chapters = chapters.map((c, i) => ({ start: Math.round(c.start * 1000) / 1000, title: c.title || `Chapter ${i + 1}` }));
    const year = /\b(1[5-9]|20)\d{2}\b/.exec(String(t.year || ""));
    return {
      title: clean(t.title), album: clean(t.album), artist: clean(t.artist), albumArtist: clean(t.albumArtist),
      composer: clean(t.composer), narrator: clean(t.narrator) || readByFrom(t.comment) || readByFrom(t.description),
      year: year ? Number(year[0]) : null, genre, track: firstNumber(t.track), disc: firstNumber(t.disc),
      comment: clean(t.comment || t.description).slice(0, 2000), publisher: clean(t.publisher),
      ...seriesOf(t),
      language: L.normalizeLanguage(t.language),
      description: descriptionOf(t),
      duration, chapters, cover: withCover ? res.cover || null : null,
    };
  }

  const api = { readAudioMetadata, readId3v2, readMp4, readFlac, readOgg, readWav, readByFrom, clockToSeconds, NOT_A_GENRE };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.AudioMeta = api;
})(typeof window !== "undefined" ? window : globalThis);
