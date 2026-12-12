# Book Organizer

A lightweight web app for cataloging your personal book collection: printed books, the ebook files on your computer, and audiobooks, which it can also play. It has no build step and no dependencies: open `index.html` in a browser and start adding books.

## Install on Windows

1. Download **`Book-Organizer-Setup-<version>.exe`**. You can also rebuild it yourself: every push runs the
   **Build Windows app** workflow under the repository's *Actions* tab, and the files are attached there as
   `Book-Organizer-Windows`.
2. Double-click it. The installer is not code-signed, so Windows SmartScreen may show
   *"Windows protected your PC"*. Click **More info → Run anyway**.
3. Follow the setup steps. It installs for your user account only (no administrator rights needed) and adds
   Start menu and desktop shortcuts. It appears in *Settings → Apps*, where you can uninstall it.

Because the app isn't code-signed and each version is new to Microsoft, Microsoft Defender (and browsers
that use it) can mistake a new download for a threat, usually with a detection name ending in `!ml`
(a machine-learning guess). You can report it at https://www.microsoft.com/wdsi/filesubmission as
"incorrectly detected", or check the file at https://www.virustotal.com. There is no portable exe any more:
self-extracting programs like it were flagged most often.

The desktop app works the same as the web version, with some extras:
- a menu bar with **File**, **Edit**, **View**, **Settings** and **Help** (e.g. *File → Add Folders…* `Ctrl+O`, *Edit → Find Books…* `Ctrl+F`, *Settings → Preferences…* `Ctrl+,`),
- choose **several folders at once** in the folder dialog,
- **Open file** opens the book in your usual ebook reader or PDF viewer, and **Show in folder** opens File Explorer at the file,
- audiobooks of any length stream straight from the disk or network drive, with instant seeking,
- folder access is remembered, so **⟳ rescan** and **Open file** keep working after restarts.

Your library is stored in `%APPDATA%\Book Organizer` (*Help → Data folder*). It is kept when you uninstall or
upgrade, so reinstalling brings everything back. Use **⋯ → Export JSON** for backups.

## Cloud Sync: one library on several PCs (desktop app)

Keep the library file on **Google Drive** and your book files on a **network drive**. Any PC can then browse, read, and with one click download books.

**Set up (once per PC):**
1. Install **Google Drive for desktop** (free from Google). It shows your Drive in File Explorer, usually as `G:\My Drive`. OneDrive and Dropbox folders work too.
2. On the first PC, add your network book folder: **File → Add Folders…**. Choosing it by its network path (e.g. `\\NAS\Books`) works best, because every PC then finds it the same way.
3. Open **Settings → Cloud Sync & Downloads…** and click **☁ Choose sync folder…**. Pick a folder on Google Drive, e.g. `G:\My Drive\Book Organizer`.
4. On each other PC, do step 3 with **the same folder**. The libraries are combined, never overwritten. If a PC hasn't been allowed to read the network folder yet, it asks once. If that PC reaches the drive by a different path or drive letter, **Settings → Folders → Locate…** tells it where the folder is. That choice is remembered only on that PC.

**What syncs:** books and everything you record about them (status, ratings, tags, notes, edits), folders, deletions, cover pictures (stored next to the library as `Book Organizer Covers`), reading positions ("Continue reading" picks up where you stopped on the other PC), and "not duplicates" choices. Appearance and other settings stay per PC.

**How it works:**
- Every change is merged book by book: the most recent edit of each book wins, and edits made on two PCs at the same time are both kept.
- The app checks the shared file every 20 seconds and whenever its window comes back into focus. **File → Sync Now** (`Ctrl+Shift+S`) syncs immediately.
- The **☁ Synced** button next to the search box shows the state. If Google Drive isn't available, it says **☁ Offline**: you keep working, and everything syncs when it's back.

**⬇ Download to this PC:** right-click a book (or use the button in *Edit details*) to copy its file from the network drive to this PC. Downloaded books show a green **⬇ On this PC** badge and open from the local copy, so they work away from home too. **Remove from this PC** moves the local copy to the Recycle Bin; the original on the network drive is untouched. The download folder is shown in Settings, defaults to `Downloads\Book Organizer`, and can be changed there.

## AI assistant: sort books with AI (desktop app)

Let an AI model suggest a **genre** for each book, **tags** (such as the series and its number, a sub-genre or the audience), and **corrected titles and authors** for books whose names came from messy file names. You review every suggestion before anything changes.

**Connect a provider (once, after installing):** open **Settings → AI assistant** (also under the *Settings* menu).

| Provider | What you need |
|---|---|
| **Anthropic (Claude)** (default) | An API key from console.anthropic.com. Defaults to Claude Opus 5.5. |
| **OpenAI** | An API key from platform.openai.com |
| **Google Gemini** | An API key from aistudio.google.com |
| **Ollama** | Free, runs on your own PC: install Ollama and download a model in it. Nothing leaves your PC. |

1. Choose the provider. Paste your API key and click **Save key** (**Get an API key** opens the provider's page).
2. The app loads the provider's models and picks one. Choose another in **Model** if you like.
3. **Test connection** checks the key and model without using any credit.

API keys are stored encrypted by Windows and are only used by the app's background process; the app's page never sees them. **Remove key** deletes a key from this PC.

**Sort with AI:** click **✨ AI sort** in the toolbar, use **Edit → Sort with AI…** (`Ctrl+Shift+A`), or right-click a book → **✨ Sort with AI…**.
1. Choose **which books**: those without a genre, those shown by the current search and filters, all books, or the one you right-clicked.
2. Choose **what to suggest**: genre (from the standard list, or allow new genres), tags, and title/author corrections.
3. Review the suggestions. Low-confidence ones start unticked. Then click **Apply**. **Undo** reverts everything at once.

Books are sent in batches of 25. Only the title, author, year, file name, genre and tags are sent, never folder paths or the books themselves. Usage is billed by the provider to your account (Ollama is free).

How it works: Claude is called through Anthropic's official SDK. It uses structured outputs, so the answer always has the expected shape, low effort (sorting is a simple classification task), and Anthropic's server-side refusal fallback on models that support it. Every answer from any provider is checked before it's shown. Only books that were sent, genres from the allowed list, and short tags and titles are accepted.

## Features

### Ebook and audiobook folders from your computer
- **Add folders**: click **📁 Add folders** (once per folder), or **drag one or more folders** onto the page. All subfolders are scanned for ebooks (EPUB, PDF, MOBI, AZW/AZW3, KFX, FB2, DjVu, CBZ/CBR, LIT, PDB) and audiobooks (MP3, M4B, M4A, AAC, OGG, Opus, FLAC, WAV, WMA). Hidden and system folders are skipped.
- **Titles from the files**: the app reads the title, author, ISBN, series, description and language embedded in the book files (see *Details from the book itself* below). Otherwise it reads them from the file name, understanding common patterns like `Author - Title`, `Title - Author`, `Last, First - Title`, `Title by Author`, `Title (Author)`, `Title (1999)`, ISBN-only names, and junk such as `[retail]` or `(z-lib.org)`.
- **Junk titles are skipped**: titles that tools leave inside files instead of the book's title — "Document1", "Microsoft Word - draft.docx", "ABBYY FineReader 11", "scan0001", "Untitled-1", "Без названия", a title that is just the author's name, identifiers like `BOOK_FINAL_v2` — and authors like "Admin" or "Пользователь" are ignored, and the file name is used instead.
- **Titles from file names**: when the file names are better than what's inside the files, take the title from the name:
  - **Settings → Book titles and authors come from → The file name** (*Settings → Book Titles From → File Name* in the desktop app) for every book you add. Switching it offers to rename the books already in your library too.
  - **📄 Title from file name** in *Edit book* (next to *Find title & cover online*; the line below it shows what the file name gives), or right-click a book → **📄 Title from file name**, for one book.
  - **⋯ → Titles from file names (books shown)…** (*File → Titles from File Names…*) for all the books on screen: narrow them with the search box or filters first, e.g. one folder. It shows examples first, and there's **Undo**.
  - The file name's author, series and number (and an audiobook folder's narrator) come along. An audiobook made of several files takes its folder's name.
  - Titles you take from file names, or type yourself in *Edit book*, are kept: online lookups and **Read Titles & Covers from Book Files** don't change them.
- **Series from file and folder names**: `Pratchett - Discworld 08 - Guards! Guards!`, `[Discworld 08]`, `Guards! Guards! (Discworld #8)`, `The Wheel of Time, Book 3 - The Dragon Reborn`, `Дозоры 1. Ночной дозор`, and numbered files in a series folder (`Foundation/02 - Foundation and Empire`).
- **Titles and covers from the internet**: each book is matched on [Open Library](https://openlibrary.org), with [Google Books](https://books.google.com) as a fallback. This fills in the proper title, author, cover picture, original publication year, ISBN, page count and genre. Books that can't be matched are flagged under **Folders → "N not found online — review"**. For any book, **🔎 Find title & cover online** in the edit dialog lets you pick the right edition from a list of matches with covers.
- **Automatic sorting**: every book is assigned a genre (Fantasy, Science fiction, Mystery, History, Computers & programming, …), and the library is grouped by genre. Genre folders you already use (e.g. `Books/Fantasy/…`) take priority, and author-named folders help identify the author. Use **Group** to regroup by author, series, folder, file type, status, shelf, decade, language or favorites.
- **⟳ Rescan all folders** (on the main screen, or *File → Rescan All Folders*, `F5`) looks for new books in every folder at once, and **removes books whose files are gone** (deleted, or moved out of your folders). An audiobook that lost only some of its tracks keeps the others. The summary says how many were removed, with **Undo**; when more than 50 books would go at once, or every book of a folder, you're asked first. A folder that can't be reached right now, such as a network drive that's offline, is skipped and named in the summary, and its books are kept; so is any file that can't be read at the moment. A book whose file moved to another of your folders follows it instead of being removed. (The **⟳ Rescan** of a single folder in *Settings → Folders* only adds books: it can't see where a file went.)
- **Moved or renamed files are recognised**: when a rescan finds a file that used to be somewhere else in your folders (moved between two added folders, into a subfolder, or renamed), the book follows it instead of appearing twice, keeping its status, rating, notes, tags, favorite, reading or listening position and picture. A file counts as moved when it has the same name, size and type as a book whose file is gone, or the same size and type and the same title or ISBN inside (when it was renamed too); audiobook folders when their files have the same names and total size. A copy (the original is still there) is added as a separate book, and nothing is treated as moved while the old folder can't be reached (e.g. a network drive that's off). In the browser this works in Chrome and Edge, where folder access is remembered.
- **Folders** live in **Settings → Folders** (*File → Manage Folders…* in the desktop app). **Show** a folder's books, **⟳ Rescan** it to pick up new files (already-imported files are skipped), or **Remove** its books from the library. Use the **Folder** filter in the sidebar to browse one folder. Files on disk are never moved, renamed or deleted here.
- **Big libraries (100,000 books and more)**: adding books uses the whole computer. The desktop app reads the files on every CPU core at once (background threads read them straight from the disk), and cover pictures are made on the other cores. On a 4-core PC, 100,000 EPUBs with covers are added in about 5 minutes, at the same speed from the first book to the last. PDF and DjVu books are slower, because the first page has to be drawn to make the cover. While books are being added the library is saved every few seconds (only the new books are written), so nothing is lost if the app is closed half-way: rescan and it carries on. The library opens in a few seconds whatever its size, and books are shown a page at a time — more appear as you scroll, or with **Show more books**.
- **Open file**: open a book's file straight from its edit dialog. In Chrome and Edge this keeps working after a reload, because the browser remembers folder access. In other browsers it works until the page is reloaded, after which you re-add the folder.
- If you already cataloged a printed copy of a book, its ebook is attached to that entry instead of creating a duplicate.

### Audiobooks
- **One book, not hundreds of tracks**: a folder of MP3s becomes one audiobook, including books split into `CD 1`, `CD 2`… (or `Disc 1`, `Диск 1`) folders. A folder of separate M4B files becomes one book per file. Tracks play in order by their track and disc numbers, or by name ("Chapter 2" before "Chapter 10").
- **Details from the tags**: title, author, **narrator**, year, publisher, length and **chapters** are read from the files (ID3 tags in MP3, iTunes tags and chapters in M4B/M4A, Vorbis comments in FLAC/OGG/Opus, WMA tags). The narrator also comes from notes like "Read by …" / "Читает …" in the tags or the folder name, e.g. `Jane Austen - Emma (read by Juliet Stevenson)`.
- **Covers**: a `cover.jpg` / `folder.jpg` in the book's folder, or the picture inside the file.
- Audiobooks say **To listen** / **Listening** / **Listened** instead of *To read* / *Reading* / *Read*. The **🎧** icon under that (or **🎧 Listen** on the cover, or in the book's details) opens the **player**, docked at the bottom of the window so you can keep browsing:
  - play/pause, back 15 s / forward 30 s, previous/next chapter, a seek bar for the current chapter and a thin bar for the whole book (click it to jump anywhere),
  - the **chapter list** (☰): the chapters inside an M4B/MP3, or the files of a multi-file book,
  - **speed** from 0.75× to 3× (the voice keeps its pitch), the time left at that speed, and volume,
  - a **sleep timer** (5 min to 1 hour, or *at the end of this chapter*), which fades out gently,
  - keys: `Space` play/pause, `←`/`→` back 15 s / forward 30 s, and your keyboard's **media keys**.
- **It remembers where you stopped** in every audiobook and picks up a few seconds earlier, so you hear where you were ("Continue listening · 42%"). Positions travel with Cloud Sync, and a finished book is marked *Read* (with Undo).
- Audiobooks show their length and narrator in the library. Use the **Type** filter (*Ebooks / Audiobooks / Physical books*) to see just one kind. Stats count audiobooks and hours of listening.
- In the desktop app, **⬇ Download to this PC** copies a multi-file audiobook as a folder (keeping its CD folders), and the player uses the copy when it's there.
- **WMA audiobooks play too** (in the desktop app): WMA 1, WMA 2 (WMA 9 Standard), WMA Pro and WMA Lossless are decoded with FFmpeg's WMA decoders as you listen, so long files start at once and seeking, chapters, speed and the sleep timer work as for MP3s. Copy-protected (DRM) WMA files and WMA Voice recordings can't be played; for those, and in the browser version, **Open in default app** plays them in your usual player.

### Russian (Cyrillic) titles
- Russian titles, authors and narrators are read correctly from **file and folder names, tags and book files**, including old files saved in **Windows-1251**, **KOI8-R** or DOS (866) encoding: ID3 tags from Winamp-era taggers, FB2 and EPUB metadata, MOBI files and CSV imports.
- Titles that were already garbled (e.g. `Ìàñòåð è Ìàðãàðèòà` or `ÐœÐ°ÑÑ‚ÐµÑ€`) are repaired automatically, including books imported by older versions.
- Russian name formats are understood: `Булгаков М.А. - Мастер и Маргарита` → *М. А. Булгаков*, `Толстой Лев Николаевич` → *Лев Николаевич Толстой*. So are words like `Том 1` / `Книга 2` / `Часть 3`, narrators in `(читает Олег Табаков)` and Russian genre names (Фантастика, Детектив, Фэнтези, Любовный роман…).
- Search ignores the difference between **ё** and **е**, and upper/lower case.
- A Russian title is never replaced by an online match in another language, and the AI assistant keeps titles in their original language and alphabet.

### Built-in reader
- Read **EPUB, PDF, DjVu, FB2 and CBZ** books inside the app. PDFs that need more than the basics also work:
  - **scanned books**, whose pages are JBIG2 or JPEG 2000 images,
  - PDFs that rely on **standard fonts** they don't embed,
  - **Chinese, Japanese and Korean** text.

  The decoders, fonts and character maps PDF.js needs for these ship with the app, in `vendor/pdfjs/data`, and load only when a PDF needs them. In the sepia and dark themes, scanned pages are tinted too. Click the **📖** icon under a book's status (*To read*, *Reading*…), **📖 Read** on its cover, or **Read** in its details.
- The table of contents comes from the book (PDF bookmarks for PDFs), and links inside the book work.
- Light, sepia and dark reading themes that recolor the pages themselves (PDF page backgrounds and text included) as well as the toolbar. Adjustable text size (or zoom for PDFs and comics), and a serif or sans-serif font.
- **Full screen** (`⛶` button or the `F` key): the toolbar slides away while you read and comes back only when you move the pointer to the very top of the screen (or tap there); it hides again when you move back down to the page. The pointer hides when you stop moving it. `Esc` leaves full screen.
- Your place is remembered for every book ("Continue reading · 67%").
- Keys: `←`/`→` for the previous/next section or page, `Ctrl +`/`Ctrl −` for text size, `F` for full screen, and `Esc` to go back to the library.
- **DjVu** books (scanned books are often DjVu): black-and-white, colour and mixed pages, the book's bookmarks as the table of contents, zoom and the reading themes. Only the pages you look at are read from the file, so large books on a network drive open quickly. Books stored as one file per page (an `index.djvu` with page files next to it) work too, and are added to the library as one book. Text inside DjVu pages can't be selected yet.
- Books are shown in an isolated frame where scripts can't run. Other formats (MOBI, AZW3, CBR…) open in your default ebook app.
- **Settings → Open books in** can switch to always using your default app instead.

### Details from the book itself
- The title, author, ISBN, **series and number**, **description**, **language** and **cover picture** are read from inside the file:
  - **EPUB:** the package details, including Calibre's series and EPUB 3 collections; illustrators and translators aren't mistaken for authors; the main title is chosen over subtitles. The cover declared in the book. When the package has no ISBN, the copyright page is checked.
  - **PDF:** the first page becomes the cover; title, author, subject, keywords, language and ISBN come from the document info, and an ISBN printed on the first pages (the copyright page) or the back is found too.
  - **DjVu:** the first page becomes the cover; title, author, year and publisher come from the book's metadata, the page count from its directory, and an ISBN from the hidden text of its first pages.
  - **Kindle MOBI/AZW/AZW3:** the book's own header, description, language and cover. This works even for DRM-protected books.
  - **FB2:** the cover page, series (`<sequence>`), annotation and language.
  - **CBZ:** the first page and ComicInfo (series, issue number, summary, language).
  - **Audiobooks:** series tags (`SERIES`, iTunes movement, or a grouping like "Discworld, Book 8"), descriptions and language.
- Online lookups fill in a description and language from Google Books when the file has none, and take series names out of titles like "Guards! Guards! (Discworld #8)".
- With **Settings → Use the title and cover from the book file** (on by default), the file's own title and cover always win. The internet only fills in what's missing: year, genre, ISBN, and a cover for files without one.
- **File → Read Titles & Covers from Book Files** re-reads every file. Use it for books imported by an older version: it fills in series, descriptions, languages and ISBNs that are still empty.
- Cover thumbnails are stored locally (IndexedDB), not in your library file.

### Your own book pictures
In **Add book** / **Edit book**, the **Picture** area shows the book's current cover. You can:
- click **📷 Upload picture…**, **drag** an image onto the window, or **paste** one (`Ctrl+V`, e.g. a photo of your copy or a screenshot). JPG, PNG, WebP, GIF and BMP work.
- click **Remove picture** to go back to the plain generated cover.

A picture you upload always takes priority over covers from the book file or the internet, and refreshing won't replace it. Typing a cover URL, or picking a match with **🔎 Find title & cover online**, replaces it. Pictures are stored on your computer (IndexedDB, resized to at most 600×900); they aren't part of the JSON/CSV export.

Windows such as *Edit book*, *Settings*, *Duplicates* and *Sort with AI* close only with **✕**, **Cancel** or **Save**/**Done** (or `Esc`), not by clicking outside them, so a stray click doesn't throw away your changes.

### Favorites
- Click the **♡** on a book's cover (it shows when you point at the book), right-click a book → **Add to Favorites**, or tick **♥ In my Favorites** in *Edit book*.
- **♥ Favorites** in the sidebar shows only your favorites (*View → Favorites Only*, `Ctrl+Shift+F`, in the desktop app). **Group → Favorites** puts them first.
- Favorites travel with Cloud Sync, JSON and CSV exports. A Goodreads export's *favorites* shelf becomes Favorites.

### Right-click menu
Right-click any book (or select it and press the Menu key / `Shift+F10`) for quick actions:
- **📖 Read** / **🎧 Listen** / **Open file**, **♡ Add to / Remove from Favorites**, **📄 Title from file name**, **⏮ Listen from the beginning** (audiobooks you've started), **✏️ Edit details…**, and **📂 Show in folder** (desktop app).
- **🖼️ Remove cover picture**: the book shows its plain generated cover. The removed picture doesn't come back from online lookups or **Read Titles & Covers from Book Files**. Use **Restore cover picture** in the same menu, or set a cover URL in *Edit details*, to bring one back.
- **🗑️ Delete from library**, with **Undo**. This doesn't touch the file.
- **🗑️ Delete file (Recycle Bin)…** (desktop app): moves the book's file (all of an audiobook's files) to the Recycle Bin and removes it from the library.

In the desktop app, right-clicking a text box (in *Add book* / *Edit book*, the search box, Settings…) gives **Cut, Copy, Paste, Delete, Select All, Undo and Redo**, and selected text anywhere (inside books too) can be copied. Right-click the **picture** in *Add book* / *Edit book* to **paste a picture** from the clipboard (or a copied picture link), upload, copy or remove it.

### Find duplicates
**Edit → Find Duplicates…** (`Ctrl+D`), or **⋯ → Find duplicates…** in the browser, groups books that are probably the same.

**What counts as a duplicate:**
- the same ISBN (ISBN-10 and ISBN-13 are treated as equal),
- the same title and author (subtitles and "The/A" are ignored, and a copy with no author matches any copy with the same title),
- an identical file (same type and size).

**For each group:**
- The app suggests the best copy to keep.
- **Keep this one** removes the other copies and merges what you recorded on them into the kept copy: the best rating and reading status, tags and notes.
- **Not duplicates** hides the group for good.
- In the desktop app you can also tick **Move the removed copies' files to the Recycle Bin**. You can restore them from the Recycle Bin.

### Settings
Folders, theme (same as Windows / light / dark), where titles come from (inside the book file, or the file name), title & cover source, online lookups, how books open, and reading theme, font and text size. Open it from **Settings → Preferences…** in the desktop app, or **⋯ → Settings…** in the browser.

### Catalog

- **Double-click a book** (or select it and press `Enter`) to open *Edit book*; a single click only selects it. On a touch screen, a tap opens it. Under each book's status, **📖** opens the reader and **🎧** starts an audiobook (or opens the file in your usual app, for formats the app can't show).

- **Catalog books** with title, author(s), series and number, ISBN, genre, year, pages, publisher, language, shelf/location, tags, a 1–5 star rating, favorite, description, notes and a cover image. Audiobooks also have a narrator and their length.
- **ISBN lookup**: type an ISBN and click *Look up* to fill in details from [Open Library](https://openlibrary.org). Covers are fetched automatically when an ISBN is set. Without a cover, the book gets a generated one.
- **Reading status**: *To read*, *Reading* or *Read*, with counts per status.
- **Search** across title, author, ISBN, tags, notes and more.
- **Filter** by status, type (ebook / audiobook / physical), genre, shelf, tag and minimum rating. **Sort** by date added, title (ignoring "The/A/An"), author last name, year, rating, pages, or series (each series in reading order).
- **Grid or list view**. The app remembers your view, sort and filters.
- **Stats**: total books, authors, books read, pages read, average rating and top genres.
- **Import / export** as JSON (full backup) or CSV. CSV import also accepts Goodreads library exports (series in titles like "(The Stormlight Archive, #1)" and the *favorites* shelf are understood). Duplicates are merged by ISBN, or by title + author.
- **Search** also looks at series names and descriptions.
- **Undo** after deleting, duplicate detection when adding, keyboard shortcuts (`/` to search, `n` to add a book), dark mode, and a mobile-friendly layout.

## Running

**In a browser:** open `index.html` directly, or serve the folder:

```bash
npm start   # serves on http://localhost:8080
```

**As a desktop app (development):**

```bash
npm install
npm run app
```

**Building the Windows installer:**

```bash
npm run dist:win
```

This writes `dist/Book-Organizer-Setup-<version>.exe`. It uses [NSIS](https://nsis.sourceforge.io)
(`makensis`): an installed one if there is one (on Linux, `apt install nsis`), otherwise the copy
electron-builder downloads into its cache.
To publish a release with the installer attached, push a version tag such as `v1.0.0`.

## Data & privacy

Your library is stored in your browser's IndexedDB (each book is a record of its own, so a save only writes what changed; versions before 1.10 used `localStorage`, which holds only a few thousand books, and the library moves over by itself the first time 1.10 starts). Your ebook files are only read locally: they are never uploaded. The network requests are title/author/ISBN searches and cover images from Open Library and Google Books. Untick **Fetch titles & covers online** in the Folders panel to import without any online lookups. Because the data is per browser, use **⋯ → Export JSON** for backups or to move your library to another device.

## Development

| File | Purpose |
| --- | --- |
| `index.html` | Markup and the add/edit dialog |
| `styles.css` | Styling, including dark mode and responsive layout |
| `lib.js` | Pure logic with no DOM code: validation, search/filter/sort/group, stats, CSV, merge |
| `scanner.js` | Ebook and audiobook handling with no DOM code: file-name parsing, EPUB/PDF/MOBI/FB2/CBZ metadata and covers, grouping audio files into audiobooks, genre classification, online matching |
| `audiometa.js` | Audio tags with no DOM code: ID3v1/v2 (with chapters), MP4/M4B (iTunes tags, Nero and QuickTime chapters), FLAC, Ogg Vorbis/Opus, WAV, WMA; lengths and cover pictures |
| `reader.js` | Built-in reader (EPUB, PDF, DjVu, FB2, CBZ) and PDF/DjVu cover rendering |
| `djvu.js` | DjVu structure with no DOM code: page directory, bookmarks, metadata, hidden text (its BZZ/ZP decoder follows the MIT-licensed djvu-rs crates) |
| `player.js` | Audiobook player: chapters, speed, sleep timer, media keys, remembered positions |
| `vendor/pdfjs/` | PDF.js, bundled into plain scripts by `npm run vendor:pdfjs` so it works from `file://`, plus its image decoders, character maps and standard fonts in `data/` |
| `electron/wma.js` | Plays WMA in the desktop app: decodes it as you listen and streams WAV to the player through `bookmedia://` (with seeking) |
| `vendor/wma/` | [@audio/decode-wma](https://github.com/audiojs/decode/tree/master/packages/decode-wma): FFmpeg's WMA decoders compiled to WebAssembly (LGPL-2.1-or-later, see its `LICENSE` and `LICENSE.ffmpeg`; source: FFmpeg `release/7.1` built by that project's `build.sh`), bundled by `npm run vendor:wma` |
| `vendor/djvu/` | [djvu-rs](https://github.com/matyushkin/djvu-rs) (MIT), the WebAssembly DjVu page renderer, bundled into plain scripts by `npm run vendor:djvu` |
| `app.js` | UI: rendering, events, storage, folder scanning, online lookups, import/export |
| `test/` | Unit tests for `lib.js`, `scanner.js`, `audiometa.js` (tiny audio files in `test/fixtures/audio`), `electron/wma.js`, `electron/meta-worker.js`, `djvu.js` (`test/fixtures/djvu`) and `ai-core.js` |
| `electron/` | Desktop app: window, folder access (read-only, limited to folders you choose), opening files, audio streaming (`bookmedia://`, with seeking); `sync.js` handles Cloud Sync and downloads |
| `electron/meta-worker.js` | Background thread that reads titles, authors, covers and audio tags straight from book files on disk (the main process runs one per CPU core while books are added) |
| `ai-core.js` | AI sorting without provider specifics: builds the request and JSON schema, validates the answers |
| `electron/ai.js` | AI providers (Anthropic SDK, OpenAI, Gemini, Ollama), encrypted API keys, model lists |
| `build/` | App icon and the NSIS installer script |
| `scripts/make-installer.js` | Builds the Setup .exe from the packaged app |

```bash
npm test
```
