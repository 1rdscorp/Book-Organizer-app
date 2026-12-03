/* Ebook and audiobook folder scanning helpers: file-name parsing, EPUB/PDF/audio metadata
 * extraction, grouping audio tracks into audiobooks, genre classification and online
 * title/cover matching. DOM-free so it runs in the browser (window.BookScanner) and in Node tests. */
(function (root) {
  "use strict";
  const isNode = typeof module !== "undefined" && module.exports;
  const L = isNode ? require("./lib.js") : root.BookLib;
  const A = isNode ? require("./audiometa.js") : root.AudioMeta;
  const D = isNode ? require("./djvu.js") : root.DjvuInfo;

  const EBOOK_EXTENSIONS = ["epub", "pdf", "mobi", "azw", "azw3", "kfx", "fb2", "djvu", "djv", "cbz", "cbr", "lit", "pdb", "ibooks"];
  const AUDIO_EXTENSIONS = L.AUDIO_FORMATS;
  const SKIP_DIRS = /^(\.|__MACOSX$|\$RECYCLE\.BIN$|System Volume Information$|node_modules$)/i;

  function extOf(name) {
    const m = /\.([a-z0-9]{1,6})$/i.exec(name || "");
    return m ? m[1].toLowerCase() : "";
  }
  function isEbookFile(name) {
    return !String(name).startsWith(".") && EBOOK_EXTENSIONS.includes(extOf(name));
  }
  function isAudioFile(name) {
    return !String(name).startsWith(".") && AUDIO_EXTENSIONS.includes(extOf(name));
  }
  /** Files that become books: ebooks and audiobook tracks. */
  function isLibraryFile(name) {
    return isEbookFile(name) || isAudioFile(name);
  }
  /** Pictures that can be an audiobook folder's cover (cover.jpg, folder.jpg…). */
  function isImageFile(name) {
    return !String(name).startsWith(".") && /\.(jpe?g|png|webp|gif|bmp)$/i.test(name);
  }

  // ---------- Genre classification ----------
  // Strong genres win over "weak" ones (audience / generic labels).
  const GENRE_RULES = [
    ["Science fiction", /science[\s-]*fiction|sci-?fi|\bsf\b|space opera|dystopi|cyberpunk|time travel|\brobots?\b|\baliens?\b|extraterrestrial|post-?apocalyptic|фантастик|киберпанк|антиутопи|постапокалип|космическая опера|попаданц/i],
    ["Fantasy", /fantasy|\bmagic|wizards?|dragons?|witch|\belves\b|sword and sorcery|mythical|fairy tales?|фэнтези|фентези|волшебн|магия|магическ|драконы|эльфы/i],
    ["Horror", /horror|ghost stor|vampires?|zombies?|haunted|\bsupernatural|ужас|хоррор|мистик|вампир|зомби|призрак/i],
    ["Mystery", /myster|detective|crime fiction|whodunit|sherlock|private investigators?|police procedural|\bmurder|детектив|криминальн|расследовани/i],
    ["Thriller", /thriller|suspense|espionage|spy stor|\bspies\b|триллер|боевик|шпионск/i],
    ["Romance", /romance|love stor|romantic|любовн|романтическ|романтика/i],
    ["Historical fiction", /historical (fiction|novel)|fiction,? historical|историческ\S* (роман|проза)/i],
    ["Comics & graphic novels", /comic|graphic novel|manga|cartoons|комикс|манга/i],
    ["Poetry", /poetry|\bpoems?\b|поэзи|стихи|стихотворени/i],
    ["Drama", /\bdrama\b|\bplays\b|playwright|theat(er|re)\b|драматурги|пьес[аы]|^драма$/i],
    ["Biography & memoir", /biograph|memoir|autobiograph|diaries|personal narratives|биограф|мемуар|воспоминани|автобиограф/i],
    ["History", /\bhistory\b|civilization|world war|\bancient\b|medieval|archaeolog|история|историческ/i],
    ["Philosophy", /philosoph|\bethics\b|metaphysics|existential|stoic|философ/i],
    ["Religion & spirituality", /religio|spiritual|\bbible\b|christian|islam|buddhis|theolog|meditation|религи|духовн|библия|православ|христиан|ислам|буддизм|богослов|эзотерик/i],
    ["Psychology", /psycholog|cognitive|neuroscience|mental health|behavioral|психолог/i],
    ["Self-help", /self[\s-]help|personal development|\bsuccess\b|motivation|productivity|happiness|\bhabits?\b|саморазвити|личностный рост|мотиваци|продуктивност|привычк/i],
    ["Business & economics", /business|economic|\bfinance|investing|management|marketing|entrepreneur|leadership|\bmoney\b|бизнес|экономик|финанс|инвестиц|менеджмент|маркетинг|предпринимат|лидерств/i],
    ["Computers & programming", /computer|programming|software|algorithm|javascript|python|\bjava\b|web development|data science|machine learning|artificial intelligence|database|\blinux\b|программировани|компьютер|информатик|алгоритм|базы данных|машинное обучение|искусственный интеллект/i],
    ["Science & nature", /\bscience(?![\s-]*fiction)\b|physics|chemistry|biology|astronomy|cosmology|\bevolution\b|ecology|mathemat|geology|natural history|научно-популяр|физика|химия|биология|астрономи|математик|геологи|эволюци|естествознани/i],
    ["Health & fitness", /\bhealth\b|fitness|nutrition|\bdiet\b|medicine|medical|exercise|\byoga\b|здоровь|медицин|фитнес|питание|диет|йога/i],
    ["Cooking", /\bcook|recipes|\bbaking\b|cuisine|кулинари|рецепт|выпечк/i],
    ["Art & design", /\bart\b|\barts\b|design|photograph|painting|architecture|\bmusic\b|искусств|дизайн|фотографи|живопис|архитектур|музык/i],
    ["Travel", /\btravel|guidebooks?|путешестви|путеводител/i],
    ["Politics & society", /politic|sociology|social science|government|feminis|journalism|current events|политик|социологи|обществ|журналистик/i],
  ];
  const WEAK_GENRE_RULES = [
    ["Young adult", /young adult|\bteen|\bya\b|adolescen|подростк|молод[её]жн/i],
    ["Children's", /juvenile|children|picture books|nursery|детск|сказк|для детей/i],
    ["Classics", /classic|классик/i],
    ["Literary fiction", /fiction|novels?\b|literature|short stories|проза|художественн|литератур|роман|рассказ|повест|новелл/i],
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
  const NAME_PARTICLES = /^(van|von|der|den|de|da|di|del|della|du|le|la|bin|ibn|al|el|st\.?|фон|ван|де|ибн|оглы|кызы)$/i;
  const TITLE_WORDS = /^(the|a|an|of|and|in|on|to|for|with|from|at|is|my|your|how|what|why|when|who|guide|book|introduction|handbook|volume|vol|edition|series|part|и|в|во|на|с|со|о|об|обо|по|к|ко|из|от|до|за|под|над|про|без|для|или|как|что|это|не|ни|у|же|книга|часть|том|глава|руководство|введение|сборник|серия|выпуск|издание|роман|повесть|рассказы|избранное|аудиокнига)$/i;

  const FOLDER_WORDS = /^(books?|e-?books?|audio-?books?|audio|audible|mp3|library|collection|downloads?|documents?|calibre|kindle|reading|misc|new|old|other|various|unsorted|archive|files|pdfs?|epubs?|stuff|backup|desktop|книги|книга|библиотека|коллекция|загрузки|документы|разное|новое|новые|старое|архив|файлы|аудиокниги|аудиокнига|аудио|литература|чтение|прочее|электронные)$/i;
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
  /**
   * Put names in "first name last name" order: "Tolkien, J. R. R." / "Tolkien J.R.R." -> "J. R. R. Tolkien",
   * "Булгаков М. А." -> "М. А. Булгаков", "Булгаков Михаил Афанасьевич" -> "Михаил Афанасьевич Булгаков".
   */
  function flipName(input) {
    const s = String(input).trim();
    const m = /^([^,]+),\s*([^,]+)$/.exec(s);
    if (m) return /\s(and|&|и)\s/i.test(s) ? s : m[2] + " " + m[1];
    const initials = /^(\p{Lu}\p{Ll}[\p{Ll}'’]*(?:-\p{Lu}\p{Ll}+)?)\s+((?:\p{Lu}\.\s?){1,3})$/u.exec(s);
    if (initials) return initials[2].trim().replace(/\.(?=\p{Lu})/gu, ". ") + " " + initials[1];
    const patronymic = /^(\p{Lu}\p{Ll}+(?:-\p{Lu}\p{Ll}+)?)\s+(\p{Lu}\p{Ll}+)\s+(\p{Lu}\p{Ll}+(?:вич|вна|ична|инична|ьич))$/u.exec(s);
    if (patronymic) return `${patronymic[2]} ${patronymic[3]} ${patronymic[1]}`;
    return s;
  }
  function smartTitleCase(s) {
    if (s !== s.toLowerCase() && s !== s.toUpperCase()) return s;
    // Russian titles use sentence case: "Мастер и Маргарита", not "Мастер И Маргарита".
    if (L.scriptOf(s) === "cyrillic") {
      return s.toLowerCase().replace(/(^|[.!?:]\s+|\s[-–—]\s+)(\p{L})/gu, (m, pre, ch) => pre + ch.toUpperCase());
    }
    const small = /^(a|an|the|of|and|or|in|on|to|for|with|at|by|from|but|nor)$/i;
    return s.toLowerCase().replace(/[\p{L}\d'’]+/gu, (w, i) => (i > 0 && small.test(w) ? w : w[0].toUpperCase() + w.slice(1)));
  }
  // Words that put a number in a series: "Book 3", "Vol. 2", "Том 1", "Книга 2".
  const SERIES_WORD = "(?:#|№|book|bk|vol|volume|part|no|том|т|книга|кн|часть|ч)";
  const EDITION_WORDS = /\b(edition|anniversary|unabridged|abridged|illustrated|annotated|reprint|revised|издание|переиздание)\b/i;
  // "(Аудиокнига)", "[Unabridged]", "(128 kbps)"… in audiobook file and folder names.
  const AUDIO_NOISE = /\s*[([]\s*(?:аудиокнига|аудиоспектакль|audio ?book|unabridged|abridged|mp3|m4b|\d{2,3}\s*kbps)\s*[)\]]\s*/gi;
  const READ_BY = /\s*[([]\s*(?:read by|narrated by|narrator|читает|читают|чтец|исполнитель|исп\.)\s*:?\s*([^()[\]]{3,60})[)\]]\s*/i;

  /**
   * Guess title/author/year/ISBN from a relative path like "Books/Fantasy/Tolkien - The Hobbit (1937).epub".
   * With { folder: true } the last part is a folder name (an audiobook's folder), not a file.
   */
  function parseFilename(path, { folder = false } = {}) {
    const parts = String(path || "").split(/[\\/]/).filter(Boolean).map(L.repairMojibake);
    const file = parts.pop() || "";
    const dirs = parts;
    const base = folder ? file : file.replace(/\.[a-z0-9]{1,6}$/i, "");
    // "index.djvu", "book.pdf"…: a generic file name says nothing; the folder name does.
    let name = /^(index|main|book|document|file|text|title|default)$/i.test(base.trim()) && dirs.length &&
      !dirs[dirs.length - 1].split(/\s+/).some((w) => FOLDER_WORDS.test(w)) ? dirs[dirs.length - 1] : base;
    let narrator = "";
    const readBy = READ_BY.exec(name);
    if (readBy) { narrator = readBy[1].trim(); name = name.replace(readBy[0], " "); }
    name = name.replace(AUDIO_NOISE, " ").trim() || name;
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

    // Series in brackets anywhere: "Pratchett - [Discworld 08] - Guards! Guards!", "[Дозоры-1]".
    let series = "", seriesIndex = null;
    const bracket = new RegExp(`\\[\\s*([^\\[\\]]*?\\p{L}[^\\[\\]]*?)[\\s,_-]+(?:${SERIES_WORD}\\.?\\s*)?(\\d{1,3}(?:\\.\\d)?)\\s*\\]`, "iu").exec(name);
    if (bracket && !/^(retail|ebook|epub|pdf|mobi|scan|ocr|v)$/i.test(bracket[1].trim())) {
      series = bracket[1].trim(); seriesIndex = Number(bracket[2]); name = name.replace(bracket[0], " ");
    }

    name = name
      .replace(/\[[^\]]*\]|\{[^}]*\}/g, " ") // [retail], {calibre}
      .replace(/\((?:z-?lib(?:rary)?(?:\.\w+)?|libgen[^)]*|epub|pdf|mobi|retail|ebook|scan|ocr|v\d[^)]*|\d+(?:st|nd|rd|th) ed(?:ition)?[^)]*)\)/gi, " ")
      .replace(/\s+/g, " ")
      .replace(/\s[-–—](?:\s+[-–—])+\s/g, " - ") // "Author - - Title" after removing "[…]"
      .trim()
      .replace(/^[-–—,:;\s]+|[-–—,:;\s]+$/g, "");

    let title = name, author = "";
    let titleSegs = null;
    const byMatch = /^(.+?)\s+by\s+(.+)$/i.exec(name);
    const segs = name.split(/\s+[-–—]\s+|\s*--\s*/).map((s) => s.trim()).filter(Boolean);
    if (byMatch && looksLikePerson(byMatch[2])) {
      title = byMatch[1]; author = byMatch[2];
    } else if (segs.length >= 2) {
      const first = segs[0], last = segs[segs.length - 1];
      if (personScore(last) > personScore(first)) {
        author = last; titleSegs = segs.slice(0, -1);
      } else if (personScore(first) > 0) {
        author = first; titleSegs = segs.slice(1);
      } else {
        titleSegs = segs;
      }
      // "Discworld 08 - Guards! Guards!", "Mistborn, Book 1 - The Final Empire", "08 - Guards! Guards!"
      if (titleSegs.length >= 2 && !EDITION_WORDS.test(titleSegs.slice(1).join(" "))) {
        const lead = new RegExp(`^(.*?\\p{L}.*?)[\\s,]+(?:${SERIES_WORD}\\.?\\s*)?#?(\\d{1,2}(?:\\.\\d)?)$`, "iu").exec(titleSegs[0]);
        const bare = /^#?(\d{1,3})$/.exec(titleSegs[0]);
        if (lead && !series && !isGenreName(lead[1])) { series = lead[1].trim(); seriesIndex = Number(lead[2]); titleSegs = titleSegs.slice(1); }
        else if (bare) { seriesIndex = Number(bare[1]); titleSegs = titleSegs.slice(1); }
      }
      title = titleSegs.join(": ");
    }
    // "Дозоры 1. Ночной дозор": series and number, then the title.
    const dotted = /^(\p{L}[^.:]{1,60}?)\s+(\d{1,2})\.\s+(\p{L}.{1,200})$/u.exec(title);
    if (dotted && !series && author && !/^(глава|chapter|часть|part|том|книга|book|vol|урок|lesson)$/i.test(dotted[1])) {
      series = dotted[1].trim(); seriesIndex = Number(dotted[2]); title = dotted[3].trim();
    }
    // "Guards! Guards! (Discworld #8)", "The Way of Kings (The Stormlight Archive, Book 1)"
    if (!series) {
      const sp = L.splitSeries(title);
      if (sp.series) { title = sp.title; series = sp.series; seriesIndex = sp.index; }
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
      if (!authorHint && !g.genre && !generic && !/^(cd|disc|disk|диск|часть|part)\s*\d/i.test(label) && looksLikePerson(label)) authorHint = label;
    }
    if (!author && authorHint) author = authorHint;
    // "Discworld/08 - Guards! Guards!": numbered files in a folder named after the series.
    if (!series && seriesIndex != null && dirs.length) {
      const d = dirs[dirs.length - 1].replace(/_+/g, " ").trim();
      const g = classifyGenre([d]);
      const generic = d.split(/\s+/).some((w) => FOLDER_WORDS.test(w));
      if (/\p{L}/u.test(d) && !g.genre && !generic && !DISC_DIR.test(d) && !looksLikePerson(d) && d !== authorHint) series = d.replace(/^\d+\s*[-.]\s*/, "");
    }
    // Trailing series index ("Dune 2"), but not a volume number ("Book 2", "Том 1").
    title = title.replace(/(?<!(?:^|\s)(?:book|vol|volume|part|том|книга|часть|кн|т)\.?)\s+(?:#\d+|\d{1,2})$/i, "").trim();
    return {
      title: smartTitleCase(title || name || (isbn ? "" : base)),
      author: author ? flipName(smartTitleCase(author)) : "",
      year,
      isbn,
      genreHint,
      narrator,
      series: series ? smartTitleCase(series) : "",
      seriesIndex: series ? seriesIndex : null,
      format: folder ? "" : extOf(file),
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

  /** Decode an XML document's bytes: byte-order mark, then the declared encoding, then UTF-8 or a guessed Cyrillic code page. */
  function decodeMarkup(bytes) {
    if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff) || (bytes[0] === 0xef && bytes[1] === 0xbb)) return L.decodeText(bytes);
    const head = new TextDecoder("latin1").decode(bytes.subarray(0, 200));
    const enc = (/^\s*<\?xml[^>]*encoding\s*=\s*["']([\w.:-]+)["']/i.exec(head) || [])[1];
    if (enc && !/^utf-?8$/i.test(enc)) {
      try { return new TextDecoder(enc).decode(bytes); } catch { /* unknown name: guess below */ }
    }
    return L.decodeLegacy(bytes, "utf-8");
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

  /** The first valid ISBN printed in a text (a copyright page): "ISBN 978-5-17-090456-6", "eISBN: 0-306-40615-2". */
  function findIsbnInText(text) {
    const re = /\b(?:e-?)?isbn(?:-?1[03])?[^\dA-Za-z\n]{0,12}((?:97[89][\s‐-]?)?\d[\d\s‐-]{7,15}[\dXx])(?![\d])/gi;
    for (const m of String(text || "").matchAll(re)) {
      const v = L.normalizeIsbn(m[1].replace(/[\s‐]/g, ""));
      if (L.isValidIsbn(v)) return v;
    }
    return "";
  }
  const JUNK_VALUE = /^(unknown|untitled|none|n\/a|anonymous|author|title|book|document\d*|microsoft word.*|.*\.(docx?|rtf|txt|indd|qxd|pdf|epub|tex|dvi)|calibre.*|adobe.*|\(?null\)?)$/i;
  // Other names that tools, scanners and publishers leave in the title field instead of the book's title.
  const JUNK_TITLE = new RegExp("^(?:" + [
    "untitled[-_ ]?\\d*", "(?:new |blank )?document[-_ ]?\\d*", "doc[-_ ]?\\d+", "book[-_ ]?\\d+", "layout[-_ ]?\\d+", "page[-_ ]?\\d+",
    "microsoft (?:word|powerpoint|excel|publisher)\\b.*", "(?:abbyy|finereader|acrobat|pdf ?creator|pdf ?factory|pdf ?architect|nitro|foxit|ghostscript|quark|indesign|pagemaker|latex|tex output).*",
    "(?:scan|img|image|dsc|dscn|photo)[-_ ]?\\d*", "\\d[\\d\\s._-]*", "[a-z]{0,3}\\d{5,}[a-z\\d]*", "[a-f0-9]{16,}", "[A-Z0-9]{10}",
    "cover", "front ?cover", "title ?page", "copyright", "contents", "table of contents", "print", "preface", "isbn[\\s:\\d-]*", "ebook", "e-book",
    "https?:\\/\\/.*", "www\\..*", "[^\\s@]+@[^\\s@]+\\.[a-z]{2,}",
    ".*\\.(?:docx?|rtf|txt|indd|qxd|qxp|pdf|epub|fb2|mobi|djvu|tex|dvi|odt|pages|ps|eps|ai|psd|tiff?|jpe?g|png|html?|xml|p65|pm\\d)",
    "(?:новый |пустой )?документ[-_ ]?\\d*", "книга[-_ ]?\\d+", "без (?:имени|названия)", "безымянный.*", "обложка", "титул", "содержание", "оглавление", "копирайт",
    // Computer user names that tools write as the "author".
    "admin(?:istrator)?", "user\\d*", "owner", "windows user", "default", "customer", "guest", "pc", "home", "пользователь", "администратор", "владелец",
    // File-name-like identifiers: "MISTBORN_FINAL_EMPIRE_v2", "book_final_2".
    "[\\p{L}\\d]+(?:_[\\p{L}\\d]+)+",
  ].join("|") + ")$", "iu");
  // Placeholder titles/authors that PDF tools write in other languages ("Unknown title", "Untitled"…).
  const JUNK_PLACEHOLDER = /^(неизвестн\S*|без названия|безымянн\S*|sans titre|titre inconnu|inconnu|sin t[ií]tulo|desconocido|unbenannt|unbekannt|senza titolo|sconosciuto|sem t[ií]tulo|desconhecido|bez tytułu|nieznany|naamloos|onbekend|無題|未命名|无标题|제목 없음)(\s+\S+)?$/iu;
  function cleanValue(s) {
    s = L.repairMojibake(String(s || "").replace(/\s+/g, " ").trim());
    if (s.length < 2 || s.length > 250 || JUNK_VALUE.test(s) || JUNK_TITLE.test(s) || JUNK_PLACEHOLDER.test(s) || !/\p{L}/u.test(s)) return "";
    // Reject strings that are mostly control/garbage characters (e.g. encrypted PDF metadata).
    const bad = (s.match(/[\u0000-\u001f\u007f-\u009f�]/g) || []).length;
    return bad > s.length * 0.05 ? "" : s;
  }

  /** A description from a book file: escaped or raw HTML → plain text; placeholder text dropped. */
  function describe(raw) {
    let s = String(raw || "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
    if (/&lt;/i.test(s) && !/<[a-z]/i.test(s)) s = s.replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&quot;/gi, '"').replace(/&amp;/gi, "&");
    const text = L.repairMojibake(L.cleanDescription(s));
    return text.length >= 20 && /\p{L}{3}/u.test(text) && !/^(no description|описание отсутствует|unknown)/i.test(text) ? text : "";
  }
  /** Parse the <metadata> block of an EPUB package (.opf) document. */
  function parseOpf(xml) {
    const block = (/<(?:\w+:)?metadata\b[\s\S]*?<\/(?:\w+:)?metadata>/i.exec(xml) || [xml])[0];
    const all = (tag) =>
      Array.from(block.matchAll(new RegExp(`<dc:${tag}\\b([^>]*)>([\\s\\S]*?)</dc:${tag}>`, "gi"))).map((m) => ({ attrs: m[1], text: decodeXml(m[2]) }));
    // <meta> elements: EPUB 2 name/content pairs (Calibre's series) and EPUB 3 refinements.
    const metas = Array.from(block.matchAll(/<(?:\w+:)?meta\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?meta>)/gi))
      .map((m) => ({ a: attrsOf("<meta " + m[1] + ">"), text: decodeXml(m[2] || "") }));
    const named = (n) => { const m = metas.find((x) => (x.a.name || "").toLowerCase() === n); return m ? m.a.content || "" : ""; };
    const refine = (id, prop) => { const m = id && metas.find((x) => x.a.refines === "#" + id && (x.a.property || "").toLowerCase() === prop); return m ? m.text : ""; };
    const idOf = (attrs) => (/\bid\s*=\s*["']([^"']+)["']/i.exec(attrs) || [])[1] || "";
    // EPUB 3 marks illustrators, translators… with a refining role; EPUB 2 with opf:role.
    const authors = all("creator")
      .filter((c) => !/role\s*=\s*["'](?!aut)/i.test(c.attrs))
      .filter((c) => { const r = refine(idOf(c.attrs), "role"); return !r || /^aut/i.test(r); })
      .map((c) => cleanValue(c.text))
      .filter(Boolean)
      .map(flipName);
    // The main title when an EPUB 3 book lists a subtitle or collection title too.
    const titles = all("title");
    const mainTitle = titles.find((t) => refine(idOf(t.attrs), "title-type") === "main") ||
      titles.find((t) => !/^(subtitle|collection|edition|short)$/i.test(refine(idOf(t.attrs), "title-type"))) || titles[0] || {};
    // Series: Calibre's <meta name="calibre:series">, or EPUB 3 belongs-to-collection.
    let series = cleanValue(named("calibre:series")), seriesIndex = series ? Number(named("calibre:series_index")) || null : null;
    if (!series) {
      const coll = metas.find((x) => (x.a.property || "").toLowerCase() === "belongs-to-collection" &&
        !/^set$/i.test(refine(x.a.id, "collection-type")) && cleanValue(x.text));
      if (coll) { series = cleanValue(coll.text); seriesIndex = Number(refine(coll.a.id, "group-position")) || null; }
    }
    let isbn = "";
    for (const id of all("identifier")) {
      const looksIsbn = /isbn/i.test(id.attrs) || /^(urn:isbn:|isbn:?\s*)?[\d\s-]+[\dXx]$/i.test(id.text);
      if (looksIsbn && L.isValidIsbn(id.text.replace(/^(urn:isbn:|isbn:?)/i, ""))) { isbn = L.normalizeIsbn(id.text.replace(/^(urn:isbn:|isbn:?)/i, "")); break; }
    }
    const date = (all("date")[0] || {}).text || "";
    const year = /\b(1[5-9]|20)\d{2}\b/.exec(date);
    const rawDesc = (new RegExp("<dc:description\\b[^>]*>([\\s\\S]*?)</dc:description>", "i").exec(block) || [])[1] || "";
    return {
      title: cleanValue(mainTitle.text),
      author: Array.from(new Set(authors)).join(", "),
      isbn,
      year: year ? Number(year[0]) : null,
      publisher: cleanValue((all("publisher")[0] || {}).text),
      subjects: all("subject").map((s) => s.text).filter(Boolean),
      language: L.normalizeLanguage((all("language")[0] || {}).text),
      series,
      seriesIndex,
      description: describe(rawDesc),
    };
  }

  // ---------- Shared helpers for embedded covers ----------
  const MAX_COVER_BYTES = 12 * 1024 * 1024;
  function sniffImageType(b) {
    if (!b || b.length < 12) return "";
    if (b[0] === 0xff && b[1] === 0xd8) return "image/jpeg";
    if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
    if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return "image/gif";
    if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45) return "image/webp";
    if (b[0] === 0x42 && b[1] === 0x4d) return "image/bmp";
    return "";
  }
  const IMAGE_EXT = /\.(jpe?g|png|gif|webp|bmp)$/i;
  function attrsOf(tag) {
    const out = {};
    for (const m of String(tag).matchAll(/([\w:.-]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) out[m[1].toLowerCase()] = decodeXml(m[3] ?? m[4] ?? "");
    return out;
  }
  /** Resolve an href relative to a directory inside a zip ("OEBPS/Text/" + "../Images/c.jpg"). */
  function resolveZipPath(dir, href) {
    const clean = String(href || "").split("#")[0].split("?")[0];
    let decoded = clean;
    try { decoded = decodeURIComponent(clean); } catch { /* keep as is */ }
    const parts = (decoded.startsWith("/") ? decoded.slice(1) : dir + decoded).split("/");
    const out = [];
    for (const p of parts) {
      if (p === "..") out.pop();
      else if (p !== "." && p !== "") out.push(p);
    }
    return out.join("/");
  }
  function naturalCompare(a, b) {
    return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
  }

  // ---------- EPUB ----------
  /** Open an EPUB: zip directory, package metadata, manifest, spine and cover location. */
  async function readEpubPackage(blob) {
    const entries = await readZipDirectory(blob);
    const byName = new Map(entries.map((e) => [e.name, e]));
    const byLower = new Map(entries.map((e) => [e.name.toLowerCase(), e]));
    const find = (name) => byName.get(name) || byLower.get(String(name).toLowerCase()) || null;
    let opfEntry = null;
    const container = find("META-INF/container.xml");
    if (container) {
      const xml = decodeMarkup(await readZipEntry(blob, container));
      const m = /full-path\s*=\s*["']([^"']+)["']/i.exec(xml);
      if (m) opfEntry = find(resolveZipPath("", m[1]));
    }
    if (!opfEntry) opfEntry = entries.find((e) => /\.opf$/i.test(e.name));
    if (!opfEntry || opfEntry.size > 4 * 1024 * 1024) throw new Error("No EPUB package document");
    const opfPath = opfEntry.name;
    const opfDir = opfPath.includes("/") ? opfPath.slice(0, opfPath.lastIndexOf("/") + 1) : "";
    const xml = decodeMarkup(await readZipEntry(blob, opfEntry));
    const meta = parseOpf(xml);

    const manifest = new Map();
    for (const m of xml.matchAll(/<(?:\w+:)?item\b[^>]*>/gi)) {
      const a = attrsOf(m[0]);
      if (!a.id || !a.href) continue;
      manifest.set(a.id, { id: a.id, path: resolveZipPath(opfDir, a.href), type: a["media-type"] || "", props: a.properties || "" });
    }
    const spineTag = /<(?:\w+:)?spine\b[^>]*>/i.exec(xml);
    const spineAttrs = spineTag ? attrsOf(spineTag[0]) : {};
    const spine = [];
    for (const m of xml.matchAll(/<(?:\w+:)?itemref\b[^>]*>/gi)) {
      const a = attrsOf(m[0]);
      const item = manifest.get(a.idref);
      if (item && find(item.path)) spine.push({ ...item, linear: a.linear !== "no" });
    }
    const navItem = Array.from(manifest.values()).find((i) => /\bnav\b/.test(i.props));
    const ncxItem = manifest.get(spineAttrs.toc) || Array.from(manifest.values()).find((i) => /ncx/i.test(i.type));

    // Cover image: EPUB 3 property, EPUB 2 <meta name="cover">, <guide>, then a manifest item named "cover".
    const isImage = (i) => i && (/^image\//i.test(i.type) || IMAGE_EXT.test(i.path)) && !/svg/i.test(i.type);
    let coverPath = "";
    const prop = Array.from(manifest.values()).find((i) => /\bcover-image\b/.test(i.props) && isImage(i));
    if (prop) coverPath = prop.path;
    if (!coverPath) {
      const metaCover = Array.from(xml.matchAll(/<(?:\w+:)?meta\b[^>]*>/gi)).map((m) => attrsOf(m[0])).find((a) => a.name === "cover");
      if (metaCover && metaCover.content) {
        const item = manifest.get(metaCover.content) || Array.from(manifest.values()).find((i) => i.path === resolveZipPath(opfDir, metaCover.content));
        if (isImage(item)) coverPath = item.path;
      }
    }
    if (!coverPath) {
      const ref = Array.from(xml.matchAll(/<(?:\w+:)?reference\b[^>]*>/gi)).map((m) => attrsOf(m[0])).find((a) => /cover/i.test(a.type || "") && a.href);
      if (ref) {
        const target = resolveZipPath(opfDir, ref.href);
        if (IMAGE_EXT.test(target)) coverPath = target;
        else if (find(target) && find(target).size < 512 * 1024) {
          const page = decodeMarkup(await readZipEntry(blob, find(target)));
          const img = /<(?:img|(?:\w+:)?image)\b[^>]*>/i.exec(page);
          if (img) {
            const a = attrsOf(img[0]);
            const src = a.src || a["xlink:href"] || a.href;
            if (src) coverPath = resolveZipPath(target.slice(0, target.lastIndexOf("/") + 1), src);
          }
        }
      }
    }
    if (!coverPath) {
      const named = Array.from(manifest.values()).find((i) => isImage(i) && /cover/i.test(i.id + " " + i.path));
      if (named) coverPath = named.path;
    }
    return {
      entries, find, opfPath, opfDir, meta, manifest, spine,
      navPath: navItem ? navItem.path : "",
      ncxPath: ncxItem ? ncxItem.path : "",
      coverPath: coverPath && find(coverPath) ? find(coverPath).name : "",
      read: (path) => {
        const e = find(path);
        if (!e) throw new Error("Missing " + path);
        return readZipEntry(blob, e);
      },
    };
  }

  async function readEpubMetadata(blob, { withCover = false } = {}) {
    const pkg = await readEpubPackage(blob);
    const meta = { ...pkg.meta };
    // No ISBN in the package: look on the copyright page (near the start or the end of the book).
    if (!meta.isbn && pkg.spine.length) {
      const docs = Array.from(new Set([...pkg.spine.slice(0, 5), ...pkg.spine.slice(-3)]));
      for (const item of docs) {
        const e = pkg.find(item.path);
        if (!e || e.size > 512 * 1024) continue;
        try {
          const isbn = findIsbnInText(decodeMarkup(await pkg.read(item.path)).replace(/<[^>]+>/g, " "));
          if (isbn) { meta.isbn = isbn; break; }
        } catch { /* damaged entry */ }
      }
    }
    if (withCover && pkg.coverPath && pkg.find(pkg.coverPath).size <= MAX_COVER_BYTES) {
      try {
        const bytes = await pkg.read(pkg.coverPath);
        const type = sniffImageType(bytes);
        if (type) meta.cover = { bytes, type };
      } catch { /* no cover */ }
    }
    return meta;
  }

  // ---------- MOBI / AZW / AZW3 (Kindle) ----------
  const MOBI_LANGS = { 0x09: "en", 0x19: "ru", 0x22: "uk", 0x23: "be", 0x07: "de", 0x0c: "fr", 0x0a: "es", 0x10: "it", 0x16: "pt", 0x13: "nl", 0x15: "pl", 0x05: "cs", 0x11: "ja", 0x04: "zh", 0x12: "ko", 0x1f: "tr", 0x1d: "sv", 0x14: "no", 0x06: "da", 0x0b: "fi", 0x08: "el", 0x0e: "hu", 0x18: "ro", 0x02: "bg", 0x0d: "he", 0x01: "ar" };
  /** Title, author, ISBN and cover from a Mobipocket/KF8 file's headers (readable even when the text is DRM-protected). */
  async function readMobiMetadata(blob, { withCover = false } = {}) {
    const head = new DataView(await blob.slice(0, 78).arrayBuffer());
    const magic = String.fromCharCode(...new Uint8Array(head.buffer, 60, 8));
    if (!/^(BOOKMOBI|TEXtREAd)$/.test(magic)) throw new Error("Not a Mobipocket file");
    const count = head.getUint16(76);
    const list = new DataView(await blob.slice(78, 78 + count * 8).arrayBuffer());
    const offsets = [];
    for (let i = 0; i < count; i++) offsets.push(list.getUint32(i * 8));
    offsets.push(blob.size);
    const pdbName = L.decodeLegacy(new Uint8Array(head.buffer, 0, 32)).replace(/\0.*$/s, "").replace(/_/g, " ");
    const rec0 = new DataView(await blob.slice(offsets[0], Math.min(offsets[1], offsets[0] + 256 * 1024)).arrayBuffer());
    const meta = { title: "", author: "", isbn: "", year: null, publisher: "", subjects: [], description: "", language: "" };
    if (rec0.byteLength < 24 || String.fromCharCode(rec0.getUint8(16), rec0.getUint8(17), rec0.getUint8(18), rec0.getUint8(19)) !== "MOBI") {
      meta.title = cleanValue(pdbName);
      return meta;
    }
    const headerLen = rec0.getUint32(20);
    const utf8 = rec0.getUint32(28) === 65001;
    // Files marked Windows-1252 often hold Russian text in Windows-1251: guess from the bytes.
    const dec = { decode: (bytes) => (utf8 ? new TextDecoder().decode(bytes) : L.decodeLegacy(bytes)) };
    const bytesAt = (off, len) => new Uint8Array(rec0.buffer, rec0.byteOffset + off, Math.max(0, Math.min(len, rec0.byteLength - off)));
    const fullNameOff = rec0.getUint32(84), fullNameLen = rec0.getUint32(88);
    const firstImage = headerLen >= 0x5c ? rec0.getUint32(108) : 0xffffffff;
    const hasExth = (rec0.getUint32(128) & 0x40) !== 0;
    let title = fullNameOff + fullNameLen <= rec0.byteLength ? dec.decode(bytesAt(fullNameOff, fullNameLen)) : "";
    const authors = [];
    let coverOffset = -1, thumbOffset = -1;
    const exthStart = 16 + headerLen;
    if (hasExth && exthStart + 12 <= rec0.byteLength && String.fromCharCode(...bytesAt(exthStart, 4)) === "EXTH") {
      const n = rec0.getUint32(exthStart + 8);
      let p = exthStart + 12;
      for (let i = 0; i < n && p + 8 <= rec0.byteLength; i++) {
        const type = rec0.getUint32(p), len = rec0.getUint32(p + 4);
        if (len < 8) break;
        const data = bytesAt(p + 8, len - 8);
        const text = () => dec.decode(data).replace(/\0+$/, "").trim();
        if (type === 100) authors.push(text());
        else if (type === 101) meta.publisher = cleanValue(text());
        else if (type === 104) { const v = L.normalizeIsbn(text()); if (L.isValidIsbn(v)) meta.isbn = v; }
        else if (type === 105) meta.subjects.push(text());
        else if (type === 106) { const y = /\b(1[5-9]|20)\d{2}\b/.exec(text()); if (y) meta.year = Number(y[0]); }
        else if (type === 503) title = text() || title;
        else if (type === 103) meta.description = describe(text());
        else if (type === 524) meta.language = L.normalizeLanguage(text());
        else if (type === 201 && data.length >= 4) coverOffset = new DataView(data.buffer, data.byteOffset, 4).getUint32(0);
        else if (type === 202 && data.length >= 4) thumbOffset = new DataView(data.buffer, data.byteOffset, 4).getUint32(0);
        p += len;
      }
    }
    meta.title = cleanValue(title) || cleanValue(pdbName);
    meta.author = Array.from(new Set(authors.map(cleanValue).filter(Boolean).map(flipName))).join(", ");
    // The header's Windows language ID when there's no language record.
    if (!meta.language && rec0.byteLength >= 96) meta.language = MOBI_LANGS[rec0.getUint32(92) & 0xff] || "";
    if (withCover && firstImage !== 0xffffffff) {
      for (const off of [coverOffset, thumbOffset]) {
        if (off < 0 || off === 0xffffffff) continue;
        const idx = firstImage + off;
        if (idx >= count) continue;
        const size = offsets[idx + 1] - offsets[idx];
        if (size <= 0 || size > MAX_COVER_BYTES) continue;
        const bytes = new Uint8Array(await blob.slice(offsets[idx], offsets[idx + 1]).arrayBuffer());
        const type = sniffImageType(bytes);
        if (type) { meta.cover = { bytes, type }; break; }
      }
    }
    return meta;
  }

  // ---------- FB2 (FictionBook) ----------
  const FB2_GENRES = [
    [/^sf_fantasy|fantasy/, "Fantasy"], [/^sf_horror|horror/, "Horror"], [/^sf/, "Science fiction"],
    [/^det|detective/, "Mystery"], [/thriller/, "Thriller"], [/^love/, "Romance"], [/^prose_history/, "Historical fiction"],
    [/^prose_classic|classic/, "Classics"], [/^prose|^literature/, "Literary fiction"], [/^poetry/, "Poetry"],
    [/^dramaturgy/, "Drama"], [/biograph/, "Biography & memoir"], [/^sci_history|history/, "History"],
    [/philosoph/, "Philosophy"], [/^religion/, "Religion & spirituality"], [/psycholog/, "Psychology"],
    [/^comp/, "Computers & programming"], [/^sci/, "Science & nature"], [/cooking/, "Cooking"],
    [/^child/, "Children's"], [/^comics/, "Comics & graphic novels"], [/^business|economic/, "Business & economics"],
  ];
  function decodeFb2(bytes) {
    return decodeMarkup(bytes);
  }
  function parseFb2(text, { withCover = false } = {}) {
    const titleInfo = (/<title-info>([\s\S]*?)<\/title-info>/i.exec(text) || [])[1] || "";
    const pick = (src, tag) => decodeXml((new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, "i").exec(src) || [])[1] || "");
    const authors = Array.from(titleInfo.matchAll(/<author>([\s\S]*?)<\/author>/gi)).map((m) =>
      [pick(m[1], "first-name"), pick(m[1], "middle-name"), pick(m[1], "last-name")].filter(Boolean).join(" ") || pick(m[1], "nickname"));
    const publish = (/<publish-info>([\s\S]*?)<\/publish-info>/i.exec(text) || [])[1] || "";
    const genres = Array.from(titleInfo.matchAll(/<genre\b[^>]*>([\s\S]*?)<\/genre>/gi)).map((m) => decodeXml(m[1]).toLowerCase());
    const isbn = L.normalizeIsbn(pick(publish, "isbn"));
    const year = /\b(1[5-9]|20)\d{2}\b/.exec(pick(titleInfo, "date") || pick(publish, "year"));
    // <sequence name="Дозоры" number="1"/> in the book's description (or the edition's).
    const seq = /<sequence\b[^>]*>/i.exec(titleInfo) || /<sequence\b[^>]*>/i.exec(publish);
    const seqAttrs = seq ? attrsOf(seq[0]) : {};
    const annotation = (/<annotation\b[^>]*>([\s\S]*?)<\/annotation>/i.exec(titleInfo) || [])[1] || "";
    const meta = {
      title: cleanValue(pick(titleInfo, "book-title")),
      author: authors.map(cleanValue).filter(Boolean).join(", "),
      isbn: L.isValidIsbn(isbn) ? isbn : "",
      year: year ? Number(year[0]) : null,
      publisher: cleanValue(pick(publish, "publisher")),
      subjects: genres.map((g) => (FB2_GENRES.find(([re]) => re.test(g)) || [null, g.replace(/_/g, " ")])[1]),
      series: cleanValue(seqAttrs.name),
      seriesIndex: cleanValue(seqAttrs.name) && Number(seqAttrs.number) > 0 ? Number(seqAttrs.number) : null,
      language: L.normalizeLanguage(pick(titleInfo, "lang")),
      description: describe(annotation),
    };
    if (withCover) {
      const coverpage = (/<coverpage>([\s\S]*?)<\/coverpage>/i.exec(titleInfo) || [])[1] || "";
      const ref = (/(?:l|xlink):href\s*=\s*["']#?([^"']+)["']/i.exec(coverpage) || [])[1];
      if (ref) {
        const esc = ref.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const bin = new RegExp(`<binary\\b[^>]*id\\s*=\\s*["']${esc}["'][^>]*>([\\s\\S]*?)</binary>`, "i").exec(text);
        if (bin) {
          try {
            const raw = atob(bin[1].replace(/\s+/g, ""));
            const bytes = Uint8Array.from(raw, (c) => c.charCodeAt(0));
            const type = sniffImageType(bytes);
            if (type) meta.cover = { bytes, type };
          } catch { /* bad base64 */ }
        }
      }
    }
    return meta;
  }
  async function readFb2Metadata(blob, opts = {}) {
    if (blob.size > 60 * 1024 * 1024) throw new Error("FB2 too large");
    // Without a cover, the description at the top of the file is enough.
    const bytes = new Uint8Array(await (opts.withCover ? blob : blob.slice(0, 256 * 1024)).arrayBuffer());
    return parseFb2(decodeFb2(bytes), opts);
  }

  // ---------- CBZ (comic book zip) ----------
  async function listComicPages(blob) {
    const entries = await readZipDirectory(blob);
    return entries
      .filter((e) => IMAGE_EXT.test(e.name) && !/(^|\/)(__MACOSX|\.)/.test(e.name) && e.size > 0)
      .sort((a, b) => naturalCompare(a.name, b.name));
  }
  async function readCbzMetadata(blob, { withCover = false } = {}) {
    const entries = await readZipDirectory(blob);
    const meta = { title: "", author: "", isbn: "", year: null, publisher: "", subjects: ["Comics"] };
    const info = entries.find((e) => /(^|\/)comicinfo\.xml$/i.test(e.name));
    if (info && info.size < 1024 * 1024) {
      const xml = decodeMarkup(await readZipEntry(blob, info));
      const pick = (tag) => decodeXml((new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "i").exec(xml) || [])[1] || "");
      const series = cleanValue(pick("Series")), number = pick("Number"), title = cleanValue(pick("Title"));
      meta.title = title || (series ? `${series}${number ? " #" + number : ""}` : "");
      if (series) { meta.series = series; meta.seriesIndex = Number(number) || null; }
      meta.description = describe(pick("Summary"));
      meta.language = L.normalizeLanguage(pick("LanguageISO"));
      meta.author = cleanValue(pick("Writer"));
      meta.publisher = cleanValue(pick("Publisher"));
      const y = /\d{4}/.exec(pick("Year"));
      if (y) meta.year = Number(y[0]);
      if (pick("Genre")) meta.subjects.push(...pick("Genre").split(/[,;]/));
    }
    if (withCover) {
      const pages = entries
        .filter((e) => IMAGE_EXT.test(e.name) && !/(^|\/)(__MACOSX|\.)/.test(e.name) && e.size > 0 && e.size <= MAX_COVER_BYTES)
        .sort((a, b) => naturalCompare(a.name, b.name));
      const first = pages.find((e) => /cover/i.test(e.name)) || pages[0];
      if (first) {
        const bytes = await readZipEntry(blob, first);
        const type = sniffImageType(bytes);
        if (type) meta.cover = { bytes, type };
      }
    }
    return meta;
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
    const subject = cleanValue(xmp("description")) || cleanValue(pdfInfoValue(latin, "Subject"));
    const keywords = pdfInfoValue(latin, "Keywords") || (/<pdf:Keywords>([\s\S]*?)<\/pdf:Keywords>/i.exec(utf8) || [])[1] || "";
    // Publishers put the ISBN in XMP (prism:isbn, pdfx:ISBN…) or the Info dictionary.
    const isbnTag = /<[\w]+:isbn[^>]*>\s*([^<]{10,20})</i.exec(utf8) || /\/ISBN\s*\(([^)]{10,20})\)/i.exec(latin);
    const isbn = isbnTag && L.isValidIsbn(isbnTag[1]) ? L.normalizeIsbn(isbnTag[1]) : findIsbnInText(subject + " " + keywords);
    const lang = /\/Lang\s*\(([A-Za-z-]{2,12})\)/.exec(latin) || /<dc:language>[\s\S]*?<rdf:li[^>]*>([^<]+)</i.exec(utf8);
    return {
      title,
      author: author.split(/\s*;\s*/).map(flipName).join(", "),
      isbn,
      // A one-line "Subject" is usually a summary; a long one can be the book's description.
      description: subject && subject !== title && subject.length >= 40 ? describe(subject) : "",
      subjects: decodeXml(keywords).split(/\s*[,;]\s*/).filter((k) => k.length > 2 && k.length < 60).slice(0, 20),
      language: lang ? L.normalizeLanguage(lang[1]) : "",
    };
  }

  /**
   * A book's title (and author, series…) from its file name — or, for an audiobook made of several
   * files, from its folder's name. `paths` are the book's files in playing order.
   */
  function titleFromName(paths) {
    const list = (Array.isArray(paths) ? paths : [paths]).filter(Boolean);
    if (!list.length) return null;
    if (list.length > 1) {
      const dir = bookDirOf(list[0]);
      const g = parseFilename(dir || list[0], { folder: !!dir });
      return { title: g.title, author: g.author, series: g.series, seriesIndex: g.seriesIndex, narrator: g.narrator };
    }
    const g = parseFilename(list[0]);
    return { title: g.title, author: g.author, series: g.series, seriesIndex: g.seriesIndex, narrator: g.narrator };
  }

  // ---------- DjVu ----------
  /** Title, author, year, publisher and ISBN from a DjVu book's metadata, or an ISBN printed in its text layer. */
  async function readDjvuMetadata(blob) {
    const info = await D.readInfo(blob);
    const isbnTag = L.normalizeIsbn(info.isbn || "");
    const year = /\b(1[5-9]|20)\d{2}\b/.exec(info.year || info.date || "");
    const author = cleanValue(info.author || info.authors || "");
    return {
      title: cleanValue(info.title || info.booktitle || ""),
      author: author ? author.split(/\s*(?:;|\band\b)\s*/).map((a) => flipName(a.trim())).filter(Boolean).join(", ") : "",
      isbn: L.isValidIsbn(isbnTag) ? isbnTag : findIsbnInText(info.text),
      year: year ? Number(year[0]) : null,
      publisher: cleanValue(info.publisher || ""),
      subjects: String(info.keywords || "").split(/\s*[,;]\s*/).filter((k) => k.length > 2 && k.length < 60).slice(0, 20),
      language: L.normalizeLanguage(info.language || ""),
      description: describe(info.abstract || info.description || ""),
      series: cleanValue(info.series || ""),
      seriesIndex: Number(info.volume || info.number) || null,
      pages: info.pageCount || null,
    };
  }

  /** Formats whose title/author we can read from inside the file. */
  const EMBEDDED_READERS = {
    djvu: readDjvuMetadata, djv: readDjvuMetadata,
    epub: readEpubMetadata,
    pdf: readPdfMetadata,
    mobi: readMobiMetadata, azw: readMobiMetadata, azw3: readMobiMetadata, pdb: readMobiMetadata,
    fb2: readFb2Metadata,
    cbz: readCbzMetadata,
  };
  /** Formats the built-in reader can display. */
  const READABLE_FORMATS = ["epub", "pdf", "fb2", "cbz", "djvu", "djv"];

  /**
   * Combine file-name guesses with metadata embedded in the book file.
   * `file` is a Blob/File (anything with size + slice). With { withCover: true } an embedded
   * cover image is returned as meta.cover = { bytes, type } when the format has one.
   */
  async function extractMetadata(file, relPath, opts = {}) {
    const guess = parseFilename(relPath || file.name);
    const meta = { ...guess, subjects: [], publisher: "", fromFile: false, cover: null };
    if (AUDIO_EXTENSIONS.includes(guess.format)) return extractAudioMetadata(file, relPath || file.name, meta, opts);
    const reader = EMBEDDED_READERS[guess.format];
    if (!reader) return meta;
    try {
      const embedded = await reader(file, { withCover: !!opts.withCover });
      if (embedded) {
        // A "title" that is only the author's or publisher's name isn't the book's title.
        const sameAs = (a, b) => a && b && normText(a) === normText(b);
        if (sameAs(embedded.title, embedded.author) || sameAs(embedded.title, embedded.publisher) || sameAs(embedded.title, guess.author)) embedded.title = "";
        if (embedded.title && embedded.title.length >= 2) { meta.title = embedded.title; meta.fromFile = true; }
        if (embedded.author) meta.author = embedded.author;
        if (embedded.isbn) meta.isbn = embedded.isbn;
        if (embedded.year) meta.year = embedded.year;
        if (embedded.publisher) meta.publisher = embedded.publisher;
        if (embedded.pages) meta.pages = embedded.pages;
        if (embedded.subjects && embedded.subjects.length) meta.subjects = embedded.subjects;
        if (embedded.cover) meta.cover = embedded.cover;
        if (embedded.series) { meta.series = embedded.series; meta.seriesIndex = embedded.seriesIndex ?? null; }
        if (embedded.language) meta.language = embedded.language;
        if (embedded.description) meta.description = embedded.description;
        // A title with its series still in it: "Guards! Guards! (Discworld #8)".
        if (!meta.series && meta.title) {
          const sp = L.splitSeries(meta.title);
          if (sp.series) Object.assign(meta, { title: sp.title, series: sp.series, seriesIndex: sp.index });
        }
      }
    } catch { /* unreadable / DRM / unusual file: keep the file-name guess */ }
    return meta;
  }

  // ---------- Audiobooks ----------
  // A folder of tracks is one audiobook (CD1/CD2… subfolders included). A folder can also hold
  // several single-file audiobooks (M4B files, or long MP3s with their own album tags).
  const DISC_DIR = /^(?:cd|disc|disk|part|pt|vol(?:ume)?|диск|часть|ч\.)\s*[-_.]?\s*\d{1,3}$/i;
  const COVER_IMAGE = /(^|[\s_.-])(cover|folder|front|albumart\w*|обложка|cover_?art)([\s_.-]|$)/i;
  const TRACK_LIKE = /^\s*\d{1,4}(?!\d)|(?:^|[\s_.-])(?:track|chapter|chap|ch|part|pt|disc|cd|глава|гл|часть|трек|диск|раздел)\.?\s*[-_]?\s*\d+|[\s_.-]\d{1,4}\s*$/i;
  const DISC_MARK = /\s*[([,:-]?\s*(?:cd|disc|disk|диск|часть|part)\s*\d+(?:\s*(?:of|из|\/)\s*\d+)?\s*[)\]]?\s*$/i;
  const stemOf = (relPath) => relPath.split("/").pop().replace(/\.[a-z0-9]{1,6}$/i, "");
  const dirOf = (relPath) => relPath.split("/").slice(0, -1).join("/");
  /** An album tag without "(Unabridged)", "CD 2"… so all discs of one book share it. */
  function cleanAlbum(album) {
    return String(album || "").replace(AUDIO_NOISE, " ").replace(DISC_MARK, "").replace(/\s+/g, " ").trim();
  }
  const albumKey = (album) => normText(cleanAlbum(album));
  /** "cover.jpg", "Folder.png", "обложка.jpg"… */
  const isCoverImageName = (name) => COVER_IMAGE.test(stemOf(String(name || "")));
  /** The audiobook a file belongs to: its folder, or the parent of a "CD 1" / "Disc 2" folder. */
  function bookDirOf(relPath) {
    const parts = relPath.split("/");
    parts.pop();
    if (parts.length && DISC_DIR.test(parts[parts.length - 1])) parts.pop();
    return parts.join("/");
  }
  function mostCommon(values) {
    const counts = new Map();
    for (const v of values) if (v) counts.set(v, (counts.get(v) || 0) + 1);
    let best = "", n = 0;
    for (const [v, c] of counts) if (c > n) { best = v; n = c; }
    return best;
  }
  function sortTracks(files) {
    const numbered = files.every((f) => f.tags.track != null) &&
      new Set(files.map((f) => `${f.tags.disc || 0}:${f.tags.track}`)).size === files.length;
    return files.slice().sort((a, b) => (numbered
      ? (a.tags.disc || 0) - (b.tags.disc || 0) || a.tags.track - b.tags.track
      : naturalCompare(a.relPath, b.relPath)));
  }
  /** Split one folder's audio files into books. */
  function groupFolder(list) {
    const byAlbum = new Map();
    for (const f of list) {
      const key = albumKey(f.tags.album);
      if (!byAlbum.has(key)) byAlbum.set(key, []);
      byAlbum.get(key).push(f);
    }
    const untagged = byAlbum.get("") || [];
    byAlbum.delete("");
    const albums = Array.from(byAlbum.values());
    // Every track with its own "album" (sloppy tags): treat the folder as one book.
    const sloppy = albums.length >= 3 && albums.filter((g) => g.length === 1).length >= albums.length * 0.8 &&
      list.reduce((n, f) => n + (f.tags.duration || 0), 0) / list.length < 3600 &&
      list.filter((f) => TRACK_LIKE.test(stemOf(f.relPath))).length >= list.length * 0.6;
    if (sloppy) return [list];
    if (untagged.length && albums.length === 1) { albums[0].push(...untagged); return albums; }
    if (untagged.length) {
      const trackish = untagged.filter((f) => TRACK_LIKE.test(stemOf(f.relPath))).length >= untagged.length * 0.6;
      const long = untagged.every((f) => (f.tags.duration || 0) >= 3600 || /^m4b$/i.test(extOf(f.relPath)));
      if (untagged.length > 1 && long && !trackish) for (const f of untagged) albums.push([f]);
      else albums.push(untagged);
    }
    return albums;
  }
  function readByOf(...texts) {
    for (const t of texts) {
      const m = READ_BY.exec(String(t || ""));
      if (m) return m[1].trim();
      const r = A.readByFrom(t);
      if (r) return r;
    }
    return "";
  }

  /**
   * Turn the audio files of one imported folder into audiobooks.
   * files: [{ relPath, size, tags }] where tags come from AudioMeta.readAudioMetadata (no cover needed);
   * images: relPaths of pictures found next to them (cover.jpg…); rootName: the imported folder's name.
   * Returns [{ paths (playing order), title, author, narrator, year, genre, publisher, duration,
   * chapters (single-file books), trackTitles, format, size, image, fromTags }].
   */
  function planAudiobooks(files, { images = [], rootName = "" } = {}) {
    const byDir = new Map();
    for (const f of files) {
      const dir = bookDirOf(f.relPath);
      if (!byDir.has(dir)) byDir.set(dir, []);
      byDir.get(dir).push(f);
    }
    const books = [];
    for (const [dir, list] of byDir) {
      const groups = groupFolder(list);
      for (const group of groups) books.push(describeAudiobook(sortTracks(group), dir, { images, rootName, shared: groups.length > 1 }));
    }
    return books;
  }

  function describeAudiobook(tracks, dir, { images = [], rootName = "", shared = false } = {}) {
    const single = tracks.length === 1;
    const first = tracks[0], t = first.tags;
    const pick = (key) => mostCommon(tracks.map((f) => f.tags[key]));
    const dirName = dir ? dir.split("/").pop() : rootName;
    const fromName = single ? parseFilename(first.relPath) : parseFilename(dir || rootName, { folder: true });
    const album = cleanAlbum(pick("album"));
    let title = "";
    if (single) {
      const tagTitle = String(t.title || "").replace(AUDIO_NOISE, " ").trim();
      title = tagTitle && !(album && TRACK_LIKE.test(tagTitle)) ? tagTitle : album || tagTitle;
    } else title = album;
    const fromTags = !!title;
    if (!title) title = fromName.title || dirName || stemOf(first.relPath);
    const tagAuthor = pick("albumArtist") || pick("artist");
    const author = tagAuthor ? flipName(tagAuthor.split(/\s*[;/]\s*/)[0]) : fromName.author;
    let narrator = pick("narrator") || fromName.narrator || readByOf(dirName, pick("comment"), album, t.title);
    const composer = pick("composer");
    if (!narrator && composer && normText(composer) !== normText(author)) narrator = composer;
    if (narrator && normText(narrator) === normText(author)) narrator = "";
    const genre = classifyGenre([pick("genre")]);
    const duration = tracks.reduce((n, f) => n + (f.tags.duration || 0), 0);
    // A picture next to the files: cover.jpg / folder.jpg first, then any picture in the book's folder
    // or its CD folders. When a folder holds several books, only a picture named like the book counts.
    const near = images.filter((p) => dirOf(p) === dir || tracks.some((f) => dirOf(f.relPath) === dirOf(p)));
    const image = shared
      ? near.find((p) => [stemOf(first.relPath), title].some((n) => normText(n) === normText(stemOf(p)))) || ""
      : near.find((p) => COVER_IMAGE.test(stemOf(p))) || near[0] || "";
    const formats = tracks.map((f) => extOf(f.relPath));
    // Series: tags first, then "Title (Series #3)" in the album, then the file or folder name.
    let series = pick("series"), seriesIndex = series ? tracks.map((f) => f.tags.seriesIndex).find((n) => n != null) ?? null : null;
    if (!series) {
      const sp = L.splitSeries(title);
      if (sp.series) { title = sp.title; series = sp.series; seriesIndex = sp.index; }
      else if (fromName.series) { series = fromName.series; seriesIndex = fromName.seriesIndex; }
    }
    const description = tracks.map((f) => f.tags.description || "").reduce((a, b) => (b.length > a.length ? b : a), "");
    return {
      paths: tracks.map((f) => f.relPath),
      title: smartTitleCase(L.repairMojibake(title)),
      author: author ? L.repairMojibake(author) : "",
      narrator: L.repairMojibake(narrator || ""),
      year: tracks.map((f) => f.tags.year).find(Boolean) || fromName.year || null,
      genre: fromName.genreHint || (genre.strong ? genre.genre : "") || parseFilename(first.relPath).genreHint,
      subjects: [pick("genre")].filter(Boolean),
      publisher: pick("publisher"),
      duration: Math.round(duration),
      chapters: single ? t.chapters || [] : [],
      trackTitles: tracks.map((f, i) => f.tags.title || stemOf(f.relPath) || `Track ${i + 1}`),
      trackDurations: tracks.map((f) => f.tags.duration || 0),
      format: mostCommon(formats) || formats[0],
      size: tracks.reduce((n, f) => n + (f.size || 0), 0),
      image,
      fromTags,
      series: series ? L.repairMojibake(series) : "",
      seriesIndex: series ? seriesIndex : null,
      // What the file name (one file) or the folder name (several files) says.
      nameTitle: fromName.title || "",
      nameAuthor: fromName.author || "",
      language: pick("language"),
      description,
    };
  }
  /** Title, author, narrator, length, chapters and cover of one audio file (single-file view). */
  async function extractAudioMetadata(file, relPath, meta, opts) {
    try {
      const tags = await A.readAudioMetadata(file, meta.format, { withCover: !!opts.withCover });
      const book = describeAudiobook([{ relPath, size: file.size, tags }], dirOf(relPath));
      Object.assign(meta, {
        title: book.title || meta.title,
        author: book.author || meta.author,
        narrator: book.narrator,
        year: book.year || meta.year,
        publisher: book.publisher,
        subjects: book.subjects,
        duration: book.duration,
        chapters: book.chapters,
        series: book.series,
        seriesIndex: book.seriesIndex,
        language: book.language,
        description: book.description,
        audio: tags,
        fromFile: book.fromTags,
        cover: tags.cover || null,
      });
    } catch { /* unreadable tags: keep the file-name guess */ }
    return meta;
  }

  // ---------- Online matching ----------
  const STOP = new Set(["the", "a", "an", "of", "and", "or", "in", "on", "to", "for", "with", "at", "by", "from", "le", "la", "les", "el", "der", "die", "das", "book", "novel", "edition",
    "и", "в", "во", "на", "с", "о", "об", "по", "к", "из", "от", "за", "для", "книга", "роман"]);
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
      .replace(/(^|\s)(?:книга|том|часть|кн\.|т\.)\s*\d+(?=\s|$|[.,:;])/gi, " ")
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
      description: L.cleanDescription(v.description || ""),
      language: L.normalizeLanguage(v.language || ""),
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
            if (alt && !best.description) { best.description = alt.description; best.language = best.language || alt.language; }
          } catch { /* keep the match without a cover */ }
        }
        return best;
      } catch (err) { lastError = err; }
    }
    if (!anySucceeded && lastError) throw lastError;
    return null;
  }

  const api = {
    findIsbnInText, titleFromName,
    EBOOK_EXTENSIONS, AUDIO_EXTENSIONS, SKIP_DIRS, extOf, isEbookFile, isAudioFile, isLibraryFile, isImageFile,
    planAudiobooks, bookDirOf, cleanAlbum, isCoverImageName, decodeMarkup, smartTitleCase, naturalCompare,
    classifyGenre, ALL_GENRES, isGenreName,
    looksLikePerson, parseFilename, flipName, readZipDirectory, readZipEntry, parseOpf, readEpubMetadata,
    readEpubPackage, resolveZipPath, readMobiMetadata, parseFb2, decodeFb2, readFb2Metadata, readCbzMetadata,
    listComicPages, sniffImageType, cleanValue, decodeXml, READABLE_FORMATS,
    readPdfMetadata, extractMetadata, titleSimilarity, scoreCandidate, pickBest, cleanQueryTitle,
    searchCandidates, findBestMatch,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BookScanner = api;
})(typeof window !== "undefined" ? window : globalThis);
