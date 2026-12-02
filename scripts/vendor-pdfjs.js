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

// Data PDF.js loads on demand: image decoders (JBIG2 and JPEG 2000 are common in scanned books,
// qcms handles colour profiles), character maps for CJK text, and the standard 14 fonts for PDFs
// that don't embed them. file:// pages can't fetch() files, so each one is wrapped in a tiny
// script that stores it as base64; reader.js loads only the ones a PDF actually needs.
const pkg = path.dirname(require.resolve("pdfjs-dist/package.json"));
const dataOut = path.join(out, "data");
fs.rmSync(dataOut, { recursive: true, force: true });
const sets = {
  wasm: (f) => ["jbig2.wasm", "openjpeg.wasm", "qcms_bg.wasm"].includes(f),
  cmaps: (f) => f.endsWith(".bcmap"),
  standard_fonts: (f) => /\.(pfb|ttf)$/.test(f),
};
let files = 0, bytes = 0;
for (const [dir, wanted] of Object.entries(sets)) {
  fs.mkdirSync(path.join(dataOut, dir), { recursive: true });
  for (const f of fs.readdirSync(path.join(pkg, dir))) {
    const src = path.join(pkg, dir, f);
    if (f.startsWith("LICENSE")) { fs.copyFileSync(src, path.join(dataOut, dir, f)); continue; }
    if (!wanted(f)) continue;
    const key = `${dir}/${f}`;
    const js = `(globalThis.__pdfjsData||(globalThis.__pdfjsData={}))[${JSON.stringify(key)}]=${JSON.stringify(fs.readFileSync(src).toString("base64"))};\n`;
    fs.writeFileSync(path.join(dataOut, dir, f + ".js"), js);
    files++;
    bytes += js.length;
  }
}
console.log(`PDF.js ${version} bundled into vendor/pdfjs/ (+ ${files} data files, ${(bytes / 1048576).toFixed(1)} MB)`);
