import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TOOL_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function replaceAllTokens(source, values) {
  let output = source;
  for (const [token, value] of Object.entries(values)) {
    output = output.replaceAll(`__${token}__`, value);
  }
  const unresolved = output.match(/__[A-Z0-9_]+__/g);
  if (unresolved) throw new Error(`unresolved template token: ${unresolved[0]}`);
  return output;
}

export async function renderNextReactFiles(config) {
  const assetRoot = path.join(TOOL_ROOT, "assets", "next-react");
  const [core, component, css] = await Promise.all([
    readFile(path.join(assetRoot, "core.ts"), "utf8"),
    readFile(path.join(assetRoot, "LocalHighlights.tsx"), "utf8"),
    readFile(path.join(assetRoot, "local-highlight.css"), "utf8"),
  ]);
  const runtimeConfig = JSON.stringify({
    storageKey: config.storageKey,
    exportFileName: config.exportFileName,
    locale: config.locale,
    rootSelector: config.rootSelector,
    textSelectors: config.textSelectors,
    excludedSelector: config.excludedSelector,
    theme: config.theme,
  }, null, 2);
  const themeTokens = Object.fromEntries(
    Object.entries(config.theme).map(([key, value]) => [
      `THEME_${key.replace(/[A-Z]/g, (letter) => `_${letter}`).toUpperCase()}`,
      value,
    ]),
  );
  return new Map([
    [`${config.outputDir}/core.ts`, core],
    [
      `${config.outputDir}/LocalHighlights.tsx`,
      replaceAllTokens(component, { RUNTIME_CONFIG: runtimeConfig }),
    ],
    [
      `${config.outputDir}/local-highlight.css`,
      replaceAllTokens(css, themeTokens),
    ],
  ]);
}
