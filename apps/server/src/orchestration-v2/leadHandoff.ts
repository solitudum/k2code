import { CommandId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  crossReviewApplyMessageId,
  isCrossReviewProviderReady,
  parseCrossReviewMessageId,
} from "@t3tools/contracts/crossReview";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  isDelegatedAppThread,
  isProviderNativeSubagentThread,
  type OrchestrationV2AppThread,
  type OrchestrationV2Run,
  type OrchestrationV2ContextHandoff,
} from "@t3tools/contracts/orchestrationV2";
import { isProviderAvailable, type ServerProvider } from "@t3tools/contracts/server";
import { resolveProjectProviderInstanceEnabled } from "@t3tools/contracts/settings";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { usageWindowAtThreshold } from "@t3tools/shared/usageLimits";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

import type { ProjectionStoreV2Shape } from "./ProjectionStore.ts";
import * as CrossReviewStore from "../crossReview/CrossReviewStore.ts";
import { delegatedCompletionWakeDetail } from "./threadTeam.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";

export const RESERVE_PERCENT = 5;
const MAX_QUOTA_AGE_MS = 15 * 60_000;

export const memberOf = (thread: OrchestrationV2AppThread) =>
  !isProviderNativeSubagentThread(thread) &&
  (thread.lineage.relationshipToParent === "subagent" ||
    (thread.lineage.sideChat && CrossReviewStore.reviewerRef(thread.id)))
    ? thread.lineage.parentThreadId
    : null;

export function failedLeadTurns(run: OrchestrationV2Run, runs: ReadonlyArray<OrchestrationV2Run>) {
  const chain: OrchestrationV2Run[] = [];
  const byId = new Map(runs.map((entry) => [entry.id, entry]));
  let source: OrchestrationV2Run | undefined = run;
  while (source?.status === "failed") {
    chain.push(source);
    const parentId = source.manualContinuationOfRunId ?? source.usageLimitContinuationOfRunId;
    if (!parentId) break;
    const parent = byId.get(parentId);
    if (!parent || parent.ordinal >= source.ordinal) break;
    source = parent;
  }
  return chain;
}

const sameModel = (a: ModelSelection, b: ModelSelection) =>
  a.instanceId === b.instanceId && a.model === b.model;

export function quota(provider: ServerProvider | undefined, model: string, now: number) {
  const limits = provider?.usageLimits;
  if (!provider || !limits || limits.unavailable || limits.needsUsageAccess) return "unknown";
  if (now - Date.parse(limits.checkedAt) > MAX_QUOTA_AGE_MS) return "unknown";
  const slug = provider.models.find((entry) => entry.aliases?.includes(model))?.slug ?? model;
  if (usageWindowAtThreshold(provider, now, slug, 100 - RESERVE_PERCENT)) return "low";
  return usageWindowAtThreshold(provider, now, slug, 0) ? "available" : "unknown";
}

type LeadThread = Pick<
  OrchestrationV2AppThread,
  "id" | "projectId" | "lineage" | "delegatedFrom" | "team" | "modelSelection" | "runtimeMode"
>;

export const isReviewApply = (id: OrchestrationV2Run["userMessageId"]) =>
  parseCrossReviewMessageId(id) !== null || id.startsWith("crossreview:lead-handoff:");

// Some adapters reject startup before they can emit a classified terminal event.
// Only structured errors can trigger a switch, never free text in a prompt or tool failure.
export const startFailure = Effect.fn("LeadHandoff.startFailure")(function* (
  settings: ServerSettings.ServerSettingsService["Service"],
  thread: OrchestrationV2AppThread,
  input: Parameters<typeof makeProviderFailure>[0],
) {
  let error = input.cause;
  for (let depth = 0; depth < 6 && typeof error === "object" && error !== null; depth++) {
    const code = "code" in error ? error.code : undefined;
    if (
      ("class" in error && error.class === "usage_limit") ||
      ("status" in error && error.status === 429) ||
      ("statusCode" in error && error.statusCode === 429) ||
      (typeof code === "string" &&
        /^(usage_limit(_exceeded)?|rate_limit(_exceeded)?|insufficient_quota|usageLimitExceeded|rateLimitExceeded)$/.test(
          code,
        ))
    ) {
      const preferences = yield* settings.getSettings.pipe(Effect.orElseSucceed(() => undefined));
      if (
        !preferences?.autoHandoffLimitedLeads &&
        !isDelegatedAppThread(thread) &&
        !memberOf(thread)
      )
        break;
      return makeProviderFailure({
        ...input,
        class: "usage_limit",
        code: typeof code === "string" ? code : "usage_limit",
        resetAt: "resetAt" in error && typeof error.resetAt === "string" ? error.resetAt : null,
      });
    }
    error = "cause" in error ? error.cause : null;
  }
  return makeProviderFailure(input);
});

// Commit the recovery with the failure. Otherwise a waiter can settle its job
// before the replacement starts. Apply rounds own their own recovery.
export const recoveryEffects = Effect.fn("LeadHandoff.recoveryEffects")(function* (
  settings: ServerSettings.ServerSettingsService["Service"],
  run: OrchestrationV2Run,
  thread: OrchestrationV2AppThread,
) {
  if (
    isReviewApply(run.userMessageId) ||
    (!memberOf(thread) &&
      !(yield* settings.getSettings.pipe(Effect.orElseSucceed(() => undefined)))
        ?.autoHandoffLimitedLeads)
  )
    return [];
  return [
    {
      id: `effect:restart-continuation:${run.id}`,
      commandId: CommandId.make(`command:effect:limit-handoff:${run.id}`),
      threadId: run.threadId,
      request: {
        type: "provider-runtime.continue" as const,
        sourceRunId: run.id,
        cause: "usage_limit" as const,
      },
    },
  ];
});

export const awaitsLimitReset = (
  thread: Pick<
    OrchestrationV2AppThread,
    "limitRecovery" | "archivedAt" | "deletedAt" | "settledOverride" | "lineage" | "delegatedFrom"
  >,
  run: OrchestrationV2Run,
) =>
  run.status === "failed" &&
  !isReviewApply(run.userMessageId) &&
  thread.limitRecovery?.runId === run.id &&
  thread.limitRecovery.autoResume &&
  thread.limitRecovery.requestId?.startsWith("limit-arm:handoff:") === true &&
  thread.archivedAt == null &&
  thread.deletedAt == null &&
  thread.settledOverride !== "settled" &&
  !isDelegatedAppThread(thread);

export const make = Effect.fn("LeadHandoff.make")(function* <E>(
  getThreadShell: (
    id: ThreadId,
  ) => Effect.Effect<{ readonly modelSelection: ModelSelection } | null, E>,
) {
  const adapters = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const reviews = yield* CrossReviewStore.CrossReviewStore;

  return Effect.fn("LeadHandoff.choose")(function* (
    thread: LeadThread,
    options?: {
      readonly reviewers?: ReadonlyArray<ModelSelection> | undefined;
      readonly limited?: ReadonlyArray<ModelSelection>;
      readonly needsTools?: boolean;
    },
  ) {
    const snapshot = adapters.getSnapshot;
    if (!snapshot || isDelegatedAppThread(thread)) return;
    const preferences = yield* settings.getSettings.pipe(Effect.orElseSucceed(() => undefined));
    if (!preferences?.autoHandoffLimitedLeads) return;

    const now = yield* Clock.currentTimeMillis;
    const lead = thread.modelSelection;
    const source = yield* snapshot(lead.instanceId);
    const low = quota(source, lead.model, now) === "low";
    if (!options?.limited && !low) return;
    const preferred = [
      ...(thread.team ?? []),
      ...(options?.reviewers ?? []),
      preferences.fallbackModelSelection,
      resolveProjectSettings(preferences, thread.projectId).settings.defaultModelSelection,
    ].filter((candidate) => candidate != null);
    const instances = yield* adapters.list();
    const candidates = [
      ...instances
        .filter((id) => id !== lead.instanceId)
        .map((id) => ({ id, selection: "same-model" as const })),
      ...preferred.map((selection) => ({ id: selection.instanceId, selection })),
      ...instances.map((id) => ({ id, selection: undefined })),
    ];
    const providers = new Map([[lead.instanceId, source]]);
    const read = Effect.fnUntraced(function* (id: ModelSelection["instanceId"]) {
      if (!providers.has(id)) providers.set(id, yield* snapshot(id));
      return providers.get(id);
    });
    const failed = options?.limited ?? [];
    const needsTools =
      options?.needsTools ||
      options?.reviewers !== undefined ||
      !!thread.team?.length ||
      thread.lineage.workflowStep;
    for (const entry of failed) yield* read(entry.instanceId);
    const limitedAccounts = [...providers.values()];
    const reviewer = thread.lineage.sideChat && CrossReviewStore.reviewerRef(thread.id);
    const excludedDrivers = new Set<ServerProvider["driver"]>();
    if (reviewer) {
      const loop = yield* reviews.get(reviewer.loopId).pipe(Effect.orElseSucceed(() => null));
      if (
        !loop ||
        loop.threadId !== thread.lineage.parentThreadId ||
        !loop.config.reviewers[reviewer.index]
      )
        return;
      // A peer may have switched since the round started, or may not have launched yet.
      const peers = new Set([loop.implementer.modelSelection.instanceId]);
      const ids = [loop.threadId];
      for (const [index, selection] of loop.config.reviewers.entries()) {
        if (index === reviewer.index) continue;
        peers.add(selection.instanceId);
        const actual = loop.rounds.at(-1)?.reviews[index];
        if (actual) peers.add(actual.modelSelection.instanceId);
        ids.push(CrossReviewStore.reviewerThreadId(loop.id, index));
      }
      for (const id of ids) {
        const shell = yield* getThreadShell(id).pipe(Effect.orElseSucceed(() => undefined));
        if (shell === undefined) return;
        if (shell) peers.add(shell.modelSelection.instanceId);
      }
      for (const id of peers) {
        const peer = yield* read(id);
        if (!peer) return;
        excludedDrivers.add(peer.driver);
      }
    }
    for (const { id, selection: candidate } of candidates) {
      if (!resolveProjectProviderInstanceEnabled(preferences, thread.projectId, id)) continue;
      const provider = yield* read(id);
      if (
        !provider ||
        (candidate === "same-model" && provider.driver !== source?.driver) ||
        excludedDrivers.has(provider.driver) ||
        !isCrossReviewProviderReady(provider) ||
        !isProviderAvailable(provider) ||
        (provider.supportedRuntimeModes &&
          !provider.supportedRuntimeModes.includes(thread.runtimeMode))
      )
        continue;
      // A hard limit overrides stale positive readings for every model on the same account.
      if (
        (id === lead.instanceId && !low) ||
        (id !== lead.instanceId && failed.some((entry) => entry.instanceId === id))
      )
        continue;
      if (
        limitedAccounts.some(
          (account) =>
            account?.driver === provider.driver &&
            account.instanceId !== id &&
            ((account.auth.email && account.auth.email === provider.auth.email) ||
              (account.usageLimits?.credentialFingerprint &&
                account.usageLimits.credentialFingerprint ===
                  provider.usageLimits?.credentialFingerprint)),
        )
      )
        continue;
      const eligible = (choice: ModelSelection) =>
        !sameModel(lead, choice) &&
        !failed.some((entry) => sameModel(entry, choice)) &&
        quota(provider, choice.model, now) === "available";
      const selection = candidate === "same-model" ? { ...lead, instanceId: id } : candidate;
      let member = selection;
      if (selection) {
        if (
          !provider.models.some(
            (model) => model.slug === selection.model || model.aliases?.includes(selection.model),
          ) ||
          !eligible(selection)
        )
          continue;
      } else {
        const models = provider.models.filter((model) => !model.isLegacy);
        const defaultModel = models.find((model) => model.isDefault);
        const ordered = defaultModel
          ? [defaultModel, ...models.filter((model) => model !== defaultModel)]
          : models;
        member = ordered.map((model) => ({ instanceId: id, model: model.slug })).find(eligible);
      }
      if (!member) continue;
      const capabilities = yield* adapters.get(member.instanceId).pipe(
        Effect.flatMap((adapter) => adapter.getCapabilities()),
        Effect.orElseSucceed(() => undefined),
      );
      if (!capabilities || (needsTools && !capabilities.tools.supportsMcpTools)) continue;
      if (
        member.instanceId !== lead.instanceId &&
        (!capabilities.context.canConsumeHandoffSummaries ||
          !capabilities.context.acceptsSyntheticUserContext ||
          !capabilities.context.supportsFullThreadHandoff)
      )
        continue;
      return member;
    }
  });
});

export const leadContinuationDetails = Effect.fn("LeadHandoff.continuationDetails")(function* (
  store: ProjectionStoreV2Shape,
  failed: OrchestrationV2Run,
  target: OrchestrationV2Run,
  runs: ReadonlyArray<OrchestrationV2Run>,
  handoffs: ReadonlyArray<OrchestrationV2ContextHandoff>,
) {
  const sources = failedLeadTurns(failed, runs);
  const review = sources
    .map((entry) => parseCrossReviewMessageId(entry.userMessageId))
    .find((ref) => ref !== null);
  const applyId = review && crossReviewApplyMessageId(review.loopId, review.round);
  // A round's findings can exceed the history budget. Restore the exact approved prompt
  // only if it would otherwise be missing, including when resuming a correction.
  const apply = applyId && runs.find((entry) => entry.userMessageId === applyId);
  const missingApply =
    apply &&
    apply.providerInstanceId !== target.providerInstanceId &&
    !handoffs.some((handoff) =>
      handoff.history?.messages.some(
        (entry) => entry.kind === "user_message" && entry.runId === apply.id,
      ),
    );
  // Completion notices and task results are not part of portable conversation history.
  const ids = new Set(sources.map((entry) => entry.userMessageId));
  if (missingApply) ids.add(apply.userMessageId);
  const { messages, subagents } = yield* store.getThreadRecords(
    target.threadId,
    ["messages", "subagents"],
    {
      messageIds: [...ids],
      subagentRunIds: sources.map((entry) => entry.id),
    },
  );
  const tasks = subagents.filter((task) => task.origin === "app_owned");
  return [
    ...messages
      .filter(
        (entry) =>
          entry.delegatedCompletion !== undefined || (missingApply && entry.id === applyId),
      )
      .map((entry) => entry.text),
    delegatedCompletionWakeDetail(
      tasks.map((task) => task.id),
      tasks,
    ),
  ]
    .filter(Boolean)
    .join("\n\n");
});
