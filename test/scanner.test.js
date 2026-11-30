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
  assert.deepEqual(await S.readPdfMetadata(junk), { title: "", author: "" });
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
