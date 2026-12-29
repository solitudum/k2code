import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { CrossReviewRuleInput } from "@t3tools/contracts/crossReview";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import { part, plural, T, useGT, useLocale, useMessages } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { hasCrossReviewRulingsAtom, hasCrossReviewTrackRecordAtom } from "~/state/crossReview";
import { useEnvironmentQuery } from "~/state/query";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { crossReviewerLabel } from "./CrossReviewReviewer";

export function useCrossReviewRulings(
  environmentId: EnvironmentId,
  projectId: ProjectId | undefined,
) {
  const gt = useGT();
  const enabled = useAtomValue(hasCrossReviewRulingsAtom(environmentId));
  const canRule = useAtomValue(serverEnvironment.ruleOnCrossReview.permissionAtom(environmentId));
  const { data, error } = useEnvironmentQuery(
    enabled && projectId !== undefined
      ? serverEnvironment.crossReviewFalseAlarms({ environmentId, input: { projectId } })
      : null,
  );
  const command = useAtomCommand(serverEnvironment.ruleOnCrossReview, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const rule = async (input: CrossReviewRuleInput) => {
    setBusy(true);
    const result = await command({ environmentId, input });
    setBusy(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const cause = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not update the cross-review`,
        ...(cause instanceof Error ? { description: cause.message } : {}),
      });
    }
  };
  return { enabled, canRule, alarms: data, error, busy, rule };
}

export function ProjectFalseAlarms({
  action,
  ...props
}: ScopedProjectRef & { readonly action?: ReactNode }) {
  const enabled = useAtomValue(hasCrossReviewRulingsAtom(props.environmentId));
  if (!enabled) return null;
  return (
    <Collapsible>
      <div className="flex items-start justify-between gap-2">
        <CollapsibleTrigger className="group flex items-center gap-1 text-sm font-medium">
          <ChevronRightIcon className="size-3.5 group-data-panel-open:rotate-90" aria-hidden />
          <T>Project false alarms</T>
        </CollapsibleTrigger>
        {action}
      </div>
      <CollapsiblePanel animate={false}>
        <FalseAlarmList {...props} />
      </CollapsiblePanel>
    </Collapsible>
  );
}

function FalseAlarmList({ environmentId, projectId }: ScopedProjectRef) {
  const { alarms, error, rule, busy, canRule } = useCrossReviewRulings(environmentId, projectId);
  if (error)
    return (
      <p role="alert" className="text-sm text-destructive">
        {error}
      </p>
    );
  if (!alarms) return <Spinner />;
  return (
    <div className="mt-2 space-y-2 text-xs text-muted-foreground">
      {alarms.length === 0 ? (
        <T>No false alarms in this project.</T>
      ) : (
        <>
          <p>
            <T>Future reviews and audits hide findings with the same file and title.</T>
          </p>
          <ul className="max-h-64 divide-y overflow-y-auto rounded-md border">
            {alarms.map(({ loopId, findingId, title, file, line, note }) => (
              <li
                key={`${loopId}:${findingId}`}
                className="flex items-start justify-between gap-3 p-2"
              >
                <div className="min-w-0 space-y-0.5 wrap-anywhere">
                  <p className="font-medium text-foreground">{title}</p>
                  {file ? <p className="font-mono">{line ? `${file}:${line}` : file}</p> : null}
                  {note ? <p>{note}</p> : null}
                </div>
                {canRule ? (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void rule({ loopId, findingId, action: "remove_false_alarm" })}
                  >
                    <T>Remove</T>
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

export function ReviewerTrackRecord(props: ScopedProjectRef) {
  const enabled = useAtomValue(hasCrossReviewTrackRecordAtom(props.environmentId));
  if (!enabled) return null;
  return (
    <Collapsible>
      <CollapsibleTrigger className="group flex items-center gap-1 text-sm font-medium">
        <ChevronRightIcon className="size-3.5 group-data-panel-open:rotate-90" aria-hidden />
        <T>Track record</T>
      </CollapsibleTrigger>
      <CollapsiblePanel animate={false}>
        <TrackRecordList {...props} />
      </CollapsiblePanel>
    </Collapsible>
  );
}

function TrackRecordList({ environmentId, projectId }: ScopedProjectRef) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const { data, error } = useEnvironmentQuery(
    serverEnvironment.crossReviewTrackRecord({ environmentId, input: { projectId } }),
  );
  if (error)
    return (
      <p role="alert" className="text-sm text-destructive">
        {error}
      </p>
    );
  if (!data) return <Spinner />;
  if (data.length === 0)
    return (
      <p className="mt-2 text-muted-foreground text-xs">
        <T>No reviews in this project yet.</T>
      </p>
    );
  const percent = new Intl.NumberFormat(locale, { style: "percent" });
  return (
    <div className="mt-2 space-y-2 text-xs text-muted-foreground">
      <p>
        <T>
          Signal rate is the share of findings you or the agent accepted in this project's last 200
          reviews and audits. Deferred and undecided findings are excluded.
        </T>
      </p>
      <ul className="max-h-64 divide-y overflow-y-auto rounded-md border tabular-nums">
        {data.map((row) => (
          <li
            key={JSON.stringify([row.modelSelection.instanceId, row.modelSelection.model])}
            className="space-y-1 p-2"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-1 font-medium text-foreground">
              <span className="wrap-anywhere">
                {crossReviewerLabel(providers, row.modelSelection, m)}
              </span>
              <span>{gt`Signal rate ${{ rate: row.signalRate === null ? "–" : percent.format(row.signalRate) }}`}</span>
            </div>
            <p className="flex flex-wrap gap-x-2">
              <span>{gt`${plural({ count: row.rounds }, { one: part`${{ count: row.rounds }} round`, other: part`${{ count: row.rounds }} rounds` })}`}</span>
              <span>{gt`Blocker: ${{ blocker: row.blocker }}, major: ${{ major: row.major }}, minor: ${{ minor: row.minor }}, nit: ${{ nit: row.nit }}`}</span>
            </p>
            <p>{gt`Accepted: ${{ accepted: row.accepted }}, rejected: ${{ rejected: row.rejected }}, deferred: ${{ deferred: row.deferred }}, false alarms: ${{ alarms: row.falseAlarms }}`}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}
