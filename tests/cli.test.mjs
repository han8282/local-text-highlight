import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(ROOT, "bin", "local-highlight.mjs");
const INSTALL_USER = path.join(ROOT, "scripts", "install-user.mjs");

function run(args, options = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    ...options,
  });
}

function config(accent = "#f4cf61") {
  return {
    schemaVersion: 1,
    adapter: "next-react",
    storageKey: "fixture:highlights:v1",
    exportFileName: "fixture-highlights.json",
    locale: "zh-CN",
    outputDir: "src/local-highlight",
    rootSelector: ".shell",
    textSelectors: [
      { selector: ".content", hint: "page-content" },
      { selector: ".sidebar", hint: "site-navigation" },
    ],
    excludedSelector:
      "figure, img, video, canvas, svg, script, style, [data-highlight-exclude], .local-highlight-ui",
    integrations: [
      {
        id: "shell-import",
        file: "src/components/Shell.tsx",
        anchor: 'import Sidebar from "./Sidebar";',
        placement: "after",
        syntax: "line",
        content: 'import LocalHighlights from "../local-highlight/LocalHighlights";',
      },
      {
        id: "shell-render",
        file: "src/components/Shell.tsx",
        anchor: '      <main className="content">{children}</main>',
        placement: "after",
        syntax: "jsx",
        content: "      <LocalHighlights />",
      },
    ],
    theme: { accent },
  };
}

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), "local-highlight-cli-"));
  await mkdir(path.join(root, "src", "components"), { recursive: true });
  await writeFile(
    path.join(root, "package.json"),
    `${JSON.stringify({ name: "fixture", dependencies: { next: "16.2.6", react: "19.2.4" } }, null, 2)}\n`,
  );
  await writeFile(
    path.join(root, "src", "components", "Shell.tsx"),
    `import Sidebar from "./Sidebar";\n\nexport default function Shell({ children }) {\n  return (\n    <div className="shell">\n      <Sidebar />\n      <main className="content">{children}</main>\n    </div>\n  );\n}\n`,
  );
  await writeFile(
    path.join(root, "local-highlight.config.json"),
    `${JSON.stringify(config(), null, 2)}\n`,
  );
  return root;
}

test("inspect detects a supported Next.js project", async (t) => {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const result = run(["inspect", "--project", root, "--json"]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).supported, true);
});

test("plan is dry-run and install is idempotent", async (t) => {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const planned = run(["plan", "--project", root]);
  assert.equal(planned.status, 0, planned.stderr);
  assert.match(planned.stdout, /plan: no files written/);
  assert.equal(existsSync(path.join(root, "src", "local-highlight", "core.ts")), false);

  const installed = run(["install", "--project", root, "--write"]);
  assert.equal(installed.status, 0, installed.stderr);
  assert.equal(existsSync(path.join(root, "local-highlight.manifest.json")), true);
  const verified = run(["verify", "--project", root]);
  assert.equal(verified.status, 0, verified.stderr);
  assert.match(verified.stdout, /verify: ok/);

  const second = run(["install", "--project", root, "--write"]);
  assert.equal(second.status, 0, second.stderr);
  assert.doesNotMatch(second.stdout, /^create|^update/m);
});

test("upgrade changes generated theme while preserving storage identity", async (t) => {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  assert.equal(run(["install", "--project", root, "--write"]).status, 0);
  await writeFile(
    path.join(root, "local-highlight.config.json"),
    `${JSON.stringify(config("#ffcc00"), null, 2)}\n`,
  );
  const upgraded = run(["upgrade", "--project", root, "--write"]);
  assert.equal(upgraded.status, 0, upgraded.stderr);
  const component = await readFile(
    path.join(root, "src", "local-highlight", "LocalHighlights.tsx"),
    "utf8",
  );
  assert.match(component, /#ffcc00/);
  assert.match(component, /writeStore\(imported\)/);
  const manifest = JSON.parse(await readFile(path.join(root, "local-highlight.manifest.json"), "utf8"));
  assert.equal(manifest.storageKey, "fixture:highlights:v1");
});

test("generated-file drift blocks upgrade and removal", async (t) => {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  assert.equal(run(["install", "--project", root, "--write"]).status, 0);
  const core = path.join(root, "src", "local-highlight", "core.ts");
  await writeFile(core, `${await readFile(core, "utf8")}\n// manual edit\n`);
  const upgrade = run(["upgrade", "--project", root]);
  assert.equal(upgrade.status, 1);
  assert.match(upgrade.stdout, /generated file drift/);
  const removeResult = run(["remove", "--project", root, "--write"]);
  assert.equal(removeResult.status, 1);
  assert.equal(existsSync(core), true);
});

test("integration drift blocks verify and removal", async (t) => {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  assert.equal(run(["install", "--project", root, "--write"]).status, 0);
  const shell = path.join(root, "src", "components", "Shell.tsx");
  const source = await readFile(shell, "utf8");
  await writeFile(shell, source.replace("      <LocalHighlights />", "      <LocalHighlights data-test />"));
  assert.equal(run(["verify", "--project", root]).status, 1);
  assert.equal(run(["remove", "--project", root, "--write"]).status, 1);
});

test("remove deletes owned content and preserves config", async (t) => {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  assert.equal(run(["install", "--project", root, "--write"]).status, 0);
  const removed = run(["remove", "--project", root, "--write"]);
  assert.equal(removed.status, 0, removed.stderr);
  assert.equal(existsSync(path.join(root, "local-highlight.manifest.json")), false);
  assert.equal(existsSync(path.join(root, "local-highlight.config.json")), true);
  assert.equal(existsSync(path.join(root, "src", "local-highlight", "core.ts")), false);
  const shell = await readFile(path.join(root, "src", "components", "Shell.tsx"), "utf8");
  assert.doesNotMatch(shell, /local-highlight:/);
});

test("user installer creates one launcher and two agent links", async (t) => {
  const home = await mkdtemp(path.join(os.tmpdir(), "local-highlight-home-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const result = spawnSync(process.execPath, [INSTALL_USER], {
    encoding: "utf8",
    env: { ...process.env, LOCAL_HIGHLIGHT_HOME: home },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(existsSync(path.join(home, ".local", "bin", "local-highlight")), true);
  assert.equal(existsSync(path.join(home, ".codex", "skills", "local-text-highlight")), true);
  assert.equal(existsSync(path.join(home, ".claude", "skills", "local-text-highlight")), true);
});
