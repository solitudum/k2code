import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  DESIGN_COMMENT_TEXT_MAX_CHARS,
  type DesignBoard,
  type DesignBoardId,
  type DesignBoardSnapshot,
  type DesignComment,
  type DesignCommentId,
  type DesignSelectedElement,
  type DesignStyleChange,
  type EnvironmentId,
  type PreviewAnnotationPayload,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react";
import {
  GripVerticalIcon,
  HistoryIcon,
  LayoutGridIcon,
  MaximizeIcon,
  MinusIcon,
  MoveHorizontalIcon,
  PenToolIcon,
  PinIcon,
  PlusIcon,
} from "lucide-react";
import { type CSSProperties, useEffect, useEffectEvent, useRef, useState } from "react";

import { useLongLivedAssetUrl } from "~/assets/longLivedAssetUrls";
import {
  type ComposerContextAddOptions,
  type ComposerThreadTarget,
  useComposerDraftStore,
} from "~/composerDraftStore";
import { setTimeTravelThread } from "~/diffPanelStore";
import { useStableCallback } from "~/hooks/useStableCallback";
import { isEditableFocused } from "~/lib/editableFocus";
import { observeResize } from "~/lib/observeResize";
import { cn, randomUUID } from "~/lib/utils";
import {
  canEditDesignStyleSetsAtom,
  canViewDesignHistoryAtom,
  canPinDesignCommentsAtom,
  designBoardsAtAtom,
  useDesignBoards,
} from "~/state/design";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import type { TimeTravelTurn } from "../chat/timeTravel.logic";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../ui/empty";
import { Separator } from "../ui/separator";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { DesignBoardHoverActions } from "./DesignBoardActions";
import { DesignBoardFullscreen } from "./DesignBoardFullscreen";
import { DesignCodeMenu } from "./DesignCodeMenu";
import { DesignCommentPins } from "./DesignCommentPins";
import { DesignCommentsMenu } from "./DesignCommentsMenu";
import {
  commentNumbers,
  commentsRequest,
  commentTarget,
  viewAtComment,
} from "./designComments.logic";
import { useDesignComments } from "./useDesignComments";
import { type DesignCodeTarget, designCodeRequest } from "./designCode.logic";
import { DesignElementActions } from "./DesignElementActions";
import { DesignFormatBar } from "./DesignFormatBar";
import { DesignPreviewSizeMenu } from "./DesignPreviewSizeMenu";
import {
  applyWheel,
  boardLabel,
  boardPointInView,
  type CanvasSize,
  type CanvasView,
  fitView,
  frameRevision,
  gridStep,
  parseDesignBridgeMessage,
  zoomAt,
} from "./designCanvas.logic";
import {
  DESIGN_COMMENT_BOX_WIDTH,
  type DesignFrameEntry,
  type DesignSelection,
  type DesignSurface,
  layoutDesignSelectionOverlays,
  postToDesignFrame,
} from "./designExport.logic";
import {
  type DesignFrameSize,
  type DesignPreviewScope,
  layoutPreviewBoards,
  previewBoardHeight,
  reportedSizeAt,
  type ReportedFrameSize,
  reportedSizeOf,
} from "./designPreview.logic";
import { DesignSnapGuides } from "./DesignSnapGuides";
import { DesignStylesButton } from "./DesignStylesDialog";
import { useDesignBoardLayout } from "./useDesignBoardLayout";

// Narrower labels would let the badge squeeze the board's title out.
const BOARD_BADGE_MIN_WIDTH = 320;
// A board drawn again under a deleted one's id starts over at revision 1.
const ownRevisionKey = (surface: DesignSurface, board: Pick<DesignBoard, "id" | "createdAt">) =>
  `${surface}:${board.id}:${board.createdAt}`;

function attachDesignRequest(
  target: ComposerThreadTarget,
  board: DesignBoard | null,
  comment: string,
  element: DesignSelectedElement | null,
  options?: ComposerContextAddOptions,
) {
  const now = new Date().toISOString();
  const pageUrl = board === null ? "k2-design:canvas" : `k2-design:board/${board.id}`;
  const pageTitle =
    board === null ? "Design canvas" : `Design board "${board.title}" (${board.id})`;
  const annotation: PreviewAnnotationPayload = {
    id: randomUUID(),
    pageUrl,
    pageTitle,
    comment,
    elements:
      element === null
        ? []
        : [
            {
              id: element.id,
              element: {
                pageUrl,
                pageTitle,
                tagName: element.tagName,
                selector: null,
                htmlPreview: element.html,
                componentName: null,
                source: null,
                stack: [],
                styles: "",
                pickedAt: now,
              },
              rect: element.rect,
            },
          ],
    regions: [],
    strokes: [],
    styleChanges: [],
    screenshot: null,
    createdAt: now,
  };
  useComposerDraftStore.getState().addPreviewAnnotation(target, annotation, options);
}

export default function DesignPanel(props: {
  readonly threadRef: ScopedThreadRef;
  readonly composerDraftTarget: ComposerThreadTarget;
  readonly historicalTurn: TimeTravelTurn | null;
  readonly timeTravelOpen: boolean;
}) {
  const gt = useGT();
  const { threadRef, historicalTurn } = props;
  const supported = useAtomValue(canViewDesignHistoryAtom(threadRef.environmentId));
  const canRead = useAtomValue(
    serverEnvironment.designBoardsAt.permissionAtom(threadRef.environmentId),
  );
  const boards = useDesignBoards(threadRef, !historicalTurn);
  if (historicalTurn) {
    if (!supported || !canRead)
      return <Empty size="compact">{gt`Design history is unavailable.`}</Empty>;
    return (
      <HistoricalDesign
        key={scopedThreadKey(threadRef)}
        threadRef={threadRef}
        turn={historicalTurn}
        composerDraftTarget={props.composerDraftTarget}
      />
    );
  }
  if (boards === null) return null;
  if (boards.length === 0) {
    return (
      <Empty size="compact" className="h-full">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <PenToolIcon />
          </EmptyMedia>
          <EmptyTitle>{gt`No designs yet`}</EmptyTitle>
          <EmptyDescription>
            {gt`Ask the agent to design something, or start a message with /design. Its boards appear here, where you can move them, retype their text and comment on any element.`}
          </EmptyDescription>
        </EmptyHeader>
        <EmptyCanvasStyles
          threadRef={props.threadRef}
          composerDraftTarget={props.composerDraftTarget}
        />
      </Empty>
    );
  }
  return (
    <DesignCanvas
      threadRef={props.threadRef}
      boards={boards}
      composerDraftTarget={props.composerDraftTarget}
      showTimeTravel={supported && canRead && !props.timeTravelOpen}
    />
  );
}

function HistoricalDesign(props: {
  readonly threadRef: ScopedThreadRef;
  readonly composerDraftTarget: ComposerThreadTarget;
  readonly turn: TimeTravelTurn;
}) {
  const gt = useGT();
  const { data, error } = useEnvironmentQuery(
    designBoardsAtAtom({ ...props.threadRef, at: props.turn.completedAt }),
  );
  const [previous, setPrevious] = useState(data);
  if (data !== null && data !== previous) setPrevious(data);
  const boards = data ?? previous;
  if (error) return <Empty size="compact">{gt`Design history is unavailable.`}</Empty>;
  if (!boards) return <Empty size="compact">{gt`Loading design history…`}</Empty>;
  if (boards.length === 0)
    return <Empty size="compact">{gt`No boards available for this turn.`}</Empty>;
  return (
    <DesignCanvas
      threadRef={props.threadRef}
      boards={boards}
      snapshots={new Map(boards.map((board) => [board.id, board]))}
      composerDraftTarget={props.composerDraftTarget}
    />
  );
}

// Style sets and the code sync setting outlive the boards, so they stay reachable without one.
function EmptyCanvasStyles(props: {
  readonly threadRef: ScopedThreadRef;
  readonly composerDraftTarget: ComposerThreadTarget;
}) {
  const canWrite = useAtomValue(
    serverEnvironment.editDesignText.permissionAtom(props.threadRef.environmentId),
  );
  const canEditStyleSets = useAtomValue(canEditDesignStyleSetsAtom(props.threadRef.environmentId));
  if (!canEditStyleSets) return null;
  return (
    <EmptyContent>
      <DesignStylesButton
        labeled
        threadRef={props.threadRef}
        boards={[]}
        canWrite={canWrite}
        onAttachRequest={(request) =>
          attachDesignRequest(props.composerDraftTarget, null, request, null, {
            insertAtCaret: false,
          })
        }
      />
    </EmptyContent>
  );
}

function DesignCanvas(props: {
  readonly threadRef: ScopedThreadRef;
  readonly boards: ReadonlyArray<DesignBoard>;
  readonly composerDraftTarget: ComposerThreadTarget;
  readonly snapshots?: ReadonlyMap<DesignBoardId, DesignBoardSnapshot>;
  readonly showTimeTravel?: boolean;
}) {
  const { threadRef, boards } = props;
  const historical = props.snapshots !== undefined;
  const gt = useGT();
  const [size, setSize] = useState<CanvasSize>({ width: 0, height: 0 });
  // Null follows `fitView` until the user pans or zooms, so new boards and resizes stay in view.
  const [view, setView] = useState<CanvasView | null>(null);
  const [panning, setPanning] = useState(false);
  const [selection, setSelection] = useState<DesignSelection | null>(null);
  const [previewWidth, setPreviewWidth] = useState<number | null>(null);
  const [previewScope, setPreviewScope] = useState<DesignPreviewScope>("all");
  const [fullscreenBoardId, setFullscreenBoardId] = useState<DesignBoardId | null>(null);
  const [fullscreenSelection, setFullscreenSelection] = useState<DesignSelection | null>(null);
  const [fullscreenPreviewWidth, setFullscreenPreviewWidth] = useState<number | null>(null);
  const [reportedSizes, setReportedSizes] = useState<ReadonlyMap<string, ReportedFrameSize>>(
    new Map(),
  );
  const [ownRevisions, setOwnRevisions] = useState<ReadonlyMap<string, ReadonlySet<number>>>(
    new Map(),
  );
  // A pin saved after the user picked another element must leave that element's comment open.
  const isStillSelected = useStableCallback((surface: DesignSurface, picked: DesignSelection) => {
    const current = surface === "fullscreen" ? fullscreenSelection : selection;
    return (
      current?.boardId === picked.boardId &&
      current.createdAt === picked.createdAt &&
      current.revision === picked.revision &&
      current.element.id === picked.element.id
    );
  });
  const [reloads, setReloads] = useState<ReadonlyMap<DesignBoardId, number>>(new Map());
  const [deleting, setDeleting] = useState<DesignBoard | null>(null);
  const [showPins, setShowPins] = useState(true);
  const [openCommentId, setOpenCommentId] = useState<DesignCommentId | null>(null);
  const frames = useRef(new Map<Window, DesignFrameEntry>());
  const fullscreenZoom = useRef(1);
  const fullscreenFocusRef = useRef<(() => void) | null>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const editText = useAtomCommand(serverEnvironment.editDesignText, { reportFailure: false });
  const editStyle = useAtomCommand(serverEnvironment.editDesignStyle, { reportFailure: false });
  const removeBoard = useAtomCommand(serverEnvironment.removeDesignBoard, { reportFailure: false });
  const canWrite =
    useAtomValue(serverEnvironment.editDesignText.permissionAtom(threadRef.environmentId)) &&
    !historical;
  const { placed, guides, draggingBoardId, canTidy, tidying, startMove, tidyBoards } =
    useDesignBoardLayout({
      threadRef,
      boards,
      canWrite,
      onDragStart: setView,
    });

  const isPreview = previewWidth !== null;
  const canDrag = canWrite && !isPreview;
  const canPin = useAtomValue(canPinDesignCommentsAtom(threadRef.environmentId)) && !historical;
  const canEditStyleSets =
    useAtomValue(canEditDesignStyleSetsAtom(threadRef.environmentId)) && !historical;
  const designComments = useDesignComments(threadRef, placed, canPin);
  const commentNumbersById = commentNumbers(designComments.comments);
  // A board deleted and drawn again under the same id is a different board.
  const boardOf = (current: DesignSelection | null) =>
    current === null
      ? undefined
      : placed.find(
          (board) => board.id === current.boardId && board.createdAt === current.createdAt,
        );
  const selectedBoard = boardOf(selection);
  const canPreviewSelected = selectedBoard !== undefined;
  // Element ids are document positions, so they name other elements once someone else's revision loads.
  const inCurrentRevision = (surface: DesignSurface, current: DesignSelection | null) => {
    const board = boardOf(current);
    return (
      current !== null &&
      board !== undefined &&
      (board.revision === current.revision ||
        ownRevisions.get(ownRevisionKey(surface, board))?.has(board.revision) === true)
    );
  };
  const editableSelection = inCurrentRevision("canvas", selection) ? selection : null;
  const editableFullscreenSelection = inCurrentRevision("fullscreen", fullscreenSelection)
    ? fullscreenSelection
    : null;
  const effectivePreviewScope: DesignPreviewScope =
    previewScope === "selected" && canPreviewSelected ? "selected" : "all";

  const currentReportedSize = (surface: DesignSurface, board: DesignBoard) => {
    const key = ownRevisionKey(surface, board);
    return reportedSizeOf(reportedSizes.get(key), board.revision, ownRevisions.get(key));
  };
  const canvasReportedSizes = new Map<DesignBoardId, DesignFrameSize>();
  if (isPreview) {
    for (const board of placed) {
      const reported = currentReportedSize("canvas", board);
      if (reported !== undefined) canvasReportedSizes.set(board.id, reported);
    }
  }

  const canvasItems =
    previewWidth === null
      ? placed.map((board) => ({ board, frame: board, fixedWidth: false }))
      : layoutPreviewBoards({
          boards: placed,
          width: previewWidth,
          scope: effectivePreviewScope,
          selectedBoardId: selectedBoard?.id ?? null,
          reportedSizes: canvasReportedSizes,
        }).map((item) => ({
          board: item.board,
          frame: {
            ...item.board,
            x: item.x,
            y: item.y,
            width: item.width,
            height: item.height,
          },
          fixedWidth: item.fixedWidth,
        }));

  const displayBoards = canvasItems.map((item) => item.frame);
  const shown = view ?? fitView(displayBoards, size);
  const fullscreenBoard =
    fullscreenBoardId === null ? undefined : placed.find((board) => board.id === fullscreenBoardId);
  const fullscreenReportedSize =
    fullscreenBoard === undefined || fullscreenPreviewWidth === null
      ? undefined
      : reportedSizeAt(currentReportedSize("fullscreen", fullscreenBoard), fullscreenPreviewWidth);
  const fullscreenDisplayBoard =
    fullscreenBoard === undefined || fullscreenPreviewWidth === null
      ? fullscreenBoard
      : {
          ...fullscreenBoard,
          width: fullscreenPreviewWidth,
          height: previewBoardHeight(fullscreenBoard.height, fullscreenReportedSize),
        };

  const frameOf = (boardId: DesignBoardId, surface: DesignSurface = "canvas") => {
    for (const [frame, entry] of frames.current) {
      if (entry.boardId === boardId && entry.surface === surface) return frame;
    }
    return null;
  };

  const markOwn = (surface: DesignSurface, board: DesignBoard, revision: number, own: boolean) =>
    setOwnRevisions((current) => {
      const key = ownRevisionKey(surface, board);
      const next = new Set(current.get(key));
      if (own) next.add(revision);
      else next.delete(revision);
      return new Map(current).set(key, next);
    });

  // A reload drops the user's unsaved change, which may have been what made the document taller.
  const forgetSizes = (board: DesignBoard) =>
    setReportedSizes((current) => {
      const keys = (["canvas", "fullscreen"] as const).map((surface) =>
        ownRevisionKey(surface, board),
      );
      if (!keys.some((key) => current.has(key))) return current;
      const next = new Map(current);
      for (const key of keys) next.delete(key);
      return next;
    });

  const reportFailure = (title: string, description: string) =>
    toastManager.add({ type: "error", title, description });

  // A board's edits save one at a time, each on the revision the previous one produced, so quick
  // successive changes don't refuse one another as stale.
  const saving = useRef(new Map<string, Promise<void>>());
  const savedRevisions = useRef(new Map<string, number>());
  const lastEdited = useRef<{ surface: DesignSurface; boardId: DesignBoardId } | null>(null);

  const saveEdit = (
    surface: DesignSurface,
    board: DesignBoard,
    frameRevision: number,
    failureTitle: string,
    send: (revision: number) => ReturnType<typeof editText> | ReturnType<typeof editStyle>,
  ) => {
    const boardId = board.id;
    const key = ownRevisionKey(surface, board);
    lastEdited.current = { surface, boardId };
    const run = async () => {
      const revision = Math.max(frameRevision, savedRevisions.current.get(key) ?? 0);
      markOwn(surface, board, revision + 1, true);
      const result = await send(revision);
      if (result._tag === "Success") {
        savedRevisions.current.set(key, result.value.revision);
        postToDesignFrame(frameOf(boardId, surface), {
          type: "revision",
          revision: result.value.revision,
        });
        return;
      }
      markOwn(surface, board, revision + 1, false);
      forgetSizes(board);
      setReloads((current) => new Map(current).set(boardId, (current.get(boardId) ?? 0) + 1));
      if (isAtomCommandInterrupted(result)) return;
      const error = squashAtomCommandFailure(result);
      reportFailure(failureTitle, error instanceof Error ? error.message : String(error));
    };
    saving.current.set(key, (saving.current.get(key) ?? Promise.resolve()).then(run));
  };

  const onBridgeMessage = useEffectEvent((event: MessageEvent) => {
    const entry = event.source === null ? undefined : frames.current.get(event.source as Window);
    if (entry === undefined) return;
    const message = parseDesignBridgeMessage(event.data);
    const board = placed.find((candidate) => candidate.id === entry.boardId);
    if (message === null || board === undefined) return;
    switch (message.type) {
      case "ready":
        postToDesignFrame(event.source as Window, {
          type: "zoom",
          zoom: entry.surface === "fullscreen" ? fullscreenZoom.current : shown.zoom,
        });
        return;
      case "size": {
        const key = ownRevisionKey(entry.surface, board);
        const { width, height, viewportWidth, revision } = message;
        setReportedSizes((current) => {
          const existing = current.get(key);
          // The outgoing document can still report after the next one has.
          if (existing !== undefined && revision < existing.revision) return current;
          if (
            existing?.revision === revision &&
            existing.size.width === width &&
            existing.size.height === height &&
            existing.size.viewportWidth === viewportWidth
          ) {
            return current;
          }
          return new Map(current).set(key, { size: { width, height, viewportWidth }, revision });
        });
        return;
      }
      case "wheel": {
        if (entry.surface === "fullscreen") return;
        const displayBoard = displayBoards.find((candidate) => candidate.id === entry.boardId);
        if (displayBoard === undefined) return;
        setView(
          applyWheel(
            shown,
            message,
            boardPointInView(shown, displayBoard, {
              x: message.clientX,
              y: message.clientY,
            }),
            size,
          ),
        );
        return;
      }
      case "select":
        if (historical) return;
        if (entry.surface === "fullscreen" ? fullscreenPreviewWidth !== null : isPreview) {
          // A preview only shows the boards; drop the outline the click left inside one.
          if (message.element !== null) {
            postToDesignFrame(event.source as Window, { type: "select", elementId: null });
          }
          return;
        }
        if (entry.surface === "fullscreen") {
          if (message.element === null) {
            if (fullscreenSelection?.boardId === board.id) setFullscreenSelection(null);
            fullscreenFocusRef.current?.();
            return;
          }
          setFullscreenSelection({
            boardId: board.id,
            createdAt: board.createdAt,
            element: message.element,
            editing: message.editing,
            revision: message.revision,
          });
          return;
        }
        if (message.element === null) {
          if (selection?.boardId === board.id) setSelection(null);
          return;
        }
        if (selection !== null && selection.boardId !== board.id) {
          postToDesignFrame(frameOf(selection.boardId, "canvas"), {
            type: "select",
            elementId: null,
          });
        }
        setSelection({
          boardId: board.id,
          createdAt: board.createdAt,
          element: message.element,
          editing: message.editing,
          revision: message.revision,
        });
        return;
      case "edit":
        if (
          canWrite &&
          !(entry.surface === "fullscreen" ? fullscreenPreviewWidth !== null : isPreview)
        ) {
          saveEdit(entry.surface, board, message.revision, gt`Text not saved`, (revision) =>
            editText({
              environmentId: threadRef.environmentId,
              input: {
                threadId: threadRef.threadId,
                boardId: board.id,
                revision,
                elementId: message.elementId,
                text: message.text,
              },
            }),
          );
        }
        return;
      case "style":
        if (
          canWrite &&
          !(entry.surface === "fullscreen" ? fullscreenPreviewWidth !== null : isPreview)
        ) {
          saveEdit(entry.surface, board, message.revision, gt`Style not saved`, (revision) =>
            editStyle({
              environmentId: threadRef.environmentId,
              input: {
                threadId: threadRef.threadId,
                boardId: board.id,
                revision,
                elementId: message.elementId,
                changes: message.changes,
              },
            }),
          );
        }
        return;
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for the board frames' bridge messages, which arrive on the window
  useEffect(() => {
    const listener = (event: MessageEvent) => onBridgeMessage(event);
    window.addEventListener("message", listener);
    return () => window.removeEventListener("message", listener);
  }, []);

  const onCanvasWheel = useEffectEvent((event: WheelEvent, box: DOMRect) => {
    const fitted = fitView(displayBoards, size);
    const wheel = {
      deltaX: event.deltaX,
      deltaY: event.deltaY,
      deltaMode: event.deltaMode,
      zoom: event.ctrlKey || event.metaKey,
    };
    setView((current) =>
      applyWheel(
        current ?? fitted,
        wheel,
        { x: event.clientX - box.left, y: event.clientY - box.top },
        { width: box.width, height: box.height },
      ),
    );
  });

  const zoom = shown.zoom;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the board frames the zoom so their element outlines keep one screen width
  useEffect(() => {
    for (const [frame, entry] of frames.current) {
      if (entry.surface === "canvas") postToDesignFrame(frame, { type: "zoom", zoom });
    }
  }, [frames, zoom]);

  const observeCanvas = (element: HTMLDivElement) => {
    canvasRef.current = element;
    const resize = (width: number, height: number) =>
      setSize((current) =>
        current.width === width && current.height === height ? current : { width, height },
      );
    resize(element.clientWidth, element.clientHeight);
    const stopResize = observeResize(element, ([entry]) => {
      if (entry) resize(entry.contentRect.width, entry.contentRect.height);
    });
    return () => {
      stopResize();
      canvasRef.current = null;
    };
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- React's wheel listener is passive, and the canvas must keep the page from scrolling
  useEffect(() => {
    const element = canvasRef.current;
    if (element === null) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      onCanvasWheel(event, element.getBoundingClientRect());
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, []);

  const startPan = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || event.target !== event.currentTarget) return;
    if (!isPreview && selection !== null) {
      postToDesignFrame(frameOf(selection.boardId, "canvas"), { type: "select", elementId: null });
      setSelection(null);
    }
    const origin = { x: event.clientX, y: event.clientY, view: shown };
    event.currentTarget.setPointerCapture(event.pointerId);
    setPanning(true);
    const target = event.currentTarget;
    const onMove = (move: PointerEvent) =>
      setView({
        ...origin.view,
        x: origin.view.x + move.clientX - origin.x,
        y: origin.view.y + move.clientY - origin.y,
      });
    const onUp = () => {
      setPanning(false);
      target.removeEventListener("pointermove", onMove);
      target.removeEventListener("pointerup", onUp);
      target.removeEventListener("pointercancel", onUp);
    };
    target.addEventListener("pointermove", onMove);
    target.addEventListener("pointerup", onUp);
    target.addEventListener("pointercancel", onUp);
  };

  const deleteBoard = async (board: DesignBoard) => {
    if (selection?.boardId === board.id) setSelection(null);
    if (fullscreenBoardId === board.id) {
      setFullscreenBoardId(null);
      setFullscreenSelection(null);
    }
    const result = await removeBoard({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, boardId: board.id },
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      reportFailure(gt`Board not deleted`, error instanceof Error ? error.message : String(error));
    }
  };

  const zoomBy = (factor: number) =>
    setView(zoomAt(shown, factor, { x: size.width / 2, y: size.height / 2 }));

  const attachToComposer = (
    board: DesignBoard | null,
    comment: string,
    element: DesignSelectedElement | null,
    options?: ComposerContextAddOptions,
  ) => attachDesignRequest(props.composerDraftTarget, board, comment, element, options);

  const requestCode = (
    board: DesignBoard,
    target: DesignCodeTarget,
    element: DesignSelectedElement | null,
  ) => {
    attachToComposer(
      board,
      designCodeRequest(target, element === null ? "board" : "element"),
      element,
    );
    toastManager.add({
      type: "success",
      title: gt`Code request added to your message`,
      description: gt`Send it when you're ready.`,
    });
  };

  const addComment = (comment: string, surface: DesignSurface = "canvas") => {
    const activeSelection =
      surface === "fullscreen" ? editableFullscreenSelection : editableSelection;
    const activeBoard = surface === "fullscreen" ? fullscreenBoard : selectedBoard;
    if (activeSelection === null || activeBoard === undefined) return;
    attachToComposer(activeBoard, comment, activeSelection.element);
    postToDesignFrame(frameOf(activeSelection.boardId, surface), {
      type: "select",
      elementId: null,
    });
    if (surface === "fullscreen") setFullscreenSelection(null);
    else setSelection(null);
  };

  const pinComment = async (text: string, surface: DesignSurface) => {
    const activeSelection =
      surface === "fullscreen" ? editableFullscreenSelection : editableSelection;
    const activeBoard = surface === "fullscreen" ? fullscreenBoard : selectedBoard;
    if (activeSelection === null || activeBoard === undefined) return false;
    const pinned = await designComments.addComment({
      boardId: activeBoard.id,
      ...commentTarget(activeBoard, activeSelection.element),
      text,
    });
    if (!pinned) return false;
    setShowPins(true);
    if (!isStillSelected(surface, activeSelection)) return true;
    if (surface === "fullscreen") {
      cancelFullscreenSelection();
      fullscreenFocusRef.current?.();
    } else clearCanvasSelection(activeBoard.id);
    return true;
  };

  const commentActions = {
    canWrite,
    onStatus: (comment: DesignComment, status: DesignComment["status"]) =>
      void designComments.setCommentStatus(comment.id, status),
    onDelete: (comment: DesignComment) => void designComments.removeComment(comment.id),
    onAddToMessage: (comment: DesignComment) => sendComments([comment]),
  };

  const sendComments = (comments: ReadonlyArray<DesignComment>) => {
    const boardIds = new Set(comments.map((comment) => comment.boardId));
    const board =
      boardIds.size === 1 ? placed.find((candidate) => boardIds.has(candidate.id)) : undefined;
    attachToComposer(board ?? null, commentsRequest(comments), null);
    toastManager.add({ type: "success", title: gt`Comments added to your message` });
  };

  // Another device may have resolved some since the list was shown.
  const sendOpenComments = async () => {
    const latest = await designComments.latest();
    const open = latest?.filter((comment) => comment.status === "open") ?? [];
    if (open.length === 0) return false;
    sendComments(open);
    return true;
  };

  const focusComment = (comment: DesignComment) => {
    const board = placed.find((candidate) => candidate.id === comment.boardId);
    if (board === undefined) return;
    if (isPreview) changePreviewWidth(null);
    setView(viewAtComment(shown, size, board, comment));
    setShowPins(true);
    setOpenCommentId(comment.id);
  };

  const clearCanvasSelection = (boardId: DesignBoardId) => {
    postToDesignFrame(frameOf(boardId, "canvas"), { type: "select", elementId: null });
    setSelection(null);
  };

  const cancelFullscreenSelection = () => {
    if (fullscreenSelection !== null) {
      postToDesignFrame(frameOf(fullscreenSelection.boardId, "fullscreen"), {
        type: "select",
        elementId: null,
      });
      setFullscreenSelection(null);
    }
  };

  const postToSelection = (surface: DesignSurface, message: Record<string, unknown>) => {
    const active = surface === "fullscreen" ? editableFullscreenSelection : editableSelection;
    if (active === null) return;
    postToDesignFrame(frameOf(active.boardId, surface), {
      ...message,
      elementId: active.element.id,
    });
  };

  const applyStyle = (surface: DesignSurface, changes: ReadonlyArray<DesignStyleChange>) =>
    postToSelection(surface, { type: "style", changes });

  const clearSurfaceSizes = (surface: DesignSurface) =>
    setReportedSizes((current) => {
      const prefix = `${surface}:`;
      let changed = false;
      const next = new Map<string, ReportedFrameSize>();
      for (const [key, value] of current) {
        if (key.startsWith(prefix)) changed = true;
        else next.set(key, value);
      }
      return changed ? next : current;
    });

  const changePreviewWidth = (nextWidth: number | null) => {
    if (nextWidth === previewWidth) return;
    if (nextWidth === null) {
      if (selection !== null) {
        postToDesignFrame(frameOf(selection.boardId, "canvas"), {
          type: "select",
          elementId: null,
        });
        setSelection(null);
      }
      setPreviewScope("all");
    }
    setPreviewWidth(nextWidth);
    setView(null);
  };

  const changePreviewScope = (nextScope: DesignPreviewScope) => {
    setPreviewScope(nextScope);
    if (previewWidth !== null) setView(null);
  };

  const changeFullscreenPreviewWidth = (nextWidth: number | null) => {
    if (nextWidth === fullscreenPreviewWidth) return;
    cancelFullscreenSelection();
    setFullscreenPreviewWidth(nextWidth);
  };

  // Undo and redo reach the board last edited; inside a board's frame its own bridge handles them.
  const forwardHistoryKey = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const key = event.key.toLowerCase();
    if (!(event.metaKey || event.ctrlKey) || (key !== "z" && key !== "y")) return;
    const edited = lastEdited.current;
    if (
      !canWrite ||
      (fullscreenBoard === undefined ? isPreview : fullscreenPreviewWidth !== null) ||
      edited === null ||
      // With a board open full screen, the canvas behind it isn't what the user is looking at.
      (fullscreenBoard !== undefined &&
        (edited.surface !== "fullscreen" || edited.boardId !== fullscreenBoard.id)) ||
      isEditableFocused(event.target)
    ) {
      return;
    }
    event.preventDefault();
    const { surface, boardId } = edited;
    postToDesignFrame(frameOf(boardId, surface), {
      type: key === "y" || event.shiftKey ? "redo" : "undo",
    });
  };

  const activeSelection =
    !isPreview &&
    editableSelection !== null &&
    !editableSelection.editing &&
    selectedBoard !== undefined &&
    size.width > 0 &&
    size.height > 0
      ? { board: selectedBoard, element: editableSelection.element }
      : null;

  const selectionTopLeft =
    activeSelection === null
      ? null
      : boardPointInView(shown, activeSelection.board, {
          x: activeSelection.element.rect.x,
          y: activeSelection.element.rect.y,
        });

  const selectionLayout =
    activeSelection === null || selectionTopLeft === null
      ? null
      : layoutDesignSelectionOverlays({
          element: {
            left: selectionTopLeft.x,
            top: selectionTopLeft.y,
            width: activeSelection.element.rect.width * shown.zoom,
            height: activeSelection.element.rect.height * shown.zoom,
          },
          viewport: size,
          hasCommentBox: canWrite,
        });

  const dotStep = gridStep(shown.zoom);
  const tidyLabel = gt({ context: "verb, arranges design boards into neat rows" })`Tidy up`;
  const fixedWidthLabel = gt`Doesn't adapt to this width`;
  const trimmedLabel = gt`Earlier history trimmed`;
  const previewWidthLabel = previewWidth === null ? null : gt`${{ width: previewWidth }}px`;

  return (
    <div
      ref={observeCanvas}
      className={cn(
        "relative size-full touch-none overflow-hidden bg-muted/40 select-none",
        panning || draggingBoardId !== null ? "cursor-grabbing" : "cursor-grab",
      )}
      style={{
        backgroundImage:
          "radial-gradient(circle, color-mix(in srgb, var(--color-muted-foreground) 28%, transparent) 1px, transparent 1px)",
        backgroundSize: `${dotStep}px ${dotStep}px`,
        backgroundPosition: `${shown.x}px ${shown.y}px`,
      }}
      onPointerDown={startPan}
      onKeyDown={forwardHistoryKey}
    >
      <div
        className={cn(
          "absolute top-0 left-0 origin-top-left",
          (historical || panning || draggingBoardId !== null) && "pointer-events-none",
        )}
        style={
          {
            transform: `translate(${shown.x}px, ${shown.y}px) scale(${shown.zoom})`,
            "--design-zoom": shown.zoom,
          } as CSSProperties
        }
      >
        {canvasItems.map(({ board, frame }) => (
          <DesignBoardFrame
            key={`${board.id}:${board.createdAt}`}
            environmentId={threadRef.environmentId}
            board={frame}
            snapshotId={props.snapshots?.get(board.id)?.snapshotId}
            selected={selectedBoard === board}
            ownRevisions={ownRevisions.get(ownRevisionKey("canvas", board))}
            reload={reloads.get(board.id) ?? 0}
            locked={!canWrite || isPreview}
            frames={frames}
            surface="canvas"
          />
        ))}
      </div>
      <DesignSnapGuides guides={isPreview ? [] : guides} view={shown} />
      {canvasItems.map(({ board, frame, fixedWidth }) => {
        const corner = boardPointInView(shown, frame, { x: 0, y: 0 });
        const label = boardLabel(frame, displayBoards, shown.zoom);
        const trimmed = props.snapshots?.get(board.id)?.historyTrimmed;
        const notice = trimmed ? trimmedLabel : fixedWidth ? fixedWidthLabel : null;
        return (
          <div
            key={board.id}
            className={cn(
              "group absolute flex touch-none items-center gap-1 px-0.5 text-muted-foreground text-xs",
              label.showTitle && "pb-0.5",
              canDrag &&
                (draggingBoardId === board.id
                  ? "cursor-grabbing text-foreground"
                  : "cursor-grab hover:text-foreground"),
              selectedBoard === board && "text-foreground",
            )}
            style={{
              left: corner.x,
              top: corner.y - label.height,
              height: label.height,
              width: label.width,
            }}
            onPointerDown={canDrag ? (event) => startMove(board, event, shown) : undefined}
          >
            {canDrag && label.showGrip ? (
              <GripVerticalIcon
                className={cn(
                  "size-3 shrink-0 transition-opacity",
                  draggingBoardId === board.id
                    ? "opacity-100"
                    : "opacity-45 group-hover:opacity-90",
                )}
                aria-hidden="true"
              />
            ) : null}
            <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
              {/* Too small for its title, the strip still names its board on hover. */}
              <SharedTooltipTrigger
                render={
                  <span
                    className={cn("min-w-0 truncate", !label.showTitle && "flex-1 self-stretch")}
                  />
                }
                label={trimmed ? `${board.title} · ${trimmedLabel}` : board.title}
              >
                {label.showTitle ? board.title : null}
              </SharedTooltipTrigger>
              {label.showTitle && previewWidthLabel !== null ? (
                <span className="shrink-0 text-muted-foreground tabular-nums">
                  {previewWidthLabel}
                </span>
              ) : null}
              {label.showTitle && notice ? (
                label.width >= BOARD_BADGE_MIN_WIDTH ? (
                  <Badge size="sm" variant="secondary">
                    {notice}
                  </Badge>
                ) : (
                  <SharedTooltipTrigger
                    render={<span role="img" aria-label={notice} className="flex shrink-0" />}
                    label={notice}
                  >
                    {trimmed ? (
                      <HistoryIcon className="size-3.5" />
                    ) : (
                      <MoveHorizontalIcon className="size-3.5" />
                    )}
                  </SharedTooltipTrigger>
                )
              ) : null}
            </div>
            {!historical && (
              <span
                className={cn(
                  "pointer-events-none absolute end-0 flex cursor-default items-center gap-1 rounded-lg bg-background p-0.5 opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 has-focus-visible:pointer-events-auto has-focus-visible:opacity-100 has-data-popup-open:pointer-events-auto has-data-popup-open:opacity-100",
                  label.actionsInside ? "bottom-0.5" : "bottom-full",
                )}
                onPointerDown={(event) => event.stopPropagation()}
              >
                <DesignBoardHoverActions
                  environmentId={threadRef.environmentId}
                  board={board}
                  canWrite={canWrite && !isPreview}
                  onFullscreen={() => {
                    setFullscreenSelection(null);
                    setFullscreenPreviewWidth(previewWidth);
                    clearSurfaceSizes("fullscreen");
                    setFullscreenBoardId(board.id);
                  }}
                  onDelete={() => setDeleting(board)}
                  onCode={(target) => requestCode(board, target, null)}
                />
              </span>
            )}
          </div>
        );
      })}
      {canPin && showPins && !isPreview && fullscreenBoard === undefined ? (
        <DesignCommentPins
          view={shown}
          boards={placed}
          comments={designComments.comments}
          numbers={commentNumbersById}
          showResolved={false}
          openId={openCommentId}
          onOpenChange={setOpenCommentId}
          {...commentActions}
        />
      ) : null}
      {activeSelection !== null && selectionLayout !== null ? (
        <DesignElementActions
          environmentId={threadRef.environmentId}
          board={activeSelection.board}
          element={activeSelection.element}
          left={selectionLayout.actions.left}
          top={selectionLayout.actions.top}
          onSelectParent={() => postToSelection("canvas", { type: "parent" })}
        />
      ) : null}
      {activeSelection !== null && selectionLayout !== null && selectionLayout.comment !== null ? (
        <DesignCommentBox
          key={`${activeSelection.board.id}:${activeSelection.element.id}`}
          element={activeSelection.element}
          left={selectionLayout.comment.left}
          top={selectionLayout.comment.top}
          onSubmit={addComment}
          onPin={canPin ? (comment) => pinComment(comment, "canvas") : undefined}
          onStyle={(changes) => applyStyle("canvas", changes)}
          onCode={(target) => {
            requestCode(activeSelection.board, target, activeSelection.element);
            clearCanvasSelection(activeSelection.board.id);
          }}
          onCancel={() => clearCanvasSelection(activeSelection.board.id)}
        />
      ) : null}
      <div
        className="absolute end-3 bottom-3 flex items-center gap-0.5 rounded-lg border bg-popover p-0.5 shadow-sm"
        onPointerDown={(event) => event.stopPropagation()}
      >
        {props.showTimeTravel ? (
          <SharedTooltipTrigger
            label={gt`Time travel`}
            render={
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Time travel`}
                onClick={() => setTimeTravelThread(threadRef)}
              />
            }
          >
            <HistoryIcon />
          </SharedTooltipTrigger>
        ) : null}
        {canPin ? (
          <DesignCommentsMenu
            boards={placed}
            comments={designComments.comments}
            numbers={commentNumbersById}
            showPins={showPins}
            onShowPinsChange={setShowPins}
            onFocus={focusComment}
            onSendOpen={sendOpenComments}
            onOpen={designComments.reload}
          />
        ) : null}
        {canEditStyleSets ? (
          <DesignStylesButton
            threadRef={threadRef}
            boards={placed}
            canWrite={canWrite}
            onAttachRequest={(request) =>
              // A pending question owns the caret; a style request belongs in the thread draft.
              attachToComposer(null, request, null, { insertAtCaret: false })
            }
          />
        ) : null}
        {canPin || canEditStyleSets || props.showTimeTravel ? (
          <span className="mx-0.5 h-4 w-px bg-border" aria-hidden="true" />
        ) : null}
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt`Zoom out`}
          onClick={() => zoomBy(1 / 1.25)}
        >
          <MinusIcon />
        </Button>
        <span className="w-10 text-center text-muted-foreground text-xs tabular-nums">
          {Math.round(shown.zoom * 100)}%
        </span>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt`Zoom in`}
          onClick={() => zoomBy(1.25)}
        >
          <PlusIcon />
        </Button>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt`Fit all boards`}
          onClick={() => setView(null)}
        >
          <MaximizeIcon />
        </Button>
        {canWrite ? (
          <SharedTooltipTrigger
            label={tidyLabel}
            render={
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={tidyLabel}
                disabled={isPreview || !canTidy || tidying}
                onClick={() => void tidyBoards()}
              />
            }
          >
            <LayoutGridIcon />
          </SharedTooltipTrigger>
        ) : null}
        {!historical && (
          <>
            <Separator orientation="vertical" className="mx-0.5 h-4" />
            <DesignPreviewSizeMenu
              width={previewWidth}
              onWidthChange={changePreviewWidth}
              scope={effectivePreviewScope}
              canPreviewSelected={canPreviewSelected}
              onScopeChange={changePreviewScope}
              side="top"
            />
          </>
        )}
      </div>
      <DeleteBoardDialog
        board={deleting}
        onClose={() => setDeleting(null)}
        onDelete={deleteBoard}
      />
      {fullscreenBoard !== undefined && fullscreenDisplayBoard !== undefined ? (
        <DesignBoardFullscreen
          environmentId={threadRef.environmentId}
          boards={placed}
          board={fullscreenBoard}
          selection={editableFullscreenSelection}
          canWrite={canWrite}
          previewWidth={fullscreenPreviewWidth}
          reportedSize={fullscreenReportedSize}
          frames={frames}
          zoomRef={fullscreenZoom}
          focusRef={fullscreenFocusRef}
          frame={
            <DesignBoardFrame
              key={`${fullscreenBoard.id}:${fullscreenBoard.createdAt}`}
              environmentId={threadRef.environmentId}
              board={fullscreenDisplayBoard}
              selected={fullscreenPreviewWidth === null && editableFullscreenSelection !== null}
              ownRevisions={ownRevisions.get(ownRevisionKey("fullscreen", fullscreenBoard))}
              reload={reloads.get(fullscreenBoard.id) ?? 0}
              locked={!canWrite || fullscreenPreviewWidth !== null}
              frames={frames}
              surface="fullscreen"
            />
          }
          commentBox={
            fullscreenPreviewWidth === null &&
            editableFullscreenSelection !== null &&
            !editableFullscreenSelection.editing &&
            canWrite ? (
              <DesignCommentBox
                key={`${editableFullscreenSelection.boardId}:${editableFullscreenSelection.element.id}`}
                element={editableFullscreenSelection.element}
                left={0}
                top={0}
                onSubmit={(comment) => {
                  addComment(comment, "fullscreen");
                  fullscreenFocusRef.current?.();
                }}
                onPin={canPin ? (comment) => pinComment(comment, "fullscreen") : undefined}
                onStyle={(changes) => applyStyle("fullscreen", changes)}
                onCode={(target) => {
                  requestCode(fullscreenBoard, target, editableFullscreenSelection.element);
                  cancelFullscreenSelection();
                  fullscreenFocusRef.current?.();
                }}
                onCancel={() => {
                  cancelFullscreenSelection();
                  fullscreenFocusRef.current?.();
                }}
              />
            ) : null
          }
          renderOverlay={(view) =>
            showPins && fullscreenPreviewWidth === null ? (
              <DesignCommentPins
                view={view}
                boards={[fullscreenBoard]}
                comments={designComments.comments}
                numbers={commentNumbersById}
                showResolved={false}
                openId={openCommentId}
                onOpenChange={setOpenCommentId}
                {...commentActions}
              />
            ) : null
          }
          onPreviewWidthChange={changeFullscreenPreviewWidth}
          onSelectBoard={(nextBoardId) => {
            setFullscreenSelection(null);
            clearSurfaceSizes("fullscreen");
            setFullscreenBoardId(nextBoardId);
          }}
          onCancelSelection={cancelFullscreenSelection}
          onSelectParent={() => postToSelection("fullscreen", { type: "parent" })}
          onCode={(target) => requestCode(fullscreenBoard, target, null)}
          onClose={() => {
            setFullscreenSelection(null);
            setFullscreenPreviewWidth(null);
            clearSurfaceSizes("fullscreen");
            setFullscreenBoardId(null);
          }}
        />
      ) : null}
    </div>
  );
}

function DeleteBoardDialog(props: {
  readonly board: DesignBoard | null;
  readonly onClose: () => void;
  readonly onDelete: (board: DesignBoard) => void;
}) {
  const gt = useGT();
  const { board } = props;
  return (
    <AlertDialog
      open={board !== null}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>{gt`Delete this board?`}</AlertDialogTitle>
          <AlertDialogDescription>
            {gt`"${{ title: board?.title ?? "" }}" and your text edits on it will be gone. The agent can draw it again if you ask.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" />}>{gt`Cancel`}</AlertDialogClose>
          <Button
            variant="destructive"
            onClick={() => {
              if (board !== null) props.onDelete(board);
              props.onClose();
            }}
          >
            {gt`Delete board`}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

interface FrameDocument {
  readonly key: string;
  readonly src: string;
}

function DesignBoardFrame(props: {
  readonly environmentId: EnvironmentId;
  readonly board: DesignBoard;
  readonly snapshotId?: number | undefined;
  readonly selected: boolean;
  readonly ownRevisions: ReadonlySet<number> | undefined;
  readonly reload: number;
  readonly locked: boolean;
  readonly frames: React.RefObject<Map<Window, DesignFrameEntry>>;
  readonly surface: DesignSurface;
}) {
  const { board } = props;
  const assetUrl = useLongLivedAssetUrl(props.environmentId, {
    _tag: "design-board",
    threadId: board.threadId,
    boardId: board.id,
    ...(props.snapshotId === undefined ? {} : { snapshotId: props.snapshotId }),
  });
  const [documents, setDocuments] = useState<{
    readonly revision: number;
    readonly shown: FrameDocument | null;
    readonly pending: FrameDocument | null;
  }>({
    revision: board.revision,
    shown: null,
    pending: null,
  });
  const revision = frameRevision({
    loaded: documents.revision,
    current: board.revision,
    own: props.ownRevisions ?? new Set(),
  });
  const key =
    props.snapshotId === undefined
      ? `${revision}:${props.reload}:${props.locked}`
      : `snapshot:${props.snapshotId}`;
  if (key !== (documents.pending ?? documents.shown)?.key && assetUrl._tag === "Success") {
    const url = new URL(assetUrl.url);
    url.searchParams.set("r", String(revision));
    if (props.reload > 0) url.searchParams.set("n", String(props.reload));
    if (props.locked) url.searchParams.set("ro", "1");
    setDocuments({
      revision,
      shown: documents.shown,
      pending: documents.shown?.key === key ? null : { key, src: url.href },
    });
  }

  const { frames, surface } = props;
  const register = (frame: HTMLIFrameElement) => {
    const window = frame.contentWindow;
    if (window === null) return;
    frames.current.set(window, { boardId: board.id, surface });
    return () => {
      frames.current.delete(window);
    };
  };
  // The previous revision stays on screen until the next one has loaded.
  const promote = (document: FrameDocument) =>
    setDocuments((current) =>
      current.pending?.key === document.key
        ? { ...current, shown: document, pending: null }
        : current,
    );

  return (
    <div
      className="absolute overflow-hidden bg-white"
      style={{
        left: board.x,
        top: board.y,
        width: board.width,
        height: board.height,
        // Divided by the zoom so the outline keeps its screen width at any zoom.
        boxShadow: props.selected
          ? "0 0 0 calc(2px / var(--design-zoom)) var(--color-primary)"
          : "0 0 0 calc(1px / var(--design-zoom)) var(--color-border), 0 calc(4px / var(--design-zoom)) calc(16px / var(--design-zoom)) rgb(0 0 0 / 0.16)",
      }}
    >
      {[documents.shown, documents.pending].map((document) =>
        document === null ? null : (
          <iframe
            key={document.key}
            ref={register}
            src={document.src}
            onLoad={() => promote(document)}
            title={board.title}
            inert={props.snapshotId !== undefined}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            className={cn(
              "absolute inset-0 size-full border-0",
              document === documents.pending &&
                documents.shown !== null &&
                "pointer-events-none opacity-0",
            )}
          />
        ),
      )}
    </div>
  );
}

function DesignCommentBox(props: {
  readonly element: DesignSelectedElement;
  readonly left: number;
  readonly top: number;
  readonly onSubmit: (comment: string) => void;
  /** Absent where the server can't keep pinned comments. Resolves whether the comment was pinned. */
  readonly onPin: ((comment: string) => Promise<boolean>) | undefined;
  readonly onStyle: (changes: ReadonlyArray<DesignStyleChange>) => void;
  readonly onCode: (target: DesignCodeTarget) => void;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
  const [comment, setComment] = useState("");
  const [pinning, setPinning] = useState(false);
  const submit = () => {
    if (comment.trim() !== "") props.onSubmit(comment.trim());
  };
  const pinLabel = gt`Pin to the board`;
  const { onPin } = props;
  return (
    <div
      className="absolute flex cursor-default flex-col gap-2 rounded-lg border bg-popover p-2 shadow-lg"
      style={{ left: props.left, top: props.top, width: DESIGN_COMMENT_BOX_WIDTH }}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <div className="truncate text-muted-foreground text-xs">
        <span className="font-mono">{props.element.tagName}</span>
        {props.element.text === "" ? null : ` · ${props.element.text}`}
      </div>
      {/* An older server's boards don't report styles, and can't save them either. */}
      {props.element.style === undefined ? null : (
        <DesignFormatBar style={props.element.style} onChange={props.onStyle} />
      )}
      <Textarea
        size="sm"
        value={comment}
        maxLength={DESIGN_COMMENT_TEXT_MAX_CHARS}
        readOnly={pinning}
        placeholder={gt`What should change here?`}
        onChange={(event) => setComment(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            submit();
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            props.onCancel();
          }
        }}
      />
      <div className="flex items-center gap-1">
        <DesignCodeMenu compact={false} onChoose={props.onCode} />
        <span className="flex-1" />
        {onPin === undefined ? null : (
          <SharedTooltipTrigger
            label={pinLabel}
            render={
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={pinLabel}
                disabled={comment.trim() === "" || pinning}
                onClick={async () => {
                  setPinning(true);
                  if (!(await onPin(comment.trim()))) setPinning(false);
                }}
              />
            }
          >
            <PinIcon />
          </SharedTooltipTrigger>
        )}
        <Button size="xs" variant="ghost" onClick={props.onCancel}>
          {gt`Cancel`}
        </Button>
        <Button size="xs" disabled={comment.trim() === ""} onClick={submit}>
          {gt`Add to message`}
        </Button>
      </div>
    </div>
  );
}
