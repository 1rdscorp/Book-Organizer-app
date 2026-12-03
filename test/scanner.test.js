const test = require("node:test");
const assert = require("node:assert/strict");
const zlib = require("node:zlib");
const S = require("../scanner.js");

/** Build a minimal ZIP (deflate) in memory — enough to exercise the EPUB reader. */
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
  return new Blob([Buffer.concat([...locals, cd, end])]);
}

const OPF = `<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
    <dc:title>The Left Hand of Darkness</dc:title>
    <dc:creator opf:role="aut" opf:file-as="Le Guin, Ursula K.">Ursula K. Le Guin</dc:creator>
    <dc:creator opf:role="ill">Some Illustrator</dc:creator>
    <dc:identifier opf:scheme="uuid">urn:uuid:1234-5678</dc:identifier>
    <dc:identifier opf:scheme="ISBN">9780441478125</dc:identifier>
    <dc:date>1969-03-01</dc:date>
    <dc:publisher>Ace &amp; Co</dc:publisher>
    <dc:subject>Fiction / Science Fiction / General</dc:subject>
  </metadata>
</package>`;

test("isEbookFile", () => {
  assert.ok(S.isEbookFile("a.EPUB"));
  assert.ok(S.isEbookFile("x/y.pdf"));
  assert.ok(!S.isEbookFile("notes.txt"));
  assert.ok(!S.isEbookFile(".hidden.epub"));
});

test("parseFilename handles common naming schemes", () => {
  const cases = {
    "Fantasy/J. R. R. Tolkien - The Hobbit (1937).epub": { title: "The Hobbit", author: "J. R. R. Tolkien", year: 1937, genreHint: "Fantasy" },
    "Herbert, Frank - Dune [retail] (z-lib.org).mobi": { title: "Dune", author: "Frank Herbert" },
    "Library/Science Fiction/dune_by_frank_herbert.pdf": { title: "Dune", author: "Frank Herbert", genreHint: "Science fiction" },
    "Thinking, Fast and Slow (Daniel Kahneman).pdf": { title: "Thinking, Fast and Slow", author: "Daniel Kahneman" },
    "Ursula K. Le Guin/A Wizard of Earthsea.epub": { title: "A Wizard of Earthsea", author: "Ursula K. Le Guin" },
    "My Ebooks/clean-code.pdf": { title: "Clean Code", author: "" },
    "Orwell, George - 1984 (1949).epub": { title: "1984", author: "George Orwell", year: 1949 },
    "9780441013593.epub": { isbn: "9780441013593" },
  };
  for (const [path, expected] of Object.entries(cases)) {
    const got = S.parseFilename(path);
    for (const [k, v] of Object.entries(expected)) assert.equal(got[k], v, `${path} → ${k}`);
  }
});

test("classifyGenre maps messy subjects to one genre", () => {
  assert.equal(S.classifyGenre(["Fiction", "Fantasy fiction", "Wizards", "Juvenile fiction"]).genre, "Fantasy");
  assert.equal(S.classifyGenre(["Fiction / Science Fiction / General"]).genre, "Science fiction");
  assert.equal(S.classifyGenre(["Computers", "Software engineering"]).genre, "Computers & programming");
  assert.deepEqual(S.classifyGenre(["Fiction", "Novels"]), { genre: "Literary fiction", strong: false });
  assert.equal(S.classifyGenre(["Juvenile fiction"]).genre, "Children's");
  assert.equal(S.classifyGenre([]).genre, "");
});

test("reads EPUB metadata from the OPF package", async () => {
  const epub = makeZip({
    mimetype: "application/epub+zip",
    "META-INF/container.xml": '<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>',
    "OEBPS/content.opf": OPF,
  });
  const meta = await S.readEpubMetadata(epub);
  assert.equal(meta.title, "The Left Hand of Darkness");
  assert.equal(meta.author, "Ursula K. Le Guin");
  assert.equal(meta.isbn, "9780441478125");
  assert.equal(meta.year, 1969);
  assert.equal(meta.publisher, "Ace & Co");

  const combined = await S.extractMetadata(epub, "Books/Sci-Fi/lefthand.epub");
  assert.equal(combined.title, "The Left Hand of Darkness");
  assert.equal(combined.genreHint, "Science fiction");
  assert.equal(combined.format, "epub");
});

test("reads PDF Info dictionary, including UTF-16 hex strings, and rejects junk", async () => {
  const hex = "FEFF" + Buffer.from("Gödel, Escher, Bach", "utf16le").swap16().toString("hex");
  const pdf = new Blob([`%PDF-1.4\n1 0 obj\n<< /Title <${hex}> /Author (Douglas R. Hofstadter) >>\nendobj\ntrailer\n%%EOF`]);
  const meta = await S.readPdfMetadata(pdf);
  assert.equal(meta.title, "Gödel, Escher, Bach");
  assert.equal(meta.author, "Douglas R. Hofstadter");

  const junk = new Blob(["%PDF-1.4\n<< /Title (Microsoft Word - draft3.docx) /Author (Unknown) >>"]);
  const j = await S.readPdfMetadata(junk);
  assert.deepEqual([j.title, j.author, j.isbn, j.description], ["", "", "", ""]);
});

test("unreadable files fall back to the file name", async () => {
  const meta = await S.extractMetadata(new Blob(["not a zip"]), "Jane Austen - Emma.epub");
  assert.equal(meta.title, "Emma");
  assert.equal(meta.author, "Jane Austen");
});

test("candidate scoring handles series numbers and swapped title/author", () => {
  const cand = { title: "The Final Empire", author: "Brandon Sanderson", cover: "x" };
  assert.ok(S.pickBest({ title: "Mistborn 01: The Final Empire", author: "Brandon Sanderson" }, [cand]));
  const bnw = { title: "Brave New World", author: "Aldous Huxley" };
  assert.ok(S.pickBest({ title: "Aldous Huxley", author: "Brave New World" }, [bnw]));
  assert.equal(S.pickBest({ title: "Dune", author: "Frank Herbert" }, [{ title: "Dune Messiah Companion Guide Book", author: "Someone Else" }]), null);
});

test("findBestMatch searches Open Library and returns a cover", async () => {
  const calls = [];
  const fakeFetch = async (url) => {
    calls.push(url);
    if (url.includes("openlibrary.org/search.json")) {
      return { docs: [
        { title: "Dune Messiah", author_name: ["Frank Herbert"], cover_i: 2 },
        { title: "Dune", author_name: ["Frank Herbert"], first_publish_year: 1965, cover_i: 1, isbn: ["0441013597", "9780441013593"], subject: ["Science fiction", "Fiction"] },
      ] };
    }
    throw new Error("unexpected " + url);
  };
  const m = await S.findBestMatch(fakeFetch, { title: "Dune", author: "Frank Herbert" });
  assert.equal(m.title, "Dune");
  assert.equal(m.year, 1965);
  assert.equal(m.isbn, "9780441013593");
  assert.equal(m.cover, "https://covers.openlibrary.org/b/id/1-M.jpg");
  assert.equal(S.classifyGenre(m.subjects).genre, "Science fiction");
  assert.equal(calls.length, 1);
});

test("findBestMatch falls back to Google Books and surfaces total network failure", async () => {
  const fakeFetch = async (url) => {
    if (url.includes("openlibrary")) return { docs: [] };
    return { items: [{ volumeInfo: { title: "Clean Code", authors: ["Robert C. Martin"], publishedDate: "2008-08-01", categories: ["Computers"], imageLinks: { thumbnail: "http://books.google.com/x&edge=curl" } } }] };
  };
  const m = await S.findBestMatch(fakeFetch, { title: "Clean Code", author: "" });
  assert.equal(m.source, "googlebooks");
  assert.equal(m.cover, "https://books.google.com/x");
  await assert.rejects(S.findBestMatch(async () => { throw new Error("offline"); }, { title: "X" }));
});

test("findBestMatch borrows a cover from Google Books when Open Library has none", async () => {
  const fakeFetch = async (url) => url.includes("openlibrary")
    ? { docs: [{ title: "Structure and Interpretation of Computer Programs", author_name: ["Harold Abelson"] }] }
    : { items: [{ volumeInfo: { title: "Structure and Interpretation of Computer Programs", authors: ["Harold Abelson"], imageLinks: { thumbnail: "https://books.google.com/sicp" } } }] };
  const m = await S.findBestMatch(fakeFetch, { title: "SICP Structure and Interpretation of Computer Programs", author: "Abelson" });
  assert.equal(m.source, "openlibrary");
  assert.equal(m.cover, "https://books.google.com/sicp");
});

// ---------- Embedded titles & covers ----------
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9]);
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82]);

function makeMobi({ title, authors, isbn, cover, extra = [] }) {
  const enc = new TextEncoder();
  const exthRecs = [];
  const rec = (type, data) => {
    const b = Buffer.alloc(8 + data.length);
    b.writeUInt32BE(type, 0); b.writeUInt32BE(8 + data.length, 4); Buffer.from(data).copy(b, 8);
    exthRecs.push(b);
  };
  for (const a of authors) rec(100, enc.encode(a));
  if (isbn) rec(104, enc.encode(isbn));
  rec(503, enc.encode(title));
  for (const [type, text] of extra) rec(type, enc.encode(text));
  const off = Buffer.alloc(4); off.writeUInt32BE(0); rec(201, off);
  const exthBody = Buffer.concat(exthRecs);
  const exth = Buffer.alloc(12); exth.write("EXTH", 0); exth.writeUInt32BE(12 + exthBody.length, 4); exth.writeUInt32BE(exthRecs.length, 8);
  const headerLen = 232;
  const rec0 = Buffer.alloc(16 + headerLen);
  rec0.write("MOBI", 16); rec0.writeUInt32BE(headerLen, 20); rec0.writeUInt32BE(65001, 28);
  const fullName = Buffer.from("Short Name");
  rec0.writeUInt32BE(16 + headerLen + 12 + exthBody.length, 84); rec0.writeUInt32BE(fullName.length, 88);
  rec0.writeUInt32BE(2, 108); // first image record
  rec0.writeUInt32BE(0x40, 128); // has EXTH
  const records = [Buffer.concat([rec0, exth, exthBody, fullName, Buffer.alloc(4)]), Buffer.from("text record"), Buffer.from(cover)];
  const head = Buffer.alloc(78 + records.length * 8 + 2);
  head.write("short_name", 0); head.write("BOOKMOBI", 60); head.writeUInt16BE(records.length, 76);
  let pos = head.length;
  records.forEach((r, i) => { head.writeUInt32BE(pos, 78 + i * 8); pos += r.length; });
  return new Blob([head, ...records]);
}

test("reads title, authors, ISBN and cover from a Kindle MOBI/AZW3 file", async () => {
  const mobi = makeMobi({ title: "The Dispossessed", authors: ["Le Guin, Ursula K."], isbn: "9780061054884", cover: JPEG });
  const meta = await S.extractMetadata(mobi, "Kindle/the_dispossessed.azw3", { withCover: true });
  assert.equal(meta.title, "The Dispossessed");
  assert.equal(meta.author, "Ursula K. Le Guin");
  assert.equal(meta.isbn, "9780061054884");
  assert.equal(meta.fromFile, true);
  assert.equal(meta.cover.type, "image/jpeg");
  assert.deepEqual(Array.from(meta.cover.bytes), Array.from(JPEG));
  const noCover = await S.extractMetadata(mobi, "x.mobi");
  assert.equal(noCover.cover, null);
});

test("reads FB2 title, author, genre and the base64 cover, honouring the declared encoding", async () => {
  const xml = `<?xml version="1.0" encoding="windows-1251"?>
<FictionBook xmlns:l="http://www.w3.org/1999/xlink"><description><title-info>
<genre>sf_fantasy</genre><author><first-name>Михаил</first-name><last-name>Булгаков</last-name></author>
<book-title>Мастер и Маргарита</book-title><date>1967</date><coverpage><image l:href="#cover.png"/></coverpage>
</title-info></description><body><p>Текст</p></body>
<binary id="cover.png" content-type="image/png">${Buffer.from(PNG).toString("base64")}</binary></FictionBook>`;
  const bytes = new TextEncoder().encode(xml); // re-encode as windows-1251 below
  const iconv = new TextDecoder("utf-8").decode(bytes);
  const cp1251 = Buffer.from(Array.from(iconv, (ch) => {
    const c = ch.charCodeAt(0);
    return c >= 0x410 && c <= 0x44f ? c - 0x410 + 0xc0 : c;
  }));
  const meta = await S.extractMetadata(new Blob([cp1251]), "books/master.fb2", { withCover: true });
  assert.equal(meta.title, "Мастер и Маргарита");
  assert.equal(meta.author, "Михаил Булгаков");
  assert.equal(meta.year, 1967);
  assert.equal(S.classifyGenre(meta.subjects).genre, "Fantasy");
  assert.equal(meta.cover.type, "image/png");
});

test("reads CBZ ComicInfo and uses the first page (natural order) as cover", async () => {
  const cbz = makeZip({
    "ComicInfo.xml": "<ComicInfo><Series>Saga</Series><Number>1</Number><Writer>Brian K. Vaughan</Writer><Year>2012</Year></ComicInfo>",
    "pages/10.jpg": Buffer.from([...PNG]),
    "pages/2.jpg": Buffer.from([...PNG]),
    "pages/1.jpg": Buffer.from(JPEG),
  });
  const meta = await S.extractMetadata(cbz, "Comics/saga-v1.cbz", { withCover: true });
  assert.equal(meta.title, "Saga #1");
  assert.equal(meta.author, "Brian K. Vaughan");
  assert.equal(meta.year, 2012);
  assert.equal(meta.cover.type, "image/jpeg");
  assert.deepEqual((await S.listComicPages(cbz)).map((e) => e.name), ["pages/1.jpg", "pages/2.jpg", "pages/10.jpg"]);
});

test("finds EPUB covers declared in EPUB 2 and EPUB 3 styles, and reads the spine", async () => {
  const container = '<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>';
  const epub2 = makeZip({
    mimetype: "application/epub+zip",
    "META-INF/container.xml": container,
    "OEBPS/content.opf": `<package><metadata xmlns:dc="dc"><dc:title>Emma</dc:title><dc:creator>Jane Austen</dc:creator><meta name="cover" content="cov"/></metadata>
      <manifest><item id="cov" href="Images/front%20cover.jpg" media-type="image/jpeg"/><item id="c1" href="Text/ch1.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="Text/ch2.xhtml" media-type="application/xhtml+xml"/></manifest>
      <spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>`,
    "OEBPS/Images/front cover.jpg": Buffer.from(JPEG),
    "OEBPS/Text/ch1.xhtml": "<html><body><p>One</p></body></html>",
    "OEBPS/Text/ch2.xhtml": "<html><body><p>Two</p></body></html>",
  });
  const m2 = await S.readEpubMetadata(epub2, { withCover: true });
  assert.equal(m2.title, "Emma");
  assert.equal(m2.cover.type, "image/jpeg");
  const pkg = await S.readEpubPackage(epub2);
  assert.deepEqual(pkg.spine.map((s) => s.path), ["OEBPS/Text/ch1.xhtml", "OEBPS/Text/ch2.xhtml"]);
  assert.equal(S.resolveZipPath("OEBPS/Text/", "../Images/a.jpg#x"), "OEBPS/Images/a.jpg");

  const epub3 = makeZip({
    mimetype: "application/epub+zip",
    "META-INF/container.xml": container,
    "OEBPS/content.opf": `<package><metadata xmlns:dc="dc"><dc:title>Persuasion</dc:title></metadata>
      <manifest><item id="x" href="img/c.png" media-type="image/png" properties="cover-image"/><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/></manifest>
      <spine><itemref idref="nav"/></spine></package>`,
    "OEBPS/img/c.png": Buffer.from(PNG),
    "OEBPS/nav.xhtml": "<html><body><nav><ol><li><a href='nav.xhtml'>Start</a></li></ol></nav></body></html>",
  });
  const m3 = await S.extractMetadata(epub3, "persuasion.epub", { withCover: true });
  assert.equal(m3.title, "Persuasion");
  assert.equal(m3.cover.type, "image/png");
  assert.equal((await S.readEpubPackage(epub3)).navPath, "OEBPS/nav.xhtml");
});

test("placeholder titles written by PDF tools are ignored in any language", () => {
  for (const junk of ["Неизвестное название", "Без названия", "Untitled", "Sans titre", "Sin título", "Unbenannt", "无标题"]) {
    assert.equal(S.cleanValue(junk), "", junk);
  }
  for (const real of ["The Unknown Soldier", "Introduction to Number Theory", "Неизвестный солдат и другие рассказы"]) {
    assert.equal(S.cleanValue(real), real);
  }
});

// ---------- Russian titles ----------
test("Russian file names: author forms, narrator, volumes", () => {
  let m = S.parseFilename("Аудиокниги/Булгаков М.А. - Мастер и Маргарита (читает Олег Табаков).mp3");
  assert.equal(m.title, "Мастер и Маргарита");
  assert.equal(m.author, "М. А. Булгаков");
  assert.equal(m.narrator, "Олег Табаков");
  m = S.parseFilename("Книги/Толстой Лев Николаевич - Война и мир. Том 1.fb2");
  assert.equal(m.title, "Война и мир. Том 1");
  assert.equal(m.author, "Лев Николаевич Толстой");
  m = S.parseFilename("Книги/Достоевский, Фёдор - Преступление и наказание.epub");
  assert.equal(m.title, "Преступление и наказание");
  assert.equal(m.author, "Фёдор Достоевский");
});

test("Russian genre names", () => {
  assert.equal(S.classifyGenre(["Фантастика"]).genre, "Science fiction");
  assert.equal(S.classifyGenre(["Детектив"]).genre, "Mystery");
  assert.equal(S.classifyGenre(["Любовный роман"]).genre, "Romance");
});

test("garbled (Windows-1251 read as Western) file and folder names are repaired", () => {
  const garbled = new TextDecoder("windows-1252").decode(Uint8Array.from([0xcc, 0xe0, 0xf1, 0xf2, 0xe5, 0xf0, 0x20, 0xe8, 0x20, 0xcc, 0xe0, 0xf0, 0xe3, 0xe0, 0xf0, 0xe8, 0xf2, 0xe0]));
  assert.equal(S.parseFilename(`Books/${garbled}.epub`).title, "Мастер и Маргарита");
});

// ---------- Audiobooks ----------
const tags = (t) => ({ title: "", album: "", artist: "", albumArtist: "", composer: "", narrator: "", year: null, genre: "", track: null, disc: null, comment: "", publisher: "", duration: 0, chapters: [], ...t });

test("planAudiobooks: CD folders of one book become one audiobook, in order", () => {
  const files = [];
  for (const d of [2, 1]) for (const t of [2, 1]) {
    files.push({ relPath: `Толстой Л.Н. - Война и мир/CD${d}/0${t}.mp3`, size: 100, tags: tags({ title: `Глава ${d * 2 + t - 2}`, album: `Война и мир (CD ${d})`, artist: "Лев Толстой", track: t, disc: d, duration: 600, genre: "Аудиокнига" }) });
  }
  const books = S.planAudiobooks(files, { images: ["Толстой Л.Н. - Война и мир/cover.jpg", "Толстой Л.Н. - Война и мир/CD1/scan.png"] });
  assert.equal(books.length, 1);
  const b = books[0];
  assert.equal(b.title, "Война и мир");
  assert.equal(b.author, "Лев Толстой");
  assert.deepEqual(b.paths, ["CD1/01.mp3", "CD1/02.mp3", "CD2/01.mp3", "CD2/02.mp3"].map((p) => "Толстой Л.Н. - Война и мир/" + p));
  assert.deepEqual(b.trackTitles, ["Глава 1", "Глава 2", "Глава 3", "Глава 4"]);
  assert.equal(b.duration, 2400);
  assert.equal(b.image, "Толстой Л.Н. - Война и мир/cover.jpg");
  assert.equal(b.genre, "");
});

test("planAudiobooks: a folder of M4B files is several books; a picture only goes with its own book", () => {
  const books = S.planAudiobooks([
    { relPath: "Stephen King/The Stand.m4b", size: 1, tags: tags({ title: "The Stand", album: "The Stand (Unabridged)", artist: "Stephen King", composer: "Grover Gardner", duration: 172800, chapters: [{ start: 0, title: "One" }, { start: 50, title: "Two" }] }) },
    { relPath: "Stephen King/It.m4b", size: 1, tags: tags({ title: "It", album: "It", artist: "Stephen King", duration: 160000 }) },
  ], { images: ["Stephen King/It.jpg"] });
  assert.equal(books.length, 2);
  const stand = books.find((b) => b.title === "The Stand");
  assert.equal(stand.narrator, "Grover Gardner");
  assert.equal(stand.chapters.length, 2);
  assert.equal(stand.image, "");
  assert.equal(books.find((b) => b.title === "It").image, "Stephen King/It.jpg");
});

test("planAudiobooks: untagged chapter files take the folder's name (and its narrator)", () => {
  const books = S.planAudiobooks(["Chapter 10.mp3", "Chapter 02.mp3", "Chapter 01.mp3"].map((n) => ({
    relPath: "Misc/Jane Austen - Emma (read by Juliet Stevenson)/" + n, size: 1, tags: tags({ duration: 900 }),
  })));
  assert.equal(books.length, 1);
  assert.equal(books[0].title, "Emma");
  assert.equal(books[0].author, "Jane Austen");
  assert.equal(books[0].narrator, "Juliet Stevenson");
  assert.equal(books[0].fromTags, false);
  assert.deepEqual(books[0].trackTitles, ["Chapter 01", "Chapter 02", "Chapter 10"]);
});

test("extractMetadata reads an audiobook file", async () => {
  const fs = require("node:fs");
  const bytes = fs.readFileSync(require("node:path").join(__dirname, "fixtures", "audio", "book.m4b"));
  const m = await S.extractMetadata(new File([bytes], "book.m4b"), "Аудио/book.m4b", { withCover: true });
  assert.equal(m.title, "Мастер и Маргарита");
  assert.equal(m.author, "Михаил Булгаков");
  assert.equal(m.narrator, "Олег Табаков");
  assert.equal(m.duration, 3);
  assert.equal(m.chapters.length, 3);
  assert.equal(m.cover.type, "image/jpeg");
  assert.ok(m.fromFile);
  assert.ok(S.isAudioFile("x.M4B") && S.isLibraryFile("a.mp3") && S.isLibraryFile("a.epub") && !S.isLibraryFile("a.jpg"));
});


// ---------- Series, descriptions, languages, ISBNs ----------
test("file names: series and number in many styles", () => {
  const cases = {
    "Books/Terry Pratchett - Discworld 03 - Guards! Guards!.epub": ["Guards! Guards!", "Terry Pratchett", "Discworld", 3],
    "Books/Pratchett, Terry - [Discworld 08] - Guards! Guards!.epub": ["Guards! Guards!", "Terry Pratchett", "Discworld", 8],
    "Books/Guards! Guards! (Discworld #8) - Terry Pratchett.epub": ["Guards! Guards!", "Terry Pratchett", "Discworld", 8],
    "Books/Robert Jordan - The Wheel of Time, Book 3 - The Dragon Reborn.epub": ["The Dragon Reborn", "Robert Jordan", "The Wheel of Time", 3],
    "Books/Asimov/Foundation/02 - Foundation and Empire.epub": ["Foundation and Empire", "", "Foundation", 2],
    "Книги/Лукьяненко С. - Дозоры 1. Ночной дозор.fb2": ["Ночной дозор", "С. Лукьяненко", "Дозоры", 1],
    "Books/Ray Bradbury - Fahrenheit 451.epub": ["Fahrenheit 451", "Ray Bradbury", "", null],
    "Книги/Толстой Лев Николаевич - Война и мир. Том 1.fb2": ["Война и мир. Том 1", "Лев Николаевич Толстой", "", null],
    "Books/Sci-Fi/05 - Foundation.epub": ["Foundation", "", "", null],
  };
  for (const [p, [title, author, series, index]] of Object.entries(cases)) {
    const m = S.parseFilename(p);
    assert.deepEqual([m.title, m.author, m.series, m.seriesIndex], [title, author, series, index], p);
  }
});

test("EPUB 2: Calibre series, description, language, and an ISBN from the copyright page", async () => {
  const epub = makeZip({
    "META-INF/container.xml": `<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>`,
    "OEBPS/content.opf": `<?xml version="1.0"?><package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata>
      <dc:title>Guards! Guards!</dc:title><dc:creator opf:role="aut">Terry Pratchett</dc:creator>
      <dc:language>en-GB</dc:language>
      <dc:description>&lt;p&gt;The Ankh-Morpork City &lt;b&gt;Watch&lt;/b&gt; faces a dragon.&lt;/p&gt;&lt;p&gt;Second paragraph.&lt;/p&gt;</dc:description>
      <meta name="calibre:series" content="Discworld"/><meta name="calibre:series_index" content="8.0"/>
      </metadata><manifest><item id="c" href="copyright.xhtml" media-type="application/xhtml+xml"/><item id="t" href="text.xhtml" media-type="application/xhtml+xml"/></manifest>
      <spine><itemref idref="c"/><itemref idref="t"/></spine></package>`,
    "OEBPS/copyright.xhtml": `<html><body><p>Copyright © 1989</p><p>ISBN: 978-0-552-13419-4 (pbk)</p></body></html>`,
    "OEBPS/text.xhtml": `<html><body><p>Chapter one</p></body></html>`,
  });
  const m = await S.extractMetadata(new Blob([epub]), "Books/guards.epub");
  assert.equal(m.title, "Guards! Guards!");
  assert.equal(m.series, "Discworld");
  assert.equal(m.seriesIndex, 8);
  assert.equal(m.language, "en");
  assert.equal(m.description, "The Ankh-Morpork City Watch faces a dragon.\n\nSecond paragraph.");
  assert.equal(m.isbn, "9780552134194");
});

test("EPUB 3: collection, main title, and only real authors", async () => {
  const epub = makeZip({
    "META-INF/container.xml": `<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>`,
    "book.opf": `<package version="3.0" xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata>
      <dc:title id="sub">A Novel</dc:title><dc:title id="main">The Way of Kings</dc:title>
      <meta refines="#main" property="title-type">main</meta><meta refines="#sub" property="title-type">subtitle</meta>
      <dc:creator id="a1">Brandon Sanderson</dc:creator><meta refines="#a1" property="role" scheme="marc:relators">aut</meta>
      <dc:creator id="a2">Isaac Stewart</dc:creator><meta refines="#a2" property="role" scheme="marc:relators">ill</meta>
      <meta property="belongs-to-collection" id="c1">The Stormlight Archive</meta>
      <meta refines="#c1" property="collection-type">series</meta><meta refines="#c1" property="group-position">1</meta>
      <dc:language>eng</dc:language></metadata><manifest/><spine/></package>`,
  });
  const m = await S.extractMetadata(new Blob([epub]), "Books/x.epub");
  assert.equal(m.title, "The Way of Kings");
  assert.equal(m.author, "Brandon Sanderson");
  assert.equal(m.series, "The Stormlight Archive");
  assert.equal(m.seriesIndex, 1);
  assert.equal(m.language, "en");
});

test("FB2: sequence, annotation and language", async () => {
  const fb2 = `<?xml version="1.0" encoding="utf-8"?><FictionBook><description><title-info>
    <genre>sf_social</genre><author><first-name>Сергей</first-name><last-name>Лукьяненко</last-name></author>
    <book-title>Ночной дозор</book-title><annotation><p>Мир Иных.</p><p>Ночной Дозор следит за Тёмными.</p></annotation>
    <lang>ru</lang><sequence name="Дозоры" number="1"/></title-info></description><body/></FictionBook>`;
  const m = await S.extractMetadata(new Blob([fb2]), "Книги/x.fb2");
  assert.equal(m.title, "Ночной дозор");
  assert.equal(m.series, "Дозоры");
  assert.equal(m.seriesIndex, 1);
  assert.equal(m.language, "ru");
  assert.equal(m.description, "Мир Иных.\n\nНочной Дозор следит за Тёмными.");
});

test("comics: ComicInfo series, number and summary", async () => {
  const cbz = makeZip({
    "ComicInfo.xml": `<ComicInfo><Series>Saga</Series><Number>3</Number><Title>Chapter Three</Title><Writer>Brian K. Vaughan</Writer>
      <Summary>Alana and Marko keep running with their newborn daughter.</Summary><LanguageISO>en</LanguageISO></ComicInfo>`,
    "001.jpg": Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]),
  });
  const m = await S.extractMetadata(new Blob([cbz]), "Comics/saga3.cbz");
  assert.equal(m.title, "Chapter Three");
  assert.equal(m.series, "Saga");
  assert.equal(m.seriesIndex, 3);
  assert.equal(m.language, "en");
  assert.match(m.description, /newborn daughter/);
});

test("Kindle files: description and language records", async () => {
  const mobi = makeMobi({ title: "Dune", authors: ["Frank Herbert"], cover: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]),
    extra: [[103, "<p>A desert planet, a noble family and the spice melange.</p>"], [524, "en-US"]] });
  const m = await S.extractMetadata(mobi, "Books/dune.mobi");
  assert.equal(m.title, "Dune");
  assert.equal(m.language, "en");
  assert.equal(m.description, "A desert planet, a noble family and the spice melange.");
});

test("PDF: ISBN, subject, keywords and language from the document's metadata", async () => {
  const pdf = new Blob([`%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Lang (ru-RU) >>\nendobj\n2 0 obj\n<< /Title (Clean Code) /Author (Robert C. Martin) ` +
    `/Subject (Even bad code can function. But if code isn't clean, it can bring a development organization to its knees.) ` +
    `/Keywords (programming; software craftsmanship; refactoring) /ISBN (978-0132350884) >>\nendobj\ntrailer\n%%EOF`]);
  const m = await S.readPdfMetadata(pdf);
  assert.equal(m.isbn, "9780132350884");
  assert.equal(m.language, "ru");
  assert.match(m.description, /^Even bad code/);
  assert.deepEqual(m.subjects, ["programming", "software craftsmanship", "refactoring"]);
});

test("findIsbnInText reads copyright pages, not other numbers", () => {
  assert.equal(S.findIsbnInText("Printed in Russia. ISBN 978-5-17-090456-3 © АСТ, 2015"), "9785170904563");
  assert.equal(S.findIsbnInText("eISBN: 0-306-40615-2"), "0306406152");
  assert.equal(S.findIsbnInText("ISBN 978-0-00-000000-1 (invalid) and ISBN-13: 978-0-13-235088-4"), "9780132350884");
  assert.equal(S.findIsbnInText("Phone 978 555 1234 5678"), "");
});

test("audiobooks: series from tags, the album or the folder", () => {
  const t = (x) => ({ title: "", album: "", artist: "", albumArtist: "", composer: "", narrator: "", year: null, genre: "", track: null, disc: null, comment: "", publisher: "", duration: 100, chapters: [], series: "", seriesIndex: null, language: "", description: "", ...x });
  let [b] = S.planAudiobooks([{ relPath: "A/guards.m4b", size: 1, tags: t({ title: "Guards! Guards!", artist: "Terry Pratchett", series: "Discworld", seriesIndex: 8, language: "en", description: "Dragons over Ankh-Morpork." }) }]);
  assert.deepEqual([b.title, b.series, b.seriesIndex, b.language, b.description], ["Guards! Guards!", "Discworld", 8, "en", "Dragons over Ankh-Morpork."]);
  [b] = S.planAudiobooks([{ relPath: "A/x.m4b", size: 1, tags: t({ title: "Guards! Guards! (Discworld #8)", artist: "Terry Pratchett" }) }]);
  assert.deepEqual([b.title, b.series, b.seriesIndex], ["Guards! Guards!", "Discworld", 8]);
});

// ---------- Titles from file names ----------
test("junk titles and authors written by tools are ignored", () => {
  for (const t of ["Untitled-1", "Document1", "Microsoft Word - draft.docx", "ABBYY FineReader 11", "scan0001", "IMG_2034", "B00ABC1234",
    "Cover", "Copyright", "www.lib.ru", "Новый документ", "Без названия", "report.indd", "MISTBORN_FINAL_EMPIRE_v2", "Admin", "Пользователь"]) {
    assert.equal(S.cleanValue(t), "", t);
  }
  for (const t of ["Dune", "Fahrenheit 451", "Catch-22", "Война и мир", "Cover Her Face", "2001: A Space Odyssey", "Mars 2112", "Jane Austen"]) {
    assert.equal(S.cleanValue(t), t, t);
  }
});

test("a book file whose title is junk (or just the author's name) takes the title from its file name", async () => {
  const epub = (title, author) => new Blob([makeZip({
    "META-INF/container.xml": `<container><rootfiles><rootfile full-path="c.opf"/></rootfiles></container>`,
    "c.opf": `<package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>${title}</dc:title><dc:creator>${author}</dc:creator></metadata><manifest/><spine/></package>`,
  })]);
  let m = await S.extractMetadata(epub("Microsoft Word - Document1.docx", "Admin"), "Books/Ursula K. Le Guin - A Wizard of Earthsea.epub");
  assert.deepEqual([m.title, m.author, m.fromFile], ["A Wizard of Earthsea", "Ursula K. Le Guin", false]);
  m = await S.extractMetadata(epub("Isaac Asimov", "Isaac Asimov"), "Books/Isaac Asimov - Foundation.epub");
  assert.deepEqual([m.title, m.author], ["Foundation", "Isaac Asimov"]);
});

test("titleFromName: files, and audiobook folders", () => {
  assert.deepEqual(S.titleFromName(["Books/Pratchett, Terry - [Discworld 08] - Guards! Guards!.epub"]),
    { title: "Guards! Guards!", author: "Terry Pratchett", series: "Discworld", seriesIndex: 8, narrator: "" });
  const audio = S.titleFromName(["A/Jane Austen - Emma (read by Juliet Stevenson)/CD1/01.mp3", "A/Jane Austen - Emma (read by Juliet Stevenson)/CD2/01.mp3"]);
  assert.deepEqual([audio.title, audio.author, audio.narrator], ["Emma", "Jane Austen", "Juliet Stevenson"]);
  assert.equal(S.titleFromName([]), null);
});
