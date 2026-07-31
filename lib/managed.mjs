import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { MANIFEST_FILE, resolveProjectPath } from "./config.mjs";
import { renderNextReactFiles } from "./templates.mjs";

export const MANIFEST_SCHEMA_VERSION = 1;

export function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

async function readTextOrNull(file) {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}

async function readManifest(projectRoot) {
  const file = resolveProjectPath(projectRoot, MANIFEST_FILE);
  const raw = await readTextOrNull(file);
  if (raw === null) return null;
  const value = JSON.parse(raw);
  if (
    !value ||
    typeof value !== "object" ||
    value.schemaVersion !== MANIFEST_SCHEMA_VERSION ||
    typeof value.toolVersion !== "string" ||
    !value.generatedFiles ||
    !Array.isArray(value.integrations)
  ) {
    throw new Error("installed manifest is invalid or unsupported");
  }
  return value;
}

function markerPair(integration) {
  if (integration.syntax === "jsx") {
    return {
      start: `{/* local-highlight:${integration.id}:start */}`,
      end: `{/* local-highlight:${integration.id}:end */}`,
    };
  }
  return {
    start: `// local-highlight:${integration.id}:start`,
    end: `// local-highlight:${integration.id}:end`,
  };
}

function desiredBlock(integration) {
  const markers = markerPair(integration);
  return `${markers.start}\n${integration.content}\n${markers.end}`;
}

function findManagedBlock(source, integration) {
  const markers = markerPair(integration);
  const start = source.indexOf(markers.start);
  const endMarkerStart = source.indexOf(markers.end);
  if (start < 0 && endMarkerStart < 0) return null;
  if (start < 0 || endMarkerStart < 0 || endMarkerStart < start) {
    throw new Error(`integration ${integration.id} has incomplete markers`);
  }
  if (source.indexOf(markers.start, start + markers.start.length) >= 0) {
    throw new Error(`integration ${integration.id} has duplicate start markers`);
  }
  if (source.indexOf(markers.end, endMarkerStart + markers.end.length) >= 0) {
    throw new Error(`integration ${integration.id} has duplicate end markers`);
  }
  const end = endMarkerStart + markers.end.length;
  return { start, end, block: source.slice(start, end) };
}

function insertAtUniqueAnchor(source, integration, block) {
  const first = source.indexOf(integration.anchor);
  const second = first < 0 ? -1 : source.indexOf(integration.anchor, first + integration.anchor.length);
  if (first < 0 || second >= 0) {
    throw new Error(`integration ${integration.id} anchor must occur exactly once`);
  }
  const before = integration.placement === "before";
  const index = before ? first : first + integration.anchor.length;
  const prefix = before ? `${block}\n` : "\n";
  const suffix = before ? "" : block;
  return `${source.slice(0, index)}${prefix}${suffix}${source.slice(index)}`;
}

function manifestIntegration(manifest, id) {
  return manifest?.integrations.find((entry) => entry.id === id) ?? null;
}

export async function buildInstallPlan({ projectRoot, config, configFile, toolVersion, mode }) {
  const manifest = await readManifest(projectRoot);
  const desiredFiles = await renderNextReactFiles(config);
  const operations = [];
  const conflicts = [];
  const generatedWrites = [];

  for (const [relativePath, desired] of desiredFiles) {
    const absolute = resolveProjectPath(projectRoot, relativePath);
    const current = await readTextOrNull(absolute);
    const oldHash = manifest?.generatedFiles?.[relativePath] ?? null;
    let action = "noop";
    if (current === null) action = "create";
    else if (current !== desired) {
      if (oldHash && sha256(current) === oldHash) action = "update";
      else action = "conflict";
    }
    operations.push({ kind: "generated", path: relativePath, action });
    if (action === "conflict") conflicts.push(`generated file drift: ${relativePath}`);
    if (action === "create" || action === "update") {
      generatedWrites.push({ relativePath, content: desired });
    }
  }

  const integrationFiles = new Map();
  for (const integration of config.integrations) {
    if (!integrationFiles.has(integration.file)) {
      const absolute = resolveProjectPath(projectRoot, integration.file);
      const source = await readTextOrNull(absolute);
      if (source === null) throw new Error(`integration target does not exist: ${integration.file}`);
      integrationFiles.set(integration.file, { original: source, desired: source });
    }
    const state = integrationFiles.get(integration.file);
    const block = desiredBlock(integration);
    let action = "noop";
    let located;
    try {
      located = findManagedBlock(state.desired, integration);
    } catch (error) {
      action = "conflict";
      conflicts.push(error.message);
    }
    if (action !== "conflict" && located) {
      if (located.block !== block) {
        const old = manifestIntegration(manifest, integration.id);
        if (old && sha256(located.block) === old.hash) {
          action = "update";
          state.desired = `${state.desired.slice(0, located.start)}${block}${state.desired.slice(located.end)}`;
        } else {
          action = "conflict";
          conflicts.push(`integration block drift: ${integration.id}`);
        }
      }
    } else if (action !== "conflict") {
      action = "create";
      try {
        state.desired = insertAtUniqueAnchor(state.desired, integration, block);
      } catch (error) {
        action = "conflict";
        conflicts.push(error.message);
      }
    }
    operations.push({ kind: "integration", id: integration.id, path: integration.file, action });
  }

  const integrationWrites = Array.from(integrationFiles, ([relativePath, state]) => ({
    relativePath,
    content: state.desired,
    changed: state.desired !== state.original,
  })).filter((entry) => entry.changed);

  const desiredManifest = {
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    tool: "@han8282/local-text-highlight",
    toolVersion,
    adapter: config.adapter,
    configFile,
    storageKey: config.storageKey,
    generatedFiles: Object.fromEntries(
      Array.from(desiredFiles, ([relativePath, content]) => [relativePath, sha256(content)]),
    ),
    integrations: config.integrations.map((integration) => ({
      id: integration.id,
      file: integration.file,
      hash: sha256(desiredBlock(integration)),
    })),
  };

  return {
    mode,
    installedVersion: manifest?.toolVersion ?? null,
    targetVersion: toolVersion,
    operations,
    conflicts,
    writes: { generated: generatedWrites, integrations: integrationWrites },
    manifest: desiredManifest,
  };
}

async function atomicWrite(file, content) {
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.local-highlight-tmp-${process.pid}`;
  await writeFile(temporary, content, "utf8");
  await rename(temporary, file);
}

export async function applyInstallPlan(projectRoot, plan) {
  if (plan.conflicts.length > 0) throw new Error("plan contains conflicts");
  for (const entry of [...plan.writes.generated, ...plan.writes.integrations]) {
    await atomicWrite(resolveProjectPath(projectRoot, entry.relativePath), entry.content);
  }
  await atomicWrite(
    resolveProjectPath(projectRoot, MANIFEST_FILE),
    `${JSON.stringify(plan.manifest, null, 2)}\n`,
  );
}

export async function verifyInstallation({ projectRoot, config, toolVersion }) {
  const manifest = await readManifest(projectRoot);
  const findings = [];
  if (!manifest) return { ok: false, findings: ["manifest is missing"] };
  if (manifest.storageKey !== config.storageKey) findings.push("manifest storageKey differs from config");
  if (manifest.adapter !== config.adapter) findings.push("manifest adapter differs from config");
  for (const [relativePath, expectedHash] of Object.entries(manifest.generatedFiles)) {
    const source = await readTextOrNull(resolveProjectPath(projectRoot, relativePath));
    if (source === null) findings.push(`generated file is missing: ${relativePath}`);
    else if (sha256(source) !== expectedHash) findings.push(`generated file drift: ${relativePath}`);
  }
  for (const entry of manifest.integrations) {
    const integration = config.integrations.find((item) => item.id === entry.id);
    if (!integration) {
      findings.push(`integration missing from config: ${entry.id}`);
      continue;
    }
    const source = await readTextOrNull(resolveProjectPath(projectRoot, entry.file));
    if (source === null) {
      findings.push(`integration target is missing: ${entry.file}`);
      continue;
    }
    try {
      const located = findManagedBlock(source, integration);
      if (!located) findings.push(`integration block is missing: ${entry.id}`);
      else if (sha256(located.block) !== entry.hash) findings.push(`integration block drift: ${entry.id}`);
    } catch (error) {
      findings.push(error.message);
    }
  }
  return {
    ok: findings.length === 0,
    installedVersion: manifest.toolVersion,
    currentToolVersion: toolVersion,
    findings,
  };
}

export async function buildRemovePlan({ projectRoot, config }) {
  const manifest = await readManifest(projectRoot);
  if (!manifest) throw new Error("manifest is missing");
  const operations = [];
  const conflicts = [];
  const integrationWrites = [];

  for (const [relativePath, expectedHash] of Object.entries(manifest.generatedFiles)) {
    const current = await readTextOrNull(resolveProjectPath(projectRoot, relativePath));
    let action = "delete";
    if (current === null) action = "missing";
    else if (sha256(current) !== expectedHash) {
      action = "conflict";
      conflicts.push(`generated file drift: ${relativePath}`);
    }
    operations.push({ kind: "generated", path: relativePath, action });
  }

  const byFile = new Map();
  for (const entry of manifest.integrations) {
    const integration = config.integrations.find((item) => item.id === entry.id);
    if (!integration) {
      conflicts.push(`integration missing from config: ${entry.id}`);
      operations.push({ kind: "integration", id: entry.id, path: entry.file, action: "conflict" });
      continue;
    }
    if (!byFile.has(entry.file)) {
      const source = await readTextOrNull(resolveProjectPath(projectRoot, entry.file));
      byFile.set(entry.file, { original: source, desired: source });
    }
    const state = byFile.get(entry.file);
    let action = "remove";
    if (state.desired === null) {
      action = "missing";
    } else {
      try {
        const located = findManagedBlock(state.desired, integration);
        if (!located) action = "missing";
        else if (sha256(located.block) !== entry.hash) {
          action = "conflict";
          conflicts.push(`integration block drift: ${entry.id}`);
        } else {
          const before = state.desired.slice(0, located.start);
          const after = state.desired.slice(located.end);
          state.desired = before.endsWith("\n") && after.startsWith("\n")
            ? `${before}${after.slice(1)}`
            : `${before}${after}`;
        }
      } catch (error) {
        action = "conflict";
        conflicts.push(error.message);
      }
    }
    operations.push({ kind: "integration", id: entry.id, path: entry.file, action });
  }
  for (const [relativePath, state] of byFile) {
    if (state.original !== null && state.desired !== state.original) {
      integrationWrites.push({ relativePath, content: state.desired });
    }
  }
  return { mode: "remove", operations, conflicts, integrationWrites, manifest };
}

export async function applyRemovePlan(projectRoot, plan) {
  if (plan.conflicts.length > 0) throw new Error("remove plan contains conflicts");
  for (const entry of plan.integrationWrites) {
    await atomicWrite(resolveProjectPath(projectRoot, entry.relativePath), entry.content);
  }
  for (const [relativePath] of Object.entries(plan.manifest.generatedFiles)) {
    await rm(resolveProjectPath(projectRoot, relativePath), { force: true });
  }
  await rm(resolveProjectPath(projectRoot, MANIFEST_FILE), { force: true });
}
