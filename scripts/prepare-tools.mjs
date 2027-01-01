// Puts the bundled command-line tools where Tauri expects them: FFmpeg from node_modules,
// and on macOS the speech helper, built from Swift.
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chmodSync, copyFileSync, mkdirSync, statSync } from "node:fs";
const require = createRequire(import.meta.url);
const triple = execFileSync("rustc", ["--print", "host-tuple"]).toString().trim();
const ext = process.platform === "win32" ? ".exe" : "";
const dir = new URL("../src-tauri/binaries/", import.meta.url);
mkdirSync(dir, { recursive: true });
for (const [name, pkg] of [["ffmpeg", "@ffmpeg-installer/ffmpeg"], ["ffprobe", "@ffprobe-installer/ffprobe"]]) {
  const target = new URL(`${name}-${triple}${ext}`, dir);
  copyFileSync(require(pkg).path, target);
  chmodSync(target, 0o755);
}
if (process.platform === "darwin") {
  const source = fileURLToPath(new URL("../src-tauri/helpers/transcribe.swift", import.meta.url));
  const target = fileURLToPath(new URL(`transcribe-${triple}`, dir));
  const built = statSync(target, { throwIfNoEntry: false })?.mtimeMs ?? 0;
  if (built < statSync(source).mtimeMs) {
    const arch = process.arch === "arm64" ? "arm64" : "x86_64";
    execFileSync("swiftc", ["-O", "-parse-as-library", "-target", `${arch}-apple-macos13`, source, "-o", target], { stdio: "inherit" });
  }
}
