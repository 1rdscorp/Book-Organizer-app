# Book Organizer

A lightweight web app for cataloging your personal book collection. It has no build step and no dependencies: open `index.html` in a browser and start adding books.

## Features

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

Open `index.html` directly, or serve the folder:

```bash
npm start   # serves on http://localhost:8080
```

## Data & privacy

Your library is stored in your browser's `localStorage` and never leaves your machine. The only network requests are ISBN lookups and cover images, both from Open Library. Because the data is per browser, use **⋯ → Export JSON** for backups or to move your library to another device.

## Development

| File | Purpose |
| --- | --- |
| `index.html` | Markup and the add/edit dialog |
| `styles.css` | Styling, including dark mode and responsive layout |
| `lib.js` | Pure logic with no DOM code: validation, search/filter/sort, stats, CSV, merge |
| `app.js` | UI: rendering, events, storage, ISBN lookup, import/export |
| `test/` | Unit tests for `lib.js` |

```bash
npm test
```
