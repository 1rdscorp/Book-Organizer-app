// Cloud sync and downloads for the desktop app.
//
// Cloud sync keeps the library file in a folder the user picks — normally inside Google Drive
// for desktop (e.g. "G:\My Drive\Book Organizer"), which Google syncs between PCs. Book files
// stay where they are (e.g. a network drive); any PC can copy a book to a local download
// folder with one click. All paths are chosen in native dialogs here in the main process, so
// the page can't point the app at arbitrary locations.
"use strict";
const { app, dialog, shell, BrowserWindow } = require("electron");
const path = require("node:path");
const fs = require("node:fs/promises");
const fss = require("node:fs");
const os = require("node:os");

const LIBRARY_FILE = "Book Organizer Library.json";
const COVERS_DIR = "Book Organizer Covers";
const MAX_LIBRARY_BYTES = 200 * 1024 * 1024;
const MAX_COVER_BYTES = 8 * 1024 * 1024;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** fs.stat that gives up after `ms` (an unreachable network share can otherwise hang for ~30 s). */
function statWithTimeout(p, ms = 6000) {
  return Promise.race([fs.stat(p), sleep(ms).then(() => { throw new Error("timeout"); })]);
}
const isDir = (p) => statWithTimeout(p).then((s) => s.isDirectory()).catch(() => false);

module.exports = function registerSync(ipcMain, { allowRoots, resolveInside, isAllowed }) {
  const configFile = () => path.join(app.getPath("userData"), "sync.json");
  const config = { folder: "", downloadDir: "" };
  let pendingFolder = "";

  async function load() {
    try { Object.assign(config, JSON.parse(await fs.readFile(configFile(), "utf8"))); } catch { /* first run */ }
    if (!config.downloadDir) config.downloadDir = path.join(app.getPath("downloads"), "Book Organizer");
    await allowRoots([config.downloadDir]);
  }
  const saveConfig = () => fs.writeFile(configFile(), JSON.stringify(config, null, 2)).catch(() => {});
  const libraryPath = () => path.join(config.folder, LIBRARY_FILE);
  const coversDir = () => path.join(config.folder, COVERS_DIR);
  const coverPath = (id) => {
    if (!/^[a-z0-9]{4,40}$/i.test(String(id))) throw new Error("Bad book id");
    return path.join(coversDir(), id + ".jpg");
  };
  const winOf = (e) => BrowserWindow.fromWebContents(e.sender);

  /** Where Google Drive for desktop usually mounts "My Drive". */
  function suggestDriveFolder() {
    const candidates = [];
    if (process.platform === "win32") for (const l of "GHIJKLMNOPQRSTUVWXYZDEF") candidates.push(`${l}:\\My Drive`);
    candidates.push(path.join(os.homedir(), "Google Drive", "My Drive"), path.join(os.homedir(), "Google Drive"), path.join(os.homedir(), "My Drive"));
    return candidates.find((p) => { try { return fss.statSync(p).isDirectory(); } catch { return false; } }) || "";
  }
  async function summary(folder) {
    try {
      const d = JSON.parse(await fs.readFile(path.join(folder, LIBRARY_FILE), "utf8"));
      return { books: Array.isArray(d.books) ? d.books.length : 0, savedAt: d.savedAt || "", savedBy: d.savedBy || "" };
    } catch { return null; }
  }

  // ---------- Library file ----------
  ipcMain.handle("sync-config", () => ({
    folder: config.folder,
    libraryFile: config.folder ? libraryPath() : "",
    downloadDir: config.downloadDir,
    computer: os.hostname(),
  }));

  ipcMain.handle("sync-choose-folder", async (e) => {
    const res = await dialog.showOpenDialog(winOf(e), {
      title: "Choose a folder on Google Drive for your library",
      buttonLabel: "Use this folder",
      defaultPath: config.folder || suggestDriveFolder() || app.getPath("documents"),
      properties: ["openDirectory", "createDirectory"],
    });
    if (res.canceled || !res.filePaths[0]) return null;
    pendingFolder = res.filePaths[0];
    return {
      folder: pendingFolder,
      existing: await summary(pendingFolder),
      looksLikeCloud: /google ?drive|my drive|onedrive|dropbox|icloud/i.test(pendingFolder),
    };
  });

  ipcMain.handle("sync-enable", async () => {
    if (!pendingFolder) throw new Error("No folder chosen");
    config.folder = pendingFolder;
    pendingFolder = "";
    await fs.mkdir(coversDir(), { recursive: true });
    await saveConfig();
    return { folder: config.folder, libraryFile: libraryPath() };
  });

  ipcMain.handle("sync-disable", async () => { config.folder = ""; await saveConfig(); });

  ipcMain.handle("sync-stat", async () => {
    if (!config.folder) return null;
    try {
      const st = await statWithTimeout(libraryPath());
      return { mtimeMs: st.mtimeMs, size: st.size };
    } catch (err) {
      if (err.code === "ENOENT" && (await isDir(config.folder))) return { missing: true };
      throw new Error("The sync folder isn't available right now: " + config.folder);
    }
  });

  ipcMain.handle("sync-read", async () => {
    if (!config.folder) return null;
    try {
      const st = await statWithTimeout(libraryPath());
      if (st.size > MAX_LIBRARY_BYTES) throw new Error("The library file is too large");
      return { text: await fs.readFile(libraryPath(), "utf8"), mtimeMs: st.mtimeMs };
    } catch (err) {
      if (err.code === "ENOENT" && (await isDir(config.folder))) return null; // no library there yet
      throw new Error(err.message && /too large/.test(err.message) ? err.message : "The sync folder isn't available right now: " + config.folder);
    }
  });

  ipcMain.handle("sync-write", async (_e, text) => {
    if (!config.folder) throw new Error("Cloud sync is off");
    if (typeof text !== "string" || text.length > MAX_LIBRARY_BYTES) throw new Error("Bad library data");
    JSON.parse(text); // never write something that isn't valid JSON
    const file = libraryPath();
    const tmp = `${file}.${process.pid}.tmp`;
    await fs.writeFile(tmp, text, "utf8");
    // Replace the old file in one step; cloud-sync clients sometimes hold a brief lock, so retry.
    for (let i = 0; ; i++) {
      try { await fs.rename(tmp, file); break; } catch (err) {
        if (i >= 5) { await fs.writeFile(file, text, "utf8"); await fs.rm(tmp, { force: true }); break; }
        await sleep(300 * (i + 1));
      }
    }
    return { mtimeMs: (await fs.stat(file)).mtimeMs };
  });

  // ---------- Cover pictures (shared so every PC shows the same covers) ----------
  ipcMain.handle("sync-write-cover", async (_e, id, bytes) => {
    if (!config.folder) return false;
    if (!(bytes instanceof Uint8Array) || bytes.length > MAX_COVER_BYTES) throw new Error("Bad cover");
    await fs.mkdir(coversDir(), { recursive: true });
    await fs.writeFile(coverPath(id), bytes);
    return true;
  });
  ipcMain.handle("sync-read-cover", async (_e, id) => {
    if (!config.folder) return null;
    try {
      const file = coverPath(id);
      if ((await fs.stat(file)).size > MAX_COVER_BYTES) return null;
      return new Uint8Array(await fs.readFile(file));
    } catch { return null; }
  });
  ipcMain.handle("sync-delete-cover", async (_e, id) => {
    if (!config.folder) return;
    await fs.rm(coverPath(id), { force: true }).catch(() => {});
  });
  ipcMain.handle("sync-open-folder", () => (config.folder ? shell.openPath(config.folder) : ""));

  // ---------- Downloading books to this PC ----------
  /** Copy files with progress reports; on failure nothing half-copied is left behind. */
  async function copyFiles(e, bookId, pairs, total) {
    let done = 0, lastSent = 0;
    for (const { src, dest } of pairs) {
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await new Promise((resolve, reject) => {
        const rs = fss.createReadStream(src);
        const ws = fss.createWriteStream(dest);
        rs.on("data", (chunk) => {
          done += chunk.length;
          const now = Date.now();
          if (now - lastSent > 200) { lastSent = now; e.sender.send("download-progress", { bookId, done, total }); }
        });
        rs.on("error", reject);
        ws.on("error", reject);
        ws.on("finish", resolve);
        rs.pipe(ws);
      });
    }
    e.sender.send("download-progress", { bookId, done: total, total });
  }
  const failed = (err) => new Error("Download failed: " + (err.code === "ENOSPC" ? "this PC's disk is full" : err.message));
  const SAFE_NAME = /[<>:"/\\|?*\u0000-\u001f]+/g;

  // One file (an ebook or a single-file audiobook), or the tracks of an audiobook (relPath is a
  // list): those are copied into a folder of their own, keeping their CD 1 / CD 2 layout.
  ipcMain.handle("download-book", async (e, root, relPath, bookId) => {
    await fs.mkdir(config.downloadDir, { recursive: true });
    if (Array.isArray(relPath)) {
      const rels = relPath.filter((r) => typeof r === "string").slice(0, 3000);
      if (!rels.length) throw new Error("Nothing to download");
      const srcs = rels.map((r) => resolveInside(root, r));
      const dirs = rels.map((r) => r.split("/").slice(0, -1));
      let common = dirs[0];
      for (const d of dirs) { let i = 0; while (i < common.length && i < d.length && common[i] === d[i]) i++; common = common.slice(0, i); }
      const inner = rels.map((r) => r.split("/").slice(common.length).join("/"));
      const base = (common[common.length - 1] || path.basename(srcs[0], path.extname(srcs[0]))).replace(SAFE_NAME, " ").trim() || "Audiobook";
      let name = base;
      for (let n = 2; fss.existsSync(path.join(config.downloadDir, name)); n++) name = `${base} (${n})`;
      const part = path.join(config.downloadDir, name + ".part");
      let total = 0;
      for (const src of srcs) total += (await fs.stat(src)).size;
      try {
        await fs.rm(part, { recursive: true, force: true });
        await copyFiles(e, bookId, srcs.map((src, i) => ({ src, dest: path.join(part, ...inner[i].split("/")) })), total);
        await fs.rename(part, path.join(config.downloadDir, name));
      } catch (err) {
        await fs.rm(part, { recursive: true, force: true }).catch(() => {});
        throw failed(err);
      }
      return { root: config.downloadDir, relPath: name + "/" + inner[0], folder: name, files: inner.map((r) => name + "/" + r), size: total };
    }
    const src = resolveInside(root, relPath);
    const base = path.basename(src);
    const ext = path.extname(base);
    const stem = base.slice(0, base.length - ext.length);
    let name = base;
    for (let n = 2; fss.existsSync(path.join(config.downloadDir, name)); n++) name = `${stem} (${n})${ext}`;
    const dest = path.join(config.downloadDir, name);
    const part = dest + ".part";
    const total = (await fs.stat(src)).size;
    try {
      await copyFiles(e, bookId, [{ src, dest: part }], total);
      await fs.rename(part, dest);
    } catch (err) {
      await fs.rm(part, { force: true }).catch(() => {});
      throw failed(err);
    }
    return { root: config.downloadDir, relPath: name, size: total };
  });

  // A downloaded file, or (folder) a downloaded audiobook's folder, goes to the Recycle Bin.
  ipcMain.handle("remove-download", async (_e, relPath, folder) => {
    try {
      if (typeof folder === "string" && folder) {
        if (folder !== path.basename(folder) || folder === "." || folder === ".." || /[\\/]/.test(folder)) throw new Error("Bad folder");
        const dir = path.join(config.downloadDir, folder);
        if (!(await isDir(dir))) throw new Error("The folder isn't there any more");
        await shell.trashItem(dir);
        return "";
      }
      await shell.trashItem(resolveInside(config.downloadDir, relPath));
      return "";
    } catch (err) { return err.message || "Couldn't remove the file"; }
  });

  ipcMain.handle("choose-download-dir", async (e) => {
    const res = await dialog.showOpenDialog(winOf(e), {
      title: "Choose where downloaded books are saved on this PC",
      buttonLabel: "Save books here",
      defaultPath: config.downloadDir,
      properties: ["openDirectory", "createDirectory"],
    });
    if (res.canceled || !res.filePaths[0]) return null;
    config.downloadDir = res.filePaths[0];
    await allowRoots([config.downloadDir]);
    await saveConfig();
    return config.downloadDir;
  });

  ipcMain.handle("open-download-dir", async () => {
    await fs.mkdir(config.downloadDir, { recursive: true }).catch(() => {});
    return shell.openPath(config.downloadDir);
  });

  // ---------- Folders listed in a synced library ----------
  ipcMain.handle("folder-status", async (_e, paths) => Promise.all((Array.isArray(paths) ? paths : []).slice(0, 500).map(async (p) => ({
    path: p,
    exists: typeof p === "string" && !!p && (await isDir(p)),
    granted: typeof p === "string" && !!p && isAllowed(p),
  }))));

  // The library on Google Drive may list folders this PC has never been allowed to read:
  // the person confirms them here, in a native dialog the page cannot answer by itself.
  ipcMain.handle("grant-folders", async (e, paths) => {
    const list = [];
    for (const p of (Array.isArray(paths) ? paths : []).slice(0, 100)) if (typeof p === "string" && p && !isAllowed(p) && (await isDir(p))) list.push(p);
    if (!list.length) return [];
    const { response } = await dialog.showMessageBox(winOf(e), {
      type: "question",
      buttons: ["Allow", "Not now"],
      defaultId: 0,
      cancelId: 1,
      title: "Folder access",
      message: "Allow Book Organizer to read the ebook folders used by your synced library?",
      detail: list.join("\n") + "\n\nBook Organizer only reads ebook files in these folders.",
    });
    if (response !== 0) return [];
    await allowRoots(list);
    return list;
  });

  ipcMain.handle("locate-folder", async (e, name) => {
    const res = await dialog.showOpenDialog(winOf(e), {
      title: `Find the folder “${String(name || "").slice(0, 80)}” on this PC`,
      buttonLabel: "This is the folder",
      properties: ["openDirectory"],
    });
    if (res.canceled || !res.filePaths[0]) return null;
    await allowRoots([res.filePaths[0]]);
    return res.filePaths[0];
  });

  return { load };
};
