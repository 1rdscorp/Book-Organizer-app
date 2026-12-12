/* Book Organizer — UI layer. Data lives in localStorage; logic lives in lib.js. */
(function () {
  "use strict";
  const L = window.BookLib;
  const S = window.BookScanner;
  const A = window.AudioMeta;
  // Present when running as the installed desktop app (see electron/preload.js).
  const desktop = window.desktop || null;
  const STORAGE_KEY = "book-organizer:v1";
  const PREFS_KEY = "book-organizer:prefs";
  const COVER_SEEN_KEY = "book-organizer:cover-seen"; // before 1.10; now in IndexedDB with the library

  // ---------- State ----------
  // The library is read from IndexedDB when the page starts (see loadLibrary at the bottom).
  let libraryLoaded = false;
  let books = [];
  let folders = [];
  // Deleted books/folders ({ id: deletedAt }, folders as "folder:<id>") so deletions reach other synced PCs.
  let deleted = {};
  let knownIds = new Set();
  // Per-PC settings that never sync: where each folder is on this PC, and books downloaded to it.
  const FOLDER_PATHS_KEY = "book-organizer:folder-paths";
  const DOWNLOADS_KEY = "book-organizer:downloads";
  const sync = { enabled: false, busy: false, again: false, lastMtime: 0, timer: null, poll: null, status: "off", message: "", lastSyncAt: null, savedBy: "", savedAt: "" };
  let syncCfg = { folder: "", libraryFile: "", downloadDir: "", computer: "" };
  const prefs = Object.assign(
    { view: "grid", sort: "added", group: "none", status: "all", genre: "", shelf: "", tag: "", minRating: 0, folderId: "", unmatched: false, media: "", favorites: false,
      autoLookup: true, preferFileData: true, titleSource: "file", openWith: "reader", theme: "system" },
    safeParse(storageGet(PREFS_KEY)) || {}
  );
  let query = "";
  let editingId = null;
  let appliedCandidate = false;
  let titleFromNameUsed = false; // Edit book: "Use the file name" was clicked
  const sessionFiles = new Map(); // filePath -> File picked this session (for "Open file")

  // ---------- Storage ----------
  // The library lives in IndexedDB, one record per book: a save writes only the books that changed
  // since the last save (100,000 books are ~60 MB — far more than localStorage holds, and too slow
  // to rewrite whole every few seconds). Versions before 1.10 kept it all in localStorage under
  // STORAGE_KEY; that copy is moved over on the first start. Books are never changed in place:
  // an edit puts a new object in `books`, which is how a save tells what changed.
  function storageGet(key) { try { return localStorage.getItem(key); } catch { return null; } }
  function storageSet(key, value) {
    try { localStorage.setItem(key, value); return true; }
    catch { toast("Couldn't save — browser storage is unavailable or full."); return false; }
  }
  function safeParse(s) { try { return JSON.parse(s); } catch { return null; } }
  let storeMode = "idb"; // "local": IndexedDB isn't available (some private windows), so localStorage as before
  const savedRefs = new Map(); // book id -> the book object last written to IndexedDB
  const orderOf = new Map(); // book id -> its place in the library (records come back from IndexedDB by id)
  let nextOrder = 0;
  const repairedIds = new Set();
  let coverSeen = {}; // book id -> coverStamp of the cover picture this PC has (cloud sync)
  const tabId = Math.random().toString(36).slice(2);
  const libraryChannel = typeof BroadcastChannel === "function" ? new BroadcastChannel("book-organizer-library") : null;

  const cleanBooks = (list) => (Array.isArray(list) ? list : []).map((b) => L.normalizeBook(repairText(b))).filter((b) => b.title);
  const cleanFolders = (list) => (Array.isArray(list) ? list : []).filter((f) => f && f.id && f.name);
  const cleanDeleted = (d) => (d && typeof d === "object" && !Array.isArray(d) ? d : {});
  /** The library as older versions stored it (and as it's kept when IndexedDB is unavailable). */
  function readLocalLibrary() {
    const data = safeParse(storageGet(STORAGE_KEY));
    if (!data) return null;
    return { books: Array.isArray(data) ? data : data.books, folders: data.folders, deleted: data.deleted };
  }
  /** Russian titles imported by older versions could be garbled ("Ìàñòåð è Ìàðãàðèòà"): fix them. */
  function repairText(b) {
    if (!b || typeof b !== "object") return b;
    let changed = false;
    const out = { ...b };
    for (const k of ["title", "author", "publisher", "narrator"]) {
      if (typeof b[k] !== "string" || !b[k]) continue;
      const fixed = L.repairMojibake(b[k]);
      if (fixed !== b[k]) { out[k] = fixed; changed = true; }
    }
    if (changed) { out.updatedAt = new Date().toISOString(); repairedIds.add(out.id); }
    return out;
  }
  async function readIdbLibrary() {
    const db = await idb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(["books", "library"], "readonly");
      const recs = tx.objectStore("books").getAll();
      const state = tx.objectStore("library").get("state");
      const seen = tx.objectStore("library").get("coverSeen");
      tx.oncomplete = () => resolve({ records: recs.result || [], state: state.result || null, coverSeen: seen.result || null });
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  }
  /** Put the library in memory from IndexedDB (moving an older localStorage library over first). */
  async function loadLibrary() {
    const local = readLocalLibrary();
    try {
      const { records, state, coverSeen: seen } = await readIdbLibrary();
      coverSeen = seen && typeof seen === "object" ? seen : safeParse(storageGet(COVER_SEEN_KEY)) || {};
      savedRefs.clear();
      orderOf.clear();
      if (local) {
        // First start after updating (or an older version ran since): this copy is the newest.
        books = cleanBooks(local.books);
        folders = cleanFolders(local.folders);
        deleted = cleanDeleted(local.deleted);
        nextOrder = 0;
        await writeLibrary({ replace: true });
        try { localStorage.removeItem(STORAGE_KEY); localStorage.removeItem(COVER_SEEN_KEY); } catch { /* fine */ }
      } else {
        records.sort((a, b) => a.o - b.o);
        books = cleanBooks(records.map((r) => r.b));
        folders = cleanFolders(state && state.folders);
        deleted = cleanDeleted(state && state.deleted);
        nextOrder = records.length ? records[records.length - 1].o : 0;
        for (const r of records) orderOf.set(r.id, r.o);
        for (const b of books) if (!repairedIds.has(b.id)) savedRefs.set(b.id, b);
      }
    } catch (err) {
      console.error("IndexedDB unavailable, using localStorage", err);
      storeMode = "local";
      books = cleanBooks(local && local.books);
      folders = cleanFolders(local && local.folders);
      deleted = cleanDeleted(local && local.deleted);
      coverSeen = safeParse(storageGet(COVER_SEEN_KEY)) || {};
    }
    knownIds = new Set([...books.map((b) => b.id), ...folders.map((f) => "folder:" + f.id)]);
    libraryLoaded = true;
    if (repairedIds.size) saveLocal();
  }
  /** Record books/folders that disappeared since the last save; a restored one (Undo) beats its deletion. */
  function trackDeletions() {
    const now = new Date().toISOString();
    const present = new Set([...books.map((b) => b.id), ...folders.map((f) => "folder:" + f.id)]);
    for (const id of knownIds) if (!present.has(id)) deleted[id] = now;
    books = books.map((b) => {
      if (!deleted[b.id]) return b;
      const revived = b.updatedAt > deleted[b.id] ? b : L.normalizeBook({}, b);
      delete deleted[b.id];
      return revived;
    });
    for (const f of folders) {
      const key = "folder:" + f.id;
      if (!deleted[key]) continue;
      if (!((f.updatedAt || f.addedAt || "") > deleted[key])) f.updatedAt = now;
      delete deleted[key];
    }
    knownIds = present;
  }
  /**
   * Write what changed to IndexedDB in one transaction: books that are new or were replaced since
   * the last write, books that are gone, and the folders/deletions record. With { replace: true }
   * the stored library is replaced by the one in memory.
   */
  function writeLibrary({ replace = false } = {}) {
    const put = [], present = new Set();
    for (const b of books) {
      present.add(b.id);
      if (replace || savedRefs.get(b.id) !== b) put.push(b);
    }
    const del = [];
    if (!replace) for (const id of savedRefs.keys()) if (!present.has(id)) del.push(id);
    // Booked as written right away, so the next save doesn't send them again; undone if this one fails.
    const before = new Map();
    for (const b of put) {
      before.set(b.id, savedRefs.get(b.id));
      savedRefs.set(b.id, b);
      if (!orderOf.has(b.id)) orderOf.set(b.id, ++nextOrder);
    }
    for (const id of del) { before.set(id, savedRefs.get(id)); savedRefs.delete(id); }
    if (replace) for (const id of Array.from(savedRefs.keys())) if (!present.has(id)) savedRefs.delete(id);
    // New covers go in the same transaction, so a book and its cover are always saved together
    // (even when the window is closed in the middle of adding books).
    const covers = Array.from(coverQueue);
    coverQueue = new Map();
    return idb().then((db) => new Promise((resolve, reject) => {
      const tx = db.transaction(["books", "library", "covers"], "readwrite");
      const st = tx.objectStore("books");
      if (replace) st.clear();
      for (const b of put) st.put({ id: b.id, o: orderOf.get(b.id), b });
      for (const id of del) st.delete(id);
      tx.objectStore("library").put({ version: 4, folders, deleted }, "state");
      const cst = tx.objectStore("covers");
      for (const [id, bytes] of covers) cst.put(bytes, id);
      tx.oncomplete = () => {
        for (const [id, bytes] of covers) if (coverWaiting.get(id) === bytes) coverWaiting.delete(id);
        resolve();
      };
      tx.onerror = tx.onabort = () => reject(tx.error || new Error("Couldn't save"));
      if (tx.commit) tx.commit(); // don't wait for this page's next turn (the window may be closing)
    })).then(() => {
      if (libraryChannel && (put.length || del.length)) libraryChannel.postMessage({ from: tabId, type: "saved" });
    }).catch((err) => {
      for (const [id, ref] of before) { if (ref) savedRefs.set(id, ref); else savedRefs.delete(id); }
      if (replace) throw err;
      toast("Couldn't save — browser storage is unavailable or full.");
    });
  }
  function saveLocal() {
    if (!libraryLoaded) return; // never write an empty library over the real one while it loads
    trackDeletions();
    if (storeMode === "local") storageSet(STORAGE_KEY, JSON.stringify({ version: 3, books, folders, deleted }));
    else writeLibrary();
  }
  let coverSeenTimer = null;
  function saveCoverSeen() {
    clearTimeout(coverSeenTimer);
    coverSeenTimer = setTimeout(() => {
      if (storeMode === "local") storageSet(COVER_SEEN_KEY, JSON.stringify(coverSeen));
      else idbRequest("readwrite", (st) => st.put(coverSeen, "coverSeen"), "library").catch(() => {});
    }, 1000);
  }
  /** Another tab saved the library: show its version. */
  async function reloadLibrary() {
    if (storeMode !== "idb") return;
    try {
      const { records, state } = await readIdbLibrary();
      records.sort((a, b) => a.o - b.o);
      books = cleanBooks(records.map((r) => r.b));
      folders = cleanFolders(state && state.folders);
      deleted = cleanDeleted(state && state.deleted);
      savedRefs.clear();
      for (const r of records) { orderOf.set(r.id, r.o); nextOrder = Math.max(nextOrder, r.o); }
      for (const b of books) savedRefs.set(b.id, b);
      knownIds = new Set([...books.map((b) => b.id), ...folders.map((f) => "folder:" + f.id)]);
      render();
    } catch { /* keep what's shown */ }
  }
  function save() {
    saveLocal();
    if (!importing) scheduleSync(); // a big import syncs once, when it's done
  }
  let saveTimer;
  function scheduleSave(delay = 500) { clearTimeout(saveTimer); saveTimer = setTimeout(save, delay); }
  let renderTimer = null;
  function scheduleRender(delay = 800) {
    if (renderTimer) return;
    renderTimer = setTimeout(() => { renderTimer = null; render(); }, delay);
  }
  function savePrefs() {
    storageSet(PREFS_KEY, JSON.stringify(prefs));
    applyTheme();
    syncMenu();
  }
  function applyTheme() {
    const root = document.documentElement;
    if (prefs.theme === "light" || prefs.theme === "dark") root.dataset.theme = prefs.theme;
    else delete root.dataset.theme;
  }
  /** Keep the desktop app's menu (checkmarks, radio items) in step with the current settings. */
  function syncMenu() {
    if (desktop && desktop.setMenuState) {
      desktop.setMenuState({
        view: prefs.view, group: prefs.group, sort: prefs.sort, autoLookup: !!prefs.autoLookup,
        preferFileData: !!prefs.preferFileData, openWith: prefs.openWith, theme: prefs.theme, favorites: !!prefs.favorites,
        titleSource: prefs.titleSource === "filename" ? "filename" : "file",
      });
    }
  }

  const folderPaths = safeParse(storageGet(FOLDER_PATHS_KEY)) || {};
  const saveFolderPaths = () => storageSet(FOLDER_PATHS_KEY, JSON.stringify(folderPaths));
  /** Where a folder is on this PC (a synced library may list it under another PC's drive letter). */
  const folderPath = (f) => (f && (folderPaths[f.id] || f.path)) || "";
  const downloads = safeParse(storageGet(DOWNLOADS_KEY)) || {};
  const saveDownloads = () => storageSet(DOWNLOADS_KEY, JSON.stringify(downloads));
  const localCopy = (book) => (desktop && book && downloads[book.id] ? downloads[book.id] : null);
  /** The downloaded copy of one file of a book (index = track number for audiobooks in several files). */
  function localCopyAt(book, index = 0) {
    const c = localCopy(book);
    if (!c) return null;
    if (Array.isArray(c.files)) return c.files[index] ? { root: c.root, relPath: c.files[index] } : null;
    return index === 0 ? { root: c.root, relPath: c.relPath } : null;
  }
  const isAudio = (b) => !!b && b.media === "audio";
  /** The files of a book in playing order (one for ebooks and single-file audiobooks). */
  const bookPaths = (b) => (b.tracks && b.tracks.length ? b.tracks.map((t) => t.path) : b.filePath ? [b.filePath] : []);

  // ---------- Finding a book by id (fast with 100,000 books) ----------
  // id -> position in `books`. Positions are checked on use; when one is out of date (books were
  // removed or reordered) the index is rebuilt, and an id it doesn't know is looked for the slow way.
  let idIndex = new Map();
  function rebuildIdIndex() {
    idIndex = new Map();
    books.forEach((b, i) => idIndex.set(b.id, i));
  }
  function bookIndex(id) {
    const i = idIndex.get(id);
    if (i !== undefined && books[i] && books[i].id === id) return i;
    const found = books.findIndex((b) => b.id === id);
    if (found >= 0 || i !== undefined) rebuildIdIndex();
    return found;
  }
  const bookById = (id) => { const i = bookIndex(id); return i >= 0 ? books[i] : undefined; };
  const hasBook = (id) => bookIndex(id) >= 0;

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
  // Covers taken from book files are thumbnails in IndexedDB ("covers"). Only the ones on screen are
  // loaded: coverIds says which books have one, coverUrls holds the ones loaded so far.
  const coverIds = new Set();
  const coverUrls = new Map(); // book id -> object URL of its stored cover
  const LAZY_COVER = "lazy:"; // stored but not loaded yet: fillCovers() loads it once the card is on the page
  function coverHtml(b) {
    const local = coverUrls.get(b.id) || (coverIds.has(b.id) ? LAZY_COVER : "");
    const online = b.cover || (b.isbn ? `https://covers.openlibrary.org/b/isbn/${encodeURIComponent(b.isbn)}-M.jpg?default=false` : "");
    const img = b.hideCover ? "" : b.customCover && local ? local : local && (prefs.preferFileData || !online) ? local : online || local;
    const loading = b.lookup === "pending" && !img ? " loading" : "";
    let chip = "";
    if (b.filePath && isAudio(b)) {
      const inApp = prefs.openWith !== "system";
      const progress = window.BookReader.getProgress(b.id);
      const playing = window.AudioPlayer.currentBookId() === b.id;
      chip = `<span class="read-chip" role="button" data-read="${esc(b.id)}" title="${inApp ? "Listen in Book Organizer" : "Open in your audio app"}">${playing ? "🎧 Playing" : inApp ? "🎧 Listen" : "Open"}${progress && progress.percent ? `<span class="pct">${progress.percent}%</span>` : ""}</span>`;
    } else if (b.filePath) {
      const inApp = prefs.openWith !== "system" && window.BookReader.canRead(b.format);
      const progress = inApp ? window.BookReader.getProgress(b.id) : null;
      chip = `<span class="read-chip" role="button" data-read="${esc(b.id)}" title="${inApp ? "Read in Book Organizer" : "Open the file"}">${inApp ? "📖 Read" : "Open"}${progress && progress.percent ? `<span class="pct">${progress.percent}%</span>` : ""}</span>`;
    }
    const fav = `<span class="fav-btn${b.favorite ? " on" : ""}" role="button" data-fav="${esc(b.id)}" aria-pressed="${b.favorite}" aria-label="${b.favorite ? "Remove from Favorites" : "Add to Favorites"}" title="${b.favorite ? "In your Favorites — click to remove" : "Add to Favorites"}">${b.favorite ? "♥" : "♡"}</span>`;
    return `<div class="cover${loading}" style="--hue:${hueFor(b.title + b.author)}">
      ${fav}
      ${b.format ? `<span class="fmt">${esc(b.format.toUpperCase())}</span>` : ""}
      ${localCopy(b) ? `<span class="dl-badge" title="Downloaded to this PC">⬇ On this PC</span>` : ""}
      ${chip}
      ${isAudio(b) ? `<span class="audio-badge" title="Audiobook">🎧${b.duration ? " " + esc(L.formatDuration(b.duration)) : ""}</span>` : ""}
      <div class="c-title">${esc(b.title)}</div>
      <div class="c-author">${esc(b.author)}</div>
      ${img === LAZY_COVER ? `<img alt="" data-cover data-cover-id="${esc(b.id)}" />`
        : img ? `<img src="${esc(img)}" alt="" loading="lazy" referrerpolicy="no-referrer" data-cover />` : ""}
    </div>`;
  }

  /** A small cover picture: the stored one (loaded by fillCovers) or the online one. */
  function thumbImgHtml(b) {
    if (coverUrls.has(b.id)) return `<img src="${esc(coverUrls.get(b.id))}" alt="" data-cover />`;
    if (coverIds.has(b.id)) return `<img alt="" data-cover data-cover-id="${esc(b.id)}" />`;
    return b.cover ? `<img src="${esc(b.cover)}" alt="" referrerpolicy="no-referrer" data-cover />` : "";
  }

  /** The icon under a book's status: 📖 opens the reader, 🎧 starts the player. */
  function openIconHtml(b, playingId) {
    if (!b.filePath) return "";
    const audio = isAudio(b);
    const inApp = prefs.openWith !== "system" && (audio || window.BookReader.canRead(b.format));
    const progress = inApp ? window.BookReader.getProgress(b.id) : null;
    const pct = progress && progress.percent ? ` (${progress.percent}%)` : "";
    const label = audio
      ? (playingId === b.id ? "Playing now — show the player" : inApp ? `Listen${pct ? ": continue" + pct : ""}` : "Open in your audio app")
      : (inApp ? `Read${pct ? ": continue" + pct : ""}` : "Open in your ebook app");
    return `<span class="open-icon${audio ? " audio" : ""}${playingId === b.id ? " playing" : ""}" role="button" data-read="${esc(b.id)}" title="${esc(label)}" aria-label="${esc(label + ": " + b.title)}">${audio ? "🎧" : "📖"}</span>`;
  }

  let toastTimer;
  function toast(msg, action) {
    const el = $("#toast");
    // A modal dialog makes the rest of the page inert, so show the toast inside it (keeps "Undo" clickable).
    const host = document.querySelector("dialog[open]") || document.body;
    if (el.parentElement !== host) host.appendChild(el);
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
    return {
      query, status: prefs.status, genre: prefs.genre, shelf: prefs.shelf, tag: prefs.tag,
      minRating: Number(prefs.minRating) || 0, folderId: prefs.folderId, unmatched: prefs.unmatched, media: prefs.media || "",
      favorites: !!prefs.favorites,
    };
  }

  let lastRenderMs = 0;
  function render() {
    clearTimeout(renderTimer); renderTimer = null;
    const t0 = performance.now();
    renderFolders();
    renderStats();
    renderFilterOptions();
    renderBooks();
    lastRenderMs = performance.now() - t0;
  }
  /** While books are being added: redraw now and then, less often the longer a redraw takes. */
  const importRenderDelay = () => Math.min(15000, Math.max(1500, lastRenderMs * 12));

  function renderStats() {
    const s = L.stats(books);
    const pct = (n) => (s.total ? (n / s.total) * 100 : 0);
    $("#stats").innerHTML = `
      <div class="stat"><strong>${s.total.toLocaleString()}</strong><span>books</span></div>
      <div class="stat"><strong>${s.authors.toLocaleString()}</strong><span>authors</span></div>
      <div class="stat"><strong>${s.byStatus.read.toLocaleString()}</strong><span>read</span></div>
      <div class="stat"><strong>${s.pagesRead.toLocaleString()}</strong><span>pages read</span></div>
      <div class="bar" title="Read ${s.byStatus.read} · Reading ${s.byStatus.reading} · To read ${s.byStatus["to-read"]}">
        <i style="width:${pct(s.byStatus.read)}%;background:var(--read)"></i>
        <i style="width:${pct(s.byStatus.reading)}%;background:var(--reading)"></i>
        <i style="width:${pct(s.byStatus["to-read"])}%;background:var(--to-read)"></i>
      </div>
      ${s.audiobooks ? `<div class="genres">🎧 ${s.audiobooks} audiobook${s.audiobooks === 1 ? "" : "s"}${s.audioHours ? ` · ${s.audioHours.toLocaleString()} h of listening` : ""}</div>` : ""}
      ${s.avgRating ? `<div class="genres">Average rating ★ ${s.avgRating}</div>` : ""}
      ${s.topGenres.length ? `<div class="genres">Top genres: ${s.topGenres.map(([g, n]) => `${esc(g)} (${n})`).join(", ")}</div>` : ""}
    `;

    const counts = { all: s.total, ...s.byStatus };
    const tabs = [["all", "All"], ...L.STATUSES.map((st) => [st, L.STATUS_LABELS[st]])];
    $("#status-tabs").innerHTML = tabs
      .map(([v, label]) => `<button type="button" role="radio" data-status="${v}" aria-checked="${prefs.status === v}">${label}<span class="n">${(counts[v] || 0).toLocaleString()}</span></button>`)
      .join("");
    const favBtn = $("#filter-fav");
    favBtn.setAttribute("aria-pressed", String(!!prefs.favorites));
    favBtn.innerHTML = `${prefs.favorites ? "♥" : "♡"} Favorites<span class="n">${s.favorites}</span>`;
    favBtn.title = prefs.favorites ? "Showing only your Favorites — click to show all books" : "Show only your Favorites";
  }

  function fillSelect(select, values, allLabel, selected) {
    select.innerHTML = `<option value="">${allLabel}</option>` +
      values.map((v) => `<option value="${esc(v)}"${v === selected ? " selected" : ""}>${esc(v)}</option>`).join("");
    if (selected && !values.includes(selected)) select.value = "";
  }

  function renderFilterOptions() {
    $("#btn-rescan-all").hidden = !folders.length;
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
    $("#filter-media").value = prefs.media || "";
    // Folder filter (replaces clicking a folder in the old sidebar panel).
    if (prefs.folderId && !folders.some((f) => f.id === prefs.folderId)) prefs.folderId = "";
    const counts = {};
    for (const b of books) if (b.folderId) counts[b.folderId] = (counts[b.folderId] || 0) + 1;
    $("#filter-folder-wrap").hidden = !folders.length;
    $("#filter-folder").innerHTML = `<option value="">All folders</option>` +
      folders.map((f) => `<option value="${esc(f.id)}"${f.id === prefs.folderId ? " selected" : ""}>${esc(f.name)} (${counts[f.id] || 0})</option>`).join("");
    const unmatched = books.filter((b) => b.lookup === "unmatched").length;
    if (prefs.unmatched && !unmatched) prefs.unmatched = false;
    $("#filter-unmatched-wrap").hidden = !unmatched;
    $("#filter-unmatched").checked = !!prefs.unmatched;
    $("#filter-unmatched-label").textContent = `Only books not found online (${unmatched})`;
    $("#genre-list").innerHTML = genres.map((g) => `<option value="${esc(g)}">`).join("");
    $("#shelf-list").innerHTML = shelves.map((s) => `<option value="${esc(s)}">`).join("");
    $("#series-list").innerHTML = L.uniqueValues(books, "series").map((v) => `<option value="${esc(v)}">`).join("");
    if (!$("#language-list").children.length) $("#language-list").innerHTML = COMMON_LANGUAGES.map((c) => `<option value="${esc(L.languageName(c))}">`).join("");
  }

  // Cards are drawn a page at a time (more as you scroll), so 100,000 books open as fast as 300.
  const PAGE_SIZE = 300;
  let renderLimit = PAGE_SIZE;
  let shownKey = "";
  let shown = { list: [], count: 0, flat: true };
  function bookCardHtml(b, playingId) {
    return `
      <button type="button" class="book${playingId === b.id ? " playing" : ""}" data-id="${esc(b.id)}" aria-label="${esc(b.title)} — double-click (or press Enter) to edit" title="Double-click to edit">
        ${coverHtml(b)}
        <div class="book-meta">
          <div class="book-title">${esc(b.title)}</div>
          <div class="book-author">${esc(b.author || "Unknown author")}</div>
          ${b.series ? `<div class="book-extra meta-series" title="Series">${esc(L.seriesLabel(b))}</div>` : ""}
          ${isAudio(b) && (b.narrator || b.duration) ? `<div class="book-extra meta-narrator">🎧 ${esc([b.narrator && "Read by " + b.narrator, b.duration && L.formatDuration(b.duration)].filter(Boolean).join(" · "))}</div>` : ""}
          <div class="book-extra">${esc([b.genre, b.year, b.shelf].filter(Boolean).join(" · "))}</div>
          <div class="book-row">
            <div class="status-col">
              <span class="badge ${b.status}">${esc(L.statusLabel(b))}</span>
              ${openIconHtml(b, playingId)}
            </div>
            ${starsHtml(b.rating)}
          </div>
          ${b.tags.length ? `<div class="tags">${b.tags.slice(0, 4).map((t) => `<span class="tag">${esc(t)}</span>`).join("")}</div>` : ""}
        </div>
      </button>`;
  }
  /** "Show more books" under the cards; it also loads itself as you scroll near it. */
  function updateMoreButton() {
    const more = $("#more-books");
    const left = shown.list.length - shown.count;
    more.hidden = !libraryLoaded || left <= 0;
    $("#btn-more-books").textContent = `Show more books (${left.toLocaleString()} more)`;
  }
  function showMoreBooks() {
    if (shown.count >= shown.list.length) return;
    renderLimit = shown.count + PAGE_SIZE;
    if (shown.flat) {
      // Add the next page under the cards already there (the list itself is unchanged).
      const playingId = window.AudioPlayer.currentBookId();
      const next = shown.list.slice(shown.count, renderLimit);
      const container = $("#books");
      container.insertAdjacentHTML("beforeend", next.map((b) => bookCardHtml(b, playingId)).join(""));
      shown.count += next.length;
      updateMoreButton();
      fillCovers(container);
    } else {
      renderBooks();
    }
  }

  function renderBooks() {
    const key = JSON.stringify([currentFilters(), prefs.sort, prefs.group, prefs.view]);
    if (key !== shownKey) { shownKey = key; renderLimit = PAGE_SIZE; } // a new search or view starts at the top
    const list = L.sortBooks(L.filterBooks(books, currentFilters()), prefs.sort);
    const container = $("#books");
    container.className = "books " + prefs.view;
    $("#sort").value = prefs.sort;
    $$(".view-toggle button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.view === prefs.view)));

    const filtered = list.length !== books.length;
    const playingId = window.AudioPlayer.currentBookId();
    $("#result-count").textContent = books.length
      ? filtered ? `Showing ${list.length.toLocaleString()} of ${books.length.toLocaleString()} books` : `${books.length.toLocaleString()} book${books.length === 1 ? "" : "s"}`
      : "";

    const card = (b) => bookCardHtml(b, playingId);
    $("#group").value = prefs.group;
    let count = 0;
    if (!libraryLoaded) {
      container.innerHTML = `<p class="muted">Loading your library…</p>`;
    } else if (prefs.group === "none" || !list.length) {
      count = Math.min(list.length, renderLimit);
      container.innerHTML = list.slice(0, count).map(card).join("");
    } else {
      container.className = "groups";
      let left = renderLimit;
      const html = [];
      for (const g of L.groupBooks(list, prefs.group)) {
        if (left <= 0) break;
        const part = g.books.slice(0, left);
        left -= part.length;
        count += part.length;
        html.push(`
        <section class="group">
          <h3 class="group-head${g.empty ? " empty-group" : ""}">${esc(g.label)} <span class="n">${g.books.length}</span></h3>
          <div class="books ${prefs.view}">${part.map(card).join("")}</div>
        </section>`);
      }
      container.innerHTML = html.join("");
    }
    shown = { list, count, flat: prefs.group === "none" };
    updateMoreButton();
    fillCovers(container);

    const empty = $("#empty");
    if (!libraryLoaded) {
      empty.hidden = true;
    } else if (!books.length) {
      empty.innerHTML = `<h2>Your library is empty</h2>
        <p>Add a folder of ebooks from your computer (or drag folders onto this page), or add a book by hand.<br />
        Titles and covers are filled in from the internet automatically.</p>
        <button type="button" class="btn primary" data-empty="folders">📁 Add folders</button>
        <button type="button" class="btn" data-empty="add">+ Add book</button>
        <button type="button" class="btn" data-empty="sample">Load sample books</button>
        <button type="button" class="btn" data-empty="import">Import a file</button>`;
      empty.hidden = false;
    } else if (!list.length && prefs.favorites && !books.some((b) => b.favorite)) {
      empty.innerHTML = `<h2>No favorites yet</h2><p>Click ♡ on a book's cover, or right-click a book and choose <strong>Add to Favorites</strong>.</p>
        <button type="button" class="btn" data-empty="reset">Show all books</button>`;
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
    $("#candidates").hidden = true;
    $("#candidates").innerHTML = "";
    appliedCandidate = false;
    titleFromNameUsed = false;
    // "Title from file name": shown for books with a file, with what the name gives.
    const byName = book && book.filePath ? S.titleFromName(bookPaths(book)) : null;
    $("#btn-name-title").hidden = !(byName && byName.title);
    $("#name-preview").hidden = !(byName && byName.title);
    if (byName && byName.title) {
      const parts = [`“${byName.title}”`];
      if (byName.author) parts.push(`by ${byName.author}`);
      if (byName.series) parts.push(`(${byName.series}${byName.seriesIndex != null ? " #" + byName.seriesIndex : ""})`);
      $("#name-preview").textContent = `The file name gives: ${parts.join(" ")}`;
      $("#btn-name-title").title = `Use ${parts.join(" ")} from ${isAudio(book) && book.tracks.length > 1 ? "the folder" : "the file"} name`;
    }
    $("#file-row").hidden = !(book && book.filePath);
    if (book && book.filePath) {
      $("#file-format").textContent = (book.format || "file").toUpperCase();
      const nFiles = book.tracks.length;
      $("#file-path").textContent = nFiles > 1 ? `${book.filePath.split("/").slice(0, -1).join("/")}/ · ${nFiles} files` : book.filePath;
      $("#file-path").title = nFiles > 1 ? book.tracks.map((t) => t.path).join("\n") : book.filePath;
      $("#btn-show-file").hidden = !desktopLocation(book);
      $("#btn-download").hidden = !desktopLocation(book);
      $("#btn-download").textContent = localCopy(book) ? "✓ On this PC" : "⬇ Download to this PC";
      const readable = isAudio(book) || window.BookReader.canRead(book.format);
      const progress = readable ? window.BookReader.getProgress(book.id) : null;
      $("#btn-read").hidden = !readable;
      $("#btn-read").textContent = isAudio(book)
        ? (progress && progress.percent ? `🎧 Continue listening (${progress.percent}%)` : "🎧 Listen")
        : (progress && progress.percent ? `📖 Continue reading (${progress.percent}%)` : "📖 Read");
      $("#btn-open-file").textContent = desktopLocation(book) ? "Open in default app" : "Open file";
    }
    form.elements.title.classList.remove("invalid");
    const b = book || {};
    for (const name of ["isbn", "title", "author", "narrator", "genre", "shelf", "year", "pages", "publisher", "cover", "notes", "series", "seriesIndex", "description"]) {
      form.elements[name].value = b[name] ?? "";
    }
    form.elements.language.value = b.language ? L.languageName(b.language) : "";
    form.elements.favorite.checked = !!b.favorite;
    // Audiobooks: narrator and length instead of pages.
    const audio = isAudio(book);
    $("#narrator-wrap").hidden = !audio;
    $("#pages-wrap").hidden = audio;
    $("#length-wrap").hidden = !audio;
    if (audio) {
      const parts = [b.duration ? L.formatDuration(b.duration) : "unknown"];
      if (b.tracks.length > 1) parts.push(`${b.tracks.length} files`);
      else if (b.chapters.length > 1) parts.push(`${b.chapters.length} chapters`);
      $("#length-display").value = parts.join(" · ");
    }
    form.elements.status.value = b.status || (prefs.status !== "all" ? prefs.status : "to-read");
    for (const o of form.elements.status.options) o.textContent = L.statusLabel(book, o.value);
    form.elements.tags.value = (b.tags || []).join(", ");
    setRating(b.rating || 0);
    clearPendingCover();
    $("#cover-edit-hint").className = "hint";
    $("#cover-edit-hint").textContent = COVER_HINT;
    refreshCoverPreview();
    dialog.showModal();
    (book ? form.elements.title : form.elements.isbn).focus();
  }

  function readForm() {
    const fd = new FormData(form);
    const data = Object.fromEntries(fd.entries());
    data.favorite = form.elements.favorite.checked;
    data.language = languageFromInput(data.language);
    return data;
  }
  // Languages offered in the Edit window ("Russian", "English"…); any ISO code or name also works.
  const COMMON_LANGUAGES = ["en", "ru", "uk", "be", "de", "fr", "es", "it", "pt", "pl", "cs", "nl", "sv", "no", "da", "fi", "el", "tr", "he", "ar", "ja", "zh", "ko", "hi", "kk", "la", "bg", "sr", "hr", "ro", "hu", "lt", "lv", "et", "ka", "hy"];
  function languageFromInput(value) {
    const v = String(value || "").trim();
    if (!v) return "";
    const code = L.normalizeLanguage(v);
    if (code) return code;
    const lower = v.toLowerCase();
    return COMMON_LANGUAGES.find((c) => L.languageName(c).toLowerCase() === lower) || "";
  }

  async function onSubmit(e) {
    e.preventDefault();
    const data = readForm();
    if (!data.title.trim()) {
      form.elements.title.classList.add("invalid");
      form.elements.title.focus();
      $("#lookup-status").textContent = "A title is required.";
      $("#lookup-status").className = "hint error";
      return;
    }
    if (appliedCandidate) data.lookup = "matched";
    if (data.cover) data.hideCover = false;
    const picture = pendingCover;
    if (picture && picture.kind === "upload") Object.assign(data, { customCover: true, hideCover: false });
    if (picture && picture.kind === "remove") Object.assign(data, { cover: "", customCover: false, hideCover: true });
    if (picture && picture.kind === "url") Object.assign(data, { customCover: false, hideCover: false });
    let savedId;
    if (editingId) {
      const idx = bookIndex(editingId);
      if (idx < 0) { dialog.close(); return; }
      if (!appliedCandidate && books[idx].lookup === "unmatched") data.lookup = ""; // reviewed by the user
      // A title or author you typed (or took from the file name) stays as you set it.
      if (data.title.trim() !== books[idx].title || data.author.trim() !== books[idx].author || titleFromNameUsed) data.keepTitle = true;
      books[idx] = L.normalizeBook(data, books[idx]);
      savedId = books[idx].id;
      toast(`Updated “${books[idx].title}”`);
    } else {
      const nb = L.normalizeBook(data);
      const dup = books.find((b) => (nb.isbn && b.isbn === nb.isbn) ||
        (b.title.toLowerCase() === nb.title.toLowerCase() && b.author.toLowerCase() === nb.author.toLowerCase()));
      if (dup && !confirm(`“${dup.title}” is already in your library. Add another copy anyway?`)) return;
      books.push(nb);
      savedId = nb.id;
      toast(`Added “${nb.title}”`);
    }
    if (picture && picture.kind === "upload") await putCoverThumb(savedId, picture.blob);
    if (picture && (picture.kind === "remove" || picture.kind === "url")) dropCoverThumb(savedId);
    save();
    dialog.close();
    render();
  }

  // ---------- Picture in the Add/Edit window ----------
  const COVER_HINT = "You can also drag a picture onto this window, paste one (Ctrl+V), or right-click the picture. JPG, PNG, WebP or GIF.";
  // Applied on Save: { kind: "upload", blob, url } | { kind: "remove" } | { kind: "url" } (a cover link replaces an uploaded picture) | null
  let pendingCover = null;
  function clearPendingCover() {
    if (pendingCover && pendingCover.url) URL.revokeObjectURL(pendingCover.url);
    pendingCover = null;
  }
  function showCoverPreview(src) {
    const img = $("#cover-preview-img");
    img.hidden = !src;
    if (src) img.src = src; else img.removeAttribute("src");
    $("#cover-preview-empty").hidden = !!src;
    $("#btn-cover-remove").disabled = !src;
  }
  /** What the book will look like after Save: a new upload, a removal, an uploaded/file picture, or the cover URL. */
  function refreshCoverPreview() {
    if (pendingCover && pendingCover.kind === "upload") return showCoverPreview(pendingCover.url);
    if (pendingCover && pendingCover.kind === "remove") return showCoverPreview("");
    if (pendingCover && pendingCover.kind === "url") return showCoverPreview(form.elements.cover.value.trim());
    const book = editingId ? bookById(editingId) : null;
    const local = book ? coverUrls.get(book.id) : "";
    if (book && !local && coverIds.has(book.id)) {
      loadCoverUrls([book.id]).then(() => { if (editingId === book.id && coverUrls.has(book.id)) refreshCoverPreview(); });
    }
    const url = form.elements.cover.value.trim();
    if (book && book.customCover && local) return showCoverPreview(local);
    if (/^https?:\/\//i.test(url) && (!book || book.cover === url || !book.hideCover)) return showCoverPreview(url);
    if (book && !book.hideCover && local) return showCoverPreview(local);
    return showCoverPreview("");
  }
  function coverHint(text, isError) {
    const el = $("#cover-edit-hint");
    el.textContent = text;
    el.className = isError ? "hint error" : "hint";
  }
  async function acceptCoverImage(file) {
    if (!file) return;
    if (!/^image\//.test(file.type || "") && !/\.(jpe?g|png|webp|gif|bmp)$/i.test(file.name || "")) {
      coverHint("That file isn't a picture. Use a JPG, PNG, WebP or GIF image.", true);
      return;
    }
    if (file.size > 40 * 1024 * 1024) { coverHint("That picture is too large (over 40 MB).", true); return; }
    let thumb = null;
    try { thumb = await makeThumbnail(file, 600, 900); } catch { thumb = null; }
    if (!thumb) { coverHint("Couldn't read that picture. Try a JPG or PNG image.", true); return; }
    clearPendingCover();
    pendingCover = { kind: "upload", blob: thumb, url: URL.createObjectURL(thumb) };
    refreshCoverPreview();
    coverHint("New picture added — click Save to keep it.");
  }
  async function putCoverThumb(id, thumb) {
    try {
      unqueueCover(id); // an older picture still waiting to be written mustn't overwrite this one
      const bytes = thumb instanceof Blob ? await thumb.arrayBuffer() : thumb;
      await coverSet(id, bytes);
      const old = coverUrls.get(id);
      if (old) URL.revokeObjectURL(old);
      coverUrls.set(id, URL.createObjectURL(coverBlobOf(bytes)));
      coverIds.add(id);
      stampCover(id, thumb);
    } catch {
      toast("Couldn't save the picture — browser storage may be full or unavailable.");
    }
  }
  function dropCoverThumb(id) {
    dropCover(id);
    stampCover(id, null);
  }
  /** A small right-click menu inside a dialog (dialogs sit above the page, so the book menu can't be used). */
  function popupMenu(host, x, y, items) {
    host.querySelectorAll(".ctx-menu.popup").forEach((m) => m.remove());
    const menu = document.createElement("div");
    menu.className = "ctx-menu popup";
    menu.setAttribute("role", "menu");
    const list = items.filter(Boolean);
    menu.innerHTML = list.map((it, i) => (it === "sep" ? `<div class="ctx-sep" role="separator"></div>`
      : `<button type="button" role="menuitem" data-i="${i}"${it.disabled ? " disabled" : ""}>${esc(it.label)}</button>`)).join("");
    host.appendChild(menu);
    const r = menu.getBoundingClientRect();
    menu.style.left = Math.max(8, Math.min(x, window.innerWidth - r.width - 8)) + "px";
    menu.style.top = Math.max(8, Math.min(y, window.innerHeight - r.height - 8)) + "px";
    const close = () => {
      menu.remove();
      document.removeEventListener("mousedown", outside, true);
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", close);
    };
    const outside = (e) => { if (!menu.contains(e.target)) close(); };
    const onKey = (e) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }
      else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const btns = Array.from(menu.querySelectorAll("button:not([disabled])"));
        const i = btns.indexOf(document.activeElement);
        btns[(i + (e.key === "ArrowDown" ? 1 : -1) + btns.length) % btns.length].focus();
      }
    };
    menu.addEventListener("click", (e) => {
      const b = e.target.closest("button[data-i]");
      if (!b) return;
      close();
      list[Number(b.dataset.i)].run();
    });
    document.addEventListener("mousedown", outside, true);
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", close);
    const first = menu.querySelector("button:not([disabled])");
    if (first) first.focus();
  }
  /** Put a picture from the clipboard on the book (right-click → Paste picture). */
  async function pasteCoverFromClipboard() {
    try {
      if (!navigator.clipboard || !navigator.clipboard.read) throw new Error("no clipboard");
      for (const item of await navigator.clipboard.read()) {
        const type = item.types.find((t) => /^image\//.test(t));
        if (type) { const blob = await item.getType(type); acceptCoverImage(new File([blob], "pasted." + type.split("/")[1], { type })); return; }
      }
      // A copied picture link works too.
      const text = (await navigator.clipboard.readText().catch(() => "")).trim();
      if (/^https?:\/\/\S+$/i.test(text)) {
        form.elements.cover.value = text;
        form.elements.cover.dispatchEvent(new Event("input"));
        coverHint("Picture link pasted — click Save to keep it.");
        return;
      }
      coverHint("There's no picture on the clipboard. Copy one first (e.g. right-click a picture in your browser → Copy image).", true);
    } catch {
      coverHint("Couldn't read the clipboard here — press Ctrl+V instead.", true);
    }
  }
  /** Copy the picture shown in the Edit window. */
  async function copyCoverPicture() {
    const img = $("#cover-preview-img");
    try {
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
      canvas.getContext("2d").drawImage(img, 0, 0);
      const blob = await new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error("no image"))), "image/png"));
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      coverHint("Picture copied.");
    } catch {
      // A picture from another website can't be copied as an image; copy its link instead.
      if (/^https?:/i.test(img.src) && navigator.clipboard) { await navigator.clipboard.writeText(img.src).catch(() => {}); coverHint("Picture link copied."); }
      else coverHint("Couldn't copy the picture.", true);
    }
  }
  function bindCoverEditor() {
    const fileInput = $("#cover-file");
    // Right-click the picture: paste, upload, copy or remove it.
    $("#cover-preview").addEventListener("contextmenu", (e) => {
      e.preventDefault();
      const has = !$("#cover-preview-img").hidden;
      popupMenu(dialog, e.clientX, e.clientY, [
        { label: "📋 Paste picture", run: pasteCoverFromClipboard },
        { label: "📷 Upload picture…", run: () => fileInput.click() },
        has && { label: "Copy picture", run: copyCoverPicture },
        "sep",
        { label: "Remove picture", disabled: !has, run: () => $("#btn-cover-remove").click() },
      ]);
    });
    $("#btn-cover-upload").addEventListener("click", () => fileInput.click());
    fileInput.addEventListener("change", () => {
      acceptCoverImage(fileInput.files[0]);
      fileInput.value = "";
    });
    $("#btn-cover-remove").addEventListener("click", () => {
      clearPendingCover();
      pendingCover = { kind: "remove" };
      form.elements.cover.value = "";
      refreshCoverPreview();
      coverHint("Picture will be removed when you click Save.");
    });
    form.elements.cover.addEventListener("input", () => {
      const url = form.elements.cover.value.trim();
      const book = editingId ? bookById(editingId) : null;
      if (pendingCover && pendingCover.kind !== "upload") clearPendingCover();
      // Typing a new cover link replaces an uploaded picture.
      if (book && book.customCover && /^https?:\/\//i.test(url) && url !== book.cover && !pendingCover) pendingCover = { kind: "url" };
      refreshCoverPreview();
    });
    // Drop a picture anywhere on the window.
    const preview = $("#cover-preview");
    const hasFiles = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes("Files");
    dialog.addEventListener("dragover", (e) => { if (hasFiles(e)) { e.preventDefault(); preview.classList.add("drag"); } });
    dialog.addEventListener("dragleave", (e) => { if (!dialog.contains(e.relatedTarget)) preview.classList.remove("drag"); });
    dialog.addEventListener("drop", (e) => {
      preview.classList.remove("drag");
      if (!hasFiles(e)) return;
      e.preventDefault();
      const file = Array.from(e.dataTransfer.files || []).find((f) => /^image\//.test(f.type) || /\.(jpe?g|png|webp|gif|bmp)$/i.test(f.name));
      if (file) acceptCoverImage(file);
      else coverHint("Drop a picture file (JPG, PNG, WebP or GIF).", true);
    });
    // Paste a picture (e.g. copied from a web page or a screenshot).
    document.addEventListener("paste", (e) => {
      if (!dialog.open || !e.clipboardData) return;
      const item = Array.from(e.clipboardData.items || []).find((i) => i.kind === "file" && /^image\//.test(i.type));
      if (!item) return; // plain text pastes into the focused field as usual
      e.preventDefault();
      acceptCoverImage(item.getAsFile());
    });
    dialog.addEventListener("close", clearPendingCover);
  }

  // ---------- Titles from file names ----------
  /**
   * Take books' titles (and authors, series, narrators when the name has them) from their file names —
   * an audiobook in several files from its folder's name. These titles are then kept: online lookups
   * and re-reading the book files leave them alone. `ask` confirms first (several books).
   */
  function titlesFromNames(ids, { ask = false } = {}) {
    const changes = [];
    for (const id of ids) {
      const b = bookById(id);
      if (!b || !b.filePath) continue;
      const n = S.titleFromName(bookPaths(b));
      if (!n || !n.title) continue;
      const patch = { title: n.title, keepTitle: true, metaSource: "filename" };
      if (n.author) patch.author = n.author;
      if (n.series && !b.series) Object.assign(patch, { series: n.series, seriesIndex: n.seriesIndex });
      if (isAudio(b) && n.narrator && !b.narrator) patch.narrator = n.narrator;
      if (patch.title === b.title && (patch.author || b.author) === b.author && !patch.series && b.keepTitle) continue;
      changes.push({ b, patch });
    }
    if (!changes.length) {
      toast(ids.length === 1 ? "The file name gives the same title it has now." : "The file names give the same titles the books have now.");
      return;
    }
    if (ask) {
      const sample = changes.slice(0, 6).map(({ b, patch }) => `•  ${b.title}  →  ${patch.title}${patch.author ? "  (" + patch.author + ")" : ""}`).join("\n");
      const more = changes.length > 6 ? `\n… and ${changes.length - 6} more` : "";
      if (!confirm(`Take the titles of ${changes.length} book${changes.length === 1 ? "" : "s"} from ${changes.length === 1 ? "its file name" : "their file names"}?\n\n${sample}${more}\n\nYou can undo this.`)) return;
    }
    const keys = ["title", "author", "series", "seriesIndex", "narrator", "keepTitle", "metaSource"];
    const before = changes.map(({ b }) => Object.fromEntries([["id", b.id], ...keys.map((k) => [k, b[k]])]));
    for (const { b, patch } of changes) {
      const i = books.indexOf(b);
      if (i >= 0) books[i] = L.normalizeBook(patch, b);
    }
    save();
    render();
    toast(changes.length === 1 ? `Title is now “${changes[0].patch.title}”` : `${changes.length} titles taken from file names`, {
      label: "Undo",
      run: () => {
        for (const old of before) {
          const i = bookIndex(old.id);
          if (i >= 0) books[i] = L.normalizeBook(old, books[i]);
        }
        save();
        render();
      },
    });
  }
  /** Bulk version: the books you're looking at now (search and filters apply). */
  function titlesFromNamesShown() {
    const shown = L.filterBooks(books, currentFilters()).filter((b) => b.filePath);
    if (!shown.length) { toast("None of the books shown has a file."); return; }
    titlesFromNames(shown.map((b) => b.id), { ask: true });
  }

  function toggleFavorite(id, value) {
    const idx = bookIndex(id);
    if (idx < 0) return;
    const on = value == null ? !books[idx].favorite : !!value;
    books[idx] = L.normalizeBook({ favorite: on }, books[idx]);
    save();
    renderStats();
    renderBooks();
    toast(on ? `♥ Added “${books[idx].title}” to Favorites` : `Removed “${books[idx].title}” from Favorites`);
  }

  function deleteBook(id) {
    const idx = bookIndex(id);
    if (idx < 0) return;
    const [removed] = books.splice(idx, 1);
    if (window.AudioPlayer.currentBookId() === removed.id) window.AudioPlayer.close();
    save();
    render();
    cleanupRemoved([removed.id]);
    toast(`Deleted “${removed.title}”`, {
      label: "Undo",
      run: () => { books.splice(idx, 0, removed); save(); render(); },
    });
  }

  // ---------- Covers: remove / restore ----------
  async function removeCover(id) {
    const idx = bookIndex(id);
    if (idx < 0) return;
    const before = books[idx];
    const thumb = await idbRequest("readonly", (st) => st.get(id), "covers").catch(() => null);
    books[idx] = L.normalizeBook({ cover: "", hideCover: true, customCover: false }, before);
    dropCoverThumb(id);
    save();
    render();
    toast(`Removed the cover of “${before.title}”`, {
      label: "Undo",
      run: async () => {
        const j = bookIndex(id);
        if (j < 0) return;
        books[j] = L.normalizeBook({ cover: before.cover, hideCover: before.hideCover, customCover: before.customCover }, books[j]);
        if (thumb) {
          await putCoverThumb(id, thumb);
        }
        save();
        render();
      },
    });
  }

  /** Undo a removed cover: show the online cover again and re-read the picture from the book file. */
  async function restoreCover(id) {
    const idx = bookIndex(id);
    if (idx < 0) return;
    books[idx] = L.normalizeBook({ hideCover: false }, books[idx]);
    save();
    render();
    const book = books[idx];
    if (!book.filePath) return;
    const file = await getBookFile(book);
    if (!file) return;
    const meta = await readBookFile(file, book.filePath, bookResolver(book));
    if (meta.coverImage && (await storeCover(id, meta.coverImage))) render();
  }

  /** Delete a book's file (Recycle Bin, desktop app only) and remove it from the library. */
  async function deleteBookFile(id) {
    const book = bookById(id);
    const loc = book && desktopLocation(book);
    if (!loc) return;
    const paths = bookPaths(book);
    const what = paths.length > 1 ? `these ${paths.length} files` : "this file";
    if (!confirm(`Move ${what} to the Recycle Bin and remove the book from your library?\n\n${paths.slice(0, 6).join("\n")}${paths.length > 6 ? `\n… and ${paths.length - 6} more` : ""}\n\nYou can restore ${paths.length > 1 ? "them" : "it"} from the Recycle Bin. Note: network drives often have no Recycle Bin, so a file there may be deleted permanently.`)) return;
    if (window.AudioPlayer.currentBookId() === id) window.AudioPlayer.close();
    let failed = 0, lastErr = "";
    for (const p of paths) {
      const l = desktopLocation(book, p);
      const err = l ? await desktop.trashFile(l.root, l.relPath) : "Not in a folder";
      if (err) { failed++; lastErr = err; }
    }
    if (failed === paths.length) { toast("Couldn't move the file: " + lastErr); return; }
    if (failed) toast(`${failed} of ${paths.length} files couldn't be moved: ${lastErr}`);
    books = books.filter((b) => b.id !== id);
    save();
    render();
    cleanupRemoved([id]);
    toast(`“${book.title}” moved to the Recycle Bin`);
  }

  // ---------- Right-click menu on books ----------
  const ctxMenu = $("#ctx-menu");
  let ctxBookId = null;
  let ctxReturnFocus = null;
  let ctxOpenedAt = 0;

  function openContextMenu(book, x, y, returnFocus) {
    ctxBookId = book.id;
    ctxReturnFocus = returnFocus || null;
    ctxOpenedAt = Date.now();
    const hasFile = !!book.filePath;
    const inApp = hasFile && prefs.openWith !== "system" && (isAudio(book) || window.BookReader.canRead(book.format));
    const hasCover = !book.hideCover && !!(coverIds.has(book.id) || book.cover || book.isbn);
    const items = [
      hasFile && { act: "open", label: inApp ? (isAudio(book) ? (window.AudioPlayer.currentBookId() === book.id ? "🎧 Playing — show player" : "🎧 Listen") : "📖 Read") : "Open file" },
      hasFile && isAudio(book) && inApp && window.BookReader.getProgress(book.id) && { act: "restart", label: "⏮ Listen from the beginning" },
      { act: "edit", label: "✏️ Edit details…" },
      { act: "fav", label: book.favorite ? "♥ Remove from Favorites" : "♡ Add to Favorites" },
      hasFile && { act: "name-title", label: "📄 Title from file name" },
      desktop && { act: "ai", label: "✨ Sort with AI…" },
      desktopLocation(book) && { act: "show", label: "📂 Show in folder" },
      localCopy(book) ? { act: "show-download", label: "✓ On this PC — show file" } : desktopLocation(book) && { act: "download", label: "⬇ Download to this PC" },
      localCopy(book) && { act: "remove-download", label: "Remove from this PC" },
      "sep",
      book.hideCover ? { act: "restore-cover", label: "🖼️ Restore cover picture" } : { act: "remove-cover", label: "🖼️ Remove cover picture", disabled: !hasCover },
      "sep",
      { act: "delete", label: "🗑️ Delete from library", danger: true },
      desktopLocation(book) && { act: "delete-file", label: "🗑️ Delete file (Recycle Bin)…", danger: true },
    ].filter(Boolean);
    ctxMenu.innerHTML = `<div class="ctx-title">${esc(book.title)}</div>` + items.map((it) => it === "sep"
      ? `<div class="ctx-sep" role="separator"></div>`
      : `<button type="button" role="menuitem" data-ctx="${it.act}" class="${it.danger ? "danger" : ""}"${it.disabled ? " disabled" : ""}>${it.label}</button>`).join("");
    ctxMenu.hidden = false;
    // Keep the menu on screen.
    const r = ctxMenu.getBoundingClientRect();
    ctxMenu.style.left = Math.max(8, Math.min(x, window.innerWidth - r.width - 8)) + "px";
    ctxMenu.style.top = Math.max(8, Math.min(y, window.innerHeight - r.height - 8)) + "px";
    const first = ctxMenu.querySelector("button:not([disabled])");
    if (first) first.focus();
  }
  function closeContextMenu(restoreFocus) {
    if (ctxMenu.hidden) return;
    ctxMenu.hidden = true;
    ctxBookId = null;
    if (restoreFocus && ctxReturnFocus && document.contains(ctxReturnFocus)) ctxReturnFocus.focus();
  }
  function onContextAction(act) {
    const book = bookById(ctxBookId);
    closeContextMenu(false);
    if (!book) return;
    switch (act) {
      case "open": openBook(book); break;
      case "restart": listen(book, { fromStart: true }); break;
      case "edit": openDialog(book); break;
      case "fav": toggleFavorite(book.id); break;
      case "name-title": titlesFromNames([book.id]); break;
      case "show": {
        const loc = desktopLocation(book);
        if (loc) desktop.showInFolder(loc.root, loc.relPath).then((err) => err && toast(err));
        break;
      }
      case "remove-cover": removeCover(book.id); break;
      case "restore-cover": restoreCover(book.id); break;
      case "delete": deleteBook(book.id); break;
      case "delete-file": deleteBookFile(book.id); break;
      case "download": downloadBook(book); break;
      case "ai": openAiDialog({ ids: [book.id] }); break;
      case "show-download": { const c = localCopy(book); if (c) desktop.showInFolder(c.root, c.relPath).then((err) => err && toast(err)); break; }
      case "remove-download": removeDownload(book); break;
    }
  }
  function bindContextMenu() {
    $("#books").addEventListener("contextmenu", (e) => {
      const card = e.target.closest(".book");
      if (!card) return;
      const book = bookById(card.dataset.id);
      if (!book) return;
      e.preventDefault();
      // Opened from the keyboard (Menu key / Shift+F10): place it at the card.
      if (e.button !== 2 && e.clientX === 0 && e.clientY === 0) {
        const r = card.getBoundingClientRect();
        openContextMenu(book, r.left + 12, r.top + 40, card);
      } else {
        openContextMenu(book, e.clientX, e.clientY, card);
      }
    });
    ctxMenu.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-ctx]");
      if (btn && !btn.disabled) onContextAction(btn.dataset.ctx);
    });
    ctxMenu.addEventListener("keydown", (e) => {
      const buttons = Array.from(ctxMenu.querySelectorAll("button:not([disabled])"));
      const i = buttons.indexOf(document.activeElement);
      if (e.key === "ArrowDown") { e.preventDefault(); buttons[(i + 1) % buttons.length].focus(); }
      else if (e.key === "ArrowUp") { e.preventDefault(); buttons[(i - 1 + buttons.length) % buttons.length].focus(); }
      else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeContextMenu(true); }
      else if (e.key === "Tab") { e.preventDefault(); }
    });
    document.addEventListener("mousedown", (e) => { if (!ctxMenu.contains(e.target)) closeContextMenu(false); }, true);
    window.addEventListener("blur", () => closeContextMenu(false));
    window.addEventListener("resize", () => closeContextMenu(false));
    // Scrolling closes the menu, but not a scroll that was still finishing when it opened.
    document.addEventListener("scroll", () => { if (Date.now() - ctxOpenedAt > 300) closeContextMenu(false); }, true);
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
      const json = await fetchJson(`https://openlibrary.org/api/books?bibkeys=ISBN:${isbn}&format=json&jscmd=data`);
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
      set("genre", S.classifyGenre((d.subjects || []).map((x) => x.name)).genre);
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
    download(`books-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify({ version: 2, exportedAt: new Date().toISOString(), books, folders }, null, 2), "application/json");
  }
  function exportCsv() {
    download(`books-${new Date().toISOString().slice(0, 10)}.csv`, "﻿" + L.toCSV(books), "text/csv");
  }
  async function importFile(file) {
    try {
      // Not just UTF-8: a CSV saved by Excel in Russian Windows is Windows-1251.
      const text = L.decodeText(new Uint8Array(await file.arrayBuffer()));
      let incoming;
      if (/\.json$/i.test(file.name) || /^\s*[[{]/.test(text)) {
        const data = JSON.parse(text);
        incoming = Array.isArray(data) ? data : data.books;
        if (!Array.isArray(incoming)) throw new Error("No books array found");
        for (const f of (data && data.folders) || []) {
          if (f && f.id && f.name && !folders.some((x) => x.id === f.id)) folders.push({ id: String(f.id), name: String(f.name), addedAt: f.addedAt, persistent: false });
        }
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
    const backup = books, backupFolders = folders;
    cleanupRemoved(backup.map((b) => b.id));
    books = [];
    folders = [];
    prefs.folderId = "";
    save();
    render();
    toast("All books deleted", { label: "Undo", run: () => { books = backup; folders = backupFolders; save(); render(); } });
  }

  // ---------- Network ----------
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function fetchJson(url, attempt = 0) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    try {
      const res = await fetch(url, { signal: ctrl.signal });
      if ((res.status === 429 || res.status >= 500) && attempt < 2) {
        await sleep(1500 * (attempt + 1));
        return fetchJson(url, attempt + 1);
      }
      if (!res.ok) throw new Error("HTTP " + res.status);
      return await res.json();
    } catch (err) {
      // Network hiccups (and rate-limit pages without CORS headers) surface as TypeError: retry.
      if (err instanceof TypeError && attempt < 2) {
        await sleep(1500 * (attempt + 1));
        return fetchJson(url, attempt + 1);
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  // ---------- Folder handles (IndexedDB, Chrome/Edge only) ----------
  // Lets the app re-open files and rescan folders after a reload without re-picking them.
  let dbPromise = null;
  function idb() {
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open("book-organizer", 3);
        req.onupgradeneeded = () => {
          const db = req.result;
          for (const name of ["handles", "covers", "library"]) if (!db.objectStoreNames.contains(name)) db.createObjectStore(name);
          if (!db.objectStoreNames.contains("books")) db.createObjectStore("books", { keyPath: "id" }); // { id, o: order, b: book }
        };
        // Another tab (an older version still open) holds version 2: it closes so this one can upgrade.
        req.onblocked = () => toast("Close other Book Organizer tabs to finish updating your library.");
        req.onsuccess = () => {
          req.result.onversionchange = () => { req.result.close(); dbPromise = null; }; // a newer version (another tab) is upgrading
          resolve(req.result);
        };
        req.onerror = () => reject(req.error);
      });
    }
    return dbPromise;
  }
  async function idbRequest(mode, fn, store = "handles") {
    const db = await idb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(store, mode);
      const req = fn(tx.objectStore(store));
      tx.oncomplete = () => resolve(req && req.result);
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  }
  const handleGet = (key) => idbRequest("readonly", (st) => st.get(key)).catch(() => null);
  const handleSet = (key, value) => idbRequest("readwrite", (st) => st.put(value, key));
  const handleDel = (key) => idbRequest("readwrite", (st) => st.delete(key)).catch(() => {});

  // ---------- Covers taken from book files (thumbnails in IndexedDB) ----------
  const coverSet = (key, blob) => idbRequest("readwrite", (st) => st.put(blob, key), "covers");
  const coverDel = (key) => idbRequest("readwrite", (st) => st.delete(key), "covers").catch(() => {});

  /** Which books have a stored cover (the pictures themselves load as their cards are shown). */
  async function loadCoverCache() {
    try {
      const keys = await idbRequest("readonly", (st) => st.getAllKeys(), "covers");
      const ids = new Set(books.map((b) => b.id));
      const orphans = [];
      for (const key of keys) { if (ids.has(key)) coverIds.add(key); else orphans.push(key); }
      setTimeout(() => {
        const now = new Set(books.map((b) => b.id));
        orphans.forEach((key) => { if (!now.has(key)) coverDel(key); });
      }, 15000);
      if (coverIds.size) render();
    } catch { /* IndexedDB unavailable: online covers only */ }
  }
  const coverWaiting = new Map(); // book id -> thumbnail not written to IndexedDB yet (written in batches)
  const coverLoads = new Map(); // book id -> promise, while its cover loads
  /** Object URLs of these books' stored covers, loading the ones not loaded yet in one go. */
  async function loadCoverUrls(ids) {
    const need = ids.filter((id) => coverIds.has(id) && !coverUrls.has(id) && !coverLoads.has(id));
    if (need.length) {
      const job = (async () => {
        const fromDb = [];
        for (const id of need) {
          const w = coverWaiting.get(id);
          if (w) coverUrls.set(id, URL.createObjectURL(coverBlobOf(w))); else fromDb.push(id);
        }
        if (!fromDb.length) return;
        const db = await idb();
        const blobs = await new Promise((resolve, reject) => {
          const tx = db.transaction("covers", "readonly");
          const st = tx.objectStore("covers");
          const reqs = fromDb.map((id) => st.get(id));
          tx.oncomplete = () => resolve(reqs.map((r) => r.result));
          tx.onerror = tx.onabort = () => reject(tx.error);
        });
        fromDb.forEach((id, i) => {
          if (coverUrls.has(id)) return;
          if (blobs[i]) coverUrls.set(id, URL.createObjectURL(coverBlobOf(blobs[i])));
          else if (!coverWaiting.has(id)) coverIds.delete(id);
        });
      })().catch(() => {});
      for (const id of need) coverLoads.set(id, job);
      job.then(() => need.forEach((id) => coverLoads.delete(id)));
    }
    await Promise.all(ids.map((id) => coverLoads.get(id)).filter(Boolean));
    return ids.map((id) => coverUrls.get(id) || "");
  }
  /** Load the stored covers of the cards (or other pictures) just put on the page. */
  function fillCovers(root) {
    const imgs = $$("img[data-cover-id]:not([src])", root);
    if (!imgs.length) return;
    loadCoverUrls(Array.from(new Set(imgs.map((i) => i.dataset.coverId)))).then(() => {
      for (const img of imgs) {
        const url = coverUrls.get(img.dataset.coverId);
        if (url) img.src = url; else img.remove();
      }
    });
  }
  /** A new cover for a book: shown at once, written to IndexedDB with others (one write per batch). */
  let coverQueue = new Map(); // book id -> thumbnail not sent to IndexedDB yet
  let coverBatchTimer = null;
  let coverWrites = Promise.resolve(); // settles when every write sent so far is done
  function putCover(id, thumb) {
    coverWaiting.set(id, thumb);
    coverQueue.set(id, thumb);
    coverIds.add(id);
    const old = coverUrls.get(id);
    if (old) { URL.revokeObjectURL(old); coverUrls.delete(id); }
    if (coverQueue.size >= 64) flushCovers();
    else if (!coverBatchTimer) coverBatchTimer = setTimeout(flushCovers, 1000);
  }
  function flushCovers() {
    clearTimeout(coverBatchTimer);
    coverBatchTimer = null;
    const items = Array.from(coverQueue);
    coverQueue = new Map();
    if (items.length) {
      const write = idbRequest("readwrite", (st) => { for (const [id, blob] of items) st.put(blob, id); }, "covers")
        .then(() => { for (const [id, blob] of items) if (coverWaiting.get(id) === blob) coverWaiting.delete(id); })
        .catch(() => { /* storage full: they stay shown for this session */ });
      coverWrites = Promise.all([coverWrites, write]);
    }
    return coverWrites;
  }
  /** While books are added faster than their covers are written, wait for the writes to catch up. */
  async function coverRoom() {
    while (coverWaiting.size > 2000) await flushCovers();
  }
  /** A cover about to be written that mustn't be any more (a newer picture, or none). */
  function unqueueCover(id) {
    coverWaiting.delete(id);
    coverQueue.delete(id);
  }
  /** Forget a book's stored cover (the book was deleted, or its picture removed). */
  function dropCover(id) {
    unqueueCover(id);
    coverIds.delete(id);
    coverDel(id);
    const url = coverUrls.get(id);
    if (url) { URL.revokeObjectURL(url); coverUrls.delete(id); }
  }

  // Thumbnails are made by background workers (one per spare CPU core) so the window stays quick
  // while thousands of covers come in; where workers can't run, the window makes them itself.
  // They're JPEG bytes (an ArrayBuffer), stored as such in IndexedDB: 100,000 Blobs would each
  // become a file of its own on disk and stay in memory until the page happens to clean up.
  function thumbWorkerMain() {
    self.onmessage = async (e) => {
      const { id, src, type, maxW, maxH } = e.data;
      try {
        const bmp = await createImageBitmap(src instanceof Blob ? src : new Blob([src], { type: type || "image/jpeg" }));
        let bytes = null;
        if (bmp.width >= 40 && bmp.height >= 40) {
          const scale = Math.min(1, maxW / bmp.width, maxH / bmp.height);
          const canvas = new OffscreenCanvas(Math.max(1, Math.round(bmp.width * scale)), Math.max(1, Math.round(bmp.height * scale)));
          canvas.getContext("2d").drawImage(bmp, 0, 0, canvas.width, canvas.height);
          bytes = await (await canvas.convertToBlob({ type: "image/jpeg", quality: 0.85 })).arrayBuffer();
        }
        bmp.close();
        self.postMessage({ id, bytes }, bytes ? [bytes] : []);
      } catch (err) {
        self.postMessage({ id, error: String((err && err.message) || err) });
      }
    };
  }
  const THUMB_WORKER_JOBS = 400; // then the worker is replaced by a fresh one (frees what it held)
  const thumbPool = {
    workers: null,
    url: "",
    broken: typeof Worker !== "function" || typeof OffscreenCanvas !== "function",
    jobs: new Map(),
    seq: 0,
    spawn() {
      const w = new Worker(this.url);
      Object.assign(w, { busy: 0, used: 0 });
      w.onmessage = (e) => {
        const job = this.jobs.get(e.data.id);
        if (!job) return;
        this.jobs.delete(e.data.id);
        w.busy--;
        if (e.data.error) job.reject(new Error(e.data.error)); else job.resolve(e.data.bytes);
        if (w.used >= THUMB_WORKER_JOBS && !w.busy && this.workers) {
          w.terminate();
          this.workers[this.workers.indexOf(w)] = this.spawn();
        }
      };
      w.onerror = (e) => { e.preventDefault(); this.fail(); };
      return w;
    },
    start() {
      const size = Math.max(1, Math.min(6, (navigator.hardwareConcurrency || 2) - 1));
      this.url = URL.createObjectURL(new Blob([`(${thumbWorkerMain.toString()})()`], { type: "text/javascript" }));
      this.workers = Array.from({ length: size }, () => this.spawn());
    },
    fail() {
      this.broken = true;
      for (const w of this.workers || []) w.terminate();
      this.workers = null;
      for (const job of this.jobs.values()) job.retry();
      this.jobs.clear();
    },
    /** JPEG bytes of a thumbnail of `image` (a Blob, or { bytes, type }), or null for a picture too small to be a cover. */
    make(image, maxW, maxH) {
      if (!this.broken && !this.workers) { try { this.start(); } catch { this.broken = true; } }
      const here = () => thumbBytesHere(image, maxW, maxH);
      if (this.broken) return here();
      // A worker that has done its share takes no more (it's replaced once its last job is back).
      const open = this.workers.filter((x) => x.used < THUMB_WORKER_JOBS);
      const w = (open.length ? open : this.workers).reduce((a, b) => (b.busy < a.busy ? b : a));
      return new Promise((resolve, reject) => {
        const id = ++this.seq;
        this.jobs.set(id, { resolve, reject, retry: () => here().then(resolve, reject) });
        w.busy++;
        w.used++;
        if (image instanceof Blob) w.postMessage({ id, src: image, maxW, maxH });
        else w.postMessage({ id, src: image.bytes, type: image.type, maxW, maxH });
      });
    },
  };
  /** A cover picture as a Blob, whichever way it was kept (older versions stored Blobs). */
  const coverBlobOf = (v) => (!v ? null : v instanceof Blob ? v : new Blob([v], { type: "image/jpeg" }));
  const coverBytesOf = async (v) => new Uint8Array(v instanceof Blob ? await v.arrayBuffer() : v);
  const thumbBytes = (image, maxW = 360, maxH = 540) => thumbPool.make(image, maxW, maxH);
  /** A thumbnail as a Blob (for pictures shown in the Edit book window). */
  const makeThumbnail = async (blob, maxW = 360, maxH = 540) => coverBlobOf(await thumbBytes(blob, maxW, maxH));
  async function thumbBytesHere(image, maxW, maxH) {
    const blob = image instanceof Blob ? image : new Blob([image.bytes], { type: image.type || "image/jpeg" });
    const thumb = await makeThumbnailHere(blob, maxW, maxH);
    return thumb ? thumb.arrayBuffer() : null;
  }
  async function makeThumbnailHere(blob, maxW, maxH) {
    const bmp = await createImageBitmap(blob);
    try {
      if (bmp.width < 40 || bmp.height < 40) return null; // placeholder pixels, not a real cover
      const scale = Math.min(1, maxW / bmp.width, maxH / bmp.height);
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bmp.width * scale));
      canvas.height = Math.max(1, Math.round(bmp.height * scale));
      canvas.getContext("2d").drawImage(bmp, 0, 0, canvas.width, canvas.height);
      return await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
    } finally {
      bmp.close();
    }
  }
  /** Make a thumbnail of a book's cover picture (a Blob, or { bytes, type }) and keep it (written to IndexedDB in batches). */
  async function storeCover(bookId, image) {
    try {
      const thumb = await thumbBytes(image);
      if (!thumb) return false;
      putCover(bookId, thumb);
      stampCover(bookId, thumb);
      return true;
    } catch {
      return false;
    }
  }
  /** After the undo window, drop stored covers and reading positions of books that are gone. */
  function cleanupRemoved(ids) {
    setTimeout(() => {
      const present = new Set(books.map((b) => b.id));
      const gone = ids.filter((id) => !present.has(id)); // not undone
      for (const id of gone) dropCover(id);
      window.BookReader.forgetProgress(gone);
    }, 8000);
  }

  const withTimeout = (promise, ms) => Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), ms))]);

  /** Title, author, ISBN... and the cover, read from inside the book file (PDFs via PDF.js). */
  async function readBookFile(file, filePath, resolveFile = null) {
    let meta = null;
    // Desktop app: a background thread reads the file straight from disk (see electron/meta-worker.js).
    if (desktop && desktop.readMeta && file instanceof DesktopFile && file.start === 0) {
      meta = await desktop.readMeta(file.root, file.relPath, filePath, { withCover: true }).catch(() => null);
    }
    if (!meta) meta = await S.extractMetadata(file, filePath, { withCover: true });
    meta.coverImage = meta.cover || null; // { bytes, type }, or a Blob for PDF/DjVu pages drawn below
    if (meta.format === "djvu" || meta.format === "djv") {
      try {
        const info = await inDrawSlot("djvu", () => withTimeout(window.BookReader.djvuInfo(file, { resolveFile }), 30000));
        if (info.cover) meta.coverImage = info.cover;
        if (info.pages) meta.pages = info.pages;
      } catch { /* damaged DjVu, or the reader isn't available: keep what we have */ }
    }
    if (meta.format === "pdf") {
      try {
        const info = await inDrawSlot("pdf", () => withTimeout(window.BookReader.pdfInfo(file), 30000));
        if (!meta.fromFile && info.title) { meta.title = info.title; meta.fromFile = true; }
        if (!meta.author && info.author) meta.author = info.author;
        if (info.cover) meta.coverImage = info.cover;
        if (info.pages) meta.pages = info.pages;
        if (!meta.isbn && info.isbn) meta.isbn = info.isbn;
        if (!meta.description && info.description) meta.description = info.description;
      } catch { /* damaged, encrypted or very slow PDF: keep what we have */ }
    }
    return meta;
  }

  async function ensurePermission(handle) {
    if (!handle || !handle.queryPermission) return false;
    if ((await handle.queryPermission({ mode: "read" })) === "granted") return true;
    try { return (await handle.requestPermission({ mode: "read" })) === "granted"; } catch { return false; }
  }

  // ---------- Folder sources & walking ----------
  // A "source" is one folder to scan: a directory handle (Chrome/Edge picker or drop),
  // a dropped directory entry (other browsers) or a flat list of files from <input webkitdirectory>.
  /** A File-like object that reads byte ranges from disk through the desktop bridge. */
  class DesktopFile {
    constructor(root, relPath, size, start = 0, end = size) {
      Object.assign(this, { root, relPath, fullSize: size, start, end });
      this.name = relPath.split("/").pop();
      this.size = end - start;
    }
    slice(a = 0, b = this.size) {
      const clamp = (v) => Math.max(0, Math.min(this.size, v < 0 ? this.size + v : v));
      return new DesktopFile(this.root, this.relPath, this.fullSize, this.start + clamp(a), this.start + Math.max(clamp(a), clamp(b)));
    }
    async arrayBuffer() {
      const u8 = await desktop.readRange(this.root, this.relPath, this.start, this.end);
      return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
    }
  }
  const baseName = (p) => String(p).replace(/[\\/]+$/, "").split(/[\\/]/).pop() || String(p);

  function pickFolder() {
    if (desktop) {
      desktop.pickFolders()
        .then((paths) => { if (paths.length) enqueueImport(paths.map((p) => ({ kind: "desktop", root: p, name: baseName(p) }))); })
        .catch((err) => toast("Couldn't open the folder picker: " + err.message));
      return;
    }
    if (window.showDirectoryPicker) {
      window.showDirectoryPicker({ id: "book-folders", mode: "read" })
        .then((handle) => enqueueImport([{ kind: "handle", handle, name: handle.name }]))
        .catch((err) => { if (err && err.name !== "AbortError") $("#folder-input").click(); });
    } else {
      $("#folder-input").click();
    }
  }

  function sourcesFromFileList(fileList) {
    const groups = new Map();
    for (const file of Array.from(fileList || [])) {
      const rel = file.webkitRelativePath || file.name;
      const parts = rel.split("/");
      if (parts.slice(0, -1).some((d) => S.SKIP_DIRS.test(d))) continue;
      const image = S.isImageFile(file.name);
      if (!image && !S.isLibraryFile(file.name)) continue;
      const root = parts.length > 1 ? parts.shift() : "Added files";
      if (!groups.has(root)) groups.set(root, []);
      groups.get(root).push({ file, relPath: parts.join("/"), image });
    }
    return Array.from(groups, ([name, files]) => ({ kind: "files", name, files }));
  }

  async function* walkHandle(dir, prefix) {
    for await (const [name, h] of dir.entries()) {
      if (h.kind === "directory") {
        if (!S.SKIP_DIRS.test(name)) yield* walkHandle(h, prefix + name + "/");
      } else if (S.isLibraryFile(name) || S.isImageFile(name)) {
        yield { relPath: prefix + name, image: S.isImageFile(name), getFile: () => h.getFile() };
      }
    }
  }
  async function* walkEntry(dirEntry, prefix) {
    const reader = dirEntry.createReader();
    for (;;) {
      const batch = await new Promise((res, rej) => reader.readEntries(res, rej));
      if (!batch.length) break;
      for (const e of batch) {
        if (e.isDirectory) {
          if (!S.SKIP_DIRS.test(e.name)) yield* walkEntry(e, prefix + e.name + "/");
        } else if (S.isLibraryFile(e.name) || S.isImageFile(e.name)) {
          yield { relPath: prefix + e.name, image: S.isImageFile(e.name), getFile: () => new Promise((res, rej) => e.file(res, rej)) };
        }
      }
    }
  }
  async function* walkSource(src) {
    if (src.kind === "desktop") {
      for (const f of await desktop.scanFolder(src.root)) {
        yield { relPath: f.relPath, image: !!f.image, size: f.size, getFile: async () => new DesktopFile(src.root, f.relPath, f.size) };
      }
      return;
    }
    if (src.kind === "handle") yield* walkHandle(src.handle, "");
    else if (src.kind === "entry") yield* walkEntry(src.entry, "");
    else for (const f of src.files) yield { relPath: f.relPath, image: !!f.image, getFile: async () => f.file };
  }

  const samePath = (a, b) => a && b && (desktop && desktop.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);

  async function folderFor(name, handle, rootPath) {
    let folder = rootPath
      ? folders.find((f) => samePath(folderPath(f), rootPath)) || folders.find((f) => f.name === name && !f.path)
      : folders.find((f) => f.name === name);
    if (!folder && rootPath) {
      // A synced library may already list this folder under another PC's path (e.g. Z:\Books vs Y:\Books).
      const twin = folders.find((f) => f.name === name && f.path && folderState[f.id] === "missing");
      if (twin && confirm(`Is this the same folder as “${twin.name}” in your synced library?\n(${twin.path} on another PC)\n\nOK = use it for those books on this PC.\nCancel = add it as a separate folder.`)) {
        folderPaths[twin.id] = rootPath;
        saveFolderPaths();
        folderState[twin.id] = "ok";
        return twin;
      }
    }
    if (!folder) {
      // Two different folders called e.g. "Books" get distinct names so their files never collide.
      let unique = name, n = 2;
      while (folders.some((f) => f.name === unique)) unique = `${name} (${n++})`;
      folder = { id: L.uid(), name: unique, addedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), persistent: false };
      folders.push(folder);
    }
    if (rootPath && !samePath(folderPath(folder), rootPath)) { folder.path = rootPath; folder.updatedAt = new Date().toISOString(); }
    if (rootPath) folder.persistent = true;
    if (handle) {
      try { await handleSet(folder.id, handle); folder.persistent = true; } catch { /* storage unavailable */ }
    }
    return folder;
  }

  // ---------- Import pipeline ----------
  let libraryReady = null; // set at startup: resolves once the library is loaded
  let importChain = Promise.resolve();
  let currentJob = null;
  let importing = false; // adding books from folders right now (saves and redraws less often meanwhile)
  function enqueueImport(sources, opts) {
    importChain = importChain.then(() => libraryReady).then(() => importSources(sources, opts)).catch((err) => {
      console.error(err);
      toast("Import stopped: " + err.message);
      hideProgress();
    });
    return importChain;
  }

  function showProgress(text, fraction) {
    $("#progress").hidden = false;
    $("#progress-text").textContent = text;
    $("#progress-fill").style.width = fraction == null ? "100%" : Math.round(fraction * 100) + "%";
    $("#progress-fill").style.opacity = fraction == null ? ".35" : "1";
  }
  function hideProgress() { $("#progress").hidden = true; $("#progress-cancel").hidden = false; }

  const normKey = (s) => String(s || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

  // ---------- Files moved between (or within) your folders ----------
  /**
   * Is a book's file still where the library says? true / false, or null when that can't be told
   * (its folder isn't reachable from here: an offline network drive, another PC's folder…). Only a
   * definite false lets a rescan treat the book as moved.
   */
  const folderReach = new Map(); // root -> Promise<boolean>, for one scan
  async function fileStillThere(book) {
    const folder = folders.find((f) => f.id === book.folderId);
    if (!folder || !book.filePath.startsWith(folder.name + "/")) return null;
    if (desktop) {
      const root = folderPath(folder);
      if (!root) return null;
      if (!folderReach.has(root)) {
        folderReach.set(root, desktop.folderStatus([root]).then(([st]) => !!(st && st.exists && st.granted)).catch(() => false));
      }
      if (!(await folderReach.get(root))) return null;
      const loc = desktopLocation(book);
      if (!loc) return null;
      if (desktop.filesExist) {
        const [there] = await desktop.filesExist(loc.root, [loc.relPath]).catch(() => [null]);
        return there === true || there === false ? there : null;
      }
      return (await desktop.fileSize(loc.root, loc.relPath).catch(() => null)) != null;
    }
    try {
      const handle = await handleGet(book.folderId);
      if (!handle || (await handle.queryPermission({ mode: "read" })) !== "granted") return null;
      await fileInHandle(handle, book.filePath.split("/").slice(1));
      return true;
    } catch (err) {
      return err && err.name === "NotFoundError" ? false : null;
    }
  }
  const fileName = (p) => String(p).split("/").pop().toLowerCase();
  /** Run fn(item) for every item, `limit` at a time. */
  async function eachLimit(items, limit, fn) {
    let next = 0;
    const lane = async () => { while (next < items.length) await fn(items[next++]); };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, lane));
  }
  // How many files are read at once while adding folders. The desktop app has background threads
  // (one per CPU core, several files each); in a browser the reads only overlap waiting for the disk.
  let importLanes = 6;
  if (desktop && desktop.cpuCount) desktop.cpuCount().then((n) => { importLanes = Math.max(4, Math.min(48, (Number(n) || 2) * 3)); }).catch(() => {});
  // PDF and DjVu covers are drawn by the window itself: a few at a time (more would only queue up
  // there, and each open book takes memory).
  const drawSlots = { pdf: { free: 3, queue: [] }, djvu: { free: 2, queue: [] } };
  async function inDrawSlot(kind, fn) {
    const slot = drawSlots[kind];
    if (slot.free > 0) slot.free--;
    else await new Promise((resolve) => slot.queue.push(resolve));
    try { return await fn(); } finally {
      const next = slot.queue.shift();
      if (next) next(); else slot.free++;
    }
  }

  /**
   * Lookups made once when an import starts, so each new file is checked against 100,000 books at
   * once: books with a file by size (moved files), books without one by ISBN and by title + author
   * (a paper copy cataloged by hand). `claimed`: books already matched to a file in this import.
   */
  function importIndex() {
    const bySize = new Map(), audioBySize = new Map(), twinIsbn = new Map(), twinName = new Map();
    for (const b of books) {
      if (b.filePath) addTo(isAudio(b) ? audioBySize : bySize, b.fileSize, b.id);
      else {
        if (b.isbn) addTo(twinIsbn, b.isbn, b.id);
        addTo(twinName, normKey(b.title) + "|" + normKey(b.author), b.id);
      }
    }
    return { bySize, audioBySize, twinIsbn, twinName, claimed: new Set() };
  }
  function addTo(map, key, value) {
    const list = map.get(key);
    if (list) list.push(value); else map.set(key, [value]);
  }
  /** A book without a file that this file is a copy of (the first one in the library, as before). */
  function findTwin(ix, meta) {
    const ids = [
      ...((meta.isbn && ix.twinIsbn.get(meta.isbn)) || []),
      ...((meta.author && ix.twinName.get(normKey(meta.title) + "|" + normKey(meta.author))) || []),
    ];
    let best = -1;
    for (const id of ids) {
      const i = bookIndex(id);
      if (i >= 0 && !books[i].filePath && (best < 0 || i < best)) best = i;
    }
    return best >= 0 ? books[best] : null;
  }
  /**
   * The book a new-looking file belongs to, if that book's own file is gone: same name, size and
   * type (moved), or — when `meta` is given — same size and type and the same book (moved and renamed).
   */
  async function findMovedBook(ix, newPath, size, format, meta) {
    const ids = ix.bySize.get(size);
    if (!ids) return null;
    const name = fileName(newPath);
    const guess = normKey(S.parseFilename(newPath).title);
    const candidates = ids.map(bookById).filter((b) => b && b.filePath && b.filePath !== newPath && !isAudio(b) &&
      b.fileSize === size && (b.format || "") === (format || "") && (meta
        ? fileName(b.filePath) !== name && ((meta.fromFile && meta.title && normKey(meta.title) === normKey(b.title)) ||
          (meta.isbn && meta.isbn === b.isbn) || (size >= 20000 && guess && guess === normKey(S.parseFilename(b.filePath).title)))
        : fileName(b.filePath) === name));
    for (const b of candidates) {
      if (ix.claimed.has(b.id)) continue;
      if ((await fileStillThere(b)) === false && !ix.claimed.has(b.id)) { ix.claimed.add(b.id); return b; }
    }
    return null;
  }
  /** An audiobook whose files are now at `paths`: the same file names (in order) and total size. */
  async function findMovedAudiobook(ix, paths, size) {
    const names = paths.map(fileName).join("\n");
    for (const id of ix.audioBySize.get(size) || []) {
      const b = bookById(id);
      if (!b || !isAudio(b) || !b.filePath || b.fileSize !== size || paths.includes(b.filePath) || ix.claimed.has(b.id)) continue;
      if (bookPaths(b).map(fileName).join("\n") !== names) continue;
      if ((await fileStillThere(b)) === false && !ix.claimed.has(b.id)) { ix.claimed.add(b.id); return b; }
    }
    return null;
  }
  /** Point a book at its file's new place; everything you recorded on it stays. */
  function relinkBook(book, fields) {
    const idx = bookIndex(book.id);
    if (idx < 0) return;
    books[idx] = L.normalizeBook(fields, books[idx]);
  }
  /** A new book's cover: kept on this PC and, with sync on, shared with your other PCs. */
  function keepNewCover(id, thumb, stamp) {
    putCover(id, thumb);
    coverSeen[id] = stamp;
    saveCoverSeen();
    if (sync.enabled) coverBytesOf(thumb).then((bytes) => desktop.syncWriteCover(id, bytes)).catch(() => {});
  }
  /** Tags of an audio file (desktop app: read by a background thread straight from disk). */
  function readAudioTags(file, relPath, withCover) {
    const here = () => A.readAudioMetadata(file, S.extOf(relPath), withCover ? { withCover: true } : undefined);
    if (desktop && desktop.readAudioTags && file instanceof DesktopFile && file.start === 0) {
      return desktop.readAudioTags(file.root, file.relPath, { withCover }).then((r) => r.tags || {}, here);
    }
    return here();
  }

  /** The page files of "indirect" DjVu books among these files (relPaths), so they aren't added as books of their own. */
  async function djvuComponents(items) {
    const parts = new Set();
    await eachLimit(items, importLanes, async (item) => {
      try {
        const file = await item.getFile();
        const head = new Uint8Array(await file.slice(0, 32).arrayBuffer());
        // "AT&T" "FORM" size "DJVM" "DIRM" size flags: bit 7 set = bundled (all in one file).
        if (String.fromCharCode(...head.subarray(12, 16)) !== "DJVM" || (head[24] & 0x80)) return;
        const st = await window.DjvuInfo.readStructure(file);
        const dir = item.relPath.includes("/") ? item.relPath.slice(0, item.relPath.lastIndexOf("/") + 1) : "";
        for (const f of st.files) parts.add(dir + f.name);
      } catch { /* not readable: import it as it is */ }
    });
    return parts;
  }

  // ---------- Books whose files are gone (rescans) ----------
  /**
   * Of these files of a rescanned folder (library paths, "Folder/…"): true = there, false = gone
   * for sure, null = can't tell right now. Only a definite false ever removes a book, so a drive,
   * folder or file that can't be read at the moment keeps its books.
   */
  async function filesState(src, folder, paths) {
    const prefix = folder.name + "/";
    const state = new Map();
    const inside = paths.filter((p) => p.startsWith(prefix));
    if (src.kind === "desktop" && desktop && desktop.filesExist) {
      for (let i = 0; i < inside.length; i += 2000) {
        const part = inside.slice(i, i + 2000);
        const res = await desktop.filesExist(src.root, part.map((p) => p.slice(prefix.length))).catch(() => []);
        part.forEach((p, j) => state.set(p, res[j] === true || res[j] === false ? res[j] : null));
      }
    } else if (src.kind === "handle") {
      await eachLimit(inside, 8, async (p) => {
        try { await fileInHandle(src.handle, p.slice(prefix.length).split("/")); state.set(p, true); }
        catch (err) { state.set(p, err && err.name === "NotFoundError" ? false : null); }
      });
    }
    return state;
  }
  /**
   * After a rescan: the books of the rescanned folders whose files are gone (deleted, or moved out
   * of your folders) leave the library; an audiobook missing only some of its tracks keeps the rest.
   * Files the scan didn't see are each checked again on their own before anything is removed.
   * Only "Rescan all folders" does this, after every folder was scanned, so a book whose file moved
   * to another of your folders has already followed it. Returns what was done, with an undo, or null.
   */
  async function removeGoneBooks(scanned, job) {
    const gone = [];
    for (const { folder, src, seen, sizes } of scanned) {
      const candidates = [];
      for (const b of books) {
        if (b.folderId !== folder.id || !b.filePath) continue;
        const unseen = bookPaths(b).filter((p) => !seen.has(p));
        if (unseen.length) candidates.push({ book: b, unseen });
      }
      if (!candidates.length || job.cancelled) continue;
      showProgress(`Checking “${folder.name}” for books whose files are gone…`, null);
      const state = await filesState(src, folder, candidates.flatMap((c) => c.unseen));
      for (const c of candidates) {
        const missing = c.unseen.filter((p) => state.get(p) === false);
        if (missing.length) gone.push({ book: c.book, missing, sizes });
      }
    }
    if (!gone.length || job.cancelled) return null;
    const whole = gone.filter((g) => g.missing.length >= bookPaths(g.book).length);
    const partly = gone.filter((g) => g.missing.length < bookPaths(g.book).length);
    // Many books at once, or every book of a folder: ask first (a drive that's only half there, the wrong disk…).
    const inFolder = (id) => books.filter((b) => b.folderId === id && b.filePath).length;
    const emptied = scanned.some(({ folder }) => {
      const n = whole.filter((g) => g.book.folderId === folder.id).length;
      return n >= 5 && n === inFolder(folder.id);
    });
    if (whole.length > 50 || emptied) {
      const n = whole.length, one = n === 1;
      hideProgress();
      if (!confirm(`${n.toLocaleString()} book${one ? "'s file is" : "s' files are"} no longer in your folders (deleted, or moved out of them).\n\n` +
        `Remove ${one ? "it" : "them"} from your library? Ratings, notes and reading positions of ${one ? "this book" : "these books"} go too.\n\n` +
        `OK = remove ${one ? "it" : "them"} (you can Undo right after)\nCancel = keep ${one ? "it" : "them"}`)) {
        return { removed: 0, trimmed: 0, kept: n, undo: null };
      }
    }
    const backup = books;
    const removeIds = new Set(whole.map((g) => g.book.id));
    const trims = new Map(partly.map((g) => [g.book.id, g]));
    books = books.filter((b) => !removeIds.has(b.id)).map((b) => {
      const g = trims.get(b.id);
      if (!g) return b;
      // An audiobook missing some tracks: keep the ones still there.
      const missing = new Set(g.missing);
      const tracks = b.tracks.filter((t) => !missing.has(t.path));
      const sizes = tracks.map((t) => g.sizes.get(t.path));
      const patch = { tracks, filePath: tracks[0].path };
      if (tracks.every((t) => t.duration)) patch.duration = Math.round(tracks.reduce((a, t) => a + t.duration, 0));
      if (sizes.every((x) => typeof x === "number")) patch.fileSize = sizes.reduce((a, x) => a + x, 0);
      return L.normalizeBook(patch, b);
    });
    if (removeIds.has(window.AudioPlayer.currentBookId())) window.AudioPlayer.close();
    cleanupRemoved(Array.from(removeIds));
    return {
      removed: removeIds.size,
      trimmed: trims.size,
      kept: 0,
      undo: () => { books = backup; save(); render(); },
    };
  }

  async function importSources(sources, { skipped = [], removeMissing = false } = {}) {
    const job = (currentJob = { cancelled: false });
    const newIds = [];
    let added = 0, linked = 0, already = 0, moved = 0;
    const unreachable = skipped.slice(); // folders the caller already knew it couldn't reach
    const knownPaths = new Set(books.flatMap(bookPaths));
    const ix = importIndex();
    folderReach.clear();
    importing = true;
    const scanned = []; // folders read completely: { folder, src, seen: paths found, sizes }
    let gone = null;
    // Saved every few seconds (only the new books are written) and redrawn now and then meanwhile.
    let lastSave = performance.now();
    const onAdded = () => {
      added++;
      if (performance.now() - lastSave > 5000) { lastSave = performance.now(); save(); }
      scheduleRender(importRenderDelay());
    };
    try {
      for (const src of sources) {
        if (job.cancelled) break;
        const folder = await folderFor(src.name, src.kind === "handle" ? src.handle : null, src.kind === "desktop" ? src.root : null);
        showProgress(`Scanning “${folder.name}”…`, null);
        // Audio files are collected first: the tracks of one audiobook become one book. DjVu files
        // wait too: a book kept as one file per page ("indirect") must not become a book per page.
        const ebookItems = [], audioItems = [], imageItems = [], djvuItems = [];
        const seen = new Set(), sizes = new Map();
        let done = 0, total = 0, lastShown = 0;
        const progress = (force) => {
          if (!force && performance.now() - lastShown < 200) return;
          lastShown = performance.now();
          showProgress(`Adding books from “${folder.name}”… ${added.toLocaleString()} new (${done.toLocaleString()} of ${total.toLocaleString()} files read)`, total ? done / total : null);
        };
        // One ebook file → a book (or the file of a book you already cataloged by hand).
        const importEbook = async (item) => {
          if (job.cancelled) return;
          try {
            const filePath = folder.name + "/" + item.relPath;
            if (knownPaths.has(filePath)) { already++; return; }
            let file;
            try { file = await item.getFile(); } catch { return; }
            sessionFiles.set(filePath, file);
            knownPaths.add(filePath);
            // Moved here from another place in your folders? Keep its book (status, notes, position…).
            const fileMoved = { filePath, folderId: folder.id, fileSize: file.size };
            let was = await findMovedBook(ix, filePath, file.size, S.extOf(item.relPath), null);
            if (was) { relinkBook(was, fileMoved); moved++; return; }
            const meta = await readBookFile(file, filePath, sourceResolver(src, item.relPath));
            // …or moved and renamed: same file size and type, and the same book inside.
            was = await findMovedBook(ix, filePath, file.size, meta.format, meta);
            if (was) { relinkBook(was, fileMoved); moved++; return; }
            const fileFields = { format: meta.format, filePath, folderId: folder.id, fileSize: file.size };
            const fromFile = { series: meta.series || "", seriesIndex: meta.seriesIndex ?? null, language: meta.language || "", description: meta.description || "" };

            // A physical copy you already cataloged by hand? Attach the file to it instead of duplicating.
            const twin = findTwin(ix, meta);
            if (twin) {
              const extra = {};
              for (const [k, v] of Object.entries(fromFile)) if (v != null && v !== "" && !twin[k]) extra[k] = v;
              if (extra.series == null) delete extra.seriesIndex;
              books[bookIndex(twin.id)] = L.normalizeBook({ ...fileFields, ...extra }, twin);
              linked++;
              if (meta.coverImage && !twin.hideCover && !twin.customCover && !coverIds.has(twin.id)) await storeCover(twin.id, meta.coverImage);
              return;
            }
            await coverRoom();
            const thumb = meta.coverImage ? await thumbBytes(meta.coverImage).catch(() => null) : null;
            const coverStamp = thumb ? new Date().toISOString() : "";
            // Settings → "Book titles come from: the file name".
            const byName = prefs.titleSource === "filename" ? S.titleFromName([filePath]) : null;
            if (byName && byName.series) Object.assign(fromFile, { series: byName.series, seriesIndex: byName.seriesIndex });
            const book = L.normalizeBook({
              ...fileFields,
              ...fromFile,
              title: (byName && byName.title) || meta.title || file.name.replace(/\.[^.]+$/, ""),
              author: byName ? byName.author || meta.author : meta.author,
              keepTitle: !!(byName && byName.title),
              isbn: meta.isbn,
              year: meta.year,
              publisher: meta.publisher,
              pages: meta.pages,
              genre: meta.genreHint || S.classifyGenre(meta.subjects).genre,
              status: "to-read",
              lookup: prefs.autoLookup ? "pending" : "",
              metaSource: byName && byName.title ? "filename" : meta.fromFile ? "file" : "filename",
              coverStamp,
            });
            books.push(book);
            newIds.push(book.id);
            if (thumb) keepNewCover(book.id, thumb, coverStamp);
            onAdded();
          } catch (err) {
            console.error("Couldn't add", item.relPath, err); // one bad file never stops the rest
          } finally {
            done++;
            progress();
          }
        };
        try {
          for await (const item of walkSource(src)) {
            if (job.cancelled) break;
            if (item.image) { if (imageItems.length < 20000) imageItems.push(item); continue; }
            seen.add(folder.name + "/" + item.relPath);
            if (typeof item.size === "number") sizes.set(folder.name + "/" + item.relPath, item.size);
            if (S.isAudioFile(item.relPath)) { audioItems.push(item); continue; }
            if (/\.djvu?$/i.test(item.relPath)) djvuItems.push(item); else ebookItems.push(item);
          }
          total = ebookItems.length + djvuItems.length;
          progress(true);
          await eachLimit(ebookItems, importLanes, importEbook);
          if (djvuItems.length && !job.cancelled) {
            const parts = await djvuComponents(djvuItems);
            const whole = djvuItems.filter((item) => !parts.has(item.relPath));
            done += djvuItems.length - whole.length;
            await eachLimit(whole, importLanes, importEbook);
          }
          if (audioItems.length && !job.cancelled) {
            const r = await importAudiobooks(folder, audioItems, imageItems, knownPaths, job, newIds, ix, onAdded, () => added);
            already += r.already;
            linked += r.extended;
            moved += r.moved;
          }
        } catch {
          unreachable.push(folder.name); // e.g. a network drive that's offline: carry on with the other folders
          continue;
        }
        if (!job.cancelled) scanned.push({ folder, src, seen, sizes });
        folder.lastScanAt = new Date().toISOString();
      }
      // Rescans: books whose files are gone leave the library (after every folder was scanned,
      // so books whose files moved between your folders have followed them first).
      if (removeMissing && scanned.length && !job.cancelled) gone = await removeGoneBooks(scanned, job);
    } finally {
      importing = false;
    }
    // Organize automatically the first time books come in from folders.
    if (added && prefs.group === "none") { prefs.group = "genre"; savePrefs(); }
    await flushCovers();
    save();
    render();
    const parts = [`${added.toLocaleString()} new book${added === 1 ? "" : "s"} added`];
    if (moved) parts.push(`${moved} moved book${moved === 1 ? "" : "s"} found at ${moved === 1 ? "its" : "their"} new place`);
    if (linked) parts.push(`${linked} linked to or added to books already in your library`);
    if (already) parts.push(`${already.toLocaleString()} already imported`);
    if (gone && gone.removed) parts.push(`${gone.removed.toLocaleString()} removed because ${gone.removed === 1 ? "its file is" : "their files are"} gone`);
    if (gone && gone.trimmed) parts.push(`${gone.trimmed} audiobook${gone.trimmed === 1 ? "" : "s"} had missing tracks taken out`);
    if (gone && gone.kept) parts.push(`${gone.kept.toLocaleString()} book${gone.kept === 1 ? "" : "s"} whose files are gone kept`);
    if (unreachable.length) parts.push(`couldn't reach ${unreachable.map((n) => `“${n}”`).join(", ")}`);
    toast(parts.join(", ") + ".", gone && gone.undo ? { label: "Undo", run: gone.undo } : null);
    currentJob = null;
    if (newIds.length && prefs.autoLookup && !job.cancelled) await runLookups(newIds);
    else { clearPending(newIds); hideProgress(); }
  }

  /**
   * Turn a folder's audio files into audiobooks: tags (title, author, narrator, chapters…) are read
   * from every new file, then the files are grouped — one book per folder of tracks (CD 1 / CD 2
   * folders included) or per single-file book (M4B). New tracks in a folder that's already a book
   * are added to that book.
   */
  async function importAudiobooks(folder, audioItems, imageItems, knownPaths, job, newIds, ix, onAdded, addedSoFar) {
    const prefix = folder.name + "/";
    let extended = 0, moved = 0;
    const fresh = audioItems.filter((it) => !knownPaths.has(prefix + it.relPath));
    const alreadyBooks = new Set();
    if (fresh.length < audioItems.length) {
      const owner = new Map(); // file path -> the book it belongs to
      for (const b of books) for (const p of bookPaths(b)) owner.set(p, b.id);
      for (const it of audioItems) {
        const id = knownPaths.has(prefix + it.relPath) && owner.get(prefix + it.relPath);
        if (id) alreadyBooks.add(id);
      }
    }
    // Tags of every new track, several at a time (the desktop app reads them on every CPU core).
    const files = new Array(fresh.length);
    let n = 0, lastShown = 0;
    await eachLimit(fresh.map((it, i) => [it, i]), importLanes, async ([it, i]) => {
      if (job.cancelled) return;
      let file;
      try { file = await it.getFile(); } catch { return; }
      sessionFiles.set(prefix + it.relPath, file);
      let tags = {};
      try { tags = (await withTimeout(readAudioTags(file, it.relPath, false), 20000)) || {}; } catch { /* untagged or unreadable: names are used */ }
      files[i] = { relPath: it.relPath, size: file.size, tags, file };
      n++;
      if (performance.now() - lastShown > 200) {
        lastShown = performance.now();
        showProgress(`Reading audiobook tags… ${n.toLocaleString()}/${fresh.length.toLocaleString()} (${addedSoFar().toLocaleString()} new so far)`, n / fresh.length);
      }
    });
    if (job.cancelled) return { already: alreadyBooks.size, extended, moved };
    const tagged = files.filter(Boolean);
    const plan = S.planAudiobooks(tagged, { images: imageItems.map((i) => i.relPath), rootName: folder.name });
    const byPath = new Map(tagged.map((f) => [f.relPath, f]));
    const imageByPath = new Map(imageItems.map((i) => [i.relPath, i]));
    // This folder's audiobooks in several files, by their book folder (new tracks may belong to one).
    const hosts = new Map();
    for (const b of books) if (isAudio(b) && b.folderId === folder.id && b.tracks.length > 1) addTo(hosts, S.bookDirOf(b.filePath.slice(prefix.length)), b.id);
    const coverJobs = [];
    for (const pb of plan) {
      if (job.cancelled) break;
      const paths = pb.paths.map((p) => prefix + p);
      paths.forEach((p) => knownPaths.add(p));
      // An audiobook whose files moved here (same file names and size): keep it, with its position.
      const was = await findMovedAudiobook(ix, paths, pb.size);
      if (was) {
        relinkBook(was, {
          filePath: paths[0], folderId: folder.id, fileSize: pb.size,
          tracks: was.tracks.length > 1 ? was.tracks.map((t, i) => ({ ...t, path: paths[i] })) : [],
        });
        moved++;
        continue;
      }
      // More tracks for an audiobook that's already in the library (same book folder)?
      const dir = S.bookDirOf(pb.paths[0]);
      const host = (hosts.get(dir) || []).map(bookById).find((b) => b && isAudio(b) && b.folderId === folder.id && b.tracks.length > 1 &&
        S.bookDirOf(b.filePath.slice(prefix.length)) === dir && (!pb.fromTags || normKey(b.title) === normKey(pb.title)));
      if (host) {
        const tracks = host.tracks.concat(paths.map((p, i) => ({ path: p, title: pb.trackTitles[i], duration: pb.trackDurations[i] })))
          .sort((a, b) => S.naturalCompare(a.path, b.path));
        books[bookIndex(host.id)] = L.normalizeBook({ tracks, filePath: tracks[0].path, duration: tracks.reduce((t, x) => t + (x.duration || 0), 0), fileSize: (host.fileSize || 0) + pb.size }, host);
        extended++;
        continue;
      }
      const multi = paths.length > 1;
      const byName = prefs.titleSource === "filename" && pb.nameTitle;
      if (byName) Object.assign(pb, { title: pb.nameTitle, author: pb.nameAuthor || pb.author, fromTags: false });
      const book = L.normalizeBook({
        keepTitle: !!byName,
        media: "audio",
        format: pb.format,
        filePath: paths[0],
        folderId: folder.id,
        fileSize: pb.size,
        title: pb.title,
        author: pb.author,
        narrator: pb.narrator,
        year: pb.year,
        publisher: pb.publisher,
        genre: pb.genre || S.classifyGenre(pb.subjects).genre,
        duration: pb.duration,
        series: pb.series,
        seriesIndex: pb.seriesIndex,
        language: pb.language,
        description: pb.description,
        tracks: multi ? paths.map((p, i) => ({ path: p, title: pb.trackTitles[i], duration: pb.trackDurations[i] })) : [],
        chapters: multi ? [] : pb.chapters,
        status: "to-read",
        lookup: prefs.autoLookup ? "pending" : "",
        metaSource: pb.fromTags ? "file" : "filename",
      });
      books.push(book);
      newIds.push(book.id);
      if (multi) addTo(hosts, dir, book.id);
      coverJobs.push({ book, pb });
      onAdded();
    }
    // Covers: a picture in the book's folder (cover.jpg…), else the picture inside the first file.
    await eachLimit(coverJobs, importLanes, async ({ book, pb }) => {
      if (job.cancelled) return;
      let cover = null;
      const img = pb.image && imageByPath.get(pb.image);
      if (img) {
        try {
          const f = await img.getFile();
          const ext = S.extOf(img.relPath);
          cover = { bytes: new Uint8Array(await f.arrayBuffer()), type: ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : ext === "gif" ? "image/gif" : ext === "bmp" ? "image/bmp" : "image/jpeg" };
        } catch { /* unreadable picture */ }
      }
      if (!cover) {
        const first = byPath.get(pb.paths[0]);
        try {
          const meta = first && (await withTimeout(readAudioTags(first.file, first.relPath, true), 20000));
          if (meta && meta.cover) cover = meta.cover;
        } catch { /* no picture */ }
      }
      if (cover) await storeCover(book.id, cover);
    });
    return { already: alreadyBooks.size, extended, moved };
  }

  function clearPending(ids) {
    const set = new Set(ids);
    books = books.map((b) => (set.has(b.id) && b.lookup === "pending" ? { ...b, lookup: "" } : b));
    save();
    render();
  }

  /** Fetch clean titles, authors, covers and genres for the given books, three at a time. */
  async function runLookups(ids) {
    const job = (currentJob = { cancelled: false });
    const queue = ids.slice();
    const total = queue.length;
    let done = 0, matched = 0, errors = 0, consecutiveErrors = 0, lastSave = performance.now();
    const want = new Set(ids);
    books = books.map((b) => (want.has(b.id) && b.lookup !== "pending" ? { ...b, lookup: "pending" } : b));
    render();
    showProgress(`Finding titles & covers online… 0/${total}`, 0);

    async function worker() {
      while (queue.length && !job.cancelled) {
        const id = queue.shift();
        const book = bookById(id);
        if (!book) { done++; continue; }
        let match = null, failed = false;
        try {
          match = await S.findBestMatch(fetchJson, { title: book.title, author: book.author, isbn: book.isbn });
          consecutiveErrors = 0;
        } catch {
          failed = true; errors++;
          if (++consecutiveErrors >= 6) job.cancelled = true; // offline or blocked: stop hammering
        }
        const idx = bookIndex(id); // may have been edited or deleted meanwhile
        if (idx >= 0) books[idx] = applyMatch(books[idx], match, failed);
        done++;
        if (match) matched++;
        showProgress(`Finding titles & covers online… ${done.toLocaleString()}/${total.toLocaleString()}`, done / total);
        if (performance.now() - lastSave > 5000) { lastSave = performance.now(); save(); } else scheduleSave();
        scheduleRender(Math.max(800, importRenderDelay() / 2));
      }
    }
    await Promise.all([worker(), worker(), worker()]);
    clearPending(ids); // anything left after Stop
    currentJob = null;
    hideProgress();
    const unmatched = total - matched;
    if (errors && consecutiveErrors >= 6) toast("Online lookup stopped — check your internet connection, then use “Retry online lookup”.");
    else toast(`Found ${matched} of ${total} book${total === 1 ? "" : "s"} online.` + (unmatched ? ` ${unmatched} need${unmatched === 1 ? "s" : ""} review.` : ""));
  }

  function applyMatch(book, m, failed) {
    if (!m) return { ...book, lookup: failed ? "" : "unmatched" };
    const folderGenre = book.filePath ? S.parseFilename(book.filePath).genreHint : "";
    const online = S.classifyGenre(m.subjects);
    // Title/author read from the book file win when "Use the title and cover from the book file" is on.
    // A Russian (Cyrillic) title never gets replaced by a match in another script (a translation).
    const otherScript = L.scriptOf(book.title) === "cyrillic" && L.scriptOf(m.title) !== "cyrillic";
    // Online titles can carry the series: "Guards! Guards! (Discworld #8)".
    const sp = L.splitSeries(m.title || "");
    if (sp.series) m = { ...m, title: sp.title, series: m.series || sp.series, seriesIndex: m.seriesIndex ?? sp.index };
    const keepFile = (prefs.preferFileData && book.metaSource === "file") || otherScript || book.keepTitle;
    return L.normalizeBook({
      lookup: "matched",
      metaSource: keepFile ? book.metaSource || "file" : m.source,
      title: keepFile ? book.title : m.title || book.title,
      author: keepFile && book.author ? book.author : m.author || book.author,
      cover: book.hideCover ? "" : book.cover || m.cover,
      isbn: book.isbn || (otherScript ? "" : m.isbn),
      year: m.year || book.year,
      pages: isAudio(book) ? book.pages : book.pages || m.pages,
      description: book.description || (otherScript ? "" : m.description || ""),
      language: book.language || (otherScript ? "" : m.language || ""),
      series: book.series || m.series || "",
      seriesIndex: book.series ? book.seriesIndex : m.series ? m.seriesIndex : null,
      publisher: book.publisher || m.publisher,
      genre: folderGenre || (online.genre && (online.strong || !book.genre) ? online.genre : book.genre),
    }, book);
  }

  // ---------- Folder sidebar ----------
  /** The folder list shown in Settings → Folders. */
  function renderFolders() {
    const el = $("#folders");
    const unmatched = books.filter((b) => b.lookup === "unmatched").length;
    const counts = {};
    for (const b of books) if (b.folderId) counts[b.folderId] = (counts[b.folderId] || 0) + 1;
    el.innerHTML = `
      ${folders.length ? `<ul>${folders.map((f) => `
        <li class="folder-item" data-folder="${esc(f.id)}">
          <span class="folder-name" title="${esc(folderPath(f) || f.name)}">📁 ${esc(f.name)}${folderPath(f) ? `<small>${esc(folderPath(f))}</small>` : ""}${
            folderState[f.id] === "missing" ? `<em class="folder-warn">Not found on this PC${f.path && !folderPaths[f.id] ? "" : ""}</em>` :
            folderState[f.id] === "locked" ? `<em class="folder-warn">Needs your permission on this PC</em>` : ""}</span>
          ${desktop && folderState[f.id] === "missing" ? `<button type="button" class="btn primary" data-act="locate" title="Pick where this folder is on this PC">Locate…</button>` : ""}
          ${desktop && folderState[f.id] === "locked" ? `<button type="button" class="btn primary" data-act="grant">Allow access</button>` : ""}
          <span class="n">${counts[f.id] || 0} book${counts[f.id] === 1 ? "" : "s"}</span>
          <button type="button" class="btn" data-act="filter" title="Show only this folder's books">Show</button>
          <button type="button" class="btn" data-act="rescan" title="Look for new books in this folder">⟳ Rescan</button>
          <button type="button" class="btn danger" data-act="remove" title="Remove this folder's books from the library">Remove</button>
        </li>`).join("")}</ul>` : `<p class="hint-small">No folders yet. Add a folder of ebooks and the app will catalog everything in it.</p>`}
      <div class="folder-tools">
        <button type="button" class="btn primary" data-act="add">📁 Add folder…</button>
        ${unmatched ? `
          <button type="button" class="btn" data-act="unmatched">Show the ${unmatched} book${unmatched === 1 ? "" : "s"} not found online</button>
          <button type="button" class="btn" data-act="retry">Retry online lookup</button>` : ""}
      </div>`;
  }

  async function onFoldersClick(e) {
    const btn = e.target.closest("[data-act]");
    if (!btn) return;
    const li = btn.closest("[data-folder]");
    const folder = li && folders.find((f) => f.id === li.dataset.folder);
    switch (btn.dataset.act) {
      case "add": pickFolder(); break;
      case "filter":
        Object.assign(prefs, { folderId: folder.id, unmatched: false });
        savePrefs(); render();
        settingsDialog.close();
        break;
      case "rescan": rescanFolder(folder); break;
      case "remove": removeFolder(folder); break;
      case "unmatched":
        prefs.unmatched = true;
        savePrefs(); render();
        settingsDialog.close();
        break;
      case "locate": {
        const found = await desktop.locateFolder(folder.name).catch(() => null);
        if (!found) break;
        if (samePath(found, folder.path)) delete folderPaths[folder.id]; else folderPaths[folder.id] = found;
        saveFolderPaths();
        await checkFolderAccess({ prompt: false });
        render();
        break;
      }
      case "grant":
        grantAsked.delete(folderPath(folder));
        await desktop.grantFolders([folderPath(folder)]).catch(() => []);
        await checkFolderAccess({ prompt: false });
        break;
      case "retry": {
        if (currentJob) { toast("Please wait for the current import to finish."); break; }
        const ids = books.filter((b) => b.lookup === "unmatched").map((b) => b.id);
        importChain = importChain.then(() => runLookups(ids));
        break;
      }
    }
  }

  /** Look for new books in every folder (the main-screen button and File → Rescan All Folders). */
  async function rescanAllFolders() {
    if (!folders.length) { toast("No folders yet. Add one with 📁 Add folders."); return; }
    if (currentJob) { toast("Please wait for the current scan to finish."); return; }
    const sources = [], skipped = [];
    if (desktop) await checkFolderAccess();
    for (const f of folders) {
      if (desktop && folderPath(f)) {
        if (folderState[f.id] === "missing" || folderState[f.id] === "locked") skipped.push(f.name);
        else sources.push({ kind: "desktop", root: folderPath(f), name: f.name });
        continue;
      }
      const handle = await handleGet(f.id);
      if (handle && (await ensurePermission(handle))) sources.push({ kind: "handle", handle, name: f.name });
      else skipped.push(f.name);
    }
    if (sources.length) enqueueImport(sources, { skipped, removeMissing: true }); // the summary at the end names any skipped folders
    else toast(`Couldn't reach ${skipped.map((n) => `“${n}”`).join(", ")} right now.${desktop ? "" : " Re-add it with 📁 Add folders."}`, desktop ? { label: "Folders", run: () => openSettings("folders") } : null);
  }

  async function rescanFolder(folder) {
    if (desktop && folderPath(folder)) {
      enqueueImport([{ kind: "desktop", root: folderPath(folder), name: folder.name }]);
      return;
    }
    const handle = await handleGet(folder.id);
    if (handle && (await ensurePermission(handle))) {
      enqueueImport([{ kind: "handle", handle, name: folder.name }]);
    } else {
      toast(`Select “${folder.name}” again to look for new books.`);
      pickFolder();
    }
  }

  function removeFolder(folder) {
    const affected = books.filter((b) => b.folderId === folder.id);
    if (!confirm(`Remove “${folder.name}” and its ${affected.length} book${affected.length === 1 ? "" : "s"} from your library?\n\nFiles on your computer are not touched.`)) return;
    const backupBooks = books, backupFolders = folders;
    books = books.filter((b) => b.folderId !== folder.id);
    folders = folders.filter((f) => f.id !== folder.id);
    if (affected.some((b) => b.id === window.AudioPlayer.currentBookId())) window.AudioPlayer.close();
    cleanupRemoved(affected.map((b) => b.id));
    save();
    render();
    toast(`Removed “${folder.name}”`, {
      label: "Undo",
      run: () => { books = backupBooks; folders = backupFolders; save(); render(); },
    });
    setTimeout(() => {
      if (folders.some((f) => f.id === folder.id)) return; // undone
      handleDel(folder.id);
      if (desktop && folderPath(folder)) desktop.forgetFolder(folderPath(folder));
    }, 7000);
  }

  // ---------- Opening files ----------
  function desktopLocation(book, filePath = book.filePath) {
    const folder = desktop && folders.find((f) => f.id === book.folderId);
    if (!folder || !folderPath(folder) || !filePath || !filePath.startsWith(folder.name + "/")) return null;
    return { root: folderPath(folder), relPath: filePath.slice(folder.name.length + 1) };
  }

  /** Get a readable File-like object for a book's file (or one track of an audiobook), or null if it can't be reached now. */
  async function getBookFile(book, index = 0) {
    const filePath = bookPaths(book)[index] || book.filePath;
    const copy = localCopyAt(book, index);
    if (copy) {
      const size = await desktop.fileSize(copy.root, copy.relPath).catch(() => null);
      if (size != null) return new DesktopFile(copy.root, copy.relPath, size);
      delete downloads[book.id];
      saveDownloads();
    }
    return fileAtPath(book, filePath);
  }
  /** A file in the book's folder, by its library path ("Folder/sub/name.ext"). */
  async function fileAtPath(book, filePath) {
    const loc = desktopLocation(book, filePath);
    if (loc) {
      const size = await desktop.fileSize(loc.root, loc.relPath).catch(() => null);
      return size == null ? null : new DesktopFile(loc.root, loc.relPath, size);
    }
    const file = sessionFiles.get(filePath);
    if (file) return file;
    try {
      if (book.folderId) {
        const handle = await handleGet(book.folderId);
        if (handle && (await ensurePermission(handle))) return await fileInHandle(handle, filePath.split("/").slice(1));
      }
    } catch { /* moved or permission denied */ }
    return null;
  }
  async function fileInHandle(handle, parts) {
    parts = parts.slice();
    const name = parts.pop();
    let dir = handle;
    for (const p of parts) dir = await dir.getDirectoryHandle(p);
    return (await dir.getFileHandle(name)).getFile();
  }
  // Files next to a book that its index names (pages of a DjVu book kept as one file per page).
  const safeSibling = (name) => typeof name === "string" && name && !/^[\\/]|\\|(^|\/)\.\.(\/|$)/.test(name);
  const dirPart = (p) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/") + 1) : "");
  function bookResolver(book) {
    return (name) => (safeSibling(name) ? fileAtPath(book, dirPart(book.filePath) + name) : null);
  }
  function sourceResolver(src, relPath) {
    return async (name) => {
      if (!safeSibling(name)) return null;
      const rel = dirPart(relPath) + name;
      try {
        if (src.kind === "desktop") {
          const size = await desktop.fileSize(src.root, rel).catch(() => null);
          return size == null ? null : new DesktopFile(src.root, rel, size);
        }
        if (src.kind === "handle") return await fileInHandle(src.handle, rel.split("/"));
        if (src.kind === "files") { const f = src.files.find((x) => x.relPath === rel); return f ? f.file : null; }
      } catch { /* not there */ }
      return null;
    };
  }
  const FILE_UNREACHABLE = desktop
    ? "Can't reach this book right now. Is the network drive connected? To read books away from home, right-click them and choose ⬇ Download to this PC."
    : "Can't open this file now — it may have moved, or your browser needs the folder re-added (📁 Add folders).";

  /** Open the file in the system's default app (desktop) or the browser. */
  async function openBookFile(book) {
    const copy = localCopy(book);
    if (copy && (await desktop.fileSize(copy.root, copy.relPath).catch(() => null)) != null) {
      const err = await desktop.openFile(copy.root, copy.relPath);
      if (err) toast("Couldn't open the file: " + err);
      return;
    }
    const loc = desktopLocation(book);
    if (loc) {
      // Opens in the default app for the file type (your ebook reader / PDF viewer).
      const err = await desktop.openFile(loc.root, loc.relPath);
      if (err) toast("Couldn't open the file: " + err);
      return;
    }
    // Open the tab right away (inside the click) so pop-up blockers allow it.
    const win = book.format === "pdf" ? window.open("", "_blank") : null;
    const file = await getBookFile(book);
    if (!file) {
      if (win) win.close();
      toast(FILE_UNREACHABLE);
      return;
    }
    const url = URL.createObjectURL(file);
    if (win) win.location.href = url;
    else {
      const a = Object.assign(document.createElement("a"), { href: url, download: file.name });
      document.body.appendChild(a); a.click(); a.remove();
    }
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  /** Read a book in the built-in reader (audiobooks: listen in the player). */
  async function readBook(book) {
    if (!book || !book.filePath) return;
    if (isAudio(book)) { listen(book); return; }
    if (!window.BookReader.canRead(book.format)) { openBookFile(book); return; }
    const file = await getBookFile(book);
    if (!file) { toast(FILE_UNREACHABLE); return; }
    if (dialog.open) dialog.close();
    window.BookReader.open(book, file, {
      onClose: () => renderBooks(),
      onOpenExternal: desktopLocation(book) ? () => openBookFile(book) : null,
      resolveFile: bookResolver(book), // DjVu books kept as one file per page
    });
  }
  /** Open a book the way Settings → "When I open a book" says. */
  function openBook(book) {
    if (isAudio(book)) { if (prefs.openWith === "system") openBookFile(book); else listen(book); return; }
    if (prefs.openWith === "system" || !window.BookReader.canRead(book.format)) openBookFile(book);
    else readBook(book);
  }

  // ---------- Listening to audiobooks ----------
  /** A URL the player can stream one track from: bookmedia:// on the desktop (no size limit,
   * seeking reads only what's needed), a blob: URL of the picked file in the browser. */
  async function trackUrl(book, index) {
    const where = [localCopyAt(book, index), desktopLocation(book, bookPaths(book)[index])].filter(Boolean);
    for (const loc of where) {
      if ((await desktop.fileSize(loc.root, loc.relPath).catch(() => null)) != null) return desktop.mediaUrl(loc.root, loc.relPath);
    }
    if (desktop && where.length) return null;
    const file = await getBookFile(book, index);
    return file && !(file instanceof DesktopFile) ? URL.createObjectURL(file) : null;
  }
  async function listen(book, { fromStart = false } = {}) {
    if (!book || !book.filePath) return;
    if (fromStart) {
      if (window.AudioPlayer.currentBookId() === book.id) window.AudioPlayer.close();
      window.BookReader.forgetProgress(book.id);
    }
    if (window.AudioPlayer.currentBookId() === book.id) { window.AudioPlayer.open(book, []); return; }
    const first = await trackUrl(book, 0).catch(() => null);
    if (!first) { toast(FILE_UNREACHABLE); return; }
    if (first.startsWith("blob:")) URL.revokeObjectURL(first);
    if (dialog.open) dialog.close();
    const paths = bookPaths(book);
    const tracks = paths.map((p, i) => ({
      title: book.tracks[i] ? book.tracks[i].title : book.title,
      duration: book.tracks[i] ? book.tracks[i].duration : book.duration || 0,
      format: S.extOf(p),
      getUrl: () => trackUrl(book, i),
    }));
    const online = book.cover || (book.isbn ? `https://covers.openlibrary.org/b/isbn/${encodeURIComponent(book.isbn)}-M.jpg?default=false` : "");
    const cover = book.hideCover ? "" : (await loadCoverUrls([book.id]))[0] || online;
    let lastPercent = -1;
    await window.AudioPlayer.open(book, tracks, {
      cover,
      release: (url) => { if (url.startsWith("blob:")) URL.revokeObjectURL(url); },
      onOpenExternal: desktopLocation(book) || localCopy(book) ? () => openBookFile(book) : null,
      onShowBook: () => {
        const b = bookById(book.id);
        if (!b) return;
        const card = document.querySelector(`.book[data-id="${CSS.escape(b.id)}"]`);
        if (card) { card.scrollIntoView({ block: "center", behavior: "smooth" }); card.focus({ preventScroll: true }); }
        else openDialog(b);
      },
      onProgress: (percent) => { if (percent !== lastPercent) { lastPercent = percent; scheduleRender(); } },
      onDurations: (durations) => {
        const idx = bookIndex(book.id);
        if (idx < 0) return;
        const b = books[idx];
        const total = durations.reduce((a, d) => a + d, 0);
        const patch = { duration: Math.round(total) };
        if (b.tracks.length === durations.length) patch.tracks = b.tracks.map((t, i) => ({ ...t, duration: durations[i] }));
        if (Math.abs((b.duration || 0) - total) > 2) { books[idx] = L.normalizeBook(patch, b); scheduleSave(); scheduleRender(); }
      },
      onFinished: () => {
        const idx = bookIndex(book.id);
        if (idx < 0 || books[idx].status === "read") return;
        const before = books[idx].status;
        books[idx] = L.normalizeBook({ status: "read" }, books[idx]);
        save();
        render();
        toast(`Finished “${book.title}” — marked as listened.`, {
          label: "Undo",
          run: () => { const j = bookIndex(book.id); if (j >= 0) { books[j] = L.normalizeBook({ status: before }, books[j]); save(); render(); } },
        });
      },
      onClose: () => scheduleRender(),
    });
    scheduleRender();
  }

  // ---------- Read titles & covers from book files (for books already in the library) ----------
  function enqueueRefresh() {
    if (currentJob) { toast("Please wait for the current import to finish."); return; }
    importChain = importChain.then(refreshFromFiles).catch((err) => { toast("Stopped: " + err.message); hideProgress(); currentJob = null; });
  }
  async function refreshFromFiles() {
    const list = books.filter((b) => b.filePath);
    if (!list.length) { toast("No books from folders yet — add a folder first."); return; }
    const job = (currentJob = { cancelled: false });
    let done = 0, changed = 0, covers = 0, missing = 0, lastShown = 0, lastSave = performance.now();
    showProgress(`Reading titles & covers from book files… 0/${list.length.toLocaleString()}`, 0);
    // Several files at a time (the desktop app reads them on every CPU core).
    await eachLimit(list, importLanes, async (b) => {
      if (job.cancelled) return;
      const file = await getBookFile(b).catch(() => null);
      done++;
      if (performance.now() - lastShown > 200) {
        lastShown = performance.now();
        showProgress(`Reading titles & covers from book files… ${done.toLocaleString()}/${list.length.toLocaleString()}`, done / list.length);
      }
      if (!file) { missing++; return; }
      const meta = await readBookFile(file, b.filePath, bookResolver(b)).catch(() => null);
      const idx = bookIndex(b.id);
      if (!meta || idx < 0) return;
      const cur = books[idx];
      const patch = {};
      if (isAudio(cur)) {
        // A book of many tracks: the first track's tags describe the album, not the whole book's title.
        if (!cur.narrator && meta.narrator) patch.narrator = meta.narrator;
        if (cur.tracks.length <= 1) {
          if (meta.duration && !cur.duration) patch.duration = meta.duration;
          if (meta.chapters && meta.chapters.length > 1 && !cur.chapters.length) patch.chapters = meta.chapters;
        } else meta.fromFile = false;
      }
      if (meta.fromFile && prefs.preferFileData && !cur.keepTitle && prefs.titleSource !== "filename") {
        if (meta.title !== cur.title) patch.title = meta.title;
        if (meta.author && meta.author !== cur.author) patch.author = meta.author;
        patch.metaSource = "file";
      }
      for (const k of ["isbn", "year", "publisher", "pages", "language", "description"]) if (!cur[k] && meta[k]) patch[k] = meta[k];
      if (!cur.series && meta.series) Object.assign(patch, { series: meta.series, seriesIndex: meta.seriesIndex ?? null });
      if (Object.keys(patch).some((k) => k !== "metaSource")) changed++;
      if (Object.keys(patch).length) books[idx] = L.normalizeBook(patch, cur);
      if (meta.coverImage && !cur.hideCover && !cur.customCover && (await storeCover(b.id, meta.coverImage))) covers++;
      if (performance.now() - lastSave > 5000) { lastSave = performance.now(); save(); }
      scheduleRender(importRenderDelay());
    });
    currentJob = null;
    await flushCovers();
    save();
    render();
    hideProgress();
    toast(`Checked ${done} book file${done === 1 ? "" : "s"}: ${changed} updated, ${covers} cover${covers === 1 ? "" : "s"} found.` +
      (missing ? ` ${missing} file${missing === 1 ? "" : "s"} couldn't be opened.` : ""));
  }

  // ---------- Settings ----------
  const settingsDialog = $("#settings-dialog");
  const settingsForm = $("#settings-form");
  function openSettings(section) {
    const f = settingsForm.elements;
    const rs = window.BookReader.getSettings();
    f.theme.value = prefs.theme;
    f.preferFileData.checked = !!prefs.preferFileData;
    f.titleSource.value = prefs.titleSource === "filename" ? "filename" : "file";
    f.autoLookup.checked = !!prefs.autoLookup;
    f.openWith.value = prefs.openWith;
    f.readerTheme.value = rs.theme;
    f.readerFont.value = rs.font;
    const sizes = Array.from(f.readerFontSize.options).map((o) => Number(o.value));
    f.readerFontSize.value = String(sizes.reduce((a, b) => (Math.abs(b - rs.fontSize) < Math.abs(a - rs.fontSize) ? b : a)));
    renderFolders();
    renderSyncSettings();
    renderAiSettings();
    if (!settingsDialog.open) settingsDialog.showModal();
    const target = section && document.getElementById("settings-" + section);
    if (target) target.scrollIntoView({ block: "start" });
    else settingsDialog.querySelector(".dialog-body").scrollTop = 0;
  }
  /** Settings → Book titles come from. Switching to file names offers to rename the books already there. */
  function setTitleSource(value) {
    const was = prefs.titleSource;
    prefs.titleSource = value;
    savePrefs();
    render();
    if (value === "filename" && was !== "filename" && books.some((b) => b.filePath)) {
      setTimeout(() => {
        const withFiles = books.filter((b) => b.filePath).map((b) => b.id);
        if (confirm(`New books will take their titles from their file names.\n\nAlso change the ${withFiles.length} book${withFiles.length === 1 ? "" : "s"} already in your library?`)) {
          titlesFromNames(withFiles, { ask: false });
        }
      }, 50);
    }
  }
  function onSettingsChange() {
    const f = settingsForm.elements;
    if ((f.titleSource.value === "filename" ? "filename" : "file") !== (prefs.titleSource === "filename" ? "filename" : "file")) setTitleSource(f.titleSource.value);
    Object.assign(prefs, {
      theme: f.theme.value,
      preferFileData: f.preferFileData.checked,
      autoLookup: f.autoLookup.checked,
      openWith: f.openWith.value,
    });
    savePrefs();
    window.BookReader.setSettings({ theme: f.readerTheme.value, font: f.readerFont.value, fontSize: Number(f.readerFontSize.value) });
    render();
  }

  // ---------- Cloud sync (library file in a Google Drive folder) ----------
  // The library (books, folders, deletions, reading positions, "not duplicates") is merged with
  // the copy in the sync folder and written back. Google Drive for desktop syncs that file
  // between PCs. Covers travel as separate JPEGs in the same folder.
  const SYNC_POLL_MS = 20000;
  const ipcMessage = (err) => String((err && err.message) || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");

  function scheduleSync(delay = 1500) {
    if (!sync.enabled) return;
    clearTimeout(sync.timer);
    sync.timer = setTimeout(() => syncNow(), delay);
  }
  function snapshot() {
    return { books, folders, deleted, progress: window.BookReader.exportProgress(), notDuplicates: ignoredDupes() };
  }
  function applyMerged(m) {
    const folderKey = () => folders.map((f) => f.id + "=" + (f.path || "")).sort().join("|");
    const before = folderKey();
    // Books that didn't change keep their object, so only the changed ones are written to disk.
    const mine = new Map(books.map((b) => [b.id, b]));
    books = m.books.map((b) => {
      const cur = mine.get(b.id);
      return cur && cur.updatedAt === b.updatedAt && JSON.stringify(cur) === JSON.stringify(b) ? cur : b;
    });
    folders = m.folders;
    deleted = m.deleted;
    window.BookReader.importProgress(m.progress);
    storageSet(IGNORED_DUPES_KEY, JSON.stringify(m.notDuplicates || []));
    knownIds = new Set([...books.map((b) => b.id), ...folders.map((f) => "folder:" + f.id)]);
    saveLocal();
    render();
    if (dupDialog.open) renderDuplicates();
    if (folderKey() !== before) checkFolderAccess();
  }

  async function syncNow({ quiet = true } = {}) {
    if (!sync.enabled) return;
    if (sync.busy) { sync.again = true; return; }
    sync.busy = true;
    setSyncStatus("syncing");
    try {
      const remote = await desktop.syncRead();
      let remoteData = null;
      if (remote) {
        remoteData = safeParse(remote.text);
        if (!remoteData || !Array.isArray(remoteData.books)) throw new Error("The library file in the sync folder is damaged, so it was left untouched.");
      }
      const local = snapshot();
      const merged = L.mergeLibraries(local, remoteData || {});
      const mergedPrint = L.libraryFingerprint(merged);
      if (mergedPrint !== L.libraryFingerprint(local)) applyMerged(merged);
      if (!remoteData || mergedPrint !== L.libraryFingerprint(remoteData)) {
        const out = { format: "book-organizer-library", version: 3, savedAt: new Date().toISOString(), savedBy: syncCfg.computer, ...merged };
        const res = await desktop.syncWrite(JSON.stringify(out));
        Object.assign(sync, { lastMtime: res.mtimeMs, savedBy: out.savedBy, savedAt: out.savedAt });
      } else {
        Object.assign(sync, { lastMtime: remote.mtimeMs, savedBy: remoteData.savedBy || "", savedAt: remoteData.savedAt || "" });
      }
      await pullCovers();
      sync.lastSyncAt = new Date();
      setSyncStatus("ok");
      if (!quiet) toast("Library synced.");
    } catch (err) {
      setSyncStatus("error", ipcMessage(err));
      if (!quiet) toast("Sync failed: " + ipcMessage(err));
    } finally {
      sync.busy = false;
      if (sync.again) { sync.again = false; scheduleSync(300); }
    }
  }

  async function pollSync() {
    if (!sync.enabled || sync.busy) return;
    try {
      const st = await desktop.syncStat();
      if (!st || st.missing || st.mtimeMs !== sync.lastMtime || sync.status === "error") syncNow();
    } catch (err) {
      setSyncStatus("error", ipcMessage(err));
    }
  }
  function startPolling() {
    clearInterval(sync.poll);
    sync.poll = setInterval(pollSync, SYNC_POLL_MS);
  }

  /** Bring down covers changed on other PCs (and drop ones they removed). */
  async function pullCovers() {
    let changed = false;
    for (const b of books) {
      if (b.coverStamp) {
        if (coverSeen[b.id] === b.coverStamp) continue;
        const bytes = await desktop.syncReadCover(b.id).catch(() => null);
        if (!bytes) continue; // not synced to this PC yet: try again next time
        const jpeg = new Uint8Array(bytes).slice().buffer; // stored as bytes, like covers made here
        unqueueCover(b.id);
        try { await coverSet(b.id, jpeg); } catch { continue; }
        const old = coverUrls.get(b.id);
        if (old) { URL.revokeObjectURL(old); coverUrls.delete(b.id); }
        coverIds.add(b.id);
        coverSeen[b.id] = b.coverStamp;
        changed = true;
      } else if (coverSeen[b.id]) {
        dropCover(b.id);
        delete coverSeen[b.id];
        changed = true;
      }
    }
    if (changed) { saveCoverSeen(); render(); }
  }

  /** A cover picture changed on this PC: record it on the book and share the picture. */
  function stampCover(id, thumb) {
    const idx = bookIndex(id);
    if (idx < 0) return;
    const stamp = thumb ? new Date().toISOString() : "";
    books[idx] = L.normalizeBook({ coverStamp: stamp }, books[idx]);
    if (stamp) coverSeen[id] = stamp; else delete coverSeen[id];
    saveCoverSeen();
    if (sync.enabled) {
      const job = thumb ? coverBytesOf(thumb).then((bytes) => desktop.syncWriteCover(id, bytes)) : desktop.syncDeleteCover(id);
      job.catch(() => {});
    }
  }
  /** When sync is turned on: share every cover picture this PC has (covers made earlier weren't uploaded). */
  async function pushAllCovers() {
    for (const b of books.slice()) {
      if (!coverIds.has(b.id) || b.hideCover) continue;
      const blob = coverWaiting.get(b.id) || await idbRequest("readonly", (st) => st.get(b.id), "covers").catch(() => null);
      if (!blob) continue;
      if (!b.coverStamp) stampCover(b.id, blob); // stamps the book and uploads
      else await desktop.syncWriteCover(b.id, await coverBytesOf(blob)).catch(() => {});
    }
    saveLocal();
  }

  function setSyncStatus(status, message = "") {
    sync.status = status;
    sync.message = message;
    renderSyncIndicator();
    if (settingsDialog.open) renderSyncSettings();
  }
  function renderSyncIndicator() {
    const el = $("#sync-indicator");
    if (!el) return;
    el.hidden = !sync.enabled;
    const map = { ok: ["☁ Synced", "ok"], syncing: ["☁ Syncing…", "busy"], error: ["☁ Offline", "error"] };
    const [text, cls] = map[sync.status] || ["☁ Sync", ""];
    el.textContent = text;
    el.className = "sync-indicator " + cls;
    el.title = sync.status === "error" ? sync.message + " — changes are kept on this PC and synced when the folder is back." :
      sync.lastSyncAt ? `Synced at ${sync.lastSyncAt.toLocaleTimeString()}${sync.savedBy ? ` · last saved on ${sync.savedBy}` : ""}` : "Cloud sync";
  }

  function renderSyncSettings() {
    const el = $("#sync-settings");
    if (!el || !desktop) return;
    const time = sync.lastSyncAt ? sync.lastSyncAt.toLocaleTimeString() : "";
    const state = !sync.enabled ? "" :
      sync.status === "error" ? `<p class="sync-state error"><strong>☁ Not synced right now.</strong> ${esc(sync.message)} Your changes are kept on this PC and synced automatically when the folder is available again.</p>` :
      sync.status === "syncing" ? `<p class="sync-state busy"><strong>☁ Syncing…</strong></p>` :
      `<p class="sync-state ok"><strong>☁ Synced${time ? " at " + esc(time) : ""}.</strong>${sync.savedBy ? ` Last saved on ${esc(sync.savedBy)}.` : ""}</p>`;
    const nDownloads = Object.keys(downloads).length;
    el.innerHTML = (sync.enabled ? `
      ${state}
      <p class="hint-small">Library file: <code>${esc(syncCfg.libraryFile)}</code></p>
      <div class="settings-buttons">
        <button type="button" class="btn" data-sync="now">Sync now</button>
        <button type="button" class="btn" data-sync="open">Open sync folder</button>
        <button type="button" class="btn" data-sync="choose">Change folder…</button>
        <button type="button" class="btn danger" data-sync="stop">Stop syncing</button>
      </div>` : `
      <p class="sync-intro">Use the same library on several PCs by keeping it in a folder on <strong>Google Drive</strong>.
        Install <strong>Google Drive for desktop</strong>, then choose a folder inside it, for example <code>G:\\My Drive\\Book Organizer</code>.
        Choose the same folder in Book Organizer on each PC. (OneDrive and Dropbox folders work too.)</p>
      <div class="settings-buttons"><button type="button" class="btn primary" data-sync="choose">☁ Choose sync folder…</button></div>`) + `
      <p class="hint-small">Your book files stay where they are, e.g. on your network drive. Tip: add that folder by its network path (like <code>\\\\NAS\\Books</code>) so every PC finds it, even if they use different drive letters.</p>
      <div class="download-settings">
        <strong>Downloads on this PC</strong>
        <p class="hint-small">Right-click a book → <strong>⬇ Download to this PC</strong> copies it here, so it opens even when the network drive isn't reachable:<br /><code>${esc(syncCfg.downloadDir)}</code> · ${nDownloads} book${nDownloads === 1 ? "" : "s"} downloaded</p>
        <div class="settings-buttons">
          <button type="button" class="btn" data-sync="dl-open">Open download folder</button>
          <button type="button" class="btn" data-sync="dl-change">Change…</button>
        </div>
      </div>`;
  }

  async function onSyncSettingsClick(e) {
    const btn = e.target.closest("[data-sync]");
    if (!btn || !desktop) return;
    switch (btn.dataset.sync) {
      case "choose": await chooseSyncFolder(); break;
      case "now": await syncNow({ quiet: false }); break;
      case "open": desktop.syncOpenFolder(); break;
      case "stop": await stopSync(); break;
      case "dl-open": desktop.openDownloadDir(); break;
      case "dl-change": {
        const dir = await desktop.chooseDownloadDir();
        if (dir) { syncCfg = await desktop.syncConfig(); renderSyncSettings(); }
        break;
      }
    }
  }

  async function chooseSyncFolder() {
    const pick = await desktop.syncChooseFolder().catch((err) => { toast(ipcMessage(err)); return null; });
    if (!pick) return;
    let msg = `Keep your library in this folder?\n\n${pick.folder}\n\n`;
    msg += pick.existing
      ? `This folder already has a Book Organizer library (${pick.existing.books} books${pick.existing.savedBy ? `, last saved on ${pick.existing.savedBy}` : ""}). It will be combined with the ${books.length} books on this PC. Nothing is lost.`
      : `Your ${books.length} books will be saved there. Choose the same folder in Book Organizer on your other PCs to share the library.`;
    if (!pick.looksLikeCloud) msg += `\n\nNote: this doesn't look like a Google Drive folder. Other PCs only see the library if the folder is synced (e.g. inside G:\\My Drive).`;
    if (!confirm(msg)) return;
    try {
      await desktop.syncEnable();
      syncCfg = await desktop.syncConfig();
      Object.assign(sync, { enabled: true, lastMtime: 0, status: "syncing" });
      renderSyncSettings();
      await syncNow();
      await pushAllCovers();
      await syncNow();
      startPolling();
      if (sync.status === "ok") toast(pick.existing ? "Library combined and synced." : "Library saved to the sync folder.");
    } catch (err) {
      toast("Couldn't turn on sync: " + ipcMessage(err));
    }
    renderSyncSettings();
  }

  async function stopSync() {
    if (!confirm("Stop syncing on this PC?\n\nYour library stays on this PC and in the sync folder; changes just won't be shared any more.")) return;
    await desktop.syncDisable();
    clearInterval(sync.poll);
    clearTimeout(sync.timer);
    Object.assign(sync, { enabled: false, status: "off", message: "" });
    syncCfg = await desktop.syncConfig();
    renderSyncIndicator();
    renderSyncSettings();
    toast("Cloud sync is off on this PC.");
  }

  // ---------- Folders from a synced library on this PC ----------
  const folderState = {}; // folder id -> "ok" | "missing" | "locked"
  const grantAsked = new Set();
  const missingWarned = new Set();
  async function checkFolderAccess({ prompt = true } = {}) {
    if (!desktop || !folders.length) return;
    const list = folders.filter((f) => folderPath(f));
    const status = await desktop.folderStatus(list.map(folderPath)).catch(() => []);
    const locked = [];
    list.forEach((f, i) => {
      const s = status[i] || {};
      folderState[f.id] = !s.exists ? "missing" : s.granted ? "ok" : "locked";
      if (folderState[f.id] === "locked" && !grantAsked.has(folderPath(f))) locked.push(folderPath(f));
    });
    if (prompt && locked.length) {
      locked.forEach((p) => grantAsked.add(p));
      const granted = await desktop.grantFolders(locked).catch(() => []);
      for (const f of list) if (granted.includes(folderPath(f))) folderState[f.id] = "ok";
    }
    const missing = list.filter((f) => folderState[f.id] === "missing" && !missingWarned.has(f.id));
    if (prompt && missing.length) {
      missing.forEach((f) => missingWarned.add(f.id));
      toast(`${missing.length === 1 ? `The folder “${missing[0].name}” isn't` : `${missing.length} folders aren't`} reachable from this PC. Settings → Folders lets you locate ${missing.length === 1 ? "it" : "them"}.`, { label: "Open", run: () => openSettings("folders") });
    }
    if (settingsDialog.open) renderFolders();
  }

  // ---------- Download a book to this PC ----------
  const activeDownloads = new Map(); // book id -> title
  async function downloadBook(book) {
    const loc = desktopLocation(book);
    if (!loc) { toast("This book has no file to download."); return; }
    const existing = localCopy(book);
    if (existing && (await desktop.fileSize(existing.root, existing.relPath).catch(() => null)) != null) {
      toast(`“${book.title}” is already on this PC.`, { label: "Show", run: () => desktop.showInFolder(existing.root, existing.relPath) });
      return;
    }
    if (activeDownloads.has(book.id)) return;
    const size = await desktop.fileSize(loc.root, loc.relPath).catch(() => null);
    if (size == null) { toast(`Can't reach “${book.title}” right now. Is the network drive connected?`); return; }
    activeDownloads.set(book.id, book.title);
    showProgress(`Downloading “${book.title}”…`, 0);
    $("#progress-cancel").hidden = true;
    try {
      const paths = bookPaths(book);
      const rels = paths.map((p) => desktopLocation(book, p)).filter(Boolean).map((l) => l.relPath);
      const res = await desktop.downloadBook(loc.root, paths.length > 1 ? rels : loc.relPath, book.id);
      downloads[book.id] = res.files ? { root: res.root, relPath: res.relPath, folder: res.folder, files: res.files } : { root: res.root, relPath: res.relPath };
      saveDownloads();
      toast(`“${book.title}” is now on this PC.`, { label: "Show", run: () => desktop.showInFolder(res.root, res.relPath) });
    } catch (err) {
      toast(ipcMessage(err));
    } finally {
      activeDownloads.delete(book.id);
      if (!activeDownloads.size && !currentJob) hideProgress();
      render();
    }
  }
  async function removeDownload(book) {
    const copy = localCopy(book);
    if (!copy) return;
    if (window.AudioPlayer.currentBookId() === book.id) window.AudioPlayer.close();
    const err = copy.root === syncCfg.downloadDir ? await desktop.removeDownload(copy.relPath, copy.folder || "") : "";
    delete downloads[book.id];
    saveDownloads();
    render();
    toast(err ? `Removed from the list (the file couldn't be moved: ${err}).` : `The downloaded copy of “${book.title}” was moved to the Recycle Bin. The book is still on your network drive.`);
  }

  // ---------- AI assistant (desktop app) ----------
  // The provider, model and API key are managed in the main process (electron/ai.js); this page
  // only sees the status and the validated suggestions.
  const aiDialog = $("#ai-dialog");
  const AI_BATCH = 25;
  let aiState = null;
  const aiModelLists = {};
  let aiPreset = {};
  let aiRun = null;

  async function refreshAiStatus() {
    if (!desktop) return null;
    aiState = await desktop.aiStatus().catch(() => null);
    return aiState;
  }
  const aiProvider = () => aiState && aiState.providers.find((p) => p.id === aiState.provider);
  const aiConnected = () => { const p = aiProvider(); return !!(p && p.hasKey && aiState.model); };

  async function renderAiSettings(message) {
    const el = $("#ai-settings");
    if (!el || !desktop) return;
    if (!aiState) await refreshAiStatus();
    if (!aiState) return;
    const p = aiProvider();
    const listed = aiModelLists[p.id] || [];
    const options = listed.length ? listed : aiState.model ? [{ id: aiState.model, name: aiState.model }] : [];
    const line = message ? message : aiConnected() ? { type: "ok", text: `Ready: ${p.name} · ${aiState.model}` } : { type: "", text: "Not connected yet." };
    el.innerHTML = `
      <p class="sync-intro">Let an AI model suggest genres, tags (such as series) and corrected titles for your books. Choose a provider and connect it with your own account. You review every suggestion before anything changes.</p>
      <label>Provider
        <select id="ai-provider">${aiState.providers.map((x) => `<option value="${x.id}"${x.id === p.id ? " selected" : ""}>${esc(x.name)}</option>`).join("")}</select>
      </label>
      ${p.needsKey ? `
        <div class="ai-key-row">
          <label class="grow"><span>API key ${p.hasKey ? `<small>saved (…${esc(p.keyHint)})</small>` : ""}</span>
            <input type="password" id="ai-key" autocomplete="off" spellcheck="false" placeholder="${p.hasKey ? "Paste a new key to replace it" : "Paste your API key here"}" />
          </label>
          <button type="button" class="btn" data-ai="save-key">Save key</button>
        </div>
        <div class="settings-buttons">
          <button type="button" class="btn link" data-ai="get-key">Get an API key from ${esc(p.name.replace(/ \(.*\)$/, ""))} ↗</button>
          ${p.hasKey ? `<button type="button" class="btn link danger" data-ai="clear-key">Remove key</button>` : ""}
        </div>` : `
        <label>Ollama address <input type="text" id="ai-ollama-url" value="${esc(aiState.ollamaUrl)}" spellcheck="false" /></label>
        <p class="hint-small">Install Ollama, then download a model in it (for example with <code>ollama pull</code> and a model name). Your book details never leave your PC.</p>
        <div class="settings-buttons"><button type="button" class="btn link" data-ai="get-key">Download Ollama ↗</button></div>`}
      <div class="ai-key-row">
        <label class="grow">Model
          <select id="ai-model"${options.length ? "" : " disabled"}>${options.length
            ? options.map((m) => `<option value="${esc(m.id)}"${m.id === aiState.model ? " selected" : ""}>${esc(m.name)}${m.name !== m.id ? ` (${esc(m.id)})` : ""}</option>`).join("")
            : `<option>Connect first to see the models</option>`}</select>
        </label>
        <button type="button" class="btn" data-ai="models"${p.hasKey ? "" : " disabled"}>⟳ Load models</button>
      </div>
      <div class="settings-buttons"><button type="button" class="btn primary" data-ai="test"${p.hasKey ? "" : " disabled"}>Test connection</button></div>
      <p class="ai-status ${line.type}" id="ai-status-line" aria-live="polite">${esc(line.text)}</p>
      <p class="hint-small">When you run an AI sort, the title, author, year, file name, genre and tags of the chosen books are sent to ${esc(p.name.replace(/ \(.*\)$/, ""))}${p.id === "ollama" ? " on your PC" : ""}.${p.needsKey ? " Usage is billed to your account with the provider." : ""}${aiState.encrypted && p.needsKey ? " Your API key is stored encrypted by Windows and is only used by Book Organizer." : ""}</p>`;
  }

  async function loadAiModels(provider, { quiet = false } = {}) {
    const res = await desktop.aiModels(provider);
    if (!res.ok) { await renderAiSettings({ type: "error", text: res.error }); return false; }
    aiModelLists[provider] = res.models;
    aiState = res.status;
    await renderAiSettings(quiet ? null : { type: "ok", text: `${res.models.length} model${res.models.length === 1 ? "" : "s"} available.${aiState.model ? ` Using ${aiState.model}.` : ""}` });
    return true;
  }

  async function onAiSettingsClick(e) {
    const btn = e.target.closest("[data-ai]");
    if (!btn || !desktop) return;
    const p = aiProvider();
    switch (btn.dataset.ai) {
      case "save-key": {
        const input = $("#ai-key");
        const res = await desktop.aiSetKey(p.id, input.value);
        input.value = "";
        if (!res.ok) { await renderAiSettings({ type: "error", text: res.error }); break; }
        aiState = res.status;
        await renderAiSettings({ type: "", text: "Key saved. Checking it…" });
        if (await loadAiModels(p.id, { quiet: true })) await renderAiSettings({ type: "ok", text: `Connected to ${p.name}. Using ${aiState.model || "—"}.` });
        break;
      }
      case "clear-key":
        if (!confirm(`Remove your ${p.name} API key from this PC?`)) break;
        aiState = await desktop.aiClearKey(p.id);
        delete aiModelLists[p.id];
        await renderAiSettings();
        break;
      case "get-key": desktop.aiOpenKeyPage(p.id); break;
      case "models": await loadAiModels(p.id); break;
      case "test": {
        await renderAiSettings({ type: "", text: "Testing the connection…" });
        const res = await desktop.aiTest();
        await renderAiSettings(res.ok ? { type: "ok", text: res.message } : { type: "error", text: res.error });
        break;
      }
    }
  }
  async function onAiSettingsChange(e) {
    if (!desktop) return;
    if (e.target.id === "ai-provider") {
      aiState = await desktop.aiSet({ provider: e.target.value });
      await renderAiSettings();
      if (aiProvider().hasKey && !aiModelLists[aiState.provider]) loadAiModels(aiState.provider, { quiet: true });
    } else if (e.target.id === "ai-model") {
      aiState = await desktop.aiSet({ model: e.target.value });
      await renderAiSettings();
    } else if (e.target.id === "ai-ollama-url") {
      aiState = await desktop.aiSet({ ollamaUrl: e.target.value });
      delete aiModelLists.ollama;
      await renderAiSettings();
    }
  }

  // ---- The AI sort window: choose → progress → review → apply ----
  async function openAiDialog(preset = {}) {
    if (!desktop) return;
    if (window.BookReader.isOpen()) window.BookReader.close();
    await refreshAiStatus();
    aiPreset = preset;
    aiRun = null;
    renderAiSetup();
    if (!aiDialog.open) aiDialog.showModal();
  }
  function aiScopes() {
    const visible = L.filterBooks(books, currentFilters());
    const scopes = [];
    const picked = (aiPreset.ids || []).filter((id) => hasBook(id));
    if (picked.length) {
      const one = picked.length === 1 && bookById(picked[0]);
      scopes.push({ id: "picked", label: one ? `“${one.title}”` : `The ${picked.length} chosen books`, ids: picked });
    }
    scopes.push({ id: "nogenre", label: "Books without a genre", ids: books.filter((b) => !b.genre).map((b) => b.id) });
    if (visible.length !== books.length) scopes.push({ id: "visible", label: "Books shown now (current search and filters)", ids: visible.map((b) => b.id) });
    scopes.push({ id: "all", label: "All books", ids: books.map((b) => b.id) });
    return scopes;
  }
  function renderAiSetup() {
    const body = $("#ai-body"), foot = $("#ai-foot");
    if (!aiConnected()) {
      body.innerHTML = `<div class="dup-empty"><h3>Connect an AI first</h3><p>Choose a provider and a model in Settings → AI assistant: Claude, OpenAI or Gemini with your own API key, or Ollama for free on your own PC.</p></div>`;
      foot.innerHTML = `<span class="spacer"></span><button type="button" class="btn" data-close-ai>Cancel</button><button type="button" class="btn primary" data-ai-run="settings">Open AI settings</button>`;
      return;
    }
    const p = aiProvider();
    const scopes = aiScopes();
    const first = scopes.find((s) => s.ids.length) || scopes[0];
    body.innerHTML = `
      <p class="hint">Using <strong>${esc(p.name)}</strong> · ${esc(aiState.model)} — <button type="button" class="btn link" data-ai-run="settings">change</button></p>
      <fieldset class="ai-fieldset"><legend>Which books?</legend>
        ${scopes.map((s) => `<label class="check"><input type="radio" name="ai-scope" value="${s.id}"${s === first ? " checked" : ""}${s.ids.length ? "" : " disabled"} /> ${esc(s.label)} <small>(${s.ids.length})</small></label>`).join("")}
      </fieldset>
      <fieldset class="ai-fieldset"><legend>What should the AI suggest?</legend>
        <label class="check"><input type="checkbox" name="ai-genre" checked /> A genre for each book</label>
        <label class="check"><input type="checkbox" name="ai-new-genres" /> Allow new genres beyond the standard list</label>
        <label class="check"><input type="checkbox" name="ai-tags" checked /> Tags such as the series, sub-genre or audience</label>
        <label class="check"><input type="checkbox" name="ai-fix" /> Correct titles and authors that look wrong (e.g. taken from messy file names)</label>
      </fieldset>
      <p class="hint-small">Nothing changes until you review and apply the suggestions.${p.needsKey ? " The provider bills your account for the requests." : ""}</p>`;
    foot.innerHTML = `<span class="spacer"></span><button type="button" class="btn" data-close-ai>Cancel</button><button type="button" class="btn primary" data-ai-run="start">✨ Get suggestions</button>`;
  }

  function renderAiProgress() {
    const total = aiRun.ids.length;
    $("#ai-body").innerHTML = `
      <div class="ai-progress">
        <strong>Asking ${esc(aiProvider().name)}… ${aiRun.done} of ${total} book${total === 1 ? "" : "s"}</strong>
        <div class="progress-bar"><i style="width:${Math.round((aiRun.done / total) * 100)}%"></i></div>
        <span class="hint-small">${aiRun.suggestions.size} suggestion${aiRun.suggestions.size === 1 ? "" : "s"} so far.</span>
      </div>`;
    $("#ai-foot").innerHTML = `<span class="spacer"></span><button type="button" class="btn" data-ai-run="stop">Stop</button>`;
  }

  async function startAiSort() {
    const field = (name) => aiDialog.querySelector(`[name="${name}"]`);
    const checked = aiDialog.querySelector("[name=ai-scope]:checked");
    const scope = aiScopes().find((s) => checked && s.id === checked.value);
    const tasks = { genre: field("ai-genre").checked, tags: field("ai-tags").checked, fix: field("ai-fix").checked };
    if (!tasks.genre && !tasks.tags && !tasks.fix) { toast("Choose at least one thing for the AI to suggest."); return; }
    if (!scope || !scope.ids.length) return;
    const allowNewGenres = field("ai-new-genres").checked;
    const genres = Array.from(new Set([...S.ALL_GENRES, ...L.uniqueValues(books, "genre")]));
    const run = (aiRun = { tasks, allowNewGenres, ids: scope.ids.slice(), suggestions: new Map(), done: 0, failed: 0, error: "", cancelled: false });
    renderAiProgress();
    for (let i = 0; i < run.ids.length; i += AI_BATCH) {
      if (run.cancelled) break;
      const chunk = run.ids.slice(i, i + AI_BATCH).map((id) => bookById(id)).filter(Boolean);
      const res = await desktop.aiSort({
        books: chunk.map((b) => ({ id: b.id, title: b.title, author: b.author, year: b.year, file: b.filePath ? b.filePath.split("/").pop() : "", genre: b.genre, tags: b.tags })),
        tasks, genres, allowNewGenres,
      });
      if (aiRun !== run) return; // the window was closed or restarted
      if (res.ok) for (const s of res.suggestions) run.suggestions.set(s.id, s);
      else {
        run.failed += chunk.length;
        run.error = res.error;
        if (!run.suggestions.size) break; // e.g. a wrong key: no point sending the rest
      }
      run.done += chunk.length;
      if (!run.cancelled) renderAiProgress();
    }
    if (aiRun === run) renderAiReview();
  }

  function aiChanges(run) {
    const rows = [];
    for (const [id, s] of run.suggestions) {
      const b = bookById(id);
      if (!b) continue;
      const change = {};
      if (run.tasks.genre && s.genre && s.genre !== b.genre) change.genre = s.genre;
      if (run.tasks.tags) {
        const add = s.tags.filter((t) => !b.tags.some((x) => x.toLowerCase() === t));
        if (add.length) change.tags = add;
      }
      if (run.tasks.fix) {
        if (s.title && s.title !== b.title) change.title = s.title;
        if (s.author && s.author !== b.author) change.author = s.author;
      }
      if (Object.keys(change).length) rows.push({ id, book: b, s, change });
    }
    return rows;
  }

  function renderAiReview() {
    const run = aiRun;
    run.rows = aiChanges(run);
    const body = $("#ai-body"), foot = $("#ai-foot");
    const errorNote = run.error ? `<p class="ai-error">${run.failed ? `${run.failed} book${run.failed === 1 ? "" : "s"} couldn't be sorted: ` : ""}${esc(run.error)}</p>` : "";
    if (!run.rows.length) {
      body.innerHTML = errorNote + `<div class="dup-empty"><h3>${run.suggestions.size ? "Nothing to change" : "No suggestions"}</h3><p>${run.suggestions.size ? "The AI agrees with how these books are sorted already." : "The AI didn't return suggestions for these books."}</p></div>`;
      foot.innerHTML = `<span class="spacer"></span><button type="button" class="btn" data-ai-run="back">Back</button><button type="button" class="btn primary" data-close-ai>Done</button>`;
      return;
    }
    const arrow = (from, to) => `${from ? `<span class="from">${esc(from)}</span> → ` : ""}<span class="to">${esc(to)}</span>`;
    body.innerHTML = errorNote + `<p class="ai-summary"><strong>${run.rows.length} book${run.rows.length === 1 ? "" : "s"}</strong> with suggestions (of ${run.done} checked). Untick anything you don't want; low-confidence suggestions start unticked.</p>` +
      run.rows.map((r, i) => {
        const img = r.book.hideCover ? "" : thumbImgHtml(r.book);
        return `
        <label class="ai-row">
          <input type="checkbox" data-ai-row="${i}"${r.s.confidence === "low" ? "" : " checked"} />
          <span class="dup-thumb" style="--hue:${hueFor(r.book.title + r.book.author)}">${img}</span>
          <span class="ai-change">
            <strong>${r.change.title ? arrow(r.book.title, r.change.title) : esc(r.book.title)}</strong>
            <span>${r.change.author ? arrow(r.book.author, r.change.author) : esc(r.book.author || "Unknown author")}</span>
            ${r.change.genre ? `<span>Genre: ${arrow(r.book.genre || "none", r.change.genre)}</span>` : ""}
            ${r.change.tags ? `<span>Tags: <span class="to">+ ${esc(r.change.tags.join(", "))}</span></span>` : ""}
          </span>
          <span class="ai-conf ${r.s.confidence}">${r.s.confidence}</span>
        </label>`;
      }).join("");
    fillCovers(body);
    foot.innerHTML = `
      <button type="button" class="btn link" data-ai-run="all">Select all</button>
      <button type="button" class="btn link" data-ai-run="none">Select none</button>
      <span class="spacer"></span>
      <button type="button" class="btn" data-close-ai>Cancel</button>
      <button type="button" class="btn primary" data-ai-run="apply" id="ai-apply">Apply selected</button>`;
    updateAiApplyLabel();
  }
  function updateAiApplyLabel() {
    const btn = $("#ai-apply");
    if (!btn) return;
    const n = aiDialog.querySelectorAll("[data-ai-row]:checked").length;
    btn.textContent = `Apply ${n} suggestion${n === 1 ? "" : "s"}`;
    btn.disabled = !n;
  }

  function applyAi() {
    const chosen = Array.from(aiDialog.querySelectorAll("[data-ai-row]:checked")).map((i) => aiRun.rows[Number(i.dataset.aiRow)]);
    const undo = [];
    for (const r of chosen) {
      const idx = bookIndex(r.id);
      if (idx < 0) continue;
      const cur = books[idx];
      undo.push({ id: cur.id, genre: cur.genre, tags: cur.tags.slice(), title: cur.title, author: cur.author });
      const patch = {};
      if (r.change.genre) patch.genre = r.change.genre;
      if (r.change.tags) patch.tags = [...cur.tags, ...r.change.tags];
      if (r.change.title) patch.title = r.change.title;
      if (r.change.author) patch.author = r.change.author;
      books[idx] = L.normalizeBook(patch, cur);
    }
    save();
    render();
    aiDialog.close();
    toast(`AI suggestions applied to ${undo.length} book${undo.length === 1 ? "" : "s"}.`, {
      label: "Undo",
      run: () => {
        for (const u of undo) {
          const i = bookIndex(u.id);
          if (i >= 0) books[i] = L.normalizeBook({ genre: u.genre, tags: u.tags, title: u.title, author: u.author }, books[i]);
        }
        save();
        render();
      },
    });
  }

  function onAiDialogClick(e) {
    if (e.target.closest("[data-close-ai]")) { aiDialog.close(); return; }
    const btn = e.target.closest("[data-ai-run]");
    if (!btn) return;
    switch (btn.dataset.aiRun) {
      case "settings": aiDialog.close(); openSettings("ai"); break;
      case "start": startAiSort(); break;
      case "stop": if (aiRun) { aiRun.cancelled = true; btn.disabled = true; btn.textContent = "Stopping…"; } break;
      case "back": aiRun = null; renderAiSetup(); break;
      case "all": aiDialog.querySelectorAll("[data-ai-row]").forEach((i) => { i.checked = true; }); updateAiApplyLabel(); break;
      case "none": aiDialog.querySelectorAll("[data-ai-row]").forEach((i) => { i.checked = false; }); updateAiApplyLabel(); break;
      case "apply": applyAi(); break;
    }
  }

  // ---------- Duplicates ----------
  const dupDialog = $("#dup-dialog");
  let dupGroups = [];
  const IGNORED_DUPES_KEY = "book-organizer:not-duplicates";
  const ignoredDupes = () => { try { return JSON.parse(storageGet(IGNORED_DUPES_KEY)) || []; } catch { return []; } };
  const formatSize = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + " MB" : n >= 1024 ? Math.round(n / 1024) + " KB" : n ? n + " B" : "");

  function openDuplicates() {
    if (window.BookReader.isOpen()) window.BookReader.close();
    renderDuplicates();
    if (!dupDialog.open) dupDialog.showModal();
  }
  function renderDuplicates() {
    dupGroups = L.findDuplicates(books, { ignored: ignoredDupes() });
    const body = $("#dup-body");
    $("#dup-title").textContent = dupGroups.length ? `Duplicates (${dupGroups.length} group${dupGroups.length === 1 ? "" : "s"})` : "Duplicates";
    if (!dupGroups.length) {
      body.innerHTML = `<div class="dup-empty"><h3>No duplicates found 🎉</h3><p>Books count as duplicates when they share an ISBN, the same title and author, or an identical file.</p></div>`;
      return;
    }
    body.innerHTML = `<p class="hint">Keep the best copy of each book. What you recorded on the other copies — rating, status, tags and notes — is merged into the one you keep. Removing a copy only removes it from your library${desktop ? " unless you tick the Recycle Bin option below" : ""}.</p>` +
      dupGroups.map((g, gi) => `
      <section class="dup-group" data-group="${gi}">
        <header>
          <strong>${esc(g.books[0].title)}</strong>
          <span class="dup-why">${esc(g.reasons.join(" · "))}</span>
          <button type="button" class="btn link" data-dup="ignore">Not duplicates</button>
        </header>
        <div class="dup-items">${g.books.map((b, bi) => {
          const img = thumbImgHtml(b);
          const meta = [b.format ? b.format.toUpperCase() : "No file", formatSize(b.fileSize), b.year, L.statusLabel(b), b.rating ? "★".repeat(b.rating) : ""].filter(Boolean).join(" · ");
          return `
          <div class="dup-item${bi === 0 ? " best" : ""}" data-id="${esc(b.id)}">
            <div class="dup-thumb" style="--hue:${hueFor(b.title + b.author)}">${img}</div>
            <div class="dup-info">
              <strong>${esc(b.title)}</strong>
              <span>${esc(b.author || "Unknown author")}</span>
              <span class="muted">${esc(meta)}</span>
              ${b.filePath ? `<code title="${esc(b.filePath)}">${esc(b.filePath)}</code>` : ""}
              ${bi === 0 ? `<span class="dup-best">Suggested to keep</span>` : ""}
            </div>
            <div class="dup-actions">
              <button type="button" class="btn${bi === 0 ? " primary" : ""}" data-dup="keep">Keep this one</button>
              <button type="button" class="btn danger" data-dup="remove">Remove</button>
            </div>
          </div>`;
        }).join("")}</div>
      </section>`).join("");
    fillCovers(body);
  }

  /** Remove the given copies (optionally sending their files to the Recycle Bin), merging their data into `keeperId`. */
  async function removeDuplicateCopies(group, removeIds, keeperId) {
    const removing = group.books.filter((b) => removeIds.includes(b.id));
    if (!removing.length) return;
    const trash = desktop && $("#dup-trash").checked;
    const withFiles = trash ? removing.filter((b) => desktopLocation(b)) : [];
    if (withFiles.length && !confirm(`Move ${withFiles.length} file${withFiles.length === 1 ? "" : "s"} to the Recycle Bin?\n\n` +
      withFiles.map((b) => "• " + b.filePath).join("\n") + "\n\nYou can restore them from the Recycle Bin if needed. Note: network drives often have no Recycle Bin, so files there may be deleted permanently.")) return;
    const backup = books.slice();
    if (keeperId) {
      const idx = bookIndex(keeperId);
      if (idx >= 0) books[idx] = L.mergeDuplicateInto(books[idx], removing);
    }
    books = books.filter((b) => !removeIds.includes(b.id));
    let trashed = 0, failed = 0;
    for (const b of withFiles) {
      const loc = desktopLocation(b);
      const err = loc ? await desktop.trashFile(loc.root, loc.relPath) : "missing";
      if (err) failed++; else trashed++;
    }
    save();
    render();
    renderDuplicates();
    cleanupRemoved(removeIds);
    const msg = `Removed ${removing.length} duplicate${removing.length === 1 ? "" : "s"}` +
      (trashed ? `, ${trashed} file${trashed === 1 ? "" : "s"} moved to the Recycle Bin` : "") + (failed ? ` (${failed} file${failed === 1 ? "" : "s"} couldn't be moved)` : "");
    toast(msg, trashed ? null : { label: "Undo", run: () => { books = backup; save(); render(); if (dupDialog.open) renderDuplicates(); } });
  }

  function onDuplicatesClick(e) {
    const btn = e.target.closest("[data-dup]");
    if (!btn) return;
    const group = dupGroups[Number(btn.closest("[data-group]").dataset.group)];
    if (!group) return;
    const item = btn.closest("[data-id]");
    switch (btn.dataset.dup) {
      case "keep": removeDuplicateCopies(group, group.ids.filter((id) => id !== item.dataset.id), item.dataset.id); break;
      case "remove": {
        const keeper = group.ids.find((id) => id !== item.dataset.id);
        removeDuplicateCopies(group, [item.dataset.id], keeper);
        break;
      }
      case "ignore":
        storageSet(IGNORED_DUPES_KEY, JSON.stringify(ignoredDupes().concat(group.signature).slice(-2000)));
        renderDuplicates();
        break;
    }
  }

  // ---------- Desktop menu commands ----------
  function setPref(key, value) { prefs[key] = value; savePrefs(); render(); }
  function handleMenu(msg) {
    const { cmd, value } = msg || {};
    const keepReader = ["theme", "auto-lookup", "prefer-file", "title-source", "open-with", "settings", "reader-fullscreen"].includes(cmd);
    if (!keepReader && window.BookReader.isOpen()) window.BookReader.close();
    const commands = {
      "add-folders": pickFolder,
      "add-book": () => openDialog(null),
      import: () => $("#import-file").click(),
      "export-json": exportJson,
      "export-csv": exportCsv,
      "refresh-files": enqueueRefresh,
      "retry-lookup": () => { const btn = document.querySelector('[data-act="retry"]'); if (btn) btn.click(); else toast("Every book has already been looked up."); },
      sample: loadSamples,
      "delete-all": clearAll,
      duplicates: openDuplicates,
      folders: () => openSettings("folders"),
      "rescan-all": rescanAllFolders,
      "sync-now": () => (sync.enabled ? syncNow({ quiet: false }) : openSettings("sync")),
      "ai-sort": () => openAiDialog(),
      find: () => { const el = $("#search"); el.focus(); el.select(); },
      settings: () => openSettings(value),
      view: () => setPref("view", value === "list" ? "list" : "grid"),
      group: () => setPref("group", value),
      sort: () => setPref("sort", value),
      "auto-lookup": () => setPref("autoLookup", !!value),
      "prefer-file": () => setPref("preferFileData", !!value),
      "open-with": () => setPref("openWith", value === "system" ? "system" : "reader"),
      theme: () => setPref("theme", ["light", "dark"].includes(value) ? value : "system"),
      favorites: () => setPref("favorites", !!value),
      "name-titles": titlesFromNamesShown,
      "title-source": () => setTitleSource(value === "filename" ? "filename" : "file"),
    };
    if (commands[cmd]) commands[cmd]();
  }

  // ---------- "Find online" picker in the edit dialog ----------
  let candidateResults = [];
  async function findOnline() {
    const query = { title: form.elements.title.value.trim(), author: form.elements.author.value.trim(), isbn: form.elements.isbn.value.trim() };
    const box = $("#candidates");
    if (!query.title && !L.isValidIsbn(query.isbn)) {
      $("#lookup-status").textContent = "Enter a title (or a valid ISBN) to search online.";
      $("#lookup-status").className = "hint error";
      return;
    }
    box.hidden = false;
    box.innerHTML = `<p class="msg">Searching…</p>`;
    const btn = $("#btn-find-online");
    btn.disabled = true;
    try {
      candidateResults = (await S.searchCandidates(fetchJson, query)).slice(0, 12);
      box.innerHTML = candidateResults.length
        ? `<p class="msg">Pick the matching book to use its title, author and cover:</p>` +
          candidateResults.map((c, i) => `
            <button type="button" class="candidate" data-cand="${i}">
              <div class="thumb" style="--hue:${hueFor(c.title)}"><span>${esc(c.title)}</span>${c.cover ? `<img src="${esc(c.cover)}" alt="" loading="lazy" referrerpolicy="no-referrer" data-cover />` : ""}</div>
              <strong>${esc(c.title)}</strong>
              <span>${esc(c.author || "Unknown author")}</span>
              <span>${esc([c.year, c.source === "googlebooks" ? "Google Books" : "Open Library"].filter(Boolean).join(" · "))}</span>
            </button>`).join("")
        : `<p class="msg">No matches found. Try a shorter title or add the author.</p>`;
    } catch {
      box.innerHTML = `<p class="msg">Search failed — are you offline?</p>`;
    } finally {
      btn.disabled = false;
    }
  }

  function applyCandidate(c) {
    if (!c) return;
    const f = form.elements;
    const setIf = (name, value) => { if (value != null && value !== "") f[name].value = value; };
    setIf("title", c.title);
    setIf("author", c.author);
    setIf("cover", c.cover);
    setIf("year", c.year);
    setIf("isbn", c.isbn);
    if (!f.pages.value) setIf("pages", c.pages);
    if (!f.publisher.value) setIf("publisher", c.publisher);
    if (!f.description.value) setIf("description", L.cleanDescription(c.description));
    if (!f.language.value && c.language) f.language.value = L.languageName(L.normalizeLanguage(c.language));
    const sp = L.splitSeries(f.title.value);
    if (sp.series && !f.series.value) { f.title.value = sp.title; f.series.value = sp.series; f.seriesIndex.value = sp.index ?? ""; }
    const g = S.classifyGenre(c.subjects);
    if (g.genre && (g.strong || !f.genre.value)) f.genre.value = g.genre;
    appliedCandidate = true;
    if (c.cover) {
      clearPendingCover();
      const book = editingId ? bookById(editingId) : null;
      if (book && book.customCover) pendingCover = { kind: "url" };
    }
    refreshCoverPreview();
    $("#candidates").hidden = true;
    $("#lookup-status").textContent = `Using “${c.title}”. Review the details and save.`;
    $("#lookup-status").className = "hint";
  }

  // ---------- Drag & drop folders ----------
  function bindDragAndDrop() {
    const overlay = $("#drop-overlay");
    let depth = 0;
    const hasFiles = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes("Files");
    window.addEventListener("dragenter", (e) => { if (hasFiles(e)) { depth++; overlay.hidden = false; e.preventDefault(); } });
    window.addEventListener("dragleave", (e) => { if (hasFiles(e) && --depth <= 0) { depth = 0; overlay.hidden = true; } });
    window.addEventListener("dragover", (e) => { if (hasFiles(e)) e.preventDefault(); });
    window.addEventListener("drop", async (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      overlay.hidden = true;
      if (dialog.open) return;
      // All DataTransfer items must be read synchronously, before the first await.
      const items = Array.from(e.dataTransfer.items || []).filter((i) => i.kind === "file");
      const handles = items.map((i) => (i.getAsFileSystemHandle ? i.getAsFileSystemHandle().catch(() => null) : null));
      const entries = items.map((i) => (i.webkitGetAsEntry ? i.webkitGetAsEntry() : null));
      const files = items.map((i) => i.getAsFile());
      const sources = [], loose = [];
      if (desktop) {
        const paths = files.map((f) => (f ? desktop.pathForFile(f) : ""));
        const info = await desktop.pathInfo(paths.filter(Boolean));
        for (const dir of info.filter((x) => x.isDir)) sources.push({ kind: "desktop", root: dir.path, name: dir.name });
        for (const f of files) {
          if (f && !info.some((x) => x.isDir && x.path === desktop.pathForFile(f))) {
            if (S.isLibraryFile(f.name)) loose.push({ file: f, relPath: f.name });
            else if (/\.(json|csv)$/i.test(f.name)) importFile(f);
          }
        }
        if (loose.length) sources.push({ kind: "files", name: "Added files", files: loose });
        if (sources.length) enqueueImport(sources);
        else if (!files.some((f) => f && /\.(json|csv)$/i.test(f.name))) toast("No folders, ebooks or audiobooks found in what you dropped.");
        return;
      }
      for (let k = 0; k < items.length; k++) {
        const h = await handles[k];
        if (h && h.kind === "directory") { sources.push({ kind: "handle", handle: h, name: h.name }); continue; }
        if (entries[k] && entries[k].isDirectory) { sources.push({ kind: "entry", entry: entries[k], name: entries[k].name }); continue; }
        const f = files[k];
        if (f && S.isLibraryFile(f.name)) loose.push({ file: f, relPath: f.name });
        else if (f && /\.(json|csv)$/i.test(f.name)) importFile(f);
      }
      if (loose.length) sources.push({ kind: "files", name: "Added files", files: loose });
      if (sources.length) enqueueImport(sources);
      else if (!files.some((f) => f && /\.(json|csv)$/i.test(f.name))) toast("No folders, ebooks or audiobooks found in what you dropped.");
    });
  }

  // ---------- Events ----------
  function bind() {
    $("#btn-more-books").addEventListener("click", showMoreBooks);
    if (typeof IntersectionObserver === "function") {
      // Scrolling near the end of the cards draws the next page.
      new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) showMoreBooks(); }, { rootMargin: "1200px 0px" })
        .observe($("#more-books"));
    }
    let searchTimer;
    $("#search").addEventListener("input", (e) => {
      clearTimeout(searchTimer);
      // Big libraries wait for a pause in typing (each search goes through every book).
      searchTimer = setTimeout(() => { query = e.target.value; renderBooks(); }, books.length > 20000 ? 300 : 120);
    });
    $("#btn-add").addEventListener("click", () => openDialog(null));
    $("#btn-folders").addEventListener("click", pickFolder);
    $("#btn-rescan-all").addEventListener("click", rescanAllFolders);
    $("#folder-input").addEventListener("change", (e) => {
      const sources = sourcesFromFileList(e.target.files);
      e.target.value = "";
      if (sources.length) enqueueImport(sources);
      else toast("No ebooks or audiobooks found in that folder.");
    });
    $("#folders").addEventListener("click", onFoldersClick);
    $("#progress-cancel").addEventListener("click", () => { if (currentJob) currentJob.cancelled = true; });
    $("#group").addEventListener("change", (e) => { prefs.group = e.target.value; savePrefs(); renderBooks(); });
    bindDragAndDrop();
    $("#books").addEventListener("click", (e) => {
      const favEl = e.target.closest("[data-fav]");
      if (favEl) { e.stopPropagation(); toggleFavorite(favEl.dataset.fav); return; }
      const chip = e.target.closest("[data-read]");
      if (chip) {
        e.stopPropagation();
        const b = bookById(chip.dataset.read);
        if (b) openBook(b);
        return;
      }
      // A single click just selects the book; double-click (or Enter, or a tap) opens Edit book.
      const card = e.target.closest(".book");
      if (card && (e.detail === 0 || e.pointerType === "touch")) openDialog(bookById(card.dataset.id));
    });
    $("#books").addEventListener("dblclick", (e) => {
      if (e.target.closest("[data-read], [data-fav]")) return; // double-clicking the 📖/🎧 or ♡ icon
      const card = e.target.closest(".book");
      if (!card) return;
      e.preventDefault();
      openDialog(bookById(card.dataset.id));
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
    $("#filter-folder").addEventListener("change", (e) => { prefs.folderId = e.target.value; savePrefs(); render(); });
    $("#filter-media").addEventListener("change", (e) => { prefs.media = e.target.value; savePrefs(); renderBooks(); });
    $("#filter-fav").addEventListener("click", () => { prefs.favorites = !prefs.favorites; savePrefs(); syncMenu(); render(); });
    $("#filter-unmatched").addEventListener("change", (e) => { prefs.unmatched = e.target.checked; savePrefs(); render(); });
    const resetFilters = () => {
      Object.assign(prefs, { status: "all", genre: "", shelf: "", tag: "", minRating: 0, folderId: "", unmatched: false, media: "", favorites: false });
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
      "refresh-files": enqueueRefresh,
      "name-titles": titlesFromNamesShown,
      duplicates: openDuplicates,
      "ai-sort": () => openAiDialog(),
      settings: () => openSettings(),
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
      ({ add: () => openDialog(null), folders: pickFolder, sample: loadSamples, import: () => $("#import-file").click(), reset: resetFilters })[a.dataset.empty]();
    });

    // Dialog
    buildStars();
    form.addEventListener("submit", onSubmit);
    $$("[data-close]", dialog).forEach((b) => b.addEventListener("click", () => dialog.close()));
    $("#rating-stars").addEventListener("click", (e) => {
      const b = e.target.closest("[data-star]");
      if (b) setRating(Number(b.dataset.star));
    });
    $("#btn-lookup").addEventListener("click", lookupIsbn);
    $("#btn-name-title").addEventListener("click", () => {
      const b = bookById(editingId);
      const n = b && S.titleFromName(bookPaths(b));
      if (!n || !n.title) {
        $("#lookup-status").textContent = "The file name doesn't give a title.";
        $("#lookup-status").className = "hint error";
        return;
      }
      const f = form.elements;
      f.title.value = n.title;
      if (n.author) f.author.value = n.author;
      if (n.series && !f.series.value) { f.series.value = n.series; f.seriesIndex.value = n.seriesIndex ?? ""; }
      if (n.narrator && !f.narrator.value) f.narrator.value = n.narrator;
      f.title.classList.remove("invalid");
      titleFromNameUsed = true;
      $("#lookup-status").textContent = `Title from the file name: “${n.title}”${n.author ? ` by ${n.author}` : ""}. Click Save to keep it.`;
      $("#lookup-status").className = "hint";
    });
    $("#btn-find-online").addEventListener("click", findOnline);
    $("#candidates").addEventListener("click", (e) => {
      const c = e.target.closest("[data-cand]");
      if (c) applyCandidate(candidateResults[Number(c.dataset.cand)]);
    });
    $("#btn-show-file").addEventListener("click", async () => {
      const b = bookById(editingId);
      const loc = b && desktopLocation(b);
      if (loc) { const err = await desktop.showInFolder(loc.root, loc.relPath); if (err) toast(err); }
    });
    $("#btn-download").addEventListener("click", () => {
      const b = bookById(editingId);
      if (!b) return;
      if (localCopy(b)) { const c = localCopy(b); desktop.showInFolder(c.root, c.relPath); return; }
      dialog.close();
      downloadBook(b);
    });
    $("#btn-read").addEventListener("click", () => {
      const b = bookById(editingId);
      if (b) readBook(b);
    });
    $("#btn-open-file").addEventListener("click", () => {
      const b = bookById(editingId);
      if (b) openBookFile(b);
    });
    form.elements.isbn.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); lookupIsbn(); } });
    form.elements.title.addEventListener("input", (e) => e.target.classList.remove("invalid"));
    $("#btn-delete").addEventListener("click", () => {
      const b = bookById(editingId);
      if (b && confirm(`Delete “${b.title}”?`)) { dialog.close(); deleteBook(b.id); }
    });

    // Keyboard shortcuts: "/" focuses search, "n" adds a book.
    document.addEventListener("keydown", (e) => {
      if (dialog.open || settingsDialog.open || dupDialog.open || aiDialog.open || !ctxMenu.hidden || window.BookReader.isOpen() || e.ctrlKey || e.metaKey || e.altKey) return;
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) return;
      if (e.key === "/") { e.preventDefault(); $("#search").focus(); }
      else if (e.key === "n") { e.preventDefault(); openDialog(null); }
    });

    // Keep multiple tabs in sync.
    if (libraryChannel) libraryChannel.onmessage = (e) => { if (e.data && e.data.from !== tabId && e.data.type === "saved") reloadLibrary(); };
    window.addEventListener("storage", (e) => {
      if (e.key === STORAGE_KEY && storeMode === "local") { const d = readLocalLibrary() || {}; books = cleanBooks(d.books); folders = cleanFolders(d.folders); render(); }
    });
    // What changed since the last save (the last half second, or the last few seconds of adding
    // books) is written before the window closes; only changed books are written, so this is quick.
    window.addEventListener("pagehide", () => {
      clearTimeout(saveTimer);
      saveTimer = null;
      saveLocal(); // books and their new covers, in one transaction
    });
  }

  // Remove cover images that fail to load so the generated cover shows instead.
  document.addEventListener("error", (e) => {
    if (e.target instanceof HTMLImageElement && e.target.hasAttribute("data-cover")) e.target.remove();
  }, true);
  if (desktop) document.documentElement.classList.add("is-desktop");

  settingsForm.addEventListener("change", onSettingsChange);
  settingsForm.addEventListener("submit", (e) => { e.preventDefault(); settingsDialog.close(); });
  $$("[data-close]", settingsDialog).forEach((b) => b.addEventListener("click", () => settingsDialog.close()));
  settingsDialog.addEventListener("click", (e) => {
    const action = e.target.closest("[data-settings-action]");
    if (!action) return;
    if (action.dataset.settingsAction === "refresh-files") { settingsDialog.close(); enqueueRefresh(); }
    else if (action.dataset.settingsAction === "data-folder" && desktop) desktop.openDataFolder();
  });
  dupDialog.addEventListener("click", onDuplicatesClick);
  $$("[data-close]", dupDialog).forEach((b) => b.addEventListener("click", () => dupDialog.close()));
  if (desktop && desktop.onMenu) desktop.onMenu(handleMenu);
  if (desktop) {
    $("#sync-settings").addEventListener("click", onSyncSettingsClick);
    $("#ai-settings").addEventListener("click", onAiSettingsClick);
    $("#ai-settings").addEventListener("change", onAiSettingsChange);
    $("#btn-ai").addEventListener("click", () => openAiDialog());
    aiDialog.addEventListener("click", onAiDialogClick);
    aiDialog.addEventListener("change", (e) => { if (e.target.matches("[data-ai-row]")) updateAiApplyLabel(); });
    aiDialog.addEventListener("close", () => { if (aiRun) aiRun.cancelled = true; aiRun = null; });
    $("#sync-indicator").addEventListener("click", () => openSettings("sync"));
    desktop.onDownloadProgress(({ bookId, done, total }) => {
      if (!activeDownloads.has(bookId)) return;
      const pct = total ? Math.round((done / total) * 100) : 0;
      showProgress(`Downloading “${activeDownloads.get(bookId)}”… ${pct}%`, total ? done / total : null);
      $("#progress-cancel").hidden = true;
    });
    window.BookReader.onProgressChange(() => scheduleSync(5000));
    window.addEventListener("focus", () => pollSync());
  }
  /** Cloud sync starts once the library is loaded (merging into a library that isn't there yet would lose it). */
  function startSync() {
    if (!desktop) return;
    desktop.syncConfig().then((cfg) => {
      syncCfg = cfg;
      if (cfg.folder) {
        sync.enabled = true;
        renderSyncIndicator();
        syncNow().then(() => checkFolderAccess());
        startPolling();
      } else {
        checkFolderAccess();
      }
    }).catch(() => {});
  }

  applyTheme();
  bindContextMenu();
  bindCoverEditor();
  bind();
  render(); // "Loading your library…"
  syncMenu();
  libraryReady = loadLibrary().then(() => {
    render();
    loadCoverCache();
    startSync();
  });
})();
