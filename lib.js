/* Pure, DOM-free helpers for the Book Organizer. Usable in the browser
 * (window.BookLib) and in Node (module.exports) so they can be unit tested. */
(function (root) {
  "use strict";

  const STATUSES = ["to-read", "reading", "read"];
  const STATUS_LABELS = { "to-read": "To read", reading: "Reading", read: "Read" };

  const FIELDS = [
    "title", "author", "isbn", "genre", "year", "pages", "publisher",
    "status", "rating", "shelf", "tags", "notes", "cover", "addedAt", "updatedAt", "id",
  ];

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
      if (!terms.length) return true;
      const hay = [b.title, b.author, b.isbn, b.genre, b.publisher, b.shelf, b.notes, b.tags.join(" "), b.year]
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

  // ---------- CSV ----------
  const CSV_COLUMNS = ["title", "author", "isbn", "genre", "year", "pages", "publisher", "status", "rating", "shelf", "tags", "notes", "cover", "addedAt"];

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
    filterBooks, sortBooks, uniqueValues, stats, toCSV, parseCSV, mergeBooks,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BookLib = api;
})(typeof window !== "undefined" ? window : globalThis);
