<script setup lang="ts">
import { computed, ref, nextTick, onMounted, onUnmounted, watch } from "vue";
import { useVirtualScroll } from "../composables/useVirtualScroll";
import { useHighlighter } from "../composables/useHighlighter";
import { useSourceMapStore } from "../stores/sourceMap";
import { clampOriginalPosition, getRenderedColumnRange } from "../core/mapper";
import {
  SEGMENT_COLOR_COUNT,
  LINE_HEIGHT,
  LINE_NUMBER_WIDTH,
  FALLBACK_CHAR_WIDTH,
} from "../constants";
import { useTheme } from "../composables/useTheme";
import IconCopy from "~icons/carbon/copy";
import IconCheckmark from "~icons/carbon/checkmark";
import type { MappingSegment } from "../core/types";
import type {
  HighlightedToken,
  SupportedShikiTheme,
  WhitespaceKind,
} from "../composables/useHighlighter";

const copied = ref(false);

function copyCode() {
  navigator.clipboard.writeText(props.code).then(() => {
    copied.value = true;
    setTimeout(() => {
      copied.value = false;
    }, 2000);
  });
}

const props = defineProps<{
  code: string;
  filename: string;
  side: "original" | "generated";
  searchQuery?: string;
  focusPosition?: { line: number; column: number } | null;
  /**
   * Optional per-line marker. When set, lines whose 0-based index appears
   * in the map render a colored dot in the line-number gutter. Used by the
   * compare page's Code panes to surface which lines carry mapping-diff
   * entries (without disturbing the syntax highlighting or segment colors).
   */
  lineStatuses?: Map<number, "shifted" | "changed" | "removed" | "added">;
}>();

const emit = defineEmits<{
  segmentClick: [segment: MappingSegment];
}>();

const store = useSourceMapStore();
const { resolvedTheme } = useTheme();
const { tokenizeLines, detectLanguage, init, loading: highlighterLoading } = useHighlighter();

const containerRef = ref<HTMLElement | null>(null);
const containerHeight = ref(400);
const emptyStateMessage = computed(() => {
  if (!store.parsedData || props.side !== "generated" || props.code.length > 0) return null;
  return {
    title: "No generated code to display",
    detail:
      "This looks like a standalone source map. Load the built file too to inspect emitted output.",
  };
});

const lines = computed(() => props.code.split("\n"));
const totalLines = computed(() => lines.value.length);

const {
  scrollTop: virtualScrollTop,
  startLine,
  endLine,
  offsetY,
  totalHeight,
  onScroll: onVirtualScrollRaw,
} = useVirtualScroll(totalLines, containerHeight);

function onVirtualScroll(e: Event) {
  onVirtualScrollRaw(e);
  positionCache.clear();
}

const detectedLanguage = computed(() => detectLanguage(props.filename));
const activeThemeName = computed<SupportedShikiTheme>(() =>
  resolvedTheme.value === "dark" ? "github-dark" : "github-light",
);

watch(
  [detectedLanguage, activeThemeName],
  ([lang, theme]) => {
    void init({ langs: [lang], themes: [theme] });
  },
  { immediate: true },
);

const allTokens = computed<HighlightedToken[][]>(() => {
  if (!props.code) return [];
  void highlighterLoading.value; // re-tokenize after async language loads finish
  void resolvedTheme.value; // explicit dependency — re-tokenize on theme change
  return tokenizeLines(props.code, detectedLanguage.value);
});

/**
 * For the original side, maps each segment to its clamped line/column.
 * Segments with out-of-bounds originalLine/originalColumn are clamped
 * to the nearest valid position (Chrome DevTools behavior).
 */
const clampedPositionCache = computed(() => {
  const cache = new Map<MappingSegment, { line: number; column: number }>();
  if (props.side !== "original") return cache;

  const sourceSegs = store.inverseMappingIndex.get(store.activeSourceIndex);
  if (!sourceSegs) return cache;

  const sourceLines = lines.value;
  for (const seg of sourceSegs) {
    const clamped = clampOriginalPosition(seg.originalLine, seg.originalColumn, sourceLines);
    cache.set(seg, clamped);
  }
  return cache;
});

const lineSegmentsMap = computed(() => {
  const map = new Map<number, MappingSegment[]>();

  if (props.side === "generated") {
    for (const seg of store.mappingIndex) {
      if (!map.has(seg.generatedLine)) {
        map.set(seg.generatedLine, []);
      }
      map.get(seg.generatedLine)!.push(seg);
    }
  } else {
    const sourceSegs = store.inverseMappingIndex.get(store.activeSourceIndex);
    if (sourceSegs) {
      for (const seg of sourceSegs) {
        const clamped = clampedPositionCache.value.get(seg);
        const line = clamped ? clamped.line : seg.originalLine;
        if (!map.has(line)) {
          map.set(line, []);
        }
        map.get(line)!.push(seg);
      }
    }
  }

  return map;
});

function getSegmentColorIndex(segment: MappingSegment): number {
  return (segment.generatedLine * 7 + segment.generatedColumn) % SEGMENT_COLOR_COUNT;
}

function isSegmentHovered(segment: MappingSegment): boolean {
  return segment === store.hoveredSegment;
}

interface RenderSpan {
  text: string;
  textColor: string | undefined;
  colorIndex: number | null;
  segment: MappingSegment | null;
  isBad: boolean;
  whitespaceKind: WhitespaceKind | null;
}

const SEGMENT_HOVER_HIT_SLOP_X = 4;
const SEGMENT_HOVER_HIT_SLOP_Y = 2;

const searchMatchLines = computed(() => {
  const set = new Set<number>();
  const q = props.searchQuery;
  if (!q) return set;
  const lower = q.toLowerCase();
  lines.value.forEach((line, idx) => {
    if (line.toLowerCase().includes(lower)) {
      set.add(idx);
    }
  });
  return set;
});

const visibleLineSpans = computed<RenderSpan[][]>(() => {
  const result: RenderSpan[][] = [];

  for (let lineIdx = startLine.value; lineIdx < endLine.value; lineIdx++) {
    const lineText = lines.value[lineIdx];
    if (!lineText) {
      result.push([]);
      continue;
    }

    const shikiTokens = allTokens.value[lineIdx] ?? [];
    const mappingsOnLine = lineSegmentsMap.value.get(lineIdx);

    if (!mappingsOnLine || mappingsOnLine.length === 0) {
      if (shikiTokens.length > 0) {
        result.push(
          shikiTokens.map((t) => ({
            text: t.content,
            textColor: t.color,
            colorIndex: null,
            segment: null,
            isBad: false,
            whitespaceKind: t.whitespaceKind,
          })),
        );
      } else {
        result.push([
          {
            text: lineText,
            textColor: undefined,
            colorIndex: null,
            segment: null,
            isBad: false,
            whitespaceKind: null,
          },
        ]);
      }
      continue;
    }

    const mappingColumns =
      props.side === "generated"
        ? mappingsOnLine.map((seg) => seg.generatedColumn)
        : mappingsOnLine.map(
            (seg) => clampedPositionCache.value.get(seg)?.column ?? seg.originalColumn,
          );

    // Build per-character mapping assignment
    const charMapping: (MappingSegment | null)[] = Array.from<MappingSegment | null>(
      { length: lineText.length },
      () => null,
    );

    for (let i = 0; i < mappingsOnLine.length; i++) {
      const seg = mappingsOnLine[i];
      const { start: startCol, end: endCol } = getRenderedColumnRange(mappingColumns, i, lineText, {
        skipIndent: props.side === "generated",
        endColumn: props.side === "generated" ? seg.generatedEndColumn : undefined,
      });

      for (let c = startCol; c < endCol && c < lineText.length; c++) {
        charMapping[c] = seg;
      }
    }

    // Merge Shiki tokens with mapping boundaries
    const spans: RenderSpan[] = [];
    let col = 0;

    if (shikiTokens.length > 0) {
      for (const token of shikiTokens) {
        const tokenEnd = col + token.content.length;
        let pos = col;
        while (pos < tokenEnd) {
          const currentSeg = charMapping[pos];
          let segEnd = pos + 1;
          while (segEnd < tokenEnd && charMapping[segEnd] === currentSeg) {
            segEnd++;
          }
          spans.push({
            text: lineText.slice(pos, segEnd),
            textColor: token.color,
            colorIndex: currentSeg ? getSegmentColorIndex(currentSeg) : null,
            segment: currentSeg,
            isBad: currentSeg ? store.badSegmentSet.has(currentSeg) : false,
            whitespaceKind: token.whitespaceKind,
          });
          pos = segEnd;
        }
        col = tokenEnd;
      }
    } else {
      // Fallback: no Shiki tokens
      let pos = 0;
      while (pos < lineText.length) {
        const currentSeg = charMapping[pos];
        let segEnd = pos + 1;
        while (segEnd < lineText.length && charMapping[segEnd] === currentSeg) {
          segEnd++;
        }
        spans.push({
          text: lineText.slice(pos, segEnd),
          textColor: undefined,
          colorIndex: currentSeg ? getSegmentColorIndex(currentSeg) : null,
          segment: currentSeg,
          isBad: currentSeg ? store.badSegmentSet.has(currentSeg) : false,
          whitespaceKind: null,
        });
        pos = segEnd;
      }
    }

    result.push(spans);
  }

  return result;
});

function getLineSpans(visibleIdx: number): RenderSpan[] {
  return visibleLineSpans.value[visibleIdx] ?? [];
}

function getSpanStyle(span: RenderSpan): Record<string, string> | undefined {
  if (!span.segment) return undefined;
  if (isSegmentHovered(span.segment)) {
    // A segment often spans multiple Shiki tokens, each rendered as its own
    // <span>. A 4-sided ring on each one would produce internal vertical
    // boundaries between adjacent tokens of the same segment. Use a bottom
    // underline instead — adjacent spans join into one continuous line.
    return {
      backgroundColor: "var(--seg-hover)",
      boxShadow: "inset 0 -2px 0 var(--seg-hover-ring)",
    };
  }
  if (span.colorIndex === null) return undefined;
  return { backgroundColor: `var(--seg-${span.colorIndex})` };
}

function handleSegmentHover(segment: MappingSegment | null) {
  store.setHoveredSegment(segment);
}

function distanceOutsideRect(
  clientX: number,
  clientY: number,
  rect: DOMRect,
): { dx: number; dy: number } {
  const dx = clientX < rect.left ? rect.left - clientX : Math.max(0, clientX - rect.right);
  const dy = clientY < rect.top ? rect.top - clientY : Math.max(0, clientY - rect.bottom);
  return { dx, dy };
}

function handleLineMouseMove(visibleIdx: number, event: MouseEvent) {
  const lineEl = event.currentTarget as HTMLElement | null;
  if (!lineEl) return;

  const spans = getLineSpans(visibleIdx);
  const directSpanEl =
    event.target instanceof HTMLElement
      ? event.target.closest<HTMLElement>("[data-code-span]")
      : null;
  if (directSpanEl && lineEl.contains(directSpanEl)) {
    const directIndex = Number(directSpanEl.dataset.spanIndex);
    const directSpan = Number.isInteger(directIndex) ? spans[directIndex] : undefined;
    const directSegment = directSpan?.segment ?? null;
    if (directSegment) {
      if (store.hoveredSegment !== directSegment) {
        handleSegmentHover(directSegment);
      }
      return;
    }
    // Unmapped code is a real answer, not a near miss: snapping it to an
    // adjacent mapping would report a position the source map leaves unmapped.
    if (directSpan && directSpan.whitespaceKind === null && directSpan.text.trim() !== "") {
      if (store.hoveredSegment !== null) handleSegmentHover(null);
      return;
    }
  }

  const spanEls = lineEl.querySelectorAll<HTMLElement>("[data-code-span][data-mapped]");
  let bestSegment: MappingSegment | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (const spanEl of spanEls) {
    const spanIndex = Number(spanEl.dataset.spanIndex);
    if (!Number.isInteger(spanIndex)) continue;
    const segment = spans[spanIndex]?.segment;
    if (!segment) continue;

    const { dx, dy } = distanceOutsideRect(
      event.clientX,
      event.clientY,
      spanEl.getBoundingClientRect(),
    );
    if (dx > SEGMENT_HOVER_HIT_SLOP_X || dy > SEGMENT_HOVER_HIT_SLOP_Y) continue;

    const distance = dx * dx + dy * dy;
    if (distance < bestDistance) {
      bestDistance = distance;
      bestSegment = segment;
    }
  }

  if (store.hoveredSegment !== bestSegment) {
    handleSegmentHover(bestSegment);
  }
}

function handleMouseLeave() {
  store.setHoveredSegment(null);
}

function handleClick() {
  // Stop any ongoing smooth scroll on this panel
  if (containerRef.value) {
    containerRef.value.scrollTo({ top: containerRef.value.scrollTop });
  }
  if (store.hoveredSegment) {
    emit("segmentClick", store.hoveredSegment);
  }
}

function isLineVisible(line: number): boolean {
  if (!containerRef.value) return false;
  const scrollY = containerRef.value.scrollTop;
  const y = line * LINE_HEIGHT - scrollY;
  return y >= 0 && y < containerHeight.value - LINE_HEIGHT;
}

function doScrollToLine(line: number) {
  if (containerRef.value) {
    const targetScrollTop = Math.max(
      0,
      (line - Math.floor(containerHeight.value / LINE_HEIGHT / 2)) * LINE_HEIGHT,
    );
    containerRef.value.scrollTo({ top: targetScrollTop, behavior: "smooth" });
  }
}

function scrollToLineIfNeeded(line: number) {
  if (!isLineVisible(line)) {
    doScrollToLine(line);
  }
}

let resizeObserver: ResizeObserver | null = null;

// `positionCache` stores viewport-relative rects from `getBoundingClientRect`.
// Those go stale not just on this panel's internal scroll (handled in
// `onVirtualScroll`) but on ANY ancestor scroll — including the page/window
// scroll on the compare page when its content overflows the viewport.
// Without this, the `MappingConnector`'s rAF loop keeps drawing the connector
// at the pre-scroll positions because `getViewportPosition` returns cached
// values. Capture-phase listener catches scroll on any element since scroll
// events don't bubble.
function invalidatePositionCacheOnAnyScroll() {
  positionCache.clear();
}

onMounted(() => {
  if (containerRef.value) {
    resizeObserver = new ResizeObserver((entries) => {
      containerHeight.value = entries[0].contentRect.height;
      cachedCharWidth = 0; // re-measure on zoom/resize
      positionCache.clear(); // layout changes move cached viewport coordinates
    });
    resizeObserver.observe(containerRef.value);
  }
  window.addEventListener("scroll", invalidatePositionCacheOnAnyScroll, {
    capture: true,
    passive: true,
  });
});

onUnmounted(() => {
  resizeObserver?.disconnect();
  window.removeEventListener("scroll", invalidatePositionCacheOnAnyScroll, { capture: true });
});

// Position cache — cleared on scroll to avoid stale values in the rAF loop
const positionCache = new Map<string, { x: number; y: number; top: number; height: number }>();

function getViewportPosition(
  line: number,
  column: number,
): { x: number; y: number; top: number; height: number } | null {
  if (!containerRef.value) return null;

  const key = `${line}:${column}`;
  const cached = positionCache.get(key);
  if (cached) return cached;

  const lineEl = containerRef.value.querySelector(`[data-line="${line}"]`) as HTMLElement | null;
  if (!lineEl) return null;

  const lineRect = lineEl.getBoundingClientRect();

  // Walk text nodes to find exact pixel position (handles tabs correctly)
  const codeSpans = lineEl.querySelectorAll("span.whitespace-pre > span");
  let remaining = column;
  for (const span of codeSpans) {
    const textNode = span.firstChild;
    if (!textNode || textNode.nodeType !== Node.TEXT_NODE) continue;
    const len = textNode.textContent!.length;
    if (remaining <= len) {
      const range = document.createRange();
      range.setStart(textNode, remaining);
      range.setEnd(textNode, Math.min(remaining + 1, len));
      const r = range.getBoundingClientRect();
      const result = { x: r.left, y: lineRect.bottom, top: lineRect.top, height: lineRect.height };
      positionCache.set(key, result);
      return result;
    }
    remaining -= len;
  }

  // Fallback: simple charWidth calculation
  const charWidth = getCharWidth();
  const x = LINE_NUMBER_WIDTH + column * charWidth;
  const result = {
    x: lineRect.left + x,
    y: lineRect.bottom,
    top: lineRect.top,
    height: lineRect.height,
  };
  positionCache.set(key, result);
  return result;
}

let cachedCharWidth = 0;
function getCharWidth(): number {
  if (cachedCharWidth > 0) return cachedCharWidth;
  if (!containerRef.value) return FALLBACK_CHAR_WIDTH;
  const span = document.createElement("span");
  span.style.font = getComputedStyle(containerRef.value).font;
  span.style.visibility = "hidden";
  span.style.position = "absolute";
  span.textContent = "X";
  document.body.appendChild(span);
  cachedCharWidth = span.getBoundingClientRect().width;
  document.body.removeChild(span);
  return cachedCharWidth || FALLBACK_CHAR_WIDTH;
}

const focusMarkerStyle = ref<Record<string, string> | null>(null);

async function updateFocusMarker() {
  await nextTick();
  const focus = props.focusPosition;
  const container = containerRef.value;
  positionCache.clear();
  const position = focus && container ? getViewportPosition(focus.line, focus.column) : null;
  focusMarkerStyle.value =
    position && container
      ? {
          left: `${position.x - container.getBoundingClientRect().left + container.scrollLeft}px`,
          top: `${focus!.line * LINE_HEIGHT}px`,
          height: `${LINE_HEIGHT}px`,
        }
      : null;
}

watch([() => props.focusPosition, visibleLineSpans, containerHeight], updateFocusMarker, {
  flush: "post",
});
onMounted(updateFocusMarker);

async function scrollToPosition(line: number, column: number) {
  const container = containerRef.value;
  if (!container || line < 0 || line >= lines.value.length) return;
  // Update the virtual window immediately so positions on distant lines can
  // be measured before centering horizontally (including tabs and Unicode).
  container.scrollTop = Math.max(
    0,
    (line - Math.floor(containerHeight.value / LINE_HEIGHT / 2)) * LINE_HEIGHT,
  );
  virtualScrollTop.value = container.scrollTop;
  positionCache.clear();
  await nextTick();
  const position = getViewportPosition(line, column);
  if (position) {
    container.scrollLeft = Math.max(
      0,
      container.scrollLeft +
        position.x -
        container.getBoundingClientRect().left -
        container.clientWidth / 2,
    );
  }
  positionCache.clear();
  await updateFocusMarker();
}

defineExpose({
  scrollToPosition,
  scrollToLine: doScrollToLine,
  scrollToLineIfNeeded,
  getViewportPosition,
  getCharWidth,
  containerRef,
});
</script>

<template>
  <div
    ref="containerRef"
    class="group relative h-full overflow-auto font-mono text-sm bg-panel text-fg"
    @scroll="onVirtualScroll"
    @mouseleave="handleMouseLeave"
    @click="handleClick"
  >
    <div
      v-if="emptyStateMessage"
      class="flex h-full items-center justify-center px-8 text-center text-sm"
    >
      <div class="max-w-md space-y-2">
        <p class="font-medium text-fg">{{ emptyStateMessage.title }}</p>
        <p class="text-fg-muted">{{ emptyStateMessage.detail }}</p>
      </div>
    </div>
    <template v-else>
      <button
        class="absolute top-2 right-4 z-10 p-1.5 rounded bg-muted hover:bg-emphasis text-fg-muted hover:text-fg transition opacity-0 group-hover:opacity-100"
        title="Copy code"
        @click.stop="copyCode"
      >
        <IconCheckmark v-if="copied" class="w-4 h-4 text-green-500" />
        <IconCopy v-else class="w-4 h-4" />
      </button>
      <div
        v-if="focusPosition && focusMarkerStyle"
        data-lookup-position
        role="img"
        :aria-label="`Lookup position ${focusPosition.line + 1}:${focusPosition.column}`"
        class="absolute z-10 pointer-events-none border-l-2 border-blue-500 bg-blue-500/15 w-2"
        :style="focusMarkerStyle"
      />
      <div :style="{ height: `${totalHeight}px`, position: 'relative' }">
        <div :style="{ transform: `translateY(${offsetY}px)` }">
          <div
            v-for="(_line, i) in endLine - startLine"
            :key="startLine + i"
            :data-line="startLine + i"
            class="flex items-center"
            :style="{ height: `${LINE_HEIGHT}px`, lineHeight: `${LINE_HEIGHT}px` }"
            :class="[searchMatchLines.has(startLine + i) ? 'search-match-line' : '']"
            @mousemove="handleLineMouseMove(i, $event)"
          >
            <!-- Optional gutter marker for diff-status (used by compare page) -->
            <span
              v-if="props.lineStatuses?.has(startLine + i)"
              class="inline-block w-1.5 h-1.5 rounded-full mx-1 shrink-0"
              :class="{
                'bg-blue-500': props.lineStatuses.get(startLine + i) === 'shifted',
                'bg-amber-500': props.lineStatuses.get(startLine + i) === 'changed',
                'bg-green-500': props.lineStatuses.get(startLine + i) === 'added',
                'bg-red-500': props.lineStatuses.get(startLine + i) === 'removed',
              }"
              :title="`mapping diff: ${props.lineStatuses.get(startLine + i)}`"
            />
            <span v-else class="inline-block w-1.5 h-1.5 mx-1 shrink-0" aria-hidden="true" />
            <!-- Line number -->
            <span
              class="inline-block w-10 text-right pr-3 text-fg-muted select-none shrink-0 text-xs"
            >
              {{ startLine + i + 1 }}
            </span>
            <!-- Code with syntax highlighting + mapping segment colors -->
            <span class="flex-1 whitespace-pre">
              <span
                v-for="(span, j) in getLineSpans(i)"
                :key="j"
                data-code-span
                :data-span-index="j"
                :data-mapped="span.segment !== null || undefined"
                :style="{
                  color: span.textColor,
                  ...getSpanStyle(span),
                }"
                :class="{
                  'cursor-pointer rounded-sm': span.segment !== null,
                  'unmapped-original':
                    !highlighterLoading && span.segment === null && side === 'original',
                  'unmapped-generated':
                    !highlighterLoading && span.segment === null && side === 'generated',
                  'bad-mapping': span.isBad,
                  'explicit-whitespace': span.whitespaceKind !== null,
                  'explicit-space': span.whitespaceKind === 'space',
                  'explicit-tab': span.whitespaceKind === 'tab',
                }"
                @mouseenter="handleSegmentHover(span.segment)"
                >{{ span.text }}</span
              >
            </span>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.whitespace-pre {
  tab-size: 2;
}

.explicit-whitespace {
  position: relative;
  display: inline-block;
  vertical-align: baseline;
  color: transparent !important;
}

.explicit-whitespace::before {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  user-select: none;
  pointer-events: none;
  opacity: 0.8;
  color: #64748b;
  font-size: 0.9em;
  line-height: 1;
}

.explicit-space::before {
  content: "·";
}

.explicit-tab::before {
  content: "⇥";
}

.unmapped-original {
  opacity: 0.35;
  transition: opacity 0.3s ease-in;
}

html.dark .unmapped-original {
  opacity: 0.4;
}

.unmapped-generated {
  opacity: 0.7;
  transition: opacity 0.3s ease-in;
}

.bad-mapping {
  background-image: repeating-linear-gradient(
    -45deg,
    transparent,
    transparent 2px,
    rgba(255, 0, 0, 0.15) 2px,
    rgba(255, 0, 0, 0.15) 4px
  ) !important;
}

.search-match-line {
  border-left: 3px solid #f59e0b;
  background-color: rgba(245, 158, 11, 0.08);
}

html.dark .search-match-line {
  background-color: rgba(245, 158, 11, 0.15);
}
</style>
