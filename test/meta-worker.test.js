// The desktop app reads book files on background threads (electron/meta-worker.js). They must
// read exactly what the window reads itself (scanner.js / audiometa.js over a Blob).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");
const { Worker } = require("node:worker_threads");
const S = require("../scanner.js");
const A = require("../audiometa.js");

function makeZip(files) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const nameBuf = Buffer.from(name);
    const raw = Buffer.from(content);
    const stored = name === "mimetype";
    const data = stored ? raw : zlib.deflateRawSync(raw);
    const crc = zlib.crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4);
    local.writeUInt16LE(stored ? 0 : 8, 8); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18); local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
    central.writeUInt16LE(stored ? 0 : 8, 10); central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20); central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, data);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

const cover = fs.readFileSync(path.join(__dirname, "fixtures", "audio", "cover.jpg"));
const epub = makeZip({
  mimetype: "application/epub+zip",
  "META-INF/container.xml": `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
  "OEBPS/content.opf": `<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
    <dc:title>Ночной дозор</dc:title>
    <dc:creator opf:role="aut">Сергей Лукьяненко</dc:creator>
    <dc:language>ru</dc:language>
    <dc:identifier opf:scheme="ISBN">9785170780093</dc:identifier>
    <meta name="calibre:series" content="Дозоры"/><meta name="calibre:series_index" content="1"/>
    <meta name="cover" content="cover-img"/>
  </metadata>
  <manifest><item id="cover-img" href="cover.jpg" media-type="image/jpeg"/><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest>
  <spine><itemref idref="c1"/></spine>
</package>`,
  "OEBPS/cover.jpg": cover,
  "OEBPS/c1.xhtml": "<html><body><p>Текст</p></body></html>",
});

/** Run one task on a fresh meta-worker thread. */
function onThread(task) {
  return new Promise((resolve, reject) => {
    const w = new Worker(path.join(__dirname, "..", "electron", "meta-worker.js"));
    w.once("message", (msg) => { w.terminate(); if (msg.ok) resolve(msg.result); else reject(new Error(msg.error)); });
    w.once("error", reject);
    w.postMessage({ id: 1, ...task });
  });
}
const plain = (meta) => {
  const out = { ...meta };
  delete out.size;
  if (out.cover) out.cover = { type: out.cover.type, bytes: Buffer.from(out.cover.bytes).toString("base64") };
  return out;
};

test("a background thread reads an EPUB exactly as the window does", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bo-meta-"));
  const file = path.join(dir, "book.epub");
  fs.writeFileSync(file, epub);
  const namePath = "Книги/Фантастика/book.epub";
  const there = await onThread({ op: "meta", full: file, namePath, withCover: true });
  const here = await S.extractMetadata(new Blob([epub]), namePath, { withCover: true });
  assert.equal(there.title, "Ночной дозор");
  assert.equal(there.series, "Дозоры");
  assert.equal(there.size, epub.length);
  assert.equal(there.cover.bytes.length, cover.length);
  assert.deepEqual(plain(there), plain(here));
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a background thread reads audio tags exactly as the window does", async () => {
  for (const name of ["book.mp3", "book.m4b", "book.flac"]) {
    const file = path.join(__dirname, "fixtures", "audio", name);
    const bytes = fs.readFileSync(file);
    const ext = S.extOf(name);
    const there = await onThread({ op: "audio", full: file, ext, withCover: true });
    const here = await A.readAudioMetadata(new Blob([bytes]), ext, { withCover: true });
    const norm = (t) => JSON.parse(JSON.stringify({ ...t, cover: t.cover ? Buffer.from(t.cover.bytes).toString("base64") : null }));
    assert.deepEqual(norm(there.tags), norm(here), name);
  }
});

test("a file that can't be opened is reported, not a crash", async () => {
  await assert.rejects(onThread({ op: "meta", full: path.join(os.tmpdir(), "no-such-book-" + Date.now() + ".epub"), namePath: "x.epub" }));
});
