/* DjVu structure without rendering: page directory, bookmarks (table of contents), title/author
 * metadata and the hidden text layer — for the library (titles, ISBNs) and the reader's contents.
 * Pages themselves are drawn by djvu-rs (vendor/djvu). Exposes window.DjvuInfo / module.exports.
 *
 * The ZP arithmetic decoder and the BZZ decompressor follow djvu-rs (crates djvu-zp and djvu-bzz,
 * MIT licence, Copyright (c) the djvu-rs authors, https://github.com/matyushkin/djvu-rs); the ZP
 * state tables are the constants of the DjVu v3 specification. */
(function (root) {
  "use strict";

  // ---------- ZP decoder ----------
  const PROB = new Uint16Array([
    0x8000, 0x8000, 0x8000, 0x6bbd, 0x6bbd, 0x5d45, 0x5d45, 0x51b9, 0x51b9, 0x4813, 0x4813, 0x3fd5, 0x3fd5, 0x38b1, 0x38b1, 0x3275,
    0x3275, 0x2cfd, 0x2cfd, 0x2825, 0x2825, 0x23ab, 0x23ab, 0x1f87, 0x1f87, 0x1bbb, 0x1bbb, 0x1845, 0x1845, 0x1523, 0x1523, 0x1253,
    0x1253, 0x0fcf, 0x0fcf, 0x0d95, 0x0d95, 0x0b9d, 0x0b9d, 0x09e3, 0x09e3, 0x0861, 0x0861, 0x0711, 0x0711, 0x05f1, 0x05f1, 0x04f9,
    0x04f9, 0x0425, 0x0425, 0x0371, 0x0371, 0x02d9, 0x02d9, 0x0259, 0x0259, 0x01ed, 0x01ed, 0x0193, 0x0193, 0x0149, 0x0149, 0x010b,
    0x010b, 0x00d5, 0x00d5, 0x00a5, 0x00a5, 0x007b, 0x007b, 0x0057, 0x0057, 0x003b, 0x003b, 0x0023, 0x0023, 0x0013, 0x0013, 0x0007,
    0x0007, 0x0001, 0x0001, 0x5695, 0x24ee, 0x8000, 0x0d30, 0x481a, 0x0481, 0x3579, 0x017a, 0x24ef, 0x007b, 0x1978, 0x0028, 0x10ca,
    0x000d, 0x0b5d, 0x0034, 0x078a, 0x00a0, 0x050f, 0x0117, 0x0358, 0x01ea, 0x0234, 0x0144, 0x0173, 0x0234, 0x00f5, 0x0353, 0x00a1,
    0x05c5, 0x011a, 0x03cf, 0x01aa, 0x0285, 0x0286, 0x01ab, 0x03d3, 0x011a, 0x05c5, 0x00ba, 0x08ad, 0x007a, 0x0ccc, 0x01eb, 0x1302,
    0x02e6, 0x1b81, 0x045e, 0x24ef, 0x0690, 0x2865, 0x09de, 0x3987, 0x0dc8, 0x2c99, 0x10ca, 0x3b5f, 0x0b5d, 0x5695, 0x078a, 0x8000,
    0x050f, 0x24ee, 0x0358, 0x0d30, 0x0234, 0x0481, 0x0173, 0x017a, 0x00f5, 0x007b, 0x00a1, 0x0028, 0x011a, 0x000d, 0x01aa, 0x0034,
    0x0286, 0x00a0, 0x03d3, 0x0117, 0x05c5, 0x01ea, 0x08ad, 0x0144, 0x0ccc, 0x0234, 0x1302, 0x0353, 0x1b81, 0x05c5, 0x24ef, 0x03cf,
    0x2b74, 0x0285, 0x201d, 0x01ab, 0x1715, 0x011a, 0x0fb7, 0x00ba, 0x0a67, 0x01eb, 0x06e7, 0x02e6, 0x0496, 0x045e, 0x030d, 0x0690,
    0x0206, 0x09de, 0x0155, 0x0dc8, 0x00e1, 0x2b74, 0x0094, 0x201d, 0x0188, 0x1715, 0x0252, 0x0fb7, 0x0383, 0x0a67, 0x0547, 0x06e7,
    0x07e2, 0x0496, 0x0bc0, 0x030d, 0x1178, 0x0206, 0x19da, 0x0155, 0x24ef, 0x00e1, 0x320e, 0x0094, 0x432a, 0x0188, 0x447d, 0x0252,
    0x5ece, 0x0383, 0x8000, 0x0547, 0x481a, 0x07e2, 0x3579, 0x0bc0, 0x24ef, 0x1178, 0x1978, 0x19da, 0x2865, 0x24ef, 0x3987, 0x320e,
    0x2c99, 0x432a, 0x3b5f, 0x447d, 0x5695, 0x5ece, 0x8000, 0x8000, 0x5695, 0x481a, 0x481a,
  ]);
  const THRESHOLD = new Uint16Array([
    0x0000, 0x0000, 0x0000, 0x10a5, 0x10a5, 0x1f28, 0x1f28, 0x2bd3, 0x2bd3, 0x36e3, 0x36e3, 0x408c, 0x408c, 0x48fd, 0x48fd, 0x505d,
    0x505d, 0x56d0, 0x56d0, 0x5c71, 0x5c71, 0x615b, 0x615b, 0x65a5, 0x65a5, 0x6962, 0x6962, 0x6ca2, 0x6ca2, 0x6f74, 0x6f74, 0x71e6,
    0x71e6, 0x7404, 0x7404, 0x75d6, 0x75d6, 0x7768, 0x7768, 0x78c2, 0x78c2, 0x79ea, 0x79ea, 0x7ae7, 0x7ae7, 0x7bbe, 0x7bbe, 0x7c75,
    0x7c75, 0x7d0f, 0x7d0f, 0x7d91, 0x7d91, 0x7dfe, 0x7dfe, 0x7e5a, 0x7e5a, 0x7ea6, 0x7ea6, 0x7ee6, 0x7ee6, 0x7f1a, 0x7f1a, 0x7f45,
    0x7f45, 0x7f6b, 0x7f6b, 0x7f8d, 0x7f8d, 0x7faa, 0x7faa, 0x7fc3, 0x7fc3, 0x7fd7, 0x7fd7, 0x7fe7, 0x7fe7, 0x7ff2, 0x7ff2, 0x7ffa,
    0x7ffa, 0x7fff, 0x7fff, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000,
    0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000,
    0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000,
    0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000,
    0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000,
    0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000,
    0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000,
    0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000,
    0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000,
    0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000,
    0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000,
  ]);
  const MPS_NEXT = new Uint8Array([
    84, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17,
    18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33,
    34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49,
    50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63, 64, 65,
    66, 67, 68, 69, 70, 71, 72, 73, 74, 75, 76, 77, 78, 79, 80, 81,
    82, 81, 82, 9, 86, 5, 88, 89, 90, 91, 92, 93, 94, 95, 96, 97,
    82, 99, 76, 101, 70, 103, 66, 105, 106, 107, 66, 109, 60, 111, 56, 69,
    114, 65, 116, 61, 118, 57, 120, 53, 122, 49, 124, 43, 72, 39, 60, 33,
    56, 29, 52, 23, 48, 23, 42, 137, 38, 21, 140, 15, 142, 9, 144, 141,
    146, 147, 148, 149, 150, 151, 152, 153, 154, 155, 70, 157, 66, 81, 62, 75,
    58, 69, 54, 65, 50, 167, 44, 65, 40, 59, 34, 55, 30, 175, 24, 177,
    178, 179, 180, 181, 182, 183, 184, 69, 186, 59, 188, 55, 190, 51, 192, 47,
    194, 41, 196, 37, 198, 199, 72, 201, 62, 203, 58, 205, 54, 207, 50, 209,
    46, 211, 40, 213, 36, 215, 30, 217, 26, 219, 20, 71, 14, 61, 14, 57,
    8, 53, 228, 49, 230, 45, 232, 39, 234, 35, 138, 29, 24, 25, 240, 19,
    22, 13, 16, 13, 10, 7, 244, 249, 10, 89, 230,
  ]);
  const LPS_NEXT = new Uint8Array([
    145, 4, 3, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13,
    14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29,
    30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45,
    46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61,
    62, 63, 64, 65, 66, 67, 68, 69, 70, 71, 72, 73, 74, 75, 76, 77,
    78, 79, 80, 85, 226, 6, 176, 143, 138, 141, 112, 135, 104, 133, 100, 129,
    98, 127, 72, 125, 102, 123, 60, 121, 110, 119, 108, 117, 54, 115, 48, 113,
    134, 59, 132, 55, 130, 51, 128, 47, 126, 41, 62, 37, 66, 31, 54, 25,
    50, 131, 46, 17, 40, 15, 136, 7, 32, 139, 172, 9, 170, 85, 168, 248,
    166, 247, 164, 197, 162, 95, 160, 173, 158, 165, 156, 161, 60, 159, 56, 71,
    52, 163, 48, 59, 42, 171, 38, 169, 32, 53, 26, 47, 174, 193, 18, 191,
    222, 189, 218, 187, 216, 185, 214, 61, 212, 53, 210, 49, 208, 45, 206, 39,
    204, 195, 202, 31, 200, 243, 64, 239, 56, 237, 52, 235, 48, 233, 44, 231,
    38, 229, 34, 227, 28, 225, 22, 223, 16, 221, 220, 63, 8, 55, 224, 51,
    2, 47, 87, 43, 246, 37, 244, 33, 238, 27, 236, 21, 16, 15, 8, 241,
    242, 7, 10, 245, 2, 1, 83, 250, 2, 143, 246,
  ]);
  function leadingOnes16(a) {
    let n = 0;
    for (let m = 0x8000; m && (a & m); m >>>= 1) n++;
    return n;
  }
  class ZpDecoder {
    constructor(data) {
      if (data.length < 2) throw new Error("ZP data too short");
      this.data = data;
      this.pos = 0;
      this.a = 0;
      this.bitBuf = 0;
      this.bitCount = 0;
      const high = this.readByte(), low = this.readByte();
      this.c = (high << 8) | low;
      this.refill();
      this.fence = Math.min(this.c, 0x7fff);
    }
    readByte() {
      const b = this.pos < this.data.length ? this.data[this.pos] : 0xff;
      this.pos++;
      if (this.pos > this.data.length + 64) throw new Error("Truncated DjVu data");
      return b;
    }
    refill() {
      while (this.bitCount <= 24) {
        this.bitBuf = ((this.bitBuf << 8) | this.readByte()) >>> 0;
        this.bitCount += 8;
      }
    }
    renorm() {
      const shift = leadingOnes16(this.a);
      this.bitCount -= shift;
      this.a = (this.a << shift) & 0xffff;
      const mask = (1 << shift) - 1;
      this.c = ((this.c << shift) | ((this.bitBuf >>> this.bitCount) & mask)) & 0xffff;
      if (this.bitCount < 16) this.refill();
      this.fence = Math.min(this.c, 0x7fff);
    }
    shiftOne(z) {
      this.bitCount -= 1;
      this.a = (z << 1) & 0xffff;
      this.c = ((this.c << 1) | ((this.bitBuf >>> this.bitCount) & 1)) & 0xffff;
      if (this.bitCount < 16) this.refill();
      this.fence = Math.min(this.c, 0x7fff);
    }
    /** One bit with an adaptive context (ctx is a Uint8Array, i the context's index). */
    bit(ctx, i) {
      const state = ctx[i];
      const mps = state & 1;
      const z = this.a + PROB[state];
      if (z <= this.fence) { this.a = z; return mps; }
      const zc = Math.min(z, 0x6000 + ((this.a + z) >>> 2));
      if (zc > this.c) {
        const complement = 0x10000 - zc;
        this.a = (this.a + complement) & 0xffff;
        this.c = (this.c + complement) & 0xffff;
        ctx[i] = LPS_NEXT[state];
        this.renorm();
        return 1 - mps;
      }
      if (this.a >= THRESHOLD[state]) ctx[i] = MPS_NEXT[state];
      this.shiftOne(zc);
      return mps;
    }
    /** One bit with probability 1/2. */
    passthrough() {
      const z = (0x8000 + (this.a >>> 1)) & 0xffff;
      if (z > this.c) {
        const complement = 0x10000 - z;
        this.a = (this.a + complement) & 0xffff;
        this.c = (this.c + complement) & 0xffff;
        this.renorm();
        return 1;
      }
      this.shiftOne(z);
      return 0;
    }
  }

  // ---------- BZZ (Burrows–Wheeler + ZP) ----------
  const MAX_BZZ_OUTPUT = 64 * 1024 * 1024;
  function bzzDecode(data) {
    const zp = new ZpDecoder(data);
    const ctx = new Uint8Array(300);
    const parts = [];
    let total = 0;
    for (;;) {
      let n = 1;
      while (n < (1 << 24)) n = (n << 1) | zp.passthrough();
      const size = n - (1 << 24);
      if (!size) break;
      if (size > 4 * 1024 * 1024 || total + size > MAX_BZZ_OUTPUT) throw new Error("BZZ block too large");
      parts.push(bzzBlock(zp, ctx, size));
      total += size - 1;
    }
    const out = new Uint8Array(total);
    let p = 0;
    for (const b of parts) { out.set(b, p); p += b.length; }
    return out;
  }
  function bzzBlock(zp, ctx, size) {
    const bits = (base, nBits) => {
      let n = 1;
      const limit = 1 << nBits;
      while (n < limit) n = (n << 1) | zp.bit(ctx, base - 1 + n);
      return n - limit;
    };
    let freqShift = 0;
    if (zp.passthrough()) { freqShift++; if (zp.passthrough()) freqShift++; }
    const mtf = new Uint8Array(256);
    for (let i = 0; i < 256; i++) mtf[i] = i;
    const freq = new Uint32Array(4);
    let freqAdd = 4, last = 3, marker = -1;
    const bwt = new Uint8Array(size);
    for (let k = 0; k < size; k++) {
      const id = Math.min(last, 2);
      let pos, off = 0;
      if (zp.bit(ctx, off + id)) pos = 0;
      else if (zp.bit(ctx, (off += 3) + id)) pos = 1;
      else {
        off += 3;
        pos = 256;
        for (let nb = 1, base = 2; nb <= 7; nb++, base <<= 1) {
          if (zp.bit(ctx, off)) { pos = base + bits(off + 1, nb); break; }
          off += 1 << nb;
        }
      }
      last = pos;
      if (pos === 256) { bwt[k] = 0; marker = k; continue; }
      const sym = mtf[pos];
      bwt[k] = sym;
      freqAdd = (freqAdd + (freqAdd >>> freqShift)) >>> 0;
      if (freqAdd > 0x10000000) {
        freqAdd >>>= 24;
        for (let f = 0; f < 4; f++) freq[f] >>>= 24;
      }
      let combined = freqAdd;
      if (pos < 4) combined = Math.min(0xffffffff, combined + freq[pos]);
      let at = pos;
      if (at >= 4) { mtf.copyWithin(4, 3, at); at = 3; }
      while (at > 0 && combined >= freq[at - 1]) {
        mtf[at] = mtf[at - 1];
        freq[at] = freq[at - 1];
        at--;
      }
      mtf[at] = sym;
      freq[at] = combined;
    }
    if (marker < 0) throw new Error("BZZ block without marker");
    // Inverse Burrows–Wheeler transform.
    const count = new Uint32Array(256);
    const rank = new Uint32Array(size);
    for (let i = 0; i < size; i++) {
      if (i === marker) continue;
      const v = bwt[i];
      rank[i] = ((v << 24) | (count[v] & 0xffffff)) >>> 0;
      count[v]++;
    }
    const start = new Uint32Array(256);
    let running = 1;
    for (let v = 0; v < 256; v++) { start[v] = running; running += count[v]; }
    const out = new Uint8Array(size - 1);
    let follow = 0;
    for (let remaining = size - 1; remaining > 0;) {
      const enc = rank[follow];
      const v = enc >>> 24;
      out[--remaining] = v;
      follow = start[v] + (enc & 0xffffff);
      if (follow >= size) throw new Error("Bad BZZ data");
    }
    return out;
  }

  // ---------- IFF structure ----------
  const utf8 = new TextDecoder("utf-8");
  const ascii = (b, o, n) => String.fromCharCode(...b.subarray(o, o + n));
  const be32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
  const be24 = (b, o) => (b[o] << 16) | (b[o + 1] << 8) | b[o + 2];
  const be16 = (b, o) => (b[o] << 8) | b[o + 1];
  async function bytesAt(blob, start, end) {
    return new Uint8Array(await blob.slice(start, Math.min(end, blob.size)).arrayBuffer());
  }
  /** The chunks directly inside a FORM: [{ id, offset (of its data), size }]. */
  async function formChunks(blob, formOffset) {
    const head = await bytesAt(blob, formOffset, formOffset + 12);
    if (ascii(head, 0, 4) !== "FORM") throw new Error("Not a DjVu FORM");
    const end = Math.min(blob.size, formOffset + 8 + be32(head, 4));
    const chunks = [];
    let p = formOffset + 12;
    // Read the chunk headers through a window, so a page costs one or two reads.
    let win = await bytesAt(blob, p, Math.min(end, p + 64 * 1024)), winStart = p;
    while (p + 8 <= end && chunks.length < 1000) {
      if (p + 8 > winStart + win.length) { win = await bytesAt(blob, p, Math.min(end, p + 64 * 1024)); winStart = p; }
      const o = p - winStart;
      const id = ascii(win, o, 4), size = be32(win, o + 4);
      chunks.push({ id, offset: p + 8, size, kind: id === "FORM" ? ascii(await bytesAt(blob, p + 8, p + 12), 0, 4) : "" });
      p += 8 + size + (size & 1);
    }
    return chunks;
  }

  /**
   * The document's layout: { kind: "single" | "bundled" | "indirect", pageCount,
   * files: [{ id, name, title, type: "page"|"include"|"thumbnails"|"shared", offset (bundled), size }],
   * pages: [file index of each page], outline: [{ title, url, depth }] }.
   */
  async function readStructure(blob) {
    const head = await bytesAt(blob, 0, 16);
    if (ascii(head, 0, 4) !== "AT&T" || ascii(head, 4, 4) !== "FORM") throw new Error("Not a DjVu file");
    const type = ascii(head, 12, 4);
    if (type === "DJVU") return { kind: "single", pageCount: 1, files: [{ id: "", type: "page", offset: 4, size: blob.size - 4 }], pages: [0], outline: [], rootForm: 4 };
    if (type !== "DJVM") throw new Error("Not a DjVu document");
    const chunks = await formChunks(blob, 4);
    const dirm = chunks.find((c) => c.id === "DIRM");
    if (!dirm) throw new Error("DjVu directory missing");
    const d = await bytesAt(blob, dirm.offset, dirm.offset + dirm.size);
    const bundled = (d[0] & 0x80) !== 0;
    const n = be16(d, 1);
    let p = 3;
    const offsets = [];
    if (bundled) { for (let i = 0; i < n; i++, p += 4) offsets.push(be32(d, p)); }
    const meta = bzzDecode(d.subarray(p));
    const files = [];
    let q = 0;
    for (let i = 0; i < n; i++, q += 3) files.push({ size: be24(meta, q), offset: bundled ? offsets[i] : -1 });
    const flags = [];
    for (let i = 0; i < n; i++) flags.push(meta[q++]);
    const str = () => { const e = meta.indexOf(0, q); const s = utf8.decode(meta.subarray(q, e < 0 ? meta.length : e)); q = e < 0 ? meta.length : e + 1; return s; };
    const TYPES = ["include", "page", "thumbnails", "shared"];
    for (let i = 0; i < n; i++) {
      const f = files[i];
      f.id = str();
      f.name = flags[i] & 0x80 ? str() : f.id;
      f.title = flags[i] & 0x40 ? str() : f.id;
      f.type = TYPES[flags[i] & 0x3f] || "include";
    }
    const pages = [];
    files.forEach((f, i) => { if (f.type === "page") pages.push(i); });
    let outline = [];
    const navm = chunks.find((c) => c.id === "NAVM");
    if (navm) {
      try { outline = parseNavm(bzzDecode(await bytesAt(blob, navm.offset, navm.offset + navm.size))); } catch { /* damaged outline */ }
    }
    return { kind: bundled ? "bundled" : "indirect", pageCount: pages.length, files, pages, outline };
  }

  /** NAVM bookmarks: a count, then each entry in order: children count, title, link. */
  function parseNavm(b) {
    const out = [];
    let p = 2;
    const total = be16(b, 0);
    const readEntry = (depth) => {
      if (p + 7 > b.length || out.length >= total) return;
      const children = b[p];
      const tl = be24(b, p + 1);
      const title = utf8.decode(b.subarray(p + 4, p + 4 + tl));
      p += 4 + tl;
      const ul = be24(b, p);
      const url = utf8.decode(b.subarray(p + 3, p + 3 + ul));
      p += 3 + ul;
      out.push({ title: title.replace(/\s+/g, " ").trim(), url, depth });
      for (let i = 0; i < children; i++) readEntry(depth + 1);
    };
    while (out.length < total && p < b.length) readEntry(0);
    return out;
  }
  /** The page (0-based) a bookmark link points to: "#12" (page number) or "#p0012.djvu" (file id). */
  function linkPage(structure, url) {
    const target = String(url || "").replace(/^#/, "");
    if (/^\d+$/.test(target)) return Math.min(structure.pageCount - 1, Math.max(0, Number(target) - 1));
    const idx = structure.files.findIndex((f) => f.id === target || f.name === target || f.title === target);
    const page = structure.pages.indexOf(idx);
    return page >= 0 ? page : -1;
  }

  // ---------- Annotations (metadata) ----------
  /** Strings in DjVu annotations: "…" with C escapes (\\" \\\\ \\n \\ooo octal UTF-8 bytes). */
  function unescapeAnno(s) {
    const bytes = [];
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch !== "\\") { for (const b of new TextEncoder().encode(ch)) bytes.push(b); continue; }
      const n = s[++i];
      if (/[0-7]/.test(n)) {
        let oct = n;
        while (oct.length < 3 && /[0-7]/.test(s[i + 1])) oct += s[++i];
        bytes.push(parseInt(oct, 8) & 0xff);
      } else bytes.push(...new TextEncoder().encode({ n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", v: "\v", a: "\x07" }[n] ?? n));
    }
    return utf8.decode(Uint8Array.from(bytes));
  }
  /** The (metadata (key "value") …) block of annotations: { title, author, year, … } (keys lowercased). */
  function parseMetadata(text) {
    const out = {};
    const start = /\(\s*metadata\b/i.exec(text);
    if (!start) return out;
    const entry = /\s*\(\s*([A-Za-z][\w-]*)\s+"((?:\\[\s\S]|[^"\\])*)"\s*\)/y;
    entry.lastIndex = start.index + start[0].length;
    for (let m; (m = entry.exec(text));) out[m[1].toLowerCase()] = unescapeAnno(m[2]).trim();
    return out;
  }

  /** The hidden text of a TXTa/TXTz chunk (without the word positions). */
  function hiddenText(b) {
    if (b.length < 3) return "";
    const len = be24(b, 0);
    return utf8.decode(b.subarray(3, 3 + Math.min(len, b.length - 3)));
  }
  async function chunkData(blob, c) {
    const raw = await bytesAt(blob, c.offset, c.offset + c.size);
    return /z$/.test(c.id) ? bzzDecode(raw) : raw;
  }

  /**
   * Title, author… from the document's annotations, the text of its first pages (for an ISBN),
   * the page count and the bookmarks. Pages are read only as far as needed.
   */
  async function readInfo(blob, { textPages = 8 } = {}) {
    const st = await readStructure(blob);
    const meta = {};
    const texts = [];
    const visit = async (formOffset, wantText) => {
      for (const c of await formChunks(blob, formOffset)) {
        try {
          if (c.id === "ANTa" || c.id === "ANTz") {
            const m = parseMetadata(utf8.decode(await chunkData(blob, c)));
            for (const [k, v] of Object.entries(m)) if (v && !meta[k]) meta[k] = v;
          } else if (wantText && (c.id === "TXTa" || c.id === "TXTz") && c.size < 4 * 1024 * 1024) {
            texts.push(hiddenText(await chunkData(blob, c)));
          }
        } catch { /* damaged chunk */ }
      }
    };
    if (st.kind === "single") await visit(4, true);
    else if (st.kind === "bundled") {
      // Shared annotations hold the document's metadata; then the first pages.
      for (const f of st.files) if (f.type === "shared" || (f.type === "include" && f.size < 256 * 1024)) await visit(f.offset, false);
      for (const i of st.pages.slice(0, textPages)) await visit(st.files[i].offset, true);
      for (const i of st.pages.slice(-2)) if (st.pages.indexOf(i) >= textPages) await visit(st.files[i].offset, true);
    }
    const outline = st.outline.map((o) => ({ title: o.title, depth: o.depth, page: linkPage(st, o.url) })).filter((o) => o.title && o.page >= 0);
    return { ...meta, kind: st.kind, pageCount: st.pageCount, outline, text: texts.join("\n"), files: st.files, pages: st.pages };
  }

  const api = { bzzDecode, readStructure, readInfo, parseNavm, parseMetadata, linkPage, ZpDecoder };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.DjvuInfo = api;
})(typeof window !== "undefined" ? window : globalThis);
