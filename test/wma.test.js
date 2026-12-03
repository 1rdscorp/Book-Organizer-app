const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const W = require("../electron/wma.js");

// The 3-second WMA 2 fixture (8 kHz mono, Russian tags) from test/fixtures/audio.
const FILE = path.join(__dirname, "fixtures", "audio", "book.wma");
async function read(stream) {
  const reader = stream.getReader();
  const parts = [];
  for (;;) { const { done, value } = await reader.read(); if (done) break; parts.push(Buffer.from(value)); }
  return Buffer.concat(parts);
}
const rms = (pcm) => { let s = 0; const n = pcm.length >> 1; for (let i = 0; i < n; i++) s += pcm.readInt16LE(i * 2) ** 2; return Math.sqrt(s / n); };

test("WMA layout: format, length and packets", async () => {
  const info = await W.wmaInfo(FILE);
  assert.equal(info.format, "WMA 2");
  assert.equal(info.sampleRate, 8000);
  assert.equal(info.outChannels, 1);
  assert.ok(Math.abs(info.duration - 3) < 0.1);
  assert.ok(info.packetCount > 0 && info.packetSize > 0);
  assert.equal(info.size, 44 + info.frames * 2);
});

test("the whole file becomes a WAV with sound in it", async () => {
  const info = await W.wmaInfo(FILE);
  const wav = await read(W.wavStream(FILE, info, 0, info.size - 1));
  assert.equal(wav.length, info.size);
  assert.equal(wav.toString("latin1", 0, 4), "RIFF");
  assert.equal(wav.toString("latin1", 8, 12), "WAVE");
  assert.equal(wav.readUInt32LE(24), 8000);
  assert.ok(rms(wav.subarray(44, 44 + 8000)) > 1000, "the test tone is audible");
});

test("a range in the middle (a seek) starts decoding near it", async () => {
  const info = await W.wmaInfo(FILE);
  const start = 44 + 8000 * 2 * 2 + 1; // 2 s in, mid-sample
  const part = await read(W.wavStream(FILE, info, start, start + 999));
  assert.equal(part.length, 1000);
  assert.ok(rms(part.subarray(1, 999)) > 1000);
});

test("WMA requests: ranges, and a clear refusal for other files", async () => {
  const info = await W.wmaInfo(FILE);
  const res = await W.serveWma(new Request("bookmedia://media/x/book.wma", { headers: { Range: "bytes=100-199" } }), FILE);
  assert.equal(res.status, 206);
  assert.equal(res.headers.get("Content-Type"), "audio/wav");
  assert.equal(res.headers.get("Content-Range"), `bytes 100-199/${info.size}`);
  assert.equal((await res.arrayBuffer()).byteLength, 100);
  const bad = await W.serveWma(new Request("bookmedia://media/x/a.wma"), path.join(__dirname, "fixtures", "audio", "book.mp3"));
  assert.equal(bad.status, 415);
});
