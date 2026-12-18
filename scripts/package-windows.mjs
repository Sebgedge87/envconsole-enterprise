// Makes a ready-to-run Windows folder (and zip) of Admin Console: portable Node, the built app and
// its production packages, and double-click launchers. Nothing needs installing on the PC.
// Usage: npm run package-windows   → release/AdminConsole-win-x64.zip
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const nodeVersion = process.env.NODE_DIST_VERSION ?? process.version; // the Node the app was built and tested with
const out = join(root, "release", "AdminConsole-win-x64");
const run = (cmd, args, cwd = root) => execFileSync(cmd, args, { cwd, stdio: "inherit", shell: process.platform === "win32" });

if (!process.argv.includes("--no-build")) run("npm", ["run", "build", "--silent"]);
rmSync(join(root, "release"), { recursive: true, force: true });
mkdirSync(join(out, "app"), { recursive: true });

// The built app, without tests.
cpSync(join(root, "dist"), join(out, "app", "dist"), { recursive: true, filter: (src) => !/[\\/]test([\\/]|$)/.test(src.slice(root.length)) });
cpSync(join(root, "scripts", "windows", "launch.mjs"), join(out, "app", "launch.mjs"));
writeFileSync(join(out, "app", "package.json"), JSON.stringify({ name: pkg.name, version: pkg.version, private: true, type: "module", dependencies: pkg.dependencies }, null, 2) + "\n");
if (existsSync(join(root, "package-lock.json"))) cpSync(join(root, "package-lock.json"), join(out, "app", "package-lock.json"));
// Production packages for Windows x64 (the native SVG renderer is per platform).
run("npm", ["install", "--omit=dev", "--os=win32", "--cpu=x64", "--no-audit", "--no-fund", "--ignore-scripts"], join(out, "app"));
rmSync(join(out, "app", "package-lock.json"), { force: true });

// Portable Node for Windows.
const nodeZip = join(root, "release", `node-${nodeVersion}-win-x64.zip`);
run("curl", ["-fsSL", "-o", nodeZip, `https://nodejs.org/dist/${nodeVersion}/node-${nodeVersion}-win-x64.zip`]);
const unzip = join(root, "release", "node-unzip");
run("python3", ["-c", "import sys,zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])", nodeZip, unzip]);
mkdirSync(join(out, "node"), { recursive: true });
for (const f of ["node.exe", "LICENSE"]) cpSync(join(unzip, `node-${nodeVersion}-win-x64`, f), join(out, "node", f));
rmSync(unzip, { recursive: true, force: true });
rmSync(nodeZip, { force: true });

// Launchers (CRLF for cmd.exe).
const cmd = (args) => ["@echo off", "setlocal", 'cd /d "%~dp0app"', "title Admin Console", `"%~dp0node\\node.exe" launch.mjs ${args}%*`, "if errorlevel 1 pause", ""].join("\r\n");
writeFileSync(join(out, "Admin Console.cmd"), cmd(""));
writeFileSync(join(out, "Admin Console demo.cmd"), cmd("--demo "));
writeFileSync(join(out, "README.txt"), [
  `Admin Console ${pkg.version} for Windows (x64)`,
  "",
  "Start: double-click \"Admin Console.cmd\". It opens http://127.0.0.1:4850 in your browser.",
  "Leave the black window open while you use the console; close it to stop.",
  "Demo with fictional data: double-click \"Admin Console demo.cmd\" (http://127.0.0.1:4851).",
  "",
  "Your data is kept in %LOCALAPPDATA%\\Admin Console\\data, so it stays when you replace this folder",
  "with a newer version. To use another folder, set PCX_DATA before starting.",
  "To bring over clients set up with \"npm run local\", copy the contents of the repo's .data folder",
  "into that data folder while the console is closed.",
  "",
  "Nothing needs installing: Node.js is included in the node folder.",
  ""
].join("\r\n"));

run("python3", ["-c", "import sys,shutil; shutil.make_archive(sys.argv[1], 'zip', sys.argv[2], sys.argv[3])", out, join(root, "release"), "AdminConsole-win-x64"]);
console.log(`Made ${out}.zip`);
