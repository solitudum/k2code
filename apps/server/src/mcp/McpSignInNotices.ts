import {
  type ProviderMcpSignInDismissInput,
  ProviderMcpSignInError,
  type ProviderMcpSignInStartInput,
  type ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";

export class McpSignInNotices extends Context.Service<
  McpSignInNotices,
  {
    readonly announce: (
      threadId: ThreadId,
      server: string,
      requested?: boolean,
    ) => Effect.Effect<void, ProviderMcpSignInError>;
    readonly resolve: (
      input: ProviderMcpSignInStartInput | ProviderMcpSignInDismissInput,
      resolution: "signed-in" | "dismissed",
    ) => Effect.Effect<void, ProviderMcpSignInError>;
  }
>()("t3/mcp/McpSignInNotices") {}

const make = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const eventSink = yield* EventSink.EventSinkV2;
  const ids = yield* IdAllocator.IdAllocatorV2;
  const announce = Effect.fn("McpSignInNotices.announce")(
    function* (threadId: ThreadId, server: string, requested?: boolean) {
      // Handshakes can fail before a turn starts or while the session is idle.
      const { thread, runs } = yield* projections.getThreadRecords(threadId, ["runs"], {
        runStatuses: ["starting", "running", "waiting"],
      });
      const run = runs.at(-1);
      const now = yield* DateTime.now;
      const id = yield* ids.allocate.event({ threadId });
      yield* eventSink.write({
        events: [
          {
            id,
            type: "turn-item.updated",
            threadId,
            ...(run ? { runId: run.id } : {}),
            ...(run?.rootNodeId ? { nodeId: run.rootNodeId } : {}),
            providerInstanceId: run?.providerInstanceId ?? thread.providerInstanceId,
            occurredAt: now,
            payload: {
              id: TurnItemId.make(`mcp-sign-in:${id}`),
              threadId,
              runId: run?.id ?? null,
              nodeId: run?.rootNodeId ?? null,
              providerThreadId: run?.providerThreadId ?? thread.activeProviderThreadId,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 0,
              status: "completed",
              title: requested ? `Sign in to ${server}` : `MCP server ${server} needs a sign-in`,
              startedAt: now,
              completedAt: now,
              updatedAt: now,
              type: "system_notice",
              message: requested
                ? `Sign in to ${server} to finish setting it up.`
                : `Sign in to ${server} in K2 Code for the agent to use it.`,
              mcpSignIn: requested ? { server, requested: true } : { server, gateway: true },
            },
          },
        ],
      });
    },
    (effect, _threadId, server) =>
      effect.pipe(
        Effect.mapError(
          () =>
            new ProviderMcpSignInError({
              server,
              detail: `Couldn't record the sign-in request for ${server}.`,
            }),
        ),
      ),
  );

  const resolve = Effect.fn("McpSignInNotices.resolve")(
    function* (
      input: ProviderMcpSignInStartInput | ProviderMcpSignInDismissInput,
      resolution: "signed-in" | "dismissed",
    ) {
      const { threadId, noticeId, server } = input;
      if (noticeId === undefined) return;
      const item = yield* projections.getTurnItem({ threadId, itemId: noticeId });
      if (
        item?.type !== "system_notice" ||
        item.mcpSignIn?.server !== server ||
        ("providerThreadId" in input && item.providerThreadId !== input.providerThreadId)
      )
        return;

      const now = yield* DateTime.now;
      const { mcpSignIn: _resolved, ...notice } = item;
      const message =
        resolution === "signed-in" ? `Signed in to ${server}.` : `Dismissed sign-in to ${server}.`;
      yield* eventSink.writeIfTurnItemUnchanged({
        expected: item,
        events: [
          {
            id: yield* ids.allocate.event({ threadId }),
            type: "turn-item.updated",
            threadId,
            occurredAt: now,
            payload: {
              ...notice,
              level: "info",
              title: message,
              message,
              updatedAt: now,
              status: "completed",
              completedAt: now,
            },
          },
        ],
      });
    },
    (effect, { server }) =>
      effect.pipe(
        Effect.mapError(
          () =>
            new ProviderMcpSignInError({
              server,
              detail: `Couldn't update the sign-in request for ${server}.`,
            }),
        ),
      ),
  );
  return McpSignInNotices.of({ announce, resolve });
});

export const layer = Layer.effect(McpSignInNotices, make);
