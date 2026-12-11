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
const LINE_HEIGHT_PX = 16;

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

/** Pans for a wheel, or zooms for a pinch or a wheel with Ctrl or ⌘ held. */
export function applyWheel(
  view: CanvasView,
  wheel: {
    readonly deltaX: number;
    readonly deltaY: number;
    readonly deltaMode: number;
    readonly zoom: boolean;
  },
  at: { x: number; y: number },
  size: CanvasSize,
): CanvasView {
  const unit = wheel.deltaMode === 1 ? LINE_HEIGHT_PX : wheel.deltaMode === 2 ? size.height : 1;
  const deltaX = wheel.deltaX * unit;
  const deltaY = wheel.deltaY * unit;
  if (wheel.zoom) return zoomAt(view, Math.exp(-deltaY * 0.01), at);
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
