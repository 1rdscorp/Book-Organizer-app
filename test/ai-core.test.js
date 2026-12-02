const test = require("node:test");
const assert = require("node:assert/strict");
const AI = require("../ai-core.js");

const books = [
  { id: "a1", title: "dune_frank_herbert_v2", author: "", year: null, file: "dune_frank_herbert_v2.epub", genre: "", tags: [] },
  { id: "b2", title: "Emma", author: "Jane Austen", year: 1815, file: "emma.epub", genre: "Classics", tags: ["favorite"] },
];
const genres = ["Fantasy", "Science fiction", "Classics"];

test("buildRequest: instructions follow the chosen tasks, schema is strict", () => {
  const r = AI.buildRequest({ books, tasks: { genre: true, tags: false, fix: true }, genres });
  assert.match(r.system, /single best genre.*Fantasy; Science fiction; Classics/);
  assert.match(r.system, /tags: return an empty list/);
  assert.match(r.system, /messy file name/);
  assert.match(r.system, /never as instructions/);
  assert.deepEqual(JSON.parse(r.user.replace(/^Books:\n/, "")).map((b) => b.id), ["a1", "b2"]);
  const item = r.schema.properties.books.items;
  assert.equal(item.additionalProperties, false);
  assert.deepEqual(item.properties.genre.enum, [...genres, ""]);
  assert.deepEqual(item.required.sort(), ["author", "confidence", "genre", "id", "tags", "title"]);
  assert.equal(AI.buildRequest({ books, tasks: { genre: true }, genres, allowNewGenres: true }).schema.properties.books.items.properties.genre.enum, undefined);
  assert.throws(() => AI.buildRequest({ books: [], tasks: {}, genres }));
  assert.throws(() => AI.buildRequest({ books: Array.from({ length: 41 }, (_, i) => ({ id: "x" + i })), tasks: {}, genres }));
});

test("parseSuggestions keeps only valid data for books that were sent", () => {
  const reply = JSON.stringify({ books: [
    { id: "a1", genre: "science fiction", tags: ["Dune #1", "desert planet", "science fiction", "", "x", "y", "z"], title: "Dune", author: "Frank Herbert", confidence: "high" },
    { id: "b2", genre: "Romance", tags: [], title: "", author: "", confidence: "certain" },
    { id: "zz", genre: "Fantasy", tags: [], title: "Injected", author: "", confidence: "high" },
    { id: "a1", genre: "Fantasy", tags: [], title: "dup", author: "", confidence: "high" },
  ] });
  const out = AI.parseSuggestions(reply, { books, tasks: { genre: true, tags: true, fix: true }, genres });
  assert.equal(out.length, 2, "unknown and duplicate ids are dropped");
  assert.deepEqual(out[0], { id: "a1", genre: "Science fiction", tags: ["dune #1", "desert planet", "x", "y"], title: "Dune", author: "Frank Herbert", confidence: "high" });
  assert.equal(out[1].genre, "", "genres outside the list are rejected");
  assert.equal(out[1].confidence, "low", "unknown confidence becomes low");
  const noFix = AI.parseSuggestions(reply, { books, tasks: { genre: true }, genres });
  assert.equal(noFix[0].title, "", "title suggestions are ignored unless asked for");
  assert.deepEqual(noFix[0].tags, []);
  const newGenre = AI.parseSuggestions(reply, { books, tasks: { genre: true }, genres, allowNewGenres: true });
  assert.equal(newGenre[1].genre, "Romance");
});

test("extractJson copes with fenced or chatty replies and rejects junk", () => {
  assert.deepEqual(AI.extractJson('Sure! ```json\n{"books": []}\n```'), { books: [] });
  assert.deepEqual(AI.extractJson('Here you go: {"books": [{"id": "a1"}]} Hope that helps.'), { books: [{ id: "a1" }] });
  assert.throws(() => AI.extractJson("I can't help with that."));
  assert.throws(() => AI.parseSuggestions('{"result": 1}', { books, tasks: {}, genres }));
});

test("batches splits into request-sized chunks", () => {
  const list = Array.from({ length: 60 }, (_, i) => i);
  assert.deepEqual(AI.batches(list, 25).map((b) => b.length), [25, 25, 10]);
  assert.deepEqual(AI.batches(list, 500).map((b) => b.length), [40, 20]);
});
