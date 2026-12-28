// Use the index in a checkout and the files themselves in an unpacked source archive.
// In particular, a surrounding Git repository must never set the scope of a test.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";

export const projectRoot = path.resolve(import.meta.dirname, "..");
const ignore = new Set([".git", "node_modules", "dist", "build", ".react-router", ".data", ".cache", "test-results", "playwright-report", "credentials", "backups"]);
function archiveFiles(folder = ""): string[] {
  return readdirSync(path.join(projectRoot, folder), { withFileTypes: true }).flatMap((entry): string[] => {
    if (ignore.has(entry.name) || entry.isSymbolicLink()) return [];
    if (/(?:\.env(?:\..*)?|\.pem|\.key|\.log|\.dump|\.tgz|\.zip|\.p12|\.pfx|\.sqlite.*)$/.test(entry.name) && !entry.name.endsWith(".env.example")) return [];
    const file = folder ? folder + "/" + entry.name : entry.name;
    return entry.isDirectory() ? archiveFiles(file) : entry.isFile() ? [file] : [];
  });
}
const indexed = existsSync(path.join(projectRoot, ".git"))
  ? execFileSync("git", ["ls-files", "-z"], { cwd: projectRoot, encoding: "utf8" }).split("\0").filter(Boolean)
  : [];
export const projectFiles = indexed.includes("package.json") ? indexed : archiveFiles();
if (!projectFiles.includes("package.json") || !projectFiles.includes("scripts/seed.ts")) {
  throw new Error("Incomplete project inventory");
}
