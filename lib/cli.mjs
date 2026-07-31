import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { DEFAULT_CONFIG_FILE, loadConfig } from "./config.mjs";
import {
  applyInstallPlan,
  applyRemovePlan,
  buildInstallPlan,
  buildRemovePlan,
  verifyInstallation,
} from "./managed.mjs";

const TOOL_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PACKAGE = JSON.parse(await readFile(path.join(TOOL_ROOT, "package.json"), "utf8"));

const HELP = `local-highlight <command> [options]

Commands:
  inspect   Detect the target project and installation state
  plan      Preview installation or upgrade operations
  install   Install generated runtime and integrations
  upgrade   Upgrade manifest-owned runtime and integrations
  verify    Verify the installed manifest and hashes
  remove    Remove manifest-owned runtime and integrations
  help      Show this help

Options:
  --project <dir>  Target project (default: current directory)
  --config <file>  Config inside target project (default: local-highlight.config.json)
  --write          Apply install, upgrade, or remove
  --json           Emit JSON
`;

function parseArgs(argv) {
  const command = argv[0] ?? "help";
  const options = { project: process.cwd(), config: DEFAULT_CONFIG_FILE, write: false, json: false };
  for (let index = 1; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--write") options.write = true;
    else if (arg === "--json") options.json = true;
    else if (arg === "--project" || arg === "--config") {
      const value = argv[index + 1];
      if (!value) throw new Error(`${arg} requires a value`);
      options[arg.slice(2)] = value;
      index += 1;
    } else {
      throw new Error(`unknown option: ${arg}`);
    }
  }
  options.project = path.resolve(options.project);
  return { command, options };
}

async function readJsonOrNull(file) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}

async function inspectProject(projectRoot) {
  const packageJson = await readJsonOrNull(path.join(projectRoot, "package.json"));
  if (!packageJson) throw new Error("package.json is missing from the target project");
  const dependencies = { ...packageJson.dependencies, ...packageJson.devDependencies };
  const framework = dependencies.next ? "next" : dependencies.react ? "react" : "unknown";
  return {
    project: projectRoot,
    packageName: packageJson.name ?? null,
    framework,
    nextVersion: dependencies.next ?? null,
    reactVersion: dependencies.react ?? null,
    installed: Boolean(await readJsonOrNull(path.join(projectRoot, "local-highlight.manifest.json"))),
    configPresent: Boolean(await readJsonOrNull(path.join(projectRoot, DEFAULT_CONFIG_FILE))),
    supported: framework === "next" && Boolean(dependencies.react),
  };
}

function printPlan(plan) {
  for (const operation of plan.operations) {
    const label = operation.id ? `${operation.kind}:${operation.id}` : operation.kind;
    console.log(`${operation.action.padEnd(9)} ${label.padEnd(30)} ${operation.path}`);
  }
  if (plan.conflicts.length > 0) {
    console.log("conflicts:");
    for (const conflict of plan.conflicts) console.log(`- ${conflict}`);
  }
}

function emit(value, json) {
  if (json) console.log(JSON.stringify(value, null, 2));
  else if (typeof value === "string") console.log(value);
  else console.log(JSON.stringify(value, null, 2));
}

export async function main(argv) {
  const { command, options } = parseArgs(argv);
  if (command === "help" || command === "--help" || command === "-h") {
    console.log(HELP);
    return;
  }
  if (command === "inspect") {
    const inspection = await inspectProject(options.project);
    emit(inspection, options.json);
    if (!inspection.supported) process.exitCode = 2;
    return;
  }
  if (!["plan", "install", "upgrade", "verify", "remove"].includes(command)) {
    throw new Error(`unknown command: ${command}`);
  }
  const inspection = await inspectProject(options.project);
  if (!inspection.supported) throw new Error("formal adapter requires a Next.js project with React");
  const loaded = await loadConfig(options.project, options.config);
  if (command === "verify") {
    const result = await verifyInstallation({
      projectRoot: options.project,
      config: loaded.config,
      toolVersion: PACKAGE.version,
    });
    if (options.json) emit(result, true);
    else {
      console.log(result.ok ? "verify: ok" : "verify: failed");
      for (const finding of result.findings) console.log(`- ${finding}`);
      if (result.installedVersion !== result.currentToolVersion) {
        console.log(`- tool version available: ${result.currentToolVersion}; installed: ${result.installedVersion}`);
      }
    }
    if (!result.ok) process.exitCode = 1;
    return;
  }
  if (command === "remove") {
    const plan = await buildRemovePlan({ projectRoot: options.project, config: loaded.config });
    if (options.json) emit(plan, true);
    else printPlan(plan);
    if (plan.conflicts.length > 0) {
      process.exitCode = 1;
      return;
    }
    if (options.write) {
      await applyRemovePlan(options.project, plan);
      if (!options.json) console.log("remove: written; config and browser data preserved");
    } else if (!options.json) console.log("dry-run: add --write to apply");
    return;
  }
  const mode = command === "plan" ? "plan" : command;
  const plan = await buildInstallPlan({
    projectRoot: options.project,
    config: loaded.config,
    configFile: loaded.relativePath,
    toolVersion: PACKAGE.version,
    mode,
  });
  if (options.json) emit(plan, true);
  else printPlan(plan);
  if (plan.conflicts.length > 0) {
    process.exitCode = 1;
    return;
  }
  if (options.write && command !== "plan") {
    await applyInstallPlan(options.project, plan);
    if (!options.json) console.log(`${command}: written`);
  } else if (!options.json) {
    console.log(command === "plan" ? "plan: no files written" : "dry-run: add --write to apply");
  }
}
