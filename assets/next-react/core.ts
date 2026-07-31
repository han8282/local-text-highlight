export const HIGHLIGHT_SCHEMA_VERSION = 1 as const;

export type HighlightStatus = "active" | "orphaned";

export type LocalHighlightRecord = {
  schemaVersion: 1;
  id: string;
  pageKey: string;
  pathname: string;
  pageTitle: string;
  sectionHint: string;
  exact: string;
  prefix: string;
  suffix: string;
  startInside: string;
  endInside: string;
  startOffsetHint: number;
  endOffsetHint: number;
  originalLength: number;
  boundaryEligible: boolean;
  createdAt: string;
  status?: HighlightStatus;
};

export type HighlightStore = {
  schemaVersion: 1;
  pages: Record<string, LocalHighlightRecord[]>;
};

export type IndexedHighlightRecord = LocalHighlightRecord & { pageKey: string };
export type TextSection = { hint: string; text: string };
export type LocatedHighlight = {
  sectionHint: string;
  start: number;
  end: number;
  strategy: "quote" | "boundary";
};
export type LocateResult =
  | { status: "active"; location: LocatedHighlight }
  | { status: "orphaned" };

const PAGE_KEY_PATTERN = /^[a-z][a-z0-9-]*:.+/;

export function emptyHighlightStore(): HighlightStore {
  return { schemaVersion: HIGHLIGHT_SCHEMA_VERSION, pages: {} };
}

export function allHighlightRecords(store: HighlightStore): IndexedHighlightRecord[] {
  return Object.entries(store.pages)
    .flatMap(([pageKey, records]) => records.map((record) => ({ ...record, pageKey })))
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
}

export function searchHighlightRecords(
  store: HighlightStore,
  query: string,
): IndexedHighlightRecord[] {
  return filterHighlightRecords(allHighlightRecords(store), query);
}

export function filterHighlightRecords(
  records: IndexedHighlightRecord[],
  query: string,
): IndexedHighlightRecord[] {
  const normalizedQuery = normalizeVisibleText(query).toLocaleLowerCase();
  if (!normalizedQuery) return records;
  return records.filter((record) =>
    [record.exact, record.pageTitle, record.pathname, record.sectionHint].some((value) =>
      value.toLocaleLowerCase().includes(normalizedQuery),
    ),
  );
}

export function normalizeVisibleText(value: string): string {
  return value.normalize("NFC").replace(/\s+/gu, " ").trim();
}

function allIndices(text: string, needle: string): number[] {
  if (!needle) return [];
  const found: number[] = [];
  let cursor = 0;
  while (cursor <= text.length - needle.length) {
    const index = text.indexOf(needle, cursor);
    if (index < 0) break;
    found.push(index);
    cursor = index + Math.max(1, needle.length);
  }
  return found;
}

function preferredSections(sections: TextSection[], sectionHint: string): TextSection[] {
  const exactSection = sections.filter((section) => section.hint === sectionHint);
  return exactSection.length === 1 ? exactSection : [];
}

export function refreshHighlightPageMetadata(
  record: LocalHighlightRecord,
  pathname: string,
  pageTitle: string,
): LocalHighlightRecord {
  if (record.pathname === pathname && record.pageTitle === pageTitle) return record;
  return { ...record, pathname, pageTitle };
}

function uniqueQuoteLocation(
  record: LocalHighlightRecord,
  sections: TextSection[],
): LocatedHighlight | null {
  const scopedSections = preferredSections(sections, record.sectionHint);
  const contextNeedle = `${record.prefix}${record.exact}${record.suffix}`;
  const contextMatches = scopedSections.flatMap((section) =>
    allIndices(section.text, contextNeedle).map((index) => ({
      sectionHint: section.hint,
      start: index + record.prefix.length,
      end: index + record.prefix.length + record.exact.length,
      strategy: "quote" as const,
    })),
  );
  if (contextMatches.length === 1) return contextMatches[0];
  if (contextMatches.length > 1) return null;

  const candidates = scopedSections.flatMap((section) =>
    allIndices(section.text, record.exact).map((start) => ({
      sectionHint: section.hint,
      start,
      end: start + record.exact.length,
      strategy: "quote" as const,
    })),
  );
  return candidates.length === 1 ? candidates[0] : null;
}

function uniqueBoundaryLocation(
  record: LocalHighlightRecord,
  sections: TextSection[],
): LocatedHighlight | null {
  if (!record.boundaryEligible || !record.startInside || !record.endInside) return null;
  const startNeedle = `${record.prefix}${record.startInside}`;
  const endNeedle = `${record.endInside}${record.suffix}`;
  const maxSpan = Math.max(record.originalLength * 3, record.originalLength + 500);
  const candidates: LocatedHighlight[] = [];
  for (const section of preferredSections(sections, record.sectionHint)) {
    const starts = allIndices(section.text, startNeedle).map(
      (index) => index + record.prefix.length,
    );
    const ends = allIndices(section.text, endNeedle).map(
      (index) => index + record.endInside.length,
    );
    if (starts.length !== 1 || ends.length !== 1) continue;
    const [start] = starts;
    const [end] = ends;
    if (end <= start || end - start > maxSpan) continue;
    candidates.push({ sectionHint: section.hint, start, end, strategy: "boundary" });
  }
  return candidates.length === 1 ? candidates[0] : null;
}

export function locateHighlight(
  record: LocalHighlightRecord,
  sections: TextSection[],
): LocateResult {
  const normalizedSections = sections.map((section) => ({
    hint: section.hint,
    text: normalizeVisibleText(section.text),
  }));
  const quote = uniqueQuoteLocation(record, normalizedSections);
  if (quote) return { status: "active", location: quote };
  const boundary = uniqueBoundaryLocation(record, normalizedSections);
  if (boundary) return { status: "active", location: boundary };
  return { status: "orphaned" };
}

function isString(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length <= max;
}

export function isHighlightRecord(value: unknown): value is LocalHighlightRecord {
  if (!value || typeof value !== "object") return false;
  const record = value as Partial<LocalHighlightRecord>;
  return (
    record.schemaVersion === HIGHLIGHT_SCHEMA_VERSION &&
    isString(record.id, 160) &&
    isString(record.pageKey, 240) &&
    PAGE_KEY_PATTERN.test(record.pageKey) &&
    isString(record.pathname, 500) &&
    isString(record.pageTitle, 500) &&
    isString(record.sectionHint, 500) &&
    isString(record.exact, 16_000) &&
    record.exact.length > 0 &&
    isString(record.prefix, 512) &&
    isString(record.suffix, 512) &&
    isString(record.startInside, 512) &&
    isString(record.endInside, 512) &&
    typeof record.startOffsetHint === "number" &&
    Number.isFinite(record.startOffsetHint) &&
    typeof record.endOffsetHint === "number" &&
    Number.isFinite(record.endOffsetHint) &&
    typeof record.originalLength === "number" &&
    record.originalLength > 0 &&
    record.originalLength <= 16_000 &&
    typeof record.boundaryEligible === "boolean" &&
    isString(record.createdAt, 80) &&
    (record.status === undefined || record.status === "active" || record.status === "orphaned")
  );
}

export function parseHighlightStore(raw: string | null): HighlightStore {
  if (!raw) return emptyHighlightStore();
  const value: unknown = JSON.parse(raw);
  if (!value || typeof value !== "object") throw new Error("Highlight data is not an object.");
  const store = value as Partial<HighlightStore>;
  if (store.schemaVersion !== HIGHLIGHT_SCHEMA_VERSION || !store.pages || typeof store.pages !== "object") {
    throw new Error("Highlight data schema is unsupported.");
  }
  const pages: Record<string, LocalHighlightRecord[]> = {};
  for (const [pageKey, records] of Object.entries(store.pages)) {
    if (!PAGE_KEY_PATTERN.test(pageKey) || !Array.isArray(records)) {
      throw new Error("Highlight data contains an invalid page.");
    }
    if (
      records.length > 10_000 ||
      !records.every((record) => isHighlightRecord(record) && record.pageKey === pageKey)
    ) {
      throw new Error("Highlight data contains an invalid record.");
    }
    pages[pageKey] = records;
  }
  return { schemaVersion: HIGHLIGHT_SCHEMA_VERSION, pages };
}

export function graphemes(value: string, locale = "und"): string[] {
  if (typeof Intl !== "undefined" && "Segmenter" in Intl) {
    const segmenter = new Intl.Segmenter(locale, { granularity: "grapheme" });
    return Array.from(segmenter.segment(value), (part) => part.segment);
  }
  return Array.from(value);
}

export function takeLastGraphemes(value: string, count: number, locale = "und"): string {
  return graphemes(value, locale).slice(-count).join("");
}

export function takeFirstGraphemes(value: string, count: number, locale = "und"): string {
  return graphemes(value, locale).slice(0, count).join("");
}
