import type { DesignBoard, DesignSelectedElement } from "@t3tools/contracts";
import { useLayoutEffect, useRef, useState } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { observeResize } from "~/lib/observeResize";
import { useOwnerWindow } from "~/lib/ownerWindow";
import {
  applyWheel,
  boardPointInView,
  type CanvasSize,
  type CanvasView,
  type CanvasWheel,
  fitView,
  gridStep,
  showsAnyBoard,
} from "./designCanvas.logic";
import { layoutDesignSelectionOverlays } from "./designExport.logic";

const WHEEL_IDLE_MS = 120;
// Where each thread's canvas was left this session; null follows fit.
const savedViews = new Map<string, CanvasView | null>();

export function useDesignCanvasView(
  boards: ReadonlyArray<DesignBoard>,
  selection: { readonly board: DesignBoard; readonly element: DesignSelectedElement } | null,
  canWrite: boolean,
  savedViewKey: string | null,
) {
  const ownerWindow = useOwnerWindow();
  const canvas = useRef<HTMLDivElement | null>(null);
  const zoomLabel = useRef<HTMLSpanElement | null>(null);
  const [size, setSize] = useState<CanvasSize>({ width: 0, height: 0 });
  const [panning, setPanning] = useState(false);
  // Null follows fit through resizes and board changes until the first gesture.
  const [view, setCommittedView] = useState<CanvasView | null>(
    () => (savedViewKey === null ? null : savedViews.get(savedViewKey)) ?? null,
  );
  const fitted = fitView(boards, size);
  const live = useRef(view);
  const frame = useRef<number | null>(null);
  const idle = useRef<number | null>(null);

  const readView = useStableCallback(() => live.current ?? fitted);

  const paint = useStableCallback(() => {
    const style = canvas.current?.style;
    if (!style) return;
    const current = readView();
    style.setProperty("--design-x", `${current.x}px`);
    style.setProperty("--design-y", `${current.y}px`);
    if (style.getPropertyValue("--design-zoom") !== String(current.zoom)) {
      style.setProperty("--design-zoom", String(current.zoom));
      const step = gridStep(current.zoom);
      style.backgroundSize = `${step}px ${step}px`;
      const percent = `${Math.round(current.zoom * 100)}%`;
      if (zoomLabel.current && zoomLabel.current.textContent !== percent) {
        zoomLabel.current.textContent = percent;
      }
    }
    if (selection === null) return;
    const { rect } = selection.element;
    const point = boardPointInView(current, selection.board, rect);
    const { actions, comment } = layoutDesignSelectionOverlays({
      element: {
        left: point.x,
        top: point.y,
        width: rect.width * current.zoom,
        height: rect.height * current.zoom,
      },
      viewport: size,
      hasCommentBox: canWrite,
    });
    style.setProperty("--design-actions-left", `${actions.left}px`);
    style.setProperty("--design-actions-top", `${actions.top}px`);
    if (comment) {
      style.setProperty("--design-comment-left", `${comment.left}px`);
      style.setProperty("--design-comment-top", `${comment.top}px`);
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- position the DOM on initial fit, resize and selection changes, preserving any gesture in progress
  useLayoutEffect(paint, [paint, fitted, selection, size, canWrite]);

  const cancelPending = () => {
    if (idle.current !== null) ownerWindow.clearTimeout(idle.current);
    if (frame.current !== null) ownerWindow.cancelAnimationFrame(frame.current);
    idle.current = null;
    frame.current = null;
  };

  const setView = useStableCallback((next: CanvasView | null) => {
    // Fit can discard a gesture even when the committed view is already null.
    const needsPaint = next !== live.current || frame.current !== null;
    cancelPending();
    live.current = next;
    if (needsPaint) paint();
    setCommittedView(next);
  });

  const update = (next: CanvasView) => {
    live.current = next;
    if (frame.current !== null) return;
    frame.current = ownerWindow.requestAnimationFrame(() => {
      frame.current = null;
      paint();
    });
  };

  const wheel = (input: CanvasWheel, at: { x: number; y: number }, board?: DesignBoard) => {
    update(applyWheel(readView(), input, at, size, board));
    if (idle.current !== null) ownerWindow.clearTimeout(idle.current);
    if (!panning) idle.current = ownerWindow.setTimeout(() => setView(live.current), WHEEL_IDLE_MS);
  };

  const onCanvasWheel = useStableCallback((event: WheelEvent) => {
    event.preventDefault();
    const zoom = event.ctrlKey || event.metaKey;
    const box = zoom ? canvas.current?.getBoundingClientRect() : undefined;
    wheel(
      { deltaX: event.deltaX, deltaY: event.deltaY, deltaMode: event.deltaMode, zoom },
      { x: event.clientX - (box?.left ?? 0), y: event.clientY - (box?.top ?? 0) },
    );
  });

  const resize = useStableCallback((width: number, height: number) => {
    if (size.width === width && size.height === height) return;
    if (live.current !== view) setView(live.current);
    // A view restored onto boards that were since removed or moved away shows nothing.
    if (size.width === 0 && view !== null && !showsAnyBoard(view, boards, { width, height })) {
      setView(null);
    }
    setSize({ width, height });
  });

  const observeCanvas = (element: HTMLDivElement) => {
    canvas.current = element;
    resize(element.clientWidth, element.clientHeight);
    const stopResize = observeResize(element, ([entry]) => {
      if (entry) resize(entry.contentRect.width, entry.contentRect.height);
    });
    element.addEventListener("wheel", onCanvasWheel, { passive: false });
    return () => {
      element.removeEventListener("wheel", onCanvasWheel);
      stopResize();
      cancelPending();
      if (savedViewKey !== null) savedViews.set(savedViewKey, live.current);
      canvas.current = null;
    };
  };

  const startPan = (event: React.PointerEvent<HTMLDivElement>) => {
    if (idle.current !== null) ownerWindow.clearTimeout(idle.current);
    const { currentTarget: target, pointerId } = event;
    target.setPointerCapture(pointerId);
    setPanning(true);
    let x = event.clientX;
    let y = event.clientY;
    const onMove = (move: PointerEvent) => {
      if (move.pointerId !== pointerId) return;
      const current = readView();
      update({
        ...current,
        x: current.x + move.clientX - x,
        y: current.y + move.clientY - y,
      });
      x = move.clientX;
      y = move.clientY;
    };
    const onUp = (up: PointerEvent) => {
      if (up.pointerId !== pointerId) return;
      target.removeEventListener("pointermove", onMove);
      target.removeEventListener("pointerup", onUp);
      target.removeEventListener("pointercancel", onUp);
      setPanning(false);
      setView(live.current);
    };
    target.addEventListener("pointermove", onMove);
    target.addEventListener("pointerup", onUp);
    target.addEventListener("pointercancel", onUp);
  };

  return {
    shown: view ?? fitted,
    size,
    observeCanvas,
    zoomLabel,
    readView,
    setView,
    wheel,
    startPan,
    panning,
  };
}
