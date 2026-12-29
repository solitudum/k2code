import type { DesignBoard, DesignComment, DesignCommentId } from "@t3tools/contracts/design";
import { useGT, useMessages } from "gt-react";
import { CheckIcon, MessageSquarePlusIcon, RotateCcwIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { boardPointInView, canvasPosition, type CanvasView } from "./designCanvas.logic";

/** A pin's size in screen px; it flips inside the board where it would cover the board's label. */
const PIN_SIZE = 24;

export interface DesignCommentActions {
  readonly canWrite: boolean;
  readonly onStatus: (comment: DesignComment, status: DesignComment["status"]) => void;
  readonly onDelete: (comment: DesignComment) => void;
  readonly onAddToMessage: (comment: DesignComment) => void;
}

/** Numbered pins over the boards, each opening its comment. */
export function DesignCommentPins(
  props: DesignCommentActions & {
    readonly view: CanvasView;
    readonly live?: boolean;
    readonly boards: ReadonlyArray<DesignBoard>;
    readonly comments: ReadonlyArray<DesignComment>;
    readonly numbers: ReadonlyMap<string, number>;
    readonly showResolved: boolean;
    readonly openId: DesignCommentId | null;
    readonly onOpenChange: (id: DesignCommentId | null) => void;
  },
) {
  const gt = useGT();
  return props.comments.map((comment) => {
    const board = props.boards.find((candidate) => candidate.id === comment.boardId);
    if (board === undefined) return null;
    if (comment.status === "resolved" && !props.showResolved && props.openId !== comment.id) {
      return null;
    }
    const point = boardPointInView(props.view, board, comment.anchor);
    const corner = boardPointInView(props.view, board, { x: board.width, y: 0 });
    const below = point.y - PIN_SIZE < corner.y;
    const left = point.x + PIN_SIZE > corner.x;
    const number = props.numbers.get(comment.id) ?? 0;
    const open = props.openId === comment.id;
    return (
      <Popover
        key={comment.id}
        open={open}
        onOpenChange={(next) => props.onOpenChange(next ? comment.id : null)}
      >
        <PopoverTrigger
          render={
            <button
              type="button"
              aria-label={gt`Comment ${{ number }} on ${{ board: board.title }}`}
              className={cn(
                "absolute flex size-[24px] items-center justify-center rounded-full font-semibold text-2xs tabular-nums shadow-md ring-2 ring-white outline-none focus-visible:ring-ring",
                !below && "-translate-y-full",
                left && "-translate-x-full",
                below
                  ? left
                    ? "rounded-tr-none"
                    : "rounded-tl-none"
                  : left
                    ? "rounded-br-none"
                    : "rounded-bl-none",
                comment.status === "open"
                  ? "bg-primary text-primary-foreground"
                  : "bg-muted text-muted-foreground",
                open && "ring-primary/40",
              )}
              style={
                props.live
                  ? canvasPosition(board.x + comment.anchor.x, board.y + comment.anchor.y)
                  : { left: point.x, top: point.y }
              }
              onPointerDown={(event) => event.stopPropagation()}
            />
          }
        >
          {comment.status === "open" ? number : <CheckIcon className="size-3" />}
        </PopoverTrigger>
        <PopoverPopup side="right" align="start" width="md" padding="compact">
          <DesignCommentCard
            {...props}
            comment={comment}
            board={board}
            number={number}
            onDone={() => props.onOpenChange(null)}
          />
        </PopoverPopup>
      </Popover>
    );
  });
}

function DesignCommentCard(
  props: DesignCommentActions & {
    readonly comment: DesignComment;
    readonly board: Pick<DesignBoard, "title">;
    readonly number: number;
    readonly onDone: () => void;
  },
) {
  const gt = useGT();
  const m = useMessages();
  const now = Date.parse(useNowMinute());
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const { comment } = props;
  const resolved = comment.status === "resolved";
  const resolvedBy =
    comment.resolvedBy === "agent"
      ? gt`Resolved by the agent`
      : gt({ context: "a design comment" })`Resolved`;

  return (
    <div className="flex flex-col gap-2 text-sm">
      <div className="flex items-center gap-2 text-muted-foreground text-xs">
        <span className="font-medium text-foreground tabular-nums">#{props.number}</span>
        <span className="min-w-0 flex-1 truncate">{props.board.title}</span>
        {resolved ? (
          <Badge variant="success">{resolvedBy}</Badge>
        ) : (
          <span className="shrink-0">{formatRelativeTimeLabel(comment.createdAt, m, now)}</span>
        )}
      </div>
      <p className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words">{comment.text}</p>
      {comment.elementTag === null ? null : (
        <p className="truncate text-muted-foreground text-xs">
          <span className="font-mono">{comment.elementTag}</span>
          {comment.elementText === "" ? null : `: ${comment.elementText}`}
        </p>
      )}
      <div className="flex items-center gap-1">
        {!resolved ? (
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              props.onAddToMessage(comment);
              props.onDone();
            }}
          >
            <MessageSquarePlusIcon />
            {gt`Add to message`}
          </Button>
        ) : null}
        <span className="flex-1" />
        {props.canWrite ? (
          <>
            <Button
              size="xs"
              variant="outline"
              onClick={() => props.onStatus(comment, resolved ? "open" : "resolved")}
            >
              {resolved ? <RotateCcwIcon /> : <CheckIcon />}
              {resolved ? gt`Reopen` : gt({ context: "verb, a design comment" })`Resolve`}
            </Button>
            <Button
              size={confirmingDelete ? "xs" : "icon-xs"}
              variant={confirmingDelete ? "destructive" : "ghost"}
              aria-label={gt`Delete comment`}
              onClick={() => {
                if (!confirmingDelete) {
                  setConfirmingDelete(true);
                  return;
                }
                props.onDelete(comment);
                props.onDone();
              }}
            >
              <Trash2Icon />
              {confirmingDelete ? gt`Delete` : null}
            </Button>
          </>
        ) : null}
      </div>
    </div>
  );
}
