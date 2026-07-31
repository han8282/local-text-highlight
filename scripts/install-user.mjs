#!/usr/bin/env node

import { lstat, mkdir, readlink, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const home = process.env.LOCAL_HIGHLIGHT_HOME
  ? path.resolve(process.env.LOCAL_HIGHLIGHT_HOME)
  : os.homedir();

async function ensureSymlink(link, target) {
  await mkdir(path.dirname(link), { recursive: true });
  try {
    const stat = await lstat(link);
    if (!stat.isSymbolicLink()) throw new Error(`${link} exists and is not a symlink`);
    const existing = path.resolve(path.dirname(link), await readlink(link));
    if (existing !== target) throw new Error(`${link} points to ${existing}`);
    return "kept";
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
    await symlink(target, link);
    return "created";
  }
}

const entries = [
  [path.join(home, ".local", "bin", "local-highlight"), path.join(root, "bin", "local-highlight.mjs")],
  [path.join(home, ".codex", "skills", "local-text-highlight"), root],
  [path.join(home, ".claude", "skills", "local-text-highlight"), root],
];

for (const [link, target] of entries) {
  const result = await ensureSymlink(link, target);
  console.log(`${result.padEnd(7)} ${link} -> ${target}`);
}

console.log("Install complete. Ensure ~/.local/bin is on PATH.");
