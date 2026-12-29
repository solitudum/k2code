import { useAtomValue } from "@effect/atom-react";
import type { RunId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as DateTime from "effect/DateTime";
import { useGT } from "gt-react";
import {
  ChevronLeftIcon,
  ChevronsLeftIcon,
  ChevronRightIcon,
  FileDiffIcon,
  HistoryIcon,
  PenToolIcon,
  XIcon,
} from "lucide-react";
import { type CSSProperties, type ReactNode, useRef, useState } from "react";

import { setTimeTravelThread } from "~/diffPanelStore";
import { useClientSettings } from "~/hooks/useSettings";
import { isEditableFocused } from "~/lib/editableFocus";
import { useRightPanelStore } from "~/rightPanelStore";
import { canViewDesignHistoryAtom, useDesignBoards } from "~/state/design";
import {
  useQuietThreadProjection,
  useThreadCheckpointSummaries,
  useThreadHistory,
} from "~/state/entities";
import { serverEnvironment } from "~/state/server";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatShortTimestamp } from "~/timestampFormat";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { type TimeTravelTurn, timeTravelTurns } from "./timeTravel.logic";

export default function TimeTravelPanel(props: {
  readonly open: boolean;
  readonly threadRef: ScopedThreadRef;
  readonly surface: "diff" | "design";
  readonly children: (turn: TimeTravelTurn | null) => ReactNode;
}) {
  const gt = useGT();
  const { open, threadRef, surface } = props;
  const { environmentId, threadId } = threadRef;
  const activeRef = open ? threadRef : null;
  const projection = useQuietThreadProjection(activeRef)?.projection;
  const checkpoints = useThreadCheckpointSummaries(activeRef);
  const history = useThreadHistory(activeRef);
  const loadEarlier = useAtomCommand(threadEnvironment.loadEarlierHistory);
  const supportsHistory = useAtomValue(canViewDesignHistoryAtom(environmentId));
  const canRead = useAtomValue(serverEnvironment.designBoardsAt.permissionAtom(environmentId));
  const boards = useDesignBoards(
    threadRef,
    open && surface === "diff" && supportsHistory && canRead,
  );
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const scrubber = useRef<HTMLInputElement>(null);
  const [runId, setRunId] = useState<RunId | null>(null);
  if (!open && runId !== null) setRunId(null);
  const turns = timeTravelTurns(projection?.runs ?? [], projection?.messages ?? [], checkpoints);
  const selected = runId === null ? -1 : turns.findIndex((turn) => turn.runId === runId);
  const index = selected === -1 ? turns.length : selected;
  const turn = turns[index] ?? null;
  const select = (next: number) => {
    setRunId(turns[Math.max(0, next)]?.runId ?? null);
    scrubber.current?.focus({ preventScroll: true });
  };
  const progress = turns.length === 0 ? 1 : index / turns.length;
  const gap = history.gaps?.[0];
  const viewing = turn
    ? gt`Viewing turn ${{ count: turn.number }} (${{ time: formatShortTimestamp(DateTime.formatIso(turn.completedAt), timestampFormat) }})`
    : gt`Now`;
  const description =
    turns.length === 0
      ? gt`No completed turns yet.`
      : turn
        ? turn.label || gt`Completed turn`
        : viewing;
  const loadLabel = gt`Load earlier turns`;
  const switchLabel = surface === "diff" ? gt`Show design canvas` : gt`Show diff`;
  const controls = open && (
    <div className="shrink-0 space-y-1 border-b border-border/60 bg-muted/30 px-2 py-1.5 text-xs">
      <div className="flex items-center gap-1">
        <HistoryIcon className="mx-1 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <span className="min-w-0 flex-1 text-balance font-medium tabular-nums" aria-live="polite">
          {turn ? viewing : gt`Time travel`}
        </span>
        {turn && (
          <Button size="xs" variant="secondary" onClick={() => select(turns.length)}>
            {gt`Back to now`}
          </Button>
        )}
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt`Close time travel`}
          onClick={() => setTimeTravelThread(null)}
        >
          <XIcon />
        </Button>
      </div>
      <div className="flex items-center gap-1.5">
        {history.hasMoreHistory || gap ? (
          <SharedTooltipTrigger
            label={loadLabel}
            render={
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={loadLabel}
                disabled={history.loading}
                onClick={() =>
                  void loadEarlier({
                    environmentId,
                    input: { threadId, ...(gap ? { gapSeamItemId: gap.seamItemId } : {}) },
                  })
                }
              />
            }
          >
            <ChevronsLeftIcon />
          </SharedTooltipTrigger>
        ) : null}
        <Button
          size="icon-xs"
          variant="ghost"
          disabled={index === 0}
          aria-label={gt`Previous turn`}
          onClick={() => select(index - 1)}
        >
          <ChevronLeftIcon />
        </Button>
        <input
          ref={scrubber}
          autoFocus
          className="settings-slider min-w-0 flex-1"
          type="range"
          min={0}
          max={turns.length}
          step={1}
          value={index}
          aria-label={gt`Time travel`}
          aria-valuetext={viewing}
          aria-keyshortcuts="ArrowLeft ArrowRight Escape"
          onChange={(event) => select(event.currentTarget.valueAsNumber)}
          style={
            {
              "--settings-slider-progress": `${progress * 100}%`,
              "--settings-slider-fill-offset": `${0.5 - progress}rem`,
            } as CSSProperties
          }
        />
        <Button
          size="icon-xs"
          variant="ghost"
          disabled={!turn}
          aria-label={gt`Next turn`}
          onClick={() => select(index + 1)}
        >
          <ChevronRightIcon />
        </Button>
      </div>
      <div className="flex min-w-0 items-center gap-2 px-1 text-2xs text-muted-foreground">
        <SharedTooltipTrigger
          label={description}
          render={<span className="min-w-0 flex-1 truncate" />}
        >
          {description}
        </SharedTooltipTrigger>
        {surface === "design" || boards?.length ? (
          <Button
            size="micro"
            variant="ghost"
            onClick={() =>
              useRightPanelStore.getState().open(threadRef, surface === "diff" ? "design" : "diff")
            }
          >
            {surface === "diff" ? <PenToolIcon /> : <FileDiffIcon />}
            {switchLabel}
          </Button>
        ) : null}
      </div>
    </div>
  );
  return (
    <div
      className="flex size-full min-w-0 flex-col"
      onKeyDown={(event) => {
        if (
          !open ||
          event.defaultPrevented ||
          event.metaKey ||
          event.ctrlKey ||
          event.altKey ||
          event.shiftKey ||
          !event.currentTarget.contains(event.target as Node) ||
          isEditableFocused(event.target)
        )
          return;
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        select(index + (event.key === "ArrowLeft" ? -1 : 1));
      }}
    >
      {controls}
      <div className="min-h-0 flex-1">{props.children(turn)}</div>
    </div>
  );
}
