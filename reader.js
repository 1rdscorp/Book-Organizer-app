/* Built-in book reader for EPUB, PDF, FB2, CBZ and DjVu files, plus PDF/DjVu cover extraction.
 * Book content is shown in a sandboxed iframe (no scripts run inside books); resources inside
 * the book are served from blob: URLs. Exposes window.BookReader. */
(function () {
  "use strict";
  const S = window.BookScanner;
  const POS_KEY = "book-organizer:reading";
  const SETTINGS_KEY = "book-organizer:reader";
  const XLINK = "http://www.w3.org/1999/xlink";
  const SVG = "http://www.w3.org/2000/svg";

  // ---------- Storage ----------
  function readJson(key, fallback) {
    try { return Object.assign(fallback, JSON.parse(localStorage.getItem(key)) || {}); } catch { return fallback; }
  }
  function writeJson(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage unavailable */ }
  }
  const settings = readJson(SETTINGS_KEY, { theme: "light", fontSize: 110, zoom: 1, font: "serif" });
  function getSettings() { return { ...settings }; }
  function setSettings(patch) {
    Object.assign(settings, patch);
    settings.fontSize = Math.min(220, Math.max(70, Number(settings.fontSize) || 110));
    settings.zoom = Math.min(3, Math.max(0.5, Number(settings.zoom) || 1));
    if (!["light", "sepia", "dark"].includes(settings.theme)) settings.theme = "light";
    if (!["serif", "sans"].includes(settings.font)) settings.font = "serif";
    writeJson(SETTINGS_KEY, settings);
    if (current) { applyChrome(); current.restyle && current.restyle(); }
  }
  function getProgress(bookId) {
    const all = readJson(POS_KEY, {});
    return all[bookId] || null;
  }
  let progressListener = null;
  /** Remember a position. `silent` saves without announcing a change (frequent audiobook saves
   * shouldn't trigger a cloud sync each time; the next sync carries them anyway). */
  function saveProgress(bookId, pos, { silent = false } = {}) {
    const all = readJson(POS_KEY, {});
    all[bookId] = { ...pos, at: new Date().toISOString() };
    writeJson(POS_KEY, all);
    if (progressListener && !silent) progressListener(bookId);
  }
  /** Forget the reading position of a book (or of several: an array of ids). */
  function forgetProgress(bookIds) {
    const ids = Array.isArray(bookIds) ? bookIds : [bookIds];
    const all = readJson(POS_KEY, {});
    if (!ids.some((id) => id in all)) return;
    for (const id of ids) delete all[id];
    writeJson(POS_KEY, all);
  }

  // ---------- Helpers ----------
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const dirOf = (p) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/") + 1) : "");
  const MIME = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml", bmp: "image/bmp", css: "text/css", ttf: "font/ttf", otf: "font/otf", woff: "font/woff", woff2: "font/woff2" };
  const mimeOf = (p) => MIME[(/\.([a-z0-9]+)$/i.exec(p) || [])[1]?.toLowerCase()] || "application/octet-stream";
  function throttle(fn, ms) {
    let t = null;
    return (...a) => { if (t) return; t = setTimeout(() => { t = null; fn(...a); }, ms); };
  }
  function parseMarkup(text) {
    let doc = new DOMParser().parseFromString(text, "application/xhtml+xml");
    if (doc.getElementsByTagName("parsererror").length) doc = new DOMParser().parseFromString(text, "text/html");
    return doc;
  }
  const THEMES = {
    light: { bg: "#fffdf9", fg: "#1f1c19", link: "#8a4b2a" },
    sepia: { bg: "#f4ecd8", fg: "#3b2f22", link: "#7a4b25" },
    dark: { bg: "#1b1a18", fg: "#dcd4c9", link: "#e09a6f" },
  };

  // ---------- PDF.js (loaded on first use) ----------
  let pdfReady = null;
  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = src;
      s.onload = resolve;
      s.onerror = () => reject(new Error("Could not load " + src));
      document.head.appendChild(s);
    });
  }
  function loadPdfJs() {
    if (!pdfReady) {
      pdfReady = (async () => {
        await loadScript("vendor/pdfjs/pdf.js");
        await loadScript("vendor/pdfjs/pdf.worker.js"); // runs PDF parsing on the main thread (file:// can't start workers)
        return window.pdfjsLib;
      })().catch((err) => { pdfReady = null; throw err; });
    }
    return pdfReady;
  }
  /** Open a PDF reading only the byte ranges PDF.js asks for (large files are never loaded whole). */
  /**
   * Supplies PDF.js with the data it loads on demand: the JBIG2 / JPEG 2000 / colour decoders
   * (scanned books often store every page as a JBIG2 or JPEG 2000 image), CJK character maps and
   * the standard fonts. Each file ships as vendor/pdfjs/data/<dir>/<file>.js (see
   * scripts/vendor-pdfjs.js) because pages opened from file:// can't fetch() local files.
   */
  const pdfDataCache = new Map();
  class BundledPdfData {
    constructor() { /* base URLs are unused: everything comes from the bundled data scripts */ }
    async fetch({ kind, filename }) {
      const dir = { wasmUrl: "wasm", cMapUrl: "cmaps", standardFontDataUrl: "standard_fonts" }[kind];
      if (!dir || !/^[\w.+-]+$/.test(String(filename))) throw new Error(`Unknown PDF data: ${kind} ${filename}`);
      const key = `${dir}/${filename}`;
      if (!pdfDataCache.has(key)) {
        pdfDataCache.set(key, (async () => {
          const store = (globalThis.__pdfjsData = globalThis.__pdfjsData || {});
          if (!store[key]) await loadScript(`vendor/pdfjs/data/${key}.js`);
          const b64 = store[key];
          delete store[key]; // keep only the decoded copy
          if (!b64) throw new Error(`Missing PDF data: ${key}`);
          const bin = atob(b64);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          return bytes;
        })().catch((err) => { pdfDataCache.delete(key); throw err; }));
      }
      return pdfDataCache.get(key);
    }
  }
  const PDF_DATA_OPTIONS = {
    BinaryDataFactory: BundledPdfData,
    useWorkerFetch: false,
    wasmUrl: "bundled/wasm/",
    cMapUrl: "bundled/cmaps/",
    cMapPacked: true,
    standardFontDataUrl: "bundled/standard_fonts/",
  };

  async function openPdfDocument(file) {
    const pdfjs = await loadPdfJs();
    const initial = new Uint8Array(await file.slice(0, Math.min(file.size, 256 * 1024)).arrayBuffer());
    const common = { isEvalSupported: false, disableFontFace: false, verbosity: 0, ...PDF_DATA_OPTIONS };
    if (file.size <= initial.length) return pdfjs.getDocument({ data: initial, ...common }).promise;
    const transport = new pdfjs.PDFDataRangeTransport(file.size, initial);
    transport.requestDataRange = (begin, end) => {
      file.slice(begin, end).arrayBuffer()
        .then((buf) => transport.onDataRange(begin, new Uint8Array(buf)))
        .catch(() => { /* the load promise rejects on its own */ });
    };
    return pdfjs.getDocument({ range: transport, length: file.size, disableAutoFetch: true, disableStream: true, ...common }).promise;
  }
  /** Free a PDF and its loading task (PDFDocumentProxy has no destroy() of its own in PDF.js 6). */
  function destroyPdf(doc) {
    try { (doc.loadingTask || doc).destroy(); } catch { /* already gone */ }
  }
  /**
   * PDF.js recolours text and drawings for the sepia/dark themes, but not images — and scanned
   * books are one big image per page, so they'd stay white. When a rendered page is still mostly
   * white, tint it: sepia multiplies by the page colour; dark inverts it and maps black/white to
   * the theme's background/text colours.
   */
  function tintScannedPage(canvas, theme) {
    const ctx = canvas.getContext("2d");
    const { width: w, height: h } = canvas;
    if (!w || !h) return;
    const step = Math.max(1, Math.floor(Math.min(w, h) / 60));
    let white = 0, total = 0;
    const data = ctx.getImageData(0, 0, w, h).data;
    for (let y = 0; y < h; y += step) {
      for (let x = 0; x < w; x += step) {
        const i = (y * w + x) * 4;
        total++;
        if (data[i] > 235 && data[i + 1] > 235 && data[i + 2] > 235) white++;
      }
    }
    if (white / total < 0.6) return; // already recoloured (or a dark page): leave it alone
    ctx.save();
    if (theme === THEMES.dark) {
      ctx.globalCompositeOperation = "difference"; // invert: white paper → black, black ink → white
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, w, h);
      ctx.globalCompositeOperation = "multiply"; // white ink → the theme's text colour
      ctx.fillStyle = theme.fg;
      ctx.fillRect(0, 0, w, h);
      ctx.globalCompositeOperation = "lighten"; // black paper → the theme's background
      ctx.fillStyle = theme.bg;
      ctx.fillRect(0, 0, w, h);
    } else {
      ctx.globalCompositeOperation = "multiply"; // white paper → sepia, ink stays dark
      ctx.fillStyle = theme.bg;
      ctx.fillRect(0, 0, w, h);
    }
    ctx.restore();
  }

  // ---------- DjVu (pages drawn by djvu-rs, see vendor/djvu) ----------
  // A tiny wasm module using a SIMD instruction: valid only where WebAssembly SIMD is supported.
  const SIMD_PROBE = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 22, 1, 20, 0, 253, 12, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 11]);
  let djvuReady = null;
  function base64Bytes(b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }
  function loadDjvu() {
    if (!djvuReady) {
      djvuReady = (async () => {
        let variant = "scalar";
        try { if (WebAssembly.validate(SIMD_PROBE)) variant = "simd128"; } catch { /* no SIMD */ }
        await loadScript(`vendor/djvu/djvu_rs_${variant}.js`);
        await loadScript(`vendor/djvu/djvu_rs_${variant}.wasm.js`);
        const store = globalThis.__djvuWasm || {};
        const bytes = base64Bytes(store[variant] || "");
        delete store[variant]; // keep only the compiled module
        const lib = globalThis.djvuRs && globalThis.djvuRs[variant];
        if (!lib || !bytes.length) throw new Error("The DjVu reader is missing from this installation.");
        await lib.default({ module_or_path: bytes });
        return lib;
      })().catch((err) => { djvuReady = null; throw err; });
    }
    return djvuReady;
  }
  /** Reads byte ranges of the file as the DjVu library asks for them (books are never loaded whole). */
  function djvuRanges(file) {
    const CHUNK = 8 * 1024 * 1024;
    return async (offset, len) => {
      const out = new Uint8Array(len);
      const end = Math.min(file.size, offset + len);
      for (let p = offset; p < end; p += CHUNK) {
        out.set(new Uint8Array(await file.slice(p, Math.min(end, p + CHUNK)).arrayBuffer()), p - offset);
      }
      return out;
    };
  }
  /**
   * Open a DjVu book: one file (bundled, or a single page), or an index file whose pages are separate
   * files next to it ("indirect"); `resolveFile(name)` then finds those files.
   */
  async function openDjvuDocument(file, resolveFile) {
    const [lib, structure] = await Promise.all([loadDjvu(), window.DjvuInfo.readStructure(file)]);
    if (structure.kind === "indirect") {
      if (!resolveFile) throw new Error("This DjVu book keeps each page in its own file. Add its folder with 📁 Add folders to read it here.");
      const index = new Uint8Array(await file.arrayBuffer());
      const doc = lib.WasmLazyIndirectDocument.open(index, async (name) => {
        const f = await Promise.resolve(resolveFile(String(name))).catch(() => null);
        return f ? new Uint8Array(await f.arrayBuffer()) : null;
      });
      return { doc, structure };
    }
    const doc = await lib.WasmLazyDocument.open(file.size, djvuRanges(file));
    return { doc, structure };
  }
  /** Draw a DjVu page into a new canvas about `width` CSS pixels wide. */
  async function renderDjvuPage(doc, i, width) {
    const [pw, , pdpi] = await doc.page_info(i);
    const ratio = window.devicePixelRatio || 1;
    const dpi = Math.max(8, Math.min(1200, Math.round(((width * ratio) / Math.max(1, pw)) * (pdpi || 300))));
    const pm = await doc.render_page(i, dpi);
    try {
      const canvas = document.createElement("canvas");
      canvas.width = pm.width();
      canvas.height = pm.height();
      // view() is a window into the library's memory: copy it before anything else runs.
      canvas.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(pm.view()), pm.width(), pm.height()), 0, 0);
      return canvas;
    } finally {
      pm.free();
    }
  }
  /** Page count and the first page as a cover picture. */
  async function djvuInfo(file, { cover = true, width = 360, resolveFile = null } = {}) {
    const { doc } = await openDjvuDocument(file, resolveFile);
    try {
      const pages = doc.page_count();
      const blob = cover && pages ? await canvasToBlob(await renderDjvuPage(doc, 0, width / (window.devicePixelRatio || 1))) : null;
      return { pages, cover: blob };
    } finally {
      try { doc.free(); } catch { /* already freed */ }
    }
  }

  function canvasToBlob(canvas, type = "image/jpeg", quality = 0.85) {
    return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
  }
  /** Title/author from the PDF's metadata and its first page rendered as a cover image. */
  async function pdfInfo(file, { cover = true, width = 360 } = {}) {
    const doc = await openPdfDocument(file);
    try {
      let title = "", author = "";
      const meta = await doc.getMetadata().catch(() => null);
      if (meta) {
        title = S.cleanValue(meta.metadata && meta.metadata.get("dc:title")) || S.cleanValue(meta.info && meta.info.Title);
        author = S.cleanValue(meta.metadata && meta.metadata.get("dc:creator")) || S.cleanValue(meta.info && meta.info.Author);
        if (Array.isArray(author)) author = author.join(", ");
      }
      let coverBlob = null;
      if (cover) {
        const page = await doc.getPage(1);
        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: Math.min(3, width / base.width) });
        const canvas = document.createElement("canvas");
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        await page.render({ canvas, viewport }).promise;
        coverBlob = await canvasToBlob(canvas);
        page.cleanup();
      }
      // The ISBN printed on the title or copyright page (the first pages) or on the back cover.
      let isbn = "";
      const n = doc.numPages;
      const scan = Array.from(new Set([1, 2, 3, 4, 5, 6, 7, 8, n - 1, n])).filter((p) => p >= 1 && p <= n);
      for (const p of scan) {
        try {
          const page = await doc.getPage(p);
          const content = await page.getTextContent();
          page.cleanup();
          isbn = S.findIsbnInText(content.items.map((i) => i.str + (i.hasEOL ? "\n" : " ")).join(""));
          if (isbn) break;
        } catch { /* unreadable page */ }
      }
      return { title, author, pages: doc.numPages, cover: coverBlob, isbn };
    } finally {
      destroyPdf(doc);
    }
  }

  // ---------- Reader shell ----------
  let current = null;
  const $ = (sel) => document.querySelector(sel);
  const ui = () => ({
    root: $("#reader"), body: $("#reader-body"), title: $("#reader-book-title"), author: $("#reader-book-author"),
    toc: $("#reader-toc"), pos: $("#reader-pos"), prev: $("#reader-prev"), next: $("#reader-next"),
    smaller: $("#reader-smaller"), larger: $("#reader-larger"), theme: $("#reader-theme"), close: $("#reader-close"),
    fullscreen: $("#reader-fullscreen"),
  });

  /** The whole reader (toolbar, margins, pages) takes the reading theme's colours; see .reader[data-reader-theme] in styles.css. */
  function applyChrome() {
    const u = ui();
    u.root.dataset.readerTheme = settings.theme;
    const name = settings.theme[0].toUpperCase() + settings.theme.slice(1);
    u.theme.textContent = name;
    u.theme.title = `Reading theme: ${name} (click to change)`;
  }

  // ---------- Full screen ----------
  const isFullscreen = () => !!document.fullscreenElement && document.fullscreenElement === ui().root;
  function toggleFullscreen() {
    const root = ui().root;
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else if (root.requestFullscreen) root.requestFullscreen().catch(() => {});
  }
  // Full screen: the toolbar slides away while you read and comes back only when the pointer
  // reaches the top edge of the screen (or a finger taps there); it hides again once the pointer
  // moves back down onto the page. The pointer itself hides when it stops moving.
  const TOP_EDGE = 6; // px from the top of the screen
  let barTimer = null, cursorTimer = null;
  const barEl = () => ui().root.querySelector(".reader-bar");
  function hideBarSoon(delay) {
    clearTimeout(barTimer);
    if (!isFullscreen()) return;
    barTimer = setTimeout(() => {
      const bar = barEl();
      // Not while the pointer is on the toolbar or someone is using it from the keyboard.
      if (isFullscreen() && !bar.matches(":hover") && !bar.contains(document.activeElement)) ui().root.classList.add("bar-hidden");
    }, delay);
  }
  function showBar() {
    ui().root.classList.remove("bar-hidden");
    clearTimeout(barTimer);
  }
  /** The pointer moved: `y` is its distance from the top of the screen. */
  function onPointerAt(y) {
    const root = ui().root;
    if (!isFullscreen()) return;
    root.classList.remove("cursor-idle");
    clearTimeout(cursorTimer);
    cursorTimer = setTimeout(() => { if (isFullscreen()) root.classList.add("cursor-idle"); }, 2500);
    if (root.classList.contains("bar-hidden")) {
      if (y <= TOP_EDGE) showBar();
    } else if (y <= barEl().offsetHeight + 12) {
      clearTimeout(barTimer); // on the toolbar (or just below it): keep it
    } else {
      hideBarSoon(600);
    }
  }
  const onMouseMove = (e) => onPointerAt(e.clientY);
  function onTouch(e) {
    if (!isFullscreen() || !e.touches || !e.touches[0]) return;
    const y = e.touches[0].clientY;
    if (y <= 40) showBar();
    else if (!barEl().contains(e.target)) hideBarSoon(0);
  }
  function onFullscreenChange() {
    const u = ui();
    const on = isFullscreen();
    u.root.classList.toggle("is-fullscreen", on);
    u.root.classList.remove("cursor-idle");
    u.fullscreen.textContent = on ? "⛶ Exit full screen" : "⛶ Full screen";
    u.fullscreen.setAttribute("aria-pressed", String(on));
    showBar();
    let hint = u.root.querySelector(".reader-hint");
    if (on) {
      // Show the toolbar for a moment, with a hint where to find it again.
      hideBarSoon(2500);
      if (!hint) {
        hint = document.createElement("div");
        hint.className = "reader-hint";
        hint.setAttribute("role", "status");
        u.root.appendChild(hint);
      }
      hint.textContent = "Move the pointer to the top of the screen to show the toolbar · Esc leaves full screen";
      hint.hidden = false;
      clearTimeout(hint._timer);
      hint._timer = setTimeout(() => { hint.hidden = true; }, 3500);
    } else if (hint) hint.hidden = true;
  }

  function setPosition(text) { ui().pos.textContent = text; }

  function setToc(items, onPick) {
    const sel = ui().toc;
    sel.innerHTML = items.length
      ? items.map((it, i) => `<option value="${i}">${" ".repeat(Math.min(it.depth || 0, 4))}${esc(it.label || "Untitled")}</option>`).join("")
      : `<option>No table of contents</option>`;
    sel.disabled = !items.length;
    sel.onchange = () => { const it = items[Number(sel.value)]; if (it) onPick(it); };
  }
  function markToc(index) {
    const sel = ui().toc;
    if (index >= 0 && index < sel.options.length) sel.value = String(index);
  }

  function onKey(e) {
    if (!current) return;
    if (e.defaultPrevented) return;
    const typing = /^(INPUT|SELECT|TEXTAREA)$/.test((e.target && e.target.tagName) || "");
    if (e.key === "Escape") {
      e.preventDefault();
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      else close();
    }
    else if ((e.key === "f" || e.key === "F") && !typing && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); toggleFullscreen(); }
    else if (e.key === "ArrowRight" && !e.altKey) { e.preventDefault(); current.next(); }
    else if (e.key === "ArrowLeft" && !e.altKey) { e.preventDefault(); current.prev(); }
    else if ((e.ctrlKey || e.metaKey) && (e.key === "+" || e.key === "=")) { e.preventDefault(); bigger(1); }
    else if ((e.ctrlKey || e.metaKey) && e.key === "-") { e.preventDefault(); bigger(-1); }
  }
  function bigger(dir) {
    if (!current) return;
    if (current.zoomable) setSettings({ zoom: Math.round((settings.zoom + dir * 0.15) * 100) / 100 });
    else setSettings({ fontSize: settings.fontSize + dir * 10 });
  }

  let bound = false;
  function bindShell() {
    if (bound) return;
    bound = true;
    const u = ui();
    u.close.addEventListener("click", () => close());
    u.prev.addEventListener("click", () => current && current.prev());
    u.next.addEventListener("click", () => current && current.next());
    u.smaller.addEventListener("click", () => bigger(-1));
    u.larger.addEventListener("click", () => bigger(1));
    u.theme.addEventListener("click", () => {
      const order = ["light", "sepia", "dark"];
      setSettings({ theme: order[(order.indexOf(settings.theme) + 1) % order.length] });
    });
    u.fullscreen.addEventListener("click", toggleFullscreen);
    document.addEventListener("fullscreenchange", onFullscreenChange);
    u.root.addEventListener("mousemove", onMouseMove);
    u.root.addEventListener("touchstart", onTouch, { passive: true });
    // Tabbing into the toolbar shows it; leaving it lets it hide again.
    barEl().addEventListener("focusin", () => { if (isFullscreen()) showBar(); });
    barEl().addEventListener("focusout", () => hideBarSoon(1500));
    document.addEventListener("keydown", onKey);
  }

  /** Open a book. `file` is a Blob/File-like object (size + slice). */
  async function open(book, file, opts = {}) {
    bindShell();
    close();
    const u = ui();
    const session = { book, cleanups: [], opts, closed: false };
    current = session;
    u.root.hidden = false;
    document.body.classList.add("reading");
    u.title.textContent = book.title || "Untitled";
    u.author.textContent = book.author || "";
    u.body.innerHTML = `<div class="reader-msg">Opening…</div>`;
    setToc([], () => {});
    setPosition("");
    applyChrome();
    u.close.focus();
    const format = (book.format || "").toLowerCase();
    const builders = { epub: openEpub, pdf: openPdf, fb2: openFb2, cbz: openCbz, djvu: openDjvu, djv: openDjvu };
    try {
      if (!builders[format]) throw new Error(`The built-in reader can't show ${format.toUpperCase() || "this"} files.`);
      const impl = await builders[format](file, session);
      if (session.closed) { impl.destroy && impl.destroy(); return; }
      Object.assign(session, impl);
    } catch (err) {
      if (session.closed) return;
      u.body.innerHTML = `<div class="reader-msg"><p><strong>This book couldn't be opened.</strong></p><p>${esc(err.message || err)}</p>
        ${opts.onOpenExternal ? `<p><button type="button" class="btn" id="reader-external">Open with the default app instead</button></p>` : ""}</div>`;
      const ext = document.getElementById("reader-external");
      if (ext) ext.addEventListener("click", () => { close(); opts.onOpenExternal(); });
      session.prev = session.next = () => {};
    }
  }

  function close() {
    if (!current) return;
    const session = current;
    current = null;
    session.closed = true;
    try { session.save && session.save(); } catch { /* ignore */ }
    try { session.destroy && session.destroy(); } catch { /* ignore */ }
    for (const fn of session.cleanups) { try { fn(); } catch { /* ignore */ } }
    const u = ui();
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    u.root.hidden = true;
    u.body.innerHTML = "";
    document.body.classList.remove("reading");
    if (session.opts.onClose) session.opts.onClose();
  }

  // ---------- Sandboxed HTML frame (EPUB & FB2) ----------
  function contentCss() {
    const t = THEMES[settings.theme];
    const family = settings.font === "sans" ? 'system-ui, "Segoe UI", Roboto, sans-serif' : 'Georgia, "Iowan Old Style", "Palatino Linotype", serif';
    return `
      html { background: ${t.bg} !important; color: ${t.fg} !important; }
      body { max-width: 40em; margin: 0 auto !important; padding: 2.2em 1.6em 3em !important; font-family: ${family}; color: ${t.fg} !important;
             font-size: ${settings.fontSize}% !important; line-height: 1.65; overflow-wrap: break-word; background: transparent !important; }
      body *:not(svg):not(svg *) { color: inherit !important; background-color: transparent !important; }
      a { color: ${t.link} !important; }
      img, svg, video { max-width: 100% !important; height: auto !important; }
      pre { white-space: pre-wrap; }
      table { max-width: 100%; }
      .__reader-next { margin: 3em 0 1em; text-align: center; }
      .__reader-next a { display: inline-block; padding: .6em 1.2em; border: 1px solid currentColor; border-radius: 8px; text-decoration: none; font-family: system-ui, sans-serif; font-size: 15px; }
      .__fb2 .title { text-align: center; margin: 2em 0 1em; font-weight: bold; font-size: 1.3em; }
      .__fb2 .subtitle { text-align: center; font-weight: bold; }
      .__fb2 .epigraph { margin-left: 30%; font-style: italic; }
      .__fb2 .verse { margin: 0; } .__fb2 .stanza { margin: 1em 0 1em 2em; } .__fb2 .text-author { text-align: right; font-style: italic; }
      .__fb2 p { margin: 0 0 .2em; text-indent: 1.5em; }
      .__fb2 .cover { text-align: center; margin-bottom: 2em; } .__fb2 .cover img { max-height: 80vh; }
    `;
  }

  /** Render HTML into a sandboxed iframe (scripts disabled) and wire links/keys back to the reader. */
  function showFrame(session, { head = "", body = "", bodyClass = "", onLink, onScroll }) {
    return new Promise((resolve) => {
      const u = ui();
      const frame = document.createElement("iframe");
      frame.className = "reader-frame";
      frame.title = "Book content";
      frame.setAttribute("sandbox", "allow-same-origin");
      frame.srcdoc = `<!doctype html><html><head><meta charset="utf-8">${head}<style id="__reader-style">${contentCss()}</style></head>` +
        `<body class="${esc(bodyClass)}">${body}</body></html>`;
      frame.addEventListener("load", () => {
        const doc = frame.contentDocument;
        if (!doc) return resolve(frame);
        doc.addEventListener("click", (e) => {
          const a = e.target.closest && e.target.closest("a[href]");
          if (!a) return;
          e.preventDefault();
          const href = a.getAttribute("href");
          if (/^(https?:|mailto:)/i.test(href)) window.open(href, "_blank", "noopener");
          else if (onLink) onLink(href, doc);
        });
        doc.addEventListener("keydown", onKey);
        // Book pages in a frame report the pointer relative to the frame.
        doc.addEventListener("mousemove", (e) => onPointerAt(frame.getBoundingClientRect().top + e.clientY));
        doc.addEventListener("touchstart", onTouch, { passive: true });
        if (onScroll) frame.contentWindow.addEventListener("scroll", throttle(onScroll, 400));
        resolve(frame);
      }, { once: true });
      u.body.innerHTML = "";
      u.body.appendChild(frame);
    });
  }
  function restyleFrame(frame) {
    const style = frame && frame.contentDocument && frame.contentDocument.getElementById("__reader-style");
    if (style) style.textContent = contentCss();
  }
  const scrollFraction = (win) => {
    const max = win.document.documentElement.scrollHeight - win.innerHeight;
    return max > 0 ? Math.min(1, Math.max(0, win.scrollY / max)) : 0;
  };
  const scrollToFraction = (win, f) => {
    const max = win.document.documentElement.scrollHeight - win.innerHeight;
    win.scrollTo(0, Math.max(0, max * (f || 0)));
  };
  function jumpToAnchor(doc, id) {
    if (!id) return false;
    let target = doc.getElementById(id);
    if (!target) { try { target = doc.querySelector(`[name="${CSS.escape(id)}"]`); } catch { /* bad id */ } }
    if (target) { target.scrollIntoView(); return true; }
    return false;
  }

  // ---------- EPUB ----------
  async function openEpub(file, session) {
    const pkg = await S.readEpubPackage(file);
    const spine = pkg.spine.filter((s) => /html|xml/i.test(s.type) || /\.x?html?$/i.test(s.path));
    if (!spine.length) throw new Error("This EPUB has no readable chapters.");
    const urls = new Map();
    session.cleanups.push(() => { for (const u of urls.values()) URL.revokeObjectURL(u); });
    const blobUrl = async (path) => {
      if (urls.has(path)) return urls.get(path);
      const bytes = await pkg.read(path);
      const url = URL.createObjectURL(new Blob([bytes], { type: mimeOf(path) }));
      urls.set(path, url);
      return url;
    };
    const readText = async (path) => S.decodeFb2(await pkg.read(path));
    async function rewriteCss(css, cssPath) {
      css = css.replace(/@import[^;]+;/gi, "");
      const dir = dirOf(cssPath);
      const out = [];
      let last = 0;
      for (const m of css.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi)) {
        out.push(css.slice(last, m.index));
        const ref = m[2].trim();
        let replacement = m[0];
        if (!/^(data:|https?:|blob:|#)/i.test(ref)) {
          try { replacement = `url("${await blobUrl(S.resolveZipPath(dir, ref))}")`; } catch { replacement = "none"; }
        }
        out.push(replacement);
        last = m.index + m[0].length;
      }
      out.push(css.slice(last));
      return out.join("").replace(/<\/style/gi, "<\\/style");
    }

    const toc = await buildEpubToc(pkg, spine);
    let index = 0, frame = null;
    const saved = getProgress(session.book.id);
    if (saved && saved.kind === "epub" && saved.index < spine.length) index = saved.index;

    const save = () => {
      if (!frame || !frame.contentWindow) return;
      const frac = scrollFraction(frame.contentWindow);
      saveProgress(session.book.id, { kind: "epub", index, frac, percent: Math.round(((index + frac) / spine.length) * 100) });
    };
    const label = () => {
      const pct = frame && frame.contentWindow ? Math.round(((index + scrollFraction(frame.contentWindow)) / spine.length) * 100) : 0;
      setPosition(`Section ${index + 1} of ${spine.length} · ${pct}%`);
    };

    async function show(i, { anchor = "", frac = 0 } = {}) {
      index = Math.max(0, Math.min(spine.length - 1, i));
      const item = spine[index];
      const dir = dirOf(item.path);
      const doc = parseMarkup(await readText(item.path));
      doc.querySelectorAll("script, iframe, object, embed, form, base, meta[http-equiv]").forEach((n) => n.remove());
      let css = "";
      for (const link of Array.from(doc.querySelectorAll("link"))) {
        const href = link.getAttribute("href");
        if (/stylesheet/i.test(link.getAttribute("rel") || "") && href && !/^https?:/i.test(href)) {
          const path = S.resolveZipPath(dir, href);
          try { css += (await rewriteCss(await readText(path), path)) + "\n"; } catch { /* missing stylesheet */ }
        }
        link.remove();
      }
      for (const st of Array.from(doc.querySelectorAll("style"))) { css += (await rewriteCss(st.textContent, item.path)) + "\n"; st.remove(); }
      for (const img of Array.from(doc.querySelectorAll("img[src]"))) {
        const src = img.getAttribute("src");
        if (/^(data:|https?:)/i.test(src)) continue;
        try { img.setAttribute("src", await blobUrl(S.resolveZipPath(dir, src))); } catch { img.removeAttribute("src"); }
      }
      for (const im of Array.from(doc.getElementsByTagNameNS(SVG, "image"))) {
        const href = im.getAttributeNS(XLINK, "href") || im.getAttribute("href");
        if (!href || /^(data:|https?:)/i.test(href)) continue;
        try {
          const u = await blobUrl(S.resolveZipPath(dir, href));
          im.setAttributeNS(XLINK, "xlink:href", u);
          im.setAttribute("href", u);
        } catch { /* missing image */ }
      }
      const body = doc.body || doc.getElementsByTagName("body")[0];
      let html = body ? body.innerHTML : "";
      if (index < spine.length - 1) html += `<div class="__reader-next"><a href="#__next">Next section →</a></div>`;
      if (session.closed) return;
      frame = await showFrame(session, {
        head: `<style>${css}</style>`,
        body: html,
        bodyClass: body ? body.getAttribute("class") || "" : "",
        onLink: (href, fdoc) => {
          if (href === "#__next") return show(index + 1);
          if (href.startsWith("#")) return jumpToAnchor(fdoc, href.slice(1));
          const target = S.resolveZipPath(dir, href);
          const frag = href.includes("#") ? href.slice(href.indexOf("#") + 1) : "";
          const j = spine.findIndex((s) => s.path === target);
          if (j >= 0) show(j, { anchor: frag });
        },
        onScroll: () => { label(); save(); },
      });
      if (!jumpToAnchor(frame.contentDocument, anchor)) {
        // Wait for images so the restored scroll position is right.
        await Promise.all(Array.from(frame.contentDocument.images).map((im) => (im.complete ? 0 : new Promise((r) => { im.onload = im.onerror = r; setTimeout(r, 1500); }))));
        scrollToFraction(frame.contentWindow, frac);
      }
      let tocIndex = -1;
      toc.forEach((t, k) => { if (t.index <= index) tocIndex = k; });
      markToc(tocIndex);
      label();
      save();
      frame.contentWindow.focus();
    }

    setToc(toc, (t) => show(t.index, { anchor: t.frag }));
    await show(index, { frac: saved && saved.kind === "epub" ? saved.frac : 0 });
    return {
      prev: () => (frame && frame.contentWindow.scrollY > 40 ? frame.contentWindow.scrollTo(0, 0) : index > 0 && show(index - 1, { frac: 1 })),
      next: () => index < spine.length - 1 && show(index + 1),
      restyle: () => {
        const f = frame && frame.contentWindow ? scrollFraction(frame.contentWindow) : 0;
        restyleFrame(frame);
        if (frame) scrollToFraction(frame.contentWindow, f);
      },
      save,
    };
  }

  async function buildEpubToc(pkg, spine) {
    const items = [];
    const readDoc = async (path) => parseMarkup(S.decodeFb2(await pkg.read(path)));
    if (pkg.navPath) {
      try {
        const doc = await readDoc(pkg.navPath);
        const navs = Array.from(doc.getElementsByTagName("nav"));
        const nav = navs.find((n) => Array.from(n.attributes).some((a) => a.localName === "type" && /\btoc\b/.test(a.value))) || navs[0];
        if (nav) {
          for (const a of Array.from(nav.getElementsByTagName("a"))) {
            const href = a.getAttribute("href");
            if (!href) continue;
            let depth = 0;
            for (let p = a.parentElement; p && p !== nav; p = p.parentElement) if (/^(ol|ul)$/i.test(p.localName)) depth++;
            items.push({ label: a.textContent.replace(/\s+/g, " ").trim(), path: S.resolveZipPath(dirOf(pkg.navPath), href), frag: href.split("#")[1] || "", depth: Math.max(0, depth - 1) });
          }
        }
      } catch { /* fall back to NCX */ }
    }
    if (!items.length && pkg.ncxPath) {
      try {
        const doc = await readDoc(pkg.ncxPath);
        for (const np of Array.from(doc.getElementsByTagName("navPoint"))) {
          const text = np.getElementsByTagName("text")[0];
          const content = np.getElementsByTagName("content")[0];
          const src = content && content.getAttribute("src");
          if (!src) continue;
          let depth = 0;
          for (let p = np.parentElement; p; p = p.parentElement) if (p.localName === "navPoint") depth++;
          items.push({ label: text ? text.textContent.replace(/\s+/g, " ").trim() : "", path: S.resolveZipPath(dirOf(pkg.ncxPath), src), frag: src.split("#")[1] || "", depth });
        }
      } catch { /* no toc */ }
    }
    const mapped = items.map((t) => ({ ...t, index: spine.findIndex((s) => s.path === t.path) })).filter((t) => t.index >= 0 && t.label);
    return mapped.length ? mapped : spine.map((s, i) => ({ label: `Section ${i + 1}`, index: i, frag: "", depth: 0 }));
  }

  // ---------- FB2 ----------
  async function openFb2(file, session) {
    if (file.size > 60 * 1024 * 1024) throw new Error("This FB2 file is too large to open.");
    const text = S.decodeFb2(new Uint8Array(await file.arrayBuffer()));
    const doc = new DOMParser().parseFromString(text, "application/xml");
    if (doc.getElementsByTagName("parsererror").length) throw new Error("This FB2 file is damaged.");
    const urls = new Map();
    session.cleanups.push(() => { for (const u of urls.values()) URL.revokeObjectURL(u); });
    for (const bin of Array.from(doc.getElementsByTagName("binary"))) {
      try {
        const raw = atob(bin.textContent.replace(/\s+/g, ""));
        const bytes = Uint8Array.from(raw, (c) => c.charCodeAt(0));
        urls.set(bin.getAttribute("id"), URL.createObjectURL(new Blob([bytes], { type: bin.getAttribute("content-type") || S.sniffImageType(bytes) })));
      } catch { /* bad image */ }
    }
    const href = (n) => n.getAttributeNS(XLINK, "href") || n.getAttribute("l:href") || n.getAttribute("xlink:href") || n.getAttribute("href") || "";
    const toc = [];
    let secCount = 0;
    const TAGS = { p: "p", emphasis: "em", strong: "strong", strikethrough: "s", sub: "sub", sup: "sup", code: "code", table: "table", tr: "tr", td: "td", th: "th", cite: "blockquote" };
    function conv(node, depth) {
      if (node.nodeType === 3) return esc(node.nodeValue);
      if (node.nodeType !== 1) return "";
      const name = node.localName;
      const inner = (d = depth) => Array.from(node.childNodes).map((c) => conv(c, d)).join("");
      switch (name) {
        case "section": {
          const id = "sec-" + ++secCount;
          const title = Array.from(node.children).find((c) => c.localName === "title");
          if (title && depth < 3) toc.push({ label: title.textContent.replace(/\s+/g, " ").trim(), anchor: id, depth });
          return `<section id="${id}">${inner(depth + 1)}</section>`;
        }
        case "title": return `<div class="title">${inner()}</div>`;
        case "subtitle": return `<p class="subtitle">${inner()}</p>`;
        case "epigraph": return `<div class="epigraph">${inner()}</div>`;
        case "poem": return `<div class="poem">${inner()}</div>`;
        case "stanza": return `<div class="stanza">${inner()}</div>`;
        case "v": return `<p class="verse">${inner()}</p>`;
        case "text-author": return `<p class="text-author">${inner()}</p>`;
        case "empty-line": return "<br>";
        case "image": {
          const id = href(node).replace(/^#/, "");
          return urls.has(id) ? `<p style="text-align:center;text-indent:0"><img src="${urls.get(id)}" alt=""></p>` : "";
        }
        case "a": {
          const h = href(node);
          return `<a href="${esc(h)}">${inner()}</a>`;
        }
        default:
          return TAGS[name] ? `<${TAGS[name]}${node.getAttribute("id") ? ` id="${esc(node.getAttribute("id"))}"` : ""}>${inner()}</${TAGS[name]}>` : inner();
      }
    }
    const bodies = Array.from(doc.getElementsByTagName("body"));
    let html = "";
    const coverRef = doc.querySelector("coverpage image");
    if (coverRef && urls.has(href(coverRef).replace(/^#/, ""))) html += `<div class="cover"><img src="${urls.get(href(coverRef).replace(/^#/, ""))}" alt=""></div>`;
    for (const b of bodies) html += conv(b, 0);
    const save = () => frame && frame.contentWindow && saveProgress(session.book.id, { kind: "fb2", frac: scrollFraction(frame.contentWindow), percent: Math.round(scrollFraction(frame.contentWindow) * 100) });
    const label = () => frame && frame.contentWindow && setPosition(`${Math.round(scrollFraction(frame.contentWindow) * 100)}%`);
    const sectionTops = () => toc.map((t) => { const el = frame.contentDocument.getElementById(t.anchor); return el ? el.getBoundingClientRect().top + frame.contentWindow.scrollY : 0; });
    const markCurrent = () => {
      const y = frame.contentWindow.scrollY + 10;
      let k = -1;
      sectionTops().forEach((top, i) => { if (top <= y) k = i; });
      markToc(k);
    };
    const frame = await showFrame(session, {
      body: html,
      bodyClass: "__fb2",
      onLink: (h, fdoc) => { if (h.startsWith("#")) jumpToAnchor(fdoc, h.slice(1)); },
      onScroll: () => { label(); save(); markCurrent(); },
    });
    setToc(toc, (t) => jumpToAnchor(frame.contentDocument, t.anchor));
    const saved = getProgress(session.book.id);
    scrollToFraction(frame.contentWindow, saved && saved.kind === "fb2" ? saved.frac : 0);
    label();
    frame.contentWindow.focus();
    const go = (dir) => {
      const y = frame.contentWindow.scrollY;
      const tops = sectionTops();
      const target = dir > 0 ? tops.find((t) => t > y + 20) : tops.filter((t) => t < y - 20).pop();
      if (target != null) frame.contentWindow.scrollTo(0, target);
      else frame.contentWindow.scrollBy(0, dir * frame.contentWindow.innerHeight * 0.9);
    };
    return {
      prev: () => go(-1),
      next: () => go(1),
      restyle: () => { const f = scrollFraction(frame.contentWindow); restyleFrame(frame); scrollToFraction(frame.contentWindow, f); },
      save,
    };
  }

  // ---------- Paged formats (PDF & CBZ) ----------
  /** Shared scrolling page view: placeholders sized up-front, pages rendered as they come into view. */
  function pagedView(session, { count, aspect, renderPage, kind }) {
    const u = ui();
    const wrap = document.createElement("div");
    wrap.className = "reader-pages";
    wrap.tabIndex = 0;
    const pages = [];
    for (let i = 0; i < count; i++) {
      const el = document.createElement("div");
      el.className = "reader-page";
      el.dataset.index = String(i);
      el.innerHTML = `<span class="reader-page-num">${i + 1}</span>`;
      pages.push(el);
      wrap.appendChild(el);
    }
    u.body.innerHTML = "";
    u.body.appendChild(wrap);
    const rendered = new Map(); // index -> zoom rendered at
    let queue = Promise.resolve();
    // Page width: fit the window (max 900px) times the zoom level; zooming past the window scrolls sideways.
    const size = () => Math.max(200, Math.round(Math.min(wrap.clientWidth - 24, 900) * settings.zoom));
    const layout = () => {
      const w = size();
      for (const el of pages) {
        el.style.width = w + "px";
        if (!el.dataset.loaded) el.style.height = Math.round(w * (Number(el.dataset.aspect) || aspect)) + "px";
      }
    };
    layout();
    const observer = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        const i = Number(e.target.dataset.index);
        if (rendered.get(i) === settings.zoom) continue;
        rendered.set(i, settings.zoom);
        queue = queue.then(() => (session.closed ? null : renderPage(i, pages[i], size()).catch(() => {
          pages[i].innerHTML = `<span class="reader-page-num">Page ${i + 1} couldn't be shown</span>`;
        })));
      }
    }, { root: wrap, rootMargin: "1200px 0px" });
    pages.forEach((p) => observer.observe(p));
    session.cleanups.push(() => observer.disconnect());

    const currentPage = () => {
      const top = wrap.scrollTop + 40;
      let k = 0;
      for (let i = 0; i < pages.length; i++) { if (pages[i].offsetTop <= top) k = i; else break; }
      return k;
    };
    const goTo = (i) => { const p = pages[Math.max(0, Math.min(count - 1, i))]; if (p) wrap.scrollTop = p.offsetTop - 8; };
    const label = () => setPosition(`Page ${currentPage() + 1} of ${count}`);
    const save = () => saveProgress(session.book.id, { kind, page: currentPage(), percent: Math.round(((currentPage() + 1) / count) * 100) });
    wrap.addEventListener("scroll", throttle(() => { label(); save(); session.onPage && session.onPage(currentPage()); }, 300));
    const ro = new ResizeObserver(throttle(() => { const p = currentPage(); layout(); rendered.clear(); pages.forEach((el) => { observer.unobserve(el); observer.observe(el); }); goTo(p); }, 300));
    ro.observe(wrap);
    session.cleanups.push(() => ro.disconnect());
    const saved = getProgress(session.book.id);
    requestAnimationFrame(() => { goTo(saved && saved.kind === kind ? saved.page : 0); label(); wrap.focus(); });
    return {
      zoomable: true,
      goTo,
      prev: () => goTo(currentPage() - 1),
      next: () => goTo(currentPage() + 1),
      restyle: () => {
        applyChrome();
        const p = currentPage();
        layout();
        rendered.clear();
        pages.forEach((el) => { observer.unobserve(el); observer.observe(el); });
        goTo(p);
      },
      save,
      currentPage,
    };
  }

  async function openPdf(file, session) {
    const doc = await openPdfDocument(file);
    session.cleanups.push(() => destroyPdf(doc));
    const first = await doc.getPage(1);
    const vp = first.getViewport({ scale: 1 });
    const view = pagedView(session, {
      count: doc.numPages,
      aspect: vp.height / vp.width,
      kind: "pdf",
      renderPage: async (i, el, width) => {
        const page = await doc.getPage(i + 1);
        const base = page.getViewport({ scale: 1 });
        const ratio = window.devicePixelRatio || 1;
        const viewport = page.getViewport({ scale: (width / base.width) * ratio });
        const canvas = document.createElement("canvas");
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        canvas.style.width = "100%";
        // Sepia/dark: PDF.js recolours the page background and text to the reading theme (pictures keep their colours).
        const t = THEMES[settings.theme];
        const pageColors = settings.theme === "light" ? null : { background: t.bg, foreground: t.fg };
        await page.render({ canvas, viewport, ...(pageColors ? { pageColors } : {}) }).promise;
        if (pageColors) tintScannedPage(canvas, t);
        el.dataset.aspect = String(base.height / base.width);
        el.dataset.loaded = "1";
        el.style.height = "auto";
        el.innerHTML = "";
        el.appendChild(canvas);
        page.cleanup();
      },
    });
    // PDF bookmarks become the table of contents.
    const toc = [];
    try {
      const outline = (await doc.getOutline()) || [];
      const walk = async (items, depth) => {
        for (const it of items) {
          if (toc.length > 500) return;
          let index = -1;
          try {
            const dest = typeof it.dest === "string" ? await doc.getDestination(it.dest) : it.dest;
            if (dest && dest[0]) index = typeof dest[0] === "number" ? dest[0] : await doc.getPageIndex(dest[0]);
          } catch { /* unresolved link */ }
          if (index >= 0) toc.push({ label: it.title, index, depth });
          if (it.items && it.items.length && depth < 3) await walk(it.items, depth + 1);
        }
      };
      await walk(outline, 0);
    } catch { /* no outline */ }
    setToc(toc, (t) => view.goTo(t.index));
    session.onPage = (p) => { let k = -1; toc.forEach((t, i) => { if (t.index <= p) k = i; }); markToc(k); };
    return view;
  }

  async function openDjvu(file, session) {
    const { doc, structure } = await openDjvuDocument(file, session.opts.resolveFile);
    session.cleanups.push(() => { try { doc.free(); } catch { /* already freed */ } });
    const count = doc.page_count();
    if (!count) throw new Error("This DjVu file has no pages.");
    const [w0, h0] = await doc.page_info(0);
    const view = pagedView(session, {
      count,
      aspect: h0 / Math.max(1, w0),
      kind: "djvu",
      renderPage: async (i, el, width) => {
        const canvas = await renderDjvuPage(doc, i, width);
        canvas.style.width = "100%";
        // Scanned pages take the reading theme too (sepia paper, or light text on dark).
        if (settings.theme !== "light") tintScannedPage(canvas, THEMES[settings.theme]);
        el.dataset.aspect = String(canvas.height / canvas.width);
        el.dataset.loaded = "1";
        el.style.height = "auto";
        el.innerHTML = "";
        el.appendChild(canvas);
      },
    });
    // The book's bookmarks become the table of contents (pages otherwise, like comics).
    const toc = structure.outline
      .map((o) => ({ label: o.title, index: window.DjvuInfo.linkPage(structure, o.url), depth: o.depth }))
      .filter((t) => t.label && t.index >= 0)
      .slice(0, 1000);
    if (toc.length) {
      setToc(toc, (t) => view.goTo(t.index));
      session.onPage = (p) => { let k = -1; toc.forEach((t, i) => { if (t.index <= p) k = i; }); markToc(k); };
    } else if (count <= 2000) {
      setToc(Array.from({ length: count }, (_, i) => ({ label: `Page ${i + 1}`, index: i })), (t) => view.goTo(t.index));
      session.onPage = (p) => markToc(p);
    }
    return view;
  }

  async function openCbz(file, session) {
    const entries = await S.listComicPages(file);
    if (!entries.length) throw new Error("No pages found in this comic.");
    const urls = [];
    session.cleanups.push(() => urls.forEach((u) => URL.revokeObjectURL(u)));
    const view = pagedView(session, {
      count: entries.length,
      aspect: 1.5,
      kind: "cbz",
      renderPage: async (i, el) => {
        if (el.dataset.loaded) return;
        const bytes = await S.readZipEntry(file, entries[i]);
        const url = URL.createObjectURL(new Blob([bytes], { type: S.sniffImageType(bytes) || "image/jpeg" }));
        urls.push(url);
        const img = new Image();
        img.alt = `Page ${i + 1}`;
        img.src = url;
        await img.decode().catch(() => {});
        el.dataset.aspect = String(img.naturalHeight / img.naturalWidth || 1.5);
        el.dataset.loaded = "1";
        el.style.height = "auto";
        el.innerHTML = "";
        el.appendChild(img);
      },
    });
    setToc(entries.map((e, i) => ({ label: `Page ${i + 1}`, index: i })), (t) => view.goTo(t.index));
    session.onPage = (p) => markToc(p);
    return view;
  }

  window.BookReader = {
    open, close,
    isOpen: () => !!current,
    canRead: (format) => S.READABLE_FORMATS.includes(String(format || "").toLowerCase()),
    pdfInfo, djvuInfo, getSettings, setSettings, getProgress, forgetProgress,
    setProgress: saveProgress, // also used by the audiobook player
    // Cloud sync: reading positions travel with the library.
    exportProgress: () => readJson(POS_KEY, {}),
    importProgress: (map) => writeJson(POS_KEY, map && typeof map === "object" ? map : {}),
    onProgressChange: (fn) => { progressListener = fn; },
  };
})();
