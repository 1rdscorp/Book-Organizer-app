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

test("findDuplicates groups by ISBN (10 vs 13), title+author, missing author and identical files", () => {
  const books = [
    { id: "a", title: "The Hobbit", author: "J. R. R. Tolkien", isbn: "0261102214", filePath: "x/hobbit.epub", format: "epub", fileSize: 500000, rating: 4 },
    { id: "b", title: "Hobbit: or There and Back Again", author: "Tolkien, J.R.R.", status: "read" },
    { id: "c", title: "The Hobbit (Illustrated)", author: "", tags: "gift" },
    { id: "d", title: "Unrelated", author: "Someone", isbn: "9780261102217" }, // = 0261102214 as ISBN-13
    { id: "e", title: "Dune", author: "Frank Herbert" },
    { id: "f", title: "Dune Messiah", author: "Frank Herbert" },
    { id: "g", title: "scan_0001", author: "", format: "pdf", fileSize: 123456 },
    { id: "h", title: "The Art of Testing", author: "Ada Example", format: "pdf", fileSize: 123456 },
    { id: "i", title: "1984", author: "George Orwell" },
    { id: "j", title: "1984", author: "Someone Else" },
  ].map((b) => L.normalizeBook(b));
  const groups = L.findDuplicates(books);
  const sets = groups.map((g) => g.ids.slice().sort().join(","));
  assert.ok(sets.includes("a,b,c,d"), sets.join(" / "));
  assert.ok(sets.includes("g,h"));
  assert.equal(sets.length, 2, "Dune vs Dune Messiah and two different 1984s are not duplicates");
  const hobbit = groups.find((g) => g.ids.includes("a"));
  assert.equal(hobbit.ids[0], "a", "the copy with a file and rating is suggested first");
  assert.deepEqual(hobbit.reasons.sort(), ["Same ISBN", "Same title and author"]);
  assert.equal(L.findDuplicates(books, { ignored: [hobbit.signature] }).length, 1);
});

test("mergeDuplicateInto keeps the best rating/status and unions tags and notes", () => {
  const keeper = L.normalizeBook({ id: "k", title: "Emma", rating: 3, status: "to-read", tags: "classic", notes: "mine" });
  const other = L.normalizeBook({ id: "o", title: "Emma", rating: 5, status: "read", tags: "Classic, gift", notes: "lent to Sam", shelf: "Study", isbn: "9780141439587" });
  const merged = L.mergeDuplicateInto(keeper, [other]);
  assert.equal(merged.id, "k");
  assert.equal(merged.rating, 5);
  assert.equal(merged.status, "read");
  assert.deepEqual(merged.tags, ["classic", "gift"]);
  assert.equal(merged.notes, "mine\n\nlent to Sam");
  assert.equal(merged.shelf, "Study");
  assert.equal(merged.isbn, "9780141439587");
});

test("hideCover survives edits and imports", () => {
  const b = L.normalizeBook({ title: "X", cover: "https://example.com/c.jpg" });
  assert.equal(b.hideCover, false);
  const hidden = L.normalizeBook({ cover: "", hideCover: true }, b);
  assert.equal(hidden.hideCover, true);
  assert.equal(L.normalizeBook({ rating: 4 }, hidden).hideCover, true, "editing other fields keeps it");
  assert.equal(L.normalizeBook({ hideCover: "true" }).hideCover, true, "CSV value");
});

test("customCover is kept through edits", () => {
  const b = L.normalizeBook({ title: "X", customCover: true });
  assert.equal(b.customCover, true);
  assert.equal(L.normalizeBook({ notes: "n" }, b).customCover, true);
  assert.equal(L.normalizeBook({ customCover: false }, b).customCover, false);
});

test("mergeLibraries: newest edit wins, new books from both sides are kept", () => {
  const t = (m) => `2026-12-01T10:${String(m).padStart(2, "0")}:00.000Z`;
  const pc1 = { books: [
    L.normalizeBook({ id: "a", title: "Emma", rating: 3, updatedAt: t(1) }),
    L.normalizeBook({ id: "b", title: "Dune", status: "read", updatedAt: t(5) }),
    L.normalizeBook({ id: "c", title: "Only on PC1", updatedAt: t(2) }),
  ] };
  const pc2 = { books: [
    L.normalizeBook({ id: "a", title: "Emma", rating: 5, updatedAt: t(3) }),
    L.normalizeBook({ id: "b", title: "Dune", status: "reading", updatedAt: t(4) }),
    L.normalizeBook({ id: "d", title: "Only on PC2", updatedAt: t(2) }),
  ] };
  const m = L.mergeLibraries(pc1, pc2);
  const byId = Object.fromEntries(m.books.map((b) => [b.id, b]));
  assert.deepEqual(Object.keys(byId).sort(), ["a", "b", "c", "d"]);
  assert.equal(byId.a.rating, 5, "PC2 edited Emma later");
  assert.equal(byId.b.status, "read", "PC1 edited Dune later");
  assert.equal(L.libraryFingerprint(L.mergeLibraries(pc2, pc1)), L.libraryFingerprint(m), "merge order doesn't matter");
});

test("mergeLibraries: deletions sync, but a later edit or undo brings a book back", () => {
  const book = L.normalizeBook({ id: "x", title: "X", updatedAt: "2026-12-01T10:00:00.000Z" });
  const deletedOnPc2 = { books: [], deleted: { x: "2026-12-01T11:00:00.000Z" } };
  assert.equal(L.mergeLibraries({ books: [book] }, deletedOnPc2).books.length, 0);
  const editedAfter = L.normalizeBook({ ...book, updatedAt: "2026-12-01T12:00:00.000Z" });
  assert.equal(L.mergeLibraries({ books: [editedAfter] }, deletedOnPc2).books.length, 1);
  const folders = L.mergeLibraries({ folders: [{ id: "f", name: "Books", addedAt: "2026-12-01T09:00:00.000Z" }] }, { deleted: { "folder:f": "2026-12-01T10:00:00.000Z" } }).folders;
  assert.equal(folders.length, 0);
});

test("mergeLibraries: newest reading position per book and union of not-duplicate marks", () => {
  const m = L.mergeLibraries(
    { progress: { a: { page: 3, at: "2026-12-01T10:00:00Z" }, b: { page: 9, at: "2026-12-01T12:00:00Z" } }, notDuplicates: ["a|b"] },
    { progress: { a: { page: 7, at: "2026-12-01T11:00:00Z" }, b: { page: 1, at: "2026-12-01T09:00:00Z" } }, notDuplicates: ["c|d", "a|b"] });
  assert.equal(m.progress.a.page, 7);
  assert.equal(m.progress.b.page, 9);
  assert.deepEqual(m.notDuplicates.sort(), ["a|b", "c|d"]);
});

test("mergeLibraries converges when two PCs hold different copies with the same timestamp", () => {
  const t = "2026-12-01T10:00:00.000Z";
  const a = { folders: [{ id: "f", name: "Books", path: "Z:\\Books", addedAt: t, updatedAt: t }], books: [L.normalizeBook({ id: "x", title: "A", updatedAt: t })] };
  const b = { folders: [{ id: "f", name: "Books", path: "Y:\\Books", addedAt: t, updatedAt: t }], books: [L.normalizeBook({ id: "x", title: "B", updatedAt: t })] };
  const ab = L.mergeLibraries(a, b), ba = L.mergeLibraries(b, a);
  assert.equal(L.libraryFingerprint(ab), L.libraryFingerprint(ba));
  assert.equal(L.libraryFingerprint(L.mergeLibraries(ab, b)), L.libraryFingerprint(ab), "merging again changes nothing");
});

// ---------- Russian text ----------
/** Bytes of a string in a single-byte code page (inverse of TextDecoder). */
function encode(s, enc) {
  const dec = new TextDecoder(enc);
  const map = new Map();
  for (let b = 0; b < 256; b++) map.set(dec.decode(Uint8Array.of(b)), b);
  return Uint8Array.from(Array.from(s, (ch) => { if (!map.has(ch)) throw new Error(`${ch} not in ${enc}`); return map.get(ch); }));
}
const latin = (bytes) => new TextDecoder("windows-1252").decode(bytes);

test("decodeLegacy detects Russian code pages and leaves Western text alone", () => {
  const ru = "Мастер и Маргарита";
  assert.equal(L.decodeLegacy(encode(ru, "windows-1251")), ru);
  assert.equal(L.decodeLegacy(encode(ru, "koi8-r")), ru);
  assert.equal(L.decodeLegacy(encode("Преступление и наказание", "ibm866")), "Преступление и наказание");
  assert.equal(L.decodeLegacy(new TextEncoder().encode(ru)), ru);
  assert.equal(L.decodeLegacy(encode("L'été à Paris", "windows-1252")), "L'été à Paris");
  assert.equal(L.decodeLegacy(encode("Les Misérables", "windows-1252")), "Les Misérables");
});

test("decodeText honours byte-order marks", () => {
  assert.equal(L.decodeText(Uint8Array.of(0xef, 0xbb, 0xbf, ...new TextEncoder().encode("Анна Каренина"))), "Анна Каренина");
  assert.equal(L.decodeText(Uint8Array.of(0xff, 0xfe, 0x10, 0x04, 0x3d, 0x04)), "Ан");
});

test("repairMojibake fixes Russian titles that were read with the wrong code page", () => {
  const ru = "Мастер и Маргарита";
  assert.equal(L.repairMojibake(latin(new TextEncoder().encode(ru))), ru); // UTF-8 shown as Western
  assert.equal(L.repairMojibake(latin(encode(ru, "windows-1251"))), ru); // "Ìàñòåð è Ìàðãàðèòà"
  assert.equal(L.repairMojibake(latin(encode(ru, "koi8-r"))), ru);
  assert.equal(L.repairMojibake(new TextDecoder("windows-1251").decode(new TextEncoder().encode(ru))), ru); // UTF-8 shown as Cyrillic
  // Copied garbled text loses the invisible characters Windows-1252 has no letter for (the second half of "с").
  const lossy = latin(new TextEncoder().encode(ru)).replace(/[\u0080-\u009f]/g, "");
  assert.notEqual(lossy, latin(new TextEncoder().encode(ru)));
  assert.equal(L.repairMojibake(lossy), ru);
});

test("repairMojibake leaves correct text untouched", () => {
  for (const s of ["Мастер и Маргарита", "Война и мир. Том 1", "Les Misérables", "Café Society", "Straße der Ölsardinen",
    "Æsop's Fables", "naïve", "Pokémon Adventures", "Señor Vivo & the Coca Lord", "Dvořák", "Москва—Петушки", "Ёжик в тумане"]) {
    assert.equal(L.repairMojibake(s), s, s);
  }
});

test("scriptOf and searchFold (ё = е, any case)", () => {
  assert.equal(L.scriptOf("Война и мир"), "cyrillic");
  assert.equal(L.scriptOf("War and Peace"), "latin");
  assert.equal(L.scriptOf("1984"), "");
  assert.equal(L.searchFold("Ёжик в ТУМАНЕ"), "ежик в тумане");
  const books = [L.normalizeBook({ title: "Ёжик в тумане", author: "Сергей Козлов" })];
  assert.equal(L.filterBooks(books, { query: "ежик" }).length, 1);
  assert.equal(L.filterBooks(books, { query: "КОЗЛОВ" }).length, 1);
});

// ---------- Audiobooks ----------
test("audiobooks: media, narrator, length, tracks and chapters", () => {
  const a = L.normalizeBook({ title: "The Stand", filePath: "Audio/The Stand.m4b", format: "m4b", narrator: "Grover Gardner", duration: 172800.4,
    chapters: [{ title: "Two", start: 20 }, { title: "One", start: 0 }, { title: "bad", start: "x" }] });
  assert.equal(a.media, "audio");
  assert.equal(a.format, "m4b");
  assert.equal(a.narrator, "Grover Gardner");
  assert.equal(a.duration, 172800);
  assert.deepEqual(a.chapters.map((c) => c.title), ["One", "Two"]);
  const multi = L.normalizeBook({ title: "Война и мир", filePath: "A/CD1/01.mp3", format: "mp3", tracks: [{ path: "A/CD1/01.mp3", title: "Глава 1", duration: 8 }, { path: "", title: "x" }] });
  assert.equal(multi.tracks.length, 1);
  const ebook = L.normalizeBook({ title: "Dune", filePath: "Books/dune.epub", format: "epub", narrator: "x", duration: 5 });
  assert.equal(ebook.media, "");
  assert.equal(ebook.narrator, "");
  assert.equal(ebook.duration, null);
});

test("type filter, stats and duplicates keep audiobooks apart from ebooks", () => {
  const books = [
    L.normalizeBook({ title: "Dune", author: "Frank Herbert", filePath: "B/dune.epub", format: "epub", status: "read", pages: 600 }),
    L.normalizeBook({ title: "Dune", author: "Frank Herbert", filePath: "A/dune.m4b", format: "m4b", duration: 7200 * 3, status: "read", pages: 600 }),
    L.normalizeBook({ title: "Emma", author: "Jane Austen" }),
  ];
  assert.equal(L.filterBooks(books, { media: "audio" }).length, 1);
  assert.equal(L.filterBooks(books, { media: "ebook" }).length, 1);
  assert.equal(L.filterBooks(books, { media: "physical" }).length, 1);
  const s = L.stats(books);
  assert.equal(s.audiobooks, 1);
  assert.equal(s.audioHours, 6);
  assert.equal(s.pagesRead, 600, "listening doesn't count as pages read");
  assert.equal(L.findDuplicates(books).length, 0, "an ebook and its audiobook aren't duplicates");
  const twice = books.concat(L.normalizeBook({ title: "Dune", author: "Frank Herbert", filePath: "C/Dune.mp3", media: "audio" }));
  assert.equal(L.findDuplicates(twice).length, 1);
});

test("formatDuration", () => {
  assert.equal(L.formatDuration(45), "45 s");
  assert.equal(L.formatDuration(600), "10 min");
  assert.equal(L.formatDuration(3600 * 12 + 300), "12 h 5 min");
  assert.equal(L.formatDuration(3723, { clock: true }), "1:02:03");
  assert.equal(L.formatDuration(83, { clock: true }), "1:23");
});


// ---------- Favorites, series, language, description ----------
test("favorites: field, filter, stats, grouping, duplicates", () => {
  const books = [
    L.normalizeBook({ title: "Dune", author: "Frank Herbert", favorite: true }),
    L.normalizeBook({ title: "Emma", author: "Jane Austen", favorite: "false" }),
    L.normalizeBook({ title: "Dune", author: "Frank Herbert" }),
  ];
  assert.equal(books[0].favorite, true);
  assert.equal(books[1].favorite, false);
  assert.equal(L.filterBooks(books, { favorites: true }).length, 1);
  assert.equal(L.stats(books).favorites, 1);
  assert.deepEqual(L.groupBooks(books, "favorite").map((g) => g.label), ["♥ Favorites", "Other books"]);
  assert.equal(L.mergeDuplicateInto(books[2], [books[0]]).favorite, true, "keeping a copy keeps it a favorite");
});

test("series: split from titles, sorted and grouped in reading order", () => {
  assert.deepEqual(L.splitSeries("Guards! Guards! (Discworld #8)"), { title: "Guards! Guards!", series: "Discworld", index: 8 });
  assert.deepEqual(L.splitSeries("The Way of Kings (The Stormlight Archive, Book 1)"), { title: "The Way of Kings", series: "The Stormlight Archive", index: 1 });
  assert.deepEqual(L.splitSeries("Ночной дозор (Дозоры, книга 1)"), { title: "Ночной дозор", series: "Дозоры", index: 1 });
  for (const t of ["The Hobbit (1937)", "Dune (Frank Herbert)", "Catch-22", "Book (Vol. 2)", "Star Wars (Episode 4)"]) assert.equal(L.splitSeries(t).series, "", t);
  const books = [
    L.normalizeBook({ title: "Men at Arms", series: "Discworld", seriesIndex: 15 }),
    L.normalizeBook({ title: "Emma" }),
    L.normalizeBook({ title: "Guards! Guards!", series: "Discworld", seriesIndex: "8" }),
    L.normalizeBook({ title: "Edgedancer", series: "The Stormlight Archive", seriesIndex: "2,5" }),
  ];
  assert.equal(books[3].seriesIndex, 2.5);
  assert.deepEqual(L.sortBooks(books, "series").map((b) => b.title), ["Guards! Guards!", "Men at Arms", "Edgedancer", "Emma"]);
  const g = L.groupBooks(L.sortBooks(books, "title"), "series");
  assert.deepEqual(g.map((x) => x.label), ["Discworld", "The Stormlight Archive", "Not in a series"]);
  assert.deepEqual(g[0].books.map((b) => b.title), ["Guards! Guards!", "Men at Arms"]);
  assert.equal(L.seriesLabel(books[0]), "Discworld #15");
  assert.equal(L.filterBooks(books, { query: "discworld" }).length, 2);
  assert.equal(L.normalizeBook({ title: "x", seriesIndex: 3 }).seriesIndex, null, "no number without a series");
});

test("language codes and names", () => {
  assert.equal(L.normalizeLanguage("ru-RU"), "ru");
  assert.equal(L.normalizeLanguage("rus"), "ru");
  assert.equal(L.normalizeLanguage("Русский"), "ru");
  assert.equal(L.normalizeLanguage("en, fr"), "en");
  assert.equal(L.normalizeLanguage("und"), "");
  assert.equal(L.normalizeLanguage("Klingon"), "");
  assert.equal(L.languageName("ru"), "Russian");
  assert.deepEqual(L.groupBooks([L.normalizeBook({ title: "a", language: "ru" }), L.normalizeBook({ title: "b" })], "language").map((g) => g.label), ["Russian", "Unknown language"]);
});

test("descriptions become plain text", () => {
  assert.equal(L.cleanDescription("<p>A <b>great</b> book&nbsp;&amp; more.</p><ul><li>one</li><li>two</li></ul>"), "A great book & more.\n\n• one\n• two");
  assert.equal(L.cleanDescription("  plain   text  "), "plain text");
  assert.equal(L.cleanDescription(null), "");
});

test("CSV keeps series, favorites and language; Goodreads shelves and series titles are understood", () => {
  const csv = L.toCSV([L.normalizeBook({ title: "Guards! Guards!", series: "Discworld", seriesIndex: 8, favorite: true, language: "en", description: "Line one\nLine two" })]);
  const back = L.parseCSV(csv).map((r) => L.normalizeBook(r))[0];
  assert.deepEqual([back.series, back.seriesIndex, back.favorite, back.language, back.description], ["Discworld", 8, true, "en", "Line one\nLine two"]);
  const goodreads = "Title,Author,Bookshelves,Exclusive Shelf\n\"The Way of Kings (The Stormlight Archive, #1)\",Brandon Sanderson,\"favorites, fantasy\",read\n";
  const row = L.normalizeBook(L.parseCSV(goodreads)[0]);
  assert.deepEqual([row.title, row.series, row.seriesIndex, row.favorite, row.tags], ["The Way of Kings", "The Stormlight Archive", 1, true, ["fantasy"]]);
});

test("keepTitle: titles the user chose are marked to be kept", () => {
  assert.equal(L.normalizeBook({ title: "Dune" }).keepTitle, false);
  assert.equal(L.normalizeBook({ title: "Dune", keepTitle: true }).keepTitle, true);
  assert.equal(L.normalizeBook({ title: "Dune", keepTitle: "true" }).keepTitle, true);
  assert.equal(L.normalizeBook({ title: "Dune Messiah" }, L.normalizeBook({ title: "Dune", keepTitle: true })).keepTitle, true);
});

test("sorting big libraries keeps the same order as comparing text one pair at a time", () => {
  // Reference: the sort used before 1.10 (localeCompare on every comparison).
  const titleKey = (t) => String(t || "").toLowerCase().replace(/^(the|a|an)\s+/, "");
  const authorKey = (a) => {
    const first = String(a || "").split(/,|&| and /)[0].trim();
    const parts = first.split(/\s+/);
    return (parts.length > 1 ? parts[parts.length - 1] + " " + parts.slice(0, -1).join(" ") : first).toLowerCase();
  };
  const byTitle = (a, b) => titleKey(a.title).localeCompare(titleKey(b.title));
  const ref = {
    added: (a, b) => (b.addedAt || "").localeCompare(a.addedAt || ""),
    title: byTitle,
    author: (a, b) => authorKey(a.author).localeCompare(authorKey(b.author)) || byTitle(a, b),
    year: (a, b) => (b.year ?? -Infinity) - (a.year ?? -Infinity) || byTitle(a, b),
    rating: (a, b) => b.rating - a.rating || byTitle(a, b),
    pages: (a, b) => (b.pages ?? -1) - (a.pages ?? -1) || byTitle(a, b),
    series: (a, b) => (!a.series - !b.series) || titleKey(a.series).localeCompare(titleKey(b.series)) ||
      (a.seriesIndex ?? Infinity) - (b.seriesIndex ?? Infinity) || byTitle(a, b),
  };
  const words = ["The", "a", "Émile", "zebra", "Ночной", "дозор", "Ёлка", "apple", "Apple", "10", "9", "Война", "über", "An", "café"];
  let seed = 7;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const books = Array.from({ length: 400 }, (_, i) => L.normalizeBook({
    title: `${words[rnd(words.length)]} ${words[rnd(words.length)]} ${rnd(50)}`,
    author: rnd(5) ? `${words[rnd(words.length)]} ${words[rnd(words.length)]}` : "",
    series: rnd(3) ? "" : words[rnd(words.length)],
    seriesIndex: rnd(4) ? rnd(9) : null,
    year: rnd(3) ? 1900 + rnd(120) : null,
    rating: rnd(6),
    pages: rnd(4) ? rnd(900) : null,
    addedAt: new Date(1.7e12 + rnd(1000) * 1000).toISOString(),
  }));
  for (const key of Object.keys(ref)) {
    assert.deepEqual(L.sortBooks(books, key).map((b) => b.id), books.slice().sort(ref[key]).map((b) => b.id), key);
  }
});
