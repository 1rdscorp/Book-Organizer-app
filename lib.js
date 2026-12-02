/* Pure, DOM-free helpers for the Book Organizer. Usable in the browser
 * (window.BookLib) and in Node (module.exports) so they can be unit tested. */
(function (root) {
  "use strict";

  const STATUSES = ["to-read", "reading", "read"];
  const STATUS_LABELS = { "to-read": "To read", reading: "Reading", read: "Read" };

  const FIELDS = [
    "title", "author", "isbn", "genre", "year", "pages", "publisher",
    "status", "rating", "shelf", "tags", "notes", "cover", "addedAt", "updatedAt", "id",
    "format", "filePath", "folderId", "fileSize", "lookup", "metaSource", "hideCover", "customCover", "coverStamp",
  ];
  const LOOKUP_STATES = ["", "pending", "matched", "unmatched"];

  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function normalizeIsbn(value) {
    return String(value || "").replace(/[^0-9Xx]/g, "").toUpperCase();
  }

  function isValidIsbn(value) {
    const s = normalizeIsbn(value);
    if (s.length === 10) {
      let sum = 0;
      for (let i = 0; i < 10; i++) {
        const c = s[i];
        if (c === "X" && i !== 9) return false;
        const v = c === "X" ? 10 : Number(c);
        sum += v * (10 - i);
      }
      return sum % 11 === 0;
    }
    if (s.length === 13 && /^\d+$/.test(s)) {
      let sum = 0;
      for (let i = 0; i < 13; i++) sum += Number(s[i]) * (i % 2 ? 3 : 1);
      return sum % 10 === 0;
    }
    return false;
  }

  function parseTags(value) {
    if (Array.isArray(value)) value = value.join(",");
    const seen = new Set();
    return String(value || "")
      .split(/[,;|]/)
      .map((t) => t.trim())
      .filter((t) => t && !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase()));
  }

  function toInt(value, min, max) {
    const n = parseInt(value, 10);
    if (Number.isNaN(n)) return null;
    return Math.min(max, Math.max(min, n));
  }

  /** Coerce arbitrary input (form data, imported JSON/CSV row) into a valid book. */
  function normalizeBook(input, existing) {
    const now = new Date().toISOString();
    const b = Object.assign({}, existing || {}, input || {});
    const status = STATUSES.includes(b.status) ? b.status : "to-read";
    return {
      id: b.id ? String(b.id) : uid(),
      title: String(b.title || "").trim(),
      author: String(b.author || "").trim(),
      isbn: normalizeIsbn(b.isbn),
      genre: String(b.genre || "").trim(),
      year: toInt(b.year, -3000, 3000),
      pages: toInt(b.pages, 0, 100000),
      publisher: String(b.publisher || "").trim(),
      status,
      rating: toInt(b.rating, 0, 5) || 0,
      shelf: String(b.shelf || "").trim(),
      tags: parseTags(b.tags),
      notes: String(b.notes || ""),
      cover: /^https?:\/\//i.test(String(b.cover || "")) ? String(b.cover) : "",
      // Fields for books imported from folders on the user's computer.
      format: String(b.format || "").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 8),
      filePath: String(b.filePath || ""),
      folderId: b.folderId ? String(b.folderId) : "",
      fileSize: toInt(b.fileSize, 0, Number.MAX_SAFE_INTEGER),
      lookup: LOOKUP_STATES.includes(b.lookup) ? b.lookup : "",
      metaSource: String(b.metaSource || ""),
      // The user removed the cover picture: show the generated cover and don't fetch/extract one again.
      hideCover: b.hideCover === true || b.hideCover === "true",
      // The cover is a picture the user uploaded (stored locally); it wins over file and online covers.
      customCover: b.customCover === true || b.customCover === "true",
      // When this book's locally stored cover picture last changed (lets other synced PCs fetch it).
      coverStamp: String(b.coverStamp || ""),
      addedAt: b.addedAt || now,
      updatedAt: existing ? now : b.updatedAt || now,
    };
  }

  /** Last name of the first author, for "sort by author". */
  function authorSortKey(author) {
    const first = String(author || "").split(/,|&| and /)[0].trim();
    const parts = first.split(/\s+/);
    return (parts.length > 1 ? parts[parts.length - 1] + " " + parts.slice(0, -1).join(" ") : first).toLowerCase();
  }

  function titleSortKey(title) {
    return String(title || "").toLowerCase().replace(/^(the|a|an)\s+/, "");
  }

  function filterBooks(books, opts) {
    const o = opts || {};
    const terms = String(o.query || "").toLowerCase().split(/\s+/).filter(Boolean);
    return books.filter((b) => {
      if (o.status && o.status !== "all" && b.status !== o.status) return false;
      if (o.genre && b.genre !== o.genre) return false;
      if (o.shelf && b.shelf !== o.shelf) return false;
      if (o.tag && !b.tags.includes(o.tag)) return false;
      if (o.minRating && b.rating < o.minRating) return false;
      if (o.folderId && b.folderId !== o.folderId) return false;
      if (o.unmatched && b.lookup !== "unmatched") return false;
      if (!terms.length) return true;
      const hay = [b.title, b.author, b.isbn, b.genre, b.publisher, b.shelf, b.notes, b.tags.join(" "), b.year, b.format, b.filePath]
        .join(" ")
        .toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
  }

  const SORTERS = {
    added: (a, b) => (b.addedAt || "").localeCompare(a.addedAt || ""),
    title: (a, b) => titleSortKey(a.title).localeCompare(titleSortKey(b.title)),
    author: (a, b) => authorSortKey(a.author).localeCompare(authorSortKey(b.author)) || SORTERS.title(a, b),
    year: (a, b) => (b.year ?? -Infinity) - (a.year ?? -Infinity) || SORTERS.title(a, b),
    rating: (a, b) => b.rating - a.rating || SORTERS.title(a, b),
    pages: (a, b) => (b.pages ?? -1) - (a.pages ?? -1) || SORTERS.title(a, b),
  };

  function sortBooks(books, key) {
    return books.slice().sort(SORTERS[key] || SORTERS.added);
  }

  function uniqueValues(books, field) {
    const set = new Set();
    for (const b of books) {
      const v = b[field];
      if (Array.isArray(v)) v.forEach((x) => x && set.add(x));
      else if (v) set.add(v);
    }
    return Array.from(set).sort((a, b) => String(a).localeCompare(String(b)));
  }

  function stats(books) {
    const byStatus = { "to-read": 0, reading: 0, read: 0 };
    let pagesRead = 0, ratedCount = 0, ratingSum = 0;
    const genres = {};
    for (const b of books) {
      byStatus[b.status] = (byStatus[b.status] || 0) + 1;
      if (b.status === "read" && b.pages) pagesRead += b.pages;
      if (b.rating) { ratedCount++; ratingSum += b.rating; }
      if (b.genre) genres[b.genre] = (genres[b.genre] || 0) + 1;
    }
    const topGenres = Object.entries(genres).sort((a, b) => b[1] - a[1]).slice(0, 5);
    return {
      total: books.length,
      byStatus,
      pagesRead,
      avgRating: ratedCount ? Math.round((ratingSum / ratedCount) * 10) / 10 : 0,
      authors: uniqueValues(books, "author").length,
      topGenres,
    };
  }

  // ---------- Grouping ("auto-sort" view) ----------
  const GROUPERS = {
    genre: { key: (b) => b.genre, empty: "No genre" },
    author: { key: (b) => String(b.author || "").split(",")[0].trim(), empty: "Unknown author", sortKey: (k) => authorSortKey(k) },
    folder: { key: (b) => (b.filePath ? b.filePath.split("/").slice(0, -1).join(" / ") : ""), empty: "Not from a folder" },
    format: { key: (b) => (b.format ? b.format.toUpperCase() : ""), empty: "Physical / no file" },
    status: { key: (b) => STATUS_LABELS[b.status], order: ["Reading", "To read", "Read"] },
    shelf: { key: (b) => b.shelf, empty: "No shelf" },
    decade: { key: (b) => (b.year ? Math.floor(b.year / 10) * 10 + "s" : ""), empty: "Unknown year", sortKey: (k) => -parseInt(k, 10) },
  };

  /** Split an already-sorted list into labelled groups. Returns [{ label, books }]. */
  function groupBooks(books, by) {
    const g = GROUPERS[by];
    if (!g) return [{ label: "", books }];
    const map = new Map();
    for (const b of books) {
      const k = g.key(b) || "";
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(b);
    }
    const keys = Array.from(map.keys()).filter(Boolean);
    if (g.order) keys.sort((a, b) => g.order.indexOf(a) - g.order.indexOf(b));
    else if (g.sortKey) keys.sort((a, b) => { const x = g.sortKey(a), y = g.sortKey(b); return typeof x === "number" ? x - y : String(x).localeCompare(String(y)); });
    else keys.sort((a, b) => a.localeCompare(b));
    const groups = keys.map((k) => ({ label: k, books: map.get(k) }));
    if (map.has("")) groups.push({ label: g.empty, books: map.get(""), empty: true });
    return groups;
  }

  // ---------- Duplicates ----------
  function toIsbn13(value) {
    const s = normalizeIsbn(value);
    if (s.length === 10 && isValidIsbn(s)) {
      const core = "978" + s.slice(0, 9);
      let sum = 0;
      for (let i = 0; i < 12; i++) sum += Number(core[i]) * (i % 2 ? 3 : 1);
      return core + ((10 - (sum % 10)) % 10);
    }
    return s.length === 13 && isValidIsbn(s) ? s : "";
  }
  /** "The Hobbit: or There and Back Again (Illustrated)" -> "hobbit" */
  function duplicateTitleKey(title) {
    let t = String(title || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    const base = t.replace(/\s*[:([].*$/, "").replace(/\s+[-–—]\s+.*$/, "");
    if (base.replace(/[^\p{L}\p{N}]/gu, "").length >= 2) t = base;
    return t.replace(/^(the|a|an)\s+/, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  }
  function duplicateAuthorKey(author) {
    const first = String(author || "").split(/,|&|;| and /i)[0];
    const words = first.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^\p{L}\s]+/gu, " ").split(/\s+/).filter((w) => w.length > 1);
    return words.pop() || "";
  }
  const STATUS_RANK = { "to-read": 0, reading: 1, read: 2 };
  /** How much information/effort a copy carries; the best copy is suggested as the one to keep. */
  function keepScore(b) {
    return (b.filePath ? 4 : 0) + (b.cover ? 1 : 0) + (b.isbn ? 1 : 0) + (b.rating ? 2 : 0) + STATUS_RANK[b.status] +
      (b.notes ? 2 : 0) + (b.tags.length ? 1 : 0) + (b.lookup === "matched" || b.metaSource === "file" ? 1 : 0);
  }
  const DUP_REASONS = { isbn: "Same ISBN", title: "Same title and author", file: "Same file type and size" };

  /**
   * Group books that are probably the same book. Returns [{ ids, books, reasons }],
   * best copy first. `ignored` is a list of group signatures (sorted ids joined by "|")
   * the user marked as "not duplicates".
   */
  function findDuplicates(books, { ignored = [] } = {}) {
    const parent = books.map((_, i) => i);
    const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
    const reasonsOf = new Map();
    const union = (a, b, why) => {
      const ra = find(a), rb = find(b);
      if (ra !== rb) parent[rb] = ra;
      for (const i of [a, b]) {
        if (!reasonsOf.has(i)) reasonsOf.set(i, new Set());
        reasonsOf.get(i).add(why);
      }
    };
    const firstByKey = new Map();
    const link = (key, i, why) => {
      if (firstByKey.has(key)) union(firstByKey.get(key), i, why);
      else firstByKey.set(key, i);
    };
    const byTitle = new Map();
    books.forEach((b, i) => {
      const isbn = toIsbn13(b.isbn);
      if (isbn) link("isbn:" + isbn, i, "isbn");
      const tk = duplicateTitleKey(b.title);
      if (tk.length >= 2) {
        link("ta:" + tk + "|" + duplicateAuthorKey(b.author), i, "title");
        if (!byTitle.has(tk)) byTitle.set(tk, []);
        byTitle.get(tk).push(i);
      }
      if (b.format && b.fileSize >= 20000) link("file:" + b.format + "|" + b.fileSize, i, "file");
    });
    // A copy without an author matches any copy with the same title.
    for (const list of byTitle.values()) {
      const anon = list.filter((i) => !duplicateAuthorKey(books[i].author));
      if (anon.length && list.length > 1) for (const i of list) if (i !== anon[0]) union(anon[0], i, "title");
    }
    const groups = new Map();
    books.forEach((_, i) => {
      const r = find(i);
      if (!groups.has(r)) groups.set(r, []);
      groups.get(r).push(i);
    });
    const skip = new Set(ignored);
    const out = [];
    for (const idx of groups.values()) {
      if (idx.length < 2) continue;
      const list = idx.map((i) => books[i]).sort((a, b) => keepScore(b) - keepScore(a));
      const ids = list.map((b) => b.id);
      const signature = ids.slice().sort().join("|");
      if (skip.has(signature)) continue;
      const reasons = new Set();
      for (const i of idx) for (const r of reasonsOf.get(i) || []) reasons.add(r);
      out.push({ ids, books: list, signature, reasons: Array.from(reasons).map((r) => DUP_REASONS[r]) });
    }
    return out.sort((a, b) => titleSortKey(a.books[0].title).localeCompare(titleSortKey(b.books[0].title)));
  }

  /** Fold what the user recorded on the other copies (rating, status, tags, notes…) into the copy being kept. */
  function mergeDuplicateInto(keeper, others) {
    const patch = { tags: keeper.tags.slice() };
    let rating = keeper.rating, status = keeper.status;
    const notes = keeper.notes ? [keeper.notes] : [];
    for (const o of others) {
      rating = Math.max(rating, o.rating || 0);
      if (STATUS_RANK[o.status] > STATUS_RANK[status]) status = o.status;
      for (const t of o.tags) if (!patch.tags.some((x) => x.toLowerCase() === t.toLowerCase())) patch.tags.push(t);
      if (o.notes && !notes.some((n) => n.includes(o.notes))) notes.push(o.notes);
      for (const k of ["isbn", "genre", "year", "pages", "publisher", "shelf", "cover"]) {
        if (!keeper[k] && !patch[k] && o[k]) patch[k] = o[k];
      }
    }
    Object.assign(patch, { rating, status, notes: notes.join("\n\n") });
    return normalizeBook(patch, keeper);
  }

  // ---------- Cloud sync: merging two copies of the library ----------
  const newer = (a, b) => String(a || "") > String(b || "");
  const TOMBSTONE_DAYS = 365;

  /**
   * Merge the library on this PC with the shared copy (e.g. on Google Drive).
   * Each book/folder keeps whichever copy was changed last; deletions are recorded as
   * tombstones ({ id: deletedAt }, folders prefixed "folder:") and win over older copies.
   * Reading progress keeps the newest position per book.
   */
  function mergeLibraries(local, remote) {
    const a = local || {}, b = remote || {};
    const deleted = Object.assign({}, a.deleted || {});
    for (const [k, t] of Object.entries(b.deleted || {})) if (!deleted[k] || newer(t, deleted[k])) deleted[k] = t;
    const cutoff = new Date(Date.now() - TOMBSTONE_DAYS * 864e5).toISOString();
    for (const k of Object.keys(deleted)) if (deleted[k] < cutoff) delete deleted[k];

    // Newest wins; on an exact tie the same copy wins on every PC, so all PCs settle on one version.
    const wins = (x, y, stamp) => newer(stamp(x), stamp(y)) || (stamp(x) === stamp(y) && JSON.stringify(x) > JSON.stringify(y));
    const pick = (listA, listB, prefix, stamp) => {
      const map = new Map();
      for (const it of [...(listA || []), ...(listB || [])]) {
        if (!it || !it.id) continue;
        const cur = map.get(it.id);
        if (!cur || wins(it, cur, stamp)) map.set(it.id, it);
      }
      return Array.from(map.values()).filter((it) => {
        const d = deleted[prefix + it.id];
        return !d || newer(stamp(it), d);
      });
    };
    const books = pick(a.books, b.books, "", (x) => x.updatedAt).map((x) => normalizeBook(x));
    const folders = pick(a.folders, b.folders, "folder:", (x) => x.updatedAt || x.addedAt);
    const progress = Object.assign({}, a.progress || {});
    for (const [id, p] of Object.entries(b.progress || {})) if (p && (!progress[id] || wins(p, progress[id], (x) => x.at))) progress[id] = p;
    for (const id of Object.keys(progress)) if (deleted[id] && !books.some((x) => x.id === id)) delete progress[id];
    const notDuplicates = Array.from(new Set([...(a.notDuplicates || []), ...(b.notDuplicates || [])]));
    return { books, folders, deleted, progress, notDuplicates };
  }

  /** A stable string of the shared parts of a library, to tell whether anything actually changed. */
  function libraryFingerprint(lib) {
    const l = lib || {};
    const byId = (x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0);
    const sortKeys = (o) => Object.keys(o || {}).sort().map((k) => [k, o[k]]);
    return JSON.stringify([
      (l.books || []).slice().sort(byId),
      (l.folders || []).map((f) => ({ id: f.id, name: f.name, path: f.path || "", addedAt: f.addedAt, updatedAt: f.updatedAt || "" })).sort(byId),
      sortKeys(l.deleted),
      sortKeys(l.progress),
      (l.notDuplicates || []).slice().sort(),
    ]);
  }

  // ---------- CSV ----------
  const CSV_COLUMNS = ["title", "author", "isbn", "genre", "year", "pages", "publisher", "status", "rating", "shelf", "tags", "notes", "cover", "format", "filePath", "addedAt"];

  function csvEscape(value) {
    const s = value == null ? "" : String(value);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function toCSV(books) {
    const lines = [CSV_COLUMNS.join(",")];
    for (const b of books) {
      lines.push(CSV_COLUMNS.map((c) => csvEscape(c === "tags" ? b.tags.join("; ") : b[c])).join(","));
    }
    return lines.join("\r\n") + "\r\n";
  }

  function parseCSV(text) {
    const rows = [];
    let row = [], field = "", inQuotes = false, i = 0;
    text = String(text || "").replace(/^﻿/, "");
    while (i < text.length) {
      const c = text[i];
      if (inQuotes) {
        if (c === '"') {
          if (text[i + 1] === '"') { field += '"'; i++; }
          else inQuotes = false;
        } else field += c;
      } else if (c === '"') inQuotes = true;
      else if (c === ",") { row.push(field); field = ""; }
      else if (c === "\n" || c === "\r") {
        if (c === "\r" && text[i + 1] === "\n") i++;
        row.push(field); rows.push(row); row = []; field = "";
      } else field += c;
      i++;
    }
    if (field !== "" || row.length) { row.push(field); rows.push(row); }
    const nonEmpty = rows.filter((r) => r.some((f) => f.trim() !== ""));
    if (!nonEmpty.length) return [];
    const header = nonEmpty[0].map((h) => h.trim().toLowerCase());
    // Accept a few common alternative headers (e.g. Goodreads exports).
    const alias = { "my rating": "rating", "isbn13": "isbn", "year published": "year", "number of pages": "pages", "bookshelves": "tags", "exclusive shelf": "status", "my review": "notes", "date added": "addedAt" };
    const keys = header.map((h) => alias[h] || h);
    return nonEmpty.slice(1).map((r) => {
      const obj = {};
      keys.forEach((k, idx) => {
        if (!FIELDS.includes(k)) return;
        if (obj[k] && k === "isbn") return; // prefer the first ISBN column found
        obj[k] = (r[idx] || "").replace(/^="?|"$/g, "").trim();
      });
      if (obj.status === "currently-reading") obj.status = "reading";
      return obj;
    }).filter((o) => o.title);
  }

  /** Merge imported books into the library; dedupe by ISBN, then title+author. */
  function mergeBooks(existing, incoming) {
    const result = existing.slice();
    const byIsbn = new Map();
    const byTitleAuthor = new Map();
    const taKey = (b) => b.title.toLowerCase() + "|" + b.author.toLowerCase();
    const index = (b, i) => {
      if (b.isbn) byIsbn.set(b.isbn, i);
      byTitleAuthor.set(taKey(b), i);
    };
    result.forEach(index);
    let added = 0, updated = 0;
    for (const raw of incoming || []) {
      if (!raw || typeof raw !== "object") continue;
      const candidate = normalizeBook(Object.assign({}, raw, { id: undefined }));
      if (!candidate.title) continue;
      let i = candidate.isbn ? byIsbn.get(candidate.isbn) : undefined;
      if (i === undefined) {
        i = byTitleAuthor.get(taKey(candidate));
        // Same title+author but a different ISBN is a different edition, keep both.
        if (i !== undefined && candidate.isbn && result[i].isbn && result[i].isbn !== candidate.isbn) i = undefined;
      }
      if (i !== undefined) {
        const prior = result[i];
        const patch = {};
        for (const [k, v] of Object.entries(raw)) {
          if (v === "" || v == null || k === "id" || k === "addedAt") continue;
          if ((k === "title" || k === "author") && prior[k]) continue; // keep the user's spelling
          patch[k] = v;
        }
        result[i] = normalizeBook(patch, prior);
        index(result[i], i);
        updated++;
      } else {
        result.push(candidate);
        index(candidate, result.length - 1);
        added++;
      }
    }
    return { books: result, added, updated };
  }

  const api = {
    STATUSES, STATUS_LABELS, uid, normalizeIsbn, isValidIsbn, parseTags, normalizeBook,
    filterBooks, sortBooks, groupBooks, uniqueValues, stats, toCSV, parseCSV, mergeBooks, authorSortKey,
    findDuplicates, mergeDuplicateInto, duplicateTitleKey, toIsbn13, mergeLibraries, libraryFingerprint,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BookLib = api;
})(typeof window !== "undefined" ? window : globalThis);
