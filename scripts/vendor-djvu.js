// Bundles djvu-rs (an ES module + WebAssembly) into classic scripts in vendor/djvu/, so the app can
// load it from file:// (both the desktop app and index.html opened directly), where module
// loading and fetch() of local files are blocked. The wasm binaries are stored as base64 scripts;
// reader.js loads the SIMD build when the engine supports it, else the plain one.
// Run after upgrading djvu-rs: `node scripts/vendor-djvu.js`.
"use strict";
const path = require("node:path");
const fs = require("node:fs");
const esbuild = require("esbuild");

const root = path.join(__dirname, "..");
const pkg = path.join(root, "node_modules", "djvu-rs");
const out = path.join(root, "vendor", "djvu");
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
const { version } = JSON.parse(fs.readFileSync(path.join(pkg, "package.json"), "utf8"));
const banner = { js: `/* djvu-rs ${version} — MIT licence, see LICENSE and THIRD_PARTY_NOTICES. Bundled by scripts/vendor-djvu.js */` };

let bytes = 0;
for (const variant of ["simd128", "scalar"]) {
  esbuild.buildSync({
    stdin: {
      contents: `import * as m from ${JSON.stringify(path.join(pkg, variant, "djvu_rs.js"))}; (globalThis.djvuRs || (globalThis.djvuRs = {}))[${JSON.stringify(variant)}] = m;`,
      resolveDir: root,
    },
    bundle: true, format: "iife", minify: true, target: "chrome120", logLevel: "error", banner,
    // The glue's default wasm URL (import.meta.url) is never used: reader.js passes the bytes.
    define: { "import.meta.url": '"about:blank"' },
    outfile: path.join(out, `djvu_rs_${variant}.js`),
  });
  const wasm = fs.readFileSync(path.join(pkg, variant, "djvu_rs_bg.wasm"));
  const js = `(globalThis.__djvuWasm||(globalThis.__djvuWasm={}))[${JSON.stringify(variant)}]=${JSON.stringify(wasm.toString("base64"))};\n`;
  fs.writeFileSync(path.join(out, `djvu_rs_${variant}.wasm.js`), js);
  bytes += js.length;
}
fs.copyFileSync(path.join(pkg, "LICENSE"), path.join(out, "LICENSE"));
fs.copyFileSync(path.join(pkg, "THIRD_PARTY_NOTICES"), path.join(out, "THIRD_PARTY_NOTICES"));
console.log(`djvu-rs ${version} bundled into vendor/djvu/ (${(bytes / 1048576).toFixed(1)} MB of wasm)`);
