import { useAtomValue } from "@effect/atom-react";
import {
  usageLimitCopy,
  usageReportAtom,
  usageReportBody,
  usageReportResource,
} from "@t3tools/client-runtime/state/usage";
import type { UsageLimitNotice } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useMessages } from "gt-react";
import { ArrowUpRightIcon, ChevronDownIcon, CircleStopIcon, TriangleAlertIcon } from "lucide-react";
import { use, useId, useState } from "react";

import { useAssetUrlState } from "../../assets/assetUrls";
import { SideThreadsOpenContext, useSideThreadTrigger } from "../../hooks/useSideThreadTrigger";
import { formatDateTimeTimestamp } from "../../timestampFormat";
import type { ChatFileAttachment } from "../../types";
import ChatMarkdown from "../ChatMarkdown";
import { Button } from "../ui/button";
import { ComposerBanner } from "./ComposerBanner";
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
    notice.resetAt ? formatDateTimeTimestamp(notice.resetAt, ctx.timestampFormat) : undefined,
  );
  const stopped = notice.kind === "limit";
  const resource = file?.downloadable === false ? null : usageReportResource(file);
  const asset = useAssetUrlState(ctx.activeThreadEnvironmentId, expanded ? resource : null);
  const report = useAtomValue(usageReportAtom(asset));
  const failed = asset._tag === "Failure" || AsyncResult.isFailure(report);

  return (
    <ComposerBanner.Root detached variant={stopped ? "error" : "warning"} density="spacious">
      <ComposerBanner.Row className="items-start">
        <ComposerBanner.Icon
          className={
            stopped ? "pt-0.5 text-error [&>svg]:size-4" : "pt-0.5 text-warning [&>svg]:size-4"
          }
        >
          {stopped ? <CircleStopIcon /> : <TriangleAlertIcon />}
        </ComposerBanner.Icon>
        <ComposerBanner.Content className="flex-col items-start gap-1 wrap-anywhere" role="status">
          <span className="text-sm font-medium text-foreground">{copy.title}</span>
          <span className="text-muted-foreground">
            {notice.model}: {notice.task}
          </span>
          <span className="text-muted-foreground">
            {copy.status} {copy.reset}
          </span>
        </ComposerBanner.Content>
      </ComposerBanner.Row>
      <div className="mt-2 ms-(--composer-banner-icon-column) flex flex-wrap items-center gap-1">
        {resource ? (
          <Button
            size="xs"
            variant="ghost"
            aria-expanded={expanded}
            aria-controls={expanded ? reportId : undefined}
            onClick={() => setExpanded(!expanded)}
          >
            <ChevronDownIcon className={expanded ? "rotate-180" : undefined} />
            {copy.report}
          </Button>
        ) : null}
        {expanded && AsyncResult.isSuccess(report) ? (
          <MessageCopyButton text={report.value} label={copy.copy} variant="ghost" />
        ) : null}
        {canOpen ? (
          <div className="ms-auto">
            <Button
              size="xs"
              variant="outline"
              {...trigger((intent) => ctx.onOpenThread(notice.childThreadId, undefined, intent))}
            >
              {copy.open}
              <ArrowUpRightIcon />
            </Button>
          </div>
        ) : null}
      </div>
      {expanded && resource ? (
        <div id={reportId} className="mt-3 min-w-0 border-t border-border/60 px-1 pt-3">
          {AsyncResult.isSuccess(report) ? (
            <ChatMarkdown
              className="text-sm"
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
    </ComposerBanner.Root>
  );
}
