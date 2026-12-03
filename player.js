/* Audiobook player: a bar docked at the bottom of the library window, so you can keep browsing
 * while you listen. Plays single files (M4B/MP3 with chapters) and books made of many tracks,
 * remembers where you stopped, and has speed, sleep timer, chapter list, keyboard and media keys.
 * Exposes window.AudioPlayer. Positions are stored with the reading positions (BookReader), so
 * they travel with Cloud Sync. */
(function () {
  "use strict";
  const L = window.BookLib;
  const SETTINGS_KEY = "book-organizer:player";
  const SPEEDS = [0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
  const SAVE_EVERY = 10000; // ms while playing (not synced every time)
  const RESUME_REWIND = 5; // seconds of context when you come back

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const clock = (s) => L.formatDuration(s, { clock: true });

  function readSettings() {
    try { return { rate: 1, volume: 1, ...JSON.parse(localStorage.getItem(SETTINGS_KEY)) }; } catch { return { rate: 1, volume: 1 }; }
  }
  const settings = readSettings();
  function saveSettings() {
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch { /* storage unavailable */ }
  }

  let el = null; // DOM references, filled on first open
  let cur = null; // { book, tracks, sections, opts, track, url, ... }
  let saveTimer = null, sleepTimer = null, sleepAtChapterEnd = false, sleepEndsAt = 0, sleepTick = null;
  let seeking = false;

  function dom() {
    if (el) return el;
    el = {
      root: $("player"), audio: $("player-audio"), cover: $("player-cover"), title: $("player-title"), sub: $("player-sub"),
      play: $("player-play"), prev: $("player-prev"), next: $("player-next"), back: $("player-back"), fwd: $("player-fwd"),
      range: $("player-range"), time: $("player-time"), left: $("player-left"), overall: $("player-overall"),
      overallFill: $("player-overall").querySelector("i"), overallText: $("player-overall-text"),
      speed: $("player-speed"), sleep: $("player-sleep"), volume: $("player-volume"), list: $("player-list"),
      chapters: $("player-chapters"), close: $("player-close"), error: $("player-error"),
    };
    el.speed.innerHTML = SPEEDS.map((s) => `<option value="${s}">${s}×</option>`).join("");
    el.audio.volume = clamp(settings.volume, 0, 1);
    el.volume.value = el.audio.volume;
    bind();
    return el;
  }
  const clamp = (v, a, b) => Math.min(b, Math.max(a, Number(v) || 0));

  // ---------- Timeline ----------
  // Every book is a list of tracks (files). "Sections" are what the chapter list and the seek bar
  // show: the chapters inside a single file, or one section per track for a folder of tracks.
  function buildSections() {
    const { tracks, book } = cur;
    if (tracks.length === 1 && book.chapters && book.chapters.length > 1) {
      return book.chapters.map((c, i) => ({ title: c.title || `Chapter ${i + 1}`, track: 0, start: c.start, end: book.chapters[i + 1] ? book.chapters[i + 1].start : null }));
    }
    return tracks.map((t, i) => ({ title: t.title || `Track ${i + 1}`, track: i, start: 0, end: null }));
  }
  const trackDuration = (i) => {
    const t = cur.tracks[i];
    return (i === cur.track && isFinite(el.audio.duration) && el.audio.duration > 0) ? el.audio.duration : t.duration || 0;
  };
  const sectionEnd = (s) => (s.end != null ? s.end : trackDuration(s.track));
  function trackOffset(i) {
    let n = 0;
    for (let k = 0; k < i; k++) n += trackDuration(k);
    return n;
  }
  function totalDuration() {
    let n = 0;
    for (let k = 0; k < cur.tracks.length; k++) n += trackDuration(k);
    return n;
  }
  const globalTime = () => trackOffset(cur.track) + (el.audio.currentTime || 0);
  function currentSectionIndex() {
    const t = el.audio.currentTime || 0;
    let idx = 0;
    cur.sections.forEach((s, i) => { if (s.track < cur.track || (s.track === cur.track && s.start <= t + 0.25)) idx = i; });
    return idx;
  }

  // ---------- Loading tracks ----------
  async function loadTrack(index, time = 0, autoplay = false) {
    const t = cur.tracks[index];
    if (!t) return false;
    hideError();
    const token = (cur.loadToken = {});
    let url;
    try { url = await t.getUrl(); } catch (err) { url = null; }
    if (token !== cur.loadToken || !cur) return false;
    if (!url) { showError("Can't reach this file right now. Is the drive or network folder connected?"); return false; }
    if (cur.url && cur.url !== url && cur.release) cur.release(cur.url);
    cur.track = index;
    cur.url = url;
    el.audio.src = url;
    el.audio.playbackRate = settings.rate;
    await new Promise((resolve) => {
      const done = () => { el.audio.removeEventListener("loadedmetadata", done); el.audio.removeEventListener("error", done); resolve(); };
      el.audio.addEventListener("loadedmetadata", done);
      el.audio.addEventListener("error", done);
    });
    if (token !== cur.loadToken) return false;
    if (el.audio.error) return false;
    learnDuration(index);
    if (time > 0) el.audio.currentTime = Math.min(time, Math.max(0, (el.audio.duration || time) - 1));
    el.audio.playbackRate = settings.rate;
    if (autoplay) await play();
    update();
    return true;
  }
  /** The real length of a track (tags can be missing or wrong) goes back to the library. */
  function learnDuration(index) {
    const d = el.audio.duration;
    if (!isFinite(d) || d <= 0) return;
    const t = cur.tracks[index];
    if (Math.abs((t.duration || 0) - d) > 2) {
      t.duration = d;
      if (cur.opts.onDurations) cur.opts.onDurations(cur.tracks.map((x) => x.duration || 0));
    }
  }

  async function play() {
    if (!cur) return;
    if (!el.audio.src) { await loadTrack(cur.track, 0, true); return; }
    try { await el.audio.play(); } catch (err) { if (err && err.name !== "AbortError") showError(playError()); }
  }
  function pause() { if (cur && !el.audio.paused) el.audio.pause(); }
  function toggle() { if (!cur) return; if (el.audio.paused) play(); else pause(); }

  /** Jump to a time on the whole-book timeline. */
  async function seekGlobal(seconds, autoplay = !el.audio.paused) {
    let t = Math.max(0, seconds);
    cur.sleepSection = null;
    for (let i = 0; i < cur.tracks.length; i++) {
      const d = trackDuration(i);
      if (t < d || i === cur.tracks.length - 1 || !d) {
        if (i === cur.track) { el.audio.currentTime = Math.min(t, d || t); update(); }
        else await loadTrack(i, t, autoplay);
        return;
      }
      t -= d;
    }
  }
  function skip(delta) { if (cur) seekGlobal(globalTime() + delta); }
  async function goSection(index, autoplay = !el.audio.paused || el.audio.ended) {
    const s = cur.sections[index];
    if (!s) return;
    cur.sleepSection = null;
    if (s.track === cur.track) { el.audio.currentTime = s.start; if (autoplay) play(); update(); }
    else await loadTrack(s.track, s.start, autoplay);
    saveProgress(false);
  }
  function prevSection() {
    const i = currentSectionIndex();
    const s = cur.sections[i];
    // Like a CD player: the first press goes back to the start of this chapter.
    if (el.audio.currentTime - s.start > 3 || i === 0) goSection(i);
    else goSection(i - 1);
  }
  function nextSection() {
    const i = currentSectionIndex();
    if (i < cur.sections.length - 1) goSection(i + 1);
  }

  // ---------- Progress ----------
  function saveProgress(silent) {
    if (!cur || !el.audio.src) return;
    const total = totalDuration();
    const g = globalTime();
    const finished = cur.finished || (total > 0 && total - g < 1);
    const percent = finished ? 100 : total > 0 ? Math.min(99, Math.round((g / total) * 100)) : 0;
    window.BookReader.setProgress(cur.book.id, { track: cur.track, time: Math.round((el.audio.currentTime || 0) * 10) / 10, percent, audio: true }, { silent });
    if (cur.opts.onProgress) cur.opts.onProgress(percent);
  }

  // ---------- UI ----------
  function update() {
    if (!cur) return;
    const a = el.audio;
    const si = currentSectionIndex();
    const s = cur.sections[si];
    const end = sectionEnd(s);
    const inSec = Math.max(0, (a.currentTime || 0) - s.start);
    const len = Math.max(0, end - s.start);
    if (!seeking) el.range.value = len ? Math.round((inSec / len) * 1000) : 0;
    el.time.textContent = clock(inSec);
    el.left.textContent = len ? "−" + clock(Math.max(0, len - inSec)) : "";
    const total = totalDuration();
    const g = globalTime();
    el.overallFill.style.width = total ? ((g / total) * 100).toFixed(2) + "%" : "0";
    const many = cur.sections.length > 1;
    el.sub.textContent = [cur.book.author, many ? s.title : ""].filter(Boolean).join(" · ");
    el.overallText.textContent = total ? `${clock(g)} of ${clock(total)}${a.playbackRate !== 1 ? ` · ${clock((total - g) / a.playbackRate)} left at ${a.playbackRate}×` : ` · ${Math.round((g / total) * 100)}%`}` : "";
    el.next.disabled = si >= cur.sections.length - 1;
    el.list.hidden = !many;
    const playing = !a.paused && !a.ended;
    el.play.textContent = playing ? "❚❚" : "▶";
    el.play.setAttribute("aria-label", playing ? "Pause" : "Play");
    el.play.title = playing ? "Pause (Space)" : "Play (Space)";
    if (cur.shownSection !== si) {
      cur.shownSection = si;
      for (const li of el.chapters.children) li.classList.toggle("current", Number(li.dataset.i) === si);
      mediaMetadata();
    }
    if ("mediaSession" in navigator) {
      navigator.mediaSession.playbackState = playing ? "playing" : "paused";
      try {
        if (len > 0 && isFinite(a.duration)) navigator.mediaSession.setPositionState({ duration: a.duration, position: Math.min(a.currentTime, a.duration), playbackRate: a.playbackRate });
      } catch { /* not supported */ }
    }
    updateSleepLabel();
  }
  function renderChapters() {
    el.chapters.innerHTML = cur.sections.map((s, i) => {
      const len = s.end != null ? s.end - s.start : Math.max(0, (cur.tracks[s.track].duration || 0) - s.start);
      return `<li data-i="${i}"><button type="button" data-section="${i}"><span class="n">${i + 1}</span><span class="t">${esc(s.title)}</span><span class="d">${len ? clock(len) : ""}</span></button></li>`;
    }).join("");
    cur.shownSection = -1;
  }
  function showError(msg) {
    el.error.hidden = false;
    el.error.innerHTML = esc(msg) + (cur && cur.opts.onOpenExternal ? ` <button type="button" class="btn link" data-player-external>Open in default app</button>` : "");
  }
  function hideError() { el.error.hidden = true; }
  function playError() {
    const fmt = cur ? String(cur.tracks[cur.track].format || cur.book.format || "").toLowerCase() : "";
    if (fmt === "wma") {
      return window.desktop
        ? "This WMA file can't be played here. It may be copy-protected (DRM) or recorded as WMA Voice."
        : "WMA audiobooks play in the Book Organizer desktop app. In the browser, open the file in another app.";
    }
    return "This file can't be played. It may be damaged, or in a format this app can't play.";
  }

  function mediaMetadata() {
    if (!("mediaSession" in navigator) || !cur) return;
    const s = cur.sections[currentSectionIndex()];
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: cur.sections.length > 1 ? s.title : cur.book.title,
        artist: cur.book.author || "",
        album: cur.book.title,
        artwork: cur.cover ? [{ src: cur.cover }] : [],
      });
    } catch { /* not supported */ }
  }

  // ---------- Sleep timer ----------
  function setSleep(value) {
    clearTimeout(sleepTimer);
    clearInterval(sleepTick);
    sleepTimer = sleepTick = null;
    sleepAtChapterEnd = value === "chapter";
    sleepEndsAt = 0;
    const minutes = Number(value);
    if (minutes > 0) {
      sleepEndsAt = Date.now() + minutes * 60000;
      sleepTimer = setTimeout(fadeOutAndPause, minutes * 60000);
      sleepTick = setInterval(updateSleepLabel, 15000);
    }
    updateSleepLabel();
  }
  function fadeOutAndPause() {
    const a = el.audio, start = a.volume;
    let n = 0;
    const step = setInterval(() => {
      n++;
      a.volume = Math.max(0, start * (1 - n / 20));
      if (n >= 20) {
        clearInterval(step);
        pause();
        a.volume = start;
        el.sleep.value = "";
        setSleep("");
      }
    }, 250);
  }
  function updateSleepLabel() {
    const off = el.sleep.querySelector('option[value=""]');
    if (sleepEndsAt) {
      const left = Math.max(1, Math.ceil((sleepEndsAt - Date.now()) / 60000));
      el.sleep.title = `Stops playing in ${left} min`;
    } else el.sleep.title = sleepAtChapterEnd ? "Stops at the end of this chapter" : "Sleep timer";
    if (off) off.textContent = sleepEndsAt || sleepAtChapterEnd ? "☾ Off" : "☾ Sleep";
    el.sleep.classList.toggle("on", !!(sleepEndsAt || sleepAtChapterEnd));
  }

  // ---------- Events ----------
  function bind() {
    const a = el.audio;
    a.addEventListener("timeupdate", () => {
      if (!cur) return;
      if (sleepAtChapterEnd) {
        const si = currentSectionIndex();
        if (cur.sleepSection == null) cur.sleepSection = si;
        if (si !== cur.sleepSection) {
          pause();
          goSection(si, false);
          sleepAtChapterEnd = false;
          cur.sleepSection = null;
          el.sleep.value = "";
          updateSleepLabel();
        }
      } else cur.sleepSection = null;
      update();
    });
    a.addEventListener("play", () => {
      update();
      clearInterval(saveTimer);
      saveTimer = setInterval(() => saveProgress(true), SAVE_EVERY);
      if (cur) cur.finished = false;
    });
    a.addEventListener("pause", () => { clearInterval(saveTimer); update(); saveProgress(false); });
    a.addEventListener("durationchange", () => { if (cur) { learnDuration(cur.track); update(); } });
    a.addEventListener("ratechange", update);
    a.addEventListener("ended", async () => {
      if (!cur) return;
      if (sleepAtChapterEnd && cur.sections.length > 1) {
        sleepAtChapterEnd = false; el.sleep.value = ""; updateSleepLabel();
        if (cur.track < cur.tracks.length - 1) await loadTrack(cur.track + 1, 0, false);
        saveProgress(false);
        return;
      }
      if (cur.track < cur.tracks.length - 1) { await loadTrack(cur.track + 1, 0, true); return; }
      cur.finished = true;
      saveProgress(false);
      update();
      if (cur.opts.onFinished) cur.opts.onFinished();
    });
    a.addEventListener("error", () => { if (cur && a.src) showError(playError()); update(); });

    el.play.addEventListener("click", toggle);
    el.back.addEventListener("click", () => skip(-15));
    el.fwd.addEventListener("click", () => skip(30));
    el.prev.addEventListener("click", prevSection);
    el.next.addEventListener("click", nextSection);
    el.range.addEventListener("input", () => {
      seeking = true;
      const s = cur.sections[currentSectionIndex()];
      const len = sectionEnd(s) - s.start;
      el.time.textContent = clock((el.range.value / 1000) * len);
    });
    el.range.addEventListener("change", () => {
      const s = cur.sections[currentSectionIndex()];
      const len = sectionEnd(s) - s.start;
      seeking = false;
      if (len > 0) { el.audio.currentTime = s.start + Math.min(len - 0.5, (el.range.value / 1000) * len); saveProgress(true); }
      update();
    });
    el.overall.addEventListener("click", (e) => {
      const r = el.overall.getBoundingClientRect();
      const total = totalDuration();
      if (total > 0 && r.width > 0) seekGlobal(((e.clientX - r.left) / r.width) * total);
    });
    el.speed.addEventListener("change", () => {
      settings.rate = Number(el.speed.value) || 1;
      el.audio.playbackRate = settings.rate;
      saveSettings();
    });
    el.volume.addEventListener("input", () => {
      settings.volume = clamp(el.volume.value, 0, 1);
      el.audio.volume = settings.volume;
      saveSettings();
    });
    el.sleep.addEventListener("change", () => setSleep(el.sleep.value));
    el.list.addEventListener("click", () => {
      el.chapters.hidden = !el.chapters.hidden;
      el.list.setAttribute("aria-expanded", String(!el.chapters.hidden));
      if (!el.chapters.hidden) {
        const li = el.chapters.querySelector("li.current");
        if (li) li.scrollIntoView({ block: "nearest" });
      }
    });
    el.chapters.addEventListener("click", (e) => {
      const b = e.target.closest("[data-section]");
      if (b) goSection(Number(b.dataset.section), true);
    });
    el.close.addEventListener("click", () => close());
    el.title.addEventListener("click", () => { if (cur && cur.opts.onShowBook) cur.opts.onShowBook(); });
    el.root.addEventListener("click", (e) => {
      if (e.target.closest("[data-player-external]") && cur && cur.opts.onOpenExternal) cur.opts.onOpenExternal();
    });

    // Space plays/pauses; ← / → skip back 15 s / forward 30 s (when you're not typing somewhere).
    document.addEventListener("keydown", (e) => {
      if (!cur || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      if (document.querySelector("dialog[open]") || (window.BookReader && window.BookReader.isOpen())) return;
      const t = document.activeElement;
      const typing = t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable);
      if (e.key === " " && !typing && !(t && /^(BUTTON|A|SUMMARY)$/.test(t.tagName))) { e.preventDefault(); toggle(); }
      else if (!typing && e.key === "ArrowLeft" && (!t || t === document.body)) { e.preventDefault(); skip(-15); }
      else if (!typing && e.key === "ArrowRight" && (!t || t === document.body)) { e.preventDefault(); skip(30); }
    });
    window.addEventListener("pagehide", () => saveProgress(true));

    if ("mediaSession" in navigator) {
      const ms = navigator.mediaSession;
      const on = (action, fn) => { try { ms.setActionHandler(action, fn); } catch { /* unsupported action */ } };
      on("play", () => play());
      on("pause", () => pause());
      on("stop", () => pause());
      on("seekbackward", (d) => skip(-((d && d.seekOffset) || 15)));
      on("seekforward", (d) => skip((d && d.seekOffset) || 30));
      on("previoustrack", () => cur && prevSection());
      on("nexttrack", () => cur && nextSection());
      on("seekto", (d) => { if (cur && d && d.seekTime != null) { el.audio.currentTime = d.seekTime; update(); } });
    }
  }

  // ---------- Public API ----------
  /**
   * Open a book in the player.
   * book: the library entry (id, title, author, chapters for single files).
   * tracks: [{ title, duration, format, getUrl: async () => url }] in playing order.
   * opts: { cover, release(url), onClose, onOpenExternal, onShowBook, onProgress(percent),
   *         onDurations(seconds[]), onFinished, autoplay = true }
   */
  async function open(book, tracks, opts = {}) {
    dom();
    if (cur && cur.book.id === book.id) {
      el.root.hidden = false;
      if (el.audio.paused) play();
      return;
    }
    if (cur) close({ keepBar: true });
    cur = { book, tracks: tracks.map((t) => ({ ...t })), opts, track: 0, url: "", cover: opts.cover || "", release: opts.release || null, finished: false };
    cur.sections = buildSections();
    el.title.textContent = book.title || "Audiobook";
    el.title.title = "Show this book in the library";
    el.cover.hidden = !cur.cover;
    if (cur.cover) el.cover.src = cur.cover;
    else el.cover.removeAttribute("src");
    el.speed.value = String(settings.rate);
    if (!el.speed.value) { settings.rate = 1; el.speed.value = "1"; }
    el.chapters.hidden = true;
    el.list.setAttribute("aria-expanded", "false");
    renderChapters();
    el.root.hidden = false;
    document.body.classList.add("has-player");

    // Pick up where you stopped (a few seconds earlier, to hear where you were).
    const pos = window.BookReader.getProgress(book.id);
    let track = 0, time = 0;
    if (pos && pos.audio && pos.percent < 100) {
      track = clamp(Math.floor(pos.track), 0, cur.tracks.length - 1);
      time = Math.max(0, (Number(pos.time) || 0) - RESUME_REWIND);
      if (time < 10) time = 0;
    }
    cur.track = track;
    update();
    mediaMetadata();
    await loadTrack(track, time, opts.autoplay !== false);
  }
  function close({ keepBar = false } = {}) {
    if (!cur) return;
    saveProgress(false);
    clearInterval(saveTimer);
    el.audio.pause();
    const { url, release, opts } = cur;
    cur = null;
    el.audio.removeAttribute("src");
    el.audio.load();
    if (url && release) release(url);
    setSleep("");
    el.sleep.value = "";
    if (!keepBar) {
      el.root.hidden = true;
      document.body.classList.remove("has-player");
      if ("mediaSession" in navigator) { try { navigator.mediaSession.metadata = null; navigator.mediaSession.playbackState = "none"; } catch { /* ignore */ } }
    }
    hideError();
    if (opts.onClose) opts.onClose();
  }

  window.AudioPlayer = {
    open, close, play, pause, toggle,
    isOpen: () => !!cur,
    isPlaying: () => !!(cur && el && !el.audio.paused),
    currentBookId: () => (cur ? cur.book.id : null),
  };
})();
