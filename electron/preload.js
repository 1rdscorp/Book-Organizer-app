// Exposes a small, explicit API to the web app. No Node.js access leaks into the page.
"use strict";
const { contextBridge, ipcRenderer, webUtils } = require("electron");

contextBridge.exposeInMainWorld("desktop", {
  platform: process.platform,
  pickFolders: () => ipcRenderer.invoke("pick-folders"),
  pathInfo: (paths) => ipcRenderer.invoke("path-info", paths),
  scanFolder: (root) => ipcRenderer.invoke("scan-folder", root),
  readRange: (root, relPath, start, end) => ipcRenderer.invoke("read-range", root, relPath, start, end),
  // Book details read by background threads (all CPU cores), straight from the file on disk.
  readMeta: (root, relPath, namePath, opts) => ipcRenderer.invoke("read-meta", root, relPath, namePath, opts),
  readAudioTags: (root, relPath, opts) => ipcRenderer.invoke("read-audio-tags", root, relPath, opts),
  cpuCount: () => ipcRenderer.invoke("cpu-count"),
  openFile: (root, relPath) => ipcRenderer.invoke("open-file", root, relPath),
  showInFolder: (root, relPath) => ipcRenderer.invoke("show-in-folder", root, relPath),
  forgetFolder: (root) => ipcRenderer.invoke("forget-folder", root),
  fileSize: (root, relPath) => ipcRenderer.invoke("file-size", root, relPath),
  // Which of these files are there (true), gone (false) or can't be checked now (null).
  filesExist: (root, relPaths) => ipcRenderer.invoke("files-exist", root, relPaths),
  // A bookmedia:// URL that streams an audio file (with seeking) to the audiobook player.
  mediaUrl: (root, relPath) => ipcRenderer.invoke("media-url", root, relPath),
  openDataFolder: () => ipcRenderer.invoke("open-data-folder"),
  trashFile: (root, relPath) => ipcRenderer.invoke("trash-file", root, relPath),
  // Cloud sync (library file in a Google Drive folder) and downloads
  syncConfig: () => ipcRenderer.invoke("sync-config"),
  syncChooseFolder: () => ipcRenderer.invoke("sync-choose-folder"),
  syncEnable: () => ipcRenderer.invoke("sync-enable"),
  syncDisable: () => ipcRenderer.invoke("sync-disable"),
  syncStat: () => ipcRenderer.invoke("sync-stat"),
  syncRead: () => ipcRenderer.invoke("sync-read"),
  syncWrite: (text) => ipcRenderer.invoke("sync-write", text),
  syncWriteCover: (id, bytes) => ipcRenderer.invoke("sync-write-cover", id, bytes),
  syncReadCover: (id) => ipcRenderer.invoke("sync-read-cover", id),
  syncDeleteCover: (id) => ipcRenderer.invoke("sync-delete-cover", id),
  syncOpenFolder: () => ipcRenderer.invoke("sync-open-folder"),
  downloadBook: (root, relPath, bookId) => ipcRenderer.invoke("download-book", root, relPath, bookId),
  removeDownload: (relPath, folder) => ipcRenderer.invoke("remove-download", relPath, folder),
  chooseDownloadDir: () => ipcRenderer.invoke("choose-download-dir"),
  openDownloadDir: () => ipcRenderer.invoke("open-download-dir"),
  onDownloadProgress: (callback) => {
    ipcRenderer.removeAllListeners("download-progress");
    ipcRenderer.on("download-progress", (_e, msg) => callback(msg));
  },
  folderStatus: (paths) => ipcRenderer.invoke("folder-status", paths),
  grantFolders: (paths) => ipcRenderer.invoke("grant-folders", paths),
  locateFolder: (name) => ipcRenderer.invoke("locate-folder", name),
  // AI assistant (keys stay in the main process; only status and results come back)
  aiStatus: () => ipcRenderer.invoke("ai-status"),
  aiSet: (patch) => ipcRenderer.invoke("ai-set", patch),
  aiSetKey: (provider, key) => ipcRenderer.invoke("ai-set-key", provider, key),
  aiClearKey: (provider) => ipcRenderer.invoke("ai-clear-key", provider),
  aiModels: (provider) => ipcRenderer.invoke("ai-models", provider),
  aiTest: () => ipcRenderer.invoke("ai-test"),
  aiSort: (payload) => ipcRenderer.invoke("ai-sort", payload),
  aiOpenKeyPage: (provider) => ipcRenderer.invoke("ai-open-key-page", provider),
  setMenuState: (state) => ipcRenderer.send("menu-state", state),
  onMenu: (callback) => {
    ipcRenderer.removeAllListeners("menu");
    ipcRenderer.on("menu", (_e, msg) => callback(msg));
  },
  pathForFile: (file) => {
    try { return webUtils.getPathForFile(file) || ""; } catch { return ""; }
  },
});
