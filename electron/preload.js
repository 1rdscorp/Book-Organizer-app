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
  pathForFile: (file) => {
    try { return webUtils.getPathForFile(file) || ""; } catch { return ""; }
  },
});
