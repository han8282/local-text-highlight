# Local Text Highlight

Install browser-local Highlights that follow text instead of fixed DOM positions. The generated site code stores each reader's records in `localStorage`; it does not require a database, account, cloud sync, telemetry, or a private build-time dependency.

This repository is source-available but not open source. The installation instructions are for the copyright holder and authorized users.

## Contents

- [Requirements](#requirements)
- [Quick Start](#quick-start)
- [Command Reference](#command-reference)
- [Install The CLI And Skill](#install-the-cli-and-skill)
- [Use In A Site](#use-in-a-site)
- [Update An Existing Installation](#update-an-existing-installation)
- [Remove An Installation](#remove-an-installation)
- [Output](#output)
- [Troubleshooting](#troubleshooting)
- [Limitations](#limitations)
- [License](#license)

Placeholders appear as `<name>`. Replace them with real values before running a command.

## Requirements

- macOS or Linux
- Node.js 22 or newer for the CLI
- A source-controlled Next.js/React site you are authorized to modify

## Quick Start

```bash
git clone https://github.com/han8282/local-text-highlight.git ~/tools/local-text-highlight
cd ~/tools/local-text-highlight
node scripts/install-user.mjs
```

Expected output lists the installed CLI launcher and both agent-skill links. Confirm the active command with `command -v local-highlight`.

```bash
cp assets/local-highlight.config.example.json ~/work/example-site/local-highlight.config.json
local-highlight plan --project ~/work/example-site
local-highlight install --project ~/work/example-site --write
local-highlight verify --project ~/work/example-site
```

Expected output shows a conflict-free plan, a written manifest, and `verify: ok`. Run the site's own lint, type checks, tests, production build, and browser checks next.

## Command Reference

| Command | Key flags | Result |
|---|---|---|
| `inspect` | `--project`, `--json` | Detect the site framework and existing installation. |
| `plan` | `--project`, `--config`, `--json` | Preview generated files and integration edits without writing. |
| `install` | `--project`, `--config`, `--write` | Install after a conflict-free plan. Without `--write`, remains a dry-run. |
| `upgrade` | `--project`, `--config`, `--write` | Update only manifest-owned content whose hashes still match. |
| `verify` | `--project`, `--json` | Verify configuration, generated files, integration blocks, and manifest hashes. |
| `remove` | `--project`, `--write` | Remove manifest-owned files and integration blocks. Keeps config and browser data. |
| `help` | — | Show CLI usage. |

## Install The CLI And Skill

Clone the repository as shown in Quick Start. To use a downloaded source archive instead, extract it to a stable directory, enter that directory, and run `node scripts/install-user.mjs`.

The installer creates:

- a `local-highlight` launcher under `~/.local/bin`;
- `~/.codex/skills/local-text-highlight`;
- `~/.claude/skills/local-text-highlight`.

The links point to that checkout. A prior command earlier on `PATH` can shadow this launcher; check with:

```bash
command -v local-highlight
```

## Use In A Site

Copy the example configuration into the site root, then set the stable storage key, output directory, text selectors, exclusions, and exact integration anchors. Run `plan` before every write.

The Next.js/React adapter writes versioned TypeScript/TSX/CSS source into the site. The deployed site does not fetch this repository during its build.

## Update An Existing Installation

Pull or check out the intended tool tag, then run:

```bash
local-highlight upgrade --project ~/work/example-site
local-highlight verify --project ~/work/example-site
```

Run once without `--write` to inspect the plan. Add `--write` only after the plan is correct. The upgrade stops if a generated file or integration block no longer matches its recorded hash.

## Remove An Installation

```bash
local-highlight remove --project ~/work/example-site
local-highlight remove --project ~/work/example-site --write
```

The first command previews the removal. The second removes tool-owned source and integration blocks. It preserves `local-highlight.config.json` and existing browser `localStorage` records.

## Output

An installation contains:

- `local-highlight.config.json`, owned by the site;
- `local-highlight.manifest.json`, owned by the tool;
- generated runtime source under the configured output directory;
- marker-delimited integration blocks in existing site files.

## Troubleshooting

- `anchor must occur exactly once`: make the configured anchor more specific.
- `conflict`: restore the manifest-owned content or resolve the customization through configuration before upgrading.
- `verify: failed`: run `verify --json` for exact paths and findings.
- `local-highlight: command not found`: add `~/.local/bin` to `PATH` or invoke `node <clone>/bin/local-highlight.mjs`.

## Limitations

- The formal adapter currently targets Next.js/React source trees.
- CSS Custom Highlight API support is required for rendered Highlights.
- Browser records are origin- and browser-profile-specific. JSON export/import is required to move them between browsers or devices.
- The tool does not provide cloud synchronization or collaborative annotations.

## License

Source-available, proprietary software. This repository is not open source. See `LICENSE` for the permissions and restrictions.
