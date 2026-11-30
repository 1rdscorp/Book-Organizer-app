# Book Organizer

A lightweight web app for cataloging your personal book collection, both printed books and the ebook files on your computer. It has no build step and no dependencies: open `index.html` in a browser and start adding books.

## Install on Windows

1. Download **`Book-Organizer-Setup-<version>.exe`**. You can also rebuild it yourself: every push runs the
   **Build Windows app** workflow under the repository's *Actions* tab, and the files are attached there as
   `Book-Organizer-Windows`.
2. Double-click it. The installer is not code-signed, so Windows SmartScreen may show
   *"Windows protected your PC"*. Click **More info → Run anyway**.
3. Follow the setup steps. It installs for your user account only (no administrator rights needed) and adds
   Start menu and desktop shortcuts. It appears in *Settings → Apps*, where you can uninstall it.

Prefer not to install anything? Use **`Book-Organizer-Portable-<version>.exe`** instead: it runs directly
from wherever you put it (e.g. a USB stick).

The desktop app works the same as the web version, with some extras:
- choose **several folders at once** in the folder dialog,
- **Open file** opens the book in your usual ebook reader or PDF viewer, and **Show in folder** opens File Explorer at the file,
- folder access is remembered, so **⟳ rescan** and **Open file** keep working after restarts.

Your library is stored in `%APPDATA%\Book Organizer` (*Help → Data folder*). It is kept when you uninstall or
upgrade, so reinstalling brings everything back. Use **⋯ → Export JSON** for backups.

## Features

### Ebook folders from your computer
- **Add folders**: click **📁 Add folders** (once per folder), or **drag one or more folders** onto the page. All subfolders are scanned for ebooks: EPUB, PDF, MOBI, AZW/AZW3, KFX, FB2, DjVu, CBZ/CBR, LIT, PDB. Hidden and system folders are skipped.
- **Titles from the files**: the app reads the title, author and ISBN embedded in EPUB and PDF files. Otherwise it reads them from the file name, understanding common patterns like `Author - Title`, `Title - Author`, `Last, First - Title`, `Title by Author`, `Title (Author)`, `Title (1999)`, ISBN-only names, and junk such as `[retail]` or `(z-lib.org)`.
- **Titles and covers from the internet**: each book is matched on [Open Library](https://openlibrary.org), with [Google Books](https://books.google.com) as a fallback. This fills in the proper title, author, cover picture, original publication year, ISBN, page count and genre. Books that can't be matched are flagged under **Folders → "N not found online — review"**. For any book, **🔎 Find title & cover online** in the edit dialog lets you pick the right edition from a list of matches with covers.
- **Automatic sorting**: every book is assigned a genre (Fantasy, Science fiction, Mystery, History, Computers & programming, …), and the library is grouped by genre. Genre folders you already use (e.g. `Books/Fantasy/…`) take priority, and author-named folders help identify the author. Use **Group** to regroup by author, folder, file type, status, shelf or decade.
- **Folders panel**: filter by folder, **⟳ rescan** a folder to pick up new files (already-imported files are skipped), or remove a folder's books from the library. Files on disk are never moved, renamed or deleted.
- **Open file**: open a book's file straight from its edit dialog. In Chrome and Edge this keeps working after a reload, because the browser remembers folder access. In other browsers it works until the page is reloaded, after which you re-add the folder.
- If you already cataloged a printed copy of a book, its ebook is attached to that entry instead of creating a duplicate.

### Catalog

- **Catalog books** with title, author(s), ISBN, genre, year, pages, publisher, shelf/location, tags, a 1–5 star rating, notes and a cover image.
- **ISBN lookup**: type an ISBN and click *Look up* to fill in details from [Open Library](https://openlibrary.org). Covers are fetched automatically when an ISBN is set. Without a cover, the book gets a generated one.
- **Reading status**: *To read*, *Reading* or *Read*, with counts per status.
- **Search** across title, author, ISBN, tags, notes and more.
- **Filter** by status, genre, shelf, tag and minimum rating. **Sort** by date added, title (ignoring "The/A/An"), author last name, year, rating or pages.
- **Grid or list view**. The app remembers your view, sort and filters.
- **Stats**: total books, authors, books read, pages read, average rating and top genres.
- **Import / export** as JSON (full backup) or CSV. CSV import also accepts Goodreads library exports. Duplicates are merged by ISBN, or by title + author.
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

This writes `dist/Book-Organizer-Setup-<version>.exe` and `dist/Book-Organizer-Portable-<version>.exe`. It needs
[NSIS](https://nsis.sourceforge.io) (`makensis`) on your PATH: it's preinstalled on GitHub's Windows runners,
and on Linux you can install it with `apt install nsis`.
To publish a release with the installer attached, push a version tag such as `v1.0.0`.

## Data & privacy

Your library is stored in your browser's `localStorage`, and your ebook files are only read locally: they are never uploaded. The network requests are title/author/ISBN searches and cover images from Open Library and Google Books. Untick **Fetch titles & covers online** in the Folders panel to import without any online lookups. Because the data is per browser, use **⋯ → Export JSON** for backups or to move your library to another device.

## Development

| File | Purpose |
| --- | --- |
| `index.html` | Markup and the add/edit dialog |
| `styles.css` | Styling, including dark mode and responsive layout |
| `lib.js` | Pure logic with no DOM code: validation, search/filter/sort/group, stats, CSV, merge |
| `scanner.js` | Ebook handling with no DOM code: file-name parsing, EPUB/PDF metadata, genre classification, online matching |
| `app.js` | UI: rendering, events, storage, folder scanning, online lookups, import/export |
| `test/` | Unit tests for `lib.js` and `scanner.js` |
| `electron/` | Desktop app: window, folder access (read-only, limited to folders you choose), opening files |
| `build/` | App icon and the NSIS installer script |
| `scripts/make-installer.js` | Builds the Setup .exe from the packaged app |

```bash
npm test
```
