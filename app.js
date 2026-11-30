/* Book Organizer — UI layer. Data lives in localStorage; logic lives in lib.js. */
(function () {
  "use strict";
  const L = window.BookLib;
  const STORAGE_KEY = "book-organizer:v1";
  const PREFS_KEY = "book-organizer:prefs";

  // ---------- State ----------
  let books = load();
  const prefs = Object.assign(
    { view: "grid", sort: "added", status: "all", genre: "", shelf: "", tag: "", minRating: 0 },
    safeParse(storageGet(PREFS_KEY)) || {}
  );
  let query = "";
  let editingId = null;

  // ---------- Storage ----------
  function storageGet(key) { try { return localStorage.getItem(key); } catch { return null; } }
  function storageSet(key, value) {
    try { localStorage.setItem(key, value); return true; }
    catch { toast("Couldn't save — browser storage is unavailable or full."); return false; }
  }
  function safeParse(s) { try { return JSON.parse(s); } catch { return null; } }
  function load() {
    const data = safeParse(storageGet(STORAGE_KEY));
    const list = Array.isArray(data) ? data : Array.isArray(data && data.books) ? data.books : [];
    return list.map((b) => L.normalizeBook(b)).filter((b) => b.title);
  }
  function save() { storageSet(STORAGE_KEY, JSON.stringify({ version: 1, books })); }
  function savePrefs() { storageSet(PREFS_KEY, JSON.stringify(prefs)); }

  // ---------- Helpers ----------
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  function hueFor(text) {
    let h = 0;
    for (const ch of String(text)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    const palette = ["#7b3f2a", "#2f5d62", "#4a4e8a", "#6d5a2b", "#7a2e4a", "#35603a", "#5b3a6e", "#8a5a1f", "#2c4f73", "#6b2f2f"];
    return palette[h % palette.length];
  }
  function starsHtml(n) {
    if (!n) return "";
    return `<span class="stars-display" aria-label="${n} out of 5 stars">${"★".repeat(n)}<span class="off">${"★".repeat(5 - n)}</span></span>`;
  }
  function coverHtml(b) {
    const img = b.cover || (b.isbn ? `https://covers.openlibrary.org/b/isbn/${encodeURIComponent(b.isbn)}-M.jpg?default=false` : "");
    return `<div class="cover" style="--hue:${hueFor(b.title + b.author)}">
      <div class="c-title">${esc(b.title)}</div>
      <div class="c-author">${esc(b.author)}</div>
      ${img ? `<img src="${esc(img)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()" />` : ""}
    </div>`;
  }

  let toastTimer;
  function toast(msg, action) {
    const el = $("#toast");
    el.innerHTML = `<span>${esc(msg)}</span>`;
    if (action) {
      const btn = document.createElement("button");
      btn.textContent = action.label;
      btn.onclick = () => { action.run(); el.hidden = true; };
      el.appendChild(btn);
    }
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (el.hidden = true), action ? 6000 : 3000);
  }

  function download(filename, text, type) {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const a = Object.assign(document.createElement("a"), { href: url, download: filename });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // ---------- Rendering ----------
  function currentFilters() {
    return { query, status: prefs.status, genre: prefs.genre, shelf: prefs.shelf, tag: prefs.tag, minRating: Number(prefs.minRating) || 0 };
  }

  function render() {
    renderStats();
    renderFilterOptions();
    renderBooks();
  }

  function renderStats() {
    const s = L.stats(books);
    const pct = (n) => (s.total ? (n / s.total) * 100 : 0);
    $("#stats").innerHTML = `
      <div class="stat"><strong>${s.total}</strong><span>books</span></div>
      <div class="stat"><strong>${s.authors}</strong><span>authors</span></div>
      <div class="stat"><strong>${s.byStatus.read}</strong><span>read</span></div>
      <div class="stat"><strong>${s.pagesRead.toLocaleString()}</strong><span>pages read</span></div>
      <div class="bar" title="Read ${s.byStatus.read} · Reading ${s.byStatus.reading} · To read ${s.byStatus["to-read"]}">
        <i style="width:${pct(s.byStatus.read)}%;background:var(--read)"></i>
        <i style="width:${pct(s.byStatus.reading)}%;background:var(--reading)"></i>
        <i style="width:${pct(s.byStatus["to-read"])}%;background:var(--to-read)"></i>
      </div>
      ${s.avgRating ? `<div class="genres">Average rating ★ ${s.avgRating}</div>` : ""}
      ${s.topGenres.length ? `<div class="genres">Top genres: ${s.topGenres.map(([g, n]) => `${esc(g)} (${n})`).join(", ")}</div>` : ""}
    `;

    const counts = { all: s.total, ...s.byStatus };
    const tabs = [["all", "All"], ...L.STATUSES.map((st) => [st, L.STATUS_LABELS[st]])];
    $("#status-tabs").innerHTML = tabs
      .map(([v, label]) => `<button type="button" role="radio" data-status="${v}" aria-checked="${prefs.status === v}">${label}<span class="n">${counts[v] || 0}</span></button>`)
      .join("");
  }

  function fillSelect(select, values, allLabel, selected) {
    select.innerHTML = `<option value="">${allLabel}</option>` +
      values.map((v) => `<option value="${esc(v)}"${v === selected ? " selected" : ""}>${esc(v)}</option>`).join("");
    if (selected && !values.includes(selected)) select.value = "";
  }

  function renderFilterOptions() {
    const genres = L.uniqueValues(books, "genre");
    const shelves = L.uniqueValues(books, "shelf");
    const tags = L.uniqueValues(books, "tags");
    // Drop filters that no longer match anything (e.g. after deleting the last book in a genre).
    if (prefs.genre && !genres.includes(prefs.genre)) prefs.genre = "";
    if (prefs.shelf && !shelves.includes(prefs.shelf)) prefs.shelf = "";
    if (prefs.tag && !tags.includes(prefs.tag)) prefs.tag = "";
    fillSelect($("#filter-genre"), genres, "All genres", prefs.genre);
    fillSelect($("#filter-shelf"), shelves, "All shelves", prefs.shelf);
    fillSelect($("#filter-tag"), tags, "All tags", prefs.tag);
    $("#filter-rating").value = String(prefs.minRating || 0);
    $("#genre-list").innerHTML = genres.map((g) => `<option value="${esc(g)}">`).join("");
    $("#shelf-list").innerHTML = shelves.map((s) => `<option value="${esc(s)}">`).join("");
  }

  function renderBooks() {
    const list = L.sortBooks(L.filterBooks(books, currentFilters()), prefs.sort);
    const container = $("#books");
    container.className = "books " + prefs.view;
    $("#sort").value = prefs.sort;
    $$(".view-toggle button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.view === prefs.view)));

    const filtered = list.length !== books.length;
    $("#result-count").textContent = books.length
      ? filtered ? `Showing ${list.length} of ${books.length} books` : `${books.length} book${books.length === 1 ? "" : "s"}`
      : "";

    container.innerHTML = list.map((b) => `
      <button type="button" class="book" data-id="${esc(b.id)}" aria-label="Edit ${esc(b.title)}">
        ${coverHtml(b)}
        <div class="book-meta">
          <div class="book-title">${esc(b.title)}</div>
          <div class="book-author">${esc(b.author || "Unknown author")}</div>
          <div class="book-extra">${esc([b.genre, b.year, b.shelf].filter(Boolean).join(" · "))}</div>
          <div class="book-row">
            <span class="badge ${b.status}">${L.STATUS_LABELS[b.status]}</span>
            ${starsHtml(b.rating)}
          </div>
          ${b.tags.length ? `<div class="tags">${b.tags.slice(0, 4).map((t) => `<span class="tag">${esc(t)}</span>`).join("")}</div>` : ""}
        </div>
      </button>`).join("");

    const empty = $("#empty");
    if (!books.length) {
      empty.innerHTML = `<h2>Your library is empty</h2>
        <p>Add your first book — enter an ISBN to fill in the details automatically.</p>
        <button type="button" class="btn primary" data-empty="add">+ Add book</button>
        <button type="button" class="btn" data-empty="sample">Load sample books</button>
        <button type="button" class="btn" data-empty="import">Import a file</button>`;
      empty.hidden = false;
    } else if (!list.length) {
      empty.innerHTML = `<h2>No matching books</h2><p>Try a different search or clear your filters.</p>
        <button type="button" class="btn" data-empty="reset">Reset filters</button>`;
      empty.hidden = false;
    } else empty.hidden = true;
  }

  // ---------- Dialog ----------
  const dialog = $("#book-dialog");
  const form = $("#book-form");

  function setRating(n) {
    form.elements.rating.value = String(n);
    $$("#rating-stars button[data-star]").forEach((b) => b.classList.toggle("on", Number(b.dataset.star) <= n));
  }
  function buildStars() {
    $("#rating-stars").innerHTML =
      [1, 2, 3, 4, 5].map((n) => `<button type="button" data-star="${n}" aria-label="${n} star${n > 1 ? "s" : ""}">★</button>`).join("") +
      `<button type="button" class="clear" data-star="0">clear</button>`;
  }

  function openDialog(book) {
    editingId = book ? book.id : null;
    form.reset();
    $("#dialog-title").textContent = book ? "Edit book" : "Add book";
    $("#btn-delete").hidden = !book;
    $("#lookup-status").textContent = "";
    $("#lookup-status").className = "hint";
    form.elements.title.classList.remove("invalid");
    const b = book || {};
    for (const name of ["isbn", "title", "author", "genre", "shelf", "year", "pages", "publisher", "cover", "notes"]) {
      form.elements[name].value = b[name] ?? "";
    }
    form.elements.status.value = b.status || (prefs.status !== "all" ? prefs.status : "to-read");
    form.elements.tags.value = (b.tags || []).join(", ");
    setRating(b.rating || 0);
    dialog.showModal();
    (book ? form.elements.title : form.elements.isbn).focus();
  }

  function readForm() {
    const fd = new FormData(form);
    const data = Object.fromEntries(fd.entries());
    return data;
  }

  function onSubmit(e) {
    e.preventDefault();
    const data = readForm();
    if (!data.title.trim()) {
      form.elements.title.classList.add("invalid");
      form.elements.title.focus();
      $("#lookup-status").textContent = "A title is required.";
      $("#lookup-status").className = "hint error";
      return;
    }
    if (editingId) {
      const idx = books.findIndex((b) => b.id === editingId);
      books[idx] = L.normalizeBook(data, books[idx]);
      toast(`Updated “${books[idx].title}”`);
    } else {
      const nb = L.normalizeBook(data);
      const dup = books.find((b) => (nb.isbn && b.isbn === nb.isbn) ||
        (b.title.toLowerCase() === nb.title.toLowerCase() && b.author.toLowerCase() === nb.author.toLowerCase()));
      if (dup && !confirm(`“${dup.title}” is already in your library. Add another copy anyway?`)) return;
      books.push(nb);
      toast(`Added “${nb.title}”`);
    }
    save();
    dialog.close();
    render();
  }

  function deleteBook(id) {
    const idx = books.findIndex((b) => b.id === id);
    if (idx < 0) return;
    const [removed] = books.splice(idx, 1);
    save();
    render();
    toast(`Deleted “${removed.title}”`, {
      label: "Undo",
      run: () => { books.splice(idx, 0, removed); save(); render(); },
    });
  }

  // ---------- ISBN lookup (Open Library) ----------
  async function lookupIsbn() {
    const status = $("#lookup-status");
    const isbn = L.normalizeIsbn(form.elements.isbn.value);
    status.className = "hint";
    if (!isbn) { status.textContent = "Enter an ISBN first."; status.className = "hint error"; return; }
    if (!L.isValidIsbn(isbn)) { status.textContent = "That doesn't look like a valid ISBN-10 or ISBN-13."; status.className = "hint error"; return; }
    status.textContent = "Looking up…";
    const btn = $("#btn-lookup");
    btn.disabled = true;
    try {
      const res = await fetch(`https://openlibrary.org/api/books?bibkeys=ISBN:${isbn}&format=json&jscmd=data`);
      if (!res.ok) throw new Error("HTTP " + res.status);
      const json = await res.json();
      const d = json["ISBN:" + isbn];
      if (!d) { status.textContent = "No match found on Open Library — fill in the details manually."; return; }
      const set = (name, value) => { if (value && !form.elements[name].value) form.elements[name].value = value; };
      form.elements.isbn.value = isbn;
      set("title", d.subtitle ? `${d.title}: ${d.subtitle}` : d.title);
      set("author", (d.authors || []).map((a) => a.name).join(", "));
      set("publisher", (d.publishers || []).map((p) => p.name)[0]);
      set("pages", d.number_of_pages);
      const year = String(d.publish_date || "").match(/\d{4}/);
      set("year", year && year[0]);
      const subject = (d.subjects || []).map((s) => s.name).find((s) => s.length < 30);
      set("genre", subject);
      set("cover", d.cover && (d.cover.medium || d.cover.large));
      status.textContent = `Found “${d.title}”. Review the details and save.`;
    } catch (err) {
      status.textContent = "Lookup failed (are you offline?). You can still enter details manually.";
      status.className = "hint error";
    } finally {
      btn.disabled = false;
    }
  }

  // ---------- Import / export ----------
  function exportJson() {
    download(`books-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), books }, null, 2), "application/json");
  }
  function exportCsv() {
    download(`books-${new Date().toISOString().slice(0, 10)}.csv`, "﻿" + L.toCSV(books), "text/csv");
  }
  async function importFile(file) {
    try {
      const text = await file.text();
      let incoming;
      if (/\.json$/i.test(file.name) || /^\s*[[{]/.test(text)) {
        const data = JSON.parse(text);
        incoming = Array.isArray(data) ? data : data.books;
        if (!Array.isArray(incoming)) throw new Error("No books array found");
      } else {
        incoming = L.parseCSV(text);
      }
      const result = L.mergeBooks(books, incoming);
      books = result.books;
      save();
      render();
      toast(`Imported: ${result.added} added, ${result.updated} updated.`);
    } catch (err) {
      toast("Import failed: " + err.message);
    }
  }

  function loadSamples() {
    const samples = [
      { title: "Pride and Prejudice", author: "Jane Austen", isbn: "9780141439518", genre: "Classic", year: 1813, pages: 480, status: "read", rating: 5, shelf: "Living room", tags: "romance, favorite" },
      { title: "The Left Hand of Darkness", author: "Ursula K. Le Guin", isbn: "9780441478125", genre: "Science fiction", year: 1969, pages: 304, status: "read", rating: 4, shelf: "Study", tags: "hugo winner" },
      { title: "Sapiens", author: "Yuval Noah Harari", isbn: "9780062316097", genre: "History", year: 2011, pages: 464, status: "reading", shelf: "Bedside", tags: "nonfiction" },
      { title: "The Name of the Wind", author: "Patrick Rothfuss", isbn: "9780756404741", genre: "Fantasy", year: 2007, pages: 662, status: "to-read", shelf: "Study", tags: "series" },
      { title: "Beloved", author: "Toni Morrison", isbn: "9781400033416", genre: "Literary fiction", year: 1987, pages: 324, status: "to-read", shelf: "Living room", tags: "pulitzer" },
      { title: "Thinking, Fast and Slow", author: "Daniel Kahneman", isbn: "9780374533557", genre: "Psychology", year: 2011, pages: 499, status: "read", rating: 4, shelf: "Study", tags: "nonfiction, lent out" },
    ];
    const result = L.mergeBooks(books, samples);
    books = result.books;
    save();
    render();
    toast(`Loaded ${result.added} sample book${result.added === 1 ? "" : "s"}.`);
  }

  function clearAll() {
    if (!books.length) return;
    if (!confirm(`Delete all ${books.length} books? Consider exporting a backup first.`)) return;
    const backup = books;
    books = [];
    save();
    render();
    toast("All books deleted", { label: "Undo", run: () => { books = backup; save(); render(); } });
  }

  // ---------- Events ----------
  function bind() {
    let searchTimer;
    $("#search").addEventListener("input", (e) => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => { query = e.target.value; renderBooks(); }, 120);
    });
    $("#btn-add").addEventListener("click", () => openDialog(null));
    $("#books").addEventListener("click", (e) => {
      const card = e.target.closest(".book");
      if (card) openDialog(books.find((b) => b.id === card.dataset.id));
    });
    $("#status-tabs").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-status]");
      if (!btn) return;
      prefs.status = btn.dataset.status; savePrefs(); render();
    });
    const filterMap = { "#filter-genre": "genre", "#filter-shelf": "shelf", "#filter-tag": "tag", "#filter-rating": "minRating" };
    for (const [sel, key] of Object.entries(filterMap)) {
      $(sel).addEventListener("change", (e) => { prefs[key] = key === "minRating" ? Number(e.target.value) : e.target.value; savePrefs(); renderBooks(); });
    }
    const resetFilters = () => {
      Object.assign(prefs, { status: "all", genre: "", shelf: "", tag: "", minRating: 0 });
      query = ""; $("#search").value = "";
      savePrefs(); render();
    };
    $("#btn-reset").addEventListener("click", resetFilters);
    $("#sort").addEventListener("change", (e) => { prefs.sort = e.target.value; savePrefs(); renderBooks(); });
    $(".view-toggle").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-view]");
      if (btn) { prefs.view = btn.dataset.view; savePrefs(); renderBooks(); }
    });

    // Menu
    const menu = $(".menu");
    const actions = {
      "export-json": exportJson,
      "export-csv": exportCsv,
      import: () => $("#import-file").click(),
      sample: loadSamples,
      clear: clearAll,
    };
    menu.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-action]");
      if (btn) { menu.open = false; actions[btn.dataset.action](); }
    });
    document.addEventListener("click", (e) => { if (!menu.contains(e.target)) menu.open = false; });
    $("#import-file").addEventListener("change", (e) => {
      const file = e.target.files[0];
      if (file) importFile(file);
      e.target.value = "";
    });
    $("#empty").addEventListener("click", (e) => {
      const a = e.target.closest("[data-empty]");
      if (!a) return;
      ({ add: () => openDialog(null), sample: loadSamples, import: () => $("#import-file").click(), reset: resetFilters })[a.dataset.empty]();
    });

    // Dialog
    buildStars();
    form.addEventListener("submit", onSubmit);
    $$("[data-close]", dialog).forEach((b) => b.addEventListener("click", () => dialog.close()));
    dialog.addEventListener("click", (e) => { if (e.target === dialog) dialog.close(); });
    $("#rating-stars").addEventListener("click", (e) => {
      const b = e.target.closest("[data-star]");
      if (b) setRating(Number(b.dataset.star));
    });
    $("#btn-lookup").addEventListener("click", lookupIsbn);
    form.elements.isbn.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); lookupIsbn(); } });
    form.elements.title.addEventListener("input", (e) => e.target.classList.remove("invalid"));
    $("#btn-delete").addEventListener("click", () => {
      const b = books.find((x) => x.id === editingId);
      if (b && confirm(`Delete “${b.title}”?`)) { dialog.close(); deleteBook(b.id); }
    });

    // Keyboard shortcuts: "/" focuses search, "n" adds a book.
    document.addEventListener("keydown", (e) => {
      if (dialog.open || e.ctrlKey || e.metaKey || e.altKey) return;
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) return;
      if (e.key === "/") { e.preventDefault(); $("#search").focus(); }
      else if (e.key === "n") { e.preventDefault(); openDialog(null); }
    });

    // Keep multiple tabs in sync.
    window.addEventListener("storage", (e) => { if (e.key === STORAGE_KEY) { books = load(); render(); } });
  }

  bind();
  render();
})();
