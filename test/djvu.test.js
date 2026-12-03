const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const D = require("../djvu.js");
const S = require("../scanner.js");

// Made with DjVuLibre: book.djvu = 4 bundled pages with bookmarks, Russian metadata and a text layer
// (an ISBN on page 2); index.djvu = the same book as an index of one-file-per-page ("indirect");
// page.djvu = a single page.
const blobOf = (name) => new Blob([fs.readFileSync(path.join(__dirname, "fixtures", "djvu", name))]);

test("bundled DjVu: directory, bookmarks and their pages", async () => {
  const st = await D.readStructure(blobOf("book.djvu"));
  assert.equal(st.kind, "bundled");
  assert.equal(st.pageCount, 4);
  assert.deepEqual(st.files.map((f) => f.type), ["page", "shared", "page", "page", "page"]);
  assert.deepEqual(st.outline.map((o) => [o.title, o.depth, D.linkPage(st, o.url)]),
    [["Часть первая", 0, 0], ["Глава 1. Начало", 1, 1], ["Part Two", 0, 2], ["Pictures", 0, 3]]);
});

test("DjVu metadata and the hidden text layer", async () => {
  const info = await D.readInfo(blobOf("book.djvu"));
  assert.equal(info.title, "Война и мир");
  assert.equal(info.author, "Лев Толстой");
  assert.equal(info.year, "1869");
  assert.equal(info.publisher, "АСТ");
  assert.match(info.text, /ISBN 978-5-17-090456-3/);
});

test("the library reads a DjVu book's details", async () => {
  const m = await S.extractMetadata(blobOf("book.djvu"), "Книги/war-and-peace.djvu");
  assert.deepEqual([m.title, m.author, m.year, m.publisher, m.isbn, m.pages, m.fromFile],
    ["Война и мир", "Лев Толстой", 1869, "АСТ", "9785170904563", 4, true]);
  assert.ok(S.READABLE_FORMATS.includes("djvu"));
});

test("single-page and one-file-per-page (indirect) DjVu", async () => {
  const single = await D.readStructure(blobOf("page.djvu"));
  assert.equal(single.kind, "single");
  assert.equal(single.pageCount, 1);
  const ind = await D.readStructure(blobOf("index.djvu"));
  assert.equal(ind.kind, "indirect");
  assert.deepEqual(ind.pages.map((i) => ind.files[i].name), ["p1.djvu", "p2.djvu", "p3.djvu", "p4.djvu"]);
  assert.equal(ind.outline.length, 4);
  assert.equal(S.parseFilename("Books/Tolstoy - War and Peace/index.djvu").title, "Tolstoy: War and Peace");
});

test("annotation strings: escapes and UTF-8 octal bytes", () => {
  const m = D.parseMetadata('(background #ffffff) (metadata (Title "Caf\\303\\251 \\"Noir\\"") (Author "Jean\\nDupont") (Year "1999"))');
  assert.deepEqual(m, { title: 'Café "Noir"', author: "Jean\nDupont", year: "1999" });
  assert.deepEqual(D.parseMetadata("(zoom page)"), {});
});

test("files that aren't DjVu are rejected", async () => {
  await assert.rejects(D.readStructure(new Blob(["%PDF-1.4 not djvu"])), /Not a DjVu/);
  assert.throws(() => D.bzzDecode(new Uint8Array([0])), /too short/);
});
