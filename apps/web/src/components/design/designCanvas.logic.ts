import { type DesignBoard, DesignBridgeMessage } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export interface CanvasView {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

export interface CanvasSize {
  readonly width: number;
  readonly height: number;
}

const MIN_ZOOM = 0.05;
const MAX_ZOOM = 4;
const FIT_PADDING = 56;
const OVERLAY_MARGIN = 256;
const LINE_HEIGHT_PX = 16;
const LABEL_MAX_HEIGHT = 30;
const LABEL_MIN_HEIGHT = 6;
const LABEL_CLEARANCE = 2;
const TITLE_MIN_HEIGHT = 16;
const TITLE_MIN_WIDTH = 40;
const GRIP_MIN_HEIGHT = 12;
// Float the hover actions above narrow boards so the title strip stays draggable.
const ACTIONS_INSIDE_MIN_WIDTH = 184;

const clampZoom = (zoom: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));

/** The view that shows every board, never enlarged past 100%. */
export function fitView(boards: ReadonlyArray<DesignBoard>, size: CanvasSize): CanvasView {
  if (boards.length === 0 || size.width === 0 || size.height === 0) return { x: 0, y: 0, zoom: 1 };
  const left = Math.min(...boards.map((board) => board.x));
  const top = Math.min(...boards.map((board) => board.y));
  const right = Math.max(...boards.map((board) => board.x + board.width));
  const bottom = Math.max(...boards.map((board) => board.y + board.height));
  const zoom = clampZoom(
    Math.min(
      1,
      (size.width - FIT_PADDING * 2) / (right - left),
      (size.height - FIT_PADDING * 2) / (bottom - top),
    ),
  );
  return {
    zoom,
    x: (size.width - (right - left) * zoom) / 2 - left * zoom,
    y: (size.height - (bottom - top) * zoom) / 2 - top * zoom,
  };
}

/** The dot grid's spacing in view pixels: every 24 canvas pixels, coarser when zoomed far out. */
export function gridStep(zoom: number): number {
  let step = 24 * zoom;
  while (step < 12) step *= 4;
  return step;
}

/** Zooms by `factor`, keeping the canvas point under `at` (in view pixels) where it is. */
export function zoomAt(view: CanvasView, factor: number, at: { x: number; y: number }): CanvasView {
  const zoom = clampZoom(view.zoom * factor);
  const scale = zoom / view.zoom;
  return { zoom, x: at.x - (at.x - view.x) * scale, y: at.y - (at.y - view.y) * scale };
}

export interface CanvasWheel {
  readonly deltaX: number;
  readonly deltaY: number;
  readonly deltaMode: number;
  readonly zoom: boolean;
}

/** Wheel coordinates from the bridge are local to the board's displayed frame. */
export function applyWheel(
  view: CanvasView,
  wheel: CanvasWheel,
  at: { x: number; y: number },
  size: CanvasSize,
  frame?: Pick<DesignBoard, "x" | "y">,
): CanvasView {
  const unit = wheel.deltaMode === 1 ? LINE_HEIGHT_PX : wheel.deltaMode === 2 ? size.height : 1;
  const deltaX = wheel.deltaX * unit;
  const deltaY = wheel.deltaY * unit;
  if (wheel.zoom) {
    return zoomAt(view, Math.exp(-deltaY * 0.01), frame ? boardPointInView(view, frame, at) : at);
  }
  return { ...view, x: view.x - deltaX, y: view.y - deltaY };
}

/** Where a point inside a board's frame sits in view pixels. */
export function boardPointInView(
  view: CanvasView,
  board: Pick<DesignBoard, "x" | "y">,
  point: { x: number; y: number },
) {
  return {
    x: view.x + (board.x + point.x) * view.zoom,
    y: view.y + (board.y + point.y) * view.zoom,
  };
}

type BoardBox = Pick<DesignBoard, "id" | "x" | "y" | "width" | "height">;

/** Keep nearby overlays mounted while a gesture moves the viewport between commits. */
export function boardInViewport(board: BoardBox, view: CanvasView, size: CanvasSize): boolean {
  const left = view.x + board.x * view.zoom;
  const top = view.y + board.y * view.zoom;
  return (
    left <= size.width + OVERLAY_MARGIN &&
    top <= size.height + OVERLAY_MARGIN &&
    left + board.width * view.zoom >= -OVERLAY_MARGIN &&
    top + board.height * view.zoom >= -OVERLAY_MARGIN
  );
}

export function canvasPosition(x: number, y: number) {
  return {
    left: `calc(var(--design-x) + ${x}px * var(--design-zoom))`,
    top: `calc(var(--design-y) + ${y}px * var(--design-zoom))`,
  };
}

export interface BoardLabel {
  readonly width: number;
  readonly height: number | string;
  readonly showTitle: boolean;
  readonly showGrip: boolean;
  readonly actionsInside: boolean;
}

/**
 * A board's title strip in view pixels: as wide as the board and no taller than the gap to the
 * board above it, so zoomed-out labels never cover their neighbours.
 */
export function boardLabel(
  board: BoardBox,
  boards: ReadonlyArray<BoardBox>,
  zoom: number,
): BoardLabel {
  let gap = Number.POSITIVE_INFINITY;
  for (const other of boards) {
    if (other.id === board.id || other.y >= board.y) continue;
    if (other.x >= board.x + board.width || other.x + other.width <= board.x) continue;
    gap = Math.min(gap, Math.max(0, board.y - (other.y + other.height)));
  }
  const width = board.width * zoom;
  const height = Math.min(
    LABEL_MAX_HEIGHT,
    Math.max(LABEL_MIN_HEIGHT, gap * zoom - LABEL_CLEARANCE),
  );
  return {
    width,
    height: Number.isFinite(gap)
      ? `clamp(${LABEL_MIN_HEIGHT}px, ${gap}px * var(--design-zoom) - ${LABEL_CLEARANCE}px, ${LABEL_MAX_HEIGHT}px)`
      : LABEL_MAX_HEIGHT,
    showTitle: height >= TITLE_MIN_HEIGHT && width >= TITLE_MIN_WIDTH,
    showGrip: height >= GRIP_MIN_HEIGHT,
    actionsInside: width >= ACTIONS_INSIDE_MIN_WIDTH,
  };
}

const decodeBridgeMessage = Schema.decodeUnknownOption(DesignBridgeMessage);

export function parseDesignBridgeMessage(data: unknown): DesignBridgeMessage | null {
  return Option.getOrNull(decodeBridgeMessage(data));
}

/** A frame loads a board once per revision the user did not make, so their own edits don't reload it. */
export function frameRevision(input: {
  readonly loaded: number;
  readonly current: number;
  readonly own: ReadonlySet<number>;
}): number {
  return input.current === input.loaded || input.own.has(input.current)
    ? input.loaded
    : input.current;
}
