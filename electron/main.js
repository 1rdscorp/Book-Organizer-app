// Electron main process: hosts the web app in a desktop window and gives it
// read-only access to the ebook folders the user chooses.
"use strict";
const { app, BrowserWindow, ipcMain, dialog, shell, Menu, nativeTheme } = require("electron");
const path = require("node:path");
const fs = require("node:fs/promises");
const Scanner = require("../scanner.js");
const registerSync = require("./sync.js");
const registerAI = require("./ai.js");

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
let syncModule = null;
let aiModule = null;
function registerIpc() {
  aiModule = registerAI(ipcMain);
  syncModule = registerSync(ipcMain, { allowRoots, resolveInside, isAllowed: (p) => allowedRoots.has(keyOf(p)) });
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

  ipcMain.handle("file-size", async (_e, root, relPath) => {
    try { return (await fs.stat(resolveInside(root, relPath))).size; } catch { return null; }
  });

  // Duplicates: the user can send a copy's file to the Recycle Bin (recoverable), never delete it outright.
  ipcMain.handle("trash-file", async (_e, root, relPath) => {
    try { await shell.trashItem(resolveInside(root, relPath)); return ""; } catch (err) { return err.message || "Could not move the file"; }
  });

  ipcMain.handle("open-data-folder", () => shell.openPath(app.getPath("userData")));

  // The page reports its settings so menu checkmarks match; menu clicks are sent back as commands.
  ipcMain.on("menu-state", (_e, state) => {
    if (!state || typeof state !== "object") return;
    const pick = (v, allowed, fallback) => (allowed.includes(v) ? v : fallback);
    menuState = {
      view: pick(state.view, ["grid", "list"], "grid"),
      group: pick(state.group, GROUPS.map((g) => g[0]), "none"),
      sort: pick(state.sort, SORTS.map((g) => g[0]), "added"),
      theme: pick(state.theme, ["system", "light", "dark"], "system"),
      openWith: pick(state.openWith, ["reader", "system"], "reader"),
      autoLookup: !!state.autoLookup,
      preferFileData: !!state.preferFileData,
    };
    nativeTheme.themeSource = menuState.theme;
    buildMenu();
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
    autoHideMenuBar: false,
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

// ---------- Menu bar ----------
const GROUPS = [["none", "None"], ["genre", "Genre"], ["author", "Author"], ["folder", "Folder"], ["format", "File type"], ["status", "Status"], ["shelf", "Shelf"], ["decade", "Decade"]];
const SORTS = [["added", "Recently added"], ["title", "Title"], ["author", "Author (last name)"], ["year", "Year (newest)"], ["rating", "Rating"], ["pages", "Pages"]];
let menuState = { view: "grid", group: "none", sort: "added", theme: "system", openWith: "reader", autoLookup: true, preferFileData: true };

function send(cmd, value) {
  const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
  if (win) win.webContents.send("menu", { cmd, value });
}

function buildMenu() {
  const radio = (list, key, cmd) => list.map(([value, label]) => ({
    label, type: "radio", checked: menuState[key] === value, click: () => send(cmd, value),
  }));
  const template = [
    {
      label: "&File",
      submenu: [
        { label: "Add Folders…", accelerator: "CmdOrCtrl+O", click: () => send("add-folders") },
        { label: "Rescan All Folders", accelerator: "F5", click: () => send("rescan-all") },
        { label: "Manage Folders…", click: () => send("folders") },
        { label: "Sync Now", accelerator: "CmdOrCtrl+Shift+S", click: () => send("sync-now") },
        { label: "Add Book…", accelerator: "CmdOrCtrl+N", click: () => send("add-book") },
        { type: "separator" },
        { label: "Import Library (JSON / CSV)…", accelerator: "CmdOrCtrl+I", click: () => send("import") },
        {
          label: "Export Library",
          submenu: [
            { label: "As JSON (full backup)…", accelerator: "CmdOrCtrl+S", click: () => send("export-json") },
            { label: "As CSV (spreadsheet)…", click: () => send("export-csv") },
          ],
        },
        { type: "separator" },
        { label: "Read Titles && Covers from Book Files", click: () => send("refresh-files") },
        { label: "Look Up Missing Books Online", click: () => send("retry-lookup") },
        { type: "separator" },
        { label: "Load Sample Books", click: () => send("sample") },
        { type: "separator" },
        { role: IS_WIN ? "quit" : "close", label: IS_WIN ? "E&xit" : undefined },
      ],
    },
    {
      label: "&Edit",
      submenu: [
        { role: "undo" }, { role: "redo" }, { type: "separator" },
        { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" },
        { type: "separator" },
        { label: "Find Books…", accelerator: "CmdOrCtrl+F", click: () => send("find") },
        { label: "Find Duplicates…", accelerator: "CmdOrCtrl+D", click: () => send("duplicates") },
        { label: "Sort with AI…", accelerator: "CmdOrCtrl+Shift+A", click: () => send("ai-sort") },
        { type: "separator" },
        { label: "Delete All Books…", click: () => send("delete-all") },
      ],
    },
    {
      label: "&View",
      submenu: [
        { label: "Grid", type: "radio", checked: menuState.view === "grid", accelerator: "CmdOrCtrl+1", click: () => send("view", "grid") },
        { label: "List", type: "radio", checked: menuState.view === "list", accelerator: "CmdOrCtrl+2", click: () => send("view", "list") },
        { type: "separator" },
        { label: "Group By", submenu: radio(GROUPS, "group", "group") },
        { label: "Sort By", submenu: radio(SORTS, "sort", "sort") },
        { type: "separator" },
        { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
        { role: "reload" },
        { role: "toggleDevTools" },
      ],
    },
    {
      label: "&Settings",
      submenu: [
        { label: "Preferences…", accelerator: "CmdOrCtrl+,", click: () => send("settings") },
        { label: "Folders…", click: () => send("folders") },
        { label: "Cloud Sync && Downloads…", click: () => send("settings", "sync") },
        { label: "AI Assistant…", click: () => send("settings", "ai") },
        { type: "separator" },
        { label: "Use Title && Cover from the Book File", type: "checkbox", checked: menuState.preferFileData, click: (item) => send("prefer-file", item.checked) },
        { label: "Look Up Missing Details Online", type: "checkbox", checked: menuState.autoLookup, click: (item) => send("auto-lookup", item.checked) },
        {
          label: "Open Books In",
          submenu: [
            { label: "Book Organizer Reader", type: "radio", checked: menuState.openWith === "reader", click: () => send("open-with", "reader") },
            { label: "Default Windows App", type: "radio", checked: menuState.openWith === "system", click: () => send("open-with", "system") },
          ],
        },
        {
          label: "Theme",
          submenu: [
            { label: "Same as Windows", type: "radio", checked: menuState.theme === "system", click: () => send("theme", "system") },
            { label: "Light", type: "radio", checked: menuState.theme === "light", click: () => send("theme", "light") },
            { label: "Dark", type: "radio", checked: menuState.theme === "dark", click: () => send("theme", "dark") },
          ],
        },
        { type: "separator" },
        { label: "Open Data Folder", click: () => shell.openPath(app.getPath("userData")) },
      ],
    },
    {
      label: "&Help",
      submenu: [
        {
          label: "Keyboard Shortcuts",
          click: () => dialog.showMessageBox({
            type: "info", title: "Keyboard shortcuts", message: "Keyboard shortcuts",
            detail: "Ctrl+O  Add folders\nCtrl+N  Add book\nCtrl+F  Find books\nCtrl+D  Find duplicates\nRight-click a book  Read, edit, remove cover, delete\nCtrl+,  Settings\nCtrl+1 / Ctrl+2  Grid / list view\n\nIn the reader:\n← / →  Previous / next\nF  Full screen\nCtrl+ / Ctrl−  Text size or zoom\nEsc  Back to library",
          }),
        },
        { label: `About Book Organizer ${app.getVersion()}`, click: () => dialog.showMessageBox({ type: "info", title: "Book Organizer", message: `Book Organizer ${app.getVersion()}`, detail: "Catalog and read your books and ebook folders.\nBook data from Open Library and Google Books.\nPDF rendering by PDF.js (Mozilla)." }) },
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
  await syncModule.load();
  await aiModule.load();
  buildMenu();
  createWindow();
  app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
