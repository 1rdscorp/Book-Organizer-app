const test = require("node:test");
const assert = require("node:assert/strict");
const L = require("../lib.js");

test("ISBN validation", () => {
  assert.ok(L.isValidIsbn("978-0-14-143951-8"));
  assert.ok(L.isValidIsbn("0-306-40615-2"));
  assert.ok(L.isValidIsbn("080442957X"));
  assert.ok(!L.isValidIsbn("9780141439519"));
  assert.ok(!L.isValidIsbn("12345"));
});

test("normalizeBook coerces fields", () => {
  const b = L.normalizeBook({ title: "  Dune ", rating: "9", status: "bogus", tags: "sf, Classic; sf", year: "1965", cover: "javascript:alert(1)" });
  assert.equal(b.title, "Dune");
  assert.equal(b.rating, 5);
  assert.equal(b.status, "to-read");
  assert.deepEqual(b.tags, ["sf", "Classic"]);
  assert.equal(b.year, 1965);
  assert.equal(b.cover, "");
  assert.ok(b.id);
});

test("filter and sort", () => {
  const books = [
    { title: "The Hobbit", author: "J. R. R. Tolkien", status: "read", rating: 5, genre: "Fantasy", tags: ["kids"] },
    { title: "Anathem", author: "Neal Stephenson", status: "to-read", rating: 0, genre: "SF", tags: [] },
    { title: "Beloved", author: "Toni Morrison", status: "read", rating: 4, genre: "Literary", tags: ["kids"] },
  ].map((b) => L.normalizeBook(b));
  assert.equal(L.filterBooks(books, { status: "read" }).length, 2);
  assert.equal(L.filterBooks(books, { query: "tolk hob" }).length, 1);
  assert.equal(L.filterBooks(books, { tag: "kids", minRating: 5 }).length, 1);
  assert.deepEqual(L.sortBooks(books, "title").map((b) => b.title), ["Anathem", "Beloved", "The Hobbit"]);
  assert.deepEqual(L.sortBooks(books, "author").map((b) => b.author), ["Toni Morrison", "Neal Stephenson", "J. R. R. Tolkien"]);
});

test("CSV round trip with quotes, commas and newlines", () => {
  const books = [L.normalizeBook({ title: 'Say "Hi", World', author: "A, B", notes: "line1\nline2", tags: "x, y" })];
  const parsed = L.parseCSV(L.toCSV(books));
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].title, 'Say "Hi", World');
  assert.equal(parsed[0].notes, "line1\nline2");
  assert.deepEqual(L.normalizeBook(parsed[0]).tags, ["x", "y"]);
});

test("Goodreads-style CSV headers", () => {
  const csv = 'Title,Author,ISBN13,My Rating,Exclusive Shelf,Number of Pages\nDune,Frank Herbert,="9780441013593",4,currently-reading,412\n';
  const [row] = L.parseCSV(csv);
  const b = L.normalizeBook(row);
  assert.equal(b.isbn, "9780441013593");
  assert.equal(b.rating, 4);
  assert.equal(b.status, "reading");
  assert.equal(b.pages, 412);
});

test("mergeBooks dedupes by ISBN and title+author", () => {
  const existing = [L.normalizeBook({ title: "Dune", author: "Frank Herbert", isbn: "9780441013593" })];
  const r = L.mergeBooks(existing, [
    { title: "Dune", isbn: "978-0441013593", rating: 5 },
    { title: "Emma", author: "Jane Austen" },
    { title: "emma", author: "jane austen", status: "read" },
  ]);
  assert.equal(r.books.length, 2);
  assert.equal(r.added, 1);
  assert.equal(r.updated, 2);
  assert.equal(r.books.find((b) => b.title === "Dune").rating, 5);
  assert.equal(r.books.find((b) => b.title === "Emma").status, "read");
});

test("stats", () => {
  const s = L.stats([
    L.normalizeBook({ title: "A", author: "X", status: "read", pages: 100, rating: 4, genre: "G" }),
    L.normalizeBook({ title: "B", author: "X", status: "reading", pages: 50, rating: 2, genre: "G" }),
  ]);
  assert.equal(s.total, 2);
  assert.equal(s.authors, 1);
  assert.equal(s.pagesRead, 100);
  assert.equal(s.avgRating, 3);
  assert.deepEqual(s.topGenres, [["G", 2]]);
});

test("groupBooks groups sorted books and puts the empty group last", () => {
  const books = [
    { title: "A", author: "Ann Zed", genre: "Fantasy", filePath: "Lib/Fantasy/a.epub", format: "epub", year: 1999 },
    { title: "B", author: "Bob Young", genre: "", year: 2004 },
    { title: "C", author: "Cy Adams", genre: "Mystery", filePath: "Lib/c.pdf", format: "pdf", year: 1991 },
  ].map((b) => L.normalizeBook(b));
  assert.deepEqual(L.groupBooks(books, "genre").map((g) => [g.label, g.books.length]), [["Fantasy", 1], ["Mystery", 1], ["No genre", 1]]);
  assert.deepEqual(L.groupBooks(books, "author").map((g) => g.label), ["Cy Adams", "Bob Young", "Ann Zed"]);
  assert.deepEqual(L.groupBooks(books, "folder").map((g) => g.label), ["Lib", "Lib / Fantasy", "Not from a folder"]);
  assert.deepEqual(L.groupBooks(books, "decade").map((g) => g.label), ["2000s", "1990s"]);
  assert.equal(L.groupBooks(books, "none")[0].books.length, 3);
});
