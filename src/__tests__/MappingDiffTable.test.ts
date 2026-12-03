import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { mount } from "@vue/test-utils";
import { nextTick } from "vue";

vi.mock("../core/diff", async () => {
  const actual = await vi.importActual<typeof import("../core/diff")>("../core/diff");
  return {
    ...actual,
    findExactMappingInSameSource: vi.fn(actual.findExactMappingInSameSource),
    findNearestMappingInSameSource: vi.fn(actual.findNearestMappingInSameSource),
  };
});

import * as diffModule from "../core/diff";
import MappingDiffTable from "../components/MappingDiffTable.vue";
import type { DiffEntry } from "../core/diff";
import type { MappingSegment } from "../core/types";

function seg(
  genLine: number,
  genCol: number,
  origLine: number,
  origCol: number,
  sourceIndex = 0,
): MappingSegment {
  return {
    generatedLine: genLine,
    generatedColumn: genCol,
    originalLine: origLine,
    originalColumn: origCol,
    sourceIndex,
    nameIndex: null,
  };
}

function mountTable(
  entries: DiffEntry[],
  overrides: Partial<{
    summary: {
      same: number;
      shifted: number;
      changed: number;
      removed: number;
      added: number;
    };
    sourcesA: string[];
    sourcesB: string[];
    genLinesA: string[];
    genLinesB: string[];
    origLinesA: string[][];
    origLinesB: string[][];
    rawMappingsA: MappingSegment[];
    rawMappingsB: MappingSegment[];
    ignoreSourceName: boolean;
  }> = {},
) {
  return mount(MappingDiffTable, {
    props: {
      entries,
      summary: { same: 0, shifted: 0, changed: 0, removed: 0, added: 0 },
      sourcesA: ["input.ts"],
      sourcesB: ["input.ts"],
      genLinesA: ["const value = 1;"],
      genLinesB: ["const value = 1;"],
      origLinesA: [["const value = 1;"]],
      origLinesB: [["const value = 1;"]],
      rawMappingsA: [],
      rawMappingsB: [],
      ignoreSourceName: false,
      ...overrides,
    },
  });
}

describe("MappingDiffTable", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("treats normalized-equivalent source names as the same original target in the UI", () => {
    const entry: DiffEntry = {
      status: "changed",
      a: seg(0, 0, 0, 0),
      b: seg(0, 6, 0, 0),
    };

    const wrapper = mountTable([entry], {
      summary: { same: 0, shifted: 0, changed: 1, removed: 0, added: 0 },
      sourcesA: ["./input.ts"],
      sourcesB: ["input.ts"],
    });

    expect(wrapper.text()).toContain("(same original target)");
    expect(wrapper.text()).not.toContain("./input.ts");
  });

  it("does not compute counterpart lookups until a disappeared entry is expanded", async () => {
    const removed: DiffEntry = {
      status: "removed",
      a: seg(0, 0, 0, 0),
      b: null,
    };

    const wrapper = mountTable([removed], {
      summary: { same: 0, shifted: 0, changed: 0, removed: 1, added: 0 },
      rawMappingsA: [removed.a!],
      rawMappingsB: [seg(0, 2, 0, 0)],
    });

    expect(diffModule.findExactMappingInSameSource).not.toHaveBeenCalled();
    expect(diffModule.findNearestMappingInSameSource).not.toHaveBeenCalled();

    await wrapper.find(".space-y-1 .cursor-pointer").trigger("click");
    await nextTick();

    expect(diffModule.findExactMappingInSameSource).toHaveBeenCalledTimes(1);
    expect(diffModule.findNearestMappingInSameSource).toHaveBeenCalledTimes(1);
  });

  it("renders a single row and a rename chip when only the source filename differs", () => {
    const entry: DiffEntry = {
      status: "changed",
      a: seg(0, 0, 0, 0),
      b: seg(0, 0, 0, 0),
    };

    const wrapper = mountTable([entry], {
      summary: { same: 0, shifted: 0, changed: 1, removed: 0, added: 0 },
      sourcesA: ["before.js"],
      sourcesB: ["after.js"],
      origLinesA: [["const value = 1;"]],
      origLinesB: [["const value = 1;"]],
    });

    const rowText = wrapper.text();
    expect(rowText).toContain("before.js → after.js");

    const rowHtml = wrapper.find(".space-y-1 .cursor-pointer").html();
    // No strikethrough A line should be rendered for case B.
    expect(rowHtml).not.toMatch(/line-through/);
  });

  it("prefixes the source filename in dual A/B rows when filename and position both differ", () => {
    const entry: DiffEntry = {
      status: "changed",
      a: seg(0, 0, 0, 0),
      b: seg(0, 0, 5, 10),
    };

    const wrapper = mountTable([entry], {
      summary: { same: 0, shifted: 0, changed: 1, removed: 0, added: 0 },
      sourcesA: ["before.js"],
      sourcesB: ["after.js"],
      origLinesA: [["const value = 1;"]],
      origLinesB: [["// 1", "// 2", "// 3", "// 4", "// 5", "          let other = 2;"]],
    });

    const dualRow = wrapper.find(".space-y-1 .cursor-pointer");
    const rowHtml = dualRow.html();

    const sourcePrefixes = dualRow.findAll("span.text-fg-muted.text-\\[10px\\]");
    expect(sourcePrefixes).toHaveLength(2);
    expect(sourcePrefixes[0].text()).toBe("before.js");
    expect(sourcePrefixes[1].text()).toBe("after.js");
    // Must be the dual A/B strikethrough view, not the case-B chip.
    expect(rowHtml).toMatch(/line-through/);
    expect(rowHtml).not.toContain("bg-amber-500/10");
  });

  it("does not prefix the source filename when sources match", () => {
    const entry: DiffEntry = {
      status: "changed",
      a: seg(0, 0, 0, 0),
      b: seg(0, 0, 1, 4),
    };

    const wrapper = mountTable([entry], {
      summary: { same: 0, shifted: 0, changed: 1, removed: 0, added: 0 },
      sourcesA: ["input.ts"],
      sourcesB: ["input.ts"],
      origLinesA: [["const value = 1;", "    let other = 2;"]],
      origLinesB: [["const value = 1;", "    let other = 2;"]],
    });

    const rowHtml = wrapper.find(".space-y-1 .cursor-pointer").html();
    expect(rowHtml).not.toContain("input.ts");
    expect(rowHtml).toMatch(/line-through/);
  });

  it("shows a changed generated range end without the paired-row fallback", () => {
    const endOnly: DiffEntry = {
      status: "changed",
      a: seg(0, 6, 0, 6),
      b: { ...seg(0, 6, 0, 6), generatedEndColumn: 11 },
    };
    const moved: DiffEntry = { status: "changed", a: seg(0, 0, 0, 0), b: seg(0, 0, 0, 6) };

    const wrapper = mountTable([endOnly, moved], {
      summary: { same: 0, shifted: 0, changed: 2, removed: 0, added: 0 },
    });

    const rows = wrapper.findAll(".space-y-1 .cursor-pointer");
    expect(rows).toHaveLength(2);
    expect(rows[0].text()).toContain("Generated range ends");
    expect(rows[0].text()).toContain("to next mapping → unmapped from 1:11");
    expect(rows[1].text()).not.toContain("Generated range ends");
    // Only the two A/B lines render; the chip must not break the status chain.
    expect(rows[1].findAll(".text-fg-muted.truncate")).toHaveLength(0);
  });

  it("highlights each side's generated range in an expanded row", async () => {
    // Generated `}});` at 1:71..74: A maps 71 up to the next mapping at 75; B
    // ends the mapping at 72, leaving `});` unmapped.
    const line = "a+b}});after();";
    const a = seg(0, 3, 4, 2);
    const b = { ...seg(0, 3, 4, 2), generatedEndColumn: 4 };
    const next = seg(0, 7, 6, 0);
    const entry: DiffEntry = { status: "changed", a, b };

    const wrapper = mountTable([entry], {
      summary: { same: 0, shifted: 0, changed: 1, removed: 0, added: 0 },
      genLinesA: [line],
      genLinesB: [line],
      origLinesA: [["", "", "", "", "  }", "});", "after();"]],
      origLinesB: [["", "", "", "", "  }", "});", "after();"]],
      rawMappingsA: [a, next],
      rawMappingsB: [b, next],
    });
    await wrapper.find(".space-y-1 .cursor-pointer").trigger("click");
    await nextTick();

    const generatedPanes = wrapper.findAll("pre").filter((pre) => pre.text().includes("a+b"));
    expect(generatedPanes).toHaveLength(2);
    expect(generatedPanes.map((pre) => pre.find("span.bg-amber-300").text())).toEqual([
      "}});",
      "}",
    ]);
    expect(wrapper.findAll(".preview-unmapped").map((node) => node.text())).toEqual(["});"]);
  });

  it("explains the empty state when ignoreSourceName re-classifies all entries as same", () => {
    const wrapper = mountTable([], {
      summary: { same: 5, shifted: 0, changed: 0, removed: 0, added: 0 },
      ignoreSourceName: true,
    });

    expect(wrapper.text()).toContain("No differences found after ignoring source filenames");
    expect(wrapper.text()).not.toContain("Source maps are identical");
  });

  it("uses the default empty-state copy when no entries exist and ignoreSourceName is off", () => {
    const wrapper = mountTable([], {
      summary: { same: 0, shifted: 0, changed: 0, removed: 0, added: 0 },
      ignoreSourceName: false,
    });

    expect(wrapper.text()).toContain("No differences found. Source maps are identical");
  });

  it("restricts visible rows when filterEntries is provided", () => {
    const a = seg(0, 0, 0, 0);
    const b = seg(0, 5, 0, 5);
    const c = seg(0, 10, 0, 10);
    const entries: DiffEntry[] = [
      { status: "changed", a, b: seg(0, 0, 0, 1) },
      { status: "changed", a: b, b: seg(0, 5, 0, 6) },
      { status: "changed", a: c, b: seg(0, 10, 0, 11) },
    ];
    const filterEntries = [entries[0], entries[2]];
    const wrapper = mount(MappingDiffTable, {
      props: {
        entries,
        summary: { same: 0, shifted: 0, changed: 3, removed: 0, added: 0 },
        sourcesA: ["input.ts"],
        sourcesB: ["input.ts"],
        genLinesA: ["a b c"],
        genLinesB: ["a b c"],
        origLinesA: [["a b c"]],
        origLinesB: [["a b c"]],
        rawMappingsA: [],
        rawMappingsB: [],
        ignoreSourceName: false,
        filterEntries,
      },
    });

    // Only the two filtered entries should render rows; the middle entry
    // (gen 0:5 → displayed as 1:5 since the table uses 1-based lines)
    // should not appear in the visible row text.
    const text = wrapper.text();
    expect(text).toContain("1:0");
    expect(text).toContain("1:10");
    // The unfiltered row's gen position should be absent.
    expect(text).not.toMatch(/\b1:5\b/);
  });
});
