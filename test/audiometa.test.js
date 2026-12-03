const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const A = require("../audiometa.js");

// Tiny 3-second files made with ffmpeg: Russian tags (title, author, narrator in "composer" and
// "Читает …"), three chapters and a cover picture where the format supports them.
const FIXTURES = path.join(__dirname, "fixtures", "audio");
const blobOf = (name) => new Blob([fs.readFileSync(path.join(FIXTURES, name))]);
const read = (name, opts) => A.readAudioMetadata(blobOf(name), path.extname(name).slice(1), opts);

const CHAPTERS = ["Глава 1. Никогда не разговаривайте с неизвестными", "Глава 2. Понтий Пилат", "Глава 3. Седьмое доказательство"];

/** Windows-1251 bytes for a Russian string (what old Russian MP3 taggers wrote). */
function cp1251(s) {
  return Uint8Array.from(Array.from(s, (ch) => {
    const c = ch.codePointAt(0);
    if (c < 0x80) return c;
    if (c >= 0x410 && c <= 0x44f) return c - 0x410 + 0xc0;
    if (c === 0x401) return 0xa8;
    if (c === 0x451) return 0xb8;
    throw new Error("not in cp1251: " + ch);
  }));
}
const syncsafe = (n) => [(n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127];
/** An ID3v2.3 tag with ISO-8859-1-flagged (encoding 0) text frames, as Winamp-era tools wrote them. */
function id3v23(frames) {
  const body = [];
  for (const [id, text] of frames) {
    const data = [0, ...cp1251(text)];
    body.push(...Buffer.from(id, "latin1"), (data.length >>> 24) & 255, (data.length >> 16) & 255, (data.length >> 8) & 255, data.length & 255, 0, 0, ...data);
  }
  return Uint8Array.from([0x49, 0x44, 0x33, 3, 0, 0, ...syncsafe(body.length), ...body]);
}

for (const file of ["book.mp3", "book.m4b", "book.flac", "book.opus", "book.ogg", "book.wav", "book.wma"]) {
  test(`reads title, author, narrator and length from ${file}`, async () => {
    const m = await read(file);
    assert.equal(m.title, "Мастер и Маргарита");
    assert.equal(m.artist, "Михаил Булгаков");
    assert.equal(m.narrator, "Олег Табаков");
    assert.equal(m.year, 1967);
    assert.ok(Math.abs(m.duration - 3) < 0.35, `duration ${m.duration}`);
    assert.equal(m.genre, "", "“Audiobook” is a type, not a genre");
  });
}

for (const file of ["book.mp3", "book.m4b", "book.opus"]) {
  test(`reads chapters from ${file}`, async () => {
    const m = await read(file);
    assert.deepEqual(m.chapters.map((c) => c.title), CHAPTERS);
    assert.deepEqual(m.chapters.map((c) => Math.round(c.start)), [0, 1, 2]);
  });
}

for (const file of ["book.mp3", "book.m4b", "book.flac"]) {
  test(`reads the cover picture from ${file} only when asked`, async () => {
    const withCover = await read(file, { withCover: true });
    assert.equal(withCover.cover.type, "image/jpeg");
    assert.deepEqual(Array.from(withCover.cover.bytes.slice(0, 2)), [0xff, 0xd8]);
    assert.equal((await read(file)).cover, null);
  });
}

test("length of an untagged AAC (ADTS) stream", async () => {
  const m = await read("book.aac");
  assert.equal(m.title, "");
  assert.ok(Math.abs(m.duration - 3) < 0.35, `duration ${m.duration}`);
});

test("Russian ID3 tags saved in Windows-1251 are decoded, not garbled", async () => {
  const tag = id3v23([["TIT2", "Глава 01"], ["TALB", "Война и мир. Том 1"], ["TPE1", "Лев Толстой"], ["TRCK", "1/12"]]);
  const m = await A.readAudioMetadata(new Blob([tag]), "mp3");
  assert.equal(m.title, "Глава 01");
  assert.equal(m.album, "Война и мир. Том 1");
  assert.equal(m.artist, "Лев Толстой");
  assert.equal(m.track, 1);
});

test("Windows-1251 in an ID3v1 tag at the end of the file", async () => {
  const v1 = new Uint8Array(128);
  v1.set([0x54, 0x41, 0x47], 0); // "TAG"
  v1.set(cp1251("Мастер и Маргарита"), 3);
  v1.set(cp1251("Булгаков"), 33);
  v1.set(cp1251("Аудиокнига"), 63);
  v1[127] = 255;
  const m = await A.readAudioMetadata(new Blob([new Uint8Array(1000), v1]), "mp3");
  assert.equal(m.title, "Мастер и Маргарита");
  assert.equal(m.artist, "Булгаков");
});

test("unknown or damaged files fail softly", async () => {
  const m = await A.readAudioMetadata(new Blob([new Uint8Array(64)]), "mp3");
  assert.equal(m.title, "");
  assert.deepEqual(m.chapters, []);
});

test("narrator from “Read by …” / “Читает …” notes", () => {
  assert.equal(A.readByFrom("Читает Олег Табаков"), "Олег Табаков");
  assert.equal(A.readByFrom("Unabridged. Read by Juliet Stevenson."), "Juliet Stevenson");
  assert.equal(A.readByFrom("Чтец: Кирилл Радциг"), "Кирилл Радциг");
  assert.equal(A.readByFrom("Just a comment"), "");
});

test("chapter times like 1:02:03.5", () => {
  assert.equal(A.clockToSeconds("1:02:03.5"), 3723.5);
  assert.equal(A.clockToSeconds("02:03"), 123);
  assert.ok(Number.isNaN(A.clockToSeconds("soon")));
});
