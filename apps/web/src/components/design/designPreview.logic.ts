import type { DesignBoard, DesignBoardId } from "@t3tools/contracts";

export const PREVIEW_WIDTH_PRESETS = [390, 768, 1280, 1440] as const;
export const PREVIEW_WIDTH_MIN = 240;
export const PREVIEW_WIDTH_MAX = 3_840;
export const PREVIEW_HEIGHT_MIN = 200;
export const PREVIEW_HEIGHT_MAX = 8_000;
export const PREVIEW_BOARD_GAP = 80;

export type DesignPreviewScope = "all" | "selected";

export interface DesignFrameSize {
  readonly width: number;
  readonly height: number;
  /** The frame's width when measured. */
  readonly viewportWidth: number;
}

/** A size measured at another width says nothing about how the board fits this one. */
export function reportedSizeAt(
  reported: DesignFrameSize | undefined,
  width: number,
): DesignFrameSize | undefined {
  return reported?.viewportWidth === width ? reported : undefined;
}

export type PreviewableBoard = Pick<DesignBoard, "id" | "x" | "y" | "width" | "height">;

export interface PreviewBoardPlacement<T extends PreviewableBoard = DesignBoard> {
  readonly board: T;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly fixedWidth: boolean;
}

function clampPreviewWidth(width: number): number {
  return Math.min(PREVIEW_WIDTH_MAX, Math.max(PREVIEW_WIDTH_MIN, Math.round(width)));
}

export function parseCustomPreviewWidth(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return null;
  return clampPreviewWidth(parsed);
}

function clampPreviewHeight(height: number): number {
  return Math.min(PREVIEW_HEIGHT_MAX, Math.max(PREVIEW_HEIGHT_MIN, height));
}

export function previewBoardHeight(
  storedHeight: number,
  reportedSize: DesignFrameSize | undefined,
): number {
  return reportedSize === undefined ? storedHeight : clampPreviewHeight(reportedSize.height);
}

export function isFixedWidthOverflow(
  previewWidth: number,
  reportedSize: DesignFrameSize | undefined,
): boolean {
  return reportedSize !== undefined && reportedSize.width > previewWidth + 1;
}

export function layoutPreviewBoards<T extends PreviewableBoard>(input: {
  readonly boards: ReadonlyArray<T>;
  readonly width: number;
  readonly scope: DesignPreviewScope;
  readonly selectedBoardId: DesignBoardId | null;
  readonly reportedSizes: ReadonlyMap<DesignBoardId, DesignFrameSize>;
  readonly gap?: number;
}): ReadonlyArray<PreviewBoardPlacement<T>> {
  const width = clampPreviewWidth(input.width);
  const gap = input.gap ?? PREVIEW_BOARD_GAP;
  const selected =
    input.scope === "selected" && input.selectedBoardId !== null
      ? input.boards.find((board) => board.id === input.selectedBoardId)
      : undefined;
  const targets = selected !== undefined ? [selected] : input.boards;
  const ordered = [...targets].sort((a, b) => a.y - b.y || a.x - b.x || a.id.localeCompare(b.id));

  return ordered.map((board, index) => {
    const reported = reportedSizeAt(input.reportedSizes.get(board.id), width);
    return {
      board,
      x: index * (width + gap),
      y: 0,
      width,
      height: previewBoardHeight(board.height, reported),
      fixedWidth: isFixedWidthOverflow(width, reported),
    };
  });
}
