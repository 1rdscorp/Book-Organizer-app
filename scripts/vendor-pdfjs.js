// Bundles PDF.js (an ES module) into classic scripts in vendor/pdfjs/, so the app can load it
// from file:// (both the desktop app and index.html opened directly), where module/worker
// loading is blocked. The worker code runs on the main thread via globalThis.pdfjsWorker.
// Run after upgrading pdfjs-dist: `node scripts/vendor-pdfjs.js`.
"use strict";
const path = require("node:path");
const fs = require("node:fs");
const esbuild = require("esbuild");

const root = path.join(__dirname, "..");
const out = path.join(root, "vendor", "pdfjs");
fs.mkdirSync(out, { recursive: true });
const version = require("pdfjs-dist/package.json").version;
const banner = { js: `/* PDF.js ${version} — Mozilla, Apache-2.0 licence. Bundled by scripts/vendor-pdfjs.js */` };
const common = { bundle: true, format: "iife", minify: true, target: "chrome120", logLevel: "warning", banner, absWorkingDir: root };

esbuild.buildSync({
  ...common,
  stdin: { contents: 'import * as lib from "pdfjs-dist/build/pdf.min.mjs"; globalThis.pdfjsLib = lib;', resolveDir: root },
  outfile: path.join(out, "pdf.js"),
});
esbuild.buildSync({
  ...common,
  stdin: { contents: 'import * as w from "pdfjs-dist/build/pdf.worker.min.mjs"; globalThis.pdfjsWorker = w;', resolveDir: root },
  outfile: path.join(out, "pdf.worker.js"),
});
fs.copyFileSync(require.resolve("pdfjs-dist/LICENSE"), path.join(out, "LICENSE"));
console.log(`PDF.js ${version} bundled into vendor/pdfjs/`);
