// Exposes a small, explicit API to the web app. No Node.js access leaks into the page.
"use strict";
const { contextBridge, ipcRenderer, webUtils } = require("electron");

contextBridge.exposeInMainWorld("desktop", {
  platform: process.platform,
  pickFolders: () => ipcRenderer.invoke("pick-folders"),
  pathInfo: (paths) => ipcRenderer.invoke("path-info", paths),
  scanFolder: (root) => ipcRenderer.invoke("scan-folder", root),
  readRange: (root, relPath, start, end) => ipcRenderer.invoke("read-range", root, relPath, start, end),
  openFile: (root, relPath) => ipcRenderer.invoke("open-file", root, relPath),
  showInFolder: (root, relPath) => ipcRenderer.invoke("show-in-folder", root, relPath),
  forgetFolder: (root) => ipcRenderer.invoke("forget-folder", root),
  fileSize: (root, relPath) => ipcRenderer.invoke("file-size", root, relPath),
  openDataFolder: () => ipcRenderer.invoke("open-data-folder"),
  trashFile: (root, relPath) => ipcRenderer.invoke("trash-file", root, relPath),
  setMenuState: (state) => ipcRenderer.send("menu-state", state),
  onMenu: (callback) => {
    ipcRenderer.removeAllListeners("menu");
    ipcRenderer.on("menu", (_e, msg) => callback(msg));
  },
  pathForFile: (file) => {
    try { return webUtils.getPathForFile(file) || ""; } catch { return ""; }
  },
});
