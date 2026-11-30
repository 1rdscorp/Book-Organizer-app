/* Ebook folder scanning helpers: file-name parsing, EPUB/PDF metadata
 * extraction, genre classification and online title/cover matching.
 * DOM-free so it runs in the browser (window.BookScanner) and in Node tests. */
(function (root) {
  "use strict";
  const L = typeof module !== "undefined" && module.exports ? require("./lib.js") : root.BookLib;

  const EBOOK_EXTENSIONS = ["epub", "pdf", "mobi", "azw", "azw3", "kfx", "fb2", "djvu", "djv", "cbz", "cbr", "lit", "pdb", "ibooks"];
  const SKIP_DIRS = /^(\.|__MACOSX$|\$RECYCLE\.BIN$|System Volume Information$|node_modules$)/i;

  function extOf(name) {
    const m = /\.([a-z0-9]{1,6})$/i.exec(name || "");
    return m ? m[1].toLowerCase() : "";
  }
  function isEbookFile(name) {
    return !String(name).startsWith(".") && EBOOK_EXTENSIONS.includes(extOf(name));
  }

  // ---------- Genre classification ----------
  // Strong genres win over "weak" ones (audience / generic labels).
  const GENRE_RULES = [
    ["Science fiction", /science[\s-]*fiction|sci-?fi|\bsf\b|space opera|dystopi|cyberpunk|time travel|\brobots?\b|\baliens?\b|extraterrestrial|post-?apocalyptic/i],
    ["Fantasy", /fantasy|\bmagic|wizards?|dragons?|witch|\belves\b|sword and sorcery|mythical|fairy tales?/i],
    ["Horror", /horror|ghost stor|vampires?|zombies?|haunted|\bsupernatural/i],
    ["Mystery", /myster|detective|crime fiction|whodunit|sherlock|private investigators?|police procedural|\bmurder/i],
    ["Thriller", /thriller|suspense|espionage|spy stor|\bspies\b/i],
    ["Romance", /romance|love stor|romantic/i],
    ["Historical fiction", /historical (fiction|novel)|fiction,? historical/i],
    ["Comics & graphic novels", /comic|graphic novel|manga|cartoons/i],
    ["Poetry", /poetry|\bpoems?\b/i],
    ["Drama", /\bdrama\b|\bplays\b|playwright|theat(er|re)\b/i],
    ["Biography & memoir", /biograph|memoir|autobiograph|diaries|personal narratives/i],
    ["History", /\bhistory\b|civilization|world war|\bancient\b|medieval|archaeolog/i],
    ["Philosophy", /philosoph|\bethics\b|metaphysics|existential|stoic/i],
    ["Religion & spirituality", /religio|spiritual|\bbible\b|christian|islam|buddhis|theolog|meditation/i],
    ["Psychology", /psycholog|cognitive|neuroscience|mental health|behavioral/i],
    ["Self-help", /self[\s-]help|personal development|\bsuccess\b|motivation|productivity|happiness|\bhabits?\b/i],
    ["Business & economics", /business|economic|\bfinance|investing|management|marketing|entrepreneur|leadership|\bmoney\b/i],
    ["Computers & programming", /computer|programming|software|algorithm|javascript|python|\bjava\b|web development|data science|machine learning|artificial intelligence|database|\blinux\b/i],
    ["Science & nature", /\bscience(?![\s-]*fiction)\b|physics|chemistry|biology|astronomy|cosmology|\bevolution\b|ecology|mathemat|geology|natural history/i],
    ["Health & fitness", /\bhealth\b|fitness|nutrition|\bdiet\b|medicine|medical|exercise|\byoga\b/i],
    ["Cooking", /\bcook|recipes|\bbaking\b|cuisine/i],
    ["Art & design", /\bart\b|\barts\b|design|photograph|painting|architecture|\bmusic\b/i],
    ["Travel", /\btravel|guidebooks?/i],
    ["Politics & society", /politic|sociology|social science|government|feminis|journalism|current events/i],
  ];
  const WEAK_GENRE_RULES = [
    ["Young adult", /young adult|\bteen|\bya\b|adolescen/i],
    ["Children's", /juvenile|children|picture books|nursery/i],
    ["Classics", /classic/i],
    ["Literary fiction", /fiction|novels?\b|literature|short stories/i],
  ];
  const ALL_GENRES = GENRE_RULES.concat(WEAK_GENRE_RULES).map((r) => r[0]);
  const WEAK_GENRES = WEAK_GENRE_RULES.map((r) => r[0]);

  /** Map messy subject lists (Open Library subjects, Google categories, EPUB dc:subject) to one shelf-friendly genre. */
  function classifyGenre(subjects) {
    const list = (Array.isArray(subjects) ? subjects : [subjects]).filter(Boolean).map(String);
    if (!list.length) return { genre: "", strong: false };
    // An exact category name (e.g. a folder called "Fantasy") wins outright.
    for (const s of list) {
      const exact = ALL_GENRES.find((g) => g.toLowerCase() === s.trim().toLowerCase());
      if (exact) return { genre: exact, strong: !WEAK_GENRES.includes(exact) };
    }
    // Highest number of matching subjects wins; ties go to the earlier (more specific) rule.
    const best = (rules) => {
      let top = null, topScore = 0;
      for (const [genre, re] of rules) {
        const score = list.reduce((n, s) => n + (re.test(s) ? 1 : 0), 0);
        if (score > topScore) { top = genre; topScore = score; }
      }
      return top;
    };
    const strong = best(GENRE_RULES);
    if (strong) return { genre: strong, strong: true };
    const weak = best(WEAK_GENRE_RULES);
    return { genre: weak || "", strong: false };
  }

  // ---------- File-name parsing ----------
  const NAME_PARTICLES = /^(van|von|der|den|de|da|di|del|della|du|le|la|bin|ibn|al|el|st\.?)$/i;
  const TITLE_WORDS = /^(the|a|an|of|and|in|on|to|for|with|from|at|is|my|your|how|what|why|when|who|guide|book|introduction|handbook|volume|vol|edition|series|part)$/i;

  const FOLDER_WORDS = /^(books?|e-?books?|library|collection|downloads?|documents?|calibre|kindle|reading|misc|new|old|other|various|unsorted|archive|files|pdfs?|epubs?|stuff|backup|desktop)$/i;
  function isGenreName(s) {
    const t = String(s).trim().toLowerCase();
    return ALL_GENRES.some((g) => g.toLowerCase() === t);
  }

  function looksLikePerson(s) {
    s = String(s || "").trim();
    if (!s || s.length > 60 || /\d/.test(s)) return false;
    if (isGenreName(s)) return false;
    if (/^[^,]+,\s*[^,]+$/.test(s) && s.split(/\s+/).length <= 5) {
      return s.split(/[\s,]+/).filter(Boolean).every((w) => /^\p{Lu}/u.test(w) || NAME_PARTICLES.test(w));
    }
    const multi = s.split(/\s*(?:&|\band\b|;)\s*/i);
    if (multi.length > 1 && multi.length <= 3) return multi.every((p) => looksLikePerson(p));
    const words = s.split(/\s+/);
    if (words.length < 2 || words.length > 5) return false;
    if (words.some((w) => TITLE_WORDS.test(w))) return false;
    return words.every((w) => /^\p{Lu}[\p{L}'’-]*\.?$/u.test(w) || /^(\p{Lu}\.)+$/u.test(w) || NAME_PARTICLES.test(w));
  }
  function personScore(s) {
    if (!looksLikePerson(s)) return 0;
    let score = 1;
    if (/\b\p{Lu}\./u.test(s)) score += 1; // initials: "J. R. R. Tolkien"
    if (/,/.test(s)) score += 1; // "Tolkien, J. R. R."
    if (s.split(/\s+/).length <= 3) score += 0.5;
    return score;
  }
  /** "Tolkien, J. R. R." -> "J. R. R. Tolkien" */
  function flipName(s) {
    const m = /^([^,]+),\s*([^,]+)$/.exec(String(s).trim());
    return m && !/\s(and|&)\s/i.test(s) ? m[2] + " " + m[1] : String(s).trim();
  }
  function smartTitleCase(s) {
    if (s !== s.toLowerCase() && s !== s.toUpperCase()) return s;
    const small = /^(a|an|the|of|and|or|in|on|to|for|with|at|by|from|but|nor)$/i;
    return s.toLowerCase().replace(/[\p{L}\d'’]+/gu, (w, i) => (i > 0 && small.test(w) ? w : w[0].toUpperCase() + w.slice(1)));
  }

  /** Guess title/author/year/ISBN from a relative path like "Books/Fantasy/Tolkien - The Hobbit (1937).epub". */
  function parseFilename(path) {
    const parts = String(path || "").split(/[\\/]/).filter(Boolean);
    const file = parts.pop() || "";
    const dirs = parts;
    const base = file.replace(/\.[a-z0-9]{1,6}$/i, "");
    let name = base;
    if (!/[\s_]/.test(name) && /[a-z]-[a-z]/i.test(name)) name = name.replace(/-/g, " "); // "clean-code"
    if (!/\s/.test(name)) name = name.replace(/[_.]+/g, " ");
    name = name.replace(/_/g, " ");
    if (name === name.toLowerCase()) name = smartTitleCase(name);

    let isbn = "";
    const isbnMatch = /(?:^|[^\d])((?:97[89][\d-]{10,14})|(?:\d[\d-]{8,11}[\dXx]))(?:[^\d]|$)/.exec(name);
    if (isbnMatch && L.isValidIsbn(isbnMatch[1])) {
      isbn = L.normalizeIsbn(isbnMatch[1]);
      name = name.replace(isbnMatch[1], " ");
    }
    let year = null;
    const yearMatch = /[([]\s*((?:1[5-9]|20)\d{2})\s*[)\]]/.exec(name) || /(?:^|\s)((?:1[5-9]|20)\d{2})\s*$/.exec(name);
    if (yearMatch && name.replace(yearMatch[0], "").trim()) { year = Number(yearMatch[1]); name = name.replace(yearMatch[0], " "); }

    name = name
      .replace(/\[[^\]]*\]|\{[^}]*\}/g, " ") // [retail], {calibre}
      .replace(/\((?:z-?lib(?:rary)?(?:\.\w+)?|libgen[^)]*|epub|pdf|mobi|retail|ebook|scan|ocr|v\d[^)]*|\d+(?:st|nd|rd|th) ed(?:ition)?[^)]*)\)/gi, " ")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/^[-–—,:;\s]+|[-–—,:;\s]+$/g, "");

    let title = name, author = "";
    const byMatch = /^(.+?)\s+by\s+(.+)$/i.exec(name);
    const segs = name.split(/\s+[-–—]\s+|\s*--\s*/).map((s) => s.trim()).filter(Boolean);
    if (byMatch && looksLikePerson(byMatch[2])) {
      title = byMatch[1]; author = byMatch[2];
    } else if (segs.length >= 2) {
      const first = segs[0], last = segs[segs.length - 1];
      if (personScore(last) > personScore(first)) {
        author = last; title = segs.slice(0, -1).join(": ");
      } else if (personScore(first) > 0) {
        author = first; title = segs.slice(1).join(": ");
      } else {
        title = segs.join(": ");
      }
    }
    // "Title (Author)" — common in some libraries.
    const paren = /^(.+?)\s*\(([^()]+)\)\s*$/.exec(title);
    if (!author && paren && looksLikePerson(paren[2])) { title = paren[1]; author = paren[2]; }

    // Folder hints: genre folders and author folders.
    let genreHint = "", authorHint = "";
    for (const d of dirs.slice().reverse()) {
      const label = d.replace(/[_]+/g, " ").trim();
      const g = classifyGenre([label]);
      if (!genreHint && g.genre && (g.strong || isGenreName(label))) genreHint = g.genre;
      const generic = label.split(/\s+/).some((w) => FOLDER_WORDS.test(w));
      if (!authorHint && !g.genre && !generic && looksLikePerson(label)) authorHint = label;
    }
    if (!author && authorHint) author = authorHint;
    title = title.replace(/\s+(?:#\d+|\d{1,2})$/, "").trim(); // trailing series index
    return {
      title: smartTitleCase(title || name || (isbn ? "" : base)),
      author: author ? flipName(smartTitleCase(author)) : "",
      year,
      isbn,
      genreHint,
      format: extOf(file),
      folder: dirs.join("/"),
    };
  }

  // ---------- ZIP / EPUB ----------
  async function inflateRaw(bytes) {
    if (typeof DecompressionStream === "undefined") throw new Error("DecompressionStream unsupported");
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  async function readZipDirectory(blob) {
    const tailSize = Math.min(blob.size, 65557);
    const tail = new DataView(await blob.slice(blob.size - tailSize).arrayBuffer());
    let eocd = -1;
    for (let i = tail.byteLength - 22; i >= 0; i--) {
      if (tail.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error("Not a zip file");
    const count = tail.getUint16(eocd + 10, true);
    const cdSize = tail.getUint32(eocd + 12, true);
    const cdOffset = tail.getUint32(eocd + 16, true);
    if (cdOffset === 0xffffffff) throw new Error("ZIP64 not supported");
    const cd = new DataView(await blob.slice(cdOffset, cdOffset + cdSize).arrayBuffer());
    const dec = new TextDecoder();
    const entries = [];
    for (let p = 0, n = 0; n < count && p + 46 <= cd.byteLength; n++) {
      if (cd.getUint32(p, true) !== 0x02014b50) break;
      const nameLen = cd.getUint16(p + 28, true);
      const extraLen = cd.getUint16(p + 30, true);
      const commentLen = cd.getUint16(p + 32, true);
      entries.push({
        name: dec.decode(new Uint8Array(cd.buffer, cd.byteOffset + p + 46, nameLen)),
        method: cd.getUint16(p + 10, true),
        compressedSize: cd.getUint32(p + 20, true),
        size: cd.getUint32(p + 24, true),
        offset: cd.getUint32(p + 42, true),
      });
      p += 46 + nameLen + extraLen + commentLen;
    }
    return entries;
  }

  async function readZipEntry(blob, entry) {
    const head = new DataView(await blob.slice(entry.offset, entry.offset + 30).arrayBuffer());
    if (head.getUint32(0, true) !== 0x04034b50) throw new Error("Bad local header");
    const start = entry.offset + 30 + head.getUint16(26, true) + head.getUint16(28, true);
    const data = new Uint8Array(await blob.slice(start, start + entry.compressedSize).arrayBuffer());
    if (entry.method === 0) return data;
    if (entry.method === 8) return inflateRaw(data);
    throw new Error("Unsupported compression " + entry.method);
  }

  function decodeXml(s) {
    return String(s)
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
      .replace(/<[^>]+>/g, "")
      .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
      .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
      .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&")
      .replace(/\s+/g, " ")
      .trim();
  }

  const JUNK_VALUE = /^(unknown|untitled|none|n\/a|anonymous|author|title|book|document\d*|microsoft word.*|.*\.(docx?|rtf|txt|indd|qxd|pdf|epub|tex|dvi)|calibre.*|adobe.*|\(?null\)?)$/i;
  function cleanValue(s) {
    s = String(s || "").replace(/\s+/g, " ").trim();
    if (s.length < 2 || s.length > 250 || JUNK_VALUE.test(s) || !/\p{L}/u.test(s)) return "";
    // Reject strings that are mostly control/garbage characters (e.g. encrypted PDF metadata).
    const bad = (s.match(/[\u0000-\u001f\u007f-\u009f�]/g) || []).length;
    return bad > s.length * 0.05 ? "" : s;
  }

  /** Parse the <metadata> block of an EPUB package (.opf) document. */
  function parseOpf(xml) {
    const block = (/<(?:\w+:)?metadata\b[\s\S]*?<\/(?:\w+:)?metadata>/i.exec(xml) || [xml])[0];
    const all = (tag) =>
      Array.from(block.matchAll(new RegExp(`<dc:${tag}\\b([^>]*)>([\\s\\S]*?)</dc:${tag}>`, "gi"))).map((m) => ({ attrs: m[1], text: decodeXml(m[2]) }));
    const authors = all("creator")
      .filter((c) => !/role\s*=\s*["'](?!aut)/i.test(c.attrs))
      .map((c) => cleanValue(c.text))
      .filter(Boolean)
      .map(flipName);
    let isbn = "";
    for (const id of all("identifier")) {
      const looksIsbn = /isbn/i.test(id.attrs) || /^(urn:isbn:|isbn:?\s*)?[\d\s-]+[\dXx]$/i.test(id.text);
      if (looksIsbn && L.isValidIsbn(id.text.replace(/^(urn:isbn:|isbn:?)/i, ""))) { isbn = L.normalizeIsbn(id.text.replace(/^(urn:isbn:|isbn:?)/i, "")); break; }
    }
    const date = (all("date")[0] || {}).text || "";
    const year = /\b(1[5-9]|20)\d{2}\b/.exec(date);
    return {
      title: cleanValue((all("title")[0] || {}).text),
      author: Array.from(new Set(authors)).join(", "),
      isbn,
      year: year ? Number(year[0]) : null,
      publisher: cleanValue((all("publisher")[0] || {}).text),
      subjects: all("subject").map((s) => s.text).filter(Boolean),
      language: (all("language")[0] || {}).text || "",
    };
  }

  async function readEpubMetadata(blob) {
    const entries = await readZipDirectory(blob);
    const find = (name) => entries.find((e) => e.name === name) || entries.find((e) => e.name.toLowerCase() === name.toLowerCase());
    const dec = new TextDecoder();
    let opfEntry = null;
    const container = find("META-INF/container.xml");
    if (container) {
      const xml = dec.decode(await readZipEntry(blob, container));
      const m = /full-path\s*=\s*["']([^"']+)["']/i.exec(xml);
      if (m) opfEntry = find(decodeURIComponent(m[1]));
    }
    if (!opfEntry) opfEntry = entries.find((e) => /\.opf$/i.test(e.name));
    if (!opfEntry || opfEntry.size > 4 * 1024 * 1024) return null;
    return parseOpf(dec.decode(await readZipEntry(blob, opfEntry)));
  }

  // ---------- PDF ----------
  function decodePdfLiteral(raw) {
    let out = "";
    for (let i = 0; i < raw.length; i++) {
      const c = raw[i];
      if (c !== "\\") { out += c; continue; }
      const n = raw[++i];
      const map = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", "(": "(", ")": ")", "\\": "\\" };
      if (n in map) out += map[n];
      else if (/[0-7]/.test(n)) {
        let oct = n;
        while (oct.length < 3 && /[0-7]/.test(raw[i + 1])) oct += raw[++i];
        out += String.fromCharCode(parseInt(oct, 8));
      } else if (n === "\r" || n === "\n") { if (n === "\r" && raw[i + 1] === "\n") i++; }
      else if (n !== undefined) out += n;
    }
    return decodePdfBytes(out);
  }
  function decodePdfBytes(bin) {
    if (bin.charCodeAt(0) === 0xfe && bin.charCodeAt(1) === 0xff) {
      let s = "";
      for (let i = 2; i + 1 < bin.length; i += 2) s += String.fromCharCode((bin.charCodeAt(i) << 8) | bin.charCodeAt(i + 1));
      return s;
    }
    if (bin.startsWith("ï»¿")) {
      try { return new TextDecoder().decode(Uint8Array.from(bin.slice(3), (ch) => ch.charCodeAt(0))); } catch { /* fall through */ }
    }
    return bin;
  }
  function pdfInfoValue(text, key) {
    const lit = new RegExp(`/${key}\\s*\\(((?:\\\\[\\s\\S]|[^\\\\)])*)\\)`).exec(text);
    if (lit) return decodePdfLiteral(lit[1]);
    const hex = new RegExp(`/${key}\\s*<([0-9A-Fa-f\\s]+)>`).exec(text);
    if (hex) {
      const h = hex[1].replace(/\s+/g, "");
      let bin = "";
      for (let i = 0; i + 1 < h.length; i += 2) bin += String.fromCharCode(parseInt(h.substr(i, 2), 16));
      return decodePdfBytes(bin);
    }
    return "";
  }
  /** Best-effort PDF title/author from XMP metadata or the document Info dictionary. */
  async function readPdfMetadata(blob) {
    const chunk = 256 * 1024;
    const parts = [blob.slice(0, chunk)];
    if (blob.size > chunk) parts.push(blob.slice(Math.max(chunk, blob.size - chunk)));
    const buffers = await Promise.all(parts.map((p) => p.arrayBuffer()));
    const latin = buffers.map((b) => new TextDecoder("latin1").decode(b)).join("\n");
    const utf8 = buffers.map((b) => new TextDecoder().decode(b)).join("\n");
    const xmp = (tag) => {
      const m = new RegExp(`<dc:${tag}>[\\s\\S]*?<rdf:li[^>]*>([\\s\\S]*?)</rdf:li>`, "i").exec(utf8);
      return m ? decodeXml(m[1]) : "";
    };
    const title = cleanValue(xmp("title")) || cleanValue(pdfInfoValue(latin, "Title"));
    const author = cleanValue(xmp("creator")) || cleanValue(pdfInfoValue(latin, "Author"));
    return { title, author: author.split(/\s*;\s*/).map(flipName).join(", ") };
  }

  /** Combine file-name guesses with embedded metadata. `file` is a Blob/File. */
  async function extractMetadata(file, relPath) {
    const guess = parseFilename(relPath || file.name);
    const meta = { ...guess, subjects: [], publisher: "", fromFile: false };
    try {
      let embedded = null;
      if (guess.format === "epub") embedded = await readEpubMetadata(file);
      else if (guess.format === "pdf") embedded = await readPdfMetadata(file);
      if (embedded) {
        if (embedded.title && embedded.title.length >= 2) { meta.title = embedded.title; meta.fromFile = true; }
        if (embedded.author) meta.author = embedded.author;
        if (embedded.isbn) meta.isbn = embedded.isbn;
        if (embedded.year) meta.year = embedded.year;
        if (embedded.publisher) meta.publisher = embedded.publisher;
        if (embedded.subjects) meta.subjects = embedded.subjects;
      }
    } catch { /* unreadable / DRM / unusual file: keep the file-name guess */ }
    return meta;
  }

  // ---------- Online matching ----------
  const STOP = new Set(["the", "a", "an", "of", "and", "or", "in", "on", "to", "for", "with", "at", "by", "from", "le", "la", "les", "el", "der", "die", "das", "book", "novel", "edition"]);
  function normText(s) {
    return String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/&/g, " and ").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  }
  function titleTokens(s) {
    const t = normText(s).split(" ").filter((w) => w && !STOP.has(w));
    const words = t.filter((w) => !/^\d+$/.test(w));
    return words.length ? words : t; // keep numbers only when the title is just numbers ("1984")
  }
  function titleSimilarity(query, candidate) {
    const A = new Set(titleTokens(query)), B = new Set(titleTokens(candidate));
    if (!A.size || !B.size) return 0;
    let common = 0;
    for (const t of A) if (B.has(t)) common++;
    return 0.7 * (common / A.size) + 0.3 * (common / B.size);
  }
  function lastNames(authors) {
    return String(authors || "").split(/,|&|\band\b|;/i).map((a) => normText(a).split(" ").filter((w) => w.length > 1).pop()).filter(Boolean);
  }
  function authorAdjustment(queryAuthor, candidateAuthor) {
    const q = lastNames(queryAuthor);
    if (!q.length || !candidateAuthor) return 0;
    const cand = new Set(normText(candidateAuthor).split(" "));
    return q.some((n) => cand.has(n)) ? 0.15 : -0.25;
  }
  function scoreCandidate(query, cand) {
    const bonus = cand.cover ? 0.03 : 0;
    const straight = titleSimilarity(query.title, cand.title);
    const s1 = straight + authorAdjustment(query.author, cand.author);
    // File names are sometimes "Title - Author" instead of "Author - Title": try swapped too.
    if (query.author) {
      const swapped = titleSimilarity(query.author, cand.title);
      const s2 = swapped + authorAdjustment(query.title, cand.author);
      if (s2 > s1) return { score: s2 + bonus, title: swapped };
    }
    return { score: s1 + bonus, title: straight };
  }
  function pickBest(query, candidates) {
    let best = null;
    for (const c of candidates) {
      const s = scoreCandidate(query, c);
      if (s.title >= 0.5 && s.score >= 0.6 && (!best || s.score > best.score)) best = { ...c, score: s.score };
    }
    return best;
  }

  function cleanQueryTitle(title) {
    return String(title || "")
      .replace(/\((?:[^()]*(?:series|book|vol)[^()]*)\)/gi, " ")
      .replace(/\b(?:book|vol(?:ume)?|part|#)\s*\d+\b/gi, " ")
      .replace(/(^|\s)\d{1,2}(?=\s|$)/g, " ")
      .replace(/[:;].*$/, (m) => (m.length > 3 ? m : ""))
      .replace(/\s+/g, " ")
      .trim();
  }

  function fromOpenLibraryDoc(d) {
    const isbn = (d.isbn || []).find((i) => i.length === 13 && L.isValidIsbn(i)) || (d.isbn || []).find((i) => L.isValidIsbn(i)) || "";
    return {
      title: d.title || "",
      author: (d.author_name || []).slice(0, 3).join(", "),
      year: d.first_publish_year || null,
      isbn,
      cover: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-M.jpg` : "",
      pages: d.number_of_pages_median || null,
      publisher: (d.publisher || [])[0] || "",
      subjects: (d.subject || []).slice(0, 40),
      source: "openlibrary",
    };
  }
  function fromGoogleItem(item) {
    const v = item.volumeInfo || {};
    const ids = v.industryIdentifiers || [];
    const isbn = (ids.find((i) => i.type === "ISBN_13") || ids.find((i) => i.type === "ISBN_10") || {}).identifier || "";
    const thumb = (v.imageLinks && (v.imageLinks.thumbnail || v.imageLinks.smallThumbnail)) || "";
    const year = /\d{4}/.exec(v.publishedDate || "");
    return {
      title: v.title || "",
      author: (v.authors || []).slice(0, 3).join(", "),
      year: year ? Number(year[0]) : null,
      isbn,
      cover: thumb.replace(/^http:/, "https:").replace(/&edge=curl/, ""),
      pages: v.pageCount || null,
      publisher: v.publisher || "",
      subjects: v.categories || [],
      source: "googlebooks",
    };
  }

  const OL_FIELDS = "key,title,author_name,first_publish_year,isbn,cover_i,subject,number_of_pages_median,publisher";
  async function searchOpenLibrary(fetchJson, params) {
    const qs = new URLSearchParams({ ...params, limit: params.limit || "8", fields: OL_FIELDS });
    const data = await fetchJson("https://openlibrary.org/search.json?" + qs);
    return ((data && data.docs) || []).map(fromOpenLibraryDoc).filter((c) => c.title);
  }
  async function lookupIsbnOpenLibrary(fetchJson, isbn) {
    const data = await fetchJson(`https://openlibrary.org/api/books?bibkeys=ISBN:${isbn}&format=json&jscmd=data`);
    const d = data && data["ISBN:" + isbn];
    if (!d) return null;
    const year = /\d{4}/.exec(d.publish_date || "");
    return {
      title: d.subtitle ? `${d.title}: ${d.subtitle}` : d.title,
      author: (d.authors || []).map((a) => a.name).slice(0, 3).join(", "),
      year: year ? Number(year[0]) : null,
      isbn,
      cover: (d.cover && (d.cover.medium || d.cover.large)) || "",
      pages: d.number_of_pages || null,
      publisher: ((d.publishers || [])[0] || {}).name || "",
      subjects: (d.subjects || []).map((s) => s.name),
      source: "openlibrary",
    };
  }
  async function searchGoogleBooks(fetchJson, q) {
    const data = await fetchJson("https://www.googleapis.com/books/v1/volumes?maxResults=8&printType=books&q=" + encodeURIComponent(q));
    return ((data && data.items) || []).map(fromGoogleItem).filter((c) => c.title);
  }

  /** Collect candidates from all sources (for the manual "Find online" picker). */
  async function searchCandidates(fetchJson, query) {
    const title = cleanQueryTitle(query.title) || query.title || "";
    const tasks = [];
    if (query.isbn && L.isValidIsbn(query.isbn)) tasks.push(lookupIsbnOpenLibrary(fetchJson, L.normalizeIsbn(query.isbn)).then((c) => (c ? [c] : [])));
    if (title) {
      tasks.push(searchOpenLibrary(fetchJson, query.author ? { title, author: query.author } : { title }));
      tasks.push(searchOpenLibrary(fetchJson, { q: [title, query.author].filter(Boolean).join(" ") }));
      tasks.push(searchGoogleBooks(fetchJson, [title, query.author].filter(Boolean).join(" ")));
    }
    const results = await Promise.allSettled(tasks);
    const seen = new Set();
    const all = [];
    for (const r of results) {
      if (r.status !== "fulfilled") continue;
      for (const c of r.value) {
        const key = normText(c.title) + "|" + lastNames(c.author)[0] + "|" + (c.cover ? 1 : 0);
        if (seen.has(key)) continue;
        seen.add(key);
        all.push({ ...c, score: scoreCandidate(query, c).score });
      }
    }
    return all.sort((a, b) => b.score - a.score);
  }

  /** Automatic matching for imported files: try ISBN, then progressively looser searches. */
  async function findBestMatch(fetchJson, query) {
    if (query.isbn && L.isValidIsbn(query.isbn)) {
      try {
        const c = await lookupIsbnOpenLibrary(fetchJson, L.normalizeIsbn(query.isbn));
        if (c && c.title) return { ...c, score: 1 };
      } catch { /* fall through to search */ }
    }
    const title = cleanQueryTitle(query.title) || query.title;
    if (!title) return null;
    const attempts = [
      () => searchOpenLibrary(fetchJson, query.author ? { title, author: query.author } : { title }),
      () => searchOpenLibrary(fetchJson, { q: [title, query.author].filter(Boolean).join(" ") }),
      () => searchGoogleBooks(fetchJson, [title, query.author].filter(Boolean).join(" ")),
    ];
    let lastError = null, anySucceeded = false;
    for (let i = 0; i < attempts.length; i++) {
      try {
        const best = pickBest(query, await attempts[i]());
        anySucceeded = true;
        if (!best) continue;
        // Matched but no cover picture: borrow one from the same book on Google Books.
        if (!best.cover && i < attempts.length - 1) {
          try {
            const alt = pickBest({ title: best.title, author: best.author }, await attempts[attempts.length - 1]());
            if (alt && alt.cover) best.cover = alt.cover;
          } catch { /* keep the match without a cover */ }
        }
        return best;
      } catch (err) { lastError = err; }
    }
    if (!anySucceeded && lastError) throw lastError;
    return null;
  }

  const api = {
    EBOOK_EXTENSIONS, SKIP_DIRS, extOf, isEbookFile, classifyGenre, ALL_GENRES, isGenreName,
    looksLikePerson, parseFilename, flipName, readZipDirectory, readZipEntry, parseOpf, readEpubMetadata,
    readPdfMetadata, extractMetadata, titleSimilarity, scoreCandidate, pickBest, cleanQueryTitle,
    searchCandidates, findBestMatch,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BookScanner = api;
})(typeof window !== "undefined" ? window : globalThis);
