import type { DesignBoardId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { applyWheel, boardInViewport, boardPointInView } from "./designCanvas.logic";
import {
  type DesignFrameSize,
  layoutPreviewBoards,
  PREVIEW_BOARD_GAP,
  PREVIEW_HEIGHT_MAX,
  PREVIEW_HEIGHT_MIN,
  type PreviewableBoard,
  reportedSizeOf,
} from "./designPreview.logic";

const board = (id: string, x: number, y: number, width = 1440, height = 900): PreviewableBoard => ({
  id: id as DesignBoardId,
  x,
  y,
  width,
  height,
});

describe("layoutPreviewBoards", () => {
  it("lays out all boards left to right in reading order, top-aligned with a fixed gap", () => {
    const boards = [
      board("bottom-right", 800, 600, 1440, 900),
      board("top-right", 600, 100, 1280, 720),
      board("top-left", 50, 100, 1024, 800),
      board("bottom-left", 100, 600, 1440, 960),
    ];

    const result = layoutPreviewBoards({
      boards,
      width: 390,
      scope: "all",
      selectedBoardId: null,
      reportedSizes: new Map(),
    });

    expect(result.map((item) => item.board.id)).toEqual([
      "top-left",
      "top-right",
      "bottom-left",
      "bottom-right",
    ]);
    expect(
      result.map((item) => ({ x: item.x, y: item.y, width: item.width, height: item.height })),
    ).toEqual([
      { x: 0, y: 0, width: 390, height: 800 },
      { x: 390 + PREVIEW_BOARD_GAP, y: 0, width: 390, height: 720 },
      { x: (390 + PREVIEW_BOARD_GAP) * 2, y: 0, width: 390, height: 960 },
      { x: (390 + PREVIEW_BOARD_GAP) * 3, y: 0, width: 390, height: 900 },
    ]);
    expect(result.every((item) => item.fixedWidth === false)).toBe(true);
  });

  it("keeps a pinch inside a preview frame anchored after a canvas pan", () => {
    const [, second] = layoutPreviewBoards({
      boards: [board("a", 0, 0), board("b", 0, 1200)],
      width: 390,
      scope: "all",
      selectedBoardId: null,
      reportedSizes: new Map(),
    });
    if (!second) throw new Error("Missing preview boards");
    const size = { width: 320, height: 500 };
    const at = { x: 130, y: 200 };
    const pan = { deltaMode: 0, deltaX: 150, deltaY: 50, zoom: false };
    const panned = applyWheel({ x: 0, y: 0, zoom: 0.5 }, pan, at, size);
    const pinch = { ...pan, deltaX: 0, deltaY: -100, zoom: true };
    const zoomed = applyWheel(panned, pinch, at, size, second);
    expect(zoomed.zoom).toBeGreaterThan(panned.zoom);
    expect(boardPointInView(zoomed, second, at)).toEqual({ x: 150, y: 50 });
  });

  it("keeps partial and nearby overlays but drops distant boards at the displayed scale", () => {
    const size = { width: 320, height: 500 };
    const view = { x: -900, y: -700, zoom: 0.5 };
    const boards = [
      board("partial", 500, 600),
      board("near", 2400, 1500),
      board("left", -1200, 1500),
      board("above", 1800, -40000),
      board("right", 4000, 1500),
      board("below", 1800, 4000),
    ];
    expect(
      boards.filter((frame) => boardInViewport(frame, view, size)).map(({ id }) => id),
    ).toEqual(["partial", "near"]);
  });

  it("uses reported heights clamped to 200-8000 and the stored height until one is measured at this width", () => {
    const boards = [
      board("unreported", 0, 0, 1440, 850),
      board("short", 100, 0, 1440, 900),
      board("medium", 200, 0, 1440, 900),
      board("tall", 300, 0, 1440, 900),
    ];
    const reportedSizes = new Map<DesignBoardId, DesignFrameSize>([
      ["short" as DesignBoardId, { width: 390, height: 80, viewportWidth: 390 }],
      ["medium" as DesignBoardId, { width: 390, height: 1_650, viewportWidth: 390 }],
      ["tall" as DesignBoardId, { width: 390, height: 12_000, viewportWidth: 390 }],
      ["unreported" as DesignBoardId, { width: 1440, height: 2_400, viewportWidth: 1440 }],
    ]);

    const result = layoutPreviewBoards({
      boards,
      width: 390,
      scope: "all",
      selectedBoardId: null,
      reportedSizes,
    });

    expect(result.map((item) => [item.board.id, item.height])).toEqual([
      ["unreported", 850],
      ["short", PREVIEW_HEIGHT_MIN],
      ["medium", 1_650],
      ["tall", PREVIEW_HEIGHT_MAX],
    ]);
  });

  it("flags boards whose reported width exceeds the preview width by more than 1px", () => {
    const boards = [
      board("fits", 0, 0),
      board("within-tolerance", 100, 0),
      board("overflows", 200, 0),
      board("unreported", 300, 0),
    ];
    const reportedSizes = new Map<DesignBoardId, DesignFrameSize>([
      ["fits" as DesignBoardId, { width: 390, height: 900, viewportWidth: 390 }],
      ["within-tolerance" as DesignBoardId, { width: 391, height: 900, viewportWidth: 390 }],
      ["overflows" as DesignBoardId, { width: 392, height: 900, viewportWidth: 390 }],
    ]);

    const result = layoutPreviewBoards({
      boards,
      width: 390,
      scope: "all",
      selectedBoardId: null,
      reportedSizes,
    });

    expect(result.map((item) => [item.board.id, item.fixedWidth])).toEqual([
      ["fits", false],
      ["within-tolerance", false],
      ["overflows", true],
      ["unreported", false],
    ]);
  });

  it("lays out only the selected board when scope is selected and falls back to all if none matches", () => {
    const boards = [board("first", 0, 0), board("second", 400, 0), board("third", 800, 0)];

    const selectedOnly = layoutPreviewBoards({
      boards,
      width: 768,
      scope: "selected",
      selectedBoardId: "second" as DesignBoardId,
      reportedSizes: new Map(),
    });
    expect(
      selectedOnly.map((item) => ({ id: item.board.id, x: item.x, y: item.y, width: item.width })),
    ).toEqual([{ id: "second", x: 0, y: 0, width: 768 }]);

    const missingSelection = layoutPreviewBoards({
      boards,
      width: 768,
      scope: "selected",
      selectedBoardId: "deleted" as DesignBoardId,
      reportedSizes: new Map(),
    });
    expect(missingSelection.map((item) => item.board.id)).toEqual(["first", "second", "third"]);
  });

  it("handles an empty board list and custom gap", () => {
    expect(
      layoutPreviewBoards({
        boards: [],
        width: 1280,
        scope: "all",
        selectedBoardId: null,
        reportedSizes: new Map(),
      }),
    ).toEqual([]);

    const spaced = layoutPreviewBoards({
      boards: [board("a", 0, 0), board("b", 500, 0)],
      width: 1280,
      scope: "all",
      selectedBoardId: null,
      reportedSizes: new Map(),
      gap: 120,
    });
    expect(spaced.map((item) => item.x)).toEqual([0, 1400]);
  });
});

describe("reportedSizeOf", () => {
  const size: DesignFrameSize = { width: 390, height: 2400, viewportWidth: 390 };

  it.each([
    { measured: 4, board: 4, own: [], current: true },
    { measured: 4, board: 5, own: [5], current: true },
    { measured: 5, board: 4, own: [5], current: true },
    { measured: 4, board: 5, own: [], current: false },
    { measured: 5, board: 6, own: [5], current: false },
  ])("a size measured at $measured sizes revision $board with own $own: $current", (input) => {
    expect(
      reportedSizeOf({ size, revision: input.measured }, input.board, new Set(input.own)),
    ).toBe(input.current ? size : undefined);
  });
});
