<script setup lang="ts">
import { computed, ref, shallowRef, watch } from "vue";
import {
  findExactMappingInSameSource,
  generatedEndDiffers,
  findNearestMappingInSameSource,
  normalizeSourceName,
} from "../core/diff";
import type { DiffEntry, DiffSummary } from "../core/diff";
import type { MappingSegment } from "../core/types";
import { getRenderedColumnRange } from "../core/mapper";
import { extractGeneratedSnippet, extractOriginalSnippet } from "../core/snippets";
import { COMPARE_SIDE_LABELS } from "../constants";
import PointSnippetView from "./PointSnippetView.vue";

const props = defineProps<{
  entries: DiffEntry[];
  summary: DiffSummary;
  sourcesA: string[];
  sourcesB: string[];
  namesA?: string[];
  namesB?: string[];
  genLinesA: string[];
  genLinesB: string[];
  origLinesA: string[][];
  origLinesB: string[][];
  rawMappingsA: MappingSegment[];
  rawMappingsB: MappingSegment[];
  ignoreSourceName: boolean;
  /**
   * When non-null, restrict the visible rows to these specific DiffEntry
   * objects (identity comparison). Driven by PatternSummary's pattern
   * selection — clicking a pattern card filters the table to its members.
   */
  filterEntries?: DiffEntry[] | null;
}>();

const showSame = ref(false);
// Entry identity distinguishes otherwise identical duplicate occurrences.
const expandedEntry = shallowRef<DiffEntry | null>(null);
const entryIds = computed(() => new Map(props.entries.map((entry, index) => [entry, index])));

const CONTEXT_LINES = 3;
const EMPTY_PREVIEW_SIDE_DATA = {
  exactRaw: null,
  nearestRaw: null,
  previewSegment: null,
} as const;

interface PreviewSideData {
  exactRaw: MappingSegment | null;
  nearestRaw: MappingSegment | null;
  previewSegment: MappingSegment | null;
}

interface EntryPreviewData {
  a: PreviewSideData;
  b: PreviewSideData;
}

const filteredEntries = computed(() => {
  let entries = props.entries;
  if (props.filterEntries) {
    const allowed = new Set(props.filterEntries);
    entries = entries.filter((e) => allowed.has(e));
  }
  if (!showSame.value) entries = entries.filter((e) => e.status !== "same");
  return entries;
});

function toggleExpand(entry: DiffEntry) {
  expandedEntry.value = expandedEntry.value === entry ? null : entry;
}

function statusIcon(status: DiffEntry["status"]): string {
  switch (status) {
    case "same":
      return "=";
    case "shifted":
      return "≈";
    case "changed":
      return "~";
    case "removed":
      return "-";
    case "added":
      return "+";
  }
}

function formatPos(line: number, col: number): string {
  return `${line + 1}:${col}`;
}

function isGeneratedEndChanged(entry: DiffEntry): boolean {
  return isPaired(entry) && !!entry.a && !!entry.b && generatedEndDiffers(entry.a, entry.b);
}

function generatedEndLabel(entry: DiffEntry, side: "a" | "b"): string {
  const seg = entry[side];
  if (!seg) return "";
  return seg.generatedEndColumn === undefined
    ? "to next mapping"
    : `unmapped from ${formatPos(seg.generatedLine, seg.generatedEndColumn)}`;
}

function generatedPos(entry: DiffEntry, side: "a" | "b"): string {
  const seg = entry[side];
  if (!seg) return "";
  return formatPos(seg.generatedLine, seg.generatedColumn);
}

function genSnippet(entry: DiffEntry, side: "a" | "b"): string {
  const seg = entry[side];
  if (!seg) return "";
  const lines = side === "a" ? props.genLinesA : props.genLinesB;
  return extractGeneratedSnippet(lines, seg.generatedLine, seg.generatedColumn);
}

function formatVisibleWhitespace(text: string): string {
  return text.replace(/\t/g, "⇥").replace(/ /g, "·");
}

function htmlEscape(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Render a (possibly whitespace-substituted) string as HTML, wrapping
 * `⇥` and `·` markers in styled spans so they render dimmer than the
 * surrounding code and tabs visually take ~2 columns of indent. The
 * caller-provided text is HTML-escaped first; the only HTML in the
 * output is the injected wrapper spans.
 *
 * Used via `v-html` in the diff-row preview panes. Orig-side text never
 * contains markers (the substitution only runs on gen lines), so for
 * those calls this just acts as a safe HTML escape.
 */
function renderPreviewText(text: string): string {
  return htmlEscape(text)
    .replaceAll("⇥", '<span class="ws-tab">⇥</span>')
    .replaceAll("·", '<span class="ws-space">·</span>');
}

function clampColumn(lineText: string, column: number): number {
  return Math.max(0, Math.min(lineText.length, column));
}

/**
 * A snippet of `lineText` centered on `column`, split into the parts a
 * template can style independently. The `point` char is the mapping
 * target — the template renders it with a colored underline so the cursor
 * is visible without colliding with the natural `()` / `[]` punctuation
 * of the surrounding code (the prior `[char]` literal-bracket form was
 * unreadable inside JS expressions).
 */
interface PointSnippet {
  prefix: string;
  before: string;
  point: string;
  after: string;
  suffix: string;
  /** True when the column lands past the end of the line, so `point`
   *  is a synthetic " " rather than a real character. */
  pointIsSynthetic: boolean;
}

function formatPointSnippet(
  lineText: string,
  column: number,
  { visibleWhitespace = false, radius = 18 }: { visibleWhitespace?: boolean; radius?: number } = {},
): PointSnippet {
  const clamped = clampColumn(lineText, column);
  const start = Math.max(0, clamped - Math.floor(radius / 2));
  const end = Math.min(lineText.length, clamped + radius);
  const realPoint = lineText.slice(clamped, Math.min(lineText.length, clamped + 1));
  const before = lineText.slice(start, clamped);
  const point = realPoint || " ";
  const after = lineText.slice(Math.min(lineText.length, clamped + 1), end);
  const format = visibleWhitespace ? formatVisibleWhitespace : (s: string) => s;
  return {
    prefix: start > 0 ? "..." : "",
    before: format(before),
    point: format(point),
    after: format(after),
    suffix: end < lineText.length ? "..." : "",
    pointIsSynthetic: realPoint.length === 0,
  };
}

const EMPTY_POINT_SNIPPET: PointSnippet = {
  prefix: "",
  before: "",
  point: "",
  after: "",
  suffix: "",
  pointIsSynthetic: false,
};

function generatedDiffSnippet(entry: DiffEntry, side: "a" | "b"): PointSnippet {
  const seg = entry[side];
  if (!seg) return EMPTY_POINT_SNIPPET;
  const lines = side === "a" ? props.genLinesA : props.genLinesB;
  const line = lines[seg.generatedLine] ?? "";
  return formatPointSnippet(line, seg.generatedColumn, { visibleWhitespace: true });
}

function normalizedSourceLabel(source: string | undefined, sourceIndex: number): string {
  return source ? normalizeSourceName(source) : `#${sourceIndex}`;
}

function originalSourceName(entry: DiffEntry, side: "a" | "b"): string {
  const seg = entry[side];
  if (!seg) {
    const otherSide = side === "a" ? "b" : "a";
    const otherSeg = entry[otherSide];
    if (!otherSeg) return "";
    const otherSources = otherSide === "a" ? props.sourcesA : props.sourcesB;
    return normalizedSourceLabel(otherSources[otherSeg.sourceIndex], otherSeg.sourceIndex);
  }
  const sources = side === "a" ? props.sourcesA : props.sourcesB;
  return normalizedSourceLabel(sources[seg.sourceIndex], seg.sourceIndex);
}

function isPaired(entry: DiffEntry): boolean {
  return (entry.status === "same" ||
    entry.status === "shifted" ||
    entry.status === "changed") as boolean;
}

function isGeneratedChanged(entry: DiffEntry): boolean {
  return !!(
    isPaired(entry) &&
    entry.a &&
    entry.b &&
    (entry.a.generatedLine !== entry.b.generatedLine ||
      entry.a.generatedColumn !== entry.b.generatedColumn)
  );
}

function sourceNameDiffers(entry: DiffEntry): boolean {
  return (
    isPaired(entry) &&
    !!entry.a &&
    !!entry.b &&
    originalSourceName(entry, "a") !== originalSourceName(entry, "b")
  );
}

function isOnlySourceNameChanged(entry: DiffEntry): boolean {
  if (!sourceNameDiffers(entry)) return false;
  const a = entry.a!;
  const b = entry.b!;
  return (
    a.generatedLine === b.generatedLine &&
    a.generatedColumn === b.generatedColumn &&
    a.originalLine === b.originalLine &&
    a.originalColumn === b.originalColumn
  );
}

function shouldShowSourceName(entry: DiffEntry): boolean {
  return sourceNameDiffers(entry);
}

function isOriginalChanged(entry: DiffEntry): boolean {
  if (isOnlySourceNameChanged(entry)) return false;
  if (entry.status !== "changed" || !entry.a || !entry.b) return false;
  return (
    entry.a.originalLine !== entry.b.originalLine ||
    entry.a.originalColumn !== entry.b.originalColumn ||
    sourceNameDiffers(entry)
  );
}

function origPos(entry: DiffEntry, side: "a" | "b"): string {
  const seg = entry[side];
  if (!seg) return "";
  return `${seg.originalLine + 1}:${seg.originalColumn}`;
}

function origCode(entry: DiffEntry, side: "a" | "b"): string {
  const seg = entry[side];
  if (!seg) return "";
  const allLines = side === "a" ? props.origLinesA : props.origLinesB;
  const sourceLines = allLines[seg.sourceIndex] ?? [];
  return extractOriginalSnippet(sourceLines, seg.originalLine, seg.originalColumn);
}

function originalDiffSnippet(entry: DiffEntry, side: "a" | "b"): PointSnippet {
  const seg = entry[side];
  if (!seg) return EMPTY_POINT_SNIPPET;
  const allLines = side === "a" ? props.origLinesA : props.origLinesB;
  const sourceLines = allLines[seg.sourceIndex] ?? [];
  const line = sourceLines[seg.originalLine] ?? "";
  return formatPointSnippet(line, seg.originalColumn);
}

function rawMappingsForSide(side: "a" | "b"): MappingSegment[] {
  return side === "a" ? props.rawMappingsA : props.rawMappingsB;
}

function sourcesForSide(side: "a" | "b"): string[] {
  return side === "a" ? props.sourcesA : props.sourcesB;
}

function namesForSide(side: "a" | "b"): string[] | undefined {
  return side === "a" ? props.namesA : props.namesB;
}

function buildPreviewSideData(entry: DiffEntry, side: "a" | "b"): PreviewSideData {
  const current = entry[side];
  if (current) {
    return {
      exactRaw: null,
      nearestRaw: null,
      previewSegment: current,
    };
  }

  if (!isDisappearedEntry(entry)) {
    return EMPTY_PREVIEW_SIDE_DATA;
  }

  const otherSide = side === "a" ? "b" : "a";
  const target = entry[otherSide];
  if (!target) return EMPTY_PREVIEW_SIDE_DATA;

  const exactRaw = findExactMappingInSameSource(
    target,
    sourcesForSide(otherSide),
    rawMappingsForSide(side),
    sourcesForSide(side),
    namesForSide(otherSide),
    namesForSide(side),
  );
  const nearestRaw =
    exactRaw ??
    findNearestMappingInSameSource(
      target,
      sourcesForSide(otherSide),
      rawMappingsForSide(side),
      sourcesForSide(side),
    );

  return {
    exactRaw,
    nearestRaw,
    previewSegment: nearestRaw,
  };
}

let previewDataCache = new WeakMap<DiffEntry, EntryPreviewData>();

watch(
  [
    () => props.entries,
    () => props.rawMappingsA,
    () => props.rawMappingsB,
    () => props.sourcesA,
    () => props.sourcesB,
  ],
  () => {
    previewDataCache = new WeakMap();
  },
);

function getEntryPreviewData(entry: DiffEntry): EntryPreviewData {
  const cached = previewDataCache.get(entry);
  if (cached) return cached;

  const data = {
    a: buildPreviewSideData(entry, "a"),
    b: buildPreviewSideData(entry, "b"),
  };
  previewDataCache.set(entry, data);
  return data;
}

function previewData(entry: DiffEntry, side: "a" | "b"): PreviewSideData {
  return getEntryPreviewData(entry)[side] ?? EMPTY_PREVIEW_SIDE_DATA;
}

function nearestRawMapping(entry: DiffEntry, side: "a" | "b"): MappingSegment | null {
  return previewData(entry, side).nearestRaw;
}

function exactRawCounterpart(entry: DiffEntry, side: "a" | "b"): MappingSegment | null {
  return previewData(entry, side).exactRaw;
}

function previewSegment(entry: DiffEntry, side: "a" | "b"): MappingSegment | null {
  return previewData(entry, side).previewSegment;
}

function previewReference(
  entry: DiffEntry,
  side: "a" | "b",
  type: "gen" | "orig",
): { line: number; column: number; sourceIndex?: number } | null {
  const seg = previewSegment(entry, side);
  if (seg) {
    return type === "gen"
      ? { line: seg.generatedLine, column: seg.generatedColumn }
      : { line: seg.originalLine, column: seg.originalColumn, sourceIndex: seg.sourceIndex };
  }

  return null;
}

function getContextLines(
  entry: DiffEntry,
  side: "a" | "b",
  type: "gen" | "orig",
): { lineNum: number; text: string; isTarget: boolean }[] {
  const ref = previewReference(entry, side, type);
  if (!ref) return [];

  let lines: string[];
  let targetLine: number;

  if (type === "gen") {
    lines = side === "a" ? props.genLinesA : props.genLinesB;
    targetLine = ref.line;
  } else {
    const allLines = side === "a" ? props.origLinesA : props.origLinesB;
    lines = allLines[ref.sourceIndex ?? -1] ?? [];
    targetLine = ref.line;
  }

  const start = Math.max(0, targetLine - CONTEXT_LINES);
  const end = Math.min(lines.length, targetLine + CONTEXT_LINES + 1);
  const result: { lineNum: number; text: string; isTarget: boolean }[] = [];

  for (let i = start; i < end; i++) {
    result.push({ lineNum: i + 1, text: lines[i], isTarget: i === targetLine });
  }
  return result;
}

function contextLineText(
  entry: DiffEntry,
  side: "a" | "b",
  type: "gen" | "orig",
  line: { text: string; isTarget: boolean },
): string {
  // Render explicit whitespace markers (`⇥` for tabs, `·` for spaces) on
  // every gen-side line in the snippet preview, not just the target.
  // The previous targeted-only behavior made context indentation
  // inconsistent with the target line (target showed tabs as `⇥`, context
  // lines rendered them at the browser's default tab-stop width), making
  // codegen output look like its indentation was missing on context lines.
  if (type === "gen" && entry[side] && entry.status !== "same") {
    return formatVisibleWhitespace(line.text);
  }
  return line.text;
}

function shouldShowPreviewPoint(entry: DiffEntry, side: "a" | "b", type: "gen" | "orig"): boolean {
  if (!previewReference(entry, side, type)) return false;
  return type === "gen" ? entry.status !== "same" : entry.status !== "same";
}

function previewPointColumn(
  entry: DiffEntry,
  side: "a" | "b",
  type: "gen" | "orig",
  line: { isTarget: boolean },
): number | null {
  if (!line.isTarget || !shouldShowPreviewPoint(entry, side, type)) return null;
  const ref = previewReference(entry, side, type);
  if (!ref) return null;
  return ref.column;
}

function generatedColumnsByLine(mappings: MappingSegment[]): Map<number, number[]> {
  const byLine = new Map<number, number[]>();
  for (const mapping of mappings) {
    const columns = byLine.get(mapping.generatedLine);
    if (columns) columns.push(mapping.generatedColumn);
    else byLine.set(mapping.generatedLine, [mapping.generatedColumn]);
  }
  for (const columns of byLine.values()) columns.sort((x, y) => x - y);
  return byLine;
}

const generatedColumnsA = computed(() => generatedColumnsByLine(props.rawMappingsA));
const generatedColumnsB = computed(() => generatedColumnsByLine(props.rawMappingsB));

/**
 * The generated columns a mapping covers, as Inspect renders them: from its
 * column to the next mapping, clipped at an explicit unmapped boundary. The
 * gap after such a boundary is reported separately so it can be marked.
 */
function generatedPreviewRange(
  side: "a" | "b",
  seg: MappingSegment,
  lineText: string,
): { start: number; end: number; unmappedEnd: number } {
  const columns =
    (side === "a" ? generatedColumnsA : generatedColumnsB).value.get(seg.generatedLine) ?? [];
  const index = columns.indexOf(seg.generatedColumn);
  if (index === -1) {
    const start = clampColumn(lineText, seg.generatedColumn);
    const end = Math.min(start + 1, lineText.length);
    return { start, end, unmappedEnd: end };
  }
  const { start, end } = getRenderedColumnRange(columns, index, lineText, {
    endColumn: seg.generatedEndColumn,
  });
  const next = getRenderedColumnRange(columns, index, lineText);
  return { start, end, unmappedEnd: Math.max(end, next.end) };
}

function previewPointParts(
  entry: DiffEntry,
  side: "a" | "b",
  type: "gen" | "orig",
  line: { text: string; isTarget: boolean },
): { before: string; point: string; unmapped: string; after: string } | null {
  const column = previewPointColumn(entry, side, type, line);
  if (column == null) return null;
  const text = contextLineText(entry, side, type, line);
  const clamped = clampColumn(text, column);
  const seg = previewSegment(entry, side);
  if (type === "gen" && seg && seg.generatedColumn === column) {
    const { start, end, unmappedEnd } = generatedPreviewRange(side, seg, text);
    if (end > start) {
      return {
        before: text.slice(0, start),
        point: text.slice(start, end),
        unmapped: text.slice(end, unmappedEnd),
        after: text.slice(unmappedEnd),
      };
    }
  }
  return {
    before: text.slice(0, clamped),
    point: text.slice(clamped, clamped + 1) || "∎",
    unmapped: "",
    after: text.slice(Math.min(clamped + 1, text.length)),
  };
}

function previewLineClass(entry: DiffEntry, side: "a" | "b", line: { isTarget: boolean }): string {
  if (!line.isTarget) return "text-fg-muted";
  return previewSegment(entry, side) === entry[side]
    ? "bg-amber-100 dark:bg-amber-900/30 font-semibold"
    : "bg-muted/80 font-semibold dark:bg-white/5";
}

function previewPointClass(entry: DiffEntry, side: "a" | "b"): string {
  return previewSegment(entry, side) === entry[side]
    ? "rounded border border-amber-400 bg-amber-300 text-amber-950 dark:border-amber-500/70 dark:bg-amber-700/70 dark:text-amber-50"
    : "rounded border border-red-300 bg-red-100 text-red-700 dark:border-red-700/60 dark:bg-red-900/30 dark:text-red-200";
}

function previewMarkerText(
  entry: DiffEntry,
  side: "a" | "b",
  type: "gen" | "orig",
  line: { isTarget: boolean },
): string | null {
  const column = previewPointColumn(entry, side, type, line);
  if (column == null) return null;
  if (entry[side]) {
    return `mapped here · col ${column}`;
  }
  return `${exactRawCounterpart(entry, side) ? "matching raw mapping" : "closest raw mapping"} · col ${column}`;
}

function markerChipClass(entry: DiffEntry, side: "a" | "b"): string {
  return previewSegment(entry, side) === entry[side]
    ? "border-amber-500/30 bg-amber-500/12 text-amber-700 dark:text-amber-300"
    : "border-red-300 bg-red-100 text-red-700 dark:border-red-700/60 dark:bg-red-900/30 dark:text-red-200";
}

function isDisappearedEntry(entry: DiffEntry): boolean {
  return entry.status === "removed" || entry.status === "added";
}

function mappedSide(entry: DiffEntry): "a" | "b" {
  return entry.status === "added" ? "b" : "a";
}

function missingSide(entry: DiffEntry): "a" | "b" {
  return mappedSide(entry) === "a" ? "b" : "a";
}

function sideTitle(side: "a" | "b"): string {
  return COMPARE_SIDE_LABELS[side];
}

function disappearedMappingTitle(entry: DiffEntry): string {
  return `Mapping present in ${sideTitle(mappedSide(entry))}`;
}

function disappearedContextTitle(entry: DiffEntry): string {
  return `${exactRawCounterpart(entry, missingSide(entry)) ? "Matching raw mapping" : "Closest raw mapping"} in ${sideTitle(missingSide(entry))}`;
}

function disappearedMissingSummary(entry: DiffEntry): string {
  const mapped = entry[mappedSide(entry)];
  const exactRaw = exactRawCounterpart(entry, missingSide(entry));
  const nearest = nearestRawMapping(entry, missingSide(entry));
  if (!mapped || !nearest) {
    return `${sideTitle(missingSide(entry))} has no raw mapping for this point in the same source file.`;
  }

  if (exactRaw) {
    return `${sideTitle(missingSide(entry))} has fewer occurrences of this raw mapping at ${exactRaw.originalLine + 1}:${exactRaw.originalColumn} → ${exactRaw.generatedLine + 1}:${exactRaw.generatedColumn}. Its matching occurrences are already paired; this extra occurrence exists only in ${sideTitle(mappedSide(entry))}.`;
  }

  const sameOriginalLine = mapped.originalLine === nearest.originalLine;
  const sameGeneratedLine = mapped.generatedLine === nearest.generatedLine;

  if (sameOriginalLine && sameGeneratedLine) {
    return `${sideTitle(missingSide(entry))} maps the same lines, but starts at original ${nearest.originalLine + 1}:${nearest.originalColumn} and generated ${nearest.generatedLine + 1}:${nearest.generatedColumn} instead of ${mapped.originalLine + 1}:${mapped.originalColumn} → ${mapped.generatedLine + 1}:${mapped.generatedColumn}.`;
  }

  if (sameOriginalLine) {
    return `${sideTitle(missingSide(entry))} still maps original line ${nearest.originalLine + 1}, but it connects it to a different generated point.`;
  }

  if (sameGeneratedLine) {
    return `${sideTitle(missingSide(entry))} still maps generated line ${nearest.generatedLine + 1}, but it comes from a different original point.`;
  }

  return `${sideTitle(missingSide(entry))} has no matching mapping for this point; the closest real mapping is original ${nearest.originalLine + 1}:${nearest.originalColumn} → generated ${nearest.generatedLine + 1}:${nearest.generatedColumn}.`;
}

function previewSectionTitle(entry: DiffEntry, side: "a" | "b", type: "orig" | "gen"): string {
  const ref = previewReference(entry, side, type);
  const label = type === "orig" ? "Original" : "Generated";
  const owner = sideTitle(side);
  if (!ref) return `${label} (${owner})`;
  return `${label} (${owner}) @ ${formatPos(ref.line, ref.column)}`;
}

function previewEmptyText(type: "orig" | "gen", side: "a" | "b"): string {
  const label = type === "orig" ? "original" : "generated";
  return `No ${label} code is available for ${sideTitle(side)} at this coordinate.`;
}

function collapsedStatusLabel(entry: DiffEntry): string | null {
  if (entry.status === "removed") return `Only in ${sideTitle("a")}`;
  if (entry.status === "added") return `Only in ${sideTitle("b")}`;
  return null;
}

function statusClass(status: DiffEntry["status"]): string {
  switch (status) {
    case "shifted":
      return "bg-blue-50 dark:bg-blue-900/20";
    case "changed":
      return "bg-amber-50 dark:bg-amber-900/20";
    case "removed":
      return "bg-red-50 dark:bg-red-900/20";
    case "added":
      return "bg-green-50 dark:bg-green-900/20";
    default:
      return "";
  }
}

function statusTextClass(status: DiffEntry["status"]): string {
  switch (status) {
    case "shifted":
      return "text-blue-600 dark:text-blue-400";
    case "changed":
      return "text-amber-600 dark:text-amber-400";
    case "removed":
      return "text-red-600 dark:text-red-400";
    case "added":
      return "text-green-600 dark:text-green-400";
    default:
      return "text-fg-muted";
  }
}
</script>

<template>
  <div>
    <!-- Summary bar -->
    <div
      class="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 rounded-lg bg-surface border border-edge text-xs font-mono whitespace-nowrap mb-3"
    >
      <span class="text-fg-muted">{{ summary.same }} same</span>
      <span
        v-if="summary.shifted > 0"
        class="text-blue-600 dark:text-blue-400 font-semibold"
        :title="`${summary.shifted} mappings paired with bounded same-line shift on both axes`"
      >
        {{ summary.shifted }} shifted
      </span>
      <span class="text-amber-600 dark:text-amber-400 font-semibold">
        {{ summary.changed }} changed
      </span>
      <span class="text-red-600 dark:text-red-400 font-semibold">
        {{ summary.removed }} removed
      </span>
      <span class="text-green-600 dark:text-green-400 font-semibold">
        {{ summary.added }} added
      </span>
      <span class="ml-auto flex items-center gap-3">
        <!-- "Ignore source filename" lives on the CompareView header now so
             it applies globally (Code panes & Lookup delta consume it too).
             Only the table-local "Show identical" toggle stays here. -->
        <label class="flex items-center gap-1.5 cursor-pointer text-fg-muted">
          <input v-model="showSame" type="checkbox" class="rounded" />
          Show identical
        </label>
      </span>
    </div>

    <!-- Empty state -->
    <div
      v-if="filteredEntries.length === 0 && !showSame"
      class="text-center py-8 text-fg-muted text-sm"
    >
      <template v-if="ignoreSourceName && summary.same > 0">
        No differences found after ignoring source filenames.
      </template>
      <template v-else> No differences found. Source maps are identical. </template>
    </div>

    <!-- Diff cards -->
    <div class="space-y-1">
      <div v-for="entry in filteredEntries" :key="entryIds.get(entry)">
        <!-- Entry row -->
        <div
          class="flex items-start gap-2 px-3 py-1.5 rounded-lg border border-edge text-xs font-mono cursor-pointer"
          :class="[
            statusClass(entry.status),
            expandedEntry === entry ? 'rounded-b-none' : '',
            collapsedStatusLabel(entry) ? 'max-sm:flex-wrap' : '',
          ]"
          @click="toggleExpand(entry)"
        >
          <!-- Status -->
          <div
            class="mt-0.5 shrink-0 flex items-center gap-1.5"
            :class="{ 'max-sm:w-full': collapsedStatusLabel(entry) }"
          >
            <span class="font-bold w-4 text-center" :class="statusTextClass(entry.status)">
              {{ statusIcon(entry.status) }}
            </span>
            <span
              v-if="collapsedStatusLabel(entry)"
              class="rounded-full border border-edge px-1.5 py-0.5 text-[10px] font-sans uppercase tracking-wide text-fg-muted"
            >
              {{ collapsedStatusLabel(entry) }}
            </span>
          </div>

          <!-- Original -->
          <div class="flex-1 min-w-0 mt-0.5">
            <template v-if="entry.status === 'changed'">
              <div v-if="isOnlySourceNameChanged(entry)" class="flex items-center gap-1.5 min-w-0">
                <span class="text-fg-muted">{{ origPos(entry, "a") }}</span>
                <code class="text-fg-dim truncate">{{ origCode(entry, "a") }}</code>
                <span
                  class="shrink-0 inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-sans text-amber-700 dark:text-amber-300"
                >
                  {{ originalSourceName(entry, "a") }} → {{ originalSourceName(entry, "b") }}
                </span>
              </div>
              <div v-else-if="isOriginalChanged(entry)" class="space-y-0.5">
                <div class="flex items-center gap-1.5">
                  <span class="text-red-500 font-semibold shrink-0">{{ sideTitle("a") }}</span>
                  <span
                    v-if="shouldShowSourceName(entry)"
                    class="text-fg-muted text-[10px] shrink-0"
                  >
                    {{ originalSourceName(entry, "a") }}
                  </span>
                  <span class="text-fg-muted">{{ origPos(entry, "a") }}</span>
                  <code class="text-red-500 truncate">
                    <PointSnippetView
                      :snippet="originalDiffSnippet(entry, 'a')"
                      tone="red"
                      line-through
                    />
                  </code>
                </div>
                <div class="flex items-center gap-1.5">
                  <span class="text-green-600 dark:text-green-400 font-semibold shrink-0">{{
                    sideTitle("b")
                  }}</span>
                  <span
                    v-if="shouldShowSourceName(entry)"
                    class="text-fg-muted text-[10px] shrink-0"
                  >
                    {{ originalSourceName(entry, "b") }}
                  </span>
                  <span class="text-fg-muted">{{ origPos(entry, "b") }}</span>
                  <code class="text-green-600 dark:text-green-400 truncate">
                    <PointSnippetView :snippet="originalDiffSnippet(entry, 'b')" tone="green" />
                  </code>
                </div>
              </div>
              <div v-else class="flex items-center gap-1.5">
                <span class="text-fg-muted">{{ origPos(entry, "a") }}</span>
                <code class="text-fg-dim truncate">{{ origCode(entry, "a") }}</code>
                <span class="text-fg-muted shrink-0">(same original target)</span>
              </div>
            </template>
            <template v-else-if="entry.status === 'removed'">
              <div class="flex items-center gap-1.5">
                <span class="text-fg-muted">{{ origPos(entry, "a") }}</span>
                <code class="text-red-500 truncate">
                  <PointSnippetView :snippet="originalDiffSnippet(entry, 'a')" tone="red" />
                </code>
              </div>
            </template>
            <template v-else-if="entry.status === 'added'">
              <div class="flex items-center gap-1.5">
                <span class="text-fg-muted">{{ origPos(entry, "b") }}</span>
                <code class="text-green-600 dark:text-green-400 truncate">
                  <PointSnippetView :snippet="originalDiffSnippet(entry, 'b')" tone="green" />
                </code>
              </div>
            </template>
            <template v-else>
              <div class="flex items-center gap-1.5">
                <span class="text-fg-muted">{{ origPos(entry, "a") }}</span>
                <code class="text-fg-muted truncate">{{ origCode(entry, "a") }}</code>
              </div>
            </template>
            <div
              v-if="isGeneratedEndChanged(entry)"
              class="mt-0.5 flex items-center gap-1.5 text-[10px] font-sans"
            >
              <span class="text-fg-muted shrink-0">Generated range ends</span>
              <span
                class="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-amber-700 dark:text-amber-300"
              >
                {{ generatedEndLabel(entry, "a") }} → {{ generatedEndLabel(entry, "b") }}
              </span>
            </div>
          </div>

          <span class="text-fg-muted shrink-0 mt-0.5">→</span>

          <!-- Generated position -->
          <div
            class="text-fg-muted shrink-0 mt-0.5"
            :class="isGeneratedChanged(entry) ? 'min-w-16' : 'w-16'"
          >
            <template v-if="isGeneratedChanged(entry)">
              <div class="flex items-center gap-1">
                <span class="text-red-500 font-semibold">{{ sideTitle("a") }}</span>
                <span>{{ generatedPos(entry, "a") }}</span>
              </div>
              <div class="flex items-center gap-1">
                <span class="text-green-600 dark:text-green-400 font-semibold">{{
                  sideTitle("b")
                }}</span>
                <span>{{ generatedPos(entry, "b") }}</span>
              </div>
            </template>
            <template v-else>
              {{
                entry.a
                  ? formatPos(entry.a.generatedLine, entry.a.generatedColumn)
                  : entry.b
                    ? formatPos(entry.b.generatedLine, entry.b.generatedColumn)
                    : ""
              }}
            </template>
          </div>

          <!-- Generated code snippet -->
          <div class="max-w-56 mt-0.5 min-w-0">
            <template v-if="isGeneratedChanged(entry)">
              <div class="flex items-center gap-1.5 min-w-0">
                <code class="text-red-500 truncate">
                  <PointSnippetView :snippet="generatedDiffSnippet(entry, 'a')" tone="red" />
                </code>
              </div>
              <div class="flex items-center gap-1.5 min-w-0">
                <code class="text-green-600 dark:text-green-400 truncate">
                  <PointSnippetView :snippet="generatedDiffSnippet(entry, 'b')" tone="green" />
                </code>
              </div>
            </template>
            <template v-else-if="entry.status === 'removed'">
              <code class="text-red-500 truncate block">
                <PointSnippetView :snippet="generatedDiffSnippet(entry, 'a')" tone="red" />
              </code>
            </template>
            <template v-else-if="entry.status === 'added'">
              <code class="text-green-600 dark:text-green-400 truncate block">
                <PointSnippetView :snippet="generatedDiffSnippet(entry, 'b')" tone="green" />
              </code>
            </template>
            <template v-else>
              <code class="text-fg-dim truncate block">
                {{ genSnippet(entry, entry.a ? "a" : "b") }}
              </code>
            </template>
          </div>

          <!-- Expand indicator -->
          <span class="text-fg-muted shrink-0 mt-0.5">{{
            expandedEntry === entry ? "▾" : "▸"
          }}</span>
        </div>

        <!-- Expanded code preview -->
        <div
          v-if="expandedEntry === entry"
          class="border border-t-0 border-edge rounded-b-lg bg-panel overflow-hidden"
        >
          <template v-if="isDisappearedEntry(entry)">
            <div class="border-b border-edge bg-muted/40 px-3 py-2">
              <div class="text-sm font-semibold text-fg">
                This mapping occurrence exists in {{ sideTitle(mappedSide(entry)) }} but not in
                {{ sideTitle(missingSide(entry)) }}.
              </div>
              <div class="mt-0.5 text-xs text-fg-muted">
                {{ disappearedMissingSummary(entry) }}
              </div>
            </div>

            <div class="grid gap-3 p-3 xl:grid-cols-2">
              <section class="overflow-hidden rounded-lg border border-edge bg-panel">
                <div class="border-b border-edge bg-muted/60 px-3 py-2">
                  <div class="text-xs font-semibold text-fg">
                    {{ disappearedMappingTitle(entry) }}
                  </div>
                  <div class="mt-1 text-[11px] text-fg-muted">
                    Original {{ origPos(entry, mappedSide(entry)) }} → Generated
                    {{ generatedPos(entry, mappedSide(entry)) }}
                  </div>
                </div>

                <div
                  class="px-2 py-1 text-xs font-semibold text-fg-muted bg-muted border-b border-edge"
                >
                  {{ previewSectionTitle(entry, mappedSide(entry), "orig") }}
                </div>
                <div
                  v-if="getContextLines(entry, mappedSide(entry), 'orig').length === 0"
                  class="px-3 py-6 text-center text-xs font-mono text-fg-muted"
                >
                  {{ previewEmptyText("orig", mappedSide(entry)) }}
                </div>
                <pre v-else class="text-xs font-mono p-2 overflow-x-auto"><template
                    v-for="line in getContextLines(entry, mappedSide(entry), 'orig')"
                    :key="'mapped-orig-' + line.lineNum"
                  ><span
                      :class="previewLineClass(entry, mappedSide(entry), line)"
                    ><span class="inline-block w-8 text-right pr-2 text-fg-muted select-none">{{ line.lineNum }}</span><template v-if="previewPointParts(entry, mappedSide(entry), 'orig', line)"
                      ><span>{{ previewPointParts(entry, mappedSide(entry), "orig", line)!.before }}</span><span :class="previewPointClass(entry, mappedSide(entry))">{{ previewPointParts(entry, mappedSide(entry), "orig", line)!.point }}</span><span>{{ previewPointParts(entry, mappedSide(entry), "orig", line)!.after }}</span></template
                    ><template v-else>{{ line.text }}</template>
</span><span
                      v-if="previewMarkerText(entry, mappedSide(entry), 'orig', line)"
                      class="block"
                    ><span class="inline-block w-8 text-right pr-2 text-fg-muted select-none"> </span><span class="inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-sans tracking-wide" :class="markerChipClass(entry, mappedSide(entry))">{{ previewMarkerText(entry, mappedSide(entry), "orig", line) }}</span>
</span></template></pre>

                <div
                  class="px-2 py-1 text-xs font-semibold text-fg-muted bg-muted border-y border-edge"
                >
                  {{ previewSectionTitle(entry, mappedSide(entry), "gen") }}
                </div>
                <div
                  v-if="getContextLines(entry, mappedSide(entry), 'gen').length === 0"
                  class="px-3 py-6 text-center text-xs font-mono text-fg-muted"
                >
                  {{ previewEmptyText("gen", mappedSide(entry)) }}
                </div>
                <pre v-else class="text-xs font-mono p-2 overflow-x-auto"><template
                    v-for="line in getContextLines(entry, mappedSide(entry), 'gen')"
                    :key="'mapped-gen-' + line.lineNum"
                  ><span
                      :class="previewLineClass(entry, mappedSide(entry), line)"
                    ><span class="inline-block w-8 text-right pr-2 text-fg-muted select-none">{{ line.lineNum }}</span><template v-if="previewPointParts(entry, mappedSide(entry), 'gen', line)"
                      ><span v-html="renderPreviewText(previewPointParts(entry, mappedSide(entry), 'gen', line)!.before)"></span><span :class="previewPointClass(entry, mappedSide(entry))">{{ previewPointParts(entry, mappedSide(entry), "gen", line)!.point }}</span><span v-if="previewPointParts(entry, mappedSide(entry), 'gen', line)!.unmapped" class="preview-unmapped" title="Unmapped: no original position" v-html="renderPreviewText(previewPointParts(entry, mappedSide(entry), 'gen', line)!.unmapped)"></span><span v-html="renderPreviewText(previewPointParts(entry, mappedSide(entry), 'gen', line)!.after)"></span></template
                    ><template v-else><span v-html="renderPreviewText(contextLineText(entry, mappedSide(entry), 'gen', line))"></span></template>
</span><span
                      v-if="previewMarkerText(entry, mappedSide(entry), 'gen', line)"
                      class="block"
                    ><span class="inline-block w-8 text-right pr-2 text-fg-muted select-none"> </span><span class="inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-sans tracking-wide" :class="markerChipClass(entry, mappedSide(entry))">{{ previewMarkerText(entry, mappedSide(entry), "gen", line) }}</span>
</span></template></pre>
              </section>

              <section class="overflow-hidden rounded-lg border border-dashed border-edge bg-panel">
                <div class="border-b border-edge bg-muted/40 px-3 py-2">
                  <div class="text-xs font-semibold text-fg">
                    {{ disappearedContextTitle(entry) }}
                  </div>
                  <div class="mt-1 text-[11px] text-fg-muted">
                    {{ disappearedMissingSummary(entry) }}
                  </div>
                </div>

                <div
                  class="px-2 py-1 text-xs font-semibold text-fg-muted bg-muted border-b border-edge"
                >
                  {{ previewSectionTitle(entry, missingSide(entry), "orig") }}
                </div>
                <div
                  v-if="getContextLines(entry, missingSide(entry), 'orig').length === 0"
                  class="px-3 py-6 text-center text-xs font-mono text-fg-muted"
                >
                  {{ previewEmptyText("orig", missingSide(entry)) }}
                </div>
                <pre v-else class="text-xs font-mono p-2 overflow-x-auto"><template
                    v-for="line in getContextLines(entry, missingSide(entry), 'orig')"
                    :key="'missing-orig-' + line.lineNum"
                  ><span
                      :class="previewLineClass(entry, missingSide(entry), line)"
                    ><span class="inline-block w-8 text-right pr-2 text-fg-muted select-none">{{ line.lineNum }}</span><template v-if="previewPointParts(entry, missingSide(entry), 'orig', line)"
                      ><span>{{ previewPointParts(entry, missingSide(entry), "orig", line)!.before }}</span><span :class="previewPointClass(entry, missingSide(entry))">{{ previewPointParts(entry, missingSide(entry), "orig", line)!.point }}</span><span>{{ previewPointParts(entry, missingSide(entry), "orig", line)!.after }}</span></template
                    ><template v-else>{{ line.text }}</template>
</span><span
                      v-if="previewMarkerText(entry, missingSide(entry), 'orig', line)"
                      class="block"
                    ><span class="inline-block w-8 text-right pr-2 text-fg-muted select-none"> </span><span class="inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-sans tracking-wide" :class="markerChipClass(entry, missingSide(entry))">{{ previewMarkerText(entry, missingSide(entry), "orig", line) }}</span>
</span></template></pre>

                <div
                  class="px-2 py-1 text-xs font-semibold text-fg-muted bg-muted border-y border-edge"
                >
                  {{ previewSectionTitle(entry, missingSide(entry), "gen") }}
                </div>
                <div
                  v-if="getContextLines(entry, missingSide(entry), 'gen').length === 0"
                  class="px-3 py-6 text-center text-xs font-mono text-fg-muted"
                >
                  {{ previewEmptyText("gen", missingSide(entry)) }}
                </div>
                <pre v-else class="text-xs font-mono p-2 overflow-x-auto"><template
                    v-for="line in getContextLines(entry, missingSide(entry), 'gen')"
                    :key="'missing-gen-' + line.lineNum"
                  ><span
                      :class="previewLineClass(entry, missingSide(entry), line)"
                    ><span class="inline-block w-8 text-right pr-2 text-fg-muted select-none">{{ line.lineNum }}</span><template v-if="previewPointParts(entry, missingSide(entry), 'gen', line)"
                      ><span v-html="renderPreviewText(previewPointParts(entry, missingSide(entry), 'gen', line)!.before)"></span><span :class="previewPointClass(entry, missingSide(entry))">{{ previewPointParts(entry, missingSide(entry), "gen", line)!.point }}</span><span v-if="previewPointParts(entry, missingSide(entry), 'gen', line)!.unmapped" class="preview-unmapped" title="Unmapped: no original position" v-html="renderPreviewText(previewPointParts(entry, missingSide(entry), 'gen', line)!.unmapped)"></span><span v-html="renderPreviewText(previewPointParts(entry, missingSide(entry), 'gen', line)!.after)"></span></template
                    ><template v-else><span v-html="renderPreviewText(contextLineText(entry, missingSide(entry), 'gen', line))"></span></template>
</span><span
                      v-if="previewMarkerText(entry, missingSide(entry), 'gen', line)"
                      class="block"
                    ><span class="inline-block w-8 text-right pr-2 text-fg-muted select-none"> </span><span class="inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-sans tracking-wide" :class="markerChipClass(entry, missingSide(entry))">{{ previewMarkerText(entry, missingSide(entry), "gen", line) }}</span>
</span></template></pre>
              </section>
            </div>
          </template>

          <template v-else>
            <div class="grid grid-cols-2 divide-x divide-edge">
              <div>
                <div
                  class="px-2 py-1 text-xs font-semibold text-fg-muted bg-muted border-b border-edge"
                >
                  Original ({{ sideTitle("a") }}) → {{ originalSourceName(entry, "a") }}
                </div>
                <div
                  v-if="getContextLines(entry, 'a', 'orig').length === 0"
                  class="px-3 py-6 text-center text-xs font-mono text-fg-muted"
                >
                  {{ previewEmptyText("orig", "a") }}
                </div>
                <pre v-else class="text-xs font-mono p-2 overflow-x-auto"><template
                    v-for="line in getContextLines(entry, 'a', 'orig')"
                    :key="'oa' + line.lineNum"
                  ><span
                      :class="previewLineClass(entry, 'a', line)"
                    ><span class="inline-block w-8 text-right pr-2 text-fg-muted select-none">{{ line.lineNum }}</span><template v-if="previewPointParts(entry, 'a', 'orig', line)"
                      ><span>{{ previewPointParts(entry, "a", "orig", line)!.before }}</span><span :class="previewPointClass(entry, 'a')">{{ previewPointParts(entry, "a", "orig", line)!.point }}</span><span>{{ previewPointParts(entry, "a", "orig", line)!.after }}</span></template
                    ><template v-else>{{ line.text }}</template>
</span><span
                      v-if="previewMarkerText(entry, 'a', 'orig', line)"
                      class="block"
                    ><span class="inline-block w-8 text-right pr-2 text-fg-muted select-none"> </span><span class="inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-sans tracking-wide" :class="markerChipClass(entry, 'a')">{{ previewMarkerText(entry, "a", "orig", line) }}</span>
</span></template></pre>
                <div
                  class="px-2 py-1 text-xs font-semibold text-fg-muted bg-muted border-y border-edge"
                >
                  Generated ({{ sideTitle("a") }})
                </div>
                <div
                  v-if="getContextLines(entry, 'a', 'gen').length === 0"
                  class="px-3 py-6 text-center text-xs font-mono text-fg-muted"
                >
                  {{ previewEmptyText("gen", "a") }}
                </div>
                <pre v-else class="text-xs font-mono p-2 overflow-x-auto"><template
                    v-for="line in getContextLines(entry, 'a', 'gen')"
                    :key="'ga' + line.lineNum"
                  ><span
                      :class="previewLineClass(entry, 'a', line)"
                    ><span class="inline-block w-8 text-right pr-2 text-fg-muted select-none">{{ line.lineNum }}</span><template v-if="previewPointParts(entry, 'a', 'gen', line)"
                      ><span v-html="renderPreviewText(previewPointParts(entry, 'a', 'gen', line)!.before)"></span><span :class="previewPointClass(entry, 'a')">{{ previewPointParts(entry, "a", "gen", line)!.point }}</span><span v-if="previewPointParts(entry, 'a', 'gen', line)!.unmapped" class="preview-unmapped" title="Unmapped: no original position" v-html="renderPreviewText(previewPointParts(entry, 'a', 'gen', line)!.unmapped)"></span><span v-html="renderPreviewText(previewPointParts(entry, 'a', 'gen', line)!.after)"></span></template
                    ><template v-else><span v-html="renderPreviewText(contextLineText(entry, 'a', 'gen', line))"></span></template>
</span><span
                      v-if="previewMarkerText(entry, 'a', 'gen', line)"
                      class="block"
                    ><span class="inline-block w-8 text-right pr-2 text-fg-muted select-none"> </span><span class="inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-sans tracking-wide" :class="markerChipClass(entry, 'a')">{{ previewMarkerText(entry, "a", "gen", line) }}</span>
</span></template></pre>
              </div>

              <div>
                <div
                  class="px-2 py-1 text-xs font-semibold text-fg-muted bg-muted border-b border-edge"
                >
                  Original ({{ sideTitle("b") }}) → {{ originalSourceName(entry, "b") }}
                </div>
                <div
                  v-if="getContextLines(entry, 'b', 'orig').length === 0"
                  class="px-3 py-6 text-center text-xs font-mono text-fg-muted"
                >
                  {{ previewEmptyText("orig", "b") }}
                </div>
                <pre v-else class="text-xs font-mono p-2 overflow-x-auto"><template
                    v-for="line in getContextLines(entry, 'b', 'orig')"
                    :key="'ob' + line.lineNum"
                  ><span
                      :class="previewLineClass(entry, 'b', line)"
                    ><span class="inline-block w-8 text-right pr-2 text-fg-muted select-none">{{ line.lineNum }}</span><template v-if="previewPointParts(entry, 'b', 'orig', line)"
                      ><span>{{ previewPointParts(entry, "b", "orig", line)!.before }}</span><span :class="previewPointClass(entry, 'b')">{{ previewPointParts(entry, "b", "orig", line)!.point }}</span><span>{{ previewPointParts(entry, "b", "orig", line)!.after }}</span></template
                    ><template v-else>{{ line.text }}</template>
</span><span
                      v-if="previewMarkerText(entry, 'b', 'orig', line)"
                      class="block"
                    ><span class="inline-block w-8 text-right pr-2 text-fg-muted select-none"> </span><span class="inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-sans tracking-wide" :class="markerChipClass(entry, 'b')">{{ previewMarkerText(entry, "b", "orig", line) }}</span>
</span></template></pre>
                <div
                  class="px-2 py-1 text-xs font-semibold text-fg-muted bg-muted border-y border-edge"
                >
                  Generated ({{ sideTitle("b") }})
                </div>
                <div
                  v-if="getContextLines(entry, 'b', 'gen').length === 0"
                  class="px-3 py-6 text-center text-xs font-mono text-fg-muted"
                >
                  {{ previewEmptyText("gen", "b") }}
                </div>
                <pre v-else class="text-xs font-mono p-2 overflow-x-auto"><template
                    v-for="line in getContextLines(entry, 'b', 'gen')"
                    :key="'gb' + line.lineNum"
                  ><span
                      :class="previewLineClass(entry, 'b', line)"
                    ><span class="inline-block w-8 text-right pr-2 text-fg-muted select-none">{{ line.lineNum }}</span><template v-if="previewPointParts(entry, 'b', 'gen', line)"
                      ><span v-html="renderPreviewText(previewPointParts(entry, 'b', 'gen', line)!.before)"></span><span :class="previewPointClass(entry, 'b')">{{ previewPointParts(entry, "b", "gen", line)!.point }}</span><span v-if="previewPointParts(entry, 'b', 'gen', line)!.unmapped" class="preview-unmapped" title="Unmapped: no original position" v-html="renderPreviewText(previewPointParts(entry, 'b', 'gen', line)!.unmapped)"></span><span v-html="renderPreviewText(previewPointParts(entry, 'b', 'gen', line)!.after)"></span></template
                    ><template v-else><span v-html="renderPreviewText(contextLineText(entry, 'b', 'gen', line))"></span></template>
</span><span
                      v-if="previewMarkerText(entry, 'b', 'gen', line)"
                      class="block"
                    ><span class="inline-block w-8 text-right pr-2 text-fg-muted select-none"> </span><span class="inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-sans tracking-wide" :class="markerChipClass(entry, 'b')">{{ previewMarkerText(entry, "b", "gen", line) }}</span>
</span></template></pre>
              </div>
            </div>
          </template>
        </div>
      </div>
    </div>
  </div>
</template>

<style>
/* Non-scoped so the rules reach the spans injected by `v-html` in the
   preview panes (scoped styles can't tag runtime-inserted DOM). The
   class names are namespaced enough that bleed into other components
   isn't a concern. */
.ws-tab,
.ws-space {
  color: var(--c-text-3);
  opacity: 0.55;
}
.ws-tab {
  display: inline-block;
  min-width: 2ch;
  text-align: left;
}
.preview-unmapped {
  opacity: 0.7;
  text-decoration: underline dashed;
  text-decoration-color: var(--c-text-3);
  text-underline-offset: 3px;
}
</style>
