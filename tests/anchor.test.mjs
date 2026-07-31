import assert from "node:assert/strict";
import test from "node:test";

import {
  HIGHLIGHT_SCHEMA_VERSION,
  allHighlightRecords,
  locateHighlight,
  normalizeVisibleText,
  parseHighlightStore,
  refreshHighlightPageMetadata,
  searchHighlightRecords,
} from "../assets/next-react/core.ts";

const EXACT = "模型需要理解行动如何改变世界";
const PREFIX = "核心问题是";
const SUFFIX = "，而不只是预测像素。";

function record(overrides = {}) {
  return {
    schemaVersion: HIGHLIGHT_SCHEMA_VERSION,
    id: "h-1",
    pageKey: "report:intro",
    pathname: "/report/intro",
    pageTitle: "Introduction",
    sectionHint: "intro",
    exact: EXACT,
    prefix: PREFIX,
    suffix: SUFFIX,
    startInside: "模型需要",
    endInside: "改变世界",
    startOffsetHint: PREFIX.length,
    endOffsetHint: PREFIX.length + EXACT.length,
    originalLength: EXACT.length,
    boundaryEligible: true,
    createdAt: "2026-07-31T12:00:00+08:00",
    status: "active",
    ...overrides,
  };
}

function section(text, hint = "intro") {
  return { hint, text: normalizeVisibleText(text) };
}

test("keeps an unchanged unique quote", () => {
  const result = locateHighlight(record(), [section(`${PREFIX}${EXACT}${SUFFIX}`)]);
  assert.deepEqual(result, {
    status: "active",
    location: {
      sectionHint: "intro",
      start: PREFIX.length,
      end: PREFIX.length + EXACT.length,
      strategy: "quote",
    },
  });
});

test("follows a quote after preceding text is inserted", () => {
  const inserted = "新增说明。";
  const result = locateHighlight(record(), [section(`${inserted}${PREFIX}${EXACT}${SUFFIX}`)]);
  assert.equal(result.status, "active");
  assert.equal(result.location.strategy, "quote");
  assert.equal(result.location.start, inserted.length + PREFIX.length);
});

test("keeps a changed middle when both boundaries remain stable", () => {
  const changed = "模型需要持续理解环境状态、因果结构与行动如何改变世界";
  const result = locateHighlight(record(), [section(`${PREFIX}${changed}${SUFFIX}`)]);
  assert.deepEqual(result, {
    status: "active",
    location: {
      sectionHint: "intro",
      start: PREFIX.length,
      end: PREFIX.length + changed.length,
      strategy: "boundary",
    },
  });
});

test("orphans when the start boundary changes", () => {
  assert.deepEqual(
    locateHighlight(record(), [section(`${PREFIX}系统需要理解行动如何改变世界${SUFFIX}`)]),
    { status: "orphaned" },
  );
});

test("orphans when the end boundary changes", () => {
  assert.deepEqual(
    locateHighlight(record(), [section(`${PREFIX}模型需要理解行动怎样重塑环境${SUFFIX}`)]),
    { status: "orphaned" },
  );
});

test("orphans when the selected passage disappears", () => {
  assert.deepEqual(
    locateHighlight(record(), [section("核心问题是模型需要具备跨任务泛化能力。")]),
    { status: "orphaned" },
  );
});

test("does not guess when the same quote occurs twice", () => {
  const result = locateHighlight(
    record({ prefix: "", suffix: "", startInside: "", endInside: "", boundaryEligible: false }),
    [section(`${EXACT}。另一段也说：${EXACT}。`)],
  );
  assert.deepEqual(result, { status: "orphaned" });
});

test("does not move a quote into another semantic section", () => {
  const result = locateHighlight(record(), [
    section("本节内容已替换。"),
    section(`${PREFIX}${EXACT}${SUFFIX}`, "second"),
  ]);
  assert.deepEqual(result, { status: "orphaned" });
});

test("orphans when the original semantic section disappears", () => {
  const result = locateHighlight(record(), [
    section(`${PREFIX}${EXACT}${SUFFIX}`, "second"),
  ]);
  assert.deepEqual(result, { status: "orphaned" });
});

test("orphans when a semantic section key is duplicated", () => {
  const result = locateHighlight(record(), [
    section("第一段没有目标文字。"),
    section(`${PREFIX}${EXACT}${SUFFIX}`),
  ]);
  assert.deepEqual(result, { status: "orphaned" });
});

test("refreshes the route for a stable page key", () => {
  const updated = refreshHighlightPageMetadata(record(), "/report/renamed", "Renamed");
  assert.equal(updated.pageKey, "report:intro");
  assert.equal(updated.pathname, "/report/renamed");
  assert.equal(updated.pageTitle, "Renamed");
});

test("rejects incompatible import schemas", () => {
  assert.throws(
    () => parseHighlightStore(JSON.stringify({ schemaVersion: 2, pages: {} })),
    /schema/,
  );
});

test("accepts a valid local backup", () => {
  const parsed = parseHighlightStore(
    JSON.stringify({ schemaVersion: HIGHLIGHT_SCHEMA_VERSION, pages: { "report:intro": [record()] } }),
  );
  assert.equal(parsed.pages["report:intro"].length, 1);
});

test("accepts generic stable page-key namespaces", () => {
  const pageRecord = record({ pageKey: "article:durable-id", pathname: "/renamed-route" });
  const parsed = parseHighlightStore(
    JSON.stringify({ schemaVersion: 1, pages: { "article:durable-id": [pageRecord] } }),
  );
  assert.equal(parsed.pages["article:durable-id"][0].pathname, "/renamed-route");
});

test("rejects a record stored under another page key", () => {
  assert.throws(
    () => parseHighlightStore(JSON.stringify({ schemaVersion: 1, pages: { "page:/map": [record()] } })),
    /invalid record/,
  );
});

test("builds a newest-first sitewide index", () => {
  const indexed = allHighlightRecords({
    schemaVersion: 1,
    pages: {
      "report:intro": [record({ id: "older", createdAt: "2026-07-30T12:00:00Z" })],
      "page:/sources": [
        record({
          id: "newer",
          pageKey: "page:/sources",
          pathname: "/sources",
          createdAt: "2026-07-31T12:00:00Z",
        }),
      ],
    },
  });
  assert.deepEqual(indexed.map((item) => item.id), ["newer", "older"]);
});

test("searches quote and page metadata locally", () => {
  const source = record({
    id: "source",
    pageKey: "page:/sources",
    pathname: "/sources",
    pageTitle: "材料清单",
    exact: "同行评审论文",
  });
  const store = { schemaVersion: 1, pages: { "page:/sources": [source] } };
  assert.equal(searchHighlightRecords(store, "评审").length, 1);
  assert.equal(searchHighlightRecords(store, "SOURCES").length, 1);
  assert.equal(searchHighlightRecords(store, "不存在").length, 0);
});
