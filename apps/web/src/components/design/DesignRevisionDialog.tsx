import { useAtomValue } from "@effect/atom-react";
import {
  designRevisionAuthor,
  designRevisionLabel,
  designRevisionStylesNote,
} from "@t3tools/client-runtime/contract-labels";
import { resolveDesignComparison } from "@t3tools/client-runtime/state/server";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { DesignBoard, DesignBoardId, DesignBoardRevision } from "@t3tools/contracts/design";
import { useGT, useMessages } from "gt-react";
import { ChevronDownIcon, ChevronsLeftRightIcon, Columns2Icon, RotateCcwIcon } from "lucide-react";
import { useState } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { observeResize } from "~/lib/observeResize";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatDateTimeTimestamp } from "~/timestampFormat";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPopup, DialogTitle } from "../ui/dialog";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { DesignBoardFrame } from "./DesignBoardFrame";
import { fitBoardInViewport } from "./designExport.logic";

export function DesignRevisionDialog(props: {
  readonly environmentId: EnvironmentId;
  readonly boards: ReadonlyArray<DesignBoard>;
  readonly initialBoardId: DesignBoardId | undefined;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const { environmentId, boards, onClose } = props;
  const [boardId, setBoardId] = useState(
    props.initialBoardId ?? boards.find((item) => item.revision > 1)?.id ?? boards[0]?.id,
  );
  const board =
    boardId !== undefined
      ? boards.find((item) => item.id === boardId)
      : (boards.find((item) => item.revision > 1) ?? boards[0]);
  const [sideBySide, setSideBySide] = useState(false);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="h-[min(88dvh,64rem)] sm:max-w-6xl">
        <DialogHeader>
          <DialogTitle>{gt`Compare revisions`}</DialogTitle>
        </DialogHeader>
        {boards.length === 0 ? (
          <div className="grid flex-1 place-items-center text-sm text-muted-foreground">{gt`No designs yet`}</div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col gap-3 px-4 pb-4 sm:px-6 sm:pb-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Menu>
                <MenuTrigger render={<Button variant="outline" size="sm" />}>
                  <span className="max-w-[45vw] truncate">{board?.title ?? gt`Design`}</span>
                  <ChevronDownIcon />
                </MenuTrigger>
                <MenuPopup align="start" width="content">
                  {boards.map((entry) => (
                    <MenuItem key={entry.id} onClick={() => setBoardId(entry.id)}>
                      <span className="max-w-72 truncate">{entry.title}</span>
                    </MenuItem>
                  ))}
                </MenuPopup>
              </Menu>
              <ToggleGroup
                value={[sideBySide ? "split" : "slider"]}
                onValueChange={([mode]) => {
                  if (mode) setSideBySide(mode === "split");
                }}
              >
                <Toggle value="slider">
                  <ChevronsLeftRightIcon />
                  {gt`Slider`}
                </Toggle>
                <Toggle value="split">
                  <Columns2Icon />
                  {gt`Side by side`}
                </Toggle>
              </ToggleGroup>
            </div>
            {board ? (
              <BoardHistory
                key={`${board.id}:${board.createdAt}`}
                environmentId={environmentId}
                board={board}
                sideBySide={sideBySide}
                onClose={onClose}
              />
            ) : (
              <p>{gt`Design history is unavailable.`}</p>
            )}
          </div>
        )}
      </DialogPopup>
    </Dialog>
  );
}

interface HistoryProps {
  readonly environmentId: EnvironmentId;
  readonly board: DesignBoard;
  readonly sideBySide: boolean;
  readonly onClose: () => void;
}

function BoardHistory(props: HistoryProps) {
  const gt = useGT();
  const { environmentId, board } = props;
  const { data, error, refresh, isPending } = useEnvironmentQuery(
    serverEnvironment.designRevisions({
      environmentId,
      input: { threadId: board.threadId, boardId: board.id },
    }),
  );
  if (error || !data?.[0])
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 text-sm">
        {error || data ? (
          <>
            {error ?? gt`Design history is unavailable.`}
            <Button variant="outline" onClick={refresh}>{gt`Retry`}</Button>
          </>
        ) : (
          <Spinner />
        )}
      </div>
    );
  return (
    <Comparison
      refreshing={isPending}
      {...props}
      revisions={data}
      current={data[0]}
      onRefresh={refresh}
    />
  );
}

function Comparison(
  props: HistoryProps & {
    readonly revisions: ReadonlyArray<DesignBoardRevision>;
    readonly current: DesignBoardRevision;
    readonly refreshing: boolean;
    readonly onRefresh: () => void;
  },
) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, board, revisions, current, onRefresh, refreshing } = props;
  const canRestore = useAtomValue(
    serverEnvironment.restoreDesignRevision.permissionAtom(environmentId),
  );
  const restore = useAtomCommand(serverEnvironment.restoreDesignRevision, { reportFailure: false });
  const [beforeRevision, setBeforeRevision] = useState<number>();
  const [afterRevision, setAfterRevision] = useState<number>();
  const { before, after } = resolveDesignComparison(
    revisions,
    current,
    beforeRevision,
    afterRevision,
  );
  const [targetId, setTargetId] = useState<number | null>(null);
  const target = revisions.find((item) => item.snapshotId === targetId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const stale = current.revision !== board.revision || current.createdAt !== board.createdAt;
  const confirm = async () => {
    if (!target || stale || !canRestore || busy || refreshing) return;
    setBusy(true);
    const result = await restore({
      environmentId,
      input: {
        threadId: board.threadId,
        boardId: board.id,
        snapshotId: target.snapshotId,
        baseRevision: current.revision,
      },
    });
    setBusy(false);
    setTargetId(null);
    if (result._tag === "Success") props.onClose();
    else setError(formatEnvironmentQueryError(result.cause, m));
  };
  const requestRestore = canRestore && !stale && !refreshing ? setTargetId : undefined;
  const confirmation = gt`This creates a new revision. You can restore the current revision later.`;
  return (
    <>
      {stale || error ? (
        <div role="alert" className="flex items-center gap-2 text-sm">
          {stale ? gt`This board changed. Refresh to compare the latest revision.` : error}
          <Button
            size="xs"
            variant="outline"
            onClick={() => {
              setError(null);
              onRefresh();
            }}
          >{gt`Refresh`}</Button>
        </div>
      ) : null}
      {revisions.length < 2 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 text-sm">
          <RevisionDetails revision={current} />
          {gt`No earlier revisions available.`}
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3">
            <RevisionPicker
              label={gt`Before`}
              revision={before}
              revisions={revisions}
              onSelect={setBeforeRevision}
              onRestore={requestRestore}
            />
            <RevisionPicker
              label={gt`After`}
              revision={after}
              revisions={revisions}
              onSelect={setAfterRevision}
              onRestore={requestRestore}
            />
          </div>
          {before.sharedStylesChanged || after.sharedStylesChanged ? (
            <p className="text-sm text-muted-foreground">{m(designRevisionStylesNote)}</p>
          ) : null}
          <ComparisonStage
            environmentId={environmentId}
            before={before}
            after={after}
            sideBySide={props.sideBySide}
          />
        </>
      )}
      <AlertDialog
        open={target !== undefined}
        onOpenChange={(open) => {
          if (!open && !busy) setTargetId(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{gt`Restore revision ${{ number: target?.revision ?? "" }}?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {stale
                ? gt`This board changed. Refresh to compare the latest revision.`
                : target?.sharedStylesChanged
                  ? `${confirmation} ${m(designRevisionStylesNote)}`
                  : confirmation}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose
              disabled={busy}
              render={<Button variant="outline" />}
            >{gt`Cancel`}</AlertDialogClose>
            <Button
              disabled={!canRestore || stale || busy || refreshing}
              onClick={() => void confirm()}
            >
              {busy ? <Spinner /> : null}
              {gt`Restore`}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}

function RevisionDetails({ revision }: { readonly revision: DesignBoardRevision }) {
  const m = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  return (
    <span className="block min-w-0 text-xs text-muted-foreground">
      <span className="block truncate">
        {designRevisionLabel(revision, m)} ({designRevisionAuthor(revision, m)})
      </span>
      <span className="block tabular-nums">
        {formatDateTimeTimestamp(revision.updatedAt, timestampFormat)}
      </span>
    </span>
  );
}

function RevisionPicker(props: {
  readonly label: string;
  readonly revision: DesignBoardRevision;
  readonly revisions: ReadonlyArray<DesignBoardRevision>;
  readonly onSelect: (revision: number) => void;
  readonly onRestore: ((snapshotId: number) => void) | undefined;
}) {
  const gt = useGT();
  const { revision } = props;
  const restoreLabel = gt`Restore revision ${{ number: revision.revision }}`;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex flex-wrap items-center gap-1">
        <Menu>
          <MenuTrigger render={<Button size="sm-multiline" variant="secondary" />}>
            {props.label}: {gt`Revision ${{ revision: revision.revision }}`} <ChevronDownIcon />
          </MenuTrigger>
          <MenuPopup width="content" align="start">
            {props.revisions.map((item) => (
              <MenuItem key={item.snapshotId} onClick={() => props.onSelect(item.revision)}>
                <div className="max-w-72 py-0.5">
                  <span className="font-medium">{gt`Revision ${{ revision: item.revision }}`}</span>
                  <RevisionDetails revision={item} />
                </div>
              </MenuItem>
            ))}
          </MenuPopup>
        </Menu>
        {props.onRestore && revision.revision !== props.revisions[0]?.revision ? (
          <SharedTooltipTrigger
            label={restoreLabel}
            render={
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={restoreLabel}
                onClick={() => props.onRestore?.(revision.snapshotId)}
              />
            }
          >
            <RotateCcwIcon />
          </SharedTooltipTrigger>
        ) : null}
      </div>
      <RevisionDetails revision={revision} />
    </div>
  );
}

function ComparisonStage(props: {
  readonly environmentId: EnvironmentId;
  readonly before: DesignBoardRevision;
  readonly after: DesignBoardRevision;
  readonly sideBySide: boolean;
}) {
  const gt = useGT();
  const [position, setPosition] = useState(50);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const observe = (element: HTMLDivElement) =>
    observeResize(element, ([entry]) => {
      if (!entry) return;
      const { width, height } = entry.contentRect;
      setSize((size) =>
        size.width === width && size.height === height ? size : { width, height },
      );
    });
  const { before, after, sideBySide } = props;
  const width = sideBySide ? size.width / 2 : size.width;
  const fit = fitBoardInViewport(
    { width: Math.max(before.width, after.width), height: Math.max(before.height, after.height) },
    { width, height: size.height },
    12,
  );
  return (
    <div
      ref={observe}
      className="relative min-h-0 flex-1 overflow-hidden rounded-lg border bg-muted/60 select-none [--design-zoom:1]"
      dir="ltr"
    >
      {(["before", "after"] as const).map((side) => {
        const revision = props[side];
        return (
          <div
            key={side}
            className="pointer-events-none absolute inset-y-0 overflow-hidden"
            style={{
              left: sideBySide && side === "after" ? width : 0,
              width,
              clipPath: sideBySide
                ? undefined
                : side === "before"
                  ? `inset(0 ${100 - position}% 0 0)`
                  : `inset(0 0 0 ${position}%)`,
            }}
          >
            <div
              className="absolute origin-top-left"
              style={{
                transform: `translate(${fit.x}px, ${fit.y}px) scale(${fit.scale})`,
              }}
            >
              <DesignBoardFrame
                key={revision.snapshotId}
                environmentId={props.environmentId}
                board={{ ...revision, x: 0, y: 0 }}
                snapshotId={revision.snapshotId}
                locked
              />
            </div>
          </div>
        );
      })}
      {sideBySide ? (
        <div className="absolute inset-y-0 left-1/2 border-l" />
      ) : (
        <>
          <input
            className="peer absolute inset-0 size-full cursor-ew-resize touch-none opacity-0"
            type="range"
            min={0}
            max={100}
            aria-label={gt`Compare revisions`}
            value={position}
            onChange={(event) => setPosition(event.currentTarget.valueAsNumber)}
          />
          <div
            className="pointer-events-none absolute inset-y-0 w-0.5 -translate-x-1/2 bg-primary shadow-md"
            style={{ left: `${position}%` }}
          />
          <div
            className="pointer-events-none absolute top-1/2 grid size-8 -translate-1/2 place-items-center rounded-full border bg-popover text-popover-foreground shadow-md peer-focus-visible:ring-2 peer-focus-visible:ring-inset peer-focus-visible:ring-ring"
            style={{ left: `${position}%` }}
          >
            <ChevronsLeftRightIcon className="size-4" />
          </div>
        </>
      )}
    </div>
  );
}
