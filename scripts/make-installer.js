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

const candidates = [
  process.env.MAKENSIS,
  "makensis",
  "C:\\Program Files (x86)\\NSIS\\makensis.exe",
  "C:\\Program Files\\NSIS\\makensis.exe",
].filter(Boolean);

const args = [
  `-DVERSION=${version}`,
  `-DSOURCE_DIR=${source}`,
  `-DOUT_FILE=${out}`,
  "-V2",
  path.join(root, "build", "installer.nsi"),
];

for (const bin of candidates) {
  try {
    execFileSync(bin, args, { stdio: "inherit", cwd: path.join(root, "build") });
    console.log("Installer created:", path.relative(root, out));
    process.exit(0);
  } catch (err) {
    if (err.code !== "ENOENT") { console.error(err.message); process.exit(1); }
  }
}
console.error("NSIS (makensis) not found. Install it from https://nsis.sourceforge.io or set MAKENSIS.");
process.exit(1);
