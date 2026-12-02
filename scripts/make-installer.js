// Builds dist/Book-Organizer-Setup-<version>.exe from dist/win-unpacked using NSIS.
// Works on Windows (NSIS installed) and on Linux/macOS (`apt install nsis` / `brew install makensis`).
"use strict";
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const { version } = require(path.join(root, "package.json"));
const source = path.join(root, "dist", "win-unpacked");
const out = path.join(root, "dist", `Book-Organizer-Setup-${version}.exe`);

if (!fs.existsSync(path.join(source, "BookOrganizer.exe"))) {
  console.error("dist/win-unpacked is missing — run electron-builder first (npm run dist:win).");
  process.exit(1);
}

const os = require("node:os");

/**
 * electron-builder downloads its own NSIS while building the portable exe (dist:win does that
 * first), so an installed NSIS isn't required — nor a package manager like Chocolatey, whose
 * outages used to fail the Windows build.
 */
function electronBuilderNsis() {
  const caches = [
    process.env.ELECTRON_BUILDER_CACHE,
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "electron-builder", "Cache"),
    path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache"), "electron-builder"),
    path.join(os.homedir(), "Library", "Caches", "electron-builder"),
  ].filter(Boolean);
  const exe = process.platform === "win32" ? ["Bin", "makensis.exe"] : process.platform === "darwin" ? ["mac", "makensis"] : ["linux", "makensis"];
  const found = [];
  const walk = (dir, depth) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    if (fs.existsSync(path.join(dir, ...exe)) && fs.existsSync(path.join(dir, "Include"))) found.push(dir);
    if (depth > 0) for (const e of entries) if (e.isDirectory()) walk(path.join(dir, e.name), depth - 1);
  };
  for (const c of caches) walk(c, 3);
  return found.sort().reverse().map((root) => ({ bin: path.join(root, ...exe), env: { NSISDIR: root } }));
}

const candidates = [
  process.env.MAKENSIS,
  "makensis",
  "C:\\Program Files (x86)\\NSIS\\makensis.exe",
  "C:\\Program Files\\NSIS\\makensis.exe",
].filter(Boolean).map((bin) => ({ bin, env: {} })).concat(electronBuilderNsis());

const args = [
  `-DVERSION=${version}`,
  `-DSOURCE_DIR=${source}`,
  `-DOUT_FILE=${out}`,
  "-V2",
  path.join(root, "build", "installer.nsi"),
];

for (const { bin, env } of candidates) {
  try {
    execFileSync(bin, args, { stdio: "inherit", cwd: path.join(root, "build"), env: { ...process.env, ...env } });
    console.log("Installer created:", path.relative(root, out));
    process.exit(0);
  } catch (err) {
    if (err.code !== "ENOENT") { console.error(err.message); process.exit(1); }
  }
}
console.error("NSIS (makensis) not found. Install it from https://nsis.sourceforge.io or set MAKENSIS.");
process.exit(1);
