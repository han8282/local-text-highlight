# Next.js / React Adapter Contract

## Project decisions

- Choose one stable `storageKey` per canonical origin.
- Keep `storageKey` unchanged across tool upgrades.
- Use pathname-based page keys only when routes are stable.
- Add `data-highlight-page-key` for durable entity or report IDs when route slugs can change.
- Add a page-unique `data-highlight-section` key to semantic sections that must not exchange matches; missing or duplicate keys make affected records orphaned rather than allowing cross-section fallback.
- Add every selectable content, navigation, footnote, and endnote surface to `textSelectors`.
- Add `data-highlight-exclude` to project-specific media or controls.

## Configuration ownership

- Treat `local-highlight.config.json` as project-owned input.
- Treat `local-highlight.manifest.json` as tool-owned installation state.
- Treat every file under `outputDir` as tool-owned generated source.
- Keep project-specific judgment in configuration and integration anchors.

## Integration anchors

- Use an anchor string that occurs exactly once.
- Use `line` syntax for imports and ordinary source statements.
- Use `jsx` syntax for rendered component blocks.
- Do not place one managed integration block inside another.
- Rerun `plan` after any target-file refactor.

## Browser behavior

- Preserve exact quotes when they remain unique.
- Preserve middle edits only when both internal boundaries and their external contexts remain unique.
- Mark missing, boundary-changed, or ambiguous records orphaned.
- Never use fuzzy similarity to attach a record to a different passage.
- Keep JSON import schema validation strict.

## Verification

- Run `local-highlight verify` before project checks.
- Test one content page, one entity page, one navigation link, and one footnote or endnote link.
- Test selection action placement at both viewport edges.
- Test an unchanged quote, preceding insertion, middle edit, start-boundary edit, end-boundary edit, deletion, and duplicate quote.
- Test local search, cross-page focus, undo, export, import, page clear, and site clear.
- Test unsupported-browser messaging without blocking content.
