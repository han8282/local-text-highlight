"use client";

import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  HIGHLIGHT_SCHEMA_VERSION,
  allHighlightRecords,
  emptyHighlightStore,
  filterHighlightRecords,
  graphemes,
  locateHighlight,
  parseHighlightStore,
  refreshHighlightPageMetadata,
  takeFirstGraphemes,
  takeLastGraphemes,
  type HighlightStore,
  type IndexedHighlightRecord,
  type LocalHighlightRecord,
} from "./core";
import "./local-highlight.css";

const RUNTIME_CONFIG = __RUNTIME_CONFIG__ as const;
const REGISTRY_NAME = "local-text-highlight";
const FOCUS_REGISTRY_NAME = "local-text-highlight-focus";
const PENDING_JUMP_KEY = `${RUNTIME_CONFIG.storageKey}:pending-jump`;
const RUNTIME_STYLE_ID = "local-text-highlight-runtime-style";
const MAX_SELECTION_CODE_POINTS = 4_000;
const EXCLUDED_SELECTOR = `${RUNTIME_CONFIG.excludedSelector}, .local-highlight-ui`;
const BLOCK_TAGS = new Set([
  "P",
  "LI",
  "H1",
  "H2",
  "H3",
  "H4",
  "TH",
  "TD",
  "BLOCKQUOTE",
  "DIV",
]);

type TextPosition = { node: Text; offset: number };
type TextUnit = { start: TextPosition; end: TextPosition };
type DomSectionIndex = {
  element: HTMLElement;
  hint: string;
  text: string;
  units: TextUnit[];
  rawOffsets: WeakMap<Text, number[]>;
};
type LiveHighlight = {
  record: LocalHighlightRecord;
  range: Range;
  section: DomSectionIndex;
  start: number;
  end: number;
};
type SelectionAction = {
  range: Range;
  section: DomSectionIndex;
  start: number;
  end: number;
  top: number;
  left: number;
};
type DeletePrompt = { id: string; top: number; left: number };
type Notice = { kind: "info" | "error"; text: string };
type HighlightRegistry = {
  set(name: string, value: unknown): void;
  delete(name: string): boolean;
};

function supportsCustomHighlights(): boolean {
  if (typeof window === "undefined") return false;
  const css = window.CSS as typeof window.CSS & { highlights?: HighlightRegistry };
  return (
    typeof (window as Window & { Highlight?: unknown }).Highlight === "function" &&
    Boolean(css.highlights)
  );
}

function nearestBlock(node: Text, root: HTMLElement): Element | null {
  let current = node.parentElement;
  while (current && current !== root) {
    if (BLOCK_TAGS.has(current.tagName)) return current;
    current = current.parentElement;
  }
  return root;
}

function buildSectionIndex(
  element: HTMLElement,
  fallbackHint: string,
  excludedSubtrees: HTMLElement[] = [],
): DomSectionIndex {
  const hint = element.dataset.highlightSection ?? fallbackHint;
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const text = node as Text;
      const parent = text.parentElement;
      if (!parent || !text.data) return NodeFilter.FILTER_REJECT;
      if (excludedSubtrees.some((subtree) => subtree.contains(text))) {
        return NodeFilter.FILTER_REJECT;
      }
      if (parent.closest(EXCLUDED_SELECTOR)) return NodeFilter.FILTER_REJECT;
      const style = window.getComputedStyle(parent);
      if (style.display === "none" || style.visibility === "hidden") {
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  const units: TextUnit[] = [];
  const rawOffsets = new WeakMap<Text, number[]>();
  let text = "";
  let previousBlock: Element | null = null;
  let node: Node | null;
  while ((node = walker.nextNode())) {
    const textNode = node as Text;
    const block = nearestBlock(textNode, element);
    const rawMap = new Array<number>(textNode.data.length + 1).fill(text.length);
    const segments =
      typeof Intl !== "undefined" && "Segmenter" in Intl
        ? Array.from(
            new Intl.Segmenter(RUNTIME_CONFIG.locale, { granularity: "grapheme" }).segment(
              textNode.data,
            ),
          )
        : Array.from(textNode.data).map((segment, index) => ({ segment, index }));

    if (text && previousBlock && block !== previousBlock && !text.endsWith(" ")) {
      const position = { node: textNode, offset: 0 };
      text += " ";
      units.push({ start: position, end: position });
    }
    for (const segment of segments) {
      const raw = segment.segment;
      const rawStart = segment.index;
      const rawEnd = rawStart + raw.length;
      const normalized = raw.normalize("NFC");
      const before = text.length;
      let emitted = normalized;
      if (/^\s+$/u.test(normalized)) emitted = text && !text.endsWith(" ") ? " " : "";
      const startPosition = { node: textNode, offset: rawStart };
      const endPosition = { node: textNode, offset: rawEnd };
      text += emitted;
      for (let index = 0; index < emitted.length; index += 1) {
        units.push({ start: startPosition, end: endPosition });
      }
      for (let rawOffset = rawStart; rawOffset < rawEnd; rawOffset += 1) {
        rawMap[rawOffset] = before;
      }
      rawMap[rawEnd] = text.length;
    }
    rawOffsets.set(textNode, rawMap);
    previousBlock = block;
  }
  while (text.endsWith(" ")) {
    text = text.slice(0, -1);
    units.pop();
  }
  return { element, hint, text, units, rawOffsets };
}

function buildRegionIndexes(element: HTMLElement, fallbackHint: string): DomSectionIndex[] {
  const marked = Array.from(
    element.querySelectorAll<HTMLElement>("[data-highlight-section]"),
  ).filter((candidate) => {
    const parentMarked = candidate.parentElement?.closest("[data-highlight-section]");
    return !parentMarked || !element.contains(parentMarked);
  });
  if (marked.length === 0) {
    const index = buildSectionIndex(element, fallbackHint);
    return index.text ? [index] : [];
  }
  const fallback = buildSectionIndex(element, fallbackHint, marked);
  const explicit = marked
    .map((section) => buildSectionIndex(section, section.dataset.highlightSection ?? fallbackHint))
    .filter((section) => Boolean(section.text));
  return fallback.text ? [fallback, ...explicit] : explicit;
}

function buildPageIndex(root: HTMLElement): DomSectionIndex[] {
  const seen = new Set<HTMLElement>();
  const indexes: DomSectionIndex[] = [];
  for (const target of RUNTIME_CONFIG.textSelectors) {
    const candidates = [
      ...(root.matches(target.selector) ? [root] : []),
      ...Array.from(root.querySelectorAll<HTMLElement>(target.selector)),
    ];
    for (const element of candidates) {
      if (seen.has(element)) continue;
      seen.add(element);
      indexes.push(...buildRegionIndexes(element, target.hint));
    }
  }
  const hintCounts = new Map<string, number>();
  for (const index of indexes) {
    hintCounts.set(index.hint, (hintCounts.get(index.hint) ?? 0) + 1);
  }
  return indexes.filter((index) => hintCounts.get(index.hint) === 1);
}

function rangeFromOffsets(section: DomSectionIndex, start: number, end: number): Range | null {
  const first = section.units[start];
  const last = section.units[end - 1];
  if (!first || !last || end <= start) return null;
  const range = document.createRange();
  range.setStart(first.start.node, first.start.offset);
  range.setEnd(last.end.node, last.end.offset);
  return range;
}

function textBoundaryOffset(
  section: DomSectionIndex,
  node: Node,
  offset: number,
  edge: "start" | "end",
): number | null {
  if (node.nodeType === Node.TEXT_NODE) {
    const values = section.rawOffsets.get(node as Text);
    return values?.[Math.max(0, Math.min(offset, values.length - 1))] ?? null;
  }
  if (!(node instanceof Element)) return null;
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  const candidates: Text[] = [];
  let current: Node | null;
  while ((current = walker.nextNode())) {
    if (section.rawOffsets.has(current as Text)) candidates.push(current as Text);
  }
  const candidate = edge === "start" ? candidates[0] : candidates.at(-1);
  if (!candidate) return null;
  const values = section.rawOffsets.get(candidate);
  return edge === "start" ? values?.[0] ?? null : values?.at(-1) ?? null;
}

function selectionOffsets(
  range: Range,
  sections: DomSectionIndex[],
): { section: DomSectionIndex; start: number; end: number } | null {
  for (const section of sections) {
    if (
      !section.element.contains(range.startContainer) ||
      !section.element.contains(range.endContainer)
    ) continue;
    const start = textBoundaryOffset(section, range.startContainer, range.startOffset, "start");
    const end = textBoundaryOffset(section, range.endContainer, range.endOffset, "end");
    if (start !== null && end !== null && end > start) return { section, start, end };
  }
  return null;
}

function readStore(): HighlightStore {
  return parseHighlightStore(window.localStorage.getItem(RUNTIME_CONFIG.storageKey));
}

function writeStore(store: HighlightStore): void {
  window.localStorage.setItem(RUNTIME_CONFIG.storageKey, JSON.stringify(store));
}

function createId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? `hl-${crypto.randomUUID()}`
    : `hl-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function isMeaningfulSelection(text: string): boolean {
  return /[\p{L}\p{N}]/u.test(text);
}

function caretAtPoint(x: number, y: number): { node: Node; offset: number } | null {
  const target = document as Document & {
    caretPositionFromPoint?: (
      x: number,
      y: number,
    ) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  const position = target.caretPositionFromPoint?.(x, y);
  if (position) return { node: position.offsetNode, offset: position.offset };
  const range = target.caretRangeFromPoint?.(x, y);
  return range ? { node: range.startContainer, offset: range.startOffset } : null;
}

export default function LocalHighlights() {
  const pathname = usePathname();
  const router = useRouter();
  const supported = useMemo(() => supportsCustomHighlights(), []);
  const [pageKey, setPageKey] = useState<string | null>(null);
  const [records, setRecords] = useState<LocalHighlightRecord[]>([]);
  const [allRecords, setAllRecords] = useState<IndexedHighlightRecord[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectionAction, setSelectionAction] = useState<SelectionAction | null>(null);
  const [deletePrompt, setDeletePrompt] = useState<DeletePrompt | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [undoAvailable, setUndoAvailable] = useState(false);
  const [refreshToken, setRefreshToken] = useState(0);
  const rootRef = useRef<HTMLElement | null>(null);
  const pageTitleRef = useRef("");
  const sectionsRef = useRef<DomSectionIndex[]>([]);
  const liveRef = useRef<Map<string, LiveHighlight>>(new Map());
  const undoRef = useRef<HighlightStore[]>([]);
  const importRef = useRef<HTMLInputElement>(null);
  const focusTimerRef = useRef<number | null>(null);

  const mutateStore = useCallback(
    (mutator: (store: HighlightStore) => void, pushUndo = true) => {
      try {
        const store = readStore();
        if (pushUndo) {
          undoRef.current.push(structuredClone(store));
          setUndoAvailable(true);
        }
        mutator(store);
        writeStore(store);
        setRefreshToken((value) => value + 1);
        setNotice(null);
      } catch (error) {
        setNotice({
          kind: "error",
          text: error instanceof Error ? `无法保存 Highlight：${error.message}` : "无法保存 Highlight。",
        });
      }
    },
    [],
  );

  const undo = useCallback(() => {
    const previous = undoRef.current.pop();
    if (!previous) return;
    setUndoAvailable(undoRef.current.length > 0);
    try {
      writeStore(previous);
      setRefreshToken((value) => value + 1);
      setNotice(null);
    } catch {
      setNotice({ kind: "error", text: "无法撤销：本地存储不可用。" });
    }
  }, []);

  const focusLiveHighlight = useCallback(
    (id: string) => {
      const item = liveRef.current.get(id);
      if (!item || !supported) {
        setNotice({ kind: "error", text: "目标 Highlight 已失效或无法定位。" });
        return false;
      }
      const target =
        item.range.startContainer instanceof Element
          ? item.range.startContainer
          : item.range.startContainer.parentElement;
      target?.scrollIntoView({ behavior: "smooth", block: "center" });
      const css = window.CSS as typeof window.CSS & { highlights?: HighlightRegistry };
      const HighlightConstructor = (
        window as Window & { Highlight: new (...ranges: Range[]) => unknown }
      ).Highlight;
      css.highlights?.set(FOCUS_REGISTRY_NAME, new HighlightConstructor(item.range));
      if (focusTimerRef.current !== null) window.clearTimeout(focusTimerRef.current);
      focusTimerRef.current = window.setTimeout(() => {
        css.highlights?.delete(FOCUS_REGISTRY_NAME);
        focusTimerRef.current = null;
      }, 3_000);
      setNotice(null);
      return true;
    },
    [supported],
  );

  const repaint = useCallback(() => {
    const root = document.querySelector<HTMLElement>(RUNTIME_CONFIG.rootSelector);
    const explicitRoot = root?.querySelector<HTMLElement>("[data-highlight-root]") ??
      (root?.matches("[data-highlight-root]") ? root : null);
    const nextPageKey = explicitRoot?.dataset.highlightPageKey ?? `page:${pathname}`;
    rootRef.current = root;
    pageTitleRef.current = explicitRoot?.dataset.highlightPageTitle ?? document.title;
    setPageKey(nextPageKey);
    setSelectionAction(null);
    setDeletePrompt(null);
    const css = window.CSS as typeof window.CSS & { highlights?: HighlightRegistry };
    if (!root || !nextPageKey) {
      css.highlights?.delete(REGISTRY_NAME);
      sectionsRef.current = [];
      liveRef.current = new Map();
      setRecords([]);
      setAllRecords([]);
      return;
    }
    const sections = buildPageIndex(root);
    sectionsRef.current = sections;
    let store: HighlightStore;
    try {
      store = readStore();
    } catch (error) {
      store = emptyHighlightStore();
      setNotice({
        kind: "error",
        text: error instanceof Error ? `无法读取本地 Highlight：${error.message}` : "无法读取本地 Highlight。",
      });
    }
    const current = store.pages[nextPageKey] ?? [];
    const live = new Map<string, LiveHighlight>();
    let recordsChanged = false;
    const nextRecords = current.map((record) => {
      const currentRecord = refreshHighlightPageMetadata(
        record,
        pathname,
        pageTitleRef.current,
      );
      const result = locateHighlight(
        currentRecord,
        sections.map((section) => ({ hint: section.hint, text: section.text })),
      );
      const updated =
        currentRecord.status === result.status
          ? currentRecord
          : { ...currentRecord, status: result.status };
      if (updated !== record) recordsChanged = true;
      if (result.status === "active") {
        const section = sections.find((item) => item.hint === result.location.sectionHint);
        if (section) {
          const range = rangeFromOffsets(section, result.location.start, result.location.end);
          if (range) {
            live.set(currentRecord.id, {
              record: updated,
              range,
              section,
              start: result.location.start,
              end: result.location.end,
            });
          }
        }
      }
      return updated;
    });
    liveRef.current = live;
    setRecords(nextRecords);
    if (supported) {
      const HighlightConstructor = (
        window as Window & { Highlight: new (...ranges: Range[]) => unknown }
      ).Highlight;
      css.highlights?.set(
        REGISTRY_NAME,
        new HighlightConstructor(...Array.from(live.values(), (item) => item.range)),
      );
    }
    if (recordsChanged) {
      try {
        store.pages[nextPageKey] = nextRecords;
        writeStore(store);
      } catch {
        setNotice({ kind: "error", text: "Highlight 已显示，但本地状态无法更新。" });
      }
    }
    setAllRecords(allHighlightRecords(store));
    try {
      const pendingId = window.sessionStorage.getItem(PENDING_JUMP_KEY);
      if (pendingId) {
        window.sessionStorage.removeItem(PENDING_JUMP_KEY);
        window.requestAnimationFrame(() => focusLiveHighlight(pendingId));
      }
    } catch {
      // Cross-page focus is optional when sessionStorage is unavailable.
    }
  }, [focusLiveHighlight, pathname, supported]);

  useEffect(() => {
    if (document.getElementById(RUNTIME_STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = RUNTIME_STYLE_ID;
    const linkRules = RUNTIME_CONFIG.textSelectors
      .map((target) => `${target.selector} a[href] { -webkit-user-select: text; user-select: text; }`)
      .join("\n");
    style.textContent = `::highlight(${REGISTRY_NAME}) {
  color: inherit;
  background: color-mix(in srgb, ${RUNTIME_CONFIG.theme.accent} 58%, transparent);
  text-decoration: underline;
  text-decoration-color: color-mix(in srgb, ${RUNTIME_CONFIG.theme.accentStrong} 58%, transparent);
  text-decoration-thickness: 1px;
  text-underline-offset: 2px;
}
::highlight(${FOCUS_REGISTRY_NAME}) {
  color: inherit;
  background: ${RUNTIME_CONFIG.theme.accentStrong};
  text-decoration: underline 2px color-mix(in srgb, ${RUNTIME_CONFIG.theme.text} 62%, transparent);
  text-underline-offset: 3px;
}
${linkRules}`;
    document.head.append(style);
    return () => style.remove();
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(repaint, 0);
    return () => window.clearTimeout(timer);
  }, [pathname, refreshToken, repaint]);

  useEffect(() => {
    const handleStorage = (event: StorageEvent) => {
      if (event.key === RUNTIME_CONFIG.storageKey) setRefreshToken((value) => value + 1);
    };
    window.addEventListener("storage", handleStorage);
    return () => window.removeEventListener("storage", handleStorage);
  }, []);

  useEffect(() => {
    const handleUndoShortcut = (event: KeyboardEvent) => {
      if (
        event.key.toLocaleLowerCase() !== "z" ||
        (!event.metaKey && !event.ctrlKey) ||
        event.altKey ||
        event.shiftKey
      ) return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.matches("input, textarea, select") || target.isContentEditable)
      ) {
        return;
      }
      if (undoRef.current.length === 0) return;
      event.preventDefault();
      undo();
    };
    document.addEventListener("keydown", handleUndoShortcut);
    return () => document.removeEventListener("keydown", handleUndoShortcut);
  }, [undo]);

  useEffect(
    () => () => {
      if (focusTimerRef.current !== null) window.clearTimeout(focusTimerRef.current);
      const css = window.CSS as typeof window.CSS & { highlights?: HighlightRegistry };
      css.highlights?.delete(FOCUS_REGISTRY_NAME);
    },
    [],
  );

  useEffect(() => {
    const handleSelection = () => {
      window.setTimeout(() => {
        const selection = window.getSelection();
        const root = rootRef.current;
        if (!supported || !root || !selection || selection.isCollapsed || selection.rangeCount === 0) {
          setSelectionAction(null);
          return;
        }
        const range = selection.getRangeAt(0);
        const offsets = selectionOffsets(range, sectionsRef.current);
        if (!offsets) {
          setSelectionAction(null);
          return;
        }
        const exact = offsets.section.text.slice(offsets.start, offsets.end);
        if (!isMeaningfulSelection(exact) || Array.from(exact).length > MAX_SELECTION_CODE_POINTS) {
          setSelectionAction(null);
          return;
        }
        const rects = Array.from(range.getClientRects()).filter(
          (rect) => rect.width > 0 || rect.height > 0,
        );
        const tailRect = rects.at(-1) ?? range.getBoundingClientRect();
        const actionWidth = 76;
        const actionHeight = 36;
        const preferredLeft = tailRect.right + 8;
        const left =
          preferredLeft + actionWidth <= window.innerWidth - 8
            ? preferredLeft
            : Math.max(8, tailRect.right - actionWidth);
        const preferredTop = tailRect.bottom + 6;
        const top =
          preferredTop + actionHeight <= window.innerHeight - 8
            ? preferredTop
            : Math.max(8, tailRect.top - actionHeight - 6);
        setSelectionAction({ range: range.cloneRange(), ...offsets, top, left });
      }, 0);
    };
    document.addEventListener("pointerup", handleSelection);
    document.addEventListener("keyup", handleSelection);
    return () => {
      document.removeEventListener("pointerup", handleSelection);
      document.removeEventListener("keyup", handleSelection);
    };
  }, [pathname, supported]);

  useEffect(() => {
    const handleClick = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (target?.closest(".local-highlight-ui, .local-highlight-delete-prompt")) return;
      const link = target?.closest<HTMLAnchorElement>("a[href]");
      if (link) {
        const selection = window.getSelection();
        const range =
          selection && !selection.isCollapsed && selection.rangeCount > 0
            ? selection.getRangeAt(0)
            : null;
        if (range && link.contains(range.startContainer) && link.contains(range.endContainer)) {
          event.preventDefault();
        }
        setDeletePrompt(null);
        return;
      }
      if (target?.closest("button, input, select, textarea")) {
        setDeletePrompt(null);
        return;
      }
      const caret = caretAtPoint(event.clientX, event.clientY);
      if (!caret) {
        setDeletePrompt(null);
        return;
      }
      for (const [id, item] of liveRef.current) {
        if (!item.section.element.contains(caret.node)) continue;
        const offset = textBoundaryOffset(item.section, caret.node, caret.offset, "start");
        if (offset !== null && offset >= item.start && offset <= item.end) {
          event.preventDefault();
          setDeletePrompt({
            id,
            top: Math.min(window.innerHeight - 120, event.clientY + 12),
            left: Math.min(window.innerWidth - 220, event.clientX + 12),
          });
          return;
        }
      }
      setDeletePrompt(null);
    };
    document.addEventListener("click", handleClick, true);
    return () => document.removeEventListener("click", handleClick, true);
  }, [pathname]);

  const addCurrentSelection = () => {
    if (!selectionAction || !pageKey || !rootRef.current) return;
    const { section, start, end } = selectionAction;
    const exact = section.text.slice(start, end);
    const inside = graphemes(exact, RUNTIME_CONFIG.locale);
    const boundaryEligible = inside.length >= 32;
    const record: LocalHighlightRecord = {
      schemaVersion: HIGHLIGHT_SCHEMA_VERSION,
      id: createId(),
      pageKey,
      pathname,
      pageTitle: pageTitleRef.current || document.title,
      sectionHint: section.hint,
      exact,
      prefix: takeLastGraphemes(section.text.slice(0, start), 32, RUNTIME_CONFIG.locale),
      suffix: takeFirstGraphemes(section.text.slice(end), 32, RUNTIME_CONFIG.locale),
      startInside: boundaryEligible ? inside.slice(0, 16).join("") : "",
      endInside: boundaryEligible ? inside.slice(-16).join("") : "",
      startOffsetHint: start,
      endOffsetHint: end,
      originalLength: exact.length,
      boundaryEligible,
      createdAt: new Date().toISOString(),
      status: "active",
    };
    mutateStore((store) => {
      store.pages[pageKey] = [...(store.pages[pageKey] ?? []), record];
    });
    window.getSelection()?.removeAllRanges();
    setSelectionAction(null);
  };

  const removeRecord = (recordPageKey: string, id: string) => {
    mutateStore((store) => {
      store.pages[recordPageKey] = (store.pages[recordPageKey] ?? []).filter(
        (record) => record.id !== id,
      );
      if (store.pages[recordPageKey].length === 0) delete store.pages[recordPageKey];
    });
    setDeletePrompt(null);
  };

  const jumpToRecord = (record: IndexedHighlightRecord) => {
    setPanelOpen(false);
    if (record.pageKey === pageKey) {
      focusLiveHighlight(record.id);
      return;
    }
    try {
      window.sessionStorage.setItem(PENDING_JUMP_KEY, record.id);
    } catch {
      setNotice({ kind: "error", text: "浏览器不允许保存本次跳转状态；已打开目标页面。" });
    }
    router.push(record.pathname);
  };

  const clearCurrentPage = () => {
    if (!pageKey || records.length === 0) return;
    if (!window.confirm("清除当前页的全部本地 Highlight？此操作可在本次页面会话中撤销。")) return;
    mutateStore((store) => { delete store.pages[pageKey]; });
  };

  const clearAll = () => {
    if (!window.confirm("清除这个站点在本浏览器中的全部 Highlight？")) return;
    mutateStore((store) => { store.pages = {}; });
  };

  const exportAll = () => {
    try {
      const store = readStore();
      const blob = new Blob([JSON.stringify(store, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = RUNTIME_CONFIG.exportFileName;
      anchor.hidden = true;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 0);
      setNotice({ kind: "info", text: "Highlight 数据已导出为 JSON。" });
    } catch {
      setNotice({ kind: "error", text: "无法导出：本地 Highlight 数据不可读取。" });
    }
  };

  const importAll = async (file: File) => {
    try {
      const imported = parseHighlightStore(await file.text());
      if (!window.confirm("导入将覆盖这个站点在本浏览器中的全部 Highlight，继续吗？")) return;
      try {
        const previous = readStore();
        undoRef.current.push(structuredClone(previous));
        setUndoAvailable(true);
      } catch {
        undoRef.current = [];
        setUndoAvailable(false);
      }
      writeStore(imported);
      setRefreshToken((value) => value + 1);
      setNotice({ kind: "info", text: "Highlight 数据已导入。" });
    } catch (error) {
      setNotice({
        kind: "error",
        text: error instanceof Error ? `导入失败：${error.message}` : "导入失败：文件格式无效。",
      });
    } finally {
      if (importRef.current) importRef.current.value = "";
    }
  };

  if (!pageKey) return null;
  const activeCount = allRecords.filter((record) => record.status !== "orphaned").length;
  const orphanedCount = allRecords.length - activeCount;
  const visibleRecords = filterHighlightRecords(allRecords, searchQuery);
  const deleteRecord = deletePrompt
    ? records.find((record) => record.id === deletePrompt.id)
    : undefined;

  return (
    <>
      {!supported && (
        <div className="local-highlight-unsupported local-highlight-ui" role="status">
          当前浏览器不支持本地 Highlight；正文阅读不受影响。
        </div>
      )}
      {selectionAction && supported && (
        <button
          type="button"
          className="local-highlight-selection local-highlight-ui"
          style={{ top: selectionAction.top, left: selectionAction.left }}
          onPointerDown={(event) => event.preventDefault()}
          onClick={addCurrentSelection}
        >
          Highlight
        </button>
      )}
      {deletePrompt && deleteRecord && (
        <div
          className="local-highlight-delete-prompt local-highlight-ui"
          style={{ top: deletePrompt.top, left: deletePrompt.left }}
          role="dialog"
          aria-label="删除 Highlight"
        >
          <p>{deleteRecord.exact.slice(0, 48)}</p>
          <button type="button" onClick={() => removeRecord(pageKey, deleteRecord.id)}>
            删除 Highlight
          </button>
        </div>
      )}
      {notice && (
        <div className={`local-highlight-notice ${notice.kind} local-highlight-ui`} role="status">
          {notice.text}
        </div>
      )}
      {supported && (
        <>
          {panelOpen && (
            <div className="local-highlight-panel local-highlight-ui">
              <div className="local-highlight-panel-body">
                <div className="local-highlight-panel-head">
                  <div>
                    <strong>Local Highlights</strong>
                    <span>全站 {allRecords.length} · 有效 {activeCount} · 失效 {orphanedCount}</span>
                  </div>
                  <button type="button" aria-label="关闭 Highlight 面板" onClick={() => setPanelOpen(false)}>
                    ×
                  </button>
                </div>
                <p className="local-highlight-privacy">
                  数据仅保存在当前浏览器；同一站点脚本可读取。换浏览器或设备时，请先导出 JSON，再在目标浏览器导入。
                </p>
                <label className="local-highlight-search">
                  <span className="local-highlight-sr-only">搜索全部 Highlight</span>
                  <input
                    type="search"
                    value={searchQuery}
                    onChange={(event) => setSearchQuery(event.currentTarget.value)}
                    placeholder="搜索文字或页面"
                    autoComplete="off"
                  />
                  {searchQuery && (
                    <button type="button" aria-label="清除搜索" onClick={() => setSearchQuery("")}>×</button>
                  )}
                </label>
                <div className="local-highlight-list">
                  {allRecords.length === 0 ? (
                    <p>还没有 Highlight。</p>
                  ) : visibleRecords.length === 0 ? (
                    <p>没有匹配的 Highlight。</p>
                  ) : (
                    visibleRecords.map((record) => (
                      <div
                        key={record.id}
                        className="local-highlight-list-item"
                        data-current={record.pageKey === pageKey ? "true" : undefined}
                      >
                        <button
                          type="button"
                          className="local-highlight-list-target"
                          onClick={() => jumpToRecord(record)}
                        >
                          <span className={record.status === "orphaned" ? "orphaned" : ""}>
                            {record.status === "orphaned" ? "失效" : "有效"}
                          </span>
                          <span className="local-highlight-list-copy">
                            <strong>{record.pageTitle}</strong>
                            <span>{record.exact.slice(0, 100)}</span>
                          </span>
                        </button>
                        <button
                          type="button"
                          aria-label={`删除 Highlight：${record.exact.slice(0, 24)}`}
                          onClick={() => removeRecord(record.pageKey, record.id)}
                        >
                          删除
                        </button>
                      </div>
                    ))
                  )}
                </div>
                <div className="local-highlight-actions">
                  <button type="button" onClick={undo} disabled={!undoAvailable} title="Command+Z / Ctrl+Z">
                    撤销
                  </button>
                  <button type="button" onClick={exportAll}>导出</button>
                  <button type="button" onClick={() => importRef.current?.click()}>导入</button>
                  <button type="button" onClick={clearCurrentPage} disabled={records.length === 0}>
                    清空本页
                  </button>
                  <button type="button" onClick={clearAll}>清空全部</button>
                </div>
                <input
                  ref={importRef}
                  type="file"
                  accept="application/json"
                  hidden
                  onChange={(event) => {
                    const file = event.currentTarget.files?.[0];
                    if (file) void importAll(file);
                  }}
                />
              </div>
            </div>
          )}
          <button
            type="button"
            className="local-highlight-toggle local-highlight-ui"
            aria-label={panelOpen ? "关闭 Highlight 面板" : "打开 Highlight 面板"}
            aria-expanded={panelOpen}
            onClick={() => setPanelOpen((value) => !value)}
          >
            Highlight
            {allRecords.length > 0 && (
              <span className="local-highlight-toggle-count">{allRecords.length}</span>
            )}
          </button>
        </>
      )}
    </>
  );
}
