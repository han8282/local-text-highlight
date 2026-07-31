import { readFile } from "node:fs/promises";
import path from "node:path";

export const CONFIG_SCHEMA_VERSION = 1;
export const MANIFEST_FILE = "local-highlight.manifest.json";
export const DEFAULT_CONFIG_FILE = "local-highlight.config.json";

const THEME_DEFAULTS = {
  background: "var(--bg, #fdfbf7)",
  surface: "var(--bg, #fdfbf7)",
  text: "var(--text, #17233d)",
  muted: "var(--muted, #6b7798)",
  border: "var(--border, #e8e1d2)",
  accent: "#f4cf61",
  accentStrong: "#f0b90b",
};

function requireString(value, label, { max = 1_000, pattern } = {}) {
  if (typeof value !== "string" || value.length === 0 || value.length > max) {
    throw new Error(`${label} must be a non-empty string of at most ${max} characters`);
  }
  if (pattern && !pattern.test(value)) {
    throw new Error(`${label} has an invalid value`);
  }
  return value;
}

export function normalizeRelativePath(value, label) {
  const input = requireString(value, label);
  if (path.isAbsolute(input)) throw new Error(`${label} must be project-relative`);
  const normalized = path.posix.normalize(input.replaceAll("\\", "/"));
  if (normalized === "." || normalized === ".." || normalized.startsWith("../")) {
    throw new Error(`${label} must stay inside the project`);
  }
  return normalized;
}

export function resolveProjectPath(projectRoot, relativePath) {
  const normalized = normalizeRelativePath(relativePath, "path");
  const resolved = path.resolve(projectRoot, normalized);
  const rootWithSep = `${path.resolve(projectRoot)}${path.sep}`;
  if (!`${resolved}${path.sep}`.startsWith(rootWithSep)) {
    throw new Error(`path escapes the project: ${relativePath}`);
  }
  return resolved;
}

export function validateConfig(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("config must be a JSON object");
  }
  if (value.schemaVersion !== CONFIG_SCHEMA_VERSION) {
    throw new Error(`config schemaVersion must be ${CONFIG_SCHEMA_VERSION}`);
  }
  if (value.adapter !== "next-react") {
    throw new Error('adapter must be "next-react"');
  }

  const textSelectors = value.textSelectors;
  if (!Array.isArray(textSelectors) || textSelectors.length === 0 || textSelectors.length > 20) {
    throw new Error("textSelectors must contain 1-20 entries");
  }
  const seenHints = new Set();
  const normalizedSelectors = textSelectors.map((entry, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error(`textSelectors[${index}] must be an object`);
    }
    const selector = requireString(entry.selector, `textSelectors[${index}].selector`, { max: 500 });
    const hint = requireString(entry.hint, `textSelectors[${index}].hint`, {
      max: 120,
      pattern: /^[a-zA-Z0-9][a-zA-Z0-9:_-]*$/,
    });
    if (seenHints.has(hint)) throw new Error(`duplicate text selector hint: ${hint}`);
    seenHints.add(hint);
    return { selector, hint };
  });

  const integrations = value.integrations;
  if (!Array.isArray(integrations) || integrations.length === 0 || integrations.length > 20) {
    throw new Error("integrations must contain 1-20 entries");
  }
  const seenIds = new Set();
  const normalizedIntegrations = integrations.map((entry, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error(`integrations[${index}] must be an object`);
    }
    const id = requireString(entry.id, `integrations[${index}].id`, {
      max: 80,
      pattern: /^[a-z0-9][a-z0-9-]*$/,
    });
    if (seenIds.has(id)) throw new Error(`duplicate integration id: ${id}`);
    seenIds.add(id);
    const placement = entry.placement;
    const syntax = entry.syntax;
    if (placement !== "before" && placement !== "after") {
      throw new Error(`integrations[${index}].placement must be before or after`);
    }
    if (syntax !== "line" && syntax !== "jsx") {
      throw new Error(`integrations[${index}].syntax must be line or jsx`);
    }
    return {
      id,
      file: normalizeRelativePath(entry.file, `integrations[${index}].file`),
      anchor: requireString(entry.anchor, `integrations[${index}].anchor`, { max: 8_000 }),
      placement,
      syntax,
      content: requireString(entry.content, `integrations[${index}].content`, { max: 16_000 }),
    };
  });

  const theme = { ...THEME_DEFAULTS };
  if (value.theme !== undefined) {
    if (!value.theme || typeof value.theme !== "object" || Array.isArray(value.theme)) {
      throw new Error("theme must be an object");
    }
    for (const key of Object.keys(THEME_DEFAULTS)) {
      if (value.theme[key] !== undefined) {
        theme[key] = requireString(value.theme[key], `theme.${key}`, { max: 300 });
      }
    }
  }

  return {
    schemaVersion: CONFIG_SCHEMA_VERSION,
    adapter: "next-react",
    storageKey: requireString(value.storageKey, "storageKey", { max: 240 }),
    exportFileName: requireString(value.exportFileName, "exportFileName", {
      max: 240,
      pattern: /^[^/\\]+\.json$/,
    }),
    locale: requireString(value.locale, "locale", {
      max: 40,
      pattern: /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/,
    }),
    outputDir: normalizeRelativePath(value.outputDir, "outputDir"),
    rootSelector: requireString(value.rootSelector, "rootSelector", { max: 500 }),
    textSelectors: normalizedSelectors,
    excludedSelector: requireString(value.excludedSelector, "excludedSelector", { max: 2_000 }),
    integrations: normalizedIntegrations,
    theme,
  };
}

export async function loadConfig(projectRoot, configPath = DEFAULT_CONFIG_FILE) {
  const absolute = path.isAbsolute(configPath)
    ? path.resolve(configPath)
    : resolveProjectPath(projectRoot, configPath);
  const rootWithSep = `${path.resolve(projectRoot)}${path.sep}`;
  if (!`${absolute}${path.sep}`.startsWith(rootWithSep)) {
    throw new Error("config must be inside the project");
  }
  const raw = await readFile(absolute, "utf8");
  const config = validateConfig(JSON.parse(raw));
  return {
    config,
    absolutePath: absolute,
    relativePath: path.relative(projectRoot, absolute).replaceAll(path.sep, "/"),
  };
}
