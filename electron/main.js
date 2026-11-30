// Electron main process: hosts the web app in a desktop window and gives it
// read-only access to the ebook folders the user chooses.
"use strict";
const { app, BrowserWindow, ipcMain, dialog, shell, Menu } = require("electron");
const path = require("node:path");
const fs = require("node:fs/promises");
const Scanner = require("../scanner.js");

const ROOT = path.join(__dirname, "..");
const IS_WIN = process.platform === "win32";
const MAX_FILES = 100000;
const MAX_READ = 16 * 1024 * 1024;

if (!app.requestSingleInstanceLock()) app.quit();

// ---------- Folders the user has granted (persisted across launches) ----------
const rootsFile = () => path.join(app.getPath("userData"), "folders.json");
let allowedRoots = new Set();
const keyOf = (p) => (IS_WIN ? path.resolve(p).toLowerCase() : path.resolve(p));

async function loadRoots() {
  try {
    const list = JSON.parse(await fs.readFile(rootsFile(), "utf8"));
    allowedRoots = new Set(list.map(keyOf));
  } catch { allowedRoots = new Set(); }
}
async function saveRoots() {
  try { await fs.writeFile(rootsFile(), JSON.stringify(Array.from(allowedRoots))); } catch { /* non-fatal */ }
}
async function allowRoots(paths) {
  for (const p of paths) allowedRoots.add(keyOf(p));
  await saveRoots();
}

/** Resolve a file inside a granted folder, refusing anything outside it. */
function resolveInside(root, relPath) {
  if (typeof root !== "string" || typeof relPath !== "string") throw new Error("Bad path");
  if (!allowedRoots.has(keyOf(root))) throw new Error("Folder not granted");
  const base = path.resolve(root);
  const full = path.resolve(base, relPath);
  const rel = path.relative(base, full);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) throw new Error("Path outside folder");
  if (!Scanner.isEbookFile(path.basename(full))) throw new Error("Not an ebook file");
  return full;
}

async function scanFolder(root) {
  if (!allowedRoots.has(keyOf(root))) throw new Error("Folder not granted");
  const out = [];
  async function walk(dir, prefix) {
    let entries;
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (out.length >= MAX_FILES) return;
      if (e.isSymbolicLink()) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!Scanner.SKIP_DIRS.test(e.name)) await walk(full, prefix + e.name + "/");
      } else if (e.isFile() && Scanner.isEbookFile(e.name)) {
        const st = await fs.stat(full).catch(() => null);
        if (st) out.push({ relPath: prefix + e.name, size: st.size });
      }
    }
  }
  await walk(path.resolve(root), "");
  return out;
}

// ---------- IPC ----------
function registerIpc() {
  ipcMain.handle("pick-folders", async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const res = await dialog.showOpenDialog(win, {
      title: "Choose folders with your ebooks",
      buttonLabel: "Add folders",
      properties: ["openDirectory", "multiSelections"],
    });
    if (res.canceled) return [];
    await allowRoots(res.filePaths);
    return res.filePaths;
  });

  ipcMain.handle("path-info", async (_e, paths) => {
    const result = [];
    for (const p of Array.isArray(paths) ? paths.slice(0, 200) : []) {
      if (typeof p !== "string" || !p) continue;
      const st = await fs.stat(p).catch(() => null);
      if (st) result.push({ path: p, name: path.basename(p), isDir: st.isDirectory() });
    }
    // Folders dropped onto the window count as granted, like picked ones.
    await allowRoots(result.filter((r) => r.isDir).map((r) => r.path));
    return result;
  });

  ipcMain.handle("scan-folder", (_e, root) => scanFolder(root));

  ipcMain.handle("read-range", async (_e, root, relPath, start, end) => {
    const full = resolveInside(root, relPath);
    start = Math.max(0, Math.floor(Number(start) || 0));
    end = Math.floor(Number(end) || 0);
    const length = Math.min(Math.max(0, end - start), MAX_READ);
    const fh = await fs.open(full, "r");
    try {
      const buf = Buffer.alloc(length);
      const { bytesRead } = await fh.read(buf, 0, length, start);
      return new Uint8Array(buf.buffer, buf.byteOffset, bytesRead);
    } finally {
      await fh.close();
    }
  });

  ipcMain.handle("open-file", async (_e, root, relPath) => {
    try { return await shell.openPath(resolveInside(root, relPath)); } catch (err) { return err.message; }
  });

  ipcMain.handle("show-in-folder", (_e, root, relPath) => {
    try { shell.showItemInFolder(resolveInside(root, relPath)); return ""; } catch (err) { return err.message; }
  });

  ipcMain.handle("forget-folder", async (_e, root) => {
    if (typeof root === "string") { allowedRoots.delete(keyOf(root)); await saveRoots(); }
  });
}

// ---------- Window ----------
function createWindow() {
  const win = new BrowserWindow({
    width: 1320,
    height: 880,
    minWidth: 380,
    minHeight: 500,
    title: "Book Organizer",
    backgroundColor: "#f6f3ee",
    icon: path.join(ROOT, "build", "icon.png"),
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  win.once("ready-to-show", () => win.show());

  // Web links open in the user's browser; the app window never navigates away.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, url) => {
    if (!url.startsWith("file://")) e.preventDefault();
  });

  win.loadFile(path.join(ROOT, "index.html"));
  return win;
}

function buildMenu() {
  const template = [
    { label: "File", submenu: [{ role: IS_WIN ? "quit" : "close" }] },
    { label: "Edit", submenu: [{ role: "undo" }, { role: "redo" }, { type: "separator" }, { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" }] },
    { label: "View", submenu: [{ role: "reload" }, { role: "toggleDevTools" }, { type: "separator" }, { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { type: "separator" }, { role: "togglefullscreen" }] },
    {
      label: "Help",
      submenu: [
        { label: "Data folder", click: () => shell.openPath(app.getPath("userData")) },
        { label: `About Book Organizer ${app.getVersion()}`, click: () => dialog.showMessageBox({ type: "info", title: "Book Organizer", message: `Book Organizer ${app.getVersion()}`, detail: "Catalog your books and ebook folders.\nBook data from Open Library and Google Books." }) },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.on("second-instance", () => {
  const win = BrowserWindow.getAllWindows()[0];
  if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
});

app.whenReady().then(async () => {
  if (IS_WIN) app.setAppUserModelId("com.bookorganizer.app");
  await loadRoots();
  registerIpc();
  buildMenu();
  createWindow();
  app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
