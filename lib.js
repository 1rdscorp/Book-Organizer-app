/* Pure, DOM-free helpers for the Book Organizer. Usable in the browser
 * (window.BookLib) and in Node (module.exports) so they can be unit tested. */
(function (root) {
  "use strict";

  const STATUSES = ["to-read", "reading", "read"];
  const STATUS_LABELS = { "to-read": "To read", reading: "Reading", read: "Read" };
  // Audiobooks are listened to.
  const AUDIO_STATUS_LABELS = { "to-read": "To listen", reading: "Listening", read: "Listened" };
  /** "To read" / "To listen"… for this book. */
  const statusLabel = (b, status = b && b.status) => ((b && b.media === "audio") ? AUDIO_STATUS_LABELS : STATUS_LABELS)[status] || STATUS_LABELS["to-read"];

  const FIELDS = [
    "title", "author", "isbn", "genre", "year", "pages", "publisher",
    "status", "rating", "shelf", "tags", "notes", "cover", "addedAt", "updatedAt", "id",
    "format", "filePath", "folderId", "fileSize", "lookup", "metaSource", "hideCover", "customCover", "coverStamp",
    "media", "narrator", "duration", "tracks", "chapters",
    "favorite", "series", "seriesIndex", "language", "description", "keepTitle",
  ];
  const LOOKUP_STATES = ["", "pending", "matched", "unmatched"];
  /** File types that are audiobooks (played in the built-in audio player when the system can decode them). */
  const AUDIO_FORMATS = ["mp3", "m4b", "m4a", "aac", "ogg", "oga", "opus", "flac", "wav", "wma"];

  // ---------- Text encodings (Russian and other Cyrillic text) ----------
  // Many tools store Cyrillic text in Windows-1251 or KOI8-R without saying so (MP3 tags, old PDFs
  // and Kindle files, CSV files saved by Excel); others then read it as Western text, which turns
  // "Мастер и Маргарита" into "Ìàñòåð è Ìàðãàðèòà". These helpers detect and repair that.
  const decoderCache = {};
  function decoderFor(enc, fatal = false) {
    const key = enc + (fatal ? "!" : "");
    if (!(key in decoderCache)) {
      try { decoderCache[key] = new TextDecoder(enc, { fatal }); } catch { decoderCache[key] = null; }
    }
    return decoderCache[key];
  }
  function strictUtf8(bytes) {
    try { return decoderFor("utf-8", true).decode(bytes); } catch { return null; }
  }
  // How common each letter is in Russian text (per cent; Ukrainian letters included), to tell real
  // words from text read with the wrong code page.
  const RU_FREQ = {
    о: 10.97, е: 8.45, а: 8.01, и: 7.35, н: 6.7, т: 6.26, с: 5.47, р: 4.73, в: 4.54, л: 4.4, к: 3.49, м: 3.21, д: 2.98,
    п: 2.81, у: 2.62, я: 2.01, ы: 1.9, ь: 1.74, г: 1.7, з: 1.65, б: 1.59, ч: 1.44, й: 1.21, х: 0.97, ж: 0.94, ш: 0.73,
    ю: 0.64, ц: 0.48, щ: 0.36, э: 0.32, ф: 0.26, ъ: 0.04, ё: 0.2, і: 3, ї: 0.6, є: 0.8, ґ: 0.1, ў: 0.5,
  };
  /** Average "Russian-ness" per Cyrillic letter: about 1.5 for real text, below 1 for the wrong code page. */
  function cyrillicScore(s) {
    let total = 0, letters = 0, anyMixed = false;
    for (const word of String(s).match(/[\u0400-\u04ff]+/g) || []) {
      // "мАСТЕР": a lower-case letter followed by a capital inside one word means the wrong code page.
      const mixed = /[\u0430-\u045f][\u0400-\u042f]/.test(word);
      if (mixed) anyMixed = true;
      for (const ch of word.toLowerCase()) {
        letters++;
        total += Math.log(RU_FREQ[ch] || 0.02) - (mixed ? 2 : 0);
      }
    }
    // Box-drawing characters and control codes only show up when bytes are read with the wrong table.
    const junk = (String(s).match(/[\u2500-\u25ff\u0080-\u009f]/g) || []).length;
    return { letters, avg: letters ? (total - junk * 5) / letters - (anyMixed ? 1 : 0) : -Infinity };
  }
  /** Do the bytes ≥ 0x80 form whole words (Cyrillic in an 8-bit code page) rather than accents in Latin words? */
  function looksCyrillicBytes(bytes, min = 3) {
    // A Cyrillic word in an 8-bit code page has no ASCII letters; an accented Latin word ("été") has some.
    let cyr = 0, latin = 0, high = 0, ascii = 0, letterish = false;
    const flush = () => {
      if (high && !ascii && (high >= 2 || letterish)) cyr += high;
      else if (high && ascii) latin += high;
      high = ascii = 0;
      letterish = false;
    };
    for (const b of bytes) {
      if (b >= 0x80) { high++; if (b >= 0xc0) letterish = true; }
      else if ((b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a)) ascii++;
      else flush();
    }
    flush();
    return cyr >= min && cyr >= 2 * latin;
  }
  const CYRILLIC_CODEPAGES = ["windows-1251", "koi8-r", "ibm866"];
  /**
   * Decode text whose encoding isn't known (ID3 tags, PDF/Kindle metadata, CSV files): UTF-8 when
   * the bytes are valid UTF-8, a Cyrillic code page when they look like Cyrillic words, else Windows-1252.
   */
  function decodeLegacy(input, fallback = "windows-1252") {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input || []);
    if (!bytes.some((b) => b >= 0x80)) return decoderFor("utf-8").decode(bytes);
    const utf8 = strictUtf8(bytes);
    if (utf8 != null) return utf8;
    if (looksCyrillicBytes(bytes, 2)) {
      let best = null;
      for (const enc of CYRILLIC_CODEPAGES) {
        const text = decoderFor(enc).decode(bytes);
        // Windows-1251 is by far the most common; DOS 866 is rare outside old archives.
        const score = cyrillicScore(text).avg + (enc === "windows-1251" ? 0.15 : enc === "ibm866" ? -0.3 : 0);
        if (!best || score > best.score) best = { text, score };
      }
      return best.text;
    }
    return (decoderFor(fallback) || decoderFor("windows-1252")).decode(bytes);
  }
  /** Decode a whole text file (CSV): byte-order mark first, then the same guessing as decodeLegacy. */
  function decodeText(input) {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input || []);
    if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return decoderFor("utf-8").decode(bytes.subarray(3));
    if (bytes[0] === 0xff && bytes[1] === 0xfe) return decoderFor("utf-16le").decode(bytes.subarray(2));
    if (bytes[0] === 0xfe && bytes[1] === 0xff) return decoderFor("utf-16be").decode(bytes.subarray(2));
    return decodeLegacy(bytes);
  }
  const encodeTables = {};
  /** Turn text back into the bytes a single-byte code page would have produced (null if it can't). */
  function encodeSingleByte(s, enc) {
    let table = encodeTables[enc];
    if (!table) {
      table = encodeTables[enc] = new Map();
      const dec = decoderFor(enc);
      for (let b = 0x80; b <= 0xff; b++) {
        const ch = dec.decode(Uint8Array.of(b));
        if (ch !== "�" && !table.has(ch)) table.set(ch, b);
      }
    }
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c < 0x80) { out[i] = c; continue; }
      const b = table.get(s[i]);
      if (b !== undefined) out[i] = b;
      else if (enc === "windows-1252" && c <= 0xff) out[i] = c; // Latin-1 readers keep 0x80–0x9F as is
      else return null;
    }
    return out;
  }
  const UTF8_AS_WESTERN = /[\u00c2-\u00f4][\u0080-\u00bf\u0152\u0153\u0160\u0161\u0178\u017d\u017e\u0192\u02c6\u02dc\u2013\u2014\u2018-\u201e\u2020-\u2022\u2026\u2030\u2039\u203a\u20ac\u2122]/;
  const UTF8_AS_1251 = /[\u0420\u0421][\u0402-\u040f\u0452-\u045f\u0490\u0491\u00a0-\u00bb\u2013-\u203a\u20ac\u2116\u2122\u0401\u0451\u0404\u0454\u0406\u0456\u0407\u0457\u0405\u0455\u0408\u0458\u040e\u045e]/;
  /**
   * UTF-8 bytes whose Windows-1252 reading was copied around lose the bytes 1252 has no character
   * for (0x81 0x8D 0x8F 0x90 0x9D): "Мастер" → "ÐœÐ°ÑÑ‚ÐµÑ€" with the "с" half gone. Put the most
   * likely byte back after each lead byte left without its second byte.
   */
  const UNDEFINED_1252 = [0x81, 0x8d, 0x8f, 0x90, 0x9d];
  function utf8FillGaps(bytes) {
    const out = [], gaps = [];
    let seqs = 0;
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i];
      out.push(b);
      if (b < 0xc2 || b > 0xdf) continue;
      if (bytes[i + 1] >= 0x80 && bytes[i + 1] <= 0xbf) { seqs++; continue; }
      gaps.push(out.length);
      out.push(0x81);
    }
    if (!gaps.length || gaps.length > 64 || gaps.length > seqs) return null;
    const buf = Uint8Array.from(out);
    for (const g of gaps) {
      let best = null;
      for (const c of UNDEFINED_1252) {
        buf[g] = c;
        const t = strictUtf8(buf);
        if (t == null) continue;
        const score = cyrillicScore(t).avg;
        if (!best || score > best.score) best = { c, score };
      }
      if (!best) return null;
      buf[g] = best.c;
    }
    return strictUtf8(buf);
  }
  /**
   * Repair text that was decoded with the wrong code page: "Ìàñòåð" → "Мастер",
   * "РњР°СЃС‚РµСЂ" / "ÐœÐ°ÑÑ‚ÐµÑ€" → "Мастер", "лЮЯРЕП" → "Мастер". Text that looks fine comes back unchanged.
   */
  function repairMojibake(input) {
    let s = String(input == null ? "" : input);
    if (!/[^\x00-\x7f]/.test(s)) return s;
    // 1. UTF-8 read as Western or as Windows-1251 (sometimes twice).
    for (let round = 0; round < 2; round++) {
      let fixed = null;
      if (UTF8_AS_WESTERN.test(s)) { const b = encodeSingleByte(s, "windows-1252"); fixed = b && (strictUtf8(b) || utf8FillGaps(b)); }
      if (!fixed && UTF8_AS_1251.test(s)) { const b = encodeSingleByte(s, "windows-1251"); fixed = b && strictUtf8(b); }
      if (!fixed || fixed === s) break;
      s = fixed;
    }
    // 2. Cyrillic stored as Windows-1251 / KOI8-R but read as Western text: "Ìàñòåð", "íÁÓÔÅÒ".
    if (!/[\u0400-\u04ff]/.test(s) && /[\u00c0-\u00ff]{2}/.test(s)) {
      const bytes = encodeSingleByte(s, "windows-1252");
      if (bytes && looksCyrillicBytes(bytes, 3)) {
        const t = decodeLegacy(bytes);
        // Not if that just swaps one garbling for another ("РњР°СЃС‚РµСЂ": half the letters Р/С).
        const letters = (t.match(/\p{L}/gu) || []).length;
        const rs = (t.match(/[РС]/g) || []).length;
        if (/[\u0400-\u04ff]/.test(t) && rs * 3 <= letters) return t;
      }
    }
    // 3. Cyrillic read with the other Cyrillic code page: "лЮЯРЕП" (1251 read as KOI8-R), "нБУФЕТ" (KOI8-R read as 1251).
    if (/[\u0400-\u04ff]/.test(s)) {
      const cur = cyrillicScore(s);
      if (cur.letters >= 4 && cur.avg < 1.1) {
        let best = null;
        for (const [from, to] of [["koi8-r", "windows-1251"], ["windows-1251", "koi8-r"]]) {
          const bytes = encodeSingleByte(s, from);
          if (!bytes) continue;
          const t = decoderFor(to).decode(bytes);
          const score = cyrillicScore(t).avg;
          if (!best || score > best.score) best = { t, score };
        }
        if (best && best.score - cur.avg > 0.6 && best.score >= 1.1) return best.t;
      }
    }
    return s;
  }
  /** "cyrillic", "latin" or "" — which alphabet most letters of a text are in. */
  function scriptOf(s) {
    const letters = String(s || "").match(/\p{L}/gu) || [];
    if (!letters.length) return "";
    const cyr = letters.filter((c) => /[\u0400-\u04ff]/.test(c)).length;
    if (cyr * 2 >= letters.length) return "cyrillic";
    const latin = letters.filter((c) => /[A-Za-z\u00c0-\u024f]/.test(c)).length;
    return latin * 2 >= letters.length ? "latin" : "other";
  }
  /** For searching: case-insensitive, composed accents, and "ё" matches "е". */
  function searchFold(s) {
    return String(s ?? "").normalize("NFC").toLowerCase().replace(/ё/g, "е");
  }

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
  /** A number that may have decimals (book 2.5 of a series), or null. */
  function toNum(value, min, max) {
    if (value === "" || value == null) return null;
    const n = Number(String(value).replace(",", "."));
    if (!Number.isFinite(n)) return null;
    return Math.round(Math.min(max, Math.max(min, n)) * 100) / 100;
  }

  // ---------- Series, language, description ----------
  // Book files name their language in many ways: "ru", "ru-RU", "rus", "Russian", "русский".
  const LANG_ALIASES = {
    eng: "en", english: "en", rus: "ru", russian: "ru", "русский": "ru", ukr: "uk", ukrainian: "uk", "українська": "uk", "украинский": "uk",
    bel: "be", belarusian: "be", ger: "de", deu: "de", german: "de", deutsch: "de", fre: "fr", fra: "fr", french: "fr", "français": "fr",
    spa: "es", spanish: "es", "español": "es", ita: "it", italian: "it", italiano: "it", por: "pt", portuguese: "pt", "português": "pt",
    dut: "nl", nld: "nl", dutch: "nl", pol: "pl", polish: "pl", polski: "pl", cze: "cs", ces: "cs", czech: "cs", jpn: "ja", japanese: "ja",
    chi: "zh", zho: "zh", chinese: "zh", kor: "ko", korean: "ko", heb: "he", hebrew: "he", ara: "ar", arabic: "ar", tur: "tr", turkish: "tr",
    swe: "sv", swedish: "sv", nor: "no", nob: "no", norwegian: "no", dan: "da", danish: "da", fin: "fi", finnish: "fi", gre: "el", ell: "el",
    greek: "el", hun: "hu", hungarian: "hu", rum: "ro", ron: "ro", romanian: "ro", bul: "bg", bulgarian: "bg", srp: "sr", serbian: "sr",
    hrv: "hr", croatian: "hr", kaz: "kk", kazakh: "kk", lat: "la", latin: "la", lit: "lt", lav: "lv", est: "et", geo: "ka", kat: "ka",
    arm: "hy", hye: "hy", heb2: "he", hin: "hi", hindi: "hi", und: "", mul: "", zxx: "",
  };
  /** "ru-RU" / "rus" / "Russian" → "ru"; "" when unknown. */
  function normalizeLanguage(value) {
    const first = String(value || "").trim().toLowerCase().split(/[,;/|]+|\s+and\s+/)[0].trim();
    if (!first) return "";
    if (first in LANG_ALIASES) return LANG_ALIASES[first];
    const code = first.split(/[-_]/)[0];
    if (code in LANG_ALIASES) return LANG_ALIASES[code];
    if (!/^[a-z]{2,3}$/.test(code)) return "";
    try { if (new Intl.DisplayNames(["en"], { type: "language" }).of(code) === code) return ""; } catch { /* no Intl: keep the code */ }
    return code;
  }
  /** "ru" → "Russian" (in the given display language). */
  function languageName(code, locale = "en") {
    if (!code) return "";
    try {
      const name = new Intl.DisplayNames([locale], { type: "language" }).of(code);
      if (name && name !== code) return name.charAt(0).toUpperCase() + name.slice(1);
    } catch { /* unknown code or no Intl support */ }
    return code.toUpperCase();
  }
  const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", mdash: "—", ndash: "–", hellip: "…", laquo: "«", raquo: "»", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", copy: "©" };
  /** A book description as plain text: HTML from EPUB/Google Books becomes paragraphs. */
  function cleanDescription(value) {
    let s = String(value || "");
    if (!s.trim()) return "";
    if (/<[a-z!\/][^>]*>/i.test(s) || /&[a-z#0-9]+;/i.test(s)) {
      s = s.replace(/<\s*(script|style)\b[\s\S]*?<\/\s*\1\s*>/gi, " ")
        .replace(/<\s*br\s*\/?>/gi, "\n")
        .replace(/<\s*\/\s*(li|tr)\s*>/gi, "\n")
        .replace(/<\s*\/\s*(p|div|h[1-6]|blockquote|ul|ol|table)\s*>/gi, "\n\n")
        .replace(/<\s*li\b[^>]*>/gi, "• ")
        .replace(/<[^>]+>/g, "")
        .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
          if (e[0] === "#") { const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ""; }
          return ENTITIES[e.toLowerCase()] ?? m;
        });
    }
    return s.replace(/\r\n?/g, "\n").replace(/[ \t\u00a0]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, 10000);
  }
  // "(The Stormlight Archive, Book 1)", "(Discworld #8)", "[Дозоры 1]", "(Wheel of Time, Vol. 3)"
  const SERIES_MARK = "(?:#|№|book|bk\\.?|vol\\.?|volume|part|no\\.?|number|книга|кн\\.?|том|т\\.|часть|ч\\.)";
  const SERIES_TAIL = new RegExp(`\\s*[([]\\s*([^()[\\]]*?\\p{L}[^()[\\]]*?)(?:,\\s*|\\s+)${SERIES_MARK}\\s*(\\d{1,4}(?:[.,]\\d{1,2})?)\\s*[)\\]]\\s*$`, "iu");
  const SERIES_TAIL_BARE = /\s*[([]\s*([^()[\]\d]*\p{L}[^()[\]\d]*?),?\s+(\d{1,3}(?:[.,]\d{1,2})?)\s*[)\]]\s*$/u;
  /** Take a series off the end of a title: "Guards! Guards! (Discworld #8)" → { title, series: "Discworld", index: 8 }. */
  function splitSeries(title) {
    const t = String(title || "");
    const m = SERIES_TAIL.exec(t) || SERIES_TAIL_BARE.exec(t);
    if (!m) return { title: t, series: "", index: null };
    const rest = t.slice(0, m.index).trim();
    const series = m[1].replace(/[\s,:;-]+$/, "").trim();
    if (!rest || !series || /^(book|bk|vol|volume|part|no|number|edition|ed|episode|chapter|season|issue|книга|том|часть|глава|выпуск)$/i.test(series.replace(/\.$/, ""))) return { title: t, series: "", index: null };
    return { title: rest, series, index: Number(m[2].replace(",", ".")) };
  }
  /** "Discworld #8", or just "Discworld". */
  function seriesLabel(b) {
    if (!b || !b.series) return "";
    return b.seriesIndex != null ? `${b.series} #${b.seriesIndex}` : b.series;
  }

  /** Tracks of an audiobook made of several files: [{ path, title, duration (seconds) }]. */
  function normalizeTracks(list) {
    if (!Array.isArray(list)) return [];
    return list.filter((t) => t && typeof t.path === "string" && t.path).slice(0, 3000).map((t) => ({
      path: t.path,
      title: String(t.title || "").replace(/\s+/g, " ").trim().slice(0, 300),
      duration: Math.max(0, Math.round((Number(t.duration) || 0) * 1000) / 1000),
    }));
  }
  /** Chapters inside a single-file audiobook (M4B/MP3): [{ title, start (seconds) }], in order. */
  function normalizeChapters(list) {
    if (!Array.isArray(list)) return [];
    return list.filter((c) => c && Number.isFinite(Number(c.start)) && Number(c.start) >= 0).slice(0, 3000)
      .map((c) => ({ title: String(c.title || "").replace(/\s+/g, " ").trim().slice(0, 300), start: Math.round(Number(c.start) * 1000) / 1000 }))
      .sort((x, y) => x.start - y.start);
  }
  const text = (v) => String(v || "").normalize("NFC").trim();

  /** Coerce arbitrary input (form data, imported JSON/CSV row) into a valid book. */
  function normalizeBook(input, existing) {
    const now = new Date().toISOString();
    const b = Object.assign({}, existing || {}, input || {});
    const status = STATUSES.includes(b.status) ? b.status : "to-read";
    const format = String(b.format || "").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 8);
    const audio = b.media === "audio" || AUDIO_FORMATS.includes(format);
    return {
      id: b.id ? String(b.id) : uid(),
      title: text(b.title),
      author: text(b.author),
      isbn: normalizeIsbn(b.isbn),
      genre: text(b.genre),
      year: toInt(b.year, -3000, 3000),
      pages: toInt(b.pages, 0, 100000),
      publisher: text(b.publisher),
      status,
      rating: toInt(b.rating, 0, 5) || 0,
      shelf: text(b.shelf),
      tags: parseTags(b.tags),
      notes: String(b.notes || ""),
      cover: /^https?:\/\//i.test(String(b.cover || "")) ? String(b.cover) : "",
      // Audiobooks: "audio"; the narrator, length in seconds, the files (several-file books) and chapters.
      media: audio ? "audio" : "",
      narrator: audio ? text(b.narrator) : "",
      duration: audio ? toInt(b.duration, 0, 1e7) : null,
      tracks: audio ? normalizeTracks(b.tracks) : [],
      chapters: audio ? normalizeChapters(b.chapters) : [],
      // The title and author were chosen by the user (typed, or taken from the file name): automatic
      // updates (online lookups, re-reading the book files) leave them alone.
      keepTitle: b.keepTitle === true || b.keepTitle === "true",
      // In the user's Favorites.
      favorite: b.favorite === true || /^(true|1|yes|y)$/i.test(String(b.favorite ?? "").trim()),
      // A book's series ("Discworld") and its number in it (8, or 2.5 for a novella).
      series: text(b.series).slice(0, 200),
      seriesIndex: text(b.series) ? toNum(b.seriesIndex, 0, 100000) : null,
      // Language code ("ru", "en"…) and the publisher's description, from the file or online.
      language: normalizeLanguage(b.language),
      description: cleanDescription(b.description),
      // Fields for books imported from folders on the user's computer.
      format,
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
    const terms = searchFold(o.query).split(/\s+/).filter(Boolean);
    return books.filter((b) => {
      if (o.status && o.status !== "all" && b.status !== o.status) return false;
      if (o.genre && b.genre !== o.genre) return false;
      if (o.shelf && b.shelf !== o.shelf) return false;
      if (o.tag && !b.tags.includes(o.tag)) return false;
      if (o.minRating && b.rating < o.minRating) return false;
      if (o.folderId && b.folderId !== o.folderId) return false;
      if (o.unmatched && b.lookup !== "unmatched") return false;
      if (o.media === "audio" && b.media !== "audio") return false;
      if (o.media === "ebook" && (!b.filePath || b.media === "audio")) return false;
      if (o.media === "physical" && b.filePath) return false;
      if (o.favorites && !b.favorite) return false;
      if (!terms.length) return true;
      const hay = searchFold([b.title, b.author, b.narrator, b.series, b.isbn, b.genre, b.publisher, b.shelf, b.notes, b.tags.join(" "), b.year, b.format, b.filePath, b.description].join(" "));
      return terms.every((t) => hay.includes(t));
    });
  }

  const collator = typeof Intl !== "undefined" ? new Intl.Collator() : null;
  /** Same order as a.localeCompare(b), several times faster on big lists. */
  const compareText = collator ? collator.compare : (a, b) => a.localeCompare(b);
  // Sorting 100,000 books: each book's sort keys are worked out once, not on every comparison.
  const byTitle = (a, b) => compareText(a.t, b.t);
  const SORTERS = {
    added: (a, b) => (a.b.addedAt || "") > (b.b.addedAt || "") ? -1 : (a.b.addedAt || "") < (b.b.addedAt || "") ? 1 : 0,
    title: byTitle,
    author: (a, b) => compareText(a.a, b.a) || byTitle(a, b),
    year: (a, b) => (b.b.year ?? -Infinity) - (a.b.year ?? -Infinity) || byTitle(a, b),
    rating: (a, b) => b.b.rating - a.b.rating || byTitle(a, b),
    pages: (a, b) => (b.b.pages ?? -1) - (a.b.pages ?? -1) || byTitle(a, b),
    // Books of a series together and in order; books without a series after them.
    series: (a, b) => (!a.b.series - !b.b.series) || compareText(a.s, b.s) ||
      (a.b.seriesIndex ?? Infinity) - (b.b.seriesIndex ?? Infinity) || byTitle(a, b),
  };

  function sortBooks(books, key) {
    const k = SORTERS[key] ? key : "added";
    const items = books.map((b) => ({
      b,
      t: k === "added" ? "" : titleSortKey(b.title),
      a: k === "author" ? authorSortKey(b.author) : "",
      s: k === "series" ? titleSortKey(b.series) : "",
    }));
    items.sort(SORTERS[k]);
    return items.map((x) => x.b);
  }

  function uniqueValues(books, field) {
    const set = new Set();
    for (const b of books) {
      const v = b[field];
      if (Array.isArray(v)) v.forEach((x) => x && set.add(x));
      else if (v) set.add(v);
    }
    return Array.from(set).sort((a, b) => compareText(String(a), String(b)));
  }

  function stats(books) {
    const byStatus = { "to-read": 0, reading: 0, read: 0 };
    let pagesRead = 0, ratedCount = 0, ratingSum = 0, audiobooks = 0, audioSeconds = 0, favorites = 0;
    const genres = {};
    for (const b of books) {
      byStatus[b.status] = (byStatus[b.status] || 0) + 1;
      if (b.status === "read" && b.pages && b.media !== "audio") pagesRead += b.pages;
      if (b.media === "audio") { audiobooks++; audioSeconds += b.duration || 0; }
      if (b.favorite) favorites++;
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
      audiobooks,
      audioHours: Math.round(audioSeconds / 3600),
      favorites,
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
    // Each series in reading order.
    series: { key: (b) => b.series, empty: "Not in a series", sortKey: (k) => titleSortKey(k), within: (a, b) => (a.seriesIndex ?? Infinity) - (b.seriesIndex ?? Infinity) },
    language: { key: (b) => languageName(b.language), empty: "Unknown language" },
    favorite: { key: (b) => (b.favorite ? "♥ Favorites" : "Other books"), order: ["♥ Favorites", "Other books"] },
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
    else if (g.sortKey) {
      const sk = new Map(keys.map((k) => [k, g.sortKey(k)])); // worked out once per group, not per comparison
      keys.sort((a, b) => { const x = sk.get(a), y = sk.get(b); return typeof x === "number" ? x - y : compareText(String(x), String(y)); });
    }
    else keys.sort((a, b) => compareText(a, b));
    const groups = keys.map((k) => ({ label: k, books: g.within ? map.get(k).slice().sort(g.within) : map.get(k) }));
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
      // An audiobook and an ebook of the same book are not duplicates of each other.
      const kind = b.media === "audio" ? "audio|" : "";
      const isbn = toIsbn13(b.isbn);
      if (isbn) link("isbn:" + kind + isbn, i, "isbn");
      const tk = kind + duplicateTitleKey(b.title);
      if (tk.length - kind.length >= 2) {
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
      for (const k of ["isbn", "genre", "year", "pages", "publisher", "shelf", "cover", "language", "description"]) {
        if (!keeper[k] && !patch[k] && o[k]) patch[k] = o[k];
      }
      if (!keeper.series && !patch.series && o.series) Object.assign(patch, { series: o.series, seriesIndex: o.seriesIndex });
      if (o.favorite) patch.favorite = true;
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

  /** 37800 -> "10 h 30 min", 2700 -> "45 min"; with { clock: true }: "10:30:00" / "45:00". */
  function formatDuration(seconds, { clock = false } = {}) {
    const t = Math.max(0, Math.floor(Number(seconds) || 0));
    const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
    const two = (n) => String(n).padStart(2, "0");
    if (clock) return h ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
    if (!h) return m ? `${m} min` : `${s} s`;
    return m ? `${h} h ${m} min` : `${h} h`;
  }

  // ---------- CSV ----------
  const CSV_COLUMNS = ["title", "author", "series", "seriesIndex", "isbn", "genre", "year", "pages", "publisher", "language", "status", "rating", "favorite", "shelf", "tags", "notes", "description", "cover", "format", "filePath", "narrator", "addedAt"];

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
    const alias = { "my rating": "rating", "isbn13": "isbn", "year published": "year", "number of pages": "pages", "bookshelves": "tags", "exclusive shelf": "status", "my review": "notes", "date added": "addedAt", "series index": "seriesIndex", "series number": "seriesIndex", "seriesindex": "seriesIndex" };
    const keys = header.map((h) => alias[h] || h);
    return nonEmpty.slice(1).map((r) => {
      const obj = {};
      keys.forEach((k, idx) => {
        if (!FIELDS.includes(k)) return;
        if (obj[k] && k === "isbn") return; // prefer the first ISBN column found
        obj[k] = (r[idx] || "").replace(/^="?|"$/g, "").trim();
      });
      if (obj.status === "currently-reading") obj.status = "reading";
      // Goodreads: a "favorites" shelf, and series in the title: "The Way of Kings (The Stormlight Archive, #1)".
      if (obj.tags) {
        const shelves = parseTags(obj.tags);
        const fav = shelves.filter((t) => /^(favou?rites?|избранное|любимые)$/i.test(t));
        if (fav.length) { obj.favorite = "true"; obj.tags = shelves.filter((t) => !fav.includes(t)).join(", "); }
      }
      if (obj.title && !obj.series) {
        const sp = splitSeries(obj.title);
        if (sp.series) Object.assign(obj, { title: sp.title, series: sp.series, seriesIndex: String(sp.index) });
      }
      return obj;
    }).filter((o) => o.title);
  }

  /** Merge imported books into the library; dedupe by ISBN, then title+author. */
  function mergeBooks(existing, incoming) {
    const result = existing.slice();
    const byIsbn = new Map();
    const byTitleAuthor = new Map();
    const taKey = (b) => b.title.toLowerCase() + "|" + b.author.toLowerCase() + (b.media === "audio" ? "|audio" : "");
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
    STATUSES, STATUS_LABELS, AUDIO_STATUS_LABELS, statusLabel, uid, normalizeIsbn, isValidIsbn, parseTags, normalizeBook,
    filterBooks, sortBooks, groupBooks, uniqueValues, stats, toCSV, parseCSV, mergeBooks, authorSortKey,
    findDuplicates, mergeDuplicateInto, duplicateTitleKey, toIsbn13, mergeLibraries, libraryFingerprint,
    AUDIO_FORMATS, decodeLegacy, decodeText, repairMojibake, cyrillicScore, scriptOf, searchFold, formatDuration,
    normalizeLanguage, languageName, cleanDescription, splitSeries, seriesLabel,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BookLib = api;
})(typeof window !== "undefined" ? window : globalThis);
