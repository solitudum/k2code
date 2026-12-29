import { useAtomValue } from "@effect/atom-react";
import {
  usageLimitCopy,
  usageReportAtom,
  usageReportBody,
  usageReportResource,
} from "@t3tools/client-runtime/state/usage";
import type { UsageLimitNotice } from "@t3tools/contracts/orchestrationV2";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useMessages } from "gt-react";
import { ArrowUpRightIcon, ChevronDownIcon, CircleStopIcon, TriangleAlertIcon } from "lucide-react";
import { use, useId, useState } from "react";

import { useAssetUrlState } from "../../assets/assetUrls";
import { SideThreadsOpenContext, useSideThreadTrigger } from "../../hooks/useSideThreadTrigger";
import { cn } from "~/lib/utils";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import type { ChatFileAttachment } from "../../types";
import ChatMarkdown from "../ChatMarkdown";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { MessageCopyButton } from "./MessageCopyButton";
import { TimelineRowCtx } from "./timelineRowContext";
import { MESSAGE_HEADING_LEVEL } from "./TimelineRowParts";

export function UsageLimitCard({
  notice,
  file,
}: {
  notice: UsageLimitNotice;
  file: ChatFileAttachment | undefined;
}) {
  const ctx = use(TimelineRowCtx);
  const canOpen = use(SideThreadsOpenContext);
  const trigger = useSideThreadTrigger();
  const [expanded, setExpanded] = useState(false);
  const reportId = useId();
  const copy = usageLimitCopy(
    notice,
    useMessages(),
    notice.resetAt ? formatUpcomingTimestamp(notice.resetAt, ctx.timestampFormat) : undefined,
  );
  const stopped = notice.kind === "limit";
  const resource = file?.downloadable === false ? null : usageReportResource(file);
  const asset = useAssetUrlState(ctx.activeThreadEnvironmentId, expanded ? resource : null);
  const report = useAtomValue(usageReportAtom(asset));
  const failed = asset._tag === "Failure" || AsyncResult.isFailure(report);

  const details = `${copy.reset ? `${copy.reset} ` : ""}${notice.model}: ${notice.task}`;
  const clamped = Boolean(resource) && !expanded;
  const summary = (
    <span className={cn("min-w-0 flex-1", clamped && "truncate")}>
      <span className="font-medium text-foreground">{copy.title}</span>
      <span className="text-muted-foreground"> {details}</span>
    </span>
  );

  return (
    <div className="py-0.5 text-xs">
      <div className="flex min-w-0 items-center gap-2" role="status">
        <span
          className={cn("flex shrink-0 [&>svg]:size-3.5", stopped ? "text-error" : "text-warning")}
        >
          {stopped ? <CircleStopIcon /> : <TriangleAlertIcon />}
        </span>
        {resource ? (
          <button
            type="button"
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-1 text-start"
            aria-expanded={expanded}
            aria-controls={expanded ? reportId : undefined}
            onClick={() => setExpanded(!expanded)}
          >
            {summary}
            <ChevronDownIcon
              aria-label={copy.report}
              className={cn("size-3.5 shrink-0 text-muted-foreground", expanded && "rotate-180")}
            />
          </button>
        ) : (
          <span className="flex min-w-0 flex-1">{summary}</span>
        )}
        <div className="flex shrink-0 items-center">
          {expanded && AsyncResult.isSuccess(report) ? (
            <MessageCopyButton
              text={report.value}
              label={copy.copy}
              size="icon-xs"
              variant="ghost"
            />
          ) : null}
          {canOpen ? (
            <SharedTooltipTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={copy.open}
                  {...trigger((intent) =>
                    ctx.onOpenThread(notice.childThreadId, undefined, intent),
                  )}
                />
              }
              label={<p>{copy.open}</p>}
            >
              <ArrowUpRightIcon className="size-3.5" />
            </SharedTooltipTrigger>
          ) : null}
        </div>
      </div>
      {expanded && resource ? (
        <div
          id={reportId}
          className="ms-5.5 mt-1 min-w-0 rounded-lg border border-border/60 px-3 py-2"
        >
          {AsyncResult.isSuccess(report) ? (
            <ChatMarkdown
              className="text-xs"
              text={usageReportBody(report.value)}
              cwd={ctx.markdownCwd}
              threadRef={ctx.threadRef ?? undefined}
              headingLevelOffset={MESSAGE_HEADING_LEVEL}
            />
          ) : (
            <span role="status" className="text-muted-foreground">
              {failed ? copy.error : copy.loading}
            </span>
          )}
        </div>
      ) : null}
    </div>
  );
}
