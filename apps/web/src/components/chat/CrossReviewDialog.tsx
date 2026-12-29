import { useAtomValue } from "@effect/atom-react";
import {
  crossReviewDecision,
  crossReviewLoopMarkdown,
  crossReviewStatus,
  latestCrossReviewLoop,
  sortCrossReviewFindings,
} from "@t3tools/client-runtime/cross-review";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import {
  CROSS_REVIEW_MAX_REVIEWERS,
  CROSS_REVIEW_RULING_NOTE_MAX_LENGTH,
  crossReviewChoices,
  crossReviewDisagreementIds,
  crossReviewVerdictsSplit,
  crossReviewChoicesPatch,
  crossReviewersFor,
  isCrossReviewLoopActive,
  isCrossReviewProviderReady,
  sameCrossReviewer,
  type CrossReviewDecisionKind,
  type CrossReviewFinding,
  type CrossReviewLoop,
  type CrossReviewLoopId,
  type CrossReviewMaxRounds,
  type CrossReviewReview,
  type CrossReviewRespondInput,
  type CrossReviewRound,
  type CrossReviewScope,
  type CrossReviewSeverity,
} from "@t3tools/contracts/crossReview";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerProvider } from "@t3tools/contracts/server";
import { createModelSelection } from "@t3tools/shared/model";
import { Link } from "@tanstack/react-router";
import { msg, part, plural, T, useGT, useLocale, useMessages, type Msg } from "gt-react";
import { CopyIcon, PlusIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import { providerInstanceEntriesFor } from "~/providerInstances";
import {
  hasCrossReviewRulingsAtom,
  closeCrossReviewDialog,
  crossReviewDialogAtom,
  hasFullAuditSettingsAtom,
  openCrossReviewDialog,
  startCrossReview,
} from "~/state/crossReview";
import { useThreadShell } from "~/state/entities";
import { useEnvironmentScope } from "~/state/session";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { useCrossReviewLoops } from "./CrossReviewBanner";
import {
  ProjectFalseAlarms,
  ReviewerTrackRecord,
  useCrossReviewRulings,
} from "./CrossReviewProject";
import {
  CrossReviewerPicker,
  crossReviewerLabel,
  crossReviewerModelLabel,
  withCrossReviewer,
} from "./CrossReviewReviewer";

export function CrossReviewDialogHost() {
  const dialog = useAtomValue(crossReviewDialogAtom);
  if (dialog === null) return null;
  const key = `${dialog.threadRef.environmentId}:${dialog.threadRef.threadId}`;
  return dialog.view === "start" ? (
    <CrossReviewStartOrCurrent
      key={`${key}:${dialog.scope ?? "changes"}`}
      threadRef={dialog.threadRef}
      scope={dialog.scope ?? "changes"}
    />
  ) : (
    <CrossReviewDetailsDialog
      key={`${key}:${dialog.loopId}`}
      threadRef={dialog.threadRef}
      loopId={dialog.loopId}
    />
  );
}

function onOpenChange(open: boolean) {
  if (!open) closeCrossReviewDialog();
}

function failureToast(title: string) {
  return (result: AtomCommandResult<unknown, unknown>) => {
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title,
        ...(error instanceof Error ? { description: error.message } : {}),
      }),
    );
  };
}

const ROUND_CHOICES: ReadonlyArray<CrossReviewMaxRounds> = [1, 2, 3, 4, 5, "untilClean"];

function roundsLabel(rounds: CrossReviewMaxRounds, gt: ReturnType<typeof useGT>) {
  return rounds === "untilClean"
    ? gt`Until reviewers find nothing new`
    : gt`${plural({ count: rounds }, { one: part`${{ count: rounds }} round`, other: part`${{ count: rounds }} rounds` })}`;
}

function modelName(providers: ReadonlyArray<ServerProvider>, selection: ModelSelection) {
  const model = providers
    .find((provider) => provider.instanceId === selection.instanceId)
    ?.models.find((candidate) => candidate.slug === selection.model);
  return model?.name ?? selection.model;
}

/** A thread runs one cross-review at a time, so starting while one runs shows that one instead. */
function CrossReviewStartOrCurrent({
  threadRef,
  scope,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly scope: CrossReviewScope;
}) {
  const loops = useCrossReviewLoops(threadRef);
  const latest = latestCrossReviewLoop(loops);
  const [shown, setShown] = useState<CrossReviewLoopId | null>(null);
  // Stays on that loop once it ends, rather than turning into a fresh start form under the cursor.
  if (latest !== null && isCrossReviewLoopActive(latest) && shown !== latest.id) {
    setShown(latest.id);
  }
  return shown !== null ? (
    <CrossReviewDetailsDialog threadRef={threadRef} loopId={shown} />
  ) : (
    <CrossReviewStartDialog threadRef={threadRef} loops={loops} scope={scope} />
  );
}

function CrossReviewStartDialog({
  threadRef,
  loops,
  scope,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly loops: ReadonlyArray<CrossReviewLoop> | null;
  readonly scope: CrossReviewScope;
}) {
  const audit = scope === "project";
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const shell = useThreadShell(threadRef);
  const settings = useEnvironmentSettings(threadRef.environmentId);
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(threadRef.environmentId)) ??
    EMPTY_SERVER_PROVIDERS;
  const supportsRulings = useAtomValue(hasCrossReviewRulingsAtom(threadRef.environmentId));
  const history = loops
    ?.filter(
      (loop, index) =>
        index === loops.length - 1 || (supportsRulings && loop.pendingRulings?.length),
    )
    .toReversed();
  const hasAuditChoices = useAtomValue(hasFullAuditSettingsAtom(threadRef.environmentId));
  // Older servers keep no audit choices; an audit there starts as before and saves nothing.
  const sharedChoices = audit && !hasAuditChoices;
  const saved = crossReviewChoices(settings.crossReview, sharedChoices ? "changes" : scope);
  const implementer = shell?.modelSelection ?? null;
  // Null leaves selection to the server, including the saved list.
  const [picked, setPicked] = useState<ReadonlyArray<ModelSelection> | null>(null);
  const [includeImplementer, setIncludeImplementer] = useState(
    sharedChoices || saved.includeImplementer,
  );
  const [focus, setFocus] = useState("");
  const [ownPicked, setOwnPicked] = useState<ModelSelection | null>(null);
  const [maxRounds, setMaxRounds] = useState<CrossReviewMaxRounds>(saved.maxRounds);
  const [askEachStep, setAskEachStep] = useState(saved.askEachStep);
  const [starting, setStarting] = useState(false);
  const canSaveDefaults =
    useEnvironmentScope(threadRef.environmentId, AuthSettingsWriteScope) &&
    !sharedChoices &&
    (saved.reviewerList === null || picked === null);
  const updateSettings = useUpdateEnvironmentSettings(threadRef.environmentId);
  const reviewers = picked ?? [];
  const instanceEntries = providerInstanceEntriesFor(
    providers,
    settings,
    shell?.projectId ?? null,
  ).filter((entry) => {
    const provider = providers.find((candidate) => candidate.instanceId === entry.instanceId);
    return entry.enabled && provider !== undefined && isCrossReviewProviderReady(provider);
  });
  const taken = (selection: ModelSelection, except?: number) =>
    reviewers.some((reviewer, at) => at !== except && sameCrossReviewer(reviewer, selection));
  const nextReviewer = (): ModelSelection | null => {
    const unused = instanceEntries.filter(
      (entry) => !reviewers.some((reviewer) => reviewer.instanceId === entry.instanceId),
    );
    for (const entry of [...unused, ...instanceEntries]) {
      const model = entry.models.find(
        (candidate) => !taken(createModelSelection(entry.instanceId, candidate.slug)),
      );
      if (model !== undefined) return createModelSelection(entry.instanceId, model.slug);
    }
    return null;
  };
  const addable =
    picked !== null && reviewers.length < CROSS_REVIEW_MAX_REVIEWERS && nextReviewer() !== null;
  const defaults = crossReviewersFor(
    providers.filter((provider) =>
      instanceEntries.some((entry) => entry.instanceId === provider.instanceId),
    ),
    implementer,
    saved.reviewers,
    saved.reviewerList,
  );
  const hasRoom = (picked ?? defaults).length < CROSS_REVIEW_MAX_REVIEWERS;
  const canStart =
    shell !== null && (includeImplementer || (picked ?? defaults).length > 0) && !starting;
  const ownReviewer =
    ownPicked ??
    (implementer && saved.reviewerList?.find((entry) => sameCrossReviewer(entry, implementer))) ??
    implementer;
  // The thread's own review stays on its provider; only the model and effort change.
  const ownEntries = instanceEntries.filter(
    (entry) => entry.instanceId === implementer?.instanceId,
  );
  const implementerName = ownReviewer === null ? null : modelName(providers, ownReviewer);
  const includeImplementerLabel = audit
    ? implementerName === null
      ? gt`Also audit with this thread's model`
      : gt`Also audit with ${{ model: implementerName }}`
    : implementerName === null
      ? gt`Also review with this thread's model`
      : gt`Also review with ${{ model: implementerName }}`;
  const rememberChoices = () => {
    if (!canSaveDefaults) return;
    const rememberedReviewers = (picked ?? []).reduce(
      (all, reviewer) => withCrossReviewer(all, providers, reviewer),
      saved.reviewers,
    );
    const patch = crossReviewChoicesPatch(scope, {
      ...(JSON.stringify(rememberedReviewers) === JSON.stringify(saved.reviewers)
        ? {}
        : { reviewers: rememberedReviewers }),
      ...(includeImplementer === saved.includeImplementer ? {} : { includeImplementer }),
      ...(maxRounds === saved.maxRounds ? {} : { maxRounds }),
      ...(askEachStep === saved.askEachStep ? {} : { askEachStep }),
    });
    if (Object.keys(patch).length > 0) updateSettings({ crossReview: patch });
  };

  const start = () => {
    if (!canStart) return;
    setStarting(true);
    const focusNote = focus.trim();
    void startCrossReview(threadRef, {
      ...(picked === null ? {} : { reviewers: picked }),
      includeImplementer,
      ...(includeImplementer && ownPicked !== null ? { implementerSelection: ownPicked } : {}),
      maxRounds,
      askEachStep,
      ...(audit ? { scope } : {}),
      ...(audit && focusNote !== "" ? { focus: focusNote } : {}),
    }).then((started) => {
      setStarting(false);
      if (!started) return;
      rememberChoices();
      closeCrossReviewDialog();
    });
  };

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{audit ? gt`Full audit` : gt`Cross-review`}</DialogTitle>
          <DialogDescription>
            {audit
              ? implementer === null
                ? gt`Every agent audits the whole project from scratch. The thread's agent then weighs all the findings and fixes the ones it agrees with.`
                : gt`Every agent audits the whole project from scratch. ${{ agent: modelName(providers, implementer) }} then weighs all the findings and fixes the ones it agrees with.`
              : implementer === null
                ? gt`Other agents review what this thread changed. The thread's agent then weighs their findings and fixes the ones it agrees with.`
                : gt`Other agents review what this thread changed. ${{ agent: modelName(providers, implementer) }} then weighs their findings and fixes the ones it agrees with.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-5">
            {history?.map((previous) => (
              <div
                key={previous.id}
                className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2 text-sm"
              >
                <span className="min-w-0 truncate text-muted-foreground">
                  {supportsRulings && previous.pendingRulings?.length
                    ? gt`Pending rulings: ${{ findings: previous.pendingRulings.map((entry) => entry.findingId).join(", ") }}`
                    : gt`Last time: ${{ status: crossReviewStatus(previous, locale, m).title }}`}
                </span>
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() =>
                    openCrossReviewDialog({ view: "details", threadRef, loopId: previous.id })
                  }
                >
                  <T>View</T>
                </Button>
              </div>
            ))}
            {audit ? (
              <label className="block space-y-1.5 text-sm">
                <span className="font-medium">
                  <T>Focus</T>
                </span>
                <Textarea
                  size="sm"
                  maxLength={2_000}
                  value={focus}
                  disabled={starting}
                  placeholder={gt`Optional. For example: security of the sign-in flow, and how the sync engine handles conflicts.`}
                  onChange={(event) => setFocus(event.target.value)}
                />
              </label>
            ) : null}
            <section className="space-y-2" aria-labelledby="cross-review-reviewers">
              <h3 id="cross-review-reviewers" className="font-medium text-sm">
                <T>Reviewers</T>
              </h3>
              {picked === null ? (
                <div className="flex items-start justify-between gap-3 rounded-lg border px-3 py-2 text-sm">
                  {defaults.length === 0 ? (
                    <span className="min-w-0 text-muted-foreground">
                      {saved.reviewerList !== null ? (
                        gt`Choose a reviewer or include the thread's model below.`
                      ) : (
                        <T>No other provider is ready to review.</T>
                      )}
                    </span>
                  ) : (
                    <ul className="min-w-0 space-y-1">
                      {defaults.map((reviewer) => (
                        <li
                          key={JSON.stringify([reviewer.instanceId, reviewer.model])}
                          className="truncate"
                        >
                          {crossReviewerLabel(providers, reviewer, m)}
                        </li>
                      ))}
                    </ul>
                  )}
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={starting}
                    onClick={() => setPicked(defaults)}
                  >
                    <T>Choose</T>
                  </Button>
                </div>
              ) : reviewers.length === 0 ? (
                <p className="text-muted-foreground text-sm">
                  {instanceEntries.length === 0
                    ? gt`No provider is ready to review. Turn one on in Settings.`
                    : gt`Add a reviewer, or let this thread's model review its own work below.`}
                </p>
              ) : (
                <ul className="space-y-1.5">
                  {reviewers.map((reviewer, index) => (
                    <li
                      key={`${reviewer.instanceId}:${reviewer.model}`}
                      className="flex items-center justify-between gap-1.5"
                    >
                      <CrossReviewerPicker
                        environmentId={threadRef.environmentId}
                        selection={reviewer}
                        instanceEntries={instanceEntries}
                        providers={providers}
                        settings={settings}
                        disabled={starting}
                        getModelDisabledReason={(instanceId, model) =>
                          taken({ instanceId, model }, index) ? gt`Already on this team` : null
                        }
                        onChange={(next) => {
                          if (taken(next, index)) return;
                          setPicked(
                            reviewers.map((current, at) => (at === index ? next : current)),
                          );
                        }}
                      />
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={gt`Remove reviewer`}
                        disabled={starting}
                        onClick={() => setPicked(reviewers.filter((_, at) => at !== index))}
                      >
                        <XIcon />
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
              <div className="flex flex-wrap gap-1">
                {addable ? (
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={starting}
                    onClick={() => {
                      const next = nextReviewer();
                      if (next !== null) setPicked([...reviewers, next]);
                    }}
                  >
                    <PlusIcon />
                    <T>Add reviewer</T>
                  </Button>
                ) : null}
                {picked !== null ? (
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={starting}
                    onClick={() => setPicked(null)}
                  >
                    {saved.reviewerList !== null ? gt`Use saved list` : <T>Pick automatically</T>}
                  </Button>
                ) : null}
              </div>
              {shell ? (
                <ReviewerTrackRecord
                  environmentId={threadRef.environmentId}
                  projectId={shell.projectId}
                />
              ) : null}
            </section>

            <div className="space-y-2">
              <label className="flex cursor-pointer items-start justify-between gap-4 text-sm">
                <span className="min-w-0 space-y-0.5">
                  <span className="block font-medium">{includeImplementerLabel}</span>
                  <span className="block text-muted-foreground text-xs">
                    {audit
                      ? gt`In a thread of its own, so it reads the project with fresh eyes.`
                      : gt`In a thread of its own, so it reads the change without its earlier reasoning.`}
                  </span>
                </span>
                <Switch
                  aria-label={includeImplementerLabel}
                  checked={includeImplementer && hasRoom}
                  disabled={starting || !hasRoom}
                  onCheckedChange={setIncludeImplementer}
                />
              </label>
              {includeImplementer && hasRoom && ownReviewer !== null && ownEntries.length > 0 ? (
                <CrossReviewerPicker
                  environmentId={threadRef.environmentId}
                  selection={ownReviewer}
                  instanceEntries={ownEntries}
                  providers={providers}
                  settings={settings}
                  disabled={starting}
                  onChange={setOwnPicked}
                />
              ) : null}
            </div>

            <div className="flex items-center justify-between gap-4 text-sm">
              <span className="font-medium" id="cross-review-rounds">
                <T>Rounds</T>
              </span>
              <Select
                value={String(maxRounds)}
                onValueChange={(value) => {
                  const choice = ROUND_CHOICES.find((candidate) => String(candidate) === value);
                  if (choice !== undefined) setMaxRounds(choice);
                }}
              >
                <SelectTrigger size="sm" className="w-auto" aria-labelledby="cross-review-rounds">
                  <SelectValue>{roundsLabel(maxRounds, gt)}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  {ROUND_CHOICES.map((choice) => (
                    <SelectItem key={choice} value={String(choice)}>
                      {roundsLabel(choice, gt)}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>

            <label className="flex cursor-pointer items-start justify-between gap-4 text-sm">
              <span className="min-w-0 space-y-0.5">
                <span className="block font-medium">
                  <T>Ask before each step</T>
                </span>
                <span className="block text-muted-foreground text-xs">
                  <T>Choose which findings reach the agent, and whether to review again.</T>
                </span>
              </span>
              <Switch
                aria-label={gt`Ask before each step`}
                checked={askEachStep}
                disabled={starting}
                onCheckedChange={setAskEachStep}
              />
            </label>
            {shell ? (
              <ProjectFalseAlarms
                environmentId={threadRef.environmentId}
                projectId={shell.projectId}
              />
            ) : null}
            {canSaveDefaults ? (
              <p className="text-muted-foreground text-xs">
                {audit
                  ? gt`K2 Code remembers these choices for next time and for /audit.`
                  : gt`K2 Code remembers these choices for next time and for /cross-review.`}
              </p>
            ) : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" onClick={closeCrossReviewDialog}>
            <T>Cancel</T>
          </Button>
          <Button disabled={!canStart} onClick={start}>
            {starting ? <Spinner /> : null}
            {audit ? gt`Start audit` : gt`Start review`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

const SEVERITY_VARIANTS = {
  blocker: "error",
  major: "warning",
  minor: "info",
  nit: "outline",
} as const satisfies Record<CrossReviewSeverity, string>;

const SEVERITY_LABELS: Record<CrossReviewSeverity, string | Msg> = {
  blocker: msg({ context: "finding severity" })`Blocker`,
  major: msg({ context: "finding severity" })`Major`,
  minor: msg({ context: "finding severity" })`Minor`,
  nit: msg({ context: "finding severity" })`Nit`,
};

const DECISION_VARIANTS = {
  accepted: "success",
  rejected: "outline",
  deferred: "info",
} as const satisfies Record<CrossReviewDecisionKind, string>;

const DECISION_LABELS: Record<CrossReviewDecisionKind, string | Msg> = {
  accepted: msg({ context: "finding decision" })`Accepted`,
  rejected: msg({ context: "finding decision" })`Rejected`,
  deferred: msg({ context: "finding decision" })`Deferred`,
};

function useFindingRulings(threadRef: ScopedThreadRef, loop: CrossReviewLoop | null) {
  const controls = useCrossReviewRulings(threadRef.environmentId, loop?.projectId);
  const alarms = new Map(
    controls.alarms
      ?.filter((alarm) => alarm.loopId === loop?.id)
      .map((alarm) => [alarm.findingId, alarm]),
  );
  const pending = new Map(loop?.pendingRulings?.map((entry) => [entry.findingId, entry]));
  const sent = new Map(
    loop?.rounds.flatMap((round) => {
      const apply = round.apply;
      if (!apply?.rulings || apply.status === "failed" || apply.status === "stopped") return [];
      return apply.rulings.map(
        (entry) =>
          [
            entry.findingId,
            { ...entry, round, outcome: crossReviewDecision(round, entry.findingId) },
          ] as const,
      );
    }),
  );
  const disagreements = new Set(
    loop?.rounds
      .flatMap(crossReviewDisagreementIds)
      .filter((id) => !alarms.has(id) && sent.get(id)?.outcome?.decision !== "accepted"),
  );
  return { ...controls, alarms, pending, sent, disagreements };
}

type FindingRulings = ReturnType<typeof useFindingRulings>;

function CrossReviewDetailsDialog({
  threadRef,
  loopId,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly loopId: CrossReviewLoopId;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const shell = useThreadShell(threadRef);
  const loops = useCrossReviewLoops(threadRef);
  const loop = loops?.find((candidate) => candidate.id === loopId) ?? null;
  const canOperate = useAtomValue(
    serverEnvironment.respondToCrossReview.permissionAtom(threadRef.environmentId),
  );
  const respond = useAtomCommand(serverEnvironment.respondToCrossReview, {
    reportFailure: false,
  });
  const stop = useAtomCommand(serverEnvironment.stopCrossReview, { reportFailure: false });
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(new Set());
  const [note, setNote] = useState("");
  const [answering, setAnswering] = useState(false);
  const rulings = useFindingRulings(threadRef, loop);
  const [onlyDisagreements, setOnlyDisagreements] = useState(false);
  const filtering = rulings.enabled && onlyDisagreements && rulings.disagreements.size > 0;
  const busy = answering || rulings.busy;
  const { copyToClipboard, isCopied } = useCopyToClipboard();

  const latest = loop?.rounds.at(-1);
  const choosing = canOperate && loop?.phase === "awaiting_send";
  const findingsInRound = latest?.reviews.flatMap((review) => review.findings) ?? [];
  const sending = findingsInRound.filter(
    ({ id }) => !rulings.alarms.has(id) && (!excluded.has(id) || rulings.pending.has(id)),
  ).length;
  const hasRulings = rulings.enabled && rulings.pending.size > 0;

  const answer = (action: CrossReviewRespondInput["action"]) => {
    if (loop === null || latest === undefined) return;
    setAnswering(true);
    void respond({
      environmentId: threadRef.environmentId,
      input: {
        loopId: loop.id,
        round: latest.number,
        action,
        ...(action === "send"
          ? {
              excludedFindingIds: [...excluded],
              ...(note.trim() === "" ? {} : { note: note.trim() }),
            }
          : {}),
      },
    }).then((result) => {
      setAnswering(false);
      failureToast(gt`Could not update the cross-review`)(result);
      if (
        result._tag === "Success" &&
        action !== "next_round" &&
        !(hasRulings && action === "finish")
      )
        closeCrossReviewDialog();
    });
  };

  const status = loop === null ? null : crossReviewStatus(loop, locale, m);

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{status === null ? gt`Cross-review` : status.title}</DialogTitle>
          <DialogDescription>
            {status === null
              ? loops === null
                ? gt`Loading…`
                : gt`This cross-review is no longer available.`
              : status.detail}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-6">
            {loop !== null && rulings.enabled ? (
              <div className="space-y-2">
                <ProjectFalseAlarms
                  environmentId={threadRef.environmentId}
                  projectId={loop.projectId}
                  action={
                    rulings.disagreements.size > 0 ? (
                      <Button
                        size="xs"
                        variant={filtering ? "secondary" : "outline"}
                        onClick={() => setOnlyDisagreements(!filtering)}
                      >
                        {filtering
                          ? gt`All findings`
                          : gt`Disagreements (${{ count: rulings.disagreements.size }})`}
                      </Button>
                    ) : null
                  }
                />
                {hasRulings ? (
                  <div className="space-y-0.5 text-xs">
                    <p className="font-medium">
                      {gt`Pending rulings: ${{ findings: [...rulings.pending.keys()].join(", ") }}`}
                    </p>
                    <p className="text-muted-foreground">
                      {loop.phase === "finished"
                        ? gt`Send rulings to start one follow-up turn without another review.`
                        : gt`The agent must fix these findings on its next pass.`}
                    </p>
                  </div>
                ) : null}
              </div>
            ) : null}
            {loop === null ? (
              loops === null ? (
                <Spinner />
              ) : null
            ) : (
              loop.rounds
                .filter(
                  (round) =>
                    !filtering ||
                    round.reviews.some((review) =>
                      review.findings.some((finding) => rulings.disagreements.has(finding.id)),
                    ),
                )
                .map((round) => (
                  <RoundSection
                    key={round.number}
                    rulings={rulings}
                    filtering={filtering}
                    loop={loop}
                    round={round}
                    threadRef={threadRef}
                    choosing={choosing && round.number === latest?.number}
                    excluded={excluded}
                    onToggle={(findingId, include) =>
                      setExcluded((current) => {
                        const next = new Set(current);
                        if (include) next.delete(findingId);
                        else next.add(findingId);
                        return next;
                      })
                    }
                  />
                ))
            )}
            {choosing && loop !== null ? (
              <label className="block space-y-1.5 text-sm">
                <span className="font-medium">
                  {gt`Note for ${{ agent: loop.implementer.label }}`}
                </span>
                <Textarea
                  size="sm"
                  maxLength={4_000}
                  value={note}
                  disabled={busy}
                  placeholder={gt`Optional. For example: skip the style findings, the tests come in a later change.`}
                  onChange={(event) => setNote(event.target.value)}
                />
              </label>
            ) : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          {loop !== null ? (
            <Button
              variant="ghost"
              className="sm:me-auto"
              onClick={() =>
                copyToClipboard(crossReviewLoopMarkdown(loop, shell?.title), undefined)
              }
            >
              <CopyIcon />
              {isCopied ? gt`Copied` : gt`Copy as Markdown`}
            </Button>
          ) : null}
          {loop === null || !canOperate ? null : loop.phase === "awaiting_send" ? (
            <>
              <Button variant="outline" disabled={busy} onClick={() => answer("finish")}>
                <T>Finish</T>
              </Button>
              <Button
                disabled={busy || (sending === 0 && !hasRulings)}
                onClick={() => answer("send")}
              >
                {hasRulings
                  ? gt`Send findings and rulings`
                  : sending === findingsInRound.length
                    ? gt`Send all to ${{ agent: loop.implementer.label }}`
                    : gt`Send ${{ count: sending }} of ${{ total: findingsInRound.length }} to ${{ agent: loop.implementer.label }}`}
              </Button>
            </>
          ) : loop.phase === "awaiting_next_round" ? (
            <>
              <Button variant="outline" disabled={busy} onClick={() => answer("finish")}>
                <T>Finish</T>
              </Button>
              <Button disabled={busy} onClick={() => answer("next_round")}>
                <T>Review again</T>
              </Button>
            </>
          ) : loop.phase === "finished" && hasRulings ? (
            <Button disabled={busy} onClick={() => answer("send_rulings")}>
              <T>Send rulings</T>
            </Button>
          ) : isCrossReviewLoopActive(loop) ? (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                setAnswering(true);
                void stop({
                  environmentId: threadRef.environmentId,
                  input: { loopId: loop.id },
                }).then((result) => {
                  setAnswering(false);
                  failureToast(gt`Could not stop the cross-review`)(result);
                });
              }}
            >
              <T>Stop</T>
            </Button>
          ) : null}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

interface RoundProps {
  readonly rulings: FindingRulings;
  readonly filtering: boolean;
  readonly loop: CrossReviewLoop;
  readonly round: CrossReviewRound;
  readonly threadRef: ScopedThreadRef;
  readonly choosing: boolean;
  readonly excluded: ReadonlySet<string>;
  readonly onToggle: (findingId: string, include: boolean) => void;
}

function RoundSection(props: RoundProps) {
  const { loop, round, rulings } = props;
  const gt = useGT();
  return (
    <section className="space-y-3" aria-label={gt`Round ${{ round: round.number }}`}>
      <h3 className="font-medium text-muted-foreground text-xs uppercase tracking-wide">
        {rulings.enabled && round.reviews.length === 0
          ? gt`User rulings`
          : gt`Round ${{ round: round.number }}`}
        {rulings.enabled && crossReviewVerdictsSplit(round) ? (
          <span className="ms-2 text-warning-foreground">
            <T>Reviewers disagree</T>
          </span>
        ) : null}
      </h3>
      {rulings.enabled && round.apply?.rulings?.length ? (
        <p className="text-sm">{gt`Required fixes: ${{ findings: round.apply.rulings.map((entry) => entry.findingId).join(", ") }}`}</p>
      ) : null}
      {round.reviews.map((review) => (
        <ReviewBlock key={review.reviewerKey} {...props} review={review} />
      ))}
      {round.apply?.note === undefined ? null : (
        <p className="text-muted-foreground text-sm">
          <span className="font-medium text-foreground">
            <T>Your note:</T>{" "}
          </span>
          {round.apply.note}
        </p>
      )}
      {round.apply?.summary !== undefined && round.apply.summary.trim() !== "" ? (
        <p className="text-sm">
          <span className="font-medium">{loop.implementer.label}: </span>
          <CodeSpans text={round.apply.summary.trim()} />
        </p>
      ) : null}
      {round.apply?.failure !== undefined ? (
        <p className="text-destructive text-sm" role="alert">
          {round.apply.failure}
        </p>
      ) : null}
    </section>
  );
}

function reviewState(review: CrossReviewReview, gt: ReturnType<typeof useGT>) {
  switch (review.status) {
    case "starting":
    case "running":
      return { label: gt`Reviewing`, variant: "outline" } as const;
    case "failed":
      return { label: gt`Failed`, variant: "error" } as const;
    case "stopped":
      return { label: gt`Stopped`, variant: "outline" } as const;
    case "completed":
      return review.verdict === "approve"
        ? ({ label: gt`Approved`, variant: "success" } as const)
        : ({ label: gt`Changes requested`, variant: "warning" } as const);
  }
}

function ReviewBlock(props: RoundProps & { readonly review: CrossReviewReview }) {
  const { review, round, rulings } = props;
  const gt = useGT();
  const m = useMessages();
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(props.threadRef.environmentId)) ??
    EMPTY_SERVER_PROVIDERS;
  const state = reviewState(review, gt);
  const findings = sortCrossReviewFindings(
    review.findings
      .filter(({ id }) => !props.filtering || rulings.disagreements.has(id))
      .map((finding) => ({ finding })),
  );
  const hidden = review.hiddenFalseAlarms ?? 0;
  if (props.filtering && !findings.length) return null;
  const hiddenLabel =
    rulings.enabled && hidden > 0
      ? gt`${plural({ count: hidden }, { one: part`${{ count: hidden }} known false alarm hidden`, other: part`${{ count: hidden }} known false alarms hidden` })}`
      : null;
  return (
    <div className="space-y-2 rounded-lg border p-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        <span className="font-medium">{review.label}</span>
        <span className="text-muted-foreground text-xs">
          {crossReviewerModelLabel(providers, review.modelSelection, m)}
        </span>
        <Badge size="sm" variant={state.variant}>
          {state.label}
        </Badge>
        {review.threadId === null ? null : (
          <Link
            to="/$environmentId/$threadId"
            params={buildThreadRouteParams({
              environmentId: props.threadRef.environmentId,
              threadId: review.threadId,
            })}
            onClick={closeCrossReviewDialog}
            className="ms-auto text-muted-foreground text-xs hover:underline focus-visible:outline-2 focus-visible:outline-ring"
          >
            <T>Open review thread</T>
          </Link>
        )}
      </div>
      {review.changedWorkspace === true ? (
        <p className="flex items-center gap-1.5 text-warning-foreground text-xs">
          <TriangleAlertIcon className="size-3.5 shrink-0" aria-hidden />
          <T>Files in the workspace changed while this reviewer worked.</T>
        </p>
      ) : null}
      {review.failure !== undefined ? (
        <p className="text-destructive text-sm">{review.failure}</p>
      ) : review.summary !== undefined && review.summary.trim() !== "" ? (
        <p className="text-muted-foreground text-sm">
          <CodeSpans text={review.summary.trim()} />
        </p>
      ) : null}
      {hiddenLabel && review.hiddenFalseAlarmTitles?.length ? (
        <details className="text-muted-foreground text-xs">
          <summary className="cursor-pointer">{hiddenLabel}</summary>
          <ul className="mt-1 list-disc space-y-1 ps-4 wrap-anywhere">
            {review.hiddenFalseAlarmTitles.map((title) => (
              <li key={title}>
                <CodeSpans text={title} />
              </li>
            ))}
          </ul>
        </details>
      ) : hiddenLabel ? (
        <p className="text-muted-foreground text-xs">{hiddenLabel}</p>
      ) : null}
      {findings.length === 0 ? null : (
        <ul className="divide-y rounded-md border">
          {findings.map(({ finding }) => (
            <FindingRow
              key={finding.id}
              finding={finding}
              loop={props.loop}
              rulings={rulings}
              filtering={props.filtering}
              decision={crossReviewDecision(round, finding.id)}
              held={round.apply?.excludedFindingIds.includes(finding.id) === true}
              applying={round.apply?.status === "starting" || round.apply?.status === "running"}
              choosing={props.choosing}
              included={!props.excluded.has(finding.id)}
              onToggle={(include) => props.onToggle(finding.id, include)}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function FindingRow(props: {
  readonly finding: CrossReviewFinding;
  readonly rulings: FindingRulings;
  readonly loop: CrossReviewLoop;
  readonly filtering: boolean;
  readonly decision: ReturnType<typeof crossReviewDecision>;
  readonly held: boolean;
  readonly applying: boolean;
  readonly choosing: boolean;
  readonly included: boolean;
  readonly onToggle: (include: boolean) => void;
}) {
  const { finding, decision, loop, rulings } = props;
  const gt = useGT();
  const m = useMessages();
  const [expanded, setExpanded] = useState(false);
  const open = expanded || props.filtering;
  const disagreement = rulings.enabled && rulings.disagreements.has(finding.id);
  const alarm = rulings.alarms.get(finding.id);
  const pending = rulings.pending.get(finding.id);
  const sent = rulings.sent.get(finding.id);
  const outcome = sent?.outcome;
  const canRequireFix = disagreement && !sent;
  const canMarkFalseAlarm =
    (!props.applying || props.held) &&
    (!decision || decision.decision === "rejected") &&
    (!sent || outcome?.decision === "rejected");
  const location =
    finding.file === undefined
      ? null
      : finding.line === undefined
        ? finding.file
        : `${finding.file}:${finding.line}`;
  return (
    <li className="space-y-1.5 px-3 py-2 text-sm">
      <div className="flex items-start gap-2.5">
        {props.choosing ? (
          <span className="flex h-5 items-center">
            <Checkbox
              aria-label={gt`Send ${{ finding: finding.id }} to the agent`}
              checked={!!pending || (!alarm && props.included)}
              disabled={!!alarm || !!pending}
              onCheckedChange={(checked) => props.onToggle(checked)}
            />
          </span>
        ) : null}
        <button
          type="button"
          className="min-w-0 flex-1 cursor-pointer space-y-0.5 text-start focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-default"
          aria-expanded={open}
          disabled={props.filtering}
          onClick={() => setExpanded((value) => !value)}
        >
          <span className="flex flex-wrap items-center gap-1.5">
            <Badge size="sm" variant={SEVERITY_VARIANTS[finding.severity]}>
              {m(SEVERITY_LABELS[finding.severity])}
            </Badge>
            <span className="font-mono text-muted-foreground text-xs">{finding.id}</span>
            {disagreement ? (
              <Badge size="sm" variant="warning">
                <T>Disagreement</T>
              </Badge>
            ) : null}
            <span className="font-medium wrap-anywhere">
              <CodeSpans text={finding.title} />
            </span>
          </span>
          {location === null ? null : (
            <span className="block wrap-anywhere font-mono text-muted-foreground text-xs">
              {location}
            </span>
          )}
        </button>
        {decision !== undefined ? (
          <Badge size="sm" variant={DECISION_VARIANTS[decision.decision]}>
            {m(DECISION_LABELS[decision.decision])}
          </Badge>
        ) : props.held ? (
          <Badge size="sm" variant="outline">
            {gt({ context: "finding decision" })`Not sent`}
          </Badge>
        ) : null}
      </div>
      {open ? (
        <div className={disagreement ? "grid gap-3 sm:grid-cols-2" : undefined}>
          <div className="min-w-0 space-y-1.5 whitespace-pre-wrap wrap-anywhere text-muted-foreground">
            <p>
              <CodeSpans text={finding.detail} />
            </p>
            {finding.suggestion === undefined ? null : (
              <p>
                <span className="font-medium text-foreground">
                  <T>Suggestion:</T>{" "}
                </span>
                <CodeSpans text={finding.suggestion} />
              </p>
            )}
          </div>
          {disagreement ? (
            <div className="min-w-0 space-y-1 whitespace-pre-wrap wrap-anywhere text-muted-foreground sm:border-s sm:ps-3">
              <p className="font-medium text-foreground">{loop.implementer.label}</p>
              {decision === undefined ? (
                <T>No decision yet.</T>
              ) : decision.reason.trim() ? (
                <p>
                  <CodeSpans text={decision.reason} />
                </p>
              ) : (
                <T>No reason given.</T>
              )}
            </div>
          ) : null}
        </div>
      ) : null}
      {(!open || !disagreement) && decision?.reason.trim() ? (
        <p className="text-muted-foreground text-xs wrap-anywhere">
          <CodeSpans text={decision.reason} />
        </p>
      ) : null}
      {rulings.enabled && sent ? (
        <div className="space-y-1 text-xs wrap-anywhere">
          <p className="font-medium">{gt`Required fix in round ${{ round: sent.round.number }}`}</p>
          {sent.note ? <p>{sent.note}</p> : null}
          {outcome && outcome !== decision ? (
            <p>
              {m(DECISION_LABELS[outcome.decision])}: <CodeSpans text={outcome.reason} />
            </p>
          ) : null}
        </div>
      ) : null}
      {rulings.enabled && (alarm || pending) ? (
        <div className="flex items-center justify-between gap-2 text-xs">
          <div className="min-w-0 wrap-anywhere">
            <p className="font-medium">{alarm ? gt`False alarm` : gt`Fix required`}</p>
            {alarm?.note ?? pending?.note}
          </div>
          {rulings.canRule ? (
            <Button
              size="xs"
              variant="ghost"
              disabled={rulings.busy}
              onClick={() =>
                void rulings.rule({
                  loopId: loop.id,
                  findingId: finding.id,
                  action: alarm ? "remove_false_alarm" : "undo_fix",
                })
              }
            >
              <T>Undo</T>
            </Button>
          ) : null}
        </div>
      ) : rulings.enabled && rulings.canRule && open && (canRequireFix || canMarkFalseAlarm) ? (
        <FindingActions
          loopId={loop.id}
          findingId={finding.id}
          canRequireFix={canRequireFix}
          canMarkFalseAlarm={canMarkFalseAlarm}
          rulings={rulings}
        />
      ) : null}
    </li>
  );
}

function FindingActions({
  loopId,
  findingId,
  canRequireFix,
  canMarkFalseAlarm,
  rulings,
}: {
  readonly loopId: CrossReviewLoopId;
  readonly findingId: string;
  readonly canRequireFix: boolean;
  readonly canMarkFalseAlarm: boolean;
  readonly rulings: FindingRulings;
}) {
  const gt = useGT();
  const [note, setNote] = useState("");
  const label = gt`Optional note`;
  return (
    <div className="flex flex-wrap items-center gap-1.5 pt-1">
      <div className="min-w-32 flex-1">
        <Input
          size="compact"
          value={note}
          maxLength={CROSS_REVIEW_RULING_NOTE_MAX_LENGTH}
          aria-label={label}
          placeholder={label}
          onChange={(event) => setNote(event.target.value)}
        />
      </div>
      {canRequireFix ? (
        <Button
          size="xs"
          variant="outline"
          disabled={rulings.busy}
          onClick={() => void rulings.rule({ loopId, findingId, action: "require_fix", note })}
        >
          <T>Side with reviewer</T>
        </Button>
      ) : null}
      {canMarkFalseAlarm ? (
        <Button
          size="xs"
          variant="outline"
          disabled={rulings.busy}
          onClick={() => void rulings.rule({ loopId, findingId, action: "false_alarm", note })}
        >
          {canRequireFix ? gt`Side with implementer` : gt`Mark false alarm`}
        </Button>
      ) : null}
      {canRequireFix && canMarkFalseAlarm ? (
        <p className="w-full text-xs text-muted-foreground">
          <T>Siding with the implementer marks this as a false alarm for the project.</T>
        </p>
      ) : null}
    </div>
  );
}

/** Reviewers write Markdown; its `code` spans are the one piece worth rendering in these short lines. */
function CodeSpans(props: { readonly text: string }) {
  const parts = props.text.split("`");
  if (parts.length < 3 || parts.length % 2 === 0) return props.text;
  const starts = parts.map((_, index) =>
    parts.slice(0, index).reduce((sum, part) => sum + part.length + 1, 0),
  );
  return parts.map((part, index) =>
    index % 2 === 0 ? (
      part
    ) : (
      <code
        key={starts[index]}
        className="rounded-sm bg-foreground/10 px-1 font-mono text-xs text-foreground"
      >
        {part}
      </code>
    ),
  );
}
