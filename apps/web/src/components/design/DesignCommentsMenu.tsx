import type { DesignBoard, DesignComment } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { CheckIcon, MessageSquareTextIcon, SendIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Switch } from "../ui/switch";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { sortComments } from "./designComments.logic";

type CommentFilter = "open" | "resolved" | "all";

/** Every pinned comment on the canvas, with a way to jump to each and hand the open ones to the agent. */
export function DesignCommentsMenu(props: {
  readonly boards: ReadonlyArray<DesignBoard>;
  readonly comments: ReadonlyArray<DesignComment>;
  readonly numbers: ReadonlyMap<string, number>;
  readonly showPins: boolean;
  readonly onShowPinsChange: (show: boolean) => void;
  readonly onFocus: (comment: DesignComment) => void;
  /** Resolves false when nothing was sent, so the menu stays open on the refreshed list. */
  readonly onSendOpen: () => Promise<boolean>;
  /** Comments change on other devices without a board changing, so the list reloads when shown. */
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<CommentFilter>("open");
  const [sending, setSending] = useState(false);
  const openComments = props.comments.filter((comment) => comment.status === "open");
  const shown = sortComments(
    props.comments.filter((comment) => filter === "all" || comment.status === filter),
    props.boards,
  );
  const label = gt`Comments`;
  const titleOf = (comment: DesignComment) =>
    props.boards.find((board) => board.id === comment.boardId)?.title ?? comment.boardId;

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) props.onOpen();
      }}
    >
      <SharedTooltipTrigger
        render={
          <PopoverTrigger
            render={<Button size="xs" variant={open ? "secondary" : "ghost"} aria-label={label} />}
          />
        }
        label={label}
      >
        <MessageSquareTextIcon />
        {openComments.length > 0 ? (
          <span className="tabular-nums">{openComments.length}</span>
        ) : null}
      </SharedTooltipTrigger>
      <PopoverPopup side="top" align="center" width="md" padding="none">
        <div className="flex items-center gap-2 border-b px-3 py-2">
          <span className="me-auto font-medium text-sm">{label}</span>
          <ToggleGroup
            value={[filter]}
            onValueChange={(next) => {
              const value = next[0];
              if (value === "open" || value === "resolved" || value === "all") setFilter(value);
            }}
          >
            <Toggle value="open">{gt({ context: "filter for design comments" })`Open`}</Toggle>
            <Toggle value="resolved">
              {gt({ context: "filter for design comments" })`Resolved`}
            </Toggle>
            <Toggle value="all">{gt({ context: "filter for design comments" })`All`}</Toggle>
          </ToggleGroup>
        </div>
        {shown.length === 0 ? (
          <p className="px-3 py-6 text-center text-muted-foreground text-sm">
            {filter === "resolved"
              ? gt`No resolved comments yet.`
              : gt`Select an element and pin a comment to keep it on the board until it's resolved.`}
          </p>
        ) : (
          <ul className="max-h-80 overflow-y-auto py-1">
            {shown.map((comment) => (
              <li key={comment.id}>
                <button
                  type="button"
                  className="flex w-full items-start gap-2.5 px-3 py-2 text-start outline-none hover:bg-accent focus-visible:bg-accent"
                  onClick={() => {
                    setOpen(false);
                    props.onFocus(comment);
                  }}
                >
                  <span
                    className={cn(
                      "mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full rounded-bl-none font-semibold text-3xs tabular-nums",
                      comment.status === "open"
                        ? "bg-primary text-primary-foreground"
                        : "bg-muted text-muted-foreground",
                    )}
                  >
                    {comment.status === "open" ? (
                      (props.numbers.get(comment.id) ?? "")
                    ) : (
                      <CheckIcon className="size-3" />
                    )}
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="line-clamp-2 text-sm">{comment.text}</span>
                    <span className="truncate text-muted-foreground text-xs">
                      {titleOf(comment)}
                      {comment.elementTag === null ? null : (
                        <>
                          {" · "}
                          <span className="font-mono">{comment.elementTag}</span>
                        </>
                      )}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="flex items-center gap-2 border-t px-3 py-2">
          <label className="me-auto flex shrink-0 items-center gap-2 whitespace-nowrap text-muted-foreground text-xs">
            <Switch size="sm" checked={props.showPins} onCheckedChange={props.onShowPinsChange} />
            {gt`Show pins`}
          </label>
          <Button
            size="xs"
            disabled={openComments.length === 0 || sending}
            onClick={async () => {
              setSending(true);
              const sent = await props.onSendOpen();
              setSending(false);
              if (sent) setOpen(false);
            }}
          >
            <SendIcon />
            {gt`Send open to the agent`}
          </Button>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
