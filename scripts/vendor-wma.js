// Bundles @audio/decode-wma (FFmpeg's WMA decoders compiled to WebAssembly, LGPL-2.1-or-later)
// into one CommonJS file in vendor/wma/, which the desktop app's main process loads to play WMA
// audiobooks (Chromium has no WMA decoder). The wasm is embedded in the package's script.
// Run after upgrading @audio/decode-wma: `node scripts/vendor-wma.js`.
"use strict";
const path = require("node:path");
const fs = require("node:fs");
const esbuild = require("esbuild");

const root = path.join(__dirname, "..");
const pkg = path.join(root, "node_modules", "@audio", "decode-wma");
const out = path.join(root, "vendor", "wma");
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
const { version } = JSON.parse(fs.readFileSync(path.join(pkg, "package.json"), "utf8"));
esbuild.buildSync({
  entryPoints: [path.join(pkg, "decode-wma.js")],
  bundle: true, format: "cjs", platform: "node", target: "node20", minify: true, logLevel: "error",
  // The glue's script URL is only used to fetch a separate .wasm file, which this package doesn't have.
  define: { "import.meta.url": '"file:///decode-wma.js"' },
  banner: { js: `/* @audio/decode-wma ${version} — FFmpeg WMA decoders, LGPL-2.1-or-later; see LICENSE and LICENSE.ffmpeg. Bundled by scripts/vendor-wma.js */` },
  outfile: path.join(out, "decode-wma.js"),
});
for (const f of ["LICENSE", "LICENSE.ffmpeg"]) fs.copyFileSync(path.join(pkg, f), path.join(out, f));
console.log(`@audio/decode-wma ${version} bundled into vendor/wma/ (${(fs.statSync(path.join(out, "decode-wma.js")).size / 1024).toFixed(0)} KB)`);
