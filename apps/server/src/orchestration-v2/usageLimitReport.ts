import { assistantTextForExport } from "@t3tools/shared/assistantDirectives";
import { EventId, MessageId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { ChatFileAttachment } from "@t3tools/contracts/chatAttachment";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import type {
  UsageLimitNotice,
  OrchestrationV2AppThread,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import type { ServerProvider } from "@t3tools/contracts/server";
import { formatModelSlugName, resolveSelectableModel } from "@t3tools/shared/model";
import { latestRootProviderFailure } from "@t3tools/shared/orchestrationV2ThreadError";
import { usageWindowAtThreshold } from "@t3tools/shared/usageLimits";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import {
  chatAttachmentStableKey,
  createDeterministicAttachmentId,
  resolveAttachmentPath,
} from "../attachmentStore.ts";
import { ServerConfig } from "../config.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { EventSinkV2 } from "./EventSink.ts";
import { memberOf, quota, RESERVE_PERCENT } from "./leadHandoff.ts";
import { ProjectionStoreV2, type ProjectionStoreV2Shape } from "./ProjectionStore.ts";
import { ProviderAdapterRegistryV2 } from "./ProviderAdapterRegistry.ts";
import { ProviderSessionManagerV2 } from "./ProviderSessionManager.ts";
import * as RuntimePolicy from "./RuntimePolicy.ts";
import { ThreadCommandExecutor } from "./ThreadCommandExecutor.ts";

const line = (value: string) => value.trim().replace(/\s+/g, " ").slice(0, 500);
const list = (values: readonly string[], empty: string) =>
  values.length
    ? values
        .slice(-24)
        .map((entry) => `- ${line(entry)}`)
        .join("\n")
        .slice(0, 3500)
    : empty;

// Only user-visible evidence belongs in the report. Never copy reasoning, raw tool
// inputs or outputs, or treat an unfinished review as a clean verdict.
export const progress = Effect.fn("UsageLimitReport.progress")(function* (
  store: ProjectionStoreV2Shape,
  run: OrchestrationV2Run,
) {
  const { turnItems, messages } = yield* store.getThreadRecords(
    run.threadId,
    ["turnItems", "messages"],
    {
      turnItemRunIds: [run.id],
      turnItemTypes: ["todo_list", "file_change"],
      messageRoles: ["assistant"],
      messageRunIds: [run.id],
      recentMessageLimit: 3,
    },
  );
  const steps = turnItems.findLast((item) => item.type === "todo_list")?.steps ?? [];
  const files = [
    ...new Set(
      turnItems.flatMap((item) =>
        item.type === "file_change" && item.status === "completed" ? [item.fileName] : [],
      ),
    ),
  ];
  const updates = messages
    .map((message) => assistantTextForExport(message.text).trim())
    .filter(Boolean);
  const done = steps.filter((step) => step.status === "completed");
  const pending = steps.filter((step) => step.status !== "completed");
  return [
    "## Completed steps",
    list(
      done.map((step) => step.text),
      "No completed steps were recorded.",
    ),
    ...(files.length ? ["## Files changed", list(files, "")] : []),
    ...(updates.length
      ? [
          "## Latest updates from the member",
          ...updates.map((update) =>
            update.length > 4_000 ? `${update.slice(0, 4_000)}…` : update,
          ),
        ]
      : []),
    "## Remaining or unchecked",
    list(
      pending.map((step) => step.text),
      "No open steps were listed. Coverage and final verification are unconfirmed.",
    ),
  ].join("\n\n");
});

export const make = Effect.gen(function* () {
  const { attachmentsDir } = yield* ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const store = yield* ProjectionStoreV2;
  const sink = yield* EventSinkV2;
  const commands = yield* ThreadCommandExecutor;
  const settings = yield* ServerSettingsService;
  const adapters = yield* ProviderAdapterRegistryV2;
  const sessions = yield* ProviderSessionManagerV2;
  const policy = yield* RuntimePolicy.RuntimePolicyV2;
  const watches = yield* FiberMap.make<OrchestrationV2Run["id"]>();
  const enabled = settings.getSettings.pipe(
    Effect.map((s) => s.autoHandoffLimitedLeads),
    Effect.orElseSucceed(() => false),
  );
  const report = Effect.fn("UsageLimitReport.publish")(
    function* (
      run: OrchestrationV2Run,
      input: { kind: "limit" } | { kind: "reserve"; provider: ServerProvider; refresh?: boolean },
    ) {
      const exhausted = input.kind === "limit";
      if (!exhausted && !(yield* enabled)) return;
      const { thread, runs, turnItems } = yield* store.getThreadRecords(
        run.threadId,
        ["runs", "turnItems"],
        {
          runIds: [run.id],
          turnItemRunIds: [run.id],
          turnItemTypes: exhausted ? ["error"] : [],
        },
      );
      const parent = memberOf(thread);
      if (
        !parent ||
        thread.deletedAt ||
        thread.archivedAt ||
        runs[0]?.status !== (exhausted ? "failed" : "running")
      )
        return;
      const body = yield* progress(store, run);
      const provider = exhausted
        ? yield* adapters.getSnapshot?.(run.providerInstanceId) ?? Effect.undefined
        : input.provider;
      const slug =
        (provider &&
          resolveSelectableModel(provider.driver, run.modelSelection.model, provider.models)) ??
        run.modelSelection.model;
      const displayName = provider?.models.find((entry) => entry.slug === slug)?.name;
      const model = line(
        displayName && displayName !== slug ? displayName : formatModelSlugName(slug),
      );
      const name = line(
        provider?.displayName ||
          (yield* settings.getSettings.pipe(Effect.orElseSucceed(() => undefined)))
            ?.providerInstances[run.providerInstanceId]?.displayName ||
          (provider && PROVIDER_DISPLAY_NAMES[provider.driver]) ||
          run.providerInstanceId,
      );
      const task = line(thread.title);
      const reviewer = thread.lineage.sideChat;
      const resetAt =
        (exhausted ? latestRootProviderFailure(run, turnItems)?.resetAt : null) ??
        usageWindowAtThreshold(
          provider,
          yield* Clock.currentTimeMillis,
          slug,
          exhausted ? 100 : 100 - RESERVE_PERCENT,
        )?.resetsAt;
      const usageLimitNotice: UsageLimitNotice = {
        kind: input.kind,
        role: reviewer ? "reviewer" : "member",
        childThreadId: thread.id,
        providerInstanceId: run.providerInstanceId,
        name,
        model,
        task,
        ...(resetAt && Number.isFinite(Date.parse(resetAt)) ? { resetAt } : {}),
      };
      const who = reviewer ? `Reviewer ${name}` : name;
      const reason = exhausted
        ? `${who} reached its usage limit. The task stopped.`
        : `${who} has 5% or less of its quota left. Work is still in progress.`;
      const reset = usageLimitNotice.resetAt ? ` Quota resets at ${usageLimitNotice.resetAt}.` : "";
      const text = `${reason}${reset}\n\n${model}: ${task}`;
      const bytes = new TextEncoder().encode(
        `# ${task}\n\n${name} (${model})\n\n${reason}${reset}\n\n${body}\n`,
      );
      const messageId = MessageId.make(`limit-report:${run.id}`);
      const id = createDeterministicAttachmentId(
        parent,
        chatAttachmentStableKey(messageId, 0, bytes),
        "md",
      );
      if (!id) return;
      const file: ChatFileAttachment = {
        type: "file",
        id,
        name: `${exhausted ? "limit" : "progress"}-${model.replace(/[^a-z0-9_-]/gi, "-").slice(0, 50)}-${id.slice(-9, -3)}.md`,
        mimeType: "text/markdown",
        sizeBytes: bytes.byteLength,
      };
      const path = resolveAttachmentPath({ attachmentsDir, attachment: file });
      if (!path) return;
      return yield* commands.withLock(
        parent,
        Effect.gen(function* () {
          const existing = yield* store.getThreadRecords(parent, ["messages", "runs"], {
            messageIds: [messageId],
            runStatuses: [],
            includeLatestExecutedRun: true,
          });
          const previous = existing.messages[0];
          if (
            existing.thread.deletedAt ||
            existing.thread.archivedAt ||
            previous?.attachments[0]?.id === id
          )
            return;
          const itemId = TurnItemId.make(messageId);
          const old = previous && (yield* store.getTurnItem({ threadId: parent, itemId }));
          if (
            old?.type === "assistant_message" &&
            (old.usageLimitNotice?.kind === "limit" || (!exhausted && !input.refresh))
          )
            return;
          yield* fs.writeFile(path, bytes, { mode: 0o600 });
          const at = yield* DateTime.now;
          const ordinal = old?.ordinal ?? (yield* store.getNextTurnItemOrdinal(parent));
          const common = {
            threadId: parent,
            runId: null,
            nodeId: null,
            text,
            streaming: false,
            attachments: [file],
            updatedAt: at,
          };
          yield* sink.write({
            events: [
              {
                id: EventId.make(`${messageId}:message:${id}`),
                threadId: parent,
                occurredAt: at,
                type: "message.updated",
                payload: {
                  ...common,
                  id: messageId,
                  createdBy: "system",
                  creationSource: "server",
                  role: "assistant",
                  createdAt: previous?.createdAt ?? at,
                },
              },
              {
                id: EventId.make(`${messageId}:item:${id}`),
                threadId: parent,
                occurredAt: at,
                type: "turn-item.updated",
                payload: {
                  ...common,
                  // Place the file beside the latest turn without making it the lead's reply.
                  runId: old?.runId ?? existing.runs[0]?.id ?? null,
                  id: itemId,
                  type: "assistant_message",
                  phase: "commentary",
                  delivery: "async",
                  usageLimitNotice,
                  messageId,
                  providerThreadId: null,
                  providerTurnId: null,
                  nativeItemRef: null,
                  parentItemId: null,
                  ordinal,
                  status: "completed",
                  title: null,
                  startedAt: old?.startedAt ?? at,
                  completedAt: at,
                },
              },
            ],
          });
          return true;
        }),
      );
    },
    (effect, run, _input) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not publish member progress", { runId: run.id, cause }),
        ),
      ),
  );
  // This request is only useful inside the current turn. It must never restart
  // the member, interrupt tools or become a new queued task if the turn ends.
  const askMember = Effect.fn("UsageLimitReport.askMember")(function* (
    run: OrchestrationV2Run,
    reserve: ServerProvider,
  ) {
    const { threadId } = run;
    const current = yield* store.getRunningTurnContext(threadId);
    const { providerThread, providerTurn } = current;
    if (
      !providerThread?.providerSessionId ||
      !providerTurn ||
      current.run?.id !== run.id ||
      current.run.activeAttemptId !== run.activeAttemptId ||
      (yield* store.hasRunInterruptRequest(threadId, run.id))
    )
      return;
    const session = yield* sessions.get(providerThread.providerSessionId);
    if (Option.isNone(session)) return;
    const caps = session.value.providerSession.capabilities.turns;
    if (!caps.supportsActiveSteering || caps.activeSteeringInterruptsTools || !(yield* enabled))
      return;
    const afterSequence = yield* sink.latestSequence({ threadId });
    const groupInstructions = yield* policy.resolveGroupInstructions({
      threadId,
      group: current.group,
    });
    yield* session.value.steerTurn({
      ...(groupInstructions ? { groupInstructions } : {}),
      standards: yield* policy.resolveStandards(current.projectId),
      threadId,
      runId: run.id,
      providerThread,
      providerTurnId: providerTurn.id,
      message: {
        messageId: MessageId.make(`limit-progress:${run.id}`),
        createdBy: "system",
        creationSource: "server",
        attachments: [],
        text: "At most 5% of your usage quota remains. Give a short progress update now in the user's language. State what you finished, what remains and what you could not check. K2 Code saves it for the team. Continue the original task and keep its required final output.",
      },
    });
    const reply = yield* sink
      .stream({ threadId, afterSequence, eventType: "message.updated" })
      .pipe(
        Stream.filter(
          ({ event }) =>
            event.type === "message.updated" &&
            event.payload.runId === run.id &&
            event.payload.role === "assistant" &&
            !event.payload.streaming &&
            !!event.payload.text.trim(),
        ),
        Stream.runHead,
      );
    if (Option.isSome(reply))
      yield* report(run, { kind: "reserve", provider: reserve, refresh: true });
  });
  const watch = Effect.fn("UsageLimitReport.watch")(function* (
    thread: OrchestrationV2AppThread,
    run: OrchestrationV2Run,
  ) {
    if (!memberOf(thread) || !adapters.snapshots || !(yield* enabled)) return;
    yield* adapters.snapshots(run.providerInstanceId).pipe(
      Stream.filterEffect((provider) =>
        Clock.currentTimeMillis.pipe(
          Effect.map((now) => quota(provider, run.modelSelection.model, now) === "low"),
        ),
      ),
      Stream.runHead,
      Effect.flatMap((low) =>
        Effect.gen(function* () {
          if (Option.isNone(low) || !(yield* report(run, { kind: "reserve", provider: low.value })))
            return;
          if (
            usageWindowAtThreshold(
              low.value,
              yield* Clock.currentTimeMillis,
              run.modelSelection.model,
              100,
            )
          )
            return;
          yield* askMember(run, low.value);
        }),
      ),
      Effect.catch((cause) =>
        Effect.logDebug("Member progress request unavailable", { runId: run.id, cause }),
      ),
      FiberMap.run(watches, run.id, { onlyIfMissing: true }),
    );
  });
  return { watch, report, stop: (run: OrchestrationV2Run) => FiberMap.remove(watches, run.id) };
});
